import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from '../lib/config.js';
import { createStatus, registerStatusRoute, maskChatKey } from '../lib/status.js';

const log = { debug() {}, info() {}, warn() {}, error() {} };

test('snapshot redacts chat keys and never carries credentials', () => {
  const { config } = normalizeConfig({}, { DSH_HOME: '/tmp/wecom-status-test' });
  const status = createStatus({ config, log, now: () => 1700000000000, credentialSource: 'file' });
  status.setConnection({ phase: 'authenticated', botIdMasked: 'bot***1234' });
  status.setError('boom');
  status.inc('received');
  status.inc('filesIn', 2);
  status.record({ direction: 'in', chatKey: 'single:alice-secret-id', chatType: 'single', type: 'text', summary: 'hi', status: 'replied' });
  const snapshot = status.snapshot();
  assert.equal(snapshot.connection.phase, 'authenticated');
  assert.equal(snapshot.connection.lastError.message, 'boom');
  assert.equal(snapshot.counters.received, 1);
  assert.equal(snapshot.counters.filesIn, 2);
  assert.equal(snapshot.recent[0].chatKey, 'single:alic***t-id');
  assert.equal(snapshot.config.credentialSource, 'file');
  assert.deepEqual(snapshot.runtime, {});
  assert.equal(snapshot.lastSendError, null);
  assert.ok(!JSON.stringify(snapshot).includes('alice-secret-id'));
});

test('runtime info and the last send error are exposed in the snapshot', () => {
  const { config } = normalizeConfig({}, { DSH_HOME: '/tmp/wecom-status-runtime' });
  const status = createStatus({ config, log, now: () => 1700000000001 });
  assert.deepEqual(status.snapshot().runtime, {});
  assert.equal(status.snapshot().lastSendError, null);

  status.setRuntimeInfo(() => ({ activeTurns: 2, queueDepth: 3, pendingChats: 1 }));
  status.setSendError('发送失败：企业微信连接已断开');
  const snapshot = status.snapshot();
  assert.deepEqual(snapshot.runtime, { activeTurns: 2, queueDepth: 3, pendingChats: 1 });
  assert.deepEqual(snapshot.lastSendError, {
    message: '发送失败：企业微信连接已断开',
    time: 1700000000001,
  });

  // A successful send clears it again.
  status.setSendError(null);
  assert.equal(status.snapshot().lastSendError, null);

  // Long errors are capped before they reach the settings panel.
  status.setSendError('长'.repeat(300));
  assert.equal(status.snapshot().lastSendError.message.length, 200);

  // A missing or broken runtime provider must degrade to `{}`, not throw.
  status.setRuntimeInfo(null);
  assert.deepEqual(status.snapshot().runtime, {});
  status.setRuntimeInfo(() => {
    throw new Error('boom');
  });
  assert.deepEqual(status.snapshot().runtime, {});
});

test('runtime provider is read again on every snapshot', () => {
  const { config } = normalizeConfig({}, { DSH_HOME: '/tmp/wecom-status-runtime-live' });
  const status = createStatus({ config, log });
  let activeTurns = 0;
  status.setRuntimeInfo(() => ({ activeTurns }));
  assert.equal(status.snapshot().runtime.activeTurns, 0);
  activeTurns = 5;
  assert.equal(status.snapshot().runtime.activeTurns, 5);
});

test('maskChatKey masks the id part only', () => {
  assert.equal(maskChatKey('group:abcdefghijkl'), 'group:abcd***ijkl');
  assert.equal(maskChatKey(''), '');
});

function mockResponse() {
  return {
    statusCode: 0,
    headers: null,
    body: '',
    writeHead(code, headers) {
      this.statusCode = code;
      this.headers = headers;
    },
    end(body) {
      if (body !== undefined) this.body = body;
    },
  };
}

test('status route serves JSON for GET and rejects other methods', () => {
  const { config } = normalizeConfig({}, { DSH_HOME: '/tmp/wecom-status-route' });
  const status = createStatus({ config, log, now: () => 1700000000000 });
  status.setConnection({ phase: 'connecting' });
  let handler = null;
  const ctx = {
    get(name) {
      if (name !== 'webServer') return undefined;
      return {
        register(route) {
          handler = route.handler;
          return () => {
            handler = null;
          };
        },
      };
    },
  };
  const dispose = registerStatusRoute({ ctx, config, status, log });
  assert.equal(typeof handler, 'function');

  const getResponse = mockResponse();
  handler({ method: 'GET' }, getResponse);
  assert.equal(getResponse.statusCode, 200);
  const parsed = JSON.parse(getResponse.body);
  assert.equal(parsed.connection.phase, 'connecting');

  const postResponse = mockResponse();
  handler({ method: 'POST' }, postResponse);
  assert.equal(postResponse.statusCode, 405);

  dispose();
  assert.equal(handler, null);
});

test('status route registration is skipped when no web server exists', () => {
  const { config } = normalizeConfig({}, { DSH_HOME: '/tmp/wecom-status-none' });
  const status = createStatus({ config, log });
  const dispose = registerStatusRoute({ ctx: { get: () => undefined }, config, status, log });
  assert.equal(typeof dispose, 'function');
  dispose();
});
