/**
 * Runtime status shared by the agent tools, the Host status endpoint, and the
 * Client settings panel. Every value exposed here is already redacted.
 */
import { maskId } from './config.js';

export function maskChatKey(chatKey) {
  if (!chatKey) return '';
  const text = String(chatKey);
  const index = text.indexOf(':');
  if (index < 0) return maskId(text);
  return `${text.slice(0, index)}:${maskId(text.slice(index + 1))}`;
}

export function createStatus({ config, log, now = Date.now, credentialSource = 'unknown' }) {
  const startedAt = now();
  const connection = {
    phase: 'unconfigured',
    botIdMasked: '',
    wsUrl: '',
    since: null,
    lastError: null,
  };
  const counters = {
    received: 0,
    replied: 0,
    failed: 0,
    failedOutbound: 0,
    filesIn: 0,
    filesOut: 0,
    cards: 0,
  };
  const recent = [];
  let workspace = '';
  let inbox = '';
  let currentCredentialSource = credentialSource;
  let bridgeInfoProvider = null;
  let runtimeInfoProvider = null;
  let sendError = null;

  return {
    startedAt,
    setCredentialSource(source) {
      if (typeof source === 'string' && source) currentCredentialSource = source;
    },
    setBridgeInfo(provider) {
      bridgeInfoProvider = typeof provider === 'function' ? provider : null;
    },
    setRuntimeInfo(provider) {
      runtimeInfoProvider = typeof provider === 'function' ? provider : null;
    },
    setConnection(patch) {
      if (!patch || typeof patch !== 'object') return;
      const phaseChanged = patch.phase !== undefined && patch.phase !== connection.phase;
      Object.assign(connection, patch);
      if (phaseChanged) connection.since = now();
    },
    setError(message) {
      connection.lastError = message ? { message: String(message), time: now() } : null;
    },
    /**
     * Last failed outbound send (reply, attachment, card or notice). The
     * inbound router passes null after a successful send to clear it.
     */
    setSendError(message) {
      sendError = message ? { message: String(message).slice(0, 200), time: now() } : null;
    },
    setPaths({ workspace: nextWorkspace, inbox: nextInbox } = {}) {
      if (typeof nextWorkspace === 'string' && nextWorkspace) workspace = nextWorkspace;
      if (typeof nextInbox === 'string' && nextInbox) inbox = nextInbox;
    },
    inc(name, by = 1) {
      if (Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += by;
    },
    record(entry) {
      if (!entry || typeof entry !== 'object') return;
      recent.unshift({
        time: now(),
        direction: entry.direction === 'out' || entry.direction === 'system' ? entry.direction : 'in',
        chatKey: maskChatKey(entry.chatKey),
        chatType: entry.chatType === 'group' ? 'group' : 'single',
        type: entry.type ? String(entry.type) : 'unknown',
        summary: entry.summary ? String(entry.summary).slice(0, 160) : '',
        status: entry.status ? String(entry.status) : 'ok',
      });
      if (recent.length > config.status.recentLimit) recent.length = config.status.recentLimit;
    },
    snapshot() {
      let runtime = {};
      if (runtimeInfoProvider) {
        try {
          const value = runtimeInfoProvider();
          if (value && typeof value === 'object' && !Array.isArray(value)) runtime = { ...value };
        } catch {
          // A broken provider must never break the status endpoint or tools.
          runtime = {};
        }
      }
      return {
        startedAt,
        connection: { ...connection },
        counters: { ...counters },
        recent: recent.map((entry) => ({ ...entry })),
        paths: { workspace, inbox },
        bridge: bridgeInfoProvider ? bridgeInfoProvider() : {},
        runtime,
        lastSendError: sendError ? { ...sendError } : null,
        config: {
          credentialSource: currentCredentialSource,
          scope: config.inbound.scope,
          permissionPreset: config.inbound.permissionPreset,
          approval: config.inbound.approval,
          notifyEnabled: config.notify.enabled,
          cardsEnabled: config.cards.enabled,
        },
      };
    },
  };
}

/** Register GET /dsh-wecom/status for the Client settings panel. */
export function registerStatusRoute({ ctx, config, status, log }) {
  if (!config.status.enabled) return () => {};
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
  if (!webServer || typeof webServer.register !== 'function') {
    log?.warn?.('webServer 不可用，状态面板停用（收发不受影响）');
    return () => {};
  }
  try {
    return webServer.register({
      kind: 'exact',
      path: '/dsh-wecom/status',
      handler(request, response) {
        try {
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            response.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' });
            response.end('Method Not Allowed');
            return;
          }
          const body = JSON.stringify(status.snapshot());
          response.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'content-length': Buffer.byteLength(body),
          });
          if (request.method === 'HEAD') response.end();
          else response.end(body);
        } catch (error) {
          log?.warn?.(`状态接口失败：${error?.message ?? error}`);
          try {
            response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
            response.end('status unavailable');
          } catch {
            // Response may already be closed.
          }
        }
      },
    });
  } catch (error) {
    log?.warn?.(`注册状态路由失败：${error?.message ?? error}`);
    return () => {};
  }
}
