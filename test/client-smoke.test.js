import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const CLIENT_URL = new URL('../client.js', import.meta.url);
const CLIENT_SOURCE = fs.readFileSync(CLIENT_URL, 'utf8');

function loadClient() {
  let registration = null;
  const window = {
    __ModuleLoader__: {
      load(value) {
        registration = value;
      },
    },
  };
  const run = new Function('window', CLIENT_SOURCE);
  run(window);
  assert.equal(registration?.id, '@butcher-hub/dsh-wecom');
  assert.equal(typeof registration?.factory, 'function');

  const React = {
    createElement: () => ({}),
    Fragment: Symbol('fragment'),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
  };
  const module = registration.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected require: ${name}`);
  });
  assert.deepEqual(module.inject, ['slots', 'locale']);
  return module;
}

test('client module registers the settings.section entry', () => {
  const module = loadClient();

  const registered = [];
  const fakeCtx = {
    slots: {
      inject(key, callback) {
        assert.equal(key, 'settings.section');
        const result = callback();
        return () => {
          result?.();
        };
      },
      register(options, component) {
        registered.push({ options, component });
        return () => {};
      },
    },
    locale: {
      register: () => () => {},
      getLocale: () => ({ active: 'zh' }),
    },
    effect(callback) {
      callback();
      return () => {};
    },
  };
  module.apply(fakeCtx);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].options.id, 'wecom');
  assert.equal(registered[0].options.order, 50);
  assert.equal(typeof registered[0].options.label(), 'string');
  assert.equal(typeof registered[0].component, 'function');
});

test('client exposes pure form helpers: numeric validation blocks silent min-value rewrites', () => {
  const { __test: helpers } = loadClient();
  assert.ok(helpers, 'client exports __test helpers');
  for (const name of ['formFromView', 'patchFromForm', 'validateForm', 'overriddenFields', 'isDirty']) {
    assert.equal(typeof helpers[name], 'function', `${name} is exported`);
  }

  const invalid = helpers.validateForm({ turnTimeoutSec: '', maxFileMB: '', mergeWindowMs: '99999' });
  assert.deepEqual(Object.keys(invalid).sort(), ['maxFileMB', 'mergeWindowMs', 'turnTimeoutSec']);
  for (const message of Object.values(invalid)) {
    assert.equal(typeof message, 'string');
    assert.ok(message.length > 0);
  }
  assert.ok(helpers.validateForm({ turnTimeoutSec: '9', maxFileMB: '501', mergeWindowMs: '-1' }).turnTimeoutSec);
  assert.ok(helpers.validateForm({ turnTimeoutSec: '86401', maxFileMB: '0', mergeWindowMs: '10001' }).maxFileMB);
  assert.ok(helpers.validateForm({ turnTimeoutSec: '10', maxFileMB: '1', mergeWindowMs: '0' }).turnTimeoutSec === undefined);

  const form = helpers.formFromView({
    ok: true,
    botId: 'bot',
    secret: 'secret',
    config: { inbound: {}, reply: {}, outbound: {}, notify: {}, cards: {}, commands: {}, log: {} },
  });
  assert.deepEqual(helpers.validateForm(form), {});
  assert.ok(helpers.validateForm({ ...form, turnTimeoutSec: '' }).turnTimeoutSec);
  assert.ok(helpers.validateForm({ ...form, maxFileMB: '0' }).maxFileMB);
  assert.ok(helpers.validateForm({ ...form, mergeWindowMs: '-1' }).mergeWindowMs);
});

test('client patchFromForm round-trips validated numbers and omits invalid ones', () => {
  const { __test: helpers } = loadClient();
  const form = helpers.formFromView({ config: {} });
  const patch = helpers.patchFromForm({ ...form, turnTimeoutSec: '600', maxFileMB: '50', mergeWindowMs: '250' });
  assert.equal(patch.reply.turnTimeoutMs, 600000);
  assert.equal(patch.inbound.maxFileBytes, 50 * 1048576);
  assert.equal(patch.inbound.mergeWindowMs, 250);

  const cleared = helpers.patchFromForm({ ...form, turnTimeoutSec: '', maxFileMB: '', mergeWindowMs: '' });
  assert.equal(cleared.reply.turnTimeoutMs, undefined);
  assert.equal(cleared.inbound.maxFileBytes, undefined);
  assert.equal(cleared.inbound.mergeWindowMs, undefined);
});

test('client detects loader/env overrides and dirty form state', () => {
  const { __test: helpers } = loadClient();
  const submitted = helpers.formFromView({ botId: 'bot', secret: 's', config: { inbound: { mergeWindowMs: 250 } } });
  const effectiveView = { botId: 'bot', secret: 's', config: { inbound: { mergeWindowMs: 1000 } } };
  assert.deepEqual(helpers.overriddenFields(submitted, effectiveView), ['mergeWindowMs']);
  assert.ok(helpers.labelOfField('mergeWindowMs').length > 0);

  const unchangedView = { botId: 'bot', secret: 's', config: { inbound: { mergeWindowMs: 250 } } };
  assert.deepEqual(helpers.overriddenFields(submitted, unchangedView), []);
  const baseline = helpers.formFromView(unchangedView);
  assert.equal(helpers.isDirty(submitted, baseline), false);
  assert.equal(helpers.isDirty({ ...submitted, ackText: 'changed' }, baseline), true);
});

test('client localizes recent-event statuses and credential sources', () => {
  const { __test: helpers } = loadClient();
  for (const status of ['replied', 'failed', 'pending', 'slow', 'unsupported', 'ok']) {
    assert.notEqual(helpers.eventStatusLabel(status), status, `${status} has a localized label`);
  }
  assert.equal(helpers.eventStatusLabel('custom'), 'custom');
  for (const source of ['config', 'env', 'file']) {
    assert.notEqual(helpers.credentialSourceLabel(source), source, `${source} has a localized label`);
  }
});

test('client wires first-run guidance, reconnect, feedback and accessibility hooks', () => {
  assert.ok(CLIENT_SOURCE.includes('/dsh-wecom/reconnect'), 'calls the reconnect route');
  assert.ok(CLIENT_SOURCE.includes('validateForm'), 'validates numeric fields before saving');
  assert.ok(CLIENT_SOURCE.includes('aria-live'), 'feedback uses a live region');
  assert.ok(CLIENT_SOURCE.includes(':focus-visible'), 'buttons have focus-visible styles');
  assert.ok(CLIENT_SOURCE.includes('view?.devMode'), 'developer reload button is dev-gated');
  assert.ok(CLIENT_SOURCE.includes('quickstartTitle'), 'first-run guidance is rendered');
  assert.ok(CLIENT_SOURCE.includes('unsavedChip'), 'dirty state chip is rendered');

  const zhMarker = '      zh: {';
  const enMarker = '      en: {';
  const zhBlock = CLIENT_SOURCE.slice(
    CLIENT_SOURCE.indexOf(zhMarker) + zhMarker.length,
    CLIENT_SOURCE.indexOf(enMarker),
  );
  const enBlock = CLIENT_SOURCE.slice(
    CLIENT_SOURCE.indexOf(enMarker) + enMarker.length,
    CLIENT_SOURCE.indexOf('    const CSS = `'),
  );
  const zhKeys = [...zhBlock.matchAll(/^\s+([A-Za-z0-9_]+):\s/gm)].map((match) => match[1]);
  const enKeys = [...enBlock.matchAll(/^\s+([A-Za-z0-9_]+):\s/gm)].map((match) => match[1]);
  assert.ok(zhKeys.length > 100, 'zh dictionary is parsed');
  assert.deepEqual(enKeys.sort(), zhKeys.sort(), 'zh and en dictionaries have identical keys');
  assert.ok(zhKeys.includes('noPaths'), 'noPaths key exists');

  const usedKeys = [...CLIENT_SOURCE.matchAll(/\btext\('([A-Za-z0-9_]+)'/g)].map((match) => match[1]);
  for (const key of usedKeys) {
    assert.ok(zhKeys.includes(key), `text('${key}') has a dictionary entry`);
  }

  assert.equal(CLIENT_SOURCE.includes('fieldAllowUsers'), false, 'dead allowlist copy is removed');
  assert.equal(CLIENT_SOURCE.includes('fieldAllowChats'), false, 'dead allowlist copy is removed');
});

