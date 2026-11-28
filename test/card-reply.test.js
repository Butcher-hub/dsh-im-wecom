/**
 * Template-card click -> WeCom answer round-trip.
 *
 * A button click injects a prompt into the bound DSH session; before this
 * feature the answer only appeared inside DSH and the WeCom chat showed
 * "已收到操作" forever. These tests pin the virtual-turn behaviour:
 *   - ack sent back to the chat that owns the card;
 *   - the first turn/end at/after the expected turn is sent back;
 *   - invalid cards / disabled prompts never leave a dangling pending entry;
 *   - error turns are reported instead of silently dropped;
 *   - dispose clears timers.
 *
 * 运行：node test/card-reply.test.js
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-card-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A minimal Session stand-in for lastAssistantText(). */
function fakeSession(id, answerText) {
  return {
    id,
    deriveMessages() {
      return [
        { role: 'user', content: [{ type: 'text', text: '继续处理' }] },
        { role: 'assistant', content: [{ type: 'text', text: answerText }] },
      ];
    },
  };
}

function setup(t, overrides = {}) {
  const workspace = tempDir(t);
  const { config } = normalizeConfig(
    { inbound: { workspace, mergeWindowMs: 0 } },
    { DSH_HOME: path.join(workspace, '.home') },
  );
  const status = createStatus({ config, log });
  const state = createStateStore({ file: path.join(workspace, '.state', 'state.json'), log, saveDelayMs: 1 });
  const listeners = new Map();
  const sent = [];
  const cardsUpdated = [];
  const asked = [];
  const sessionText = overrides.answerText ?? '卡片操作完成：已生成报表';
  const session = fakeSession('session-card', sessionText);
  const projection = overrides.projection ?? { lastTurn: 1, openTurnStartSeq: null };
  const agents = overrides.noAgents
    ? undefined
    : {
        get(id) {
          return id === 'session-card' ? { id, session } : undefined;
        },
        turnBoundaryOf() {
          return projection;
        },
      };
  const ctx = {
    agents,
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
    async replyStream() {},
    async sendMarkdown(chatId, content) {
      sent.push({ chatId, content });
    },
    async sendMedia() {
      return { mediaId: 'media-1' };
    },
    async download() {
      return { buffer: Buffer.from('x') };
    },
    async updateCard(frame, card) {
      cardsUpdated.push({ taskId: card.task_id, card });
    },
  };
  const bridge = {
    resolveWorkspace: () => workspace,
    async ensureAgent() {
      return { id: 'agent', session };
    },
    async ask() {
      return sessionText;
    },
    async promptSession(sessionId, text) {
      asked.push({ sessionId, text });
      return overrides.promptOk ?? true;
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
  return { workspace, config, status, state, sent, cardsUpdated, asked, session, ctx, cards, router };
}

let eventSeq = 0;
function cardEvent(taskId, overrides = {}) {
  eventSeq += 1;
  return {
    headers: { req_id: `req-card-${eventSeq}` },
    body: {
      msgid: `card-evt-${eventSeq}`,
      chattype: 'single',
      from: { userid: 'alice' },
      msgtype: 'event',
      event: { eventtype: 'template_card_event', event_key: 'go', task_id: taskId, ...overrides },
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

function makeCard(env, overrides = {}) {
  return env.cards.create({
    chatId: 'alice',
    sessionId: 'session-card',
    buttons: [{ text: '继续', key: 'go', prompt: '继续处理' }],
    title: '报表确认',
    ...overrides,
  });
}

test('card click acks the chat and forwards the answer of its turn', async (t) => {
  const env = setup(t);
  const taskId = makeCard(env);
  await env.router.handleCardEvent(cardEvent(taskId));

  assert.equal(env.cardsUpdated.length, 1);
  assert.equal(env.cardsUpdated[0].card.main_title.title, '已收到，正在处理…');
  assert.deepEqual(env.asked, [{ sessionId: 'session-card', text: '继续处理' }]);

  const ack = env.sent.find((entry) => entry.content.startsWith(ACK_TEXT));
  assert.ok(ack, 'ack was sent to the card chat');
  assert.equal(ack.chatId, 'alice');
  assert.match(ack.content, /报表确认/);

  // Turn 1 was the last completed one; the injected prompt opens turn 2.
  env.ctx.emit('session/event', env.session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
  await waitFor(() => env.sent.some((entry) => entry.content.includes('卡片操作完成')));
  const answer = env.sent.find((entry) => entry.content.includes('卡片操作完成'));
  assert.equal(answer.chatId, 'alice');
  assert.match(answer.content, /报表确认/);
  assert.equal(env.status.snapshot().counters.cards, 1);
  assert.equal(env.status.snapshot().recent.some((entry) => entry.type === 'card' && entry.direction === 'out'), true);
  env.state.dispose();
  env.router.dispose();
});

test('a click while a turn is already running answers at that turn end', async (t) => {
  const env = setup(t, { projection: { lastTurn: 3, openTurnStartSeq: 99 } });
  const taskId = makeCard(env);
  await env.router.handleCardEvent(cardEvent(taskId));

  // Older turn ends are ignored.
  env.ctx.emit('session/event', env.session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(env.sent.some((entry) => entry.content.includes('卡片操作完成')), false);

  env.ctx.emit('session/event', env.session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } });
  await waitFor(() => env.sent.some((entry) => entry.content.includes('卡片操作完成')));
  env.state.dispose();
  env.router.dispose();
});

test('a resumed (previously not live) session answers on its first turn end', async (t) => {
  const env = setup(t, { noAgents: true });
  const taskId = makeCard(env);
  await env.router.handleCardEvent(cardEvent(taskId));
  assert.ok(env.asked.some((entry) => entry.sessionId === 'session-card'));

  env.ctx.emit('session/event', env.session, { type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } });
  await waitFor(() => env.sent.some((entry) => entry.content.includes('卡片操作完成')));
  env.state.dispose();
  env.router.dispose();
});

test('an error turn is reported instead of silently dropped', async (t) => {
  const env = setup(t);
  const taskId = makeCard(env);
  await env.router.handleCardEvent(cardEvent(taskId));
  env.ctx.emit('session/event', env.session, {
    type: 'turn/end',
    data: { turn: 2, reason: { kind: 'error', error: { message: '模型调用超时' } } },
  });
  await waitFor(() => env.sent.some((entry) => entry.content.includes('处理失败')));
  assert.match(env.sent.find((entry) => entry.content.includes('处理失败')).content, /模型调用超时/);
  env.state.dispose();
  env.router.dispose();
});

test('a dead card click reports it and never registers a pending turn', async (t) => {
  const env = setup(t, { promptOk: false });
  const taskId = makeCard(env);
  await env.router.handleCardEvent(cardEvent(taskId));
  assert.equal(env.sent.some((entry) => entry.content.includes('卡片已失效')), true);

  env.ctx.emit('session/event', env.session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(env.sent.some((entry) => entry.content.includes('卡片操作完成')), false);
  env.state.dispose();
  env.router.dispose();
});

test('an unknown card id reports it as expired', async (t) => {
  const env = setup(t);
  await env.router.handleCardEvent(cardEvent('wecom_missing'));
  assert.equal(env.sent.some((entry) => entry.content.includes('卡片已失效')), true);
  assert.equal(env.cardsUpdated.length, 0);
  env.state.dispose();
  env.router.dispose();
});

test('a card without a prompt only updates the card', async (t) => {
  const env = setup(t);
  const taskId = env.cards.create({
    chatId: 'alice',
    sessionId: 'session-card',
    buttons: [{ text: '知道了', key: 'go' }],
    title: '通知',
  });
  await env.router.handleCardEvent(cardEvent(taskId));
  assert.equal(env.cardsUpdated[0].card.main_title.title, '已收到操作');
  assert.equal(env.asked.length, 0);
  assert.equal(env.sent.some((entry) => entry.content.startsWith(ACK_TEXT)), false);
  env.state.dispose();
  env.router.dispose();
});

test('dispose clears the pending card reply and its timers', async (t) => {
  const env = setup(t);
  const taskId = makeCard(env);
  await env.router.handleCardEvent(cardEvent(taskId));
  const before = env.sent.length;
  env.router.dispose();
  env.ctx.emit('session/event', env.session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(env.sent.length, before);
  env.state.dispose();
});
