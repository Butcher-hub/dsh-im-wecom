/**
 * 群聊回归用例（期望行为，供 Lead 实现验收）：
 *   1. 群聊两位发送人在合并窗口内先后发文字 -> 各自一轮 ask / 各自 ack。
 *   2. 群聊中附件暂存与提问按发送人隔离，互不串人（暂存提示带成员别名）。
 *   3. 上一条还在处理时新消息收到「排队」提示（同一会话）。
 *   4. 附件自动回传失败要告知发送者，并计入 counters.failedOutbound。
 *   5. 群聊最终回复以稳定成员别名「回复 @成员A：」开头；单聊回复不带前缀。
 *   6. 回归保护：同一发送人窗口内两条文字仍合并成一轮。
 *
 * 说明：实机 SDK 的 MessageFrom 只有 userid、没有昵称，所以群聊里靠
 * 「成员A/B/…」稳定别名标识发送人，而不是 from.name。
 *
 * 运行：node test/inbound-group.test.js
 * （沙箱内 node --test 会 spawn EPERM，因此直接用 node 执行本文件。）
 *
 * 说明：断言的是「期望行为」，实现回归时这些用例会失败。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../lib/config.js';
import { createStateStore } from '../lib/state-store.js';
import { createStatus } from '../lib/status.js';
import { createInboundRouter } from '../lib/inbound-router.js';
import { createCardStore } from '../lib/cards.js';

const log = { debug() {}, info() {}, warn() {}, error() {} };
const ACK_TEXT = '已收到，正在处理…';
const FINAL_TEXT = '这是最终回答';

/** 精简版夹具：临时 workspace + mock connection / bridge / ctx。 */
function setup(t, overrides = {}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-group-'));
  const { config } = normalizeConfig(
    {
      inbound: { workspace, mergeWindowMs: 0, ...(overrides.inbound ?? {}) },
      ...(overrides.config ?? {}),
    },
    { DSH_HOME: path.join(workspace, '.home') },
  );
  const status = createStatus({ config, log });
  const state = createStateStore({ file: path.join(workspace, '.state', 'state.json'), log, saveDelayMs: 1 });
  const replies = [];
  const sent = [];
  const mediaSent = [];
  const mediaAttempts = [];
  const asked = [];
  const listeners = new Map();
  const ctx = {
    on(name, handler) {
      const set = listeners.get(name) ?? new Set();
      set.add(handler);
      listeners.set(name, set);
      return () => set.delete(handler);
    },
    emit(name, ...args) {
      for (const handler of [...(listeners.get(name) ?? [])]) handler(...args);
    },
  };
  const connection = {
    isReady: true,
    async replyStream(frame, streamId, content, finish) {
      replies.push({ streamId, content, finish });
    },
    async sendMarkdown(chatId, content) {
      sent.push({ chatId, content });
    },
    async sendMedia(chatId, mediaType, buffer, filename) {
      mediaAttempts.push({ chatId, mediaType, filename });
      if (overrides.failSendMedia) throw new Error('媒体发送失败');
      mediaSent.push({ chatId, mediaType, buffer, filename });
      return { mediaId: 'media-1', type: mediaType, bytes: buffer.length };
    },
    async download(_url, _aesKey) {
      return {
        buffer: overrides.mediaBytes ?? Buffer.from('file-content'),
        filename: overrides.filename,
      };
    },
  };
  const agent = { id: 'fake-agent', session: { id: 'fake-session' } };
  const bridge = {
    resolveWorkspace: () => workspace,
    async ensureAgent() {
      return agent;
    },
    async ask(_agent, text, options = {}) {
      asked.push(text);
      if (typeof overrides.onAsk === 'function') {
        await overrides.onAsk({ emit: (name, ...args) => ctx.emit(name, ...args), workspace });
      }
      if (overrides.callOnSlow && typeof options.onSlow === 'function') await options.onSlow();
      return overrides.answer ?? FINAL_TEXT;
    },
    async promptSession() {
      return true;
    },
    cancelSession() {
      return true;
    },
    isBridgeSession: () => false,
  };
  const cards = createCardStore({ config, log });
  const router = createInboundRouter({
    ctx,
    config,
    log,
    state,
    status,
    bridge,
    cards,
    getConnection: () => connection,
    now: () => 1700000000000,
  });
  t.after(() => {
    try {
      router.dispose();
    } catch {
      // 已释放
    }
    try {
      state.dispose();
    } catch {
      // 已释放
    }
    try {
      fs.rmSync(workspace, { recursive: true, force: true });
    } catch {
      // 临时目录可能已被清理
    }
  });
  return { workspace, config, status, state, replies, sent, mediaSent, mediaAttempts, asked, router };
}

