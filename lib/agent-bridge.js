/**
 * DSH-side session bridge: create/resume one agent per WeCom chat, deliver the
 * inbound message, wait for the turn and read the final assistant text.
 *
 * All DSH services are read through `ctx.get()` so the module stays importable
 * in unit tests and degrades with a clear error when a service is missing.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage } from './logger.js';

export function withTimeout(promise, ms, message) {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  let timer = null;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

/** Latest non-empty assistant text after the last user message of one session. */
export function lastAssistantText(session) {
  try {
    const messages = typeof session?.deriveMessages === 'function' ? session.deriveMessages() : [];
    if (!Array.isArray(messages) || messages.length === 0) return '';
    let start = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === 'user') {
        start = index;
        break;
      }
    }
    let text = '';
    for (let index = start + 1; index < messages.length; index += 1) {
      const message = messages[index];
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
      const parts = message.content
        .filter((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0)
        .map((block) => block.text.trim());
      if (parts.length > 0) text = parts.join('\n\n');
    }
    return text;
  } catch {
    return '';
  }
}

function userMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  };
}

export function createAgentBridge({ ctx, config, log, state, status }) {
  let workspaceCache = null;

  function service(name) {
    try {
      return typeof ctx.get === 'function' ? ctx.get(name) : undefined;
    } catch {
      return undefined;
    }
  }

  function resolveWorkspace() {
    if (workspaceCache) return workspaceCache;
    let workspace = config.inbound.workspace;
    if (!workspace) {
      // Prefer the DSH workspace the user touched most recently so inbound
      // automation lands in the same place as their manual sessions.
      try {
        const registry = service('workspaceRegistry');
        const workspaces = typeof registry?.list === 'function' ? registry.list() : [];
        const usable = [...workspaces]
          .filter((entry) => typeof entry?.path === 'string' && entry.path)
          .sort((left, right) => Date.parse(right.updatedAt ?? 0) - Date.parse(left.updatedAt ?? 0))
          .find((entry) => {
            try {
              return fs.statSync(entry.path).isDirectory();
            } catch {
              return false;
            }
          });
        if (usable) workspace = usable.path;
      } catch {
        // Fall through to the DSH default directory.
      }
    }
    if (!workspace) {
      const workingDirectory = service('workingDirectory');
      workspace = workingDirectory?.defaultDirectory || process.cwd();
    }
    workspaceCache = path.resolve(workspace);
    return workspaceCache;
  }

  function modelSelection() {
    if (config.inbound.model?.provider && config.inbound.model?.model) {
      return { provider: config.inbound.model.provider, model: config.inbound.model.model };
    }
    try {
      const selection = service('agentDefaultModel')?.currentSelection?.();
      if (selection?.provider && selection?.model) return selection;
    } catch {
      // Fall through to the explicit error below.
    }
    return null;
  }

  async function configure(agent) {
    const permissionPresets = service('permissionPresets');
    if (permissionPresets && typeof permissionPresets.set === 'function') {
      try {
        permissionPresets.set(agent.session, config.inbound.permissionPreset);
      } catch (error) {
        log.warn(`应用权限预设 ${config.inbound.permissionPreset} 失败：${errorMessage(error)}`);
      }
    }
    if (config.inbound.approval === 'never') {
      const approval = service('approval');
      if (approval && typeof approval.setPolicy === 'function') {
        try {
          approval.setPolicy(agent, 'never');
        } catch (error) {
          log.warn(`关闭会话审批失败：${errorMessage(error)}`);
        }
      }
    }
  }

  async function workspaceEntity(workspace = resolveWorkspace()) {
    const registry = service('workspaceRegistry');
    if (!registry) return null;
    try {
      await registry.create?.(workspace);
    } catch (error) {
      log.debug(`注册工作区失败：${errorMessage(error)}`);
    }
    try {
      const target = path.resolve(workspace).toLowerCase();
      return (
        (typeof registry.list === 'function' ? registry.list() : []).find(
          (item) => typeof item?.path === 'string' && path.resolve(item.path).toLowerCase() === target,
        ) ?? null
      );
    } catch {
      return null;
    }
  }

  async function attachSession(sessionId, workspace) {
    if (!sessionId) return;
    try {
      const entity = await workspaceEntity(workspace);
      await entity?.attachSession?.(sessionId);
    } catch (error) {
      log.debug(`把 DSH 会话挂到工作区失败：${errorMessage(error)}`);
    }
  }

  async function desiredPreset() {
    const configured = config.inbound.agentPreset;
    const presets = service('agentPresets');
    if (!presets?.list) return configured;
    try {
      const roster = await presets.list();
      const ids = new Set(
        (Array.isArray(roster) ? roster : [])
          .filter((preset) => preset && !preset.broken && typeof preset.id === 'string')
          .map((preset) => preset.id),
      );
      if (configured && ids.has(configured)) return configured;
      for (const fallback of ['cordis', 'standard']) {
        if (ids.has(fallback)) return fallback;
      }
    } catch (error) {
      log.debug(`读取 Agent 预设列表失败：${errorMessage(error)}`);
    }
    return configured;
  }

  async function resolvedPreset() {
    const presets = service('agentPresets');
    if (!presets?.resolve) return { presets, preset: null };
    for (const candidate of [await desiredPreset(), 'standard']) {
      if (!candidate) continue;
      try {
        const preset = await presets.resolve(candidate);
        if (preset?.id) return { presets, preset };
      } catch (error) {
        log.debug(`解析 Agent 预设 ${candidate} 失败：${errorMessage(error)}`);
      }
    }
    return { presets, preset: null };
  }

  async function releasePresetScope(scope) {
    if (!scope) return;
    try {
      if (typeof scope[Symbol.asyncDispose] === 'function') await scope[Symbol.asyncDispose]();
      else if (typeof scope.dispose === 'function') await scope.dispose();
    } catch (error) {
      log.debug(`释放 Agent 预设作用域失败：${errorMessage(error)}`);
    }
  }

  /** Composition is caller-owned: mount the preset inside the Agent setup callback. */
  async function mountPreset(agentCtx, agent) {
    const presets = service('agentPresets');
    if (!presets?.mount) return;
    const candidates = [];
    try {
      const stored = presets.presetForSession?.(agent.session);
      if (stored) candidates.push(stored);
    } catch {
      // Fall back to the configured preset below.
    }
    candidates.push(await desiredPreset());
    for (const id of [...new Set(candidates.filter(Boolean))]) {
      try {
        await presets.mount(agentCtx, id);
        log.info(`会话 ${agent.id} 已挂载 Agent 预设 ${id}`);
        return;
      } catch (error) {
        log.warn(`挂载 Agent 预设 ${id} 失败：${errorMessage(error)}`);
      }
    }
  }

  async function ensureAgent(chatKey, { chatId = '', chatType = 'single' } = {}) {
    const existing = state.getSession(chatKey);
    if (existing?.sessionId) {
      let live = null;
      try {
        live = ctx.agents.get(existing.sessionId);
      } catch {
        live = null;
      }
      if (live) {
        await configure(live);
        await attachSession(live.id, resolveWorkspace());
        status?.setPaths?.({ workspace: resolveWorkspace() });
        return live;
      }
      try {
        const handle = await ctx.agents.resume({
          resumeSessionId: existing.sessionId,
          setup: async (agentCtx, agent) => {
            await mountPreset(agentCtx, agent);
          },
        });
        await configure(handle.agent);
        await attachSession(handle.agent.id, resolveWorkspace());
        state.setSession(chatKey, { sessionId: existing.sessionId, chatId: chatId || existing.chatId, chatType, workspace: resolveWorkspace() });
        status?.setPaths?.({ workspace: resolveWorkspace() });
        return handle.agent;
      } catch (error) {
        log.warn(`恢复 DSH 会话 ${existing.sessionId} 失败，将新建：${errorMessage(error)}`);
        state.removeSession(chatKey);
      }
    }

    const workspace = resolveWorkspace();
    fs.mkdirSync(workspace, { recursive: true });
    await workspaceEntity(workspace);
    status?.setPaths?.({ workspace });
    const selection = modelSelection();
    if (!selection) throw new Error('没有可用的默认模型：请配置 inbound.model.provider/model，或在 DSH 中设置默认模型');
    const { presets, preset } = await resolvedPreset();
    const meta = { cwd: workspace };
    if (preset?.id) meta.agentPreset = preset.id;
    const agentOptions = { provider: selection.provider, model: selection.model };
    if (selection.reasoningEffort) agentOptions.reasoningEffort = selection.reasoningEffort;
    const sessionId = randomUUID();
    const scope = preset?.id ? await presets?.acquireScope?.(preset.id) : null;
    try {
      const createOptions = { sessionId, meta, agentOptions };
      if (preset?.id && typeof presets?.mount === 'function') {
        createOptions.setup = async (agentCtx) => {
          await presets.mount(agentCtx, preset.id);
        };
      }
      const handle = await ctx.agents.create(createOptions);
      await configure(handle.agent);
      await attachSession(sessionId, workspace);
      state.setSession(chatKey, { sessionId, chatId, chatType, workspace });
      log.info(`已为 ${chatKey} 创建 DSH 会话 ${sessionId}（预设 ${preset?.id ?? '无'}）`);
      return handle.agent;
    } finally {
      await releasePresetScope(scope);
    }
  }

  async function ask(agent, text, options = {}) {
    agent.followup(userMessage(text));
    // WeCom closes a stream bubble that stays open for about 10 minutes, so the
    // notice (which closes the stream) must fire before that even when the user
    // configures a longer turnTimeoutMs.
    const WECom_STREAM_LIFETIME_MS = 9 * 60 * 1000;
    const softMs = Math.max(
      1000,
      Math.min(Math.floor(config.reply.turnTimeoutMs * 0.9), WECom_STREAM_LIFETIME_MS),
    );
    let noticeTimer = null;
    if (typeof options.onSlow === 'function') {
      noticeTimer = setTimeout(() => {
        Promise.resolve(options.onSlow()).catch((error) => log.warn(`发送超时提醒失败：${errorMessage(error)}`));
      }, softMs);
      noticeTimer.unref?.();
    }
    try {
      await Promise.resolve(agent.whenIdle());
    } finally {
      if (noticeTimer !== null) clearTimeout(noticeTimer);
    }
    return lastAssistantText(agent.session) || config.reply.emptyText;
  }

  async function promptSession(sessionId, text) {
    if (!sessionId) return false;
    let live = null;
    try {
      live = ctx.agents.get(sessionId);
    } catch {
      live = null;
    }
    if (live) {
      live.followup(userMessage(text));
      return true;
    }
    const record = state.getSessionBySessionId(sessionId);
    if (!record) return false;
    const agent = await ensureAgent(record.chatKey, { chatId: record.chatId, chatType: record.chatType });
    agent.followup(userMessage(text));
    return true;
  }

  return {
    resolveWorkspace,
    invalidateWorkspace() {
      workspaceCache = null;
    },
    ensureAgent,
    ask,
    promptSession,
    cancelSession(sessionId) {
      if (!sessionId) return false;
      try {
        const agent = ctx.agents.get(sessionId);
        if (!agent) return false;
        agent.cancel({ kind: 'user' });
        return true;
      } catch {
        return false;
      }
    },
    isBridgeSession: (sessionId) => state.isBridgeSession(sessionId),
  };
}
