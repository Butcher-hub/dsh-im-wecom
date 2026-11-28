import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStateStore } from '../lib/state-store.js';

function tempFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'state.json') };
}

const log = { debug() {}, info() {}, warn() {}, error() {} };

test('session mapping and dedupe survive a reload', (t) => {
  const { file } = tempFile(t);
  const store = createStateStore({ file, log, saveDelayMs: 1 });
  store.setSession('single:alice', { sessionId: 'session-1', chatId: 'alice', chatType: 'single', workspace: 'C:\\ws' });
  assert.equal(store.getSession('single:alice').sessionId, 'session-1');
  assert.equal(store.getSessionBySessionId('session-1').chatKey, 'single:alice');
  assert.equal(store.isBridgeSession('session-1'), true);
  assert.equal(store.isBridgeSession('other'), false);
  assert.equal(store.rememberMsgId('m1'), true);
  assert.equal(store.rememberMsgId('m1'), false);
  store.setLastGroupChat('chat-9');
  store.flush();

  const reloaded = createStateStore({ file, log, saveDelayMs: 1 });
  assert.equal(reloaded.getSession('single:alice').chatId, 'alice');
  assert.equal(reloaded.lastGroupChatId, 'chat-9');
  assert.equal(reloaded.rememberMsgId('m1'), false);
  assert.equal(reloaded.rememberMsgId('m2'), true);
  assert.equal(reloaded.chatCount, 1);
  reloaded.dispose();
  store.dispose();
});

test('corrupt state is backed up and replaced with empty state', (t) => {
  const { dir, file } = tempFile(t);
  fs.writeFileSync(file, '{broken');
  const store = createStateStore({ file, log, saveDelayMs: 1 });
  assert.equal(store.chatCount, 0);
  const backups = fs.readdirSync(dir).filter((name) => name.includes('.corrupt-'));
  assert.equal(backups.length, 1);
  store.dispose();
});

test('recent message dedupe is capped', (t) => {
  const { file } = tempFile(t);
  const store = createStateStore({ file, log, saveDelayMs: 1 });
  for (let index = 0; index < 260; index += 1) store.rememberMsgId(`msg-${index}`);
  assert.equal(store.snapshot().recentMsgCount, 200);
  assert.equal(store.rememberMsgId('msg-259'), false);
  assert.equal(store.rememberMsgId('msg-0'), true);
  store.dispose();
});

test('per-message session mappings stay bounded', (t) => {
  const { file } = tempFile(t);
  const store = createStateStore({ file, log, saveDelayMs: 1, now: () => 1700000000000 });
  for (let index = 0; index < 620; index += 1) {
    store.setSession(`single:alice#msg-${index}`, {
      sessionId: `session-${index}`,
      chatId: 'alice',
      chatType: 'single',
      workspace: 'C:\\ws',
    });
  }
  assert.equal(store.chatCount, 500);
  // The newest mapping survives, the oldest is pruned.
  assert.equal(store.getSession('single:alice#msg-619').sessionId, 'session-619');
  assert.equal(store.getSession('single:alice#msg-0'), null);
  store.dispose();
});
