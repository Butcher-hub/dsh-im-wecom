import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createConfigController, sanitizeConfigPatch } from '../lib/config-controller.js';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-form-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t) {
  const home = tempDir(t);
  const configFile = path.join(home, 'wecom', 'config.json');
  const credentialsFile = path.join(home, 'wecom', 'credentials.json');
  const state = { config: {}, credentials: { botId: '', secret: '' } };
  const controller = createConfigController({
    env: { DSH_HOME: home },
    configFile,
    credentialsFile,
    loaderConfig: {},
    getState: () => state,
    log: { info() {}, warn() {}, error() {}, debug() {} },
  });
  return { home, configFile, credentialsFile, state, controller };
}

test('view exposes effective config and the plaintext secret for the local form', (t) => {
  const { controller } = setup(t);
  const view = controller.view();
  assert.equal(view.configured, false);
  assert.equal(view.hasSecret, false);
  assert.equal(view.secret, '');
  assert.equal(view.config.inbound.scope, 'per-chat');
  assert.equal(JSON.stringify(view.config).includes('"secret"'), false);
});

test('save writes config.json and credentials.json atomically', (t) => {
  const { controller, configFile, credentialsFile } = setup(t);
  const saved = controller.save({
    bot: { botId: 'bot-123', secret: 'super-secret' },
    inbound: {
      workspace: 'C:\\workspace',
      maxFileBytes: 1048576,
    },
    reply: { ackText: '处理中' },
    notify: { enabled: true, chatId: 'chat-1' },
    unknownKey: 'ignored',
  });
  assert.equal(saved.credentialsWritten, true);
  assert.equal(saved.normalized.configured, true);
  assert.equal(saved.view.botId, 'bot-123');
  assert.equal(saved.view.hasSecret, true);
  assert.equal(saved.view.config.inbound.workspace, 'C:\\workspace');
  assert.equal(saved.view.config.reply.ackText, '处理中');
  assert.equal(saved.view.config.notify.enabled, true);
  assert.equal(saved.view.secret, 'super-secret');
  assert.ok(!JSON.stringify(saved.view.config).includes('super-secret'));

  const local = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.equal(local.bot.botId, 'bot-123');
  assert.equal('secret' in local.bot, false);
  const credentials = JSON.parse(fs.readFileSync(credentialsFile, 'utf8'));
  assert.deepEqual(credentials, { botId: 'bot-123', secret: 'super-secret' });
});

test('saving without a secret keeps the existing credential', (t) => {
  const { controller, credentialsFile, state } = setup(t);
  controller.save({ bot: { botId: 'bot-1', secret: 'secret-1' } });
  state.credentials = { botId: 'bot-1', secret: 'secret-1' };
  const saved = controller.save({ reply: { ackText: '继续' } });
  assert.equal(saved.credentialsWritten, false);
  const credentials = JSON.parse(fs.readFileSync(credentialsFile, 'utf8'));
  assert.deepEqual(credentials, { botId: 'bot-1', secret: 'secret-1' });
});

test('invalid values are written but normalized back to safe defaults', (t) => {
  const { controller } = setup(t);
  const saved = controller.save({ reply: { maxBytes: 999999 }, inbound: { scope: 'nope' } });
  assert.equal(saved.view.config.reply.maxBytes, 20000);
  assert.equal(saved.view.config.inbound.scope, 'per-chat');
  assert.ok(saved.view.warnings.length >= 1);
});

test('sanitizer drops unknown keys and dangerous shapes', () => {
  assert.deepEqual(sanitizeConfigPatch({ __proto__: { polluted: true }, foo: 1 }), {});
  const clean = sanitizeConfigPatch({
    inbound: { allowUserIds: [' a ', '', 3], allowAll: 'yes', maxFileBytes: '42' },
    notify: { scope: 'all', onError: true },
    log: { level: 'debug', extra: 1 },
  });
  assert.equal(clean.inbound, undefined);
  assert.equal(clean.notify.scope, 'all');
  assert.deepEqual(clean.log, { level: 'debug' });
});
