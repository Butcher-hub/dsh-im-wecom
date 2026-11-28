/**
 * Real-time progress updates for one inbound turn.
 *
 * Two event feeds are combined:
 * - `session/event`: committed steps, tool calls/results, turn end;
 * - `agent/assistant-stream`: live model chunks (reasoning/text/tool-call
 *   deltas), so the same WeCom stream bubble shows what the agent is doing
 *   while it is doing it.
 *
 * Writes are not time-throttled: every observed change schedules an update.
 * They are serialized (one in-flight write at a time) with the latest state
 * coalesced, because the WeCom reply queue waits for an ack per frame.
 */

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

const DETAIL_LIMIT = 36;
const LIVE_TEXT_LIMIT = 48;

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

export function createProgressTicker({
  ctx,
  log,
  intervalMs = 0,
  maxUpdates = 0,
  prefix = '🤪 疯狂处理中',
} = {}) {
  const trackers = new Map();
  const disposers = [];
  const label = String(prefix ?? '').trim() || '🤪 疯狂处理中';

  function forSession(sessionId, callback) {
    const group = trackers.get(sessionId);
    if (!group) return;
    for (const tracker of group) callback(tracker);
  }

  if (typeof ctx?.on === 'function') {
    disposers.push(
      ctx.on('session/event', (session, event) => {
        forSession(session?.id, (tracker) => tracker.observe(event));
      }),
    );
    disposers.push(
      ctx.on('agent/assistant-stream', (payload) => {
        forSession(payload?.agent?.id, (tracker) => tracker.observeAssistant(payload.frame));
      }),
    );
  }

  function start(sessionId, send) {
    if (!sessionId || typeof send !== 'function') {
      return { stop() {} };
    }
    const minGap = Math.max(0, Number(intervalMs) || 0);
    const cap = Math.max(0, Number(maxUpdates) || 0);
    const tracker = {
      sessionId,
      send,
      startedAt: Date.now(),
      status: '思考中…',
      lastSentText: '',
      lastSentAt: 0,
      updates: 0,
      dirty: true,
      timer: null,
      stopped: false,
      sending: false,
      lastToolName: '',
      liveText: '',
      observe(event) {
        if (this.stopped || !event) return;
        if (event.type === 'step/start') {
          this.status = '思考中…';
          this.markDirty();
          return;
        }
        if (event.type === 'tool/call') {
          const name = String(event.data?.name ?? '');
          this.lastToolName = name;
          const label = describeTool(name, event.data?.arguments);
          if (label) {
            this.status = label;
            this.markDirty();
          }
          return;
        }
        if (event.type === 'tool/result') {
          this.status = this.lastToolName ? `完成 ${this.lastToolName}，继续思考…` : '继续思考…';
          this.markDirty();
          return;
        }
        if (event.type === 'turn/end') {
          this.status = '整理结果…';
          this.markDirty();
        }
      },
      observeAssistant(frame) {
        if (this.stopped || !frame) return;
        if (frame.type === 'start') {
          this.liveText = '';
          this.status = '思考中…';
          this.markDirty();
          return;
        }
        if (frame.type === 'end') return;
        const chunk = frame.chunk;
        if (!chunk) return;
        if (chunk.type === 'reasoning-delta') {
          this.liveText = short(`${this.liveText}${chunk.text ?? ''}`, LIVE_TEXT_LIMIT);
          this.status = `思考中：${short(this.liveText, LIVE_TEXT_LIMIT)}`;
          this.markDirty();
          return;
        }
        if (chunk.type === 'text-delta') {
          this.liveText = short(`${this.liveText}${chunk.text ?? ''}`, LIVE_TEXT_LIMIT);
          this.status = `回答中：${short(this.liveText, LIVE_TEXT_LIMIT)}`;
          this.markDirty();
          return;
        }
        if (chunk.type === 'tool-call-delta') {
          this.status = chunk.name ? `准备调用 ${chunk.name}…` : '准备调用工具…';
          this.markDirty();
          return;
        }
        if (chunk.type === 'block-start') {
          if (chunk.blockType === 'reasoning') this.status = '思考中…';
          else if (chunk.blockType === 'text') this.status = '组织回答…';
          this.markDirty();
        }
      },
      markDirty() {
        this.dirty = true;
        this.schedule();
      },
      schedule() {
        if (this.stopped || this.sending || this.timer !== null) return;
        const wait = Math.max(0, minGap - (Date.now() - this.lastSentAt));
        if (wait === 0) {
          void this.flush();
          return;
        }
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.flush();
        }, wait);
        this.timer.unref?.();
      },
      render() {
        return `${label} ${formatElapsed(Date.now() - this.startedAt)} · ${this.status}`;
      },
      async flush() {
        if (this.stopped || this.sending) return;
        if (cap > 0 && this.updates >= cap) {
          this.stop();
          return;
        }
        const text = this.render();
        if (!this.dirty && text === this.lastSentText) return;
        this.dirty = false;
        this.sending = true;
        try {
          await this.send(text);
          this.lastSentText = text;
          this.lastSentAt = Date.now();
          this.updates += 1;
          if (cap > 0 && this.updates >= cap) this.stop();
        } catch (error) {
          this.stop();
          log?.debug?.(`更新企微处理进度失败：${error?.message ?? error}`);
        } finally {
          this.sending = false;
          if (!this.stopped && this.dirty) this.schedule();
        }
      },
      stop() {
        if (this.stopped) return;
        this.stopped = true;
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
      },
    };

    const group = trackers.get(sessionId) ?? new Set();
    group.add(tracker);
    trackers.set(sessionId, group);
    return {
      stop() {
        tracker.stop();
        group.delete(tracker);
        if (group.size === 0 && trackers.get(sessionId) === group) trackers.delete(sessionId);
      },
    };
  }

  function dispose() {
    for (const group of trackers.values()) {
      for (const tracker of group) tracker.stop();
    }
    trackers.clear();
    for (const disposeFn of disposers.splice(0)) {
      try {
        disposeFn();
      } catch {
        // Ignore.
      }
    }
  }

  return { start, dispose };
}
