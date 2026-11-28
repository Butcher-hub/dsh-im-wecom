import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../lib/config.js';
import { createStateStore } from '../lib/state-store.js';
import { createStatus } from '../lib/status.js';
import { createCardStore } from '../lib/cards.js';
import { registerTools } from '../lib/tools.js';

const log = { debug() {}, info() {}, warn() {}, error() {} };

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-tools-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t, { outbox } = {}) {
  const workspace = tempDir(t);
  const { config } = normalizeConfig(
    { inbound: { workspace }, outbound: { maxUploadBytes: 1024 } },
    { DSH_HOME: path.join(workspace, '.home') },
  );
  const status = createStatus({ config, log, credentialSource: 'file' });
  const state = createStateStore({ file: path.join(workspace, '.state', 'state.json'), log, saveDelayMs: 1 });
  state.setSession('single:alice', { sessionId: 's1', chatId: 'alice', chatType: 'single', workspace });
  state.flush();
  const cards = createCardStore({ config, log });
  const sent = [];
  const media = [];
  const cardCalls = [];
  const connection = {
    isReady: true,
    state: { phase: 'authenticated', botIdMasked: 'bot***1234' },
    async sendMarkdown(chatId, content) {
      sent.push({ chatId, content });
    },
    async sendMedia(chatId, mediaType, buffer, filename) {
      media.push({ chatId, mediaType, bytes: buffer.length, filename });
      return { mediaId: 'media-1' };
    },
    async sendCard(chatId, templateCard) {
      cardCalls.push({ chatId, templateCard });
    },
  };
  const definitions = new Map();
  const ctx = {
    tools: {
      register(definition) {
        definitions.set(definition.name, definition);
        return () => definitions.delete(definition.name);
      },
    },
    get(name) {
      if (name === 'workingDirectory') return { get: () => workspace };
      return undefined;
    },
  };
  const bridge = {
    resolveWorkspace: () => workspace,
    async ensureAgent() {
      throw new Error('not used');
    },
    async ask() {
      return '';
    },
    isBridgeSession: () => true,
  };
  const unregister = registerTools({
    ctx,
    config,
    log,
    state,
    status,
    bridge,
    cards,
    getConnection: () => connection,
    outbox,
  });
  return { workspace, config, state, status, cards, definitions, sent, media, cardCalls, unregister };
}

const exec = { agent: { session: { id: 's1' } } };

test('registers four tools with valid schemas', (t) => {
  const env = setup(t);
  assert.deepEqual(
    [...env.definitions.keys()].sort(),
    ['wecom_send_card', 'wecom_send_file', 'wecom_send_message', 'wecom_status'],
  );
  for (const definition of env.definitions.values()) {
    assert.equal(definition.parameters.type, 'object');
    assert.equal(typeof definition.output.render, 'function');
    assert.equal(typeof definition.execute, 'function');
    assert.ok(Number.isFinite(definition.timeoutMs));
  }
  env.unregister();
  assert.equal(env.definitions.size, 0);
});

test('wecom_send_message resolves the bound chat and records status', async (t) => {
  const env = setup(t);
  const result = await env.definitions.get('wecom_send_message').execute({ text: '**hello**' }, exec);
  assert.equal(result.ok, true);
  assert.equal(result.chatId, 'alice');
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].content, '**hello**');
  assert.equal(env.status.snapshot().counters.replied, 0);
  assert.equal(env.status.snapshot().recent[0].direction, 'out');
  env.unregister();
});

test('wecom_send_message requires content and a target', async (t) => {
  const env = setup(t);
  await assert.rejects(env.definitions.get('wecom_send_message').execute({}, exec), /需要提供/);
  await assert.rejects(
    env.definitions.get('wecom_send_message').execute({ text: 'x' }, { agent: { session: { id: 'unknown' } } }),
    /未指定 chat_id/,
  );
  env.unregister();
});

