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

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-router-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t, overrides = {}) {
  const workspace = tempDir(t);
  const stateFile = path.join(workspace, '.state', 'state.json');
  const { config } = normalizeConfig(
    {
      // Most tests exercise the pre-merge behaviour explicitly: 0 disables the
      // inbound coalescing window. Merge tests pass their own small window.
      inbound: { workspace, mergeWindowMs: 0, ...(overrides.inbound ?? {}) },
      ...(overrides.config ?? {}),
    },
    { DSH_HOME: path.join(workspace, '.home') },
  );
  const status = createStatus({ config, log });
  const state = createStateStore({ file: stateFile, log, saveDelayMs: 1 });
  const replies = [];
  const sent = [];
  const downloaded = [];
  const mediaSent = [];
  const timeline = [];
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
  const mediaBytes = overrides.mediaBytes ?? Buffer.from('file-content');
  const connection = {
    isReady: true,
    state: { phase: 'authenticated' },
    async replyStream(frame, streamId, content, finish) {
      replies.push({ streamId, content, finish });
      timeline.push({ kind: 'reply', content, finish });
    },
    async sendMarkdown(chatId, content) {
      sent.push({ chatId, content });
      timeline.push({ kind: 'markdown', content });
    },
    async sendMedia(chatId, mediaType, buffer, filename) {
      mediaSent.push({ chatId, mediaType, buffer, filename });
      timeline.push({ kind: 'media', filename });
      return { mediaId: 'media-1', type: mediaType, bytes: buffer.length };
    },
    async download(url, aesKey) {
      downloaded.push({ url, aesKey });
      if (overrides.failDownload && String(url).includes(overrides.failDownload)) throw new Error('下载企微附件失败');
      return { buffer: mediaBytes, filename: overrides.filename };
    },
  };
  const asked = [];
  const cancelled = [];
  const agent = { id: 'fake-agent', session: { id: 'fake-session' } };
  const bridge = {
    resolveWorkspace: () => workspace,
    async ensureAgent(chatKey) {
      return agent;
    },
    async ask(_agent, text, options = {}) {
      asked.push(text);
      if (typeof overrides.onAsk === 'function') {
        await overrides.onAsk({ emit: (name, ...args) => ctx.emit(name, ...args), workspace, agent });
      }
      if (overrides.callOnSlow && typeof options.onSlow === 'function') await options.onSlow();
      return overrides.answer ?? '这是最终回答';
    },
    async promptSession(sessionId, text) {
      asked.push(`prompt:${sessionId}:${text}`);
      return true;
    },
    cancelSession(sessionId) {
      cancelled.push(sessionId);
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
  return {
    workspace,
    config,
    status,
    state,
    replies,
    sent,
    downloaded,
    mediaSent,
    timeline,
    ctx,
    router,
    cards,
    asked,
    agent,
    cancelled,
    connection,
  };
}

async function waitFor(check, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timeout');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fileFrame(overrides = {}) {
  return textFrame({
    msgtype: 'file',
    file: { url: 'https://example.invalid/file', aeskey: 'file-key' },
    ...overrides,
  });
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

test('text message is acked, processed and answered', async (t) => {
  const env = setup(t);
  await env.router.handleMessage(textFrame());
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  assert.equal(env.replies[0].finish, false);
  assert.equal(env.replies[0].content, '已收到，正在处理…');
  const final = env.replies.find((reply) => reply.finish === true);
  assert.equal(final.content, '这是最终回答');
  assert.equal(env.asked.length, 1);
  assert.equal(env.asked[0], '你好');
  assert.equal(env.status.snapshot().counters.received, 1);
  assert.equal(env.status.snapshot().counters.replied, 1);
  env.state.dispose();
});

test('slow turns close the stream with a background notice and send the final answer proactively', async (t) => {
  const env = setup(t, { callOnSlow: true });
  await env.router.handleMessage(textFrame());
  await waitFor(() => env.sent.some((entry) => entry.content === '这是最终回答'));
  assert.ok(env.replies.some((reply) => reply.finish === true && /后台继续处理/.test(reply.content)));
  assert.ok(env.sent.some((entry) => entry.chatId === 'alice' && entry.content === '这是最终回答'));
  assert.ok(env.status.snapshot().recent.some((entry) => entry.status === 'slow'));
  env.state.dispose();
});

test('duplicate msgid is ignored', async (t) => {
  const env = setup(t);
  await env.router.handleMessage(textFrame());
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  await env.router.handleMessage(textFrame());
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(env.asked.length, 1);
  assert.equal(env.status.snapshot().counters.received, 1);
  env.state.dispose();
});

test('any sender is accepted and processed without an allow-list', async (t) => {
  const env = setup(t);
  await env.router.handleMessage(textFrame({ msgid: 'msg-any', from: { userid: 'stranger' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  assert.equal(env.asked.length, 1);
  assert.equal(env.asked[0], '你好');
  assert.equal(env.replies.find((reply) => reply.finish === true).content, '这是最终回答');
  assert.equal(env.status.snapshot().counters.received, 1);
  env.state.dispose();
});

test('file messages are staged until the following question text arrives', async (t) => {
  const env = setup(t, { filename: '报告.pdf', mediaBytes: Buffer.from('%PDF-1.4 test') });
  const fileFrame = textFrame({
    msgid: 'msg-file-1',
    chattype: 'group',
    chatid: 'group-1',
    msgtype: 'file',
    file: { url: 'https://example.invalid/f', aeskey: 'key' },
  });
  await env.router.handleMessage(fileFrame);
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  assert.equal(env.downloaded.length, 1);
  assert.equal(env.asked.length, 0);
  assert.match(env.replies.find((reply) => reply.finish === true).content, /文件已收到/);
  assert.equal(env.status.snapshot().counters.filesIn, 1);

  await env.router.handleMessage(
    textFrame({ msgid: 'msg-text-1', chattype: 'group', chatid: 'group-1', text: { content: '这个文件是什么' } }),
  );
  await waitFor(() => env.asked.length === 1 && env.replies.filter((reply) => reply.finish === true).length >= 2);
  assert.ok(env.asked[0].startsWith('这个文件是什么'));
  assert.match(env.asked[0], /\n@\[[^\]]*报告\.pdf\]\(wecom-inbox\//);
  assert.match(env.asked[0], /报告\.pdf/);
  assert.equal(env.asked[0].includes('企业微信单聊'), false);
  assert.equal(env.asked[0].includes('附件已保存到工作区'), false);

  const inboxDir = path.join(env.workspace, 'wecom-inbox');
  const files = fs.readdirSync(inboxDir, { recursive: true }).filter((name) => String(name).endsWith('.pdf'));
  assert.equal(files.length, 1);
  assert.equal(env.status.snapshot().counters.filesIn, 1);
  env.state.dispose();
});

test('oversized attachments fail the turn with an error reply', async (t) => {
  const env = setup(t, { mediaBytes: Buffer.alloc(2048), filename: 'big.bin' });
  const oversized = normalizeConfig(
    {
      inbound: { workspace: env.workspace, maxFileBytes: 10 },
    },
    { DSH_HOME: path.join(env.workspace, '.home') },
  );
  env.config = oversized.config;
  env.router = createInboundRouter({
    config: oversized.config,
    log,
    state: env.state,
    status: env.status,
    bridge: {
      resolveWorkspace: () => env.workspace,
      async ensureAgent() {
        throw new Error('should not be called');
      },
      async ask() {
        return '';
      },
    },
    cards: env.cards,
    getConnection: () => ({
      isReady: true,
      async replyStream(_frame, _streamId, content, finish) {
        env.replies.push({ content, finish });
      },
      async sendMarkdown(chatId, content) {
        env.sent.push({ chatId, content });
      },
      async download() {
        return { buffer: Buffer.alloc(2048), filename: 'big.bin' };
      },
    }),
    now: () => 1700000000000,
  });
  await env.router.handleMessage(
    textFrame({ msgid: 'msg-big', msgtype: 'file', file: { url: 'https://example.invalid/f', aeskey: 'k' } }),
  );
  await waitFor(() => env.replies.some((reply) => reply.finish === true && /处理失败/.test(reply.content)));
  assert.equal(env.status.snapshot().counters.failed, 1);
  env.state.dispose();
});

test('unsupported message type is answered without creating a session', async (t) => {
  const env = setup(t);
  await env.router.handleMessage(textFrame({ msgid: 'msg-x', msgtype: 'location' }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  assert.match(env.replies.find((reply) => reply.finish === true).content, /暂不支持/);
  assert.equal(env.asked.length, 0);
  env.state.dispose();
});

test('card button click updates the card and injects the prompt', async (t) => {
  const env = setup(t);
  const taskId = env.cards.create({
    chatId: 'alice',
    sessionId: 'session-1',
    buttons: [{ text: '继续', key: 'go', prompt: '继续处理' }],
    title: '确认',
  });
  await env.router.handleCardEvent({
    headers: { req_id: 'req-card' },
    body: {
      msgid: 'card-evt-1',
      chattype: 'single',
      from: { userid: 'alice' },
      msgtype: 'event',
      event: { eventtype: 'template_card_event', event_key: 'go', task_id: taskId },
    },
  });
  await waitFor(() => env.asked.some((entry) => entry.startsWith('prompt:session-1:')));
  assert.ok(env.asked.includes('prompt:session-1:继续处理'));
  env.state.dispose();
});

test('new-session keyword cancels the old agent and clears the chat mapping', async (t) => {
  const env = setup(t);
  env.state.setSession('single:alice', { sessionId: 'session-old', chatId: 'alice', chatType: 'single', workspace: env.workspace });
  await env.router.handleMessage(textFrame({ msgid: 'cmd-new', text: { content: '新对话' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  assert.equal(env.state.getSession('single:alice'), null);
  assert.deepEqual(env.cancelled, ['session-old']);
  assert.equal(env.asked.length, 0);
  assert.match(env.replies.find((reply) => reply.finish === true).content, /新对话/);
  assert.equal(env.status.snapshot().recent[0].type, 'command');
  env.state.dispose();
});

test('stop keyword cancels the live agent for the chat', async (t) => {
  const env = setup(t);
  env.state.setSession('single:alice', { sessionId: 'session-live', chatId: 'alice', chatType: 'single', workspace: env.workspace });
  await env.router.handleMessage(textFrame({ msgid: 'cmd-stop', text: { content: '停止' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  assert.deepEqual(env.cancelled, ['session-live']);
  assert.match(env.replies.find((reply) => reply.finish === true).content, /停止/);
  env.state.dispose();
});

test('help keyword lists configured command keywords', async (t) => {
  const env = setup(t);
  await env.router.handleMessage(textFrame({ msgid: 'cmd-help', text: { content: '/help' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  const content = env.replies.find((reply) => reply.finish === true).content;
  assert.match(content, /快捷指令/);
  assert.match(content, /新对话/);
  assert.match(content, /\/new/);
  env.state.dispose();
});

test('commands can be disabled from config', async (t) => {
  const env = setup(t);
  env.config.commands.enabled = false;
  await env.router.handleMessage(textFrame({ msgid: 'cmd-disabled', text: { content: '新对话' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  assert.equal(env.asked.length, 1);
  assert.equal(env.status.snapshot().recent[0].type, 'text');
  env.state.dispose();
});

// --- file + text sent from one input box (transport splits it into frames) ---

test('file then text arriving inside the merge window become one turn without a staging notice', async (t) => {
  const env = setup(t, {
    filename: '报价单.xlsx',
    mediaBytes: Buffer.from('sheet-bytes'),
    inbound: { mergeWindowMs: 120 },
  });
  const group = { chattype: 'group', chatid: 'group-merge' };
  await env.router.handleMessage(fileFrame({ msgid: 'merge-file-1', ...group }));
  await env.router.handleMessage(textFrame({ msgid: 'merge-text-1', ...group, text: { content: '把报价单整理成表格' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true && reply.content.endsWith('这是最终回答')));

  assert.equal(env.asked.length, 1);
  assert.match(env.asked[0], /^把报价单整理成表格\n@\[[^\]]*报价单\.xlsx\]\(wecom-inbox\//);
  // The staging prompt must never be shown for a merged send.
  assert.equal(env.replies.some((reply) => /文件已收到/.test(reply.content)), false);
  const acks = env.replies.filter((reply) => reply.content === '已收到，正在处理…');
  assert.equal(acks.length, 1);
  const final = env.replies.find((reply) => reply.finish === true && reply.content.endsWith('这是最终回答'));
  // A group answer names the member it replies to (stable per-chat alias).
  assert.match(final.content, /^回复 @成员A：\n\n/);
  assert.equal(final.streamId, acks[0].streamId);
  assert.equal(env.downloaded.length, 1);
  assert.equal(env.status.snapshot().counters.filesIn, 1);
  const recent = env.status.snapshot().recent;
  assert.equal(recent[0].type, 'merged');
  assert.equal(recent.some((entry) => entry.status === 'pending'), false);
  env.state.dispose();
});

test('text arriving before its file still merges into the same turn', async (t) => {
  const env = setup(t, {
    filename: '调研报告.pdf',
    mediaBytes: Buffer.from('%PDF-1.4 merge'),
    inbound: { mergeWindowMs: 150 },
  });
  await env.router.handleMessage(textFrame({ msgid: 'merge-text-2', text: { content: '总结这份报告' } }));
  await sleep(30);
  await env.router.handleMessage(fileFrame({ msgid: 'merge-file-2' }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true && reply.content === '这是最终回答'));

  assert.equal(env.asked.length, 1);
  assert.match(env.asked[0], /^总结这份报告\n@\[[^\]]*调研报告\.pdf\]\(wecom-inbox\//);
  assert.equal(env.replies.some((reply) => /文件已收到/.test(reply.content)), false);
  const acks = env.replies.filter((reply) => reply.content === '已收到，正在处理…');
  assert.equal(acks.length, 1);
  const final = env.replies.find((reply) => reply.finish === true && reply.content === '这是最终回答');
  assert.equal(final.streamId, acks[0].streamId);
  env.state.dispose();
});

test('several attachments sent with one question merge into a single prompt', async (t) => {
  const env = setup(t, {
    filename: '附件.txt',
    mediaBytes: Buffer.from('attachment-bytes'),
    inbound: { mergeWindowMs: 150 },
  });
  const group = { chattype: 'group', chatid: 'group-multi' };
  await env.router.handleMessage(fileFrame({ msgid: 'multi-file-a', ...group }));
  await env.router.handleMessage(fileFrame({ msgid: 'multi-file-b', ...group }));
  await env.router.handleMessage(textFrame({ msgid: 'multi-text', ...group, text: { content: '对比这两个附件' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true && reply.content.endsWith('这是最终回答')));

  assert.equal(env.asked.length, 1);
  assert.match(env.asked[0], /^对比这两个附件\n/);
  assert.equal((env.asked[0].match(/@\[[^\]]*附件\.txt\]\(wecom-inbox\//g) ?? []).length, 2);
  assert.equal(env.replies.some((reply) => /文件已收到/.test(reply.content)), false);
  assert.equal(env.downloaded.length, 2);
  env.state.dispose();
});

test('a file-only send waits for the merge window before staging and acknowledging', async (t) => {
  const env = setup(t, {
    filename: '待处理.pdf',
    mediaBytes: Buffer.from('%PDF-1.4 pending'),
    inbound: { mergeWindowMs: 200 },
  });
  await env.router.handleMessage(fileFrame({ msgid: 'window-file-1' }));
  await sleep(60);
  assert.equal(env.replies.length, 0);
  assert.equal(env.status.snapshot().recent.length, 0);
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  assert.match(env.replies.find((reply) => reply.finish === true).content, /文件已收到/);
  assert.equal(env.asked.length, 0);
  assert.equal(env.status.snapshot().recent[0].status, 'pending');
  env.state.dispose();
});

test('two text frames inside the merge window share one ack and one turn', async (t) => {
  const env = setup(t, { inbound: { mergeWindowMs: 150 } });
  await env.router.handleMessage(textFrame({ msgid: 'burst-text-1', text: { content: '第一行' } }));
  await sleep(20);
  await env.router.handleMessage(textFrame({ msgid: 'burst-text-2', text: { content: '第二行' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  assert.equal(env.asked.length, 1);
  assert.equal(env.asked[0], '第一行\n第二行');
  assert.equal(env.replies.filter((reply) => reply.content === '已收到，正在处理…').length, 1);
  env.state.dispose();
});

test('quick commands are answered immediately even while a merge window is open', async (t) => {
  const env = setup(t, {
    filename: '排队.pdf',
    mediaBytes: Buffer.from('%PDF-1.4'),
    inbound: { mergeWindowMs: 250 },
  });
  await env.router.handleMessage(fileFrame({ msgid: 'cmd-file-1' }));
  await env.router.handleMessage(textFrame({ msgid: 'cmd-status-1', text: { content: '状态' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true && /企业微信桥接状态/.test(reply.content)));
  assert.equal(env.asked.length, 0);
  await waitFor(() => env.replies.some((reply) => /文件已收到/.test(reply.content)));
  env.state.dispose();
});

test('mergeWindowMs 0 keeps text and file as separate messages', async (t) => {
  const env = setup(t, { filename: '分开.pdf', mediaBytes: Buffer.from('%PDF-1.4 separate') });
  await env.router.handleMessage(textFrame({ msgid: 'off-text-1', text: { content: '这是问题' } }));
  await env.router.handleMessage(fileFrame({ msgid: 'off-file-1' }));
  await waitFor(() => env.asked.length === 1 && env.replies.some((reply) => /文件已收到/.test(reply.content)));
  assert.equal(env.asked[0], '这是问题');
  assert.equal(env.status.snapshot().counters.filesIn, 1);
  env.state.dispose();
});

test('a failed attachment download does not drop the question merged with it', async (t) => {
  const env = setup(t, {
    filename: '坏文件.pdf',
    mediaBytes: Buffer.from('%PDF-1.4 broken'),
    failDownload: 'bad-file',
    inbound: { mergeWindowMs: 120 },
  });
  await env.router.handleMessage(fileFrame({ msgid: 'bad-file-1', file: { url: 'https://example.invalid/bad-file', aeskey: 'k' } }));
  await env.router.handleMessage(textFrame({ msgid: 'bad-text-1', text: { content: '这个文件讲了什么' } }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true && reply.content === '这是最终回答'));
  assert.equal(env.asked.length, 1);
  assert.equal(env.asked[0], '这个文件讲了什么');
  assert.equal(env.replies.some((reply) => /处理失败/.test(reply.content)), true);
  assert.equal(env.status.snapshot().counters.failed, 1);
  assert.equal(env.status.snapshot().counters.filesIn, 0);
  env.state.dispose();
});

test('mixed frame keeps its embedded text when the image download fails', async (t) => {
  const env = setup(t, {
    mediaBytes: Buffer.from('not-an-image'),
    failDownload: 'bad-mixed-image',
    inbound: { mergeWindowMs: 80 },
  });
  await env.router.handleMessage(
    textFrame({
      msgid: 'mixed-bad-1',
      msgtype: 'mixed',
      mixed: {
        msg_item: [
          { msgtype: 'text', text: { content: '这张图说明了什么' } },
          { msgtype: 'image', image: { url: 'https://example.invalid/bad-mixed-image', aeskey: 'k' } },
        ],
      },
    }),
  );
  await waitFor(() => env.replies.some((reply) => reply.finish === true && reply.content === '这是最终回答'));
  assert.equal(env.asked.length, 1);
  assert.equal(env.asked[0], '这张图说明了什么');
  assert.equal(env.replies.some((reply) => /处理失败/.test(reply.content)), true);
  env.state.dispose();
});

test('dispose drops an open merge window without late replies', async (t) => {
  const env = setup(t, { filename: '关闭前.pdf', mediaBytes: Buffer.from('%PDF-1.4'), inbound: { mergeWindowMs: 120 } });
  await env.router.handleMessage(fileFrame({ msgid: 'dispose-file-1' }));
  env.router.dispose();
  await sleep(250);
  assert.equal(env.replies.length, 0);
  assert.equal(env.asked.length, 0);
  env.state.dispose();
});

test('a connection drop before the window closes is recorded instead of silently dropped', async (t) => {
  const env = setup(t, { inbound: { mergeWindowMs: 120 } });
  await env.router.handleMessage(textFrame({ msgid: 'drop-text-1' }));
  env.connection.isReady = false;
  await sleep(220);
  assert.equal(env.asked.length, 0);
  assert.equal(env.status.snapshot().counters.failed, 1);
  assert.equal(env.status.snapshot().recent.some((entry) => entry.status === 'failed'), true);
  env.state.dispose();
});

test('new-session keyword discards messages still inside the merge window', async (t) => {
  const env = setup(t, { filename: '丢弃.pdf', mediaBytes: Buffer.from('%PDF-1.4'), inbound: { mergeWindowMs: 120 } });
  await env.router.handleMessage(fileFrame({ msgid: 'discard-file-1' }));
  await env.router.handleMessage(textFrame({ msgid: 'discard-cmd-1', text: { content: '新对话' } }));
  await sleep(250);
  assert.equal(env.replies.some((reply) => /文件已收到/.test(reply.content)), false);
  assert.equal(env.asked.length, 0);
  assert.equal(env.status.snapshot().recent.some((entry) => entry.status === 'pending'), false);
  env.state.dispose();
});

test('stop keyword discards messages still inside the merge window', async (t) => {
  const env = setup(t, { filename: '停止.pdf', mediaBytes: Buffer.from('%PDF-1.4'), inbound: { mergeWindowMs: 120 } });
  await env.router.handleMessage(fileFrame({ msgid: 'stop-file-1' }));
  await env.router.handleMessage(textFrame({ msgid: 'stop-cmd-1', text: { content: '停止' } }));
  await sleep(250);
  assert.equal(env.asked.length, 0);
  assert.equal(env.replies.some((reply) => /文件已收到/.test(reply.content)), false);
  env.state.dispose();
});

// --- present() deliverables must reach WeCom, not just the DSH UI ----------

function presentedEvent(files) {
  return {
    type: 'deliverables/presented',
    data: { turn: 1, files: files.map((item) => (typeof item === 'string' ? { path: item } : item)) },
  };
}

test('a presented deliverable is forwarded to WeCom after the final answer', async (t) => {
  const env = setup(t, {
    onAsk: ({ emit }) => {
      emit('session/event', { id: 'fake-session' }, presentedEvent(['wecom-inbox/2026-11-28/report.pdf']));
    },
  });
  const dir = path.join(env.workspace, 'wecom-inbox', '2026-11-28');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'report.pdf'), Buffer.from('%PDF-1.7 presented'));
  await env.router.handleMessage(textFrame({ msgid: 'present-text-1', text: { content: '把这个文档转成pdf' } }));
  await waitFor(() => env.mediaSent.length === 1);
  assert.equal(env.mediaSent[0].chatId, 'alice');
  assert.equal(env.mediaSent[0].mediaType, 'file');
  assert.equal(env.mediaSent[0].filename, 'report.pdf');
  assert.equal(env.mediaSent[0].buffer.toString(), '%PDF-1.7 presented');
  const finalReplyIndex = env.timeline.findIndex((entry) => entry.kind === 'reply' && entry.finish === true);
  const mediaIndex = env.timeline.findIndex((entry) => entry.kind === 'media');
  assert.ok(finalReplyIndex >= 0, 'final answer was sent');
  assert.ok(mediaIndex > finalReplyIndex, 'file is sent after the text bubble');
  assert.equal(env.status.snapshot().counters.filesOut, 1);
  assert.equal(env.status.snapshot().recent.some((entry) => entry.direction === 'out' && entry.type === 'file'), true);
  env.state.dispose();
});

test('presented images are forwarded as image messages', async (t) => {
  const env = setup(t, {
    onAsk: ({ emit }) => {
      emit('session/event', { id: 'fake-session' }, presentedEvent(['wecom-inbox/2026-11-28/chart.png']));
    },
  });
  const dir = path.join(env.workspace, 'wecom-inbox', '2026-11-28');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'chart.png'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
  );
  await env.router.handleMessage(textFrame({ msgid: 'present-image-1' }));
  await waitFor(() => env.mediaSent.length === 1);
  assert.equal(env.mediaSent[0].mediaType, 'image');
  assert.equal(env.mediaSent[0].filename, 'chart.png');
  env.state.dispose();
});

test('presented files outside the workspace are not auto-forwarded', async (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-present-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const outsideFile = path.join(outside, 'secret.txt');
  fs.writeFileSync(outsideFile, 'nope');
  const env = setup(t, {
    onAsk: ({ emit }) => {
      emit('session/event', { id: 'fake-session' }, presentedEvent([outsideFile]));
    },
  });
  await env.router.handleMessage(textFrame({ msgid: 'present-outside-1' }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  await sleep(50);
  assert.equal(env.mediaSent.length, 0);
  env.state.dispose();
});

test('oversized presented deliverables are skipped', async (t) => {
  const env = setup(t, {
    config: { outbound: { maxUploadBytes: 4 } },
    onAsk: ({ emit }) => {
      emit('session/event', { id: 'fake-session' }, presentedEvent(['wecom-inbox/2026-11-28/big.pdf']));
    },
  });
  const dir = path.join(env.workspace, 'wecom-inbox', '2026-11-28');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'big.pdf'), Buffer.from('0123456789'));
  await env.router.handleMessage(textFrame({ msgid: 'present-big-1' }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  await sleep(50);
  assert.equal(env.mediaSent.length, 0);
  env.state.dispose();
});

test('a file both presented and queued by wecom_send_file is sent once', async (t) => {
  let env;
  env = setup(t, {
    onAsk: ({ emit, workspace }) => {
      const abs = path.join(workspace, 'wecom-inbox', '2026-11-28', 'same.pdf');
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from('%PDF-1.4 same'));
      env.router.bufferOutboundFile('single:alice', {
        chatId: 'alice',
        mediaType: 'file',
        filename: 'same.pdf',
        buffer: Buffer.from('%PDF-1.4 same'),
        sourcePath: abs,
      });
      emit('session/event', { id: 'fake-session' }, presentedEvent([abs]));
    },
  });
  await env.router.handleMessage(textFrame({ msgid: 'present-dedupe-1' }));
  await waitFor(() => env.mediaSent.length === 1);
  await sleep(50);
  assert.equal(env.mediaSent.length, 1);
  assert.equal(env.mediaSent[0].filename, 'same.pdf');
  env.state.dispose();
});

test('deliverables presented before the turn starts are not forwarded', async (t) => {
  const env = setup(t);
  env.ctx.emit('session/event', { id: 'fake-session' }, presentedEvent(['wecom-inbox/2026-11-28/old.pdf']));
  await env.router.handleMessage(textFrame({ msgid: 'present-early-1' }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  await sleep(40);
  assert.equal(env.mediaSent.length, 0);
  env.state.dispose();
});

// --- deterministic auto-delivery hook: no tool calls required --------------

function writeInbox(workspace, name, bytes) {
  const dir = path.join(workspace, 'wecom-inbox', '2026-11-28');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, name);
  fs.writeFileSync(abs, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  return abs;
}

test('a file written during the turn is sent without any tool call', async (t) => {
  const env = setup(t, {
    onAsk: ({ workspace }) => writeInbox(workspace, 'converted.pdf', '%PDF-1.7 hook'),
  });
  await env.router.handleMessage(textFrame({ msgid: 'hook-auto-1', text: { content: '把这个文档转成pdf' } }));
  await waitFor(() => env.mediaSent.length === 1);
  assert.equal(env.mediaSent[0].filename, 'converted.pdf');
  assert.equal(env.mediaSent[0].mediaType, 'file');
  assert.equal(env.mediaSent[0].buffer.toString(), '%PDF-1.7 hook');
  assert.equal(env.status.snapshot().counters.filesOut, 1);
  const finalIndex = env.timeline.findIndex((entry) => entry.kind === 'reply' && entry.finish === true);
  const mediaIndex = env.timeline.findIndex((entry) => entry.kind === 'media');
  assert.ok(mediaIndex > finalIndex, 'auto-sent file follows the text bubble');
  env.state.dispose();
});

test('the turn input attachment is not echoed back by the hook', async (t) => {
  const env = setup(t, {
    filename: '输入.docx',
    mediaBytes: Buffer.from('docx-bytes'),
    onAsk: ({ workspace }) => writeInbox(workspace, '输出.pdf', '%PDF-1.4 out'),
  });
  await env.router.handleMessage(fileFrame({ msgid: 'hook-input-1' }));
  await env.router.handleMessage(textFrame({ msgid: 'hook-question-1', text: { content: '转换' } }));
  await waitFor(() => env.mediaSent.length === 1);
  assert.equal(env.mediaSent[0].filename, '输出.pdf');
  await sleep(60);
  assert.equal(env.mediaSent.length, 1);
  assert.equal(env.mediaSent.some((item) => /输入\.docx/.test(item.filename)), false);
  env.state.dispose();
});

test('script, json and lock files are not auto-sent', async (t) => {
  const env = setup(t, {
    onAsk: ({ workspace }) => {
      writeInbox(workspace, 'convert.ps1', 'Write-Host hi');
      writeInbox(workspace, 'data.json', '{"a":1}');
      writeInbox(workspace, '~$report.docx', 'lock');
      writeInbox(workspace, 'report.xlsx', 'xlsx-bytes');
    },
  });
  await env.router.handleMessage(textFrame({ msgid: 'hook-filter-1' }));
  await waitFor(() => env.mediaSent.length === 1);
  await sleep(60);
  assert.equal(env.mediaSent.length, 1);
  assert.equal(env.mediaSent[0].filename, 'report.xlsx');
  env.state.dispose();
});

test('outbound.autoSendFiles false disables the automatic hook', async (t) => {
  const env = setup(t, {
    config: { outbound: { autoSendFiles: false } },
    onAsk: ({ workspace }) => writeInbox(workspace, 'disabled.pdf', '%PDF-1.4 off'),
  });
  await env.router.handleMessage(textFrame({ msgid: 'hook-off-1' }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  await sleep(60);
  assert.equal(env.mediaSent.length, 0);
  env.state.dispose();
});

test('autoSendScan none still sends files linked in the answer', async (t) => {
  const env = setup(t, {
    config: { outbound: { autoSendScan: 'none' } },
    answer: '已完成转换\n[报告](out/report.pdf)',
    onAsk: ({ workspace }) => {
      fs.mkdirSync(path.join(workspace, 'out'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'out', 'report.pdf'), Buffer.from('%PDF-1.4 linked'));
    },
  });
  await env.router.handleMessage(textFrame({ msgid: 'hook-link-1' }));
  await waitFor(() => env.mediaSent.length === 1);
  assert.equal(env.mediaSent[0].filename, 'report.pdf');
  env.state.dispose();
});

test('answer links older than the grace window are not auto-sent', async (t) => {
  const env = setup(t, {
    config: { outbound: { autoSendScan: 'none' } },
    answer: '[最近](out/recent.pdf) 和 [很久以前](out/old.pdf)',
    onAsk: ({ workspace }) => {
      const outDir = path.join(workspace, 'out');
      fs.mkdirSync(outDir, { recursive: true });
      const recent = path.join(outDir, 'recent.pdf');
      const old = path.join(outDir, 'old.pdf');
      fs.writeFileSync(recent, '%PDF-1.4 recent');
      fs.writeFileSync(old, '%PDF-1.4 old');
      const nowSec = Date.now() / 1000;
      fs.utimesSync(recent, nowSec - 300, nowSec - 300);
      fs.utimesSync(old, nowSec - 7200, nowSec - 7200);
    },
  });
  await env.router.handleMessage(textFrame({ msgid: 'hook-grace-1' }));
  await waitFor(() => env.mediaSent.length === 1);
  await sleep(60);
  assert.equal(env.mediaSent.length, 1);
  assert.equal(env.mediaSent[0].filename, 'recent.pdf');
  env.state.dispose();
});

test('autoSendScan workspace also picks files outside the inbox', async (t) => {
  const env = setup(t, {
    config: { outbound: { autoSendScan: 'workspace' } },
    onAsk: ({ workspace }) => fs.writeFileSync(path.join(workspace, 'root-report.pdf'), Buffer.from('%PDF-1.4 root')),
  });
  await env.router.handleMessage(textFrame({ msgid: 'hook-workspace-1' }));
  await waitFor(() => env.mediaSent.length === 1);
  assert.equal(env.mediaSent[0].filename, 'root-report.pdf');
  env.state.dispose();
});

test('the default inbox scan ignores files written outside the inbox', async (t) => {
  const env = setup(t, {
    onAsk: ({ workspace }) => fs.writeFileSync(path.join(workspace, 'outside.pdf'), Buffer.from('%PDF-1.4 outside')),
  });
  await env.router.handleMessage(textFrame({ msgid: 'hook-outside-1' }));
  await waitFor(() => env.replies.some((reply) => reply.finish === true));
  await sleep(60);
  assert.equal(env.mediaSent.length, 0);
  env.state.dispose();
});

test('autoSendMaxFiles caps the number of auto-sent files', async (t) => {
  const env = setup(t, {
    config: { outbound: { autoSendMaxFiles: 2 } },
    onAsk: ({ workspace }) => {
      writeInbox(workspace, 'a.pdf', 'a');
      writeInbox(workspace, 'b.pdf', 'b');
      writeInbox(workspace, 'c.pdf', 'c');
    },
  });
  await env.router.handleMessage(textFrame({ msgid: 'hook-cap-1' }));
  await waitFor(() => env.mediaSent.length === 2);
  await sleep(80);
  assert.equal(env.mediaSent.length, 2);
  env.state.dispose();
});

test('a file queued by wecom_send_file and written during the turn is sent once', async (t) => {
  let env;
  env = setup(t, {
    onAsk: ({ workspace }) => {
      const abs = writeInbox(workspace, 'same-turn.pdf', '%PDF-1.4 same turn');
      env.router.bufferOutboundFile('single:alice', {
        chatId: 'alice',
        mediaType: 'file',
        filename: 'same-turn.pdf',
        buffer: Buffer.from('%PDF-1.4 same turn'),
        sourcePath: abs,
      });
    },
  });
  await env.router.handleMessage(textFrame({ msgid: 'hook-dedupe-1' }));
  await waitFor(() => env.mediaSent.length === 1);
  await sleep(60);
  assert.equal(env.mediaSent.length, 1);
  assert.equal(env.mediaSent[0].filename, 'same-turn.pdf');
  env.state.dispose();
});
