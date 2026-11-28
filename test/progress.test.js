/**
 * Progress engine + reply config tests.
 *
 * Run with `node test/progress.test.js` (plain script, not `node --test`):
 * worker-process spawning is blocked in the Windows sandbox this repository is
 * developed in. Short throttles and heartbeat tiers keep the suite a few
 * seconds long, and the engine unrefs its timers, so the runner keeps one
 * referenced guard timer alive for the whole run.
 */
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createProgressTicker } from '../lib/progress.js';
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js';

const log = { debug() {}, info() {}, warn() {}, error() {} };

const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Minimal event bus with the `ctx.on()` contract used by the plugin. */
function fakeCtx() {
  const listeners = new Map();
  return {
    on(name, handler) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(handler);
      return () => {
        listeners.get(name)?.delete(handler);
      };
    },
    emit(name, ...args) {
      for (const handler of [...(listeners.get(name) ?? [])]) handler(...args);
    },
    count(name) {
      return listeners.get(name)?.size ?? 0;
    },
  };
}

function tickerFor(ctx, options = {}) {
  return createProgressTicker({ ctx, log, heartbeatMs: [], ...options });
}

function lastMessage(messages) {
  return messages.length > 0 ? messages[messages.length - 1] : '';
}

// ---------------------------------------------------------------------------
// API contract
// ---------------------------------------------------------------------------

test('新 API：start(turnId, { send, heartbeat }) 不需要 sessionId，暴露完整方法', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx);
  try {
    const sent = [];
    const tracker = progress.start('turn-1', { send: async (text) => sent.push(text) });
    for (const method of ['setPhase', 'bindSession', 'enterBackground', 'stop', 'stopAndDrain']) {
      assert.equal(typeof tracker[method], 'function', `tracker.${method} 应为函数`);
    }
    assert.equal(tracker.turnId, 'turn-1');
    assert.equal(tracker.sessionId, '');
    tracker.setPhase('preparing');
    await sleep(10);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^🤪 疯狂处理中 \d{2}:\d{2} · 准备中…$/);

    tracker.bindSession('session-1');
    assert.equal(tracker.sessionId, 'session-1');

    // 空 turnId 返回惰性 tracker，不抛异常也不发送。
    const inert = progress.start('', { send: async (text) => sent.push(text) });
    inert.setPhase('tool', '读取 a.docx');
    inert.enterBackground();
    inert.bindSession('session-2');
    await inert.stopAndDrain();
    assert.equal(sent.length, 1);
  } finally {
    progress.dispose();
  }
});

// ---------------------------------------------------------------------------
// Throttling
// ---------------------------------------------------------------------------

test('默认节流 1500ms：阶段快速变化只发首帧', async () => {
  const ctx = fakeCtx();
  const progress = createProgressTicker({ ctx, log }); // 默认 intervalMs=1500, cap=80
  try {
    const sent = [];
    const tracker = progress.start('turn-1', { send: async (text) => sent.push(text) });
    await sleep(20);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /准备中…/);
    tracker.setPhase('thinking');
    tracker.setPhase('tool', '读取 report.docx');
    await sleep(120);
    assert.equal(sent.length, 1, '默认 1.5s 节流内不应再刷帧');
  } finally {
    progress.dispose();
  }
});

test('节流帧数：多次阶段变化合并成少量帧，最后一帧为最新阶段', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 30 });
  try {
    const sent = [];
    const tracker = progress.start('turn-1', { send: async (text) => sent.push(text) });
    tracker.setPhase('thinking');
    tracker.setPhase('tool', '读取 report.docx');
    tracker.setPhase('tool', '执行命令 libreoffice --headless');
    tracker.setPhase('writing');
    await sleep(80);
    assert.ok(sent.length >= 2, `应至少有首帧和合并后的帧，实际 ${sent.length}`);
    assert.ok(sent.length <= 3, `多次变化不应逐条刷帧，实际发了 ${sent.length} 帧`);
    assert.match(sent[0], /准备中…/);
    assert.match(lastMessage(sent), /整理回答…/);
  } finally {
    progress.dispose();
  }
});