async function waitFor(check, timeoutMs = 3000, label = '条件') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`waitFor 超时：${label}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function textFrame(overrides = {}) {
  return {
    headers: { req_id: 'req-1' },
    body: {
      msgid: 'msg-1',
      aibotid: 'bot',
      chattype: 'single',
      from: { userid: 'alice' },
      msgtype: 'text',
      text: { content: '你好' },
      ...overrides,
    },
  };
}

function fileFrame(overrides = {}) {
  return textFrame({
    msgtype: 'file',
    file: { url: 'https://example.invalid/file', aeskey: 'file-key' },
    ...overrides,
  });
}

/** 群聊基座：chattype/chatid 固定，from 需要按用例覆盖。 */
function groupOf(chatid) {
  return { chattype: 'group', chatid };
}

function presentedEvent(files) {
  return {
    type: 'deliverables/presented',
    data: { turn: 1, files: files.map((item) => (typeof item === 'string' ? { path: item } : item)) },
  };
}

// 1) 群聊两位发送人在 800ms 窗口内先后发文字：各自成轮、各自 ack。
test('群聊两位发送人在合并窗口内各自成轮，prompt 不互相污染', async (t) => {
  const env = setup(t, { inbound: { mergeWindowMs: 800 } });
  const group = groupOf('group-two-senders');
  await env.router.handleMessage(
    textFrame({
      msgid: 'two-senders-a1',
      ...group,
      from: { userid: 'alice' },
      text: { content: '甲的文字问题' },
    }),
  );
  await sleep(30);
  await env.router.handleMessage(
    textFrame({
      msgid: 'two-senders-b1',
      ...group,
      from: { userid: 'bob' },
      text: { content: '乙的文字问题' },
    }),
  );
  await waitFor(
    () => env.replies.filter((reply) => reply.finish === true).length === 2,
    4000,
    '两位发送人各收到最终回复',
  );

  assert.equal(env.asked.length, 2, '两位发送人应各有一轮 ask');
  const askA = env.asked.find((text) => text.includes('甲的文字问题'));
  const askB = env.asked.find((text) => text.includes('乙的文字问题'));
  assert.ok(askA, '甲的文本应进入自己那一轮 prompt');
  assert.ok(askB, '乙的文本应进入自己那一轮 prompt');
  assert.equal(askA.includes('乙的文字问题'), false, '甲的 prompt 不应包含乙的文本');
  assert.equal(askB.includes('甲的文字问题'), false, '乙的 prompt 不应包含甲的文本');

  const acks = env.replies.filter((reply) => reply.content === ACK_TEXT);
  assert.equal(acks.length, 2, '两位发送人应各收到一次处理中 ack');
  assert.equal(new Set(acks.map((reply) => reply.streamId)).size, 2, 'ack 应分属两条消息流');

  const finals = env.replies.filter((reply) => reply.finish === true);
  for (const ack of acks) {
    assert.ok(
      finals.some((final) => final.streamId === ack.streamId),
      '每条 ack 都应被同一消息流的最终回复收尾',
    );
  }
});

// 2) 群聊中附件暂存与提问按发送人隔离。
test('群聊附件暂存按发送人隔离，B 的提问不吞 A 的附件', async (t) => {
  const env = setup(t, {
    filename: '群报告.pdf',
    mediaBytes: Buffer.from('%PDF-1.4 group'),
    inbound: { mergeWindowMs: 120 },
  });
  const group = groupOf('group-attachments');
  // A（群里第一个发言的人 -> 成员A）先发文件：窗口关闭后进入暂存，等待问句。
  await env.router.handleMessage(fileFrame({ msgid: 'att-a-file', ...group, from: { userid: 'alice' } }));
  await waitFor(
    () => env.replies.some((reply) => /文件已收到/.test(reply.content)),
    3000,
    '附件暂存提示',
  );
  assert.ok(
    env.replies.some((reply) => reply.content.includes('文件已收到，成员A，请发送你的问题。')),
    '群聊暂存提示应带上发送人别名「成员A」',
  );
  assert.equal(env.asked.length, 0, '只有附件时不应开始 agent 回合');
  const pendingAfterStage = env.status.snapshot().recent.filter((entry) => entry.status === 'pending');
  assert.equal(pendingAfterStage.length, 1, 'A 的附件应产生一条暂存记录');
  assert.match(pendingAfterStage[0].summary, /成员A/, '暂存记录应归属发送人成员A');

  // B（群里第二个发言的人 -> 成员B）发文字：prompt 不应包含 A 的附件。
  await env.router.handleMessage(
    textFrame({
      msgid: 'att-b-text',
      ...group,
      from: { userid: 'bob' },
      text: { content: '乙的问题' },
    }),
  );
  await waitFor(
    () => env.asked.length === 1 && env.replies.some((reply) => reply.finish === true),
    4000,
    'B 的回合完成',
  );
  const askB = env.asked[0];
  assert.ok(askB.includes('乙的问题'), 'B 的 prompt 应包含自己的问题');
  assert.equal(askB.includes('@['), false, 'B 的 prompt 不应包含 A 的附件链接');
  assert.equal(askB.includes('群报告.pdf'), false, 'B 的 prompt 不应包含 A 的附件名');
  const pendingAfterB = env.status.snapshot().recent.filter((entry) => entry.status === 'pending');
  assert.equal(pendingAfterB.length, 1, 'A 的暂存记录不应被 B 的问题消费');
  assert.match(pendingAfterB[0].summary, /成员A/, '暂存记录仍应归属发送人成员A');
  assert.equal(pendingAfterB[0].summary.includes('乙的问题'), false, '暂存记录不应串入 B 的问题');

  // A（成员A）随后发文字：应带上自己的附件。
  await env.router.handleMessage(
    textFrame({
      msgid: 'att-a-text',
      ...group,
      from: { userid: 'alice' },
      text: { content: '甲的问题' },
    }),
  );
  await waitFor(() => env.asked.length === 2, 4000, 'A 的回合开始');
  const askA = env.asked.find((text) => text.includes('甲的问题'));
  assert.ok(askA, 'A 的 prompt 应包含自己的问题');
  assert.match(
    askA,
    /@\[[^\]]*群报告\.pdf\]\(wecom-inbox\//,
    'A 的 prompt 应包含自己刚才暂存的附件链接',
  );
  assert.equal(askA.includes('乙的问题'), false, 'A 的 prompt 不应包含 B 的问题');
});

// 3) 上一条还在处理时，同会话的新消息收到「排队」提示。
test('上一条还在处理时新消息会收到「排队」提示', async (t) => {
  const env = setup(t, {
    onAsk: async () => {
      await sleep(200);
    },
  });
  const group = groupOf('group-queue');
  await env.router.handleMessage(
    textFrame({ msgid: 'queue-first', ...group, from: { userid: 'alice' }, text: { content: '第一件事' } }),
  );
  await waitFor(() => env.asked.length === 1, 3000, '第一轮 ask 开始');
  await env.router.handleMessage(
    textFrame({ msgid: 'queue-second', ...group, from: { userid: 'alice' }, text: { content: '第二件事' } }),
  );
  await waitFor(
    () => env.sent.some((entry) => entry.content.includes('排队')),
    3000,
    '排队提示（sendMarkdown）',
  );
  const notice = env.sent.find((entry) => entry.content.includes('排队'));
  assert.equal(notice.chatId, 'group-queue', '排队提示应发回同一会话');
  await waitFor(
    () => env.asked.length === 2 && env.replies.filter((reply) => reply.finish === true).length === 2,
    4000,
    '排队后两条消息都处理完成',
  );
});

// 4) 附件自动回传失败要告知发送者，并计入 failedOutbound。
test('附件自动回传失败会告知发送者并计入 failedOutbound', async (t) => {
  const env = setup(t, {
    failSendMedia: true,
    onAsk: ({ emit }) => {
      emit('session/event', { id: 'fake-session' }, presentedEvent(['wecom-inbox/2026-11-28/report.pdf']));
    },
  });
  const dir = path.join(env.workspace, 'wecom-inbox', '2026-11-28');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'report.pdf'), Buffer.from('%PDF-1.7 presented'));
  await env.router.handleMessage(
    textFrame({ msgid: 'fail-outbound-1', text: { content: '把这个文档发我' } }),
  );
  await waitFor(() => env.mediaAttempts.length === 1, 4000, '自动回传尝试发送附件');
  await waitFor(
    () => env.sent.some((entry) => /有 \d+ 个文件没有发出去/.test(entry.content)),
    4000,
    '附件未发送的说明（sendMarkdown）',
  );
  const notice = env.sent.find((entry) => /有 \d+ 个文件没有发出去/.test(entry.content));
  assert.match(notice.content, /有 1 个文件没有发出去/, '失败说明应点出未发送的文件数量');
  assert.equal(notice.chatId, 'alice', '失败说明应发给会话发送者');
  assert.ok(
    env.status.snapshot().counters.failedOutbound >= 1,
    `counters.failedOutbound 应 >= 1，实际 ${env.status.snapshot().counters.failedOutbound}`,
  );
  assert.equal(env.mediaSent.length, 0, '发送失败时不应有成功记录');
});

// 5) 群聊最终回复以稳定成员别名「回复 @成员A：」开头；单聊不带前缀。
test('群聊最终回复带成员别名前缀，单聊不带前缀', async (t) => {
  const group = groupOf('group-prefix');
  const env = setup(t);

  // 群里第 1 个发言的人 -> 成员A
  await env.router.handleMessage(
    textFrame({ msgid: 'prefix-alice-1', ...group, from: { userid: 'alice' }, text: { content: '你好' } }),
  );
  await waitFor(() => env.replies.some((reply) => reply.finish === true), 3000, '成员A 的最终回复');
  const firstFinal = env.replies.find((reply) => reply.finish === true);
  assert.equal(
    firstFinal.content.startsWith('回复 @成员A：'),
    true,
    `群聊第一个发言人的最终回复应以「回复 @成员A：」开头，实际：${firstFinal.content}`,
  );
  assert.ok(firstFinal.content.includes(FINAL_TEXT), '前缀不应吞掉最终回答内容');

  // 群里第 2 个发言的人 -> 成员B
  await env.router.handleMessage(
    textFrame({ msgid: 'prefix-bob-1', ...group, from: { userid: 'bob' }, text: { content: '你好' } }),
  );
  await waitFor(
    () => env.replies.filter((reply) => reply.finish === true).length === 2,
    3000,
    '成员B 的最终回复',
  );
  const secondFinal = env.replies.filter((reply) => reply.finish === true)[1];
  assert.equal(
    secondFinal.content.startsWith('回复 @成员B：'),
    true,
    `群聊第二个发言人的最终回复应以「回复 @成员B：」开头，实际：${secondFinal.content}`,
  );

  // 同一发送人再次发言，别名保持稳定（仍为成员A）
  await env.router.handleMessage(
    textFrame({ msgid: 'prefix-alice-2', ...group, from: { userid: 'alice' }, text: { content: '再问一次' } }),
  );
  await waitFor(
    () => env.replies.filter((reply) => reply.finish === true).length === 3,
    3000,
    '成员A 再次发言的最终回复',
  );
  const thirdFinal = env.replies.filter((reply) => reply.finish === true)[2];
  assert.equal(
    thirdFinal.content.startsWith('回复 @成员A：'),
    true,
    `同一成员再次发言应沿用「回复 @成员A：」，实际：${thirdFinal.content}`,
  );

  // 单聊回复不带前缀
  const single = setup(t);
  await single.router.handleMessage(
    textFrame({ msgid: 'prefix-single-1', from: { userid: 'alice' }, text: { content: '你好' } }),
  );
  await waitFor(() => single.replies.some((reply) => reply.finish === true), 3000, '单聊最终回复');
  const singleFinal = single.replies.find((reply) => reply.finish === true);
  assert.equal(
    singleFinal.content.startsWith('回复 @'),
    false,
    `单聊最终回复不应带 @前缀，实际：${singleFinal.content}`,
  );
});

// 6) 回归保护：同一发送人窗口内两条文字仍合并成一轮。
test('同一发送人合并窗口内的两条文字仍合并成一轮', async (t) => {
  const env = setup(t, { inbound: { mergeWindowMs: 150 } });
  const group = groupOf('group-same-sender');
  await env.router.handleMessage(
    textFrame({ msgid: 'same-1', ...group, from: { userid: 'alice' }, text: { content: '第一行' } }),
  );
  await sleep(20);
  await env.router.handleMessage(
    textFrame({ msgid: 'same-2', ...group, from: { userid: 'alice' }, text: { content: '第二行' } }),
  );
  await waitFor(() => env.replies.some((reply) => reply.finish === true), 3000, '合并后的一轮完成');
  assert.equal(env.asked.length, 1, '同一发送人窗口内两条文字应合并为一轮 ask');
  assert.equal(env.asked[0], '第一行\n第二行', '合并后的 prompt 应按顺序拼接两条文字');
  assert.equal(
    env.replies.filter((reply) => reply.content === ACK_TEXT).length,
    1,
    '合并后只应有一个处理中 ack',
  );
});
