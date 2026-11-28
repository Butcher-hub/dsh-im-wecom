/**
 * Thin lifecycle wrapper around the official WeCom smart-robot Node SDK.
 *
 * The SDK is imported lazily so the bundle can be installed and unit-tested
 * without network access; activation only needs it when credentials exist.
 */
import { maskId } from './config.js';
import { errorMessage } from './logger.js';

export const DEFAULT_WS_URL = 'wss://openws.work.weixin.qq.com';
const MESSAGE_EVENTS = ['message.text', 'message.image', 'message.mixed', 'message.voice', 'message.file', 'message.video'];

function ackError(frame, action) {
  if (frame && typeof frame.errcode === 'number' && frame.errcode !== 0) {
    throw new Error(`${action}失败：errcode=${frame.errcode} ${frame.errmsg ?? ''}`.trim());
  }
}

export function createConnection({ config, credentials, log, status, sdk, handlers = {} }) {
  let client = null;
  let disposed = false;
  let phase = 'unconfigured';
  const wsUrl = config.bot.wsUrl || DEFAULT_WS_URL;
  const botIdMasked = maskId(credentials?.botId ?? '');

  function setPhase(next, error) {
    phase = next;
    const patch = { phase: next, botIdMasked, wsUrl };
    if (error) patch.lastError = { message: String(error).slice(0, 500), time: Date.now() };
    else if (next === 'authenticated') patch.lastError = null;
    try {
      status?.setConnection(patch);
    } catch {
      // Status is diagnostic only.
    }
  }

  function wireEvents() {
    client.on('connected', () => {
      if (disposed) return;
      setPhase('connecting');
    });
    client.on('authenticated', () => {
      if (disposed) return;
      setPhase('authenticated');
      log.info('企业微信智能机器人认证成功');
    });
    client.on('disconnected', (reason) => {
      if (disposed) return;
      setPhase('reconnecting', `连接断开：${reason ?? 'unknown'}`);
    });
    client.on('reconnecting', (attempt) => {
      if (disposed) return;
      setPhase('reconnecting');
      log.warn(`企业微信连接重连中（第 ${attempt} 次）`);
    });
    client.on('error', (error) => {
      if (disposed) return;
      const message = errorMessage(error);
      log.warn(`企业微信连接错误：${message}`);
      setPhase(phase === 'authenticated' ? 'reconnecting' : 'error', message);
    });
    for (const event of MESSAGE_EVENTS) {
      client.on(event, (frame) => {
        if (disposed) return;
        try {
          handlers.onMessage?.(frame);
        } catch (error) {
          log.error(`处理消息事件失败：${errorMessage(error)}`);
        }
      });
    }
    client.on('event.template_card_event', (frame) => {
      if (disposed) return;
      try {
        handlers.onCardEvent?.(frame);
      } catch (error) {
        log.error(`处理卡片事件失败：${errorMessage(error)}`);
      }
    });
    client.on('event.enter_chat', (frame) => {
      if (disposed) return;
      try {
        handlers.onEnterChat?.(frame);
      } catch (error) {
        log.error(`处理进入会话事件失败：${errorMessage(error)}`);
      }
    });
  }

  async function start() {
    if (disposed) return false;
    if (!credentials?.botId || !credentials?.secret) {
      setPhase('unconfigured');
      return false;
    }
    let module = sdk;
    if (!module) {
      try {
        module = await import('@wecom/aibot-node-sdk');
      } catch (error) {
        const message = `加载 @wecom/aibot-node-sdk 失败：${errorMessage(error)}`;
        log.error(message);
        setPhase('error', message);
        return false;
      }
    }
    const WSClient = module?.WSClient ?? module?.default?.WSClient;
    if (typeof WSClient !== 'function') {
      const message = 'SDK 未导出 WSClient，版本可能不兼容';
      log.error(message);
      setPhase('error', message);
      return false;
    }
    try {
      const options = {
        botId: credentials.botId,
        secret: credentials.secret,
        maxReconnectAttempts: config.bot.maxReconnectAttempts,
        heartbeatInterval: config.bot.heartbeatInterval,
        logger: {
          debug: (...args) => log.debug(...args),
          info: (...args) => log.debug(...args),
          warn: (...args) => log.warn(...args),
          error: (...args) => log.error(...args),
        },
      };
      if (config.bot.wsUrl) options.wsUrl = config.bot.wsUrl;
      client = new WSClient(options);
      wireEvents();
      setPhase('connecting');
      client.connect();
      return true;
    } catch (error) {
      const message = `启动企业微信连接失败：${errorMessage(error)}`;
      log.error(message);
      setPhase('error', message);
      return false;
    }
  }

  function requireReady() {
    if (disposed) throw new Error('企业微信连接已关闭');
    if (!client || phase !== 'authenticated') throw new Error(`企业微信连接未就绪（当前状态：${phase}）`);
    return client;
  }

  return {
    start,
    get isReady() {
      return !disposed && phase === 'authenticated';
    },
    get state() {
      return { phase, botIdMasked, wsUrl };
    },
    getPhase() {
      return phase;
    },
    async sendMarkdown(chatId, content) {
      const active = requireReady();
      const frame = await active.sendMessage(chatId, { msgtype: 'markdown', markdown: { content } });
      ackError(frame, '发送 Markdown');
      return frame;
    },
    async sendCard(chatId, templateCard) {
      const active = requireReady();
      const frame = await active.sendMessage(chatId, { msgtype: 'template_card', template_card: templateCard });
      ackError(frame, '发送卡片');
      return frame;
    },
    async sendMedia(chatId, mediaType, buffer, filename) {
      const active = requireReady();
      const uploaded = await active.uploadMedia(buffer, { type: mediaType, filename });
      const mediaId = uploaded?.media_id;
      if (!mediaId) throw new Error('上传素材未返回 media_id');
      const frame = await active.sendMediaMessage(chatId, mediaType, mediaId);
      ackError(frame, '发送媒体');
      return { mediaId, type: mediaType, bytes: buffer.length };
    },
    async download(url, aesKey) {
      const active = requireReady();
      const result = await active.downloadFile(url, aesKey);
      const buffer = Buffer.isBuffer(result?.buffer) ? result.buffer : Buffer.from(result?.buffer ?? []);
      return { buffer, filename: result?.filename };
    },
    async replyStream(frame, streamId, content, finish) {
      const active = requireReady();
      const ack = await active.replyStream(frame, streamId, content, finish === true);
      ackError(ack, '回复消息');
      return ack;
    },
    /**
     * Progress frames must never queue behind the WeCom ack round-trip: the SDK
     * exposes a non-blocking variant that skips a frame while the previous one
     * for the same req_id is still unacknowledged. Final answers keep using the
     * blocking `replyStream`.
     */
    async replyProgressStream(frame, streamId, content) {
      const active = requireReady();
      if (typeof active.replyStreamNonBlocking === 'function') {
        const ack = await active.replyStreamNonBlocking(frame, streamId, content, false);
        if (ack === 'skipped') return { skipped: true };
        ackError(ack, '更新进度');
        return { skipped: false };
      }
      const ack = await active.replyStream(frame, streamId, content, false);
      ackError(ack, '更新进度');
      return { skipped: false };
    },
    async replyWelcome(frame, body) {
      const active = requireReady();
      const ack = await active.replyWelcome(frame, body);
      ackError(ack, '回复欢迎语');
      return ack;
    },
    async updateCard(frame, templateCard, userIds) {
      const active = requireReady();
      const ack = await active.updateTemplateCard(frame, templateCard, userIds);
      ackError(ack, '更新卡片');
      return ack;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        client?.disconnect();
      } catch (error) {
        log.debug(`断开连接时出错：${errorMessage(error)}`);
      }
      client = null;
      phase = 'closed';
    },
  };
}