test('阶段/工具变化才 markDirty：重复同阶段不重复发送', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 0 });
  try {
    const sent = [];
    const tracker = progress.start('turn-1', { send: async (text) => sent.push(text) });
    await sleep(5);
    const initial = sent.length;
    tracker.setPhase('thinking');
    await sleep(5);
    assert.equal(sent.length, initial + 1);
    tracker.setPhase('thinking');
    tracker.setPhase('thinking');
    tracker.observe({ type: 'step/start' }); // 已是 thinking，不应再刷
    await sleep(5);
    assert.equal(sent.length, initial + 1);
  } finally {
    progress.dispose();
  }
});

// ---------------------------------------------------------------------------
// Phase text (routed through session/event)
// ---------------------------------------------------------------------------

test('阶段文案：中文工具动作与工具完成提示', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 0 });
  try {
    const sent = [];
    const tracker = progress.start('turn-1', { send: async (text) => sent.push(text) });
    tracker.bindSession('session-1');
    await sleep(5);
    assert.equal(sent.length, 1);

    const emit = (event) => ctx.emit('session/event', { id: 'session-1' }, event);

    emit({ type: 'step/start', data: {} });
    await sleep(5);
    assert.match(lastMessage(sent), /思考中…/);

    emit({ type: 'tool/call', data: { name: 'read', arguments: '{"path":"wecom-inbox/报告.docx"}' } });
    await sleep(5);
    assert.match(lastMessage(sent), /读取 报告\.docx/);

    emit({ type: 'tool/call', data: { name: 'pwsh', arguments: '{"command":"libreoffice --headless --convert-to pdf"}' } });
    await sleep(5);
    assert.match(lastMessage(sent), /执行命令/);
    assert.match(lastMessage(sent), /--convert-to pdf/);

    emit({ type: 'tool/call', data: { name: 'mystery', arguments: '{"target":"a/b.txt"}' } });
    await sleep(5);
    assert.match(lastMessage(sent), /处理 b\.txt/);

    emit({ type: 'tool/result', data: { name: 'mystery' } });
    await sleep(5);
    assert.match(lastMessage(sent), /完成 mystery，继续思考…/);
  } finally {
    progress.dispose();
  }
});

// ---------------------------------------------------------------------------
// Model stream: reasoning must never leak
// ---------------------------------------------------------------------------

test('reasoning 不上屏：text-delta 最多切 writing，delta 不重复刷帧', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 0 });
  try {
    const sent = [];
    const tracker = progress.start('turn-1', { send: async (text) => sent.push(text) });
    tracker.bindSession('session-1');
    await sleep(5);
    const emitFrame = (frame) => ctx.emit('agent/assistant-stream', { agent: { id: 'session-1' }, frame });
    const initial = sent.length;

    emitFrame({ type: 'start' });
    emitFrame({ chunk: { type: 'reasoning-delta', text: '绝密推理XYZ' } });
    emitFrame({ chunk: { type: 'reasoning-delta', text: '更多推理' } });
    await sleep(10);
    assert.equal(sent.length, initial, 'reasoning-delta 不应刷帧');

    emitFrame({ chunk: { type: 'block-start', blockType: 'reasoning' } });
    await sleep(5);
    assert.match(lastMessage(sent), /思考中…/);
    assert.equal(lastMessage(sent).includes('绝密'), false);

    const afterThinking = sent.length;
    emitFrame({ chunk: { type: 'text-delta', text: '答案正文ABC' } });
    await sleep(5);
    assert.ok(sent.length > afterThinking, 'text-delta 应把阶段切到 writing');
    assert.match(lastMessage(sent), /整理回答…/);
    assert.equal(lastMessage(sent).includes('答案正文'), false);

    const afterWriting = sent.length;
    for (let index = 0; index < 5; index += 1) {
      emitFrame({ chunk: { type: 'text-delta', text: `更多模型文本${index}` } });
    }
    await sleep(10);
    assert.equal(sent.length, afterWriting, 'writing 阶段内的 delta 不应重复刷帧');
    for (const message of sent) {
      assert.equal(message.includes('绝密'), false);
      assert.equal(message.includes('答案正文'), false);
      assert.equal(message.includes('更多模型文本'), false);
    }
  } finally {
    progress.dispose();
  }
});

// ---------------------------------------------------------------------------
// Retry / degraded
// ---------------------------------------------------------------------------

