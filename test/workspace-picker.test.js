/**
 * 「工作区」指令 + 工作区选择卡片。
 *
 * 指令行为：发送关键词（默认 工作区 / /workspace / 切换工作区）后，插件不下发
 * 文本气泡，而是回一张按钮卡片；点击按钮把 `inbound.workspace` 写进配置并生效，
 * 同时清掉当前会话映射，让下一条消息在新工作区里新建会话。
 *
 * 运行：node test/workspace-picker.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js';
import { createStateStore } from '../lib/state-store.js';
import { createStatus } from '../lib/status.js';
import { createInboundRouter } from '../lib/inbound-router.js';
import { createCardStore } from '../lib/cards.js';

const log = { debug() {}, info() {}, warn() {}, error() {} };

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-workspace-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t, overrides = {}) {
  const root = tempDir(t);
  const workspace = path.join(root, 'current-ws');
  fs.mkdirSync(workspace, { recursive: true });
  const workspaces = overrides.workspaces
    ?? [1, 2, 3].map((n) => {
      const dir = path.join(root, `proj-${n}`);
      fs.mkdirSync(dir, { recursive: true });
      return { id: `ws-${n}`, title: `项目${n}`, path: dir };
    });
  const { config } = normalizeConfig(
    {
      inbound: { workspace, mergeWindowMs: 0 },
      cards: { enabled: overrides.cardsEnabled !== false },
      commands: overrides.commands,
    },
    { DSH_HOME: path.join(root, '.home') },
  );
  const status = createStatus({ config, log });
  const state = createStateStore({ file: path.join(root, '.state', 'state.json'), log, saveDelayMs: 1 });
  const sent = [];
  const cardsSent = [];
  const cardsUpdated = [];
  const connection = {
    isReady: true,
    async replyStream(_frame, _streamId, content, finish) {
      sent.push({ kind: 'reply', content, finish });
    },
    async sendMarkdown(chatId, content) {
      sent.push({ kind: 'markdown', chatId, content });
    },
    async sendCard(chatId, card) {
      cardsSent.push({ chatId, card });
    },
    async updateCard(_frame, card) {
      cardsUpdated.push({ taskId: card.task_id, card });
    },
  };
  const switched = [];
  const switchWorkspace = overrides.switchWorkspace
    ?? (async (next) => {
      switched.push(next);
      return { workspace: next };
    });
  const bridge = {
    resolveWorkspace: () => overrides.currentWorkspace ?? workspace,
    async ensureAgent() {
      throw new Error('工作区指令不应该创建会话');
    },
    isBridgeSession: () => true,
  };
  const cards = createCardStore({ config, log });
  const router = createInboundRouter({
    ctx: { on: () => () => {} },
    config,
    log,
    state,
    status,
    bridge,
    cards,
    getConnection: () => connection,
    listWorkspaces: () => workspaces,
    switchWorkspace,
    now: () => 1700000000000,
  });
  return {
    root,
    workspace,
    workspaces,
    config,
    status,
    state,
    sent,
    cardsSent,
    cardsUpdated,
    switched,
    cards,
    router,
  };
}

let seq = 0;

function textFrame(content) {
  seq += 1;
  return {
    headers: { req_id: `req-${seq}` },
    body: {
      msgid: `msg-${seq}`,
      aibotid: 'bot',
      chattype: 'single',
      from: { userid: 'alice' },
      msgtype: 'text',
      text: { content },
    },
  };
}

function cardEvent(taskId, eventKey, options = {}) {
  seq += 1;
  const event = { eventtype: 'template_card_event', event_key: eventKey };
  if (!options.omitTaskId) event.task_id = taskId;
  return {
    headers: { req_id: `req-${seq}` },
    body: {
      msgid: `card-${seq}`,
      aibotid: 'bot',
      chattype: 'single',
      from: { userid: 'alice' },
      msgtype: 'event',
      event,
    },
  };
}

async function openPicker(env, keyword = '工作区') {
  await env.router.handleMessage(textFrame(keyword));
  assert.equal(env.cardsSent.length, 1, '应该只下发一张卡片');
  return env.cardsSent[0].card;
}

test('「工作区」指令下发按钮卡片，最多 6 个按钮', async (t) => {
  const many = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
    id: `ws-${n}`,
    title: `项目${n}`,
    path: path.join(tempDir(t), `p${n}`),
  }));
  const env = setup(t, { workspaces: many });
  const card = await openPicker(env);
  assert.equal(card.card_type, 'button_interaction');
  assert.equal(card.main_title.title, '选择工作区');
  assert.equal(card.button_list.length, 6, '企微卡片最多 6 个按钮');
  assert.notEqual(card.task_id, '');
  // Buttons stay narrow enough to be readable (WeCom truncates long captions),
  // so they carry numbers and the subtitle lists the full workspace names.
  assert.deepEqual(card.button_list.map((button) => button.text), ['1', '2', '3', '4', '5', '6']);
  assert.match(card.sub_title_text, /当前：/, '副标题应显示当前工作区');
  for (let index = 1; index <= 6; index += 1) {
    assert.ok(
      card.sub_title_text.includes(`${index}. 项目${index}`),
      `副标题应列出第 ${index} 个工作区全名`,
    );
  }
  assert.match(card.sub_title_text, /点数字按钮切换/);
  const record = env.cards.get(card.task_id);
  assert.equal(record.kind, 'workspace');
  assert.equal(record.payload.choices.length, 6);
  assert.equal(env.sent.length, 0, '指令本身不额外发文本气泡');
});

test('点击按钮：切换工作区、更新卡片、清掉会话映射并回确认消息', async (t) => {
  const env = setup(t);
  env.state.setSession('single:alice', {
    sessionId: 'session-old',
    chatId: 'alice',
    chatType: 'single',
    workspace: env.workspace,
  });
  const card = await openPicker(env);
  const targetKey = card.button_list[2].key;
  await env.router.handleCardEvent(cardEvent(card.task_id, targetKey));

  assert.deepEqual(env.switched, [env.workspaces[2].path], '应把选中的路径交给 switchWorkspace');
  assert.equal(env.state.getSession('single:alice'), null, '旧会话映射必须清掉');
  const updated = env.cardsUpdated.at(-1);
  assert.equal(updated.card.main_title.title, '已切换工作区');
  assert.match(updated.card.sub_title_text, /proj-3/);
  const confirmation = env.sent.find((item) => item.kind === 'markdown');
  assert.ok(confirmation, '应回一条确认消息');
  assert.match(confirmation.content, /已切换到工作区/);
  assert.match(confirmation.content, /下一条消息会在新工作区里新建 DSH 会话/);
});

test('未知按钮：提示卡片失效，不调用切换', async (t) => {
  const env = setup(t);
  const card = await openPicker(env);
  await env.router.handleCardEvent(cardEvent(card.task_id, 'ws:99'));
  assert.deepEqual(env.switched, []);
  const updated = env.cardsUpdated.at(-1);
  assert.equal(updated.card.main_title.title, '选择已失效');
  assert.ok(env.sent.some((item) => String(item.content).includes('这张卡片已失效')));
});

test('缺少 task_id 的点击：按按钮 key 兜底找到最新卡片并切换', async (t) => {
  const env = setup(t);
  env.state.setSession('single:alice', { sessionId: 'session-old', chatId: 'alice', chatType: 'single' });
  const card = await openPicker(env);
  await env.router.handleCardEvent(cardEvent('', card.button_list[1].key, { omitTaskId: true }));
  assert.deepEqual(env.switched, [env.workspaces[1].path], '应按 event_key 兜底命中卡片');
  const updated = env.cardsUpdated.at(-1);
  assert.equal(updated.card.main_title.title, '已切换工作区');
});

test('无匹配卡片：记录 expired 并提示重新发送', async (t) => {
  const env = setup(t);
  await env.router.handleCardEvent(cardEvent('wecom_missing', 'ws:0'));
  assert.deepEqual(env.switched, []);
  assert.ok(env.sent.some((item) => String(item.content).includes('这张卡片已失效')));
  const last = env.status.snapshot().recent.at(-1);
  assert.equal(last.type, 'card');
  assert.equal(last.status, 'expired');
});

test('按钮回传按钮文字（2）而不是 key 时仍能定位并切换', async (t) => {
  const env = setup(t);
  const card = await openPicker(env);
  await env.router.handleCardEvent(cardEvent(card.task_id, '2'));
  assert.deepEqual(env.switched, [env.workspaces[1].path], 'event_key=按钮文字时应命中第 2 项');
});

test('字段藏在嵌套结构里也能解析：深扫描我们自己的标识', async (t) => {
  const env = setup(t);
  const card = await openPicker(env);
  const frame = cardEvent('', '', { omitTaskId: true });
  frame.body.event = { eventtype: 'template_card_event', payload: { nested: { eventKey: 'ws:2' } } };
  await env.router.handleCardEvent(frame);
  assert.deepEqual(env.switched, [env.workspaces[2].path], '嵌套载荷里的 ws:2 应被深扫描找到');
});

test('文字兜底：卡片下发后直接回复数字也能切换', async (t) => {
  const env = setup(t);
  env.state.setSession('single:alice', { sessionId: 'session-old', chatId: 'alice', chatType: 'single' });
  await openPicker(env);
  await env.router.handleMessage(textFrame('2'));
  assert.deepEqual(env.switched, [env.workspaces[1].path], '回复 2 应切到第 2 个工作区');
  assert.equal(env.state.getSession('single:alice'), null);
  assert.ok(env.sent.some((item) => String(item.content).includes('已切换到工作区')));

  // 切换后 pending 清空：再发数字应该当成普通消息交给模型，而不是再次切换。
  await env.router.handleMessage(textFrame('3'));
  assert.equal(env.switched.length, 1, '切换完成后数字不再被拦截');
});

test('文字兜底：没有待选卡片时数字按普通消息处理', async (t) => {
  const env = setup(t);
  await env.router.handleMessage(textFrame('2'));
  assert.deepEqual(env.switched, [], '没有卡片时不应切换工作区');
  assert.equal(
    env.sent.some((item) => String(item.content).includes('已切换到工作区')),
    false,
    '不应发工作区切换确认',
  );
});

test('切换失败：卡片显示失败原因，保留旧会话映射', async (t) => {
  const env = setup(t, {
    switchWorkspace: async () => {
      throw new Error('工作区不存在或不是目录：D:\\gone');
    },
  });
  env.state.setSession('single:alice', { sessionId: 'session-old', chatId: 'alice', chatType: 'single' });
  const card = await openPicker(env);
  await env.router.handleCardEvent(cardEvent(card.task_id, card.button_list[0].key));
  const updated = env.cardsUpdated.at(-1);
  assert.equal(updated.card.main_title.title, '切换失败');
  assert.match(updated.card.sub_title_text, /工作区不存在/);
  assert.ok(env.sent.some((item) => String(item.content).includes('工作区切换失败')));
  assert.notEqual(env.state.getSession('single:alice'), null, '失败时不应丢会话映射');
});

test('没有可用工作区：回文本而不是卡片', async (t) => {
  const env = setup(t, { workspaces: [] });
  await env.router.handleMessage(textFrame('工作区'));
  assert.equal(env.cardsSent.length, 0);
  const reply = env.sent.find((item) => item.kind === 'reply');
  assert.ok(reply, '应回一条文本');
  assert.match(reply.content, /没有可用的工作区/);
});

test('卡片关闭：回文本说明，不发卡片', async (t) => {
  const env = setup(t, { cardsEnabled: false });
  await env.router.handleMessage(textFrame('工作区'));
  assert.equal(env.cardsSent.length, 0);
  assert.ok(env.sent.some((item) => String(item.content).includes('模板卡片已关闭')));
});

test('关键词可自定义，且默认为 工作区 / /workspace / 切换工作区', async (t) => {
  assert.deepEqual(DEFAULT_CONFIG.commands.workspace.keywords, ['工作区', '/workspace', '切换工作区']);
  const env = setup(t, { commands: { workspace: { keywords: ['切到业务库'] } } });
  const card = await openPicker(env, '切到业务库');
  assert.equal(card.main_title.title, '选择工作区');
});
