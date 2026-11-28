/**
 * Turn-completion notifications for sessions that are not handled by the
 * inbound bridge (those already receive their answer inside WeCom). Rate
 * limited and best-effort: a failed notification never affects the session.
 */
import { lastAssistantText } from './agent-bridge.js';
import { errorMessage } from './logger.js';
import { truncateUtf8 } from './media.js';

const PER_SESSION_COOLDOWN_MS = 30000;
const WINDOW_MS = 60000;
const WINDOW_MAX = 10;

export function createNotifier({ ctx, config, log, state, bridge, getConnection, status, now = Date.now }) {
  const lastSessionNotify = new Map();
  let windowStart = now();
  let windowCount = 0;

  async function sendTurnNotice(session, reason) {
    const active = getConnection?.();
    if (!active?.isReady) return;
    const target = config.notify.chatId || state.lastGroupChatId;
    if (!target) return;
    const sessionId = String(session?.id ?? '');
    const previous = lastSessionNotify.get(sessionId) ?? 0;
    if (now() - previous < PER_SESSION_COOLDOWN_MS) return;
    if (now() - windowStart > WINDOW_MS) {
      windowStart = now();
      windowCount = 0;
    }
    if (windowCount >= WINDOW_MAX) return;

    let workspace = '';
    try {
      const workingDirectory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined;
      workspace = workingDirectory?.get?.(session) ?? '';
    } catch {
      workspace = '';
    }
    const lines = [
      '**DSH 会话通知**',
      `- 会话：${sessionId}`,
      `- 工作区：${workspace || '未知'}`,
      `- 状态：${reason === 'error' ? '执行出错' : '回合完成'}`,
    ];
    if (config.notify.includeSummary) {
      const summary = truncateUtf8(lastAssistantText(session), 500);
      if (summary) lines.push('', summary);
    }
    const body = lines.join('\n');

    lastSessionNotify.set(sessionId, now());
    windowCount += 1;
    try {
      await active.sendMarkdown(target, body);
      status.record({
        direction: 'out',
        chatKey: `chat:${target}`,
        type: 'notify',
        summary: `${reason} · ${sessionId.slice(0, 8)}`,
        status: 'ok',
      });
    } catch (error) {
      log.warn(`发送会话通知失败：${errorMessage(error)}`);
    }
  }

  function onSessionEvent(session, event) {
    if (!config.notify.enabled) return;
    if (event?.type !== 'turn/end') return;
    const reason = event?.data?.reason?.kind;
    if (reason === 'completed' && !config.notify.onCompleted) return;
    if (reason !== 'completed' && reason !== 'error') return;
    if (reason === 'error' && !config.notify.onError) return;
    if (config.notify.scope === 'non-bridge' && bridge.isBridgeSession(String(session?.id ?? ''))) return;
    void sendTurnNotice(session, reason).catch((error) => log.warn(`会话通知处理失败：${errorMessage(error)}`));
  }

  const disposeEvent = typeof ctx.on === 'function' ? ctx.on('session/event', onSessionEvent) : () => {};
  return {
    dispose() {
      try {
        if (typeof disposeEvent === 'function') disposeEvent();
      } catch {
        // Context teardown may already have removed the listener.
      }
      lastSessionNotify.clear();
    },
  };
}
