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
  assert.ok(!JSON.stringify(snapshot).includes('alice-secret-id'));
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