/* ------------------------------------------------------------------------- *
 * Minimal React-free renderer: runs Panel() with scripted hook values so the
 * JSX tree can be inspected without a DOM. This catches render-time errors and
 * verifies the conditional first-run / configured / feedback states.
 * ------------------------------------------------------------------------- */

function flattenStrings(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) flattenStrings(item, out);
    return out;
  }
  if (typeof node === 'object' && node.children) flattenStrings(node.children, out);
  return out;
}

function renderPanel(hookValues) {
  let hookIndex = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol('fragment'),
    useState(initial) {
      const index = hookIndex;
      hookIndex += 1;
      const scripted = index < hookValues.length ? hookValues[index] : undefined;
      return [scripted === undefined ? initial : scripted, () => {}];
    },
    useEffect() {},
  };
  let registration = null;
  const window = {
    __ModuleLoader__: {
      load(value) {
        registration = value;
      },
    },
  };
  new Function('window', CLIENT_SOURCE)(window);
  const module = registration.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected require: ${name}`);
  });
  const components = [];
  const ctx = {
    slots: {
      inject: (_key, callback) => callback(),
      register: (_options, component) => {
        components.push(component);
        return () => {};
      },
    },
    locale: { register: () => () => {}, getLocale: () => ({ active: 'zh' }) },
    effect: (callback) => callback(),
  };
  module.apply(ctx);
  assert.equal(components.length, 1);
  return flattenStrings(components[0]()).join('\n');
}

function statusSnapshot() {
  return {
    connection: { phase: 'authenticated', botIdMasked: 'ab***ef' },
    counters: { received: 2, replied: 1 },
    paths: { workspace: 'C:\\ws' },
    bridge: { chatCount: 1 },
    recent: [{ time: Date.now(), direction: 'in', summary: 'hello', status: 'replied' }],
  };
}

function panelHookValues({ view, form, baseline, saving = false, status = '', message = '', error = '', testBusy = false, advancedOpen = false }) {
  return [
    0, // nonce
    0, // locale revision
    { loading: false, data: statusSnapshot(), error: '' },
    {
      loading: false,
      view,
      form,
      baseline,
      saving,
      status,
      message,
      warnings: view?.warnings ?? [],
      error,
      fieldErrors: {},
    },
    { busy: false, message: '', error: '' }, // reload state
    { busy: testBusy, ok: null, message: '' }, // reconnect/test state
    true, // show secret
    advancedOpen,
  ];
}

test('settings panel survives its first render before the config arrives', () => {
  // Regression: `form` is null until GET /dsh-wecom/config resolves. Building
  // the advanced sections before that guard used to throw
  // "Cannot read properties of null (reading 'workspace')" and React blanked
  // the whole 「企业微信」 settings section.
  const text = renderPanel([
    0, // nonce
    0, // locale revision
    { loading: true, data: null, error: '' }, // status snapshot
    {
      loading: true,
      view: null,
      form: null,
      baseline: null,
      saving: false,
      status: '',
      message: '',
      warnings: [],
      error: '',
      fieldErrors: {},
    }, // form state
    { busy: false, message: '', error: '' }, // reload state
    { busy: false, ok: null, message: '' }, // test-connection state
    true, // show secret
    false, // advanced open
  ]);
  assert.ok(text.includes('正在读取状态'), 'loading placeholder is rendered');
  assert.ok(text.includes('企业微信机器人'), 'panel header is rendered');
});

test('settings panel renders the first-run quickstart and dev-gated reload button', () => {
  const { __test: helpers } = loadClient();
  const view = {
    ok: true,
    configured: false,
    credentialSource: 'file',
    botId: 'bot-123',
    hasSecret: true,
    secret: 'secret-value',
    devMode: true,
    workspaces: [],
    config: { inbound: {}, reply: {}, outbound: {}, notify: {}, cards: {}, commands: {}, log: {} },
    warnings: [],
  };
  const form = helpers.formFromView(view);
  const text = renderPanel(panelHookValues({ view, form, baseline: form }));
  assert.ok(text.includes('三步接入企业微信'), 'three-step quickstart card is rendered');
  assert.ok(text.includes('打开企业微信开发者文档'), 'developer docs link is rendered');
  assert.ok(text.includes('保存并连接'), 'save button says save-and-connect before first configuration');
  assert.ok(text.includes('更多配置（入站、快捷指令、回复、通知）'), 'advanced groups live behind <details>');
  assert.ok(text.includes('已保存（来源：本地凭据文件）'), 'secret status shows the stored credential source');
  assert.ok(text.includes('凭据来源：本地凭据文件'), 'credential source badge is rendered');
  assert.ok(text.includes('重新加载插件代码'), 'dev reload button is shown in dev mode');
  assert.ok(text.includes('测试连接'), 'test-connection button is rendered');
});

test('settings panel renders configured form, dirty chip, override feedback and hides dev controls', () => {
  const { __test: helpers } = loadClient();
  const view = {
    ok: true,
    configured: true,
    credentialSource: 'env',
    botId: 'bot-123',
    hasSecret: true,
    secret: 'secret-value',
    devMode: false,
    workspaces: [],
    config: {
      inbound: {},
      reply: {},
      outbound: {},
      notify: {},
      cards: {},
      commands: {},
      log: {},
    },
    warnings: ['inbound.maxFileBytes 应在 1..524288000 之间，已回退为 52428800'],
  };
  const baseline = helpers.formFromView(view);
  const form = { ...baseline, ackText: 'changed locally' };
  const message = '已保存，但以下设置被更高优先级配置覆盖：等待模型超时（秒）';
  const text = renderPanel(panelHookValues({ view, form, baseline, status: 'overridden', message }));
  assert.ok(text.includes('有未保存修改'), 'dirty chip is rendered');
  assert.ok(text.includes('被更高优先级配置覆盖'), 'override feedback is rendered');
  assert.ok(text.includes('已保存（来源：环境变量）'), 'env credential source is named');
  assert.ok(text.includes('凭据来源：环境变量'), 'credential source badge is rendered');
  assert.ok(text.includes('三步接入企业微信') === false, 'quickstart is hidden once configured');
  assert.ok(text.includes('重新加载插件代码') === false, 'dev reload button is hidden outside dev mode');
  assert.ok(text.includes('⚠ inbound.maxFileBytes'), 'host warnings are still surfaced');
});

test('settings panel renders the "saved but apply failed" state with a refreshed form', () => {
  const { __test: helpers } = loadClient();
  const view = {
    ok: true,
    configured: true,
    credentialSource: 'file',
    botId: 'bot-123',
    hasSecret: true,
    secret: 'secret-value',
    devMode: false,
    workspaces: [],
    config: {
      inbound: { mergeWindowMs: 1000 },
      reply: {},
      outbound: {},
      notify: {},
      cards: {},
      commands: {},
      log: {},
    },
    warnings: [],
  };
  const form = helpers.formFromView(view);
  const text = renderPanel(
    panelHookValues({ view, form, baseline: form, status: 'error', error: '已保存，但应用失败：连接重启失败' }),
  );
  assert.ok(text.includes('已保存，但应用失败：连接重启失败'), 'apply failure is reported as saved-but-failed');
});
