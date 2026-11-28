import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dshHome, deepMerge, maskId, normalizeConfig, readCredentialsFile } from '../lib/config.js';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('defaults are complete and credentials are unconfigured without input', (t) => {
  const home = tempDir(t);
  const result = normalizeConfig({}, { DSH_HOME: home });
  assert.equal(result.configured, false);
  assert.equal(result.credentialSource, 'none');
  assert.equal(result.credentialsFile, path.join(home, 'wecom', 'credentials.json'));
  assert.equal(result.config.inbound.scope, 'per-chat');
  assert.equal(result.config.reply.maxBytes, 20000);
  assert.equal(result.config.outbound.maxUploadBytes, 52428800);
  assert.deepEqual(result.warnings, []);
});

test('config credentials take precedence over environment and file', (t) => {
  const home = tempDir(t);
  const dir = path.join(home, 'wecom');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify({ botId: 'file-bot', secret: 'file-secret' }));
  const fromFile = normalizeConfig({}, { DSH_HOME: home });
  assert.equal(fromFile.configured, true);
  assert.equal(fromFile.credentialSource, 'file');
  assert.equal(fromFile.credentials.botId, 'file-bot');

  const fromEnv = normalizeConfig({}, { DSH_HOME: home, WECOM_BOT_ID: 'env-bot', WECOM_BOT_SECRET: 'env-secret' });
  assert.equal(fromEnv.credentials.botId, 'env-bot');
  assert.equal(fromEnv.credentialSource, 'env');

  const fromConfig = normalizeConfig(
    { bot: { botId: 'cfg-bot', secret: 'cfg-secret' } },
    { DSH_HOME: home, WECOM_BOT_ID: 'env-bot', WECOM_BOT_SECRET: 'env-secret' },
  );
  assert.equal(fromConfig.credentials.botId, 'cfg-bot');
  assert.equal(fromConfig.credentialSource, 'config');
});

test('invalid values fall back with warnings instead of throwing', () => {
  const result = normalizeConfig({
    inbound: { scope: 'nope', inboxDir: '../escape' },
    reply: { maxBytes: 999999 },
    log: { level: 'verbose' },
  }, { DSH_HOME: os.tmpdir() });
  assert.equal(result.config.inbound.scope, 'per-chat');
  assert.equal(result.config.inbound.inboxDir, 'wecom-inbox');
  assert.equal(result.config.reply.maxBytes, 20000);
  assert.equal(result.config.log.level, 'info');
  assert.ok(result.warnings.length >= 2);
});

test('deep merge keeps nested defaults and replaces arrays', () => {
  const merged = deepMerge({ a: { b: 1, c: 2 }, list: [1, 2] }, { a: { c: 3 }, list: [9] });
  assert.deepEqual(merged, { a: { b: 1, c: 3 }, list: [9] });
});

test('maskId never exposes the whole secret-like identifier', () => {
  assert.equal(maskId('aibf1234-5678-90ab-cdef-123450xkK'), 'aibf***0xkK');
  assert.equal(maskId('short'), 's***t');
  assert.equal(maskId(''), '');
});

test('readCredentialsFile rejects malformed content', (t) => {
  const home = tempDir(t);
  const file = path.join(home, 'credentials.json');
  fs.writeFileSync(file, '{not json');
  assert.equal(readCredentialsFile(file), null);
  fs.writeFileSync(file, JSON.stringify({ botId: 'only-id' }));
  assert.equal(readCredentialsFile(file), null);
  fs.writeFileSync(file, JSON.stringify({ bot_id: 'id', secret: 's' }));
  assert.deepEqual(readCredentialsFile(file), { botId: 'id', secret: 's' });
});

test('dshHome prefers DSH_HOME', () => {
  assert.equal(dshHome({ DSH_HOME: 'C:\\custom' }), 'C:\\custom');
});