test('wecom_send_file uploads workspace files and rejects outside paths', async (t) => {
  const env = setup(t);
  const file = path.join(env.workspace, 'report.txt');
  fs.writeFileSync(file, 'hello');
  const result = await env.definitions.get('wecom_send_file').execute({ path: 'report.txt' }, exec);
  assert.equal(result.ok, true);
  assert.equal(result.chatId, 'alice');
  assert.equal(result.bytes, 5);
  assert.equal(env.media.length, 1);
  assert.equal(env.media[0].mediaType, 'file');
  assert.equal(env.media[0].filename, 'report.txt');
  assert.equal(env.status.snapshot().counters.filesOut, 1);

  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-outside-'));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  const outside = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(outside, 'secret');
  await assert.rejects(
    env.definitions.get('wecom_send_file').execute({ path: outside }, exec),
    /路径超出工作区/,
  );
  await assert.rejects(env.definitions.get('wecom_send_file').execute({ path: 'missing.txt' }, exec), /文件不存在/);
  env.unregister();
});

test('wecom_send_file queues files while a turn is active', async (t) => {
  const buffered = [];
  const outbox = {
    isTurnActive: () => true,
    bufferOutboundFile(chatKey, file) {
      buffered.push({ chatKey, file });
    },
  };
  const env = setup(t, { outbox });
  const file = path.join(env.workspace, 'converted.pdf');
  fs.writeFileSync(file, '%PDF-1.4');
  const result = await env.definitions.get('wecom_send_file').execute({ path: 'converted.pdf' }, exec);
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  assert.equal(env.media.length, 0);
  assert.equal(buffered.length, 1);
  assert.equal(buffered[0].chatKey, 'single:alice');
  assert.equal(buffered[0].file.filename, 'converted.pdf');
  env.unregister();
});

test('wecom_send_card registers a task and sends a button card', async (t) => {
  const env = setup(t);
  const result = await env.definitions.get('wecom_send_card').execute(
    { title: '请确认', text: '选择下一步', buttons: [{ text: '继续', key: 'go', prompt: '继续处理' }] },
    exec,
  );
  assert.equal(result.ok, true);
  assert.equal(result.buttons, 1);
  assert.equal(env.cards.size, 1);
  assert.equal(env.cardCalls.length, 1);
  assert.equal(env.cardCalls[0].templateCard.card_type, 'button_interaction');
  assert.deepEqual(env.cardCalls[0].templateCard.button_list, [{ text: '继续', key: 'go', style: 1 }]);
  assert.ok(env.cards.get(result.taskId));
  env.unregister();
});

test('wecom_status reports connection and counters without secrets', async (t) => {
  const env = setup(t);
  env.status.setConnection({ phase: 'authenticated', botIdMasked: 'bot***1234' });
  const result = await env.definitions.get('wecom_status').execute({}, exec);
  assert.equal(result.ok, true);
  assert.equal(result.connection.phase, 'authenticated');
  assert.equal(result.bridge.chatCount, 1);
  assert.equal(result.paths.workspace, env.workspace);
  assert.deepEqual(result.runtime, {});
  assert.equal(result.lastSendError, null);
  assert.ok(!JSON.stringify(result).includes('secret'));
  env.unregister();
});

test('wecom_status exposes runtime queues and the last send error', async (t) => {
  const env = setup(t);
  env.status.setRuntimeInfo(() => ({ activeTurns: 2, queueDepth: 3, pendingChats: 1 }));
  env.status.setSendError('发送失败：企业微信连接已断开');
  const result = await env.definitions.get('wecom_status').execute({}, exec);
  assert.deepEqual(result.runtime, { activeTurns: 2, queueDepth: 3, pendingChats: 1 });
  assert.equal(result.lastSendError.message, '发送失败：企业微信连接已断开');
  assert.ok(Number.isFinite(result.lastSendError.time));
  assert.ok(!JSON.stringify(result).includes('secret'));
  env.unregister();
});
