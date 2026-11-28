/**
 * Real-time progress updates for one inbound turn.
 *
 * One tracker owns the visible WeCom stream bubble of a turn. Two event feeds
 * are combined:
 * - `session/event`: committed steps, tool calls/results and turn end;
 * - `agent/assistant-stream`: live model deltas, used ONLY to advance the
 *   phase. Live model text (and especially reasoning text) is never rendered,
 *   so the chat bubble cannot leak the model's thinking.
 *
 * `start(turnId, { send, heartbeat })` no longer needs a session id: the DSH
 * session may be created after the tracker, so `bindSession(sessionId)`
 * attaches it afterwards and events are routed by session id.
 *
 * Writes are throttled (default 1500ms, 80 frames) because the WeCom reply
 * queue waits for an ack per frame. Only phase/tool changes mark the bubble
 * dirty; stream deltas just update internal state. A failed write is retried
 * twice (500ms / 1500ms backoff); if it still fails the tracker degrades to
 * heartbeat-only progress instead of aborting the turn.
 */
import { errorMessage } from './logger.js';

const TOOL_VERBS = {
  read: '读取',
  write: '写入',
  edit: '修改',
  glob: '查找',
  grep: '搜索',
  list: '列出',
  skill: '加载技能',
  pwsh: '执行命令',
  bash: '执行命令',
  spawn_teammate: '分派子任务',
  wait_agent: '等待子任务',
  present: '整理交付物',
  office_template: '准备文档',
  office_template_write: '写入文档',
  pptd_import: '解析文档',
  pptd_render: '生成文件',
  wecom_send_file: '准备附件',
  wecom_send_message: '发送消息',
};

const PHASE_TEXT = {
  preparing: '准备中…',
  thinking: '思考中…',
  tool: '调用工具…',
  writing: '整理回答…',
};

const DEFAULT_INTERVAL_MS = 1500;
const DEFAULT_MAX_MESSAGES = 80;
const DEFAULT_HEARTBEAT_MS = [60000, 300000, 900000];
const DEFAULT_DRAIN_TIMEOUT_MS = 3000;
const RETRY_DELAYS_MS = [500, 1500];
const HEARTBEAT_LIMIT = 10;
const HEARTBEAT_MIN_MS = 1000;
const HEARTBEAT_MAX_MS = 3600000;
const DETAIL_LIMIT = 36;

function short(text, limit = DETAIL_LIMIT) {
  const normalized = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.length > limit ? `…${normalized.slice(-(limit - 1))}` : normalized;
}

function basename(value) {
  const text = String(value ?? '');
  const parts = text.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : text;
}

