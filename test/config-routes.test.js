import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { registerConfigRoutes, isAllowedOrigin } from '../lib/config-routes.js';

const ORIGIN = 'http://127.0.0.1:43129';
const CONFIG_PATH = '/dsh-wecom/config';
const RECONNECT_PATH = '/dsh-wecom/reconnect';

function fakeWebServer(routes) {
  return {
    getOrigin: () => ORIGIN,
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

function routeFor(routes, path) {
  const route = routes.find((item) => item.path === path);
  assert.ok(route, `route ${path} is not registered`);
  return route;
}

function uiHeaders(extra = {}) {
  return {
    'content-type': 'application/json',
    'x-dsh-wecom-ui': '1',
    origin: ORIGIN,
    ...extra,
  };
}

function setup(overrides = {}) {
  const routes = [];
  const savedPatches = [];
  const reconnectCalls = [];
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
    reconnect: async () => {
      reconnectCalls.push(Date.now());
      return { restarted: true, phase: 'authenticated' };
    },
    ...overrides,
  });
  return { routes, savedPatches, reconnectCalls, release };
}

test('GET returns the form view', async () => {
  const { routes } = setup();
  assert.equal(routes.length, 2);
  const response = fakeResponse();
  await routeFor(routes, CONFIG_PATH).handler(fakeRequest({ method: 'GET' }), response);
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.hasSecret, false);
});

test('POST with UI headers saves and applies the patch', async () => {
  const { routes, savedPatches } = setup();
  const response = fakeResponse();
  await routeFor(routes, CONFIG_PATH).handler(
    fakeRequest({
      method: 'POST',
      headers: uiHeaders(),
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
    await routeFor(routes, CONFIG_PATH).handler(fakeRequest({ method: 'POST', headers, body: '{}' }), response);
    assert.equal(response.statusCode, expected);
  }
});

test('POST rejects malformed JSON and unsupported methods', async () => {
  const { routes } = setup();
  const configRoute = routeFor(routes, CONFIG_PATH);
  const badJson = fakeResponse();
  await configRoute.handler(
    fakeRequest({
      method: 'POST',
      headers: uiHeaders(),
      body: '{broken',
    }),
    badJson,
  );
  assert.equal(badJson.statusCode, 400);

  const method = fakeResponse();
  await configRoute.handler(fakeRequest({ method: 'DELETE' }), method);
  assert.equal(method.statusCode, 405);
});

test('POST /dsh-wecom/reconnect restarts the connection through the injected callback', async () => {
  const { routes, reconnectCalls } = setup();
  const response = fakeResponse();
  await routeFor(routes, RECONNECT_PATH).handler(
    fakeRequest({ method: 'POST', headers: uiHeaders(), body: '{}' }),
    response,
  );
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.restarted, true);
  assert.equal(body.phase, 'authenticated');
  assert.equal(typeof body.durationMs, 'number');
  assert.equal(reconnectCalls.length, 1);
});

test('POST /dsh-wecom/reconnect applies the same guard as the config route', async () => {
  const { routes, reconnectCalls } = setup();
  const reconnectRoute = routeFor(routes, RECONNECT_PATH);
  const cases = [
    // Missing x-dsh-wecom-ui
    [{ 'content-type': 'application/json', origin: ORIGIN }, 403],
    // Foreign origin
    [{ 'content-type': 'application/json', 'x-dsh-wecom-ui': '1', origin: 'https://evil.example' }, 403],
    // Not JSON
    [{ 'content-type': 'text/plain', 'x-dsh-wecom-ui': '1', origin: ORIGIN }, 415],
  ];
  for (const [headers, expected] of cases) {
    const response = fakeResponse();
    await reconnectRoute.handler(fakeRequest({ method: 'POST', headers, body: '{}' }), response);
    assert.equal(response.statusCode, expected);
  }
  // No guard rejection may reach the restart callback.
  assert.equal(reconnectCalls.length, 0);

  const badJson = fakeResponse();
  await reconnectRoute.handler(
    fakeRequest({ method: 'POST', headers: uiHeaders(), body: '{broken' }),
    badJson,
  );
  assert.equal(badJson.statusCode, 400);

  const wrongMethod = fakeResponse();
  await reconnectRoute.handler(fakeRequest({ method: 'GET' }), wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(reconnectCalls.length, 0);
});

test('POST /dsh-wecom/reconnect reports a failed restart as an error response', async () => {
  const { routes } = setup({
    reconnect: async () => {
      throw new Error('boom');
    },
  });
  const response = fakeResponse();
  await routeFor(routes, RECONNECT_PATH).handler(
    fakeRequest({ method: 'POST', headers: uiHeaders(), body: '{}' }),
    response,
  );
  assert.equal(response.statusCode, 500);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
  assert.match(body.error, /重新连接失败/);
});

test('POST /dsh-wecom/reconnect returns 501 when no callback is wired', async () => {
  const { routes } = setup({ reconnect: undefined });
  const response = fakeResponse();
  await routeFor(routes, RECONNECT_PATH).handler(
    fakeRequest({ method: 'POST', headers: uiHeaders(), body: '{}' }),
    response,
  );
  assert.equal(response.statusCode, 501);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, false);
});

test('release disposes both registered routes', () => {
  const { routes, release } = setup();
  assert.equal(routes.length, 2);
  release();
  assert.equal(routes.length, 0);
});

test('origin guard allows same-origin and absent origins only', () => {
  const allowed = new Set(['http://127.0.0.1:43129', 'http://localhost:43129']);
  assert.equal(isAllowedOrigin(undefined, allowed), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:43129', allowed), true);
  assert.equal(isAllowedOrigin('https://evil.example', allowed), false);
});
