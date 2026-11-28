/**
 * Channel guidance for bridge sessions (system prompt + tool restriction).
 *
 * A WeCom session is a chat channel: the model must know the final answer is
 * delivered automatically, the output limits, and that blocking interactive
 * tools (ask_user_question) cannot be answered from WeCom. These tests cover
 * the standalone helper and the create/resume wiring in ensureAgent().
 *
 * 运行：node test/agent-bridge.test.js
 * （沙箱内 node --test 会 spawn EPERM，因此直接用 node 执行本文件。）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../lib/config.js';
import { createStateStore } from '../lib/state-store.js';
import { createStatus } from '../lib/status.js';
import { createAgentBridge, channelPromptText, registerChannelGuidance } from '../lib/agent-bridge.js';

const logs = [];
const log = {
  debug() {},
  info() {},
  warn(message) {
    logs.push(String(message));
  },
  error() {},
};

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-bridge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeSession(id) {
  return { id, deriveMessages: () => [] };
}

function setup(t, overrides = {}) {
  const workspace = tempDir(t);
  const { config } = normalizeConfig(
    { inbound: { workspace } },
    { DSH_HOME: path.join(workspace, '.home') },
  );
  const state = createStateStore({ file: path.join(workspace, '.state', 'state.json'), log, saveDelayMs: 1 });
  const status = createStatus({ config, log });
  const sections = [];
  const restrictions = [];
  const services = {
    systemPrompt: {
      section(section) {
        if (overrides.sectionThrows) throw new Error('systemPrompt unavailable');
        sections.push(section);
        return () => {};
      },
    },
    tools: {
      restrict(filter) {
        if (overrides.restrictThrows) throw new Error('tools unavailable');
        restrictions.push(filter);
        return () => {};
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'flash' }) },
    permissionPresets: { set() {} },
    approval: { setPolicy() {} },
  };
  const agentCtx = { get: (name) => services[name] };
  const agent = {
    id: 'agent-1',
    session: fakeSession('session-1'),
    ctx: agentCtx,
    followup() {},
    whenIdle: async () => {},
    cancel() {},
  };
  let createdOptions = null;
  let resumedOptions = null;
  const ctx = {
    get: (name) => services[name],
    agents: {
      get: () => overrides.liveAgent,
      async create(options) {
        createdOptions = options;
        if (typeof options.setup === 'function') await options.setup(agentCtx, agent);
        return { agent, dispose: async () => {} };
      },
      async resume(options) {
        resumedOptions = options;
        if (typeof options.setup === 'function') await options.setup(agentCtx, agent);
        return { agent, dispose: async () => {} };
      },
    },
    on() {
      return () => {};
    },
  };
  const bridge = createAgentBridge({ ctx, config, log, state, status });
  return { workspace, config, state, status, bridge, sections, restrictions, agent, getCreated: () => createdOptions, getResumed: () => resumedOptions };
}

test('channelPromptText carries the WeCom constraints and the size limit', () => {
  // channelPromptText only reads reply.maxBytes; 20480 is the WeCom protocol cap.
  const config = { reply: { maxBytes: 20480 } };
  const single = channelPromptText(config, 'single');
  assert.match(single, /企业微信/);
  assert.match(single, /自动发送/);
  assert.match(single, /20KB/);
  assert.match(single, /ask_user_question/);
  assert.match(single, /wecom_send_card/);
  assert.equal(/群聊/.test(single), false);

  const group = channelPromptText(config, 'group');
  assert.match(group, /当前是群聊/);
});

test('registerChannelGuidance registers one prompt section and denies ask_user_question', () => {
  const sections = [];
  const restrictions = [];
  const agentCtx = {
    get(name) {
      if (name === 'systemPrompt') return { section: (section) => sections.push(section) };
      if (name === 'tools') return { restrict: (filter) => restrictions.push(filter) };
      return undefined;
    },
  };
  const { config } = normalizeConfig({}, { DSH_HOME: os.tmpdir() });
  registerChannelGuidance(agentCtx, { config, chatType: 'group', log });
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, 'wecom-channel');
  assert.equal(typeof sections[0].order, 'number');
  assert.match(sections[0].text, /群聊/);
  assert.deepEqual(restrictions, [{ deny: ['ask_user_question'] }]);
});

test('registerChannelGuidance is best-effort when services throw or are missing', () => {
  const { config } = normalizeConfig({}, { DSH_HOME: os.tmpdir() });
  logs.length = 0;
  assert.doesNotThrow(() =>
    registerChannelGuidance(
      {
        get(name) {
          if (name === 'systemPrompt') return { section: () => { throw new Error('boom'); } };
          if (name === 'tools') return { restrict: () => { throw new Error('boom'); } };
          return undefined;
        },
      },
      { config, log },
    ),
  );
  assert.equal(logs.length, 2);
  assert.doesNotThrow(() => registerChannelGuidance(undefined, { config, log }));
  assert.doesNotThrow(() => registerChannelGuidance({ get: () => undefined }, { config, log }));
});

test('creating a bridge session registers channel guidance in its setup', async (t) => {
  const env = setup(t);
  const agent = await env.bridge.ensureAgent('single:alice', { chatId: 'alice', chatType: 'single' });
  assert.equal(agent.id, 'agent-1');
  assert.ok(env.getCreated(), 'agents.create was called');
  assert.equal(typeof env.getCreated().setup, 'function');
  assert.equal(env.sections.length, 1);
  assert.equal(env.sections[0].name, 'wecom-channel');
  assert.match(env.sections[0].text, /自动发送/);
  assert.deepEqual(env.restrictions, [{ deny: ['ask_user_question'] }]);
  env.state.dispose();
});

test('resuming a bridge session registers channel guidance with its chat type', async (t) => {
  const env = setup(t);
  env.state.setSession('group:g1', { sessionId: 'session-old', chatId: 'g1', chatType: 'group', workspace: env.workspace });
  const agent = await env.bridge.ensureAgent('group:g1', { chatId: 'g1', chatType: 'group' });
  assert.equal(agent.id, 'agent-1');
  assert.ok(env.getResumed(), 'agents.resume was called');
  assert.equal(env.sections.length, 1);
  assert.match(env.sections[0].text, /当前是群聊/);
  assert.deepEqual(env.restrictions, [{ deny: ['ask_user_question'] }]);
  env.state.dispose();
});
