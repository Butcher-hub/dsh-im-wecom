/**
 * Agent-facing tools. Descriptions explain when to use each tool; the final
 * assistant text of an inbound turn is delivered automatically, so these tools
 * are for extra pushes, files and interactive cards.
 *
 * Parameters and output schemas are written as plain JSON Schema because the
 * bundle registers ToolDefinitions directly (no @deepseek-ai/dsh-tools import).
 */
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage } from './logger.js';
import { formatBytes, resolveWorkspacePath, truncateUtf8 } from './media.js';

const GENERIC_OUTPUT = { type: 'object', additionalProperties: true };

function renderJson(_args, value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
}

function params(properties, required = []) {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

function stringArg(args, name) {
  return typeof args?.[name] === 'string' ? args[name].trim() : '';
}

export function registerTools({ ctx, config, log, state, status, bridge, cards, getConnection, outbox }) {
  const tools = ctx.tools;
  const disposers = [];

  function register(definition) {
    disposers.push(tools.register(definition));
  }

  function activeConnection() {
    const connection = getConnection?.();
    if (!connection?.isReady) throw new Error('企业微信连接未就绪，请确认机器人凭据与网络状态（可调用 wecom_status 查看）');
    return connection;
  }

  function resolveChatId(exec, explicit) {
    const requested = typeof explicit === 'string' ? explicit.trim() : '';
    if (requested) return requested;
    const sessionId = exec?.agent?.session?.id;
    if (sessionId) {
      const record = state.getSessionBySessionId(sessionId);
      if (record?.chatId) return record.chatId;
    }
    if (config.outbound.defaultChatId) return config.outbound.defaultChatId;
    throw new Error('未指定 chat_id，当前会话也没有对应的企微会话；可传 chat_id 或配置 outbound.defaultChatId');
  }

  function cwdOf(exec) {
    const session = exec?.agent?.session;
    if (session) {
      try {
        const workingDirectory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined;
        const cwd = workingDirectory?.get?.(session);
        if (cwd) return cwd;
      } catch {
        // Fall back to the configured workspace.
      }
    }
    return bridge.resolveWorkspace();
  }

  function recordOutbound(chatId, type, summary, statusText = 'ok') {
    status.record({ direction: 'out', chatKey: `chat:${chatId}`, type, summary, status: statusText });
  }

  register({
    name: 'wecom_status',
    description:
      'Read the WeCom bridge status: connection phase, redacted bot id, workspace and inbox paths, chat/session counts, and the most recent inbound/outbound events. Use it when the user asks whether the WeCom bot is connected or which chat to send to.',
    parameters: params({}),
    output: { schema: GENERIC_OUTPUT, render: renderJson },
    timeoutMs: 15000,
    async execute() {
      const connection = getConnection?.();
      const snapshot = status.snapshot();
      const workspace = bridge.resolveWorkspace();
      const paths = snapshot.paths?.workspace
        ? snapshot.paths
        : { workspace, inbox: path.join(workspace, ...config.inbound.inboxDir.split('/')) };
      return {
        ok: Boolean(connection?.isReady),
        connection: connection ? connection.state : { phase: 'unconfigured' },
        bridge: state.snapshot(),
        cards: cards.size,
        paths,
        counters: snapshot.counters,
        recent: snapshot.recent,
        runtime: snapshot.runtime ?? {},
        lastSendError: snapshot.lastSendError ?? null,
      };
    },
  });

  register({
    name: 'wecom_send_message',
    description:
      'Send a Markdown (or plain text rendered as Markdown) message to a WeCom chat. The final assistant text of an inbound WeCom turn is delivered automatically, so use this only for an extra push to another chat or an additional message. Target resolution: chat_id argument, then the chat bound to the current DSH session, then outbound.defaultChatId.',
    parameters: params(
      {
        chat_id: {
          type: 'string',
          description: 'WeCom userid (single chat) or chatid (group chat). Optional when the current session is bound to a WeCom chat.',
        },
        text: { type: 'string', description: 'Plain text content. Ignored when markdown is provided.' },
        markdown: { type: 'string', description: 'Markdown content supported by WeCom markdown messages.' },
      },
    ),
    output: { schema: GENERIC_OUTPUT, render: renderJson },
    timeoutMs: 30000,
    async execute(args, exec) {
      const content = stringArg(args, 'markdown') || stringArg(args, 'text');
      if (!content) throw new Error('需要提供 text 或 markdown 内容');
      const chatId = resolveChatId(exec, args?.chat_id);
      const connection = activeConnection();
      const body = truncateUtf8(content, Math.min(config.reply.maxBytes, 20400));
      await connection.sendMarkdown(chatId, body);
      recordOutbound(chatId, 'markdown', body.slice(0, 60));
      log.debug(`已向 ${chatId} 发送 Markdown 消息（${Buffer.byteLength(body, 'utf8')} 字节）`);
      return { ok: true, chatId, bytes: Buffer.byteLength(body, 'utf8'), msgtype: 'markdown' };
    },
  });

  register({
    name: 'wecom_send_file',
    description:
      'Upload one file from the workspace and send it to a WeCom chat as a file or image. The path must stay inside the workspace unless outbound.allowOutsideWorkspace is enabled. Files produced during a WeCom inbound turn are auto-delivered at turn end (new/modified inbox files, files linked in the answer and presented deliverables), so calling this tool is optional; use it to send an older file, a file outside the auto-send scope, or to target another WeCom chat explicitly.',
    parameters: params(
      {
        path: { type: 'string', description: 'File path, absolute or relative to the current working directory.' },
        chat_id: {
          type: 'string',
          description: 'WeCom userid or chatid. Optional when the current session is bound to a WeCom chat.',
        },
        filename: { type: 'string', description: 'Display filename shown in WeCom. Defaults to the source basename.' },
        media_type: { type: 'string', enum: ['file', 'image'], description: 'Send as file (default) or image.' },
      },
      ['path'],
    ),
    output: { schema: GENERIC_OUTPUT, render: renderJson },
    timeoutMs: 180000,
    async execute(args, exec) {
      const inputPath = stringArg(args, 'path');
      if (!inputPath) throw new Error('缺少文件路径 path');
      const chatId = resolveChatId(exec, args?.chat_id);
      const connection = activeConnection();
      const resolved = resolveWorkspacePath({
        cwd: cwdOf(exec),
        workspace: bridge.resolveWorkspace(),
        input: inputPath,
        allowOutside: config.outbound.allowOutsideWorkspace,
      });
      if (resolved.size <= 0) throw new Error(`文件为空：${inputPath}`);
      if (resolved.size > config.outbound.maxUploadBytes) {
        throw new Error(`文件超过发送上限（${formatBytes(resolved.size)} > ${formatBytes(config.outbound.maxUploadBytes)}）`);
      }
      const mediaType = args?.media_type === 'image' ? 'image' : 'file';
      const filename = stringArg(args, 'filename') || resolved.name;
      const buffer = fs.readFileSync(resolved.realPath);
      const sessionId = exec?.agent?.session?.id;
      const record = sessionId ? state.getSessionBySessionId(sessionId) : null;
      const chatKey =
        record?.chatId === chatId ? `${record.chatType === 'group' ? 'group' : 'single'}:${chatId}` : '';
      if (chatKey && outbox?.isTurnActive?.(chatKey)) {
        outbox.bufferOutboundFile(chatKey, { chatId, mediaType, filename, buffer, sourcePath: resolved.realPath });
        log.debug(`本轮回答结束后发送附件 ${filename}（${formatBytes(buffer.length)}）`);
        return {
          ok: true,
          chatId,
          bytes: buffer.length,
          filename,
          mediaType,
          queued: true,
          note: '文件已排队，将在本轮最终回答之后自动发送。',
        };
      }
      const result = await connection.sendMedia(chatId, mediaType, buffer, filename);
      status.inc('filesOut');
      recordOutbound(chatId, mediaType, `文件 ${filename}（${formatBytes(buffer.length)}）`);
      log.debug(`已向 ${chatId} 发送 ${mediaType} ${filename}`);
      return {
        ok: true,
        chatId,
        bytes: buffer.length,
        filename,
        mediaId: result.mediaId,
        mediaType,
      };
    },
  });

  register({
    name: 'wecom_send_card',
    description:
      'Send a WeCom template card with an optional button row. Clicking a button records the choice and, when the button defines a prompt, injects that prompt into the bound DSH session as a new user message. Use it for lightweight confirmation or quick-reply flows; authorization-sensitive approvals must stay in the DSH UI.',
    parameters: params(
      {
        chat_id: {
          type: 'string',
          description: 'WeCom userid or chatid. Optional when the current session is bound to a WeCom chat.',
        },
        title: { type: 'string', description: 'Card main title.' },
        text: { type: 'string', description: 'Short card description.' },
        buttons: {
          type: 'array',
          description:
            'Up to 6 buttons. Each button needs text and key; optional prompt is sent to the DSH session when clicked.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              text: { type: 'string' },
              key: { type: 'string' },
              prompt: { type: 'string' },
            },
            required: ['text'],
          },
        },
      },
      ['title'],
    ),
    output: { schema: GENERIC_OUTPUT, render: renderJson },
    timeoutMs: 30000,
    async execute(args, exec) {
      if (!config.cards.enabled) throw new Error('模板卡片已通过配置关闭（cards.enabled=false）');
      const title = stringArg(args, 'title');
      if (!title) throw new Error('缺少卡片标题 title');
      const chatId = resolveChatId(exec, args?.chat_id);
      const connection = activeConnection();
      const rawButtons = Array.isArray(args?.buttons) ? args.buttons.slice(0, 6) : [];
      const buttons = rawButtons.map((button, index) => ({
        text: String(button?.text ?? `按钮${index + 1}`).slice(0, 10),
        key: String(button?.key ?? `btn_${index + 1}`).slice(0, 64),
        prompt: typeof button?.prompt === 'string' ? button.prompt : '',
      }));
      const sessionId = exec?.agent?.session?.id ?? '';
      const taskId = cards.create({ chatId, sessionId, buttons, title });
      const templateCard = {
        card_type: buttons.length > 0 ? 'button_interaction' : 'text_notice',
        main_title: { title: truncateUtf8(title, 78) },
        task_id: taskId,
      };
      const description = stringArg(args, 'text');
      if (description) templateCard.sub_title_text = truncateUtf8(description, 336);
      if (buttons.length > 0) {
        templateCard.button_list = buttons.map((button, index) => ({
          text: button.text,
          key: button.key,
          style: index === 0 ? 1 : 2,
        }));
      }
      await connection.sendCard(chatId, templateCard);
      status.inc('cards');
      recordOutbound(chatId, 'card', title);
      return { ok: true, chatId, taskId, buttons: buttons.length };
    },
  });

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose();
      } catch (error) {
        log.debug(`注销工具失败：${errorMessage(error)}`);
      }
    }
  };
}
