import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-apply-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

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

function makeCtx({ workspace, routes, state, webServerRef }) {
  return {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    tools: {
      register(definition) {
        state.tools.set(definition.name, definition);
        return () => state.tools.delete(definition.name);
      },
    },
    get(name) {
      if (name === 'workingDirectory') return { defaultDirectory: workspace, get: () => workspace };
      if (name === 'workspaceRegistry') return { list: () => [] };
      if (name === 'webServer') return webServerRef.current;
      return undefined;
    },
    agents: {
      get: () => undefined,
      async resume() {
        throw new Error('not configured');
      },
      async create() {
        throw new Error('not configured');
      },
    },
    on(name, listener) {
      state.eventListener = { name, listener };
      return () => {};
    },
    inject(deps, callback) {
      if (!Array.isArray(deps) || !deps.includes('webServer')) return () => {};
      state.injectCallbacks.push(callback);
      if (webServerRef.current) {
        const release = callback(this) ?? (() => {});
        return () => release();
      }
      return () => {};
    },
    effect(callback) {
      const cleanup = callback();
      state.effects.push(cleanup);
      return cleanup;
    },
  };
}

function setup(t, { withWebServer = true } = {}) {
  const home = tempDir(t);
  const workspace = path.join(home, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });
  const routes = [];
  const webServerRef = { current: withWebServer ? fakeWebServer(routes) : null };
  const state = { tools: new Map(), eventListener: null, injectCallbacks: [], effects: [] };
  const ctx = makeCtx({ workspace, routes, state, webServerRef });
  return { home, workspace, routes, state, ctx, webServerRef };
}

async function waitFor(check, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('waitFor timeout');
}

test('supervisor boots the runtime, tools and web routes', async (t) => {
  const { workspace, routes, state, ctx } = setup(t);
  apply(ctx, { inbound: { workspace }, log: { level: 'error' } });
  await waitFor(() => state.tools.size === 4 && routes.length === 4);

  assert.deepEqual([...state.tools.keys()].sort(), [
    'wecom_send_card',
    'wecom_send_file',
    'wecom_send_message',
    'wecom_status',
  ]);
  assert.deepEqual(routes.map((route) => route.path).sort(), [
    '/dsh-wecom/config',
    '/dsh-wecom/reconnect',
    '/dsh-wecom/reload-code',
    '/dsh-wecom/status',
  ]);

  const statusRoute = routes.find((route) => route.path === '/dsh-wecom/status');
  const statusResponse = fakeResponse();
  await statusRoute.handler({ method: 'GET' }, statusResponse);
  assert.equal(statusResponse.statusCode, 200);
  const snapshot = JSON.parse(statusResponse.body);
  assert.equal(snapshot.connection.phase, 'unconfigured');
  assert.equal(snapshot.paths.workspace, workspace);

  const configRoute = routes.find((route) => route.path === '/dsh-wecom/config');
  const configResponse = fakeResponse();
  await configRoute.handler({ method: 'GET' }, configResponse);
  assert.equal(configResponse.statusCode, 200);
  const view = JSON.parse(configResponse.body);
  assert.equal(view.configured, false);
  assert.equal(view.config.inbound.workspace, workspace);
});

test('runtime waits for webServer before registering routes', async (t) => {
  const { workspace, routes, state, ctx, webServerRef } = setup(t, { withWebServer: false });
  apply(ctx, { inbound: { workspace }, log: { level: 'error' } });
  await waitFor(() => state.tools.size === 4);
  assert.equal(routes.length, 0);

  webServerRef.current = fakeWebServer(routes);
  await waitFor(() => routes.length === 3);
  assert.deepEqual(routes.map((route) => route.path).sort(), [
    '/dsh-wecom/config',
    '/dsh-wecom/reconnect',
    '/dsh-wecom/status',
  ]);
});