test('写失败重试 2 次后降级：停止气泡写入但心跳继续', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 0, heartbeatMs: [1000], retryDelaysMs: [5, 10] });
  try {
    let attempts = 0;
    const heartbeats = [];
    const tracker = progress.start('turn-1', {
      send: async () => {
        attempts += 1;
        throw new Error('企微流写入失败');
      },
      heartbeat: (text) => heartbeats.push(text),
    });
    await sleep(70);
    assert.equal(attempts, 3, '首次 + 2 次重试 = 3 次尝试');
    assert.equal(tracker.degraded, true);
    assert.equal(tracker.stopped, false, '降级不应结束 tracker');

    tracker.setPhase('tool', '读取 报告.docx');
    await sleep(30);
    assert.equal(attempts, 3, 'degraded 后不再尝试写气泡');

    await sleep(980); // 启动后累计约 1080ms，第一档 1000ms 心跳应已触发
    assert.ok(heartbeats.length >= 1, `degraded 后仍应发送心跳，实际 ${heartbeats.length}`);
    assert.match(heartbeats[0], /^⏳ 仍在处理：读取 报告\.docx（已 00:01）$/);

    await tracker.stopAndDrain();
    const afterStop = heartbeats.length;
    await sleep(50);
    assert.equal(heartbeats.length, afterStop, '停止后不应再发心跳');
  } finally {
    progress.dispose();
  }
});

// ---------------------------------------------------------------------------
// Background (slow-turn) mode + heartbeat
// ---------------------------------------------------------------------------

test('enterBackground：停气泡写入、心跳用最新阶段、stopAndDrain 仍有效', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 20, heartbeatMs: [1010, 1220] });
  try {
    const sends = [];
    const heartbeats = [];
    const tracker = progress.start('turn-1', {
      send: async (text) => sends.push(text),
      heartbeat: (text) => heartbeats.push(text),
    });
    tracker.setPhase('tool', '读取 报告.docx');
    await sleep(80);
    assert.ok(sends.length >= 2, `首帧 + 阶段帧应已写出，实际 ${sends.length}`);

    tracker.enterBackground();
    const frozen = sends.length;
    tracker.setPhase('thinking'); // 后台仍更新内部阶段（供心跳使用）
    await sleep(60);
    assert.equal(sends.length, frozen, '转入后台后不再写气泡');

    await sleep(1000); // 累计约 1140ms > 第一档 1010ms
    assert.equal(heartbeats.length, 1);
    assert.match(heartbeats[0], /^⏳ 仍在处理：思考中…（已 00:01）$/);

    tracker.setPhase('tool', '执行命令 python build.py');
    await sleep(200); // 累计约 1340ms > 第二档 1220ms
    assert.equal(heartbeats.length, 2);
    assert.match(heartbeats[1], /执行命令 python build\.py/);
    assert.ok(!heartbeats[1].includes('整理回答'));

    await tracker.stopAndDrain();
    assert.equal(tracker.stopped, true);
    const stopped = sends.length;
    await sleep(30);
    assert.equal(sends.length, stopped);
  } finally {
    progress.dispose();
  }
});

// ---------------------------------------------------------------------------
// Frame cap
// ---------------------------------------------------------------------------

test('maxUpdates 上限后停止气泡写入但 tracker 不结束', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 0, maxUpdates: 2 });
  try {
    const sent = [];
    const tracker = progress.start('turn-1', { send: async (text) => sent.push(text) });
    await sleep(5);
    tracker.setPhase('thinking');
    await sleep(5);
    tracker.setPhase('tool', '读取 report.docx');
    await sleep(20);
    assert.equal(sent.length, 2, `cap=2 时最多 2 帧，实际 ${sent.length}`);
    assert.equal(tracker.capped, true);
    assert.equal(tracker.stopped, false);
    await tracker.stopAndDrain();
  } finally {
    progress.dispose();
  }
});

// ---------------------------------------------------------------------------
// stopAndDrain
// ---------------------------------------------------------------------------

test('stopAndDrain 等待在途最后一帧完成', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 0 });
  try {
    const sent = [];
    const tracker = progress.start('turn-1', {
      send: async (text) => {
        await sleep(40);
        sent.push(text);
      },
    });
    await sleep(10); // 首帧写入仍在途
    const startedAt = Date.now();
    await tracker.stopAndDrain();
    const waited = Date.now() - startedAt;
    assert.ok(waited >= 15, `drain 应等待在途写入，实际等待 ${waited}ms`);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /准备中…/);
    const frozen = sent.length;
    await sleep(30);
    assert.equal(sent.length, frozen);
  } finally {
    progress.dispose();
  }
});

