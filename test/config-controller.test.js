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

function setup(t, overrides = {}) {
  const home = tempDir(t);
  const configFile = path.join(home, 'wecom', 'config.json');
  const credentialsFile = path.join(home, 'wecom', 'credentials.json');
  const state = { config: {}, credentials: { botId: '', secret: '' } };
  const controller = createConfigController({
    env: { DSH_HOME: home, ...(overrides.env ?? {}) },
    configFile,
    credentialsFile,
    loaderConfig: overrides.loaderConfig ?? {},
    devMode: Boolean(overrides.devMode),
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
  assert.equal(view.config.inbound.mergeWindowMs, 800);
  assert.equal(view.config.outbound.autoSendFiles, true);
  assert.equal(view.config.outbound.autoSendScan, 'inbox');
  assert.deepEqual(view.config.commands.workspace.keywords, ['工作区', '/workspace', '切换工作区']);
  assert.equal(JSON.stringify(view.config).includes('"secret"'), false);
});

test('inbound.mergeWindowMs round-trips through config.json into view()', (t) => {
  const { controller, configFile, credentialsFile } = setup(t);
  const saved = controller.save({ inbound: { mergeWindowMs: 250 } });
  assert.equal(saved.sanitized.inbound.mergeWindowMs, 250);
  assert.equal(saved.view.config.inbound.mergeWindowMs, 250);
  const local = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.equal(local.inbound.mergeWindowMs, 250);

  // A fresh controller reads the persisted value back from the local config file.
  const reopened = createConfigController({
    env: { DSH_HOME: path.dirname(path.dirname(configFile)) },
    configFile,
    credentialsFile,
    loaderConfig: {},
    getState: () => ({ config: {}, credentials: { botId: '', secret: '' } }),
    log: { info() {}, warn() {}, error() {}, debug() {} },
  });
  assert.equal(reopened.view().config.inbound.mergeWindowMs, 250);

  // Loader patch still wins over the local overlay, matching the documented precedence.
  const patched = createConfigController({
    env: { DSH_HOME: path.dirname(path.dirname(configFile)) },
    configFile,
    credentialsFile,
    loaderConfig: { inbound: { mergeWindowMs: 1000 } },
    getState: () => ({ config: {}, credentials: { botId: '', secret: '' } }),
    log: { info() {}, warn() {}, error() {}, debug() {} },
  });
  assert.equal(patched.view().config.inbound.mergeWindowMs, 1000);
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

test('view reports devMode so the panel can hide the code-reload button', (t) => {
  assert.equal(setup(t).controller.view().devMode, false);
  assert.equal(setup(t, { devMode: true }).controller.view().devMode, true);
});

test('saving env-provided credentials does not copy them to credentials.json', (t) => {
  const env = { WECOM_BOT_ID: 'env-bot', WECOM_BOT_SECRET: 'env-secret' };
  const { controller, credentialsFile } = setup(t, { env });
  const view = controller.view();
  // The form is prefilled with the effective (env) credential.
  assert.equal(view.configured, true);
  assert.equal(view.credentialSource, 'env');
  assert.equal(view.botId, 'env-bot');
  assert.equal(view.secret, 'env-secret');

  // Every save posts the displayed secret back; that must not leak env creds to disk.
  const saved = controller.save({ bot: { botId: 'env-bot', secret: 'env-secret' } });
  assert.equal(saved.credentialsWritten, false);
  assert.equal(saved.credentialWriteSkipped, true);
  assert.equal(fs.existsSync(credentialsFile), false);

  // A genuinely new secret is still persisted.
  const changed = controller.save({ bot: { botId: 'env-bot', secret: 'rotated-secret' } });
  assert.equal(changed.credentialsWritten, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(credentialsFile, 'utf8')), {
    botId: 'env-bot',
    secret: 'rotated-secret',
  });
});
