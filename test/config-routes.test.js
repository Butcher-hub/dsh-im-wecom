import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { registerConfigRoutes, isAllowedOrigin } from '../lib/config-routes.js';

function fakeWebServer(routes) {
  return {
    getOrigin: () => 'http://127.0.0.1:43129',
    register(route) {
      routes.push(route);
      return () => {
        const index = routes.indexOf(route);
        if (index >= 0) routes.splice(index, 1);
      };
    },
  };
}

function fakeResponse() {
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

function fakeRequest({ method = 'GET', headers = {}, body = '' } = {}) {
  const request = Readable.from(body ? [Buffer.from(body)] : []);
  request.method = method;
  request.headers = headers;
  return request;
}

function setup() {
  const routes = [];
  const savedPatches = [];
  const controller = {
    view: () => ({ ok: true, configured: false, botId: '', hasSecret: false, config: { inbound: {} } }),
    save: (patch) => {
      savedPatches.push(patch);
      return {
        normalized: { config: {} },
        credentialsWritten: Boolean(patch.bot?.secret),
        view: { ok: true, configured: true, botId: patch.bot?.botId ?? 'bot', hasSecret: true, config: { inbound: {} } },
      };
    },
  };
  const release = registerConfigRoutes({
    webCtx: { get: () => fakeWebServer(routes) },
    log: { info() {}, warn() {}, error() {}, debug() {} },
    controller,
    applyConfig: async () => ({ restarted: true }),
  });
  return { routes, savedPatches, release };
}

test('GET returns the form view', async () => {
  const { routes } = setup();
  assert.equal(routes.length, 1);
  const response = fakeResponse();
  await routes[0].handler(fakeRequest({ method: 'GET' }), response);
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.hasSecret, false);
});

test('POST with UI headers saves and applies the patch', async () => {
  const { routes, savedPatches } = setup();
  const response = fakeResponse();
  await routes[0].handler(
    fakeRequest({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dsh-wecom-ui': '1',
        origin: 'http://127.0.0.1:43129',
      },
      body: JSON.stringify({ bot: { botId: 'bot-1', secret: 's' }, inbound: { workspace: 'C:\\ws' } }),
    }),
    response,
  );
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.restarted, true);
  assert.equal(body.credentialsWritten, true);
  assert.equal(savedPatches.length, 1);
});

test('POST rejects missing UI header, wrong content type and foreign origin', async () => {
  const { routes } = setup();
  const cases = [
    [{ 'content-type': 'application/json' }, 403],
    [{ 'x-dsh-wecom-ui': '1' }, 415],
    [{ 'content-type': 'application/json', 'x-dsh-wecom-ui': '1', origin: 'https://evil.example' }, 403],
  ];
  for (const [headers, expected] of cases) {
    const response = fakeResponse();
    await routes[0].handler(fakeRequest({ method: 'POST', headers, body: '{}' }), response);
    assert.equal(response.statusCode, expected);
  }
});

test('POST rejects malformed JSON and unsupported methods', async () => {
  const { routes } = setup();
  const badJson = fakeResponse();
  await routes[0].handler(
    fakeRequest({
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dsh-wecom-ui': '1' },
      body: '{broken',
    }),
    badJson,
  );
  assert.equal(badJson.statusCode, 400);

  const method = fakeResponse();
  await routes[0].handler(fakeRequest({ method: 'DELETE' }), method);
  assert.equal(method.statusCode, 405);
});

test('origin guard allows same-origin and absent origins only', () => {
  const allowed = new Set(['http://127.0.0.1:43129', 'http://localhost:43129']);
  assert.equal(isAllowedOrigin(undefined, allowed), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:43129', allowed), true);
  assert.equal(isAllowedOrigin('https://evil.example', allowed), false);
});