test('stopAndDrain 超时兜底：卡死的写入不会永久阻塞终答', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 0, drainTimeoutMs: 40 });
  try {
    const tracker = progress.start('turn-1', { send: () => new Promise(() => {}) });
    await sleep(5);
    const startedAt = Date.now();
    await tracker.stopAndDrain();
    const waited = Date.now() - startedAt;
    assert.ok(waited >= 25, `应至少等待一个超时窗口，实际 ${waited}ms`);
    assert.ok(waited < 1000, `超时应生效，实际等待 ${waited}ms`);
    assert.equal(tracker.stopped, true);
  } finally {
    progress.dispose();
  }
});

// ---------------------------------------------------------------------------
// Registry / dispose
// ---------------------------------------------------------------------------

test('事件按 session 路由，且 dispose 清理监听与所有 tracker', async () => {
  const ctx = fakeCtx();
  const progress = tickerFor(ctx, { intervalMs: 0 });
  try {
    assert.equal(ctx.count('session/event'), 1);
    assert.equal(ctx.count('agent/assistant-stream'), 1);

    const sentA = [];
    const sentB = [];
    const sentC = [];
    const a = progress.start('turn-a', { send: async (text) => sentA.push(text) });
    const b = progress.start('turn-b', { send: async (text) => sentB.push(text) });
    const c = progress.start('turn-c', { send: async (text) => sentC.push(text) });
    a.bindSession('session-1');
    b.bindSession('session-1');
    c.bindSession('session-2');
    await sleep(10);

    const baseC = sentC.length;
    ctx.emit('session/event', { id: 'session-1' }, {
      type: 'tool/call',
      data: { name: 'read', arguments: '{"path":"a.docx"}' },
    });
    await sleep(10);
    assert.match(lastMessage(sentA), /读取 a\.docx/);
    assert.match(lastMessage(sentB), /读取 a\.docx/);
    assert.equal(sentC.length, baseC, '其他 session 不应收到事件');

    // 同 turnId 重复 start 会替换旧 tracker。
    const replaced = progress.start('turn-a', { send: async (text) => sentA.push(text) });
    assert.equal(a.stopped, true);
    replaced.bindSession('session-1');
    const afterReplace = sentA.length;
    ctx.emit('session/event', { id: 'session-1' }, {
      type: 'tool/call',
      data: { name: 'write', arguments: '{"path":"b.docx"}' },
    });
    await sleep(10);
    assert.equal(sentA.length, afterReplace + 1);

    progress.dispose();
    assert.equal(ctx.count('session/event'), 0);
    assert.equal(ctx.count('agent/assistant-stream'), 0);
    assert.equal(replaced.stopped, true);

    const afterDispose = sentA.length;
    ctx.emit('session/event', { id: 'session-1' }, { type: 'tool/call', data: { name: 'read', arguments: '{}' } });
    ctx.emit('agent/assistant-stream', { agent: { id: 'session-1' }, frame: { chunk: { type: 'text-delta', text: 'x' } } });
    await sleep(20);
    assert.equal(sentA.length, afterDispose);

    progress.dispose(); // 幂等
    const inert = progress.start('turn-z', { send: async (text) => sentA.push(text) });
    inert.setPhase('thinking');
    await inert.stopAndDrain();
    assert.equal(sentA.length, afterDispose);
  } finally {
    progress.dispose();
  }
});

// ---------------------------------------------------------------------------
// Config defaults and validation
// ---------------------------------------------------------------------------

test('config.reply 新增进度/心跳默认值', () => {
  const home = path.join(os.tmpdir(), `dsh-wecom-progress-test-${process.pid}-${Date.now()}`);
  const result = normalizeConfig({}, { DSH_HOME: home });
  assert.equal(result.config.reply.progressIntervalMs, 1500);
  assert.equal(result.config.reply.progressMaxMessages, 80);
  assert.equal(result.config.reply.progressHeartbeat, true);
  assert.deepEqual(result.config.reply.progressHeartbeatMs, [60000, 300000, 900000]);
  assert.equal(result.config.reply.progressPrefix, '🤪 疯狂处理中');
  assert.deepEqual(result.warnings, []);
  assert.equal(DEFAULT_CONFIG.reply.progressIntervalMs, 1500);
  assert.equal(DEFAULT_CONFIG.reply.progressMaxMessages, 80);
  assert.deepEqual(DEFAULT_CONFIG.reply.progressHeartbeatMs, [60000, 300000, 900000]);
});

