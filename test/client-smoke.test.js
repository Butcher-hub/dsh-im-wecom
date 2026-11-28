import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('client module registers the settings.section entry', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  let registration = null;
  const window = {
    __ModuleLoader__: {
      load(value) {
        registration = value;
      },
    },
  };
  const run = new Function('window', source);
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
