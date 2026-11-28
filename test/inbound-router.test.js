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
      inbound: { workspace, ...(overrides.inbound ?? {}) },
      ...(overrides.config ?? {}),
    },
    { DSH_HOME: path.join(workspace, '.home') },
  );
  const status = createStatus({ config, log });
  const state = createStateStore({ file: stateFile, log, saveDelayMs: 1 });
  const replies = [];
  const sent = [];
  const downloaded = [];
  const mediaBytes = overrides.mediaBytes ?? Buffer.from('file-content');
  const connection = {
    isReady: true,
    state: { phase: 'authenticated' },
    async replyStream(frame, streamId, content, finish) {
      replies.push({ streamId, content, finish });
    },
    async sendMarkdown(chatId, content) {
      sent.push({ chatId, content });
    },
    async download(url, aesKey) {
      downloaded.push({ url, aesKey });
      return { buffer: mediaBytes, filename: overrides.filename };
    },
  };
  const asked = [];
  const cancelled = [];
  const agent = { id: 'fake-agent' };
  const bridge = {
    resolveWorkspace: () => workspace,
    async ensureAgent(chatKey) {
      return agent;
    },
    async ask(_agent, text, options = {}) {
      asked.push(text);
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
    config,
    log,
    state,
    status,
    bridge,
    cards,
    getConnection: () => connection,
    now: () => 1700000000000,
  });
  return { workspace, config, status, state, replies, sent, downloaded, router, cards, asked, agent, cancelled };
}

async function waitFor(check, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timeout');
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