test('config.reply 校验心跳数组、布尔与整数范围', () => {
  const home = path.join(os.tmpdir(), `dsh-wecom-progress-test-${process.pid}-${Date.now()}`);

  const filtered = normalizeConfig({
    reply: { progressHeartbeatMs: [900000, 2000, 2000, 500, 7200001, 60.7, 300000] },
  }, { DSH_HOME: home });
  assert.deepEqual(filtered.config.reply.progressHeartbeatMs, [2000, 300000, 900000]);

  const empty = normalizeConfig({ reply: { progressHeartbeatMs: [] } }, { DSH_HOME: home });
  assert.deepEqual(empty.config.reply.progressHeartbeatMs, [60000, 300000, 900000]);

  const invalid = normalizeConfig({ reply: { progressHeartbeatMs: [1, 2, 3] } }, { DSH_HOME: home });
  assert.deepEqual(invalid.config.reply.progressHeartbeatMs, [60000, 300000, 900000]);
  assert.ok(invalid.warnings.some((warning) => warning.includes('reply.progressHeartbeatMs')));

  const tooMany = normalizeConfig({
    reply: { progressHeartbeatMs: Array.from({ length: 12 }, (_item, index) => (index + 1) * 1000) },
  }, { DSH_HOME: home });
  assert.deepEqual(tooMany.config.reply.progressHeartbeatMs, [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000]);
  assert.ok(tooMany.warnings.some((warning) => warning.includes('reply.progressHeartbeatMs')));

  const badBool = normalizeConfig({ reply: { progressHeartbeat: 'yes' } }, { DSH_HOME: home });
  assert.equal(badBool.config.reply.progressHeartbeat, true);

  const off = normalizeConfig({ reply: { progressHeartbeat: false } }, { DSH_HOME: home });
  assert.equal(off.config.reply.progressHeartbeat, false);

  const zero = normalizeConfig({
    reply: { progressIntervalMs: 0, progressMaxMessages: 0 },
  }, { DSH_HOME: home });
  assert.equal(zero.config.reply.progressIntervalMs, 0);
  assert.equal(zero.config.reply.progressMaxMessages, 0);

  const badInts = normalizeConfig({
    reply: { progressIntervalMs: -5, progressMaxMessages: 10001 },
  }, { DSH_HOME: home });
  assert.equal(badInts.config.reply.progressIntervalMs, 1500);
  assert.equal(badInts.config.reply.progressMaxMessages, 80);
  assert.ok(badInts.warnings.some((warning) => warning.includes('reply.progressIntervalMs')));
  assert.ok(badInts.warnings.some((warning) => warning.includes('reply.progressMaxMessages')));
});

// ---------------------------------------------------------------------------
// Tiny sequential runner: node --test spawns workers, which the sandbox blocks.
// ---------------------------------------------------------------------------

async function main() {
  // The engine unrefs its timers so DSH is never kept alive; the test runner
  // therefore keeps one referenced guard timer so unref'd timers still fire
  // (e.g. the stopAndDrain timeout case).
  const guard = setTimeout(() => {}, 15000);
  const startedAt = Date.now();
  let failed = 0;
  for (const { name, fn } of tests) {
    const caseStartedAt = Date.now();
    try {
      await fn();
      console.log(`ok - ${name} (${Date.now() - caseStartedAt}ms)`);
    } catch (error) {
      failed += 1;
      console.error(`not ok - ${name}`);
      console.error(error?.stack ?? error);
    }
  }
  clearTimeout(guard);
  const elapsed = Date.now() - startedAt;
  console.log('');
  if (failed > 0) {
    console.error(`${failed}/${tests.length} 个测试失败，用时 ${elapsed}ms`);
    process.exitCode = 1;
    return;
  }
  console.log(`${tests.length}/${tests.length} 个测试全部通过，用时 ${elapsed}ms`);
  if (elapsed >= 5000) {
    console.error(`测试耗时 ${elapsed}ms 超过 5s 预算`);
    process.exitCode = 1;
  }
}

await main();
