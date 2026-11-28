/**
 * Inbound WeCom message pipeline:
 * dedupe -> ack -> per-chat serial queue -> download attachments
 * -> DSH session turn -> final reply (stream reply, active-send fallback).
 * Every sender is accepted; replies go back to the sender's conversation.
 */
import path from 'node:path';
import { errorMessage } from './logger.js';
import { withTimeout } from './agent-bridge.js';
import { formatBytes, saveInboxFile, sniffImage, truncateUtf8 } from './media.js';
import { createProgressTicker } from './progress.js';

const MAX_QUEUE_PER_CHAT = 10;
const MEDIA_DOWNLOAD_TIMEOUT_MS = 180000;
const PENDING_ATTACHMENT_TTL_MS = 30 * 60 * 1000;

export function chatKeyOf(body) {
  const type = body?.chattype === 'group' ? 'group' : 'single';
  const id = type === 'group' ? body?.chatid : body?.from?.userid;
  return `${type}:${id || 'unknown'}`;
}

export function replyTargetOf(body) {
  return body?.chattype === 'group' ? (body?.chatid ?? '') : (body?.from?.userid ?? '');
}

function newStreamId() {
  return `stream_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function shortId(value) {
  return String(value ?? 'msg').replace(/[^\w-]/g, '').slice(-8) || 'msg';
}

export function createInboundRouter({ ctx, config, log, state, status, bridge, cards, getConnection, now = Date.now }) {
  const queues = new Map();
  /** chatKey -> { attachments: [{relPath, bytes, filename}], updatedAt } */
  const pendingAttachments = new Map();
  /** chatKey -> active turn info; files sent by tools during it are buffered. */
  const activeTurns = new Map();
  /** chatKey -> buffered outbound files, flushed after the final text bubble. */
  const bufferedFiles = new Map();
  const progress = createProgressTicker({
    ctx,
    log,
    intervalMs: config.reply.progressIntervalMs,
    maxUpdates: config.reply.progressMaxMessages,
    prefix: config.reply.progressPrefix,
  });

  function connection() {
    return getConnection?.() ?? null;
  }

  async function safeReplyFinal(active, frame, streamId, target, text) {
    if (!config.reply.auto) return;
    try {
      await active.replyStream(frame, streamId, text, true);
      return;
    } catch (error) {
      log.debug(`流式回复失败，改用主动发送：${errorMessage(error)}`);
    }
    await active.sendMarkdown(target, text);
  }

  function commandTextOf(body) {
    if (body?.msgtype === 'text') return body?.text?.content ?? '';
    if (body?.msgtype === 'voice') return body?.voice?.content ?? '';
    return '';
  }

  function matchCommand(text) {
    if (!config.commands?.enabled) return null;
    const normalized = String(text ?? '').trim();
    if (!normalized) return null;
    for (const action of ['newSession', 'stop', 'status', 'help']) {
      const keywords = config.commands[action]?.keywords ?? [];
      if (keywords.some((keyword) => String(keyword).toLowerCase() === normalized.toLowerCase())) return action;
    }
    return null;
  }

  const COMMAND_LABELS = { newSession: '新对话', stop: '停止', status: '状态', help: '帮助' };

  async function handleCommand(action, { frame, body, chatKey, target, chatType, active }) {
    const streamId = newStreamId();
    let text = '';
    if (action === 'newSession') {
      const record = state.getSession(chatKey);
      if (record?.sessionId) bridge.cancelSession?.(record.sessionId);
      state.removeSession(chatKey);
      text = config.commands.newSession.reply || '已开始新对话，下一条消息会创建新的 DSH 会话。';
    } else if (action === 'stop') {
      const record = state.getSession(chatKey);
      const stopped = bridge.cancelSession?.(record?.sessionId) ?? false;
      text = config.commands.stop.reply || '已停止当前任务。';
      if (!stopped) text += '\n\n（当前没有正在运行的任务）';
    } else if (action === 'status') {
      const snapshot = status.snapshot();
      const paths = snapshot.paths ?? {};
      text = [
        '**企业微信桥接状态**',
        `- 连接：${snapshot.connection?.phase ?? 'unknown'}`,
        `- Bot：${snapshot.connection?.botIdMasked ?? '-'}`,
        `- 工作区：${paths.workspace || '-'}`,
        `- 会话映射：${state.snapshot().chatCount}`,
        `- 计数：收 ${snapshot.counters?.received ?? 0} · 回 ${snapshot.counters?.replied ?? 0} · 失败 ${snapshot.counters?.failed ?? 0}`,
      ].join('\n');
    } else if (action === 'help') {
      const lines = ['**可用快捷指令**'];
      for (const key of ['newSession', 'stop', 'status', 'help']) {
        const keywords = config.commands[key]?.keywords ?? [];
        if (keywords.length > 0) lines.push(`- ${COMMAND_LABELS[key]}：${keywords.map((keyword) => `\`${keyword}\``).join(' / ')}`);
      }
      lines.push('', '关键词可在「设置 → 企业微信 → 快捷指令」中修改。');
      text = lines.join('\n');
    }
    text = truncateUtf8(text, config.reply.maxBytes);
    try {
      await active.replyStream(frame, streamId, text, true);
    } catch (error) {
      log.debug(`快捷指令流式回复失败，改用主动发送：${errorMessage(error)}`);
      try {
        await active.sendMarkdown(target, text);
      } catch (sendError) {
        log.warn(`快捷指令回复失败：${errorMessage(sendError)}`);
        return;
      }
    }
    status.inc('replied');
    status.record({ direction: 'in', chatKey, chatType, type: 'command', summary: `指令：${COMMAND_LABELS[action] ?? action}`, status: 'ok' });
    log.info(`企微快捷指令已执行：${action}`);
  }

  async function downloadAttachment(active, media, fallbackName, msgid, kind) {
    if (!media?.url) return null;
    const result = await withTimeout(
      active.download(media.url, media.aeskey),
      MEDIA_DOWNLOAD_TIMEOUT_MS,
      '下载企微附件超时',
    );
    const buffer = Buffer.isBuffer(result?.buffer) ? result.buffer : Buffer.from(result?.buffer ?? []);
    if (buffer.length === 0) return null;
    if (buffer.length > config.inbound.maxFileBytes) {
      throw new Error(`附件超过大小限制（${formatBytes(buffer.length)} > ${formatBytes(config.inbound.maxFileBytes)}）`);
    }
    const sniff = sniffImage(buffer);
    let filename = typeof result?.filename === 'string' && result.filename.trim() ? result.filename.trim() : '';
    if (!filename) {
      const ext = sniff?.ext ?? (kind === 'image' ? '.jpg' : '.bin');
      filename = `${kind === 'image' ? 'image' : 'file'}-${shortId(msgid)}${ext}`;
    }
    const workspace = bridge.resolveWorkspace();
    const saved = saveInboxFile({
      workspace,
      inboxDir: config.inbound.inboxDir,
      msgid,
      filename,
      data: buffer,
      now: now(),
    });
    status.inc('filesIn');
    status.setPaths({ workspace, inbox: path.join(workspace, ...config.inbound.inboxDir.split('/')) });
    return { relPath: saved.relPath, bytes: saved.bytes, filename: saved.filename };
  }

  async function collectIncoming(body) {
    const active = connection();
    const msgid = body?.msgid;
    const texts = [];
    const attachments = [];
    const type = body?.msgtype;

    if (type === 'text') {
      texts.push(body?.text?.content ?? '');
    } else if (type === 'voice') {
      texts.push(body?.voice?.content ?? '');
    } else if (type === 'image') {
      const attachment = await downloadAttachment(active, body.image, 'image', msgid, 'image');
      if (attachment) attachments.push(attachment);
    } else if (type === 'file') {
      const attachment = await downloadAttachment(active, body.file, 'file', msgid, 'file');
      if (attachment) attachments.push(attachment);
    } else if (type === 'video') {
      const attachment = await downloadAttachment(active, body.video, 'video', msgid, 'video');
      if (attachment) attachments.push(attachment);
    } else if (type === 'mixed') {
      const items = Array.isArray(body?.mixed?.msg_item) ? body.mixed.msg_item : [];
      for (const item of items) {
        if (item?.msgtype === 'text') texts.push(item?.text?.content ?? '');
        if (item?.msgtype === 'image') {
          const attachment = await downloadAttachment(active, item.image, 'image', msgid, 'image');
          if (attachment) attachments.push(attachment);
        }
      }
    } else {
      return { unsupported: true, texts: [], attachments, summary: `不支持的消息类型 ${type}` };
    }

    const firstText = texts.find((text) => text && text.trim()) ?? '';
    const summaryParts = [type ?? 'message'];
    if (attachments.length > 0) summaryParts.push(`${attachments.length} 个附件`);
    if (firstText) summaryParts.push(firstText.trim().slice(0, 40));
    return { unsupported: false, texts, attachments, summary: summaryParts.join(' · ') };
  }

  function attachmentLink(attachment) {
    const relPath = String(attachment?.relPath ?? '');
    if (!relPath) return '';
    const fallback = relPath.split('/').pop() || 'file';
    const label = String(attachment.filename || fallback).replace(/[[\]]/g, '');
    const target = /\s/.test(relPath) ? `<${relPath}>` : relPath;
    return `@[${label}](${target})`;
  }

  /** Question followed by one @-marked attachment link per line. */
  function buildPrompt(texts, attachments) {
    const question = truncateUtf8(
      texts.filter((text) => text && text.trim()).join('\n').trim(),
      config.inbound.maxTextChars,
    );
    const refs = attachments.map(attachmentLink).filter(Boolean).join('\n');
    if (!refs) return question;
    return question ? `${question}\n${refs}` : refs;
  }

  function pendingFor(chatKey) {
    const entry = pendingAttachments.get(chatKey);
    if (!entry) return null;
    if (now() - entry.updatedAt > PENDING_ATTACHMENT_TTL_MS) {
      pendingAttachments.delete(chatKey);
      return null;
    }
    return entry;
  }

  async function sendNotice(active, frame, streamId, target, text) {
    if (!config.reply.auto || !text) return;
    try {
      await active.replyStream(frame, streamId, text, true);
    } catch (error) {
      log.debug(`流式通知失败，改用主动发送：${errorMessage(error)}`);
      await active.sendMarkdown(target, text);
    }
  }

  async function flushBufferedFiles(chatKey, active) {
    const files = bufferedFiles.get(chatKey);
    if (!files || files.length === 0) return;
    bufferedFiles.delete(chatKey);
    if (!active?.isReady || typeof active.sendMedia !== 'function') {
      log.warn(`连接不可用，${files.length} 个缓存附件未发送`);
      return;
    }
    for (const file of files) {
      try {
        await active.sendMedia(file.chatId, file.mediaType, file.buffer, file.filename);
        status.inc('filesOut');
        status.record({
          direction: 'out',
          chatKey: `chat:${file.chatId}`,
          type: file.mediaType,
          summary: `文件 ${file.filename}（${formatBytes(file.buffer.length)}）`,
          status: 'ok',
        });
        log.info(`已发送本轮生成附件 ${file.filename}`);
      } catch (error) {
        log.warn(`发送附件 ${file.filename} 失败：${errorMessage(error)}`);
      }
    }
  }

  async function processMessage({ frame, body, chatKey, target, chatType, type, streamId, prompt, summary, connection: active }) {
    let reporter = null;
    let streamClosed = false;
    try {
      const agent = await bridge.ensureAgent(chatKey, { chatId: target, chatType });
      activeTurns.set(chatKey, { streamId });
      reporter = progress.start(agent.session?.id, (text) => active.replyStream(frame, streamId, text, false));
      const answer = await bridge.ask(agent, prompt, {
        onSlow: async () => {
          reporter?.stop();
          reporter = null;
          const noticeText = truncateUtf8(config.reply.slowNoticeText, config.reply.maxBytes);
          if (noticeText) {
            try {
              // Close this stream with the background notice; WeCom shows the
              // final content reliably, while finish=false updates may be hidden.
              await active.replyStream(frame, streamId, noticeText, true);
              streamClosed = true;
            } catch (error) {
              log.warn(`关闭消息流并提示后台处理失败，改用主动发送：${errorMessage(error)}`);
              try {
                await active.sendMarkdown(target, noticeText);
                streamClosed = true;
              } catch (sendError) {
                log.warn(`发送后台处理提醒失败：${errorMessage(sendError)}`);
              }
            }
          }
          status.record({
            direction: 'in',
            chatKey,
            chatType,
            type: String(type ?? 'message'),
            summary: '等待较久，已提示转到后台继续处理',
            status: 'slow',
          });
        },
      });
      reporter?.stop();
      reporter = null;
      const finalText = truncateUtf8(answer, config.reply.maxBytes);
      if (streamClosed) {
        await active.sendMarkdown(target, finalText);
      } else {
        await safeReplyFinal(active, frame, streamId, target, finalText);
      }
      status.inc('replied');
      status.record({ direction: 'in', chatKey, chatType, type: String(type ?? 'message'), summary, status: 'replied' });
    } catch (error) {
      reporter?.stop();
      reporter = null;
      const message = errorMessage(error);
      log.warn(`处理企微消息失败：${message}`);
      status.inc('failed');
      status.record({ direction: 'in', chatKey, chatType, type: String(type ?? 'message'), summary: message, status: 'failed' });
      const errorText = truncateUtf8(`${config.reply.errorPrefix}${message}`, config.reply.maxBytes);
      try {
        if (streamClosed) await active.sendMarkdown(target, errorText);
        else await safeReplyFinal(active, frame, streamId, target, errorText);
      } catch (replyError) {
        log.warn(`发送错误回复失败：${errorMessage(replyError)}`);
      }
    } finally {
      reporter?.stop();
      activeTurns.delete(chatKey);
      await flushBufferedFiles(chatKey, active);
    }
  }

  function enqueue(chatKey, task, frame, target) {
    let queue = queues.get(chatKey);
    if (!queue) {
      queue = { tail: Promise.resolve(), size: 0 };
      queues.set(chatKey, queue);
    }
    if (queue.size >= MAX_QUEUE_PER_CHAT) {
      const active = connection();
      if (active?.isReady) {
        void safeReplyFinal(active, frame, newStreamId(), target, '当前会话还有消息在处理，请稍后再试。').catch(() => {});
      }
      return;
    }
    queue.size += 1;
    queue.tail = queue.tail
      .then(task)
      .catch((error) => log.error(`企微消息队列任务失败：${errorMessage(error)}`))
      .finally(() => {
        queue.size -= 1;
        if (queue.size === 0 && queues.get(chatKey) === queue) queues.delete(chatKey);
      });
  }

  async function handleMessage(frame) {
    const body = frame?.body;
    if (!body || typeof body !== 'object') return;
    const active = connection();
    if (!active?.isReady) {
      log.debug('企业微信连接未就绪，忽略入站消息');
      return;
    }
    const chatKey = chatKeyOf(body);
    const target = replyTargetOf(body);
    const chatType = body.chattype === 'group' ? 'group' : 'single';
    const type = body.msgtype;

    if (!state.rememberMsgId(body.msgid)) {
      log.debug(`忽略重复的企微消息 ${body.msgid}`);
      return;
    }
    if (body.chattype === 'group' && body.chatid) state.setLastGroupChat(body.chatid);

    status.inc('received');
    const command = matchCommand(commandTextOf(body));
    if (command) {
      if (command === 'newSession') pendingAttachments.delete(chatKey);
      await handleCommand(command, { frame, body, chatKey, target, chatType, active });
      return;
    }

    const streamId = newStreamId();
    const queue = queues.get(chatKey);
    const busy = Boolean(queue && queue.size > 0);
    const sendAck = async () => {
      if (config.reply.auto && config.reply.ackText && !busy) {
        try {
          await active.replyStream(frame, streamId, config.reply.ackText, false);
        } catch (error) {
          log.debug(`发送处理中提示失败：${errorMessage(error)}`);
        }
      }
    };

    let incoming;
    try {
      incoming = await collectIncoming(body);
    } catch (error) {
      const message = errorMessage(error);
      log.warn(`处理企微附件失败：${message}`);
      status.inc('failed');
      status.record({ direction: 'in', chatKey, chatType, type: String(type ?? 'message'), summary: message, status: 'failed' });
      try {
        await sendNotice(active, frame, streamId, target, truncateUtf8(`${config.reply.errorPrefix}${message}`, config.reply.maxBytes));
      } catch (replyError) {
        log.warn(`发送错误回复失败：${errorMessage(replyError)}`);
      }
      return;
    }

    if (incoming.unsupported) {
      await sendNotice(active, frame, streamId, target, `暂不支持的消息类型：${type}`);
      status.record({ direction: 'in', chatKey, chatType, type: String(type ?? 'message'), summary: incoming.summary, status: 'unsupported' });
      return;
    }

    const pending = pendingFor(chatKey);
    const attachments = [...(pending?.attachments ?? []), ...incoming.attachments];
    const questionTexts = incoming.texts.filter((text) => text && text.trim());
    if (questionTexts.length > 0) {
      pendingAttachments.delete(chatKey);
      await sendAck();
      const summary = pending
        ? `${incoming.summary} · 附带 ${pending.attachments.length} 个待处理附件`
        : incoming.summary;
      enqueue(
        chatKey,
        () =>
          processMessage({
            frame,
            body,
            chatKey,
            target,
            chatType,
            type,
            streamId,
            prompt: buildPrompt(questionTexts, attachments),
            summary,
            connection: active,
          }),
        frame,
        target,
      );
      return;
    }

    if (incoming.attachments.length > 0) {
      const hadPending = Boolean(pending);
      pendingAttachments.set(chatKey, { attachments, updatedAt: now() });
      if (!hadPending) {
        await sendNotice(active, frame, streamId, target, config.inbound.pendingAckText);
      }
      status.record({
        direction: 'in',
        chatKey,
        chatType,
        type: String(type ?? 'message'),
        summary: `${incoming.summary}（已暂存，等待问句）`,
        status: 'pending',
      });
      return;
    }

    await sendNotice(active, frame, streamId, target, '（空消息）');
  }

  async function handleCardEvent(frame) {
    const body = frame?.body;
    if (!body || !config.cards.enabled) return;
    const active = connection();
    if (!active?.isReady) return;
    const event = body.event ?? {};
    if (!state.rememberMsgId(body.msgid)) return;
    const record = cards.get(event.task_id);
    const chatKey = chatKeyOf(body);
    const chatType = body.chattype === 'group' ? 'group' : 'single';
    if (!record) {
      try {
        await active.sendMarkdown(replyTargetOf(body), '这张卡片已失效，请重新发送。');
      } catch (error) {
        log.debug(`回复卡片失效提示失败：${errorMessage(error)}`);
      }
      return;
    }
    const button = cards.findButton(record, event.event_key);
    const card = {
      card_type: 'text_notice',
      main_title: { title: '已收到操作' },
      sub_title_text: button ? `你选择了「${button.text}」` : '操作已记录',
      task_id: event.task_id,
    };
    try {
      await active.updateCard(frame, card);
    } catch (error) {
      log.debug(`更新模板卡片失败：${errorMessage(error)}`);
    }
    status.inc('cards');
    status.record({
      direction: 'in',
      chatKey,
      chatType,
      type: 'card',
      summary: button ? `卡片按钮：${button.text}` : '卡片事件',
      status: 'ok',
    });
    if (button?.prompt) {
      try {
        await bridge.promptSession(record.sessionId, button.prompt);
      } catch (error) {
        log.warn(`卡片按钮触发会话失败：${errorMessage(error)}`);
      }
    }
  }

  async function handleEnterChat(frame) {
    const body = frame?.body;
    if (!body || !config.welcomeText) return;
    const active = connection();
    if (!active?.isReady) return;
    const target = replyTargetOf(body);
    try {
      await active.replyWelcome(frame, { msgtype: 'text', text: { content: config.welcomeText } });
    } catch (error) {
      log.debug(`发送欢迎语失败，改用普通消息：${errorMessage(error)}`);
      try {
        await active.sendMarkdown(target, config.welcomeText);
      } catch (sendError) {
        log.debug(`发送欢迎语失败：${errorMessage(sendError)}`);
      }
    }
  }

  return {
    handleMessage,
    handleCardEvent,
    handleEnterChat,
    isTurnActive(chatKey) {
      return activeTurns.has(chatKey);
    },
    bufferOutboundFile(chatKey, file) {
      const list = bufferedFiles.get(chatKey) ?? [];
      list.push(file);
      bufferedFiles.set(chatKey, list);
    },
    dispose() {
      progress.dispose();
    },
    get pendingChats() {
      return queues.size;
    },
  };
}
