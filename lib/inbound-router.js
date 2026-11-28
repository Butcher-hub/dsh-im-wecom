/**
 * Inbound WeCom message pipeline:
 * dedupe -> coalesce -> ack -> per-chat serial queue -> download attachments
 * -> DSH session turn -> final reply (stream reply, active-send fallback).
 * Every sender is accepted; replies go back to the sender's conversation.
 *
 * WeCom lets a user put a file and text into the same input box and send them
 * in one action, but the transport delivers that action as separate frames (a
 * `file` message and a `text` message, in either order). Frames that land
 * within `inbound.mergeWindowMs` are therefore coalesced into one batch and
 * handled as a single turn: the question text followed by one attachment link
 * per file. A file-only batch still stages the attachment and asks for the
 * question, but only after the merge window expires so a sibling text message
 * can join it first.
 */
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage } from './logger.js';
import { withTimeout } from './agent-bridge.js';
import { formatBytes, resolveWorkspacePath, saveInboxFile, sniffImage, truncateUtf8 } from './media.js';
import { createProgressTicker } from './progress.js';

const MAX_QUEUE_PER_CHAT = 10;
const MEDIA_DOWNLOAD_TIMEOUT_MS = 180000;
const PENDING_ATTACHMENT_TTL_MS = 30 * 60 * 1000;
const MAX_MERGE_WINDOW_MS = 60000;
const SUPPORTED_MESSAGE_TYPES = new Set(['text', 'voice', 'image', 'file', 'video', 'mixed']);
const EMPTY_MESSAGE_TEXT = '（空消息）';
const AUTO_SEND_SCAN_LIMIT = 8000;
const ANSWER_LINK_GRACE_MS = 30 * 60 * 1000;
const AUTO_SEND_SKIP_DIRS = new Set(['node_modules', 'vendor', '__pycache__', 'venv']);
const AUTO_SEND_SKIP_NAME = /^[.~]|\.(?:tmp|temp|lock|log|bak|swp|part|crdownload|download)$/i;
const ANSWER_LINK_PATTERN = /@?\[[^\]]*\]\(\s*(<[^>\n]+>|[^)\s]+)\s*\)/g;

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

/** True when any collected text carries a real question. */
function hasQuestionText(texts) {
  return Array.isArray(texts) && texts.some((text) => text && text.trim());
}