function parseArgs(raw) {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function describeTool(name, rawArgs) {
  const tool = String(name ?? '').trim();
  if (!tool) return '';
  const args = parseArgs(rawArgs);
  const pathLike = args.path ?? args.file_path ?? args.target ?? args.project_path;
  const verb = TOOL_VERBS[tool];
  if (verb === '执行命令') {
    const command = short(args.command ?? args.script ?? '');
    return command ? `执行命令 ${command}` : '执行命令';
  }
  if (verb && pathLike) return `${verb} ${basename(pathLike)}`;
  if (verb) return verb;
  if (pathLike) return `处理 ${basename(pathLike)}`;
  return `调用 ${short(tool)}`;
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Unref every engine timer: progress updates must never keep DSH alive. */
function unref(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

/**
 * Internal retry backoff. The timer is unref'd as well; callers that need the
 * result (the turn awaits `stopAndDrain()`) hold their own event-loop work.
 */
function sleep(ms) {
  return new Promise((resolve) => {
    unref(setTimeout(resolve, ms));
  });
}

function normalizeInterval(intervalMs) {
  if (intervalMs === undefined || intervalMs === null) return DEFAULT_INTERVAL_MS;
  const number = Number(intervalMs);
  if (!Number.isFinite(number)) return DEFAULT_INTERVAL_MS;
  return Math.max(0, Math.trunc(number));
}

function normalizeCap(maxUpdates) {
  if (maxUpdates === undefined || maxUpdates === null) return DEFAULT_MAX_MESSAGES;
  const number = Number(maxUpdates);
  if (!Number.isFinite(number)) return DEFAULT_MAX_MESSAGES;
  return Math.max(0, Math.trunc(number));
}

function normalizeHeartbeatMs(value) {
  if (value === undefined || value === null) return [...DEFAULT_HEARTBEAT_MS];
  // An explicit empty array disables heartbeats (used when the user turns the
  // heartbeat option off); a non-array value falls back to the defaults.
  if (!Array.isArray(value)) return [...DEFAULT_HEARTBEAT_MS];
  const normalized = [];
  for (const item of value) {
    if (!Number.isFinite(item)) continue;
    const number = Math.trunc(item);
    if (number < HEARTBEAT_MIN_MS || number > HEARTBEAT_MAX_MS) continue;
    if (!normalized.includes(number)) normalized.push(number);
  }
  normalized.sort((left, right) => left - right);
  return normalized.slice(0, HEARTBEAT_LIMIT);
}

/** Retry delays are a test seam; production always uses [500, 1500]. */
function normalizeRetryDelays(value) {
  if (!Array.isArray(value)) return [...RETRY_DELAYS_MS];
  const normalized = value
    .filter((item) => Number.isFinite(item) && item >= 0)
    .map((item) => Math.trunc(item))
    .slice(0, 5);
  return normalized.length > 0 ? normalized : [...RETRY_DELAYS_MS];
}

function normalizeDrainTimeout(value) {
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_DRAIN_TIMEOUT_MS;
  return Math.trunc(value);
}

function inertTracker(turnId) {
  return {
    turnId: String(turnId ?? ''),
    sessionId: '',
    stopped: true,
    setPhase() {},
    bindSession() {},
    enterBackground() {},
    stop() {},
    async stopAndDrain() {},
    observe() {},
    observeAssistant() {},
  };
}

/**
 * Create the per-plugin progress ticker.
 *
 * @param {object} [options]
 * @param {object} [options.ctx] DSH context with `on()` for session events.
 * @param {object} [options.log] Leveled logger (`debug`, `warn` are used).
 * @param {number} [options.intervalMs] Minimum gap between bubble frames; 0
 *   disables throttling, omitted defaults to 1500ms.
 * @param {number} [options.maxUpdates] Maximum bubble frames; 0 is unlimited,
 *   omitted defaults to 80.
 * @param {string} [options.prefix] Bubble prefix, defaults to '🤪 疯狂处理中'.
 * @param {number[]} [options.heartbeatMs] Heartbeat tiers in ms; `[]` disables,
 *   omitted defaults to [60000, 300000, 900000].
 * @returns {{ start: (turnId: string, options?: object) => object, dispose: () => void }}
 */
export function createProgressTicker({
  ctx,
  log,
  intervalMs,
  maxUpdates,
  prefix = '🤪 疯狂处理中',
  heartbeatMs,
  retryDelaysMs,
  drainTimeoutMs,
} = {}) {
  const label = String(prefix ?? '').trim() || '🤪 疯狂处理中';
  const minGap = normalizeInterval(intervalMs);
  const cap = normalizeCap(maxUpdates);
  const heartbeatSteps = normalizeHeartbeatMs(heartbeatMs);
  const retryDelays = normalizeRetryDelays(retryDelaysMs);
  const drainTimeout = normalizeDrainTimeout(drainTimeoutMs);

  /** turnId -> tracker */
  const trackers = new Map();
  /** sessionId -> Set<turnId> */
  const sessionTurns = new Map();
  const disposers = [];
  let disposed = false;

  function unlink(tracker) {
    trackers.delete(tracker.turnId);
    if (!tracker.sessionId) return;
    const turns = sessionTurns.get(tracker.sessionId);
    if (!turns) return;
    turns.delete(tracker.turnId);
    if (turns.size === 0) sessionTurns.delete(tracker.sessionId);
  }

  function trackersForSession(sessionId) {
    const turns = sessionTurns.get(String(sessionId ?? ''));
    if (!turns || turns.size === 0) return [];
    const routed = [];
    for (const turnId of [...turns]) {
      const tracker = trackers.get(turnId);
      if (tracker) routed.push(tracker);
    }
    return routed;
  }

  function routeSessionEvent(session, event) {
    if (!event) return;
    for (const tracker of trackersForSession(session?.id)) {
      try {
        tracker.observe(event);
      } catch (error) {
        log?.debug?.(`处理会话进度事件失败：${errorMessage(error)}`);
      }
    }
  }

  function routeAssistantStream(payload) {
    if (!payload?.frame) return;
    const sessionId = payload?.agent?.id ?? payload?.sessionId ?? payload?.session?.id;
    for (const tracker of trackersForSession(sessionId)) {
      try {
        tracker.observeAssistant(payload.frame);
      } catch (error) {
        log?.debug?.(`处理模型流式进度失败：${errorMessage(error)}`);
      }
    }
  }

  if (typeof ctx?.on === 'function') {
    for (const [name, handler] of [
      ['session/event', routeSessionEvent],
      ['agent/assistant-stream', routeAssistantStream],
    ]) {
      try {
        disposers.push(ctx.on(name, handler));
      } catch (error) {
        log?.debug?.(`订阅 ${name} 事件失败：${errorMessage(error)}`);
      }
    }
  }

  function start(turnId, options = {}) {
    const id = String(turnId ?? '').trim();
    if (!id || disposed) return inertTracker(id);

    const previous = trackers.get(id);
    if (previous) previous.stop();

    const send = typeof options?.send === 'function' ? options.send : null;
    const heartbeat = typeof options?.heartbeat === 'function' ? options.heartbeat : null;

    const tracker = {
      turnId: id,
      sessionId: '',
      label,
      send,
      heartbeat,
      startedAt: Date.now(),
      phase: 'preparing',
      detail: '',
      status: PHASE_TEXT.preparing,
      lastToolName: '',
      lastSentText: '',
      lastSentAt: 0,
      updates: 0,
      dirty: true,
      timer: null,
      heartbeatTimers: [],
      stopped: false,
      background: false,
      degraded: false,
      capped: false,
      sending: false,
      inflight: null,

      /** True when the bubble must not be written at all, but heartbeats stay. */
      streamSuppressed() {
        return this.background
          || this.degraded
          || this.capped
          || typeof this.send !== 'function';
      },

      markDirty() {
        if (this.stopped) return;
        this.dirty = true;
        this.schedule();
      },

      schedule() {
        if (this.stopped || this.sending || this.streamSuppressed() || this.timer !== null) return;
        const wait = Math.max(0, minGap - (Date.now() - this.lastSentAt));
        if (wait === 0) {
          void this.flush();
          return;
        }
        this.timer = unref(setTimeout(() => {
          this.timer = null;
          void this.flush();
        }, wait));
      },

      render() {
        return `${this.label} ${formatElapsed(Date.now() - this.startedAt)} · ${this.status}`;
      },

      renderHeartbeat() {
        return `⏳ 仍在处理：${this.status}（已 ${formatElapsed(Date.now() - this.startedAt)}）`;
      },

      async sendWithRetry(text) {
        const attempts = retryDelays.length + 1;
        let lastError = null;
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          try {
            await this.send(text);
            return;
          } catch (error) {
            lastError = error;
            if (attempt >= attempts - 1) break;
            // A background/degraded/capped/stopped tracker no longer needs the
            // bubble: abort the backoff instead of blocking the turn.
            if (this.stopped || this.streamSuppressed()) break;
            log?.debug?.(`更新企微处理进度失败，${retryDelays[attempt]}ms 后重试：${errorMessage(error)}`);
            await sleep(retryDelays[attempt]);
            if (this.stopped || this.streamSuppressed()) break;
          }
        }
        throw lastError ?? new Error('更新企微处理进度失败');
      },

      async flush() {
        if (this.stopped || this.sending || this.streamSuppressed() || !this.dirty) return;
        if (cap > 0 && this.updates >= cap) {
          this.markCapped();
          return;
        }
        const text = this.render();
        this.dirty = false;
        if (text === this.lastSentText) return;
        this.sending = true;
        const write = this.sendWithRetry(text);
        this.inflight = write;
        try {
          await write;
          this.lastSentText = text;
          this.lastSentAt = Date.now();
          this.updates += 1;
          if (cap > 0 && this.updates >= cap) this.markCapped();
        } catch (error) {
          if (this.stopped || this.background || this.capped) {
            log?.debug?.(`企微处理进度写入已取消：${errorMessage(error)}`);
          } else {
            this.markDegraded(error);
          }
        } finally {
          this.sending = false;
          if (this.inflight === write) this.inflight = null;
          // A throttled dirty frame is coalesced into the next write; after
          // stop()/background/degrade there is nothing left to schedule.
          if (!this.stopped && !this.streamSuppressed() && this.dirty) this.schedule();
        }
      },

      /**
       * Advance the visible phase. Only a real phase/tool change marks the
       * bubble dirty, so repeated `thinking` steps never spam WeCom.
       *
       * @param {'preparing'|'thinking'|'tool'|'writing'|string} phase
       * @param {string} [detail] Already-human-readable Chinese detail.
       */
      setPhase(phase, detail) {
        if (this.stopped) return;
        const key = String(phase ?? '').trim() || this.phase;
        const nextDetail = typeof detail === 'string' ? detail.trim() : '';
        // Only a real phase/tool change is worth a bubble frame.
        if (key === this.phase && nextDetail === this.detail) return;
        this.phase = key;
        this.detail = nextDetail;
        this.status = nextDetail || PHASE_TEXT[key] || this.status;
        this.markDirty();
      },

      /** Attach this tracker to a DSH session; events are routed by session id. */
      bindSession(sessionId) {
        if (this.stopped) return;
        const id = String(sessionId ?? '').trim();
        if (!id || id === this.sessionId) return;
        if (this.sessionId) {
          const previous = sessionTurns.get(this.sessionId);
          if (previous) {
            previous.delete(this.turnId);
            if (previous.size === 0) sessionTurns.delete(this.sessionId);
          }
        }
        this.sessionId = id;
        const turns = sessionTurns.get(id) ?? new Set();
        turns.add(this.turnId);
        sessionTurns.set(id, turns);
      },

      observe(event) {
        if (this.stopped || !event) return;
        if (event.type === 'step/start') {
          this.setPhase('thinking');
          return;
        }
        if (event.type === 'tool/call') {
          const name = String(event.data?.name ?? '');
          this.lastToolName = name;
          const action = describeTool(name, event.data?.arguments);
          if (action) this.setPhase('tool', action);
          return;
        }
        if (event.type === 'tool/result') {
          this.setPhase(
            'thinking',
            this.lastToolName ? `完成 ${this.lastToolName}，继续思考…` : '继续思考…',
          );
          return;
        }
        if (event.type === 'turn/end') {
          this.setPhase('writing', '整理结果…');
        }
      },

      observeAssistant(frame) {
        if (this.stopped || !frame) return;
        if (frame.type === 'start' || frame.type === 'end') return;
        const chunk = frame.chunk;
        if (!chunk) return;
        // Never render model text, and never render reasoning text at all: the
        // WeCom bubble only shows a coarse phase and tool action.
        if (chunk.type === 'reasoning-delta') return;
        if (chunk.type === 'text-delta') {
          this.setPhase('writing');
          return;
        }
        if (chunk.type === 'tool-call-delta') {
          const name = String(chunk.name ?? '').trim();
          this.setPhase('tool', name ? `准备调用 ${name}…` : '准备调用工具…');
          return;
        }
        if (chunk.type === 'block-start') {
          if (chunk.blockType === 'reasoning') this.setPhase('thinking');
          else if (chunk.blockType === 'text') this.setPhase('writing');
        }
      },

      /** One-shot heartbeat: fires once per configured tier, failures only log. */
      async fireHeartbeat() {
        if (this.stopped || typeof this.heartbeat !== 'function') return;
        const text = this.renderHeartbeat();
        try {
          await this.heartbeat(text);
        } catch (error) {
          log?.debug?.(`发送企微处理心跳失败：${errorMessage(error)}`);
        }
      },

      /**
       * Long task moved to the background: stop writing the stream bubble but
       * keep heartbeats (and `setPhase`) so the chat still gets progress.
       */
      enterBackground() {
        if (this.stopped) return;
        this.background = true;
        if (this.timer !== null) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        log?.debug?.('企微处理进度气泡已转入后台，仅保留心跳');
      },

      markDegraded(error) {
        if (this.degraded) return;
        this.degraded = true;
        if (this.timer !== null) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        log?.warn?.(`更新企微处理进度失败，已降级为仅发送心跳：${errorMessage(error)}`);
      },

      markCapped() {
        if (this.capped) return;
        this.capped = true;
        if (this.timer !== null) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        log?.debug?.(`企微处理进度气泡已达 ${cap} 条上限，后续仅发送心跳`);
      },

      stop() {
        if (this.stopped) return;
        this.stopped = true;
        if (this.timer !== null) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        for (const timer of this.heartbeatTimers.splice(0)) clearTimeout(timer);
        unlink(this);
      },

      /** Stop accepting updates and wait for the last in-flight frame (3s cap). */
      async stopAndDrain() {
        this.stop();
        const pending = this.inflight;
        if (!pending) return;
        let timeoutTimer = null;
        try {
          await Promise.race([
            pending.catch(() => {}),
            new Promise((resolve) => {
              timeoutTimer = unref(setTimeout(resolve, drainTimeout));
            }),
          ]);
        } finally {
          if (timeoutTimer !== null) clearTimeout(timeoutTimer);
        }
      },
    };

    trackers.set(id, tracker);
    if (heartbeat) {
      for (const step of heartbeatSteps) {
        tracker.heartbeatTimers.push(unref(setTimeout(() => {
          void tracker.fireHeartbeat();
        }, step)));
      }
    }
    // Show the bubble right away: creating/resuming the DSH session and waiting
    // for a slow model used to be completely silent.
    tracker.schedule();
    return tracker;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const tracker of [...trackers.values()]) tracker.stop();
    trackers.clear();
    sessionTurns.clear();
    for (const disposeFn of disposers.splice(0)) {
      try {
        if (typeof disposeFn === 'function') disposeFn();
      } catch {
        // Context teardown may already have removed the listener.
      }
    }
  }

  return { start, dispose };
}
