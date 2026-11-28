import test from 'node:test';
import assert from 'node:assert/strict';
import { createProgressTicker } from '../lib/progress.js';

const log = { debug() {}, info() {}, warn() {}, error() {} };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('progress ticker sends throttled visible status messages', async () => {
  let listener = null;
  const ctx = {
    on(name, handler) {
      if (name === 'session/event') listener = handler;
      return () => {
        listener = null;
      };
    },
  };
  const sent = [];
  const ticker = createProgressTicker({ ctx, log, intervalMs: 10, maxUpdates: 5 });
  const session = { id: 'session-1' };
  const handle = ticker.start('session-1', async (text) => {
    sent.push(text);
  });

  listener?.(session, { type: 'step/start', data: {} });
  listener?.(session, {
    type: 'tool/call',
    data: { name: 'read', arguments: '{"path":"wecom-inbox/a.docx"}' },
  });
  listener?.(session, {
    type: 'tool/call',
    data: { name: 'pwsh', arguments: '{"command":"libreoffice --headless --convert-to pdf"}' },
  });
  listener?.(session, {
    type: 'tool/call',
    data: { name: 'write', arguments: '{"path":"out/final.pdf"}' },
  });
  await sleep(60);

  assert.ok(sent.length >= 1);
  const last = sent[sent.length - 1];
  assert.match(last, /疯狂处理中/);
  assert.match(last, /写入 final\.pdf/);
  assert.equal(last.includes('读取 a.docx'), false);

  handle.stop();
  const count = sent.length;
  await sleep(40);
  assert.equal(sent.length, count);
  ticker.dispose();
});

test('progress ticker ignores other sessions and stops after dispose', async () => {
  let listener = null;
  const ctx = {
    on(name, handler) {
      if (name === 'session/event') listener = handler;
      return () => {
        listener = null;
      };
    },
  };
  const sent = [];
  const ticker = createProgressTicker({ ctx, log, intervalMs: 10 });
  ticker.start('session-a', async (text) => sent.push(text));
  listener?.({ id: 'session-a' }, { type: 'step/start', data: {} });
  await sleep(20);
  const initial = sent.length;
  assert.ok(initial >= 1);
  listener?.({ id: 'session-b' }, { type: 'tool/call', data: { name: 'read', arguments: '{}' } });
  ticker.dispose();
  await sleep(30);
  assert.equal(sent.length, initial);
});
