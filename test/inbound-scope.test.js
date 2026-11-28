/**
 * `inbound.scope` / `inbound.enabled` / turn-outcome handling.
 *
 * - per-chat (default): one DSH session per WeCom conversation;
 * - shared: every conversation maps to one session, but merge windows and
 *   staged attachments stay per conversation;
 * - per-message: a fresh session for every message;
 * - inbound.enabled=false: message accepted but answered with a throttled
 *   "disabled" notice and no session is created;
 * - turn/end reasons: error turns answer with actionable copy, cancelled turns
 *   answer "已停止", max-tokens says the answer was truncated.
 *
 * 运行：node test/inbound-scope.test.js
 * （沙箱内 node --test 会 spawn EPERM，因此直接用 node 执行本文件。）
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

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-scope-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t, overrides = {}) {
  const workspace = tempDir(t);
  const { config } = normalizeConfig(
    {
      inbound: { workspace, mergeWindowMs: 0, ...(overrides.inbound ?? {}) },
    },
    { DSH_HOME: path.join(workspace, '.home') },
  );
  const status = createStatus({ config, log });
  const state = createStateStore({ file: path.join(workspace, '.state', 'state.json'), log, saveDelayMs: 1 });
  const replies = [];
  const sent = [];
  const asked = [];
  const sessionKeys = [];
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
    async sendMedia() {
      return { mediaId: 'media-1' };
    },
    async download() {
      return { buffer: Buffer.from('x') };
    },
  };
  const sessionId = 'session-1';
  const agent = { id: 'agent-1', session: { id: sessionId, deriveMessages: () => [] } };
  const bridge = {
    resolveWorkspace: () => workspace,
    async ensureAgent(chatKey) {
      sessionKeys.push(chatKey);
      return agent;
    },
    async ask(_agent, text) {
      asked.push(text);
      if (typeof overrides.onAsk === 'function') await overrides.onAsk({ ctx, session: agent.session });
      return overrides.answer ?? '这是最终回答';
    },
    async promptSession() {
      return true;
    },
    cancelSession() {
      return true;
    },
    isBridgeSession: () => true,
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
  return { workspace, config, status, state, replies, sent, asked, sessionKeys, ctx, router, agent };
}

let msgSeq = 0;
function frame(overrides = {}) {
  msgSeq += 1;
  return {
    headers: { req_id: `req-${msgSeq}` },
    body: {
      msgid: `msg-${msgSeq}`,
      chattype: 'single',
      from: { userid: 'alice' },
      msgtype: 'text',
      text: { content: '你好' },
      ...overrides,
    },
  };
}

async function waitFor(check, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timeout');
}

test('per-chat scope keeps one session key per conversation (default)', async (t) => {
  const env = setup(t);
  await env.router.handleMessage(frame({ chattype: 'single', from: { userid: 'alice' } }));
  await waitFor(() => env.asked.length === 1);
  await env.router.handleMessage(frame({ chattype: 'single', from: { userid: 'bob' } }));
  await waitFor(() => env.asked.length === 2);
  assert.deepEqual(env.sessionKeys, ['single:alice', 'single:bob']);
  env.state.dispose();
  env.router.dispose();
});

test('shared scope maps every conversation to one session', async (t) => {
  const env = setup(t, { inbound: { scope: 'shared' } });
  await env.router.handleMessage(frame({ chattype: 'single', from: { userid: 'alice' } }));
  await waitFor(() => env.asked.length === 1);
  await env.router.handleMessage(frame({ chattype: 'single', from: { userid: 'bob' } }));
  await waitFor(() => env.asked.length === 2);
  assert.deepEqual(env.sessionKeys, ['shared:all', 'shared:all']);
  // Replies still go to the sender's own conversation.
  assert.ok(env.replies.some((entry) => entry.finish === true));
  env.state.dispose();
  env.router.dispose();
});

test('per-message scope creates a fresh session for every message', async (t) => {
  const env = setup(t, { inbound: { scope: 'per-message' } });
  await env.router.handleMessage(frame({ msgid: 'pm-1' }));
  await waitFor(() => env.asked.length === 1);
  await env.router.handleMessage(frame({ msgid: 'pm-2' }));
  await waitFor(() => env.asked.length === 2);
  assert.equal(env.sessionKeys.length, 2);
  assert.notEqual(env.sessionKeys[0], env.sessionKeys[1]);
  assert.match(env.sessionKeys[0], /^single:alice#pm-1$/);
  assert.match(env.sessionKeys[1], /^single:alice#pm-2$/);
  env.state.dispose();
  env.router.dispose();
});

test('inbound.enabled=false answers once with a disabled notice and creates no session', async (t) => {
  const env = setup(t, { inbound: { enabled: false } });
  await env.router.handleMessage(frame());
  await env.router.handleMessage(frame());
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(env.asked.length, 0);
  assert.equal(env.sessionKeys.length, 0);
  const notices = env.sent.filter((entry) => /入站处理已停用/.test(entry.content));
  assert.equal(notices.length, 1, 'disabled notice is throttled per chat');
  assert.equal(env.status.snapshot().recent[0].status, 'disabled');
  env.state.dispose();
  env.router.dispose();
});

test('an errored turn answers with actionable copy instead of the empty answer', async (t) => {
  const env = setup(t, {
    onAsk: async ({ ctx, session }) => {
      ctx.emit('session/event', session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'error', error: { message: '模型服务返回 401' } } },
      });
    },
    answer: '',
  });
  await env.router.handleMessage(frame());
  await waitFor(() => env.replies.some((entry) => entry.finish === true));
  const final = env.replies.find((entry) => entry.finish === true);
  assert.match(final.content, /处理失败/);
  assert.match(final.content, /错误码/);
  assert.equal(env.status.snapshot().counters.failed, 1);
  env.state.dispose();
  env.router.dispose();
});

test('a max-tokens turn says the answer was truncated', async (t) => {
  const env = setup(t, {
    onAsk: async ({ ctx, session }) => {
      ctx.emit('session/event', session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'max-tokens' } },
      });
    },
    answer: '被截断的回答',
  });
  await env.router.handleMessage(frame());
  await waitFor(() => env.replies.some((entry) => entry.finish === true));
  const final = env.replies.find((entry) => entry.finish === true);
  assert.match(final.content, /被截断的回答/);
  assert.match(final.content, /长度上限/);
  env.state.dispose();
  env.router.dispose();
});

test('an aborted turn without a recent stop command tells the user it stopped', async (t) => {
  const env = setup(t, {
    onAsk: async ({ ctx, session }) => {
      ctx.emit('session/event', session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      });
    },
    answer: '',
  });
  await env.router.handleMessage(frame());
  await waitFor(() => env.replies.some((entry) => entry.finish === true));
  assert.match(env.replies.find((entry) => entry.finish === true).content, /已停止当前任务/);
  env.state.dispose();
  env.router.dispose();
});

test('the status command localizes the phase and reports runtime queues', async (t) => {
  const env = setup(t);
  env.status.setRuntimeInfo(() => ({ activeTurns: 2, queueDepth: 3, pendingChats: 1 }));
  await env.router.handleMessage(frame({ text: { content: '状态' } }));
  await waitFor(() => env.replies.some((entry) => entry.finish === true));
  const text = env.replies.find((entry) => entry.finish === true).content;
  assert.match(text, /连接：未配置/);
  assert.match(text, /处理中：2 个回合 · 排队 3 条/);
  assert.match(text, /附件失败 0/);
  env.state.dispose();
  env.router.dispose();
});