export function createInboundRouter({ ctx, config, log, state, status, bridge, cards, getConnection, now = Date.now }) {
  const queues = new Map();
  /** chatKey -> inbound frames waiting for the merge window to close. */
  const batches = new Map();
  /** chatKey -> { attachments: [{relPath, bytes, filename}], updatedAt } */
  const pendingAttachments = new Map();
  /** chatKey -> active turn info; files sent by tools during it are buffered. */
  const activeTurns = new Map();
  /** chatKey -> buffered outbound files, flushed after the final text bubble. */
  const bufferedFiles = new Map();
  /** Inbound attachments saved by this runtime: never auto-echo them back. */
  const inboundAttachmentPaths = new Set();
  const inboundAttachmentOrder = [];
  function rememberInboundAttachment(absPath) {
    const normalized = String(absPath ?? '');
    if (!normalized || inboundAttachmentPaths.has(normalized)) return;
    inboundAttachmentPaths.add(normalized);
    inboundAttachmentOrder.push(normalized);
    while (inboundAttachmentOrder.length > 200) {
      const oldest = inboundAttachmentOrder.shift();
      inboundAttachmentPaths.delete(oldest);
    }
  }
  /**
   * sessionId -> Set of absolute paths the agent published with `present`
   * during the live WeCom turn. WeCom users cannot see the DSH deliverables
   * shelf, so those files are forwarded to the chat after the final text.
   */
  const presentedDeliverables = new Map();
  const eventDisposers = [];
  if (typeof ctx?.on === 'function') {
    try {
      eventDisposers.push(
        ctx.on('session/event', (session, event) => {
          if (!event || event.type !== 'deliverables/presented') return;
          const collector = presentedDeliverables.get(session?.id);
          if (!collector) return;
          const files = Array.isArray(event.data?.files) ? event.data.files : [];
          for (const file of files) {
            if (typeof file?.path === 'string' && file.path.trim()) collector.add(file.path.trim());
          }
        }),
      );
    } catch (error) {
      log.debug(`订阅交付物事件失败：${errorMessage(error)}`);
    }
  }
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

  /** Split a raw message frame into text fragments and download descriptors. */
  function parseIncoming(body) {
    const type = body?.msgtype;
    const texts = [];
    const media = [];
    const entry = (kind, mediaBody) => ({ kind, url: mediaBody?.url ?? '', aeskey: mediaBody?.aeskey });
    if (type === 'text') {
      texts.push(body?.text?.content ?? '');
    } else if (type === 'voice') {
      texts.push(body?.voice?.content ?? '');
    } else if (type === 'image') {
      media.push(entry('image', body?.image));
    } else if (type === 'file') {
      media.push(entry('file', body?.file));
    } else if (type === 'video') {
      media.push(entry('video', body?.video));
    } else if (type === 'mixed') {
      const items = Array.isArray(body?.mixed?.msg_item) ? body.mixed.msg_item : [];
      for (const item of items) {
        if (item?.msgtype === 'text') texts.push(item?.text?.content ?? '');
        if (item?.msgtype === 'image') media.push(entry('image', item?.image));
      }
    }
    return { type, texts, media };
  }

  async function downloadAttachment(active, entry, msgid) {
    if (!entry?.url) return null;
    const result = await withTimeout(
      active.download(entry.url, entry.aeskey),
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
      const ext = sniff?.ext ?? (entry.kind === 'image' ? '.jpg' : '.bin');
      filename = `${entry.kind === 'image' ? 'image' : 'file'}-${shortId(msgid)}${ext}`;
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
    try {
      rememberInboundAttachment(fs.realpathSync(saved.absPath));
    } catch {
      rememberInboundAttachment(path.resolve(saved.absPath));
    }
    return { relPath: saved.relPath, bytes: saved.bytes, filename: saved.filename };
  }

  async function downloadIncoming(active, media, msgid) {
    const attachments = [];
    for (const entry of media ?? []) {
      const attachment = await downloadAttachment(active, entry, msgid);
      if (attachment) attachments.push(attachment);
    }
    return attachments;
  }

  function summarizeIncoming(type, texts, attachments) {
    const parts = [String(type ?? 'message')];
    if (attachments.length > 0) parts.push(`${attachments.length} 个附件`);
    const firstText = (texts ?? []).find((text) => text && text.trim());
    if (firstText) parts.push(firstText.trim().slice(0, 40));
    return parts.join(' · ');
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

  function isAutoSendExtension(filename) {
    const ext = path.extname(String(filename ?? '')).slice(1).toLowerCase();
    if (!ext) return false;
    return (config.outbound.autoSendExtensions ?? []).includes(ext);
  }

  /**
   * Files created or modified under `root` after `sinceMs`. This is the
   * model-independent part of the delivery hook: whatever a turn writes in the
   * inbound inbox (converted PDFs, generated decks, archives…) is collected
   * even when the model never calls `wecom_send_file` or `present`.
   */
  function scanTurnFiles(root, sinceMs) {
    const found = [];
    if (!root) return found;
    const stack = [root];
    let visited = 0;
    while (stack.length > 0 && visited < AUTO_SEND_SCAN_LIMIT) {
      const dir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        visited += 1;
        if (visited > AUTO_SEND_SCAN_LIMIT) break;
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.') || AUTO_SEND_SKIP_DIRS.has(entry.name)) continue;
          stack.push(path.join(dir, entry.name));
          continue;
        }
        if (!entry.isFile()) continue;
        if (AUTO_SEND_SKIP_NAME.test(entry.name) || !isAutoSendExtension(entry.name)) continue;
        const absPath = path.join(dir, entry.name);
        let stat;
        try {
          stat = fs.statSync(absPath);
        } catch {
          continue;
        }
        if (!stat.isFile() || stat.size <= 0) continue;
        if (stat.size > config.outbound.maxUploadBytes) continue;
        if (stat.mtimeMs < sinceMs) continue;
        found.push({ absPath, mtimeMs: stat.mtimeMs });
      }
    }
    found.sort((left, right) => left.mtimeMs - right.mtimeMs);
    return found;
  }

  /** Workspace-relative/absolute Markdown links found in the final answer. */
  function answerLinkedPaths(text) {
    const paths = [];
    const source = String(text ?? '');
    ANSWER_LINK_PATTERN.lastIndex = 0;
    let match = ANSWER_LINK_PATTERN.exec(source);
    while (match) {
      let target = match[1] ?? '';
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
      target = target.trim();
      if (target && !/^[a-z][a-z0-9+.-]*:/i.test(target)) paths.push(target);
      match = ANSWER_LINK_PATTERN.exec(source);
    }
    return paths;
  }

  /**
   * Deterministic delivery hook: every file produced by this WeCom turn is
   * queued for sending right after the final text bubble — files the agent
   * presented, files linked in the answer, and files newly written in the
   * inbound inbox (or the whole workspace, per `outbound.autoSendScan`).
   * Nothing here depends on the model calling a tool.
   */
  function enqueueAutoDeliverables(chatKey, target, active, { workspace, turnStartedAt, answerText, presented }) {
    if (!config.outbound.autoSendFiles) return;
    if (!active?.isReady) {
      log.warn('连接不可用，本轮自动回传的附件未发送');
      return;
    }
    const buffered = bufferedFiles.get(chatKey) ?? [];
    const seen = new Set(buffered.map((file) => file.sourcePath).filter(Boolean));
    const maxFiles = config.outbound.autoSendMaxFiles;
    let added = 0;
    let capped = false;

    function addFile(input, options = {}) {
      if (capped) return false;
      if (added >= maxFiles) {
        capped = true;
        log.warn(`本轮自动回传已达上限 ${maxFiles} 个文件，其余文件未发送`);
        return false;
      }
      let resolved;
      try {
        resolved = resolveWorkspacePath({
          cwd: workspace,
          workspace,
          input,
          allowOutside: config.outbound.allowOutsideWorkspace,
        });
      } catch (error) {
        if (options.warn) log.warn(`附件无法自动发送（${input}）：${errorMessage(error)}`);
        return false;
      }
      if (resolved.size <= 0) return false;
      if (resolved.size > config.outbound.maxUploadBytes) {
        log.warn(
          `附件 ${resolved.name} 超过发送上限（${formatBytes(resolved.size)} > ${formatBytes(config.outbound.maxUploadBytes)}），未自动发送`,
        );
        return false;
      }
      if (!options.allowInbound && inboundAttachmentPaths.has(resolved.realPath)) {
        log.debug(`跳过用户上传的输入附件 ${resolved.name}（不回传）`);
        return false;
      }
      if (seen.has(resolved.realPath)) return false;
      let buffer;
      try {
        buffer = fs.readFileSync(resolved.realPath);
      } catch (error) {
        log.warn(`读取附件 ${resolved.name} 失败：${errorMessage(error)}`);
        return false;
      }
      buffered.push({
        chatId: target,
        mediaType: sniffImage(buffer) ? 'image' : 'file',
        filename: resolved.name,
        buffer,
        sourcePath: resolved.realPath,
      });
      seen.add(resolved.realPath);
      added += 1;
      log.info(`本轮附件已排队：${resolved.name}（${formatBytes(buffer.length)}，来源：${options.source ?? 'turn'}）`);
      return true;
    }

    // 1) explicit: files the agent published with `present`
    for (const input of presented ?? []) addFile(input, { source: 'present', warn: true, allowInbound: true });

    // 2) files linked in the final answer. Turn inputs are excluded above, so
    //    links may also point at slightly older outputs from this session
    //    ("send me the PDF again"); much older files are ignored to avoid
    //    echoing unrelated documents mentioned in passing.
    for (const input of answerLinkedPaths(answerText)) {
      try {
        const resolved = resolveWorkspacePath({
          cwd: workspace,
          workspace,
          input,
          allowOutside: config.outbound.allowOutsideWorkspace,
        });
        const stat = fs.statSync(resolved.realPath);
        if (stat.mtimeMs < turnStartedAt - ANSWER_LINK_GRACE_MS) continue;
      } catch {
        continue;
      }
      addFile(input, { source: 'answer-link' });
    }

    // 3) heuristic: anything new in the inbox/workspace during this turn
    if (config.outbound.autoSendScan !== 'none') {
      const root = config.outbound.autoSendScan === 'workspace'
        ? workspace
        : path.join(workspace, ...config.inbound.inboxDir.split('/'));
      for (const file of scanTurnFiles(root, turnStartedAt)) addFile(file.absPath, { source: 'turn-file' });
    }

    if (added > 0) bufferedFiles.set(chatKey, buffered);
  }

  async function processMessage({ frame, chatKey, target, chatType, type, streamId, prompt, summary, connection: active }) {
    let reporter = null;
    let streamClosed = false;
    let sessionId = '';
    let turnStartedAt = Date.now();
    let answerText = '';
    const presented = new Set();
    try {
      const agent = await bridge.ensureAgent(chatKey, { chatId: target, chatType });
      sessionId = agent.session?.id ?? '';
      turnStartedAt = Date.now();
      if (sessionId) presentedDeliverables.set(sessionId, presented);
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
      answerText = String(answer ?? '');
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
      if (sessionId) presentedDeliverables.delete(sessionId);
      try {
        enqueueAutoDeliverables(chatKey, target, active, {
          workspace: bridge.resolveWorkspace(),
          turnStartedAt,
          answerText,
          presented,
        });
      } catch (error) {
        log.warn(`自动回传本轮附件失败：${errorMessage(error)}`);
      }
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

  // --- inbound coalescing -------------------------------------------------

  function mergeWindowMs() {
    const value = Number(config.inbound.mergeWindowMs);
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.min(Math.trunc(value), MAX_MERGE_WINDOW_MS);
  }

  /**
   * Return the open batch for this chat, creating one and starting its merge
   * window on the first frame. A window of 0 disables coalescing: the batch
   * flushes as soon as its attachments settle.
   */
  function ensureBatch(chatKey, target, chatType) {
    let batch = batches.get(chatKey);
    if (batch) {
      if (target) batch.target = target;
      if (chatType) batch.chatType = chatType;
      return batch;
    }
    const windowMs = mergeWindowMs();
    batch = {
      chatKey,
      target,
      chatType,
      items: [],
      pending: 0,
      windowClosed: windowMs <= 0,
      timer: null,
      ackSent: false,
      primary: null,
    };
    if (windowMs > 0) {
      batch.timer = setTimeout(() => {
        batch.timer = null;
        batch.windowClosed = true;
        maybeFlushBatch(batch);
      }, windowMs);
      batch.timer.unref?.();
    }
    batches.set(chatKey, batch);
    return batch;
  }

  /** Flush once the window is closed and every attachment download has settled. */
  function maybeFlushBatch(batch) {
    if (!batch || !batch.windowClosed || batch.pending > 0) return;
    if (batches.get(batch.chatKey) !== batch) return;
    if (batch.timer) {
      clearTimeout(batch.timer);
      batch.timer = null;
    }
    batches.delete(batch.chatKey);
    void deliverBatch(batch).catch((error) => log.error(`合并消息处理失败：${errorMessage(error)}`));
  }

  /** Drop an open batch, e.g. because the user sent a "new chat"/"stop" command. */
  function discardBatch(chatKey) {
    const batch = batches.get(chatKey);
    if (!batch) return false;
    if (batch.timer) {
      clearTimeout(batch.timer);
      batch.timer = null;
    }
    batch.windowClosed = true;
    batches.delete(chatKey);
    return true;
  }

  function beginBatchItem({ frame, body, chatKey, target, chatType }) {
    const batch = ensureBatch(chatKey, target, chatType);
    const parsed = parseIncoming(body);
    const item = {
      frame,
      body,
      type: String(body?.msgtype ?? 'message'),
      streamId: newStreamId(),
      texts: parsed.texts,
      media: parsed.media,
      attachments: [],
      summary: '',
      error: '',
    };
    batch.items.push(item);
    batch.pending += 1;
    if (hasQuestionText(item.texts)) {
      // The ack bubble is opened for the question text; the final answer must
      // replace that same bubble, so the primary frame follows the text.
      if (!batch.primary || !batch.primary.hasText) {
        batch.primary = { frame, streamId: item.streamId, hasText: true };
      }
    } else if (!batch.primary) {
      batch.primary = { frame, streamId: item.streamId, hasText: false };
    }
    return { batch, item };
  }

  async function sendAck(active, frame, streamId, chatKey) {
    if (!config.reply.auto || !config.reply.ackText) return;
    const queue = queues.get(chatKey);
    if (queue && queue.size > 0) return;
    try {
      await active.replyStream(frame, streamId, config.reply.ackText, false);
    } catch (error) {
      log.debug(`发送处理中提示失败：${errorMessage(error)}`);
    }
  }

  async function reportItemError(batch, item, active) {
    const message = item.error;
    log.warn(`处理企微附件失败：${message}`);
    status.inc('failed');
    status.record({ direction: 'in', chatKey: batch.chatKey, chatType: batch.chatType, type: item.type, summary: message, status: 'failed' });
    try {
      await sendNotice(active, item.frame, item.streamId, batch.target, truncateUtf8(`${config.reply.errorPrefix}${message}`, config.reply.maxBytes));
    } catch (replyError) {
      log.warn(`发送错误回复失败：${errorMessage(replyError)}`);
    }
  }

  async function finishBatchItem(batch, item, active) {
    try {
      item.attachments = await downloadIncoming(active, item.media, item.body?.msgid);
      item.summary = summarizeIncoming(item.type, item.texts, item.attachments);
    } catch (error) {
      item.error = errorMessage(error);
    } finally {
      batch.pending -= 1;
    }
    try {
      if (item.error) await reportItemError(batch, item, active);
    } catch (error) {
      log.warn(`上报企微附件错误失败：${errorMessage(error)}`);
    } finally {
      if (batch.pending === 0) maybeFlushBatch(batch);
    }
  }

  /**
   * Turn a closed batch into exactly one action: a merged agent turn when any
   * question text is present, otherwise stage the attachments and ask for the
   * question. Staged attachments from earlier file-only sends are folded in.
   */
  async function deliverBatch(batch) {
    const active = connection();
    if (!active?.isReady) {
      const message = '企业微信连接已断开，本批消息未处理';
      log.warn(`${message}（${batch.items.length} 条）`);
      status.inc('failed');
      status.record({ direction: 'in', chatKey: batch.chatKey, chatType: batch.chatType, type: 'merged', summary: message, status: 'failed' });
      return;
    }
    const pending = pendingFor(batch.chatKey);
    const texts = [];
    const attachments = [];
    const summaries = [];
    const types = [];
    for (const item of batch.items) {
      if (item.error) {
        // A failed attachment must not swallow text that arrived with it, e.g.
        // the text embedded in a mixed (text + image) frame.
        for (const text of item.texts) {
          if (text && text.trim()) texts.push(text);
        }
        continue;
      }
      types.push(item.type);
      for (const text of item.texts) {
        if (text && text.trim()) texts.push(text);
      }
      for (const attachment of item.attachments) attachments.push(attachment);
      if (item.summary) summaries.push(item.summary);
    }
    const merged = [...(pending?.attachments ?? []), ...attachments];
    const summary = summaries.join(' + ');
    const typeLabel = types.length > 1 ? 'merged' : (types[0] ?? String(batch.items[0]?.type ?? 'message'));
    const primary = batch.primary ?? (batch.items[0]
      ? { frame: batch.items[0].frame, streamId: batch.items[0].streamId, hasText: false }
      : null);

    if (texts.length > 0) {
      pendingAttachments.delete(batch.chatKey);
      const mergedSummary = pending
        ? `${summary} · 附带 ${pending.attachments.length} 个待处理附件`
        : summary;
      enqueue(
        batch.chatKey,
        () =>
          processMessage({
            frame: primary.frame,
            chatKey: batch.chatKey,
            target: batch.target,
            chatType: batch.chatType,
            type: typeLabel,
            streamId: primary.streamId,
            prompt: buildPrompt(texts, merged),
            summary: mergedSummary,
            connection: active,
          }),
        primary.frame,
        batch.target,
      );
      return;
    }

    if (merged.length > 0) {
      const hadPending = Boolean(pending);
      pendingAttachments.set(batch.chatKey, { attachments: merged, updatedAt: now() });
      if (!hadPending) {
        await sendNotice(active, primary?.frame ?? batch.items[0]?.frame, primary?.streamId ?? newStreamId(), batch.target, config.inbound.pendingAckText);
      }
      status.record({
        direction: 'in',
        chatKey: batch.chatKey,
        chatType: batch.chatType,
        type: typeLabel,
        summary: `${summary}（已暂存，等待问句）`,
        status: 'pending',
      });
      return;
    }

    const hadError = batch.items.some((item) => item.error);
    if (!hadError && batch.items.length > 0) {
      await sendNotice(active, primary?.frame ?? batch.items[0]?.frame, primary?.streamId ?? newStreamId(), batch.target, EMPTY_MESSAGE_TEXT);
    }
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
      // "New chat" and "stop" cancel work that has not started yet, including
      // frames still waiting inside an open merge window.
      if (command === 'newSession' || command === 'stop') discardBatch(chatKey);
      if (command === 'newSession') pendingAttachments.delete(chatKey);
      await handleCommand(command, { frame, body, chatKey, target, chatType, active });
      return;
    }

    if (!SUPPORTED_MESSAGE_TYPES.has(type)) {
      const streamId = newStreamId();
      await sendNotice(active, frame, streamId, target, `暂不支持的消息类型：${type}`);
      status.record({ direction: 'in', chatKey, chatType, type: String(type ?? 'message'), summary: `不支持的消息类型 ${type}`, status: 'unsupported' });
      return;
    }

    const { batch, item } = beginBatchItem({ frame, body, chatKey, target, chatType });
    if (hasQuestionText(item.texts) && !batch.ackSent) {
      batch.ackSent = true;
      await sendAck(active, frame, item.streamId, chatKey);
    }
    await finishBatchItem(batch, item, active);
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
      for (const disposeFn of eventDisposers.splice(0)) {
        try {
          disposeFn?.();
        } catch {
          // Already disposed with the event bus.
        }
      }
      presentedDeliverables.clear();
      for (const batch of batches.values()) {
        if (batch.timer) clearTimeout(batch.timer);
        batch.timer = null;
      }
      batches.clear();
    },
    get pendingChats() {
      return queues.size;
    },
  };
}
