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
import { maskId } from './config.js';
import { lastAssistantText, withTimeout } from './agent-bridge.js';
import { classifyError, errorSummary, userFacingError } from './error-copy.js';
import { formatBytes, resolveWorkspacePath, saveInboxFile, sniffImage, truncateUtf8 } from './media.js';
import { createProgressTicker } from './progress.js';

const MAX_QUEUE_PER_CHAT = 10;
const WORKSPACE_PICK_TTL_MS = 5 * 60 * 1000;
const MEDIA_DOWNLOAD_TIMEOUT_MS = 180000;
const PENDING_ATTACHMENT_TTL_MS = 30 * 60 * 1000;
const MAX_MERGE_WINDOW_MS = 60000;
const SUPPORTED_MESSAGE_TYPES = new Set(['text', 'voice', 'image', 'file', 'video', 'mixed']);
const EMPTY_MESSAGE_TEXT = '（空消息）';
const AUTO_SEND_SCAN_LIMIT = 8000;
const ANSWER_LINK_GRACE_MS = 30 * 60 * 1000;
const CARD_REPLY_REMIND_MS = 10 * 60 * 1000;
const CARD_REPLY_TTL_MS = 60 * 60 * 1000;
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

/**
 * One sender inside a conversation. In a group chat the merge window, the
 * staged attachments and the acknowledgement must belong to one member, not to
 * the whole chat, otherwise two members talking at the same time are coalesced
 * into a single turn and one member's file is handed to another's question.
 */
export function senderIdOf(body) {
  return String(body?.from?.userid ?? '').trim();
}

/** Readable display name when the frame carries one (WeCom may omit it). */
export function senderNameOf(body) {
  return String(body?.from?.name ?? '').trim();
}

/** Conversation key plus sender: the unit one merge window / pending set uses. */
export function turnKeyOf(body) {
  const sender = senderIdOf(body);
  return sender ? `${chatKeyOf(body)}::${sender}` : chatKeyOf(body);
}

const ALIAS_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const MAX_SENDER_ALIASES = 200;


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

export function createInboundRouter({
  ctx,
  config,
  log,
  state,
  status,
  bridge,
  cards,
  getConnection,
  listWorkspaces,
  switchWorkspace,
  now = Date.now,
}) {
  const queues = new Map();
  /** turnKey (chat + sender) -> inbound frames waiting for the merge window to close. */
  const batches = new Map();
  /** turnKey -> { attachments: [{relPath, bytes, filename}], updatedAt } */
  const pendingAttachments = new Map();
  /** chatKey -> active turn info; files sent by tools during it are buffered. */
  const activeTurns = new Map();
  /** chatKey -> buffered outbound files, flushed after the final text bubble. */
  const bufferedFiles = new Map();
  /** chatKey -> [{filename, reason}] files the delivery hook could not send. */
  const skippedFiles = new Map();
  /** chatKey -> last time a "queued" notice was sent (coalesces notice bursts). */
  const lastQueueNoticeAt = new Map();
  /** chatKey -> { choices, expiresAt }: live 「工作区」 picker, enables "reply 1-6". */
  const pendingWorkspacePicks = new Map();
  /**
   * chatKey -> Map<userid, 成员A/B/…>. WeCom robot frames only carry `from.userid`
   * (no nickname), so a stable per-chat alias is the only human-readable way to
   * tell group members "this answer replies to you" without leaking userids.
   */
  const senderAliases = new Map();
  let turnSeq = 0;
  /**
   * sessionId -> pending card-click reply. A template-card button click injects
   * a prompt into a DSH session; without this map the answer would only ever be
   * visible in the DSH UI, never in the WeCom chat that contains the card.
   */
  const pendingCardTurns = new Map();
  /** Inbound attachments saved by this runtime: never auto-echo them back. */
  const inboundAttachmentPaths = new Set();
  const inboundAttachmentOrder = [];
  /** sessionId -> completed/errored turn trace for the turn currently awaited. */
  const turnTraces = new Map();
  /** sessionIds whose processMessage() is waiting for a turn end right now. */
  const awaitedSessions = new Set();
  /** conversationKey -> last time the pending "inbound disabled" notice was sent. */
  const lastDisabledNoticeAt = new Map();
  /** conversationKey -> last time the user asked to stop a running turn. */
  const lastStopRequestAt = new Map();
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
          if (!event) return;
          if (event.type === 'deliverables/presented') {
            const collector = presentedDeliverables.get(session?.id);
            if (!collector) return;
            const files = Array.isArray(event.data?.files) ? event.data.files : [];
            for (const file of files) {
              if (typeof file?.path === 'string' && file.path.trim()) collector.add(file.path.trim());
            }
            return;
          }
          if (event.type === 'turn/end') {
            const sessionId = String(session?.id ?? '');
            if (awaitedSessions.has(sessionId)) {
              turnTraces.set(sessionId, {
                kind: String(event.data?.reason?.kind ?? 'completed'),
                message: String(event.data?.reason?.error?.message ?? ''),
              });
            }
            handleCardTurnEnd(session, event);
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
    for (const action of ['newSession', 'stop', 'status', 'help', 'workspace']) {
      const keywords = config.commands[action]?.keywords ?? [];
      if (keywords.some((keyword) => String(keyword).toLowerCase() === normalized.toLowerCase())) return action;
    }
    return null;
  }

  const COMMAND_LABELS = { newSession: '新对话', stop: '停止', status: '状态', help: '帮助', workspace: '工作区' };
  const PHASE_LABELS = {
    authenticated: '已连接',
    connecting: '连接中',
    reconnecting: '重连中',
    unconfigured: '未配置',
    error: '异常',
    closed: '已关闭',
  };

  /** Reply once with the given markdown; streamed when the SDK allows, else active. */
  async function replyOnce(active, frame, target, text) {
    const body = truncateUtf8(String(text ?? ''), config.reply.maxBytes);
    try {
      await active.replyStream(frame, newStreamId(), body, true);
      return true;
    } catch (error) {
      log.debug(`快捷指令流式回复失败，改用主动发送：${errorMessage(error)}`);
    }
    try {
      await active.sendMarkdown(target, body);
      return true;
    } catch (error) {
      log.warn(`快捷指令回复失败：${errorMessage(error)}`);
      return false;
    }
  }

  const MAX_WORKSPACE_BUTTONS = 6;

  /**
   * Workspaces offered by the picker card. Same registry the settings panel
   * shows (DSH's workspaceRegistry), capped to WeCom's six-button limit.
   */
  function workspaceChoices() {
    let list = [];
    try {
      list = typeof listWorkspaces === 'function' ? listWorkspaces() : [];
    } catch (error) {
      log.debug(`读取工作区列表失败：${errorMessage(error)}`);
      return [];
    }
    const seen = new Set();
    const choices = [];
    for (const item of Array.isArray(list) ? list : []) {
      const workspacePath = typeof item?.path === 'string' ? item.path.trim() : '';
      if (!workspacePath) continue;
      const key = path.resolve(workspacePath).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({
        id: String(item?.id ?? workspacePath),
        title: String(item?.title ?? workspacePath),
        path: workspacePath,
      });
      if (choices.length >= MAX_WORKSPACE_BUTTONS) break;
    }
    return choices;
  }

  /**
   * WeCom renders template-card buttons two per row and truncates their captions
   * (about ten characters), so a long workspace title can never be read on a
   * button. Buttons therefore carry just the index; the full names live in the
   * card subtitle, which wraps across lines.
   */
  function workspaceEntryName(choice) {
    return String(choice?.title || path.basename(choice?.path ?? '') || '工作区').replace(/\s+/g, ' ').trim();
  }

  function workspaceListText(choices, current) {
    const lines = [`当前：${current || '未设置'}`];
    choices.forEach((choice, index) => lines.push(`${index + 1}. ${workspaceEntryName(choice)}`));
    lines.push('点数字按钮切换，下一条消息在新工作区建会话');
    return lines.join('\n');
  }

  function currentWorkspacePath() {
    try {
      return String(bridge.resolveWorkspace?.() ?? '');
    } catch {
      return '';
    }
  }

  /** The 「工作区」 command: one button card instead of a text bubble. */
  async function replyWorkspacePicker(active, { frame, chatKey, chatType, target }) {
    const choices = workspaceChoices();
    if (!config.cards?.enabled) {
      await replyOnce(active, frame, target, '模板卡片已关闭（cards.enabled=false），无法下发工作区选择卡片。');
      status.record({ direction: 'in', chatKey, chatType, type: 'command', summary: '指令：工作区（卡片已关闭）', status: 'disabled' });
      return;
    }
    if (choices.length === 0) {
      await replyOnce(
        active,
        frame,
        target,
        '没有可用的工作区：先在 DSH 里打开至少一个工作区，或在「设置 → 企业微信 → 入站与工作区」里手动填写路径。',
      );
      status.record({ direction: 'in', chatKey, chatType, type: 'command', summary: '指令：工作区（无可用工作区）', status: 'ok' });
      return;
    }
    const current = currentWorkspacePath();
    const buttons = choices.map((_choice, index) => ({
      text: String(index + 1),
      key: `ws:${index}`,
    }));
    const title = '选择工作区';
    const taskId = cards.create({
      chatId: target,
      sessionId: '',
      title,
      kind: 'workspace',
      buttons,
      payload: { choices },
    });
    const templateCard = {
      card_type: 'button_interaction',
      main_title: { title },
      sub_title_text: truncateUtf8(workspaceListText(choices, current), 336),
      task_id: taskId,
      button_list: buttons.map((button, index) => ({
        text: button.text,
        key: button.key,
        style: index === 0 ? 1 : 2,
      })),
    };
    try {
      await active.sendCard(target, templateCard);
    } catch (error) {
      log.warn(`发送工作区选择卡片失败：${errorMessage(error)}`);
      await replyOnce(active, frame, target, `发送工作区选择卡片失败：${errorMessage(error)}`);
      status.record({ direction: 'out', chatKey, chatType, type: 'card', summary: '工作区选择卡片发送失败', status: 'failed' });
      return;
    }
    status.inc('cards');
    pendingWorkspacePicks.set(chatKey, { choices, expiresAt: now() + WORKSPACE_PICK_TTL_MS });
    status.record({ direction: 'out', chatKey, chatType, type: 'card', summary: `工作区选择卡片（${choices.length} 个）`, status: 'ok' });
    log.info(`已下发工作区选择卡片（${choices.length} 个可选，当前：${current || '未设置'}）`);
  }

  async function handleCommand(action, { frame, body, chatKey, sessionKey, target, chatType, active }) {
    if (action === 'workspace') {
      await replyWorkspacePicker(active, { frame, chatKey, chatType, target });
      status.inc('replied');
      status.record({ direction: 'in', chatKey, chatType, type: 'command', summary: `指令：${COMMAND_LABELS.workspace}`, status: 'ok' });
      log.info('企微快捷指令已执行：workspace');
      return;
    }
    const streamId = newStreamId();
    let text = '';
    if (action === 'newSession') {
      const record = state.getSession(sessionKey);
      if (record?.sessionId) bridge.cancelSession?.(record.sessionId);
      state.removeSession(sessionKey);
      text = config.commands.newSession.reply || '已开始新对话，下一条消息会创建新的 DSH 会话。';
    } else if (action === 'stop') {
      const record = state.getSession(sessionKey);
      const stopped = bridge.cancelSession?.(record?.sessionId) ?? false;
      lastStopRequestAt.set(chatKey, now());
      text = config.commands.stop.reply || '已停止当前任务。';
      if (!stopped) text += '\n\n（当前没有正在运行的任务）';
    } else if (action === 'status') {
      const snapshot = status.snapshot();
      const paths = snapshot.paths ?? {};
      const runtime = snapshot.runtime ?? {};
      const counters = snapshot.counters ?? {};
      text = [
        '**企业微信桥接状态**',
        `- 连接：${PHASE_LABELS[snapshot.connection?.phase] ?? snapshot.connection?.phase ?? '未知'}`,
        `- Bot：${snapshot.connection?.botIdMasked ?? '-'}`,
        `- 工作区：${paths.workspace || '-'}`,
        `- 会话映射：${state.snapshot().chatCount}`,
        `- 处理中：${runtime.activeTurns ?? 0} 个回合 · 排队 ${runtime.queueDepth ?? 0} 条`,
        `- 计数：收 ${counters.received ?? 0} · 回 ${counters.replied ?? 0} · 失败 ${counters.failed ?? 0} · 附件失败 ${counters.failedOutbound ?? 0}`,
      ].join('\n');
    } else if (action === 'help') {
      const lines = ['**可用快捷指令**'];
      for (const key of ['newSession', 'stop', 'status', 'help', 'workspace']) {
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

  function pendingFor(turnKey) {
    const entry = pendingAttachments.get(turnKey);
    if (!entry) return null;
    if (now() - entry.updatedAt > PENDING_ATTACHMENT_TTL_MS) {
      pendingAttachments.delete(turnKey);
      return null;
    }
    return entry;
  }

  /** Every staged-attachment key belonging to one conversation (all senders). */
  function pendingKeysForChat(chatKey) {
    const keys = [];
    for (const key of pendingAttachments.keys()) {
      if (key === chatKey || key.startsWith(`${chatKey}::`)) keys.push(key);
    }
    return keys;
  }

  function clearPendingForChat(chatKey) {
    for (const key of pendingKeysForChat(chatKey)) pendingAttachments.delete(key);
  }

  /** Stop and forget every open merge window of one conversation. */
  function discardBatchesForChat(chatKey) {
    let discarded = false;
    for (const [turnKey, batch] of [...batches.entries()]) {
      if (batch.chatKey !== chatKey) continue;
      if (batch.timer) {
        clearTimeout(batch.timer);
        batch.timer = null;
      }
      batch.windowClosed = true;
      batches.delete(turnKey);
      discarded = true;
    }
    return discarded;
  }

  /** The merge/pending key for one frame: conversation plus sender by default. */
  function turnKeyFor(body) {
    const chatKey = chatKeyOf(body);
    if (config.inbound.groupIsolation === false) return chatKey;
    const sender = senderIdOf(body);
    return sender ? `${chatKey}::${sender}` : chatKey;
  }

  /**
   * DSH session key according to `inbound.scope`:
   * - per-chat (default): one session per WeCom conversation;
   * - shared: every WeCom conversation maps to one session;
   * - per-message: a fresh session for every inbound message.
   * The conversation key (chatKeyOf) still owns replies, merge windows and
   * buffered files, so `shared` never mixes two chats' attachments.
   */
  function sessionKeyOf(body) {
    const conversation = chatKeyOf(body);
    switch (config.inbound.scope) {
      case 'shared':
        return 'shared:all';
      case 'per-message':
        return `${conversation}#${String(body?.msgid ?? '') || newStreamId()}`;
      default:
        return conversation;
    }
  }

  /** Stable human-readable label for one group member (userids are opaque). */
  function senderAliasOf(chatKey, senderId) {
    if (!senderId) return '';
    let map = senderAliases.get(chatKey);
    if (!map) {
      map = new Map();
      senderAliases.set(chatKey, map);
    }
    const existing = map.get(senderId);
    if (existing) return existing;
    const index = map.size;
    const alias = index < ALIAS_LETTERS.length ? `成员${ALIAS_LETTERS[index]}` : `成员${index + 1}`;
    map.set(senderId, alias);
    if (map.size > MAX_SENDER_ALIASES) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
    return alias;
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

  /** Remember one file the delivery hook could not send, for the end-of-turn notice. */
  function noteSkipped(chatKey, filename, reason) {
    const list = skippedFiles.get(chatKey) ?? [];
    list.push({ filename: String(filename ?? '文件'), reason });
    skippedFiles.set(chatKey, list);
  }

  /**
   * Send the files queued during a turn, then tell the user about every file
   * that could not be delivered. Silent skips (size, scope, connection) are the
   * most confusing part of the delivery hook: the answer says a file was made
   * but the chat never receives it.
   */
  async function flushBufferedFiles(chatKey, active, target) {
    const files = bufferedFiles.get(chatKey) ?? [];
    const skipped = skippedFiles.get(chatKey) ?? [];
    bufferedFiles.delete(chatKey);
    skippedFiles.delete(chatKey);
    if (files.length === 0 && skipped.length === 0) return;
    const problems = [...skipped];
    if (!active?.isReady || typeof active.sendMedia !== 'function') {
      for (const file of files) problems.push({ filename: file.filename, reason: '连接暂时不可用，未能发送' });
      if (files.length > 0) log.warn(`连接不可用，${files.length} 个缓存附件未发送`);
      if (problems.length > 0) log.warn(`本轮有 ${problems.length} 个附件未发送（连接不可用）`);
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
        problems.push({ filename: file.filename, reason: '发送失败' });
        log.warn(`发送附件 ${file.filename} 失败：${errorMessage(error)}`);
      }
    }
    if (problems.length === 0) return;
    status.inc('failedOutbound', problems.length);
    if (target) {
      const lines = [`⚠️ 有 ${problems.length} 个文件没有发出去：`];
      for (const item of problems.slice(0, 5)) lines.push(`- ${item.filename}：${item.reason}`);
      if (problems.length > 5) lines.push(`- 另有 ${problems.length - 5} 个文件未发送`);
      lines.push('', '可在「设置 → 企业微信 → 回复与主动发送」调整限制后重试。');
      try {
        await active.sendMarkdown(target, truncateUtf8(lines.join('\n'), config.reply.maxBytes));
        status.record({
          direction: 'system',
          chatKey,
          type: 'file',
          summary: `${problems.length} 个附件未发送`,
          status: 'failed',
        });
      } catch (error) {
        log.warn(`发送附件失败说明失败：${errorMessage(error)}`);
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
      const fallbackName = String(input ?? '').split(/[\\/]/).pop() || '文件';
      if (capped) {
        noteSkipped(chatKey, fallbackName, `本轮最多自动发送 ${maxFiles} 个文件`);
        return false;
      }
      if (added >= maxFiles) {
        capped = true;
        log.warn(`本轮自动回传已达上限 ${maxFiles} 个文件，其余文件未发送`);
        noteSkipped(chatKey, fallbackName, `本轮最多自动发送 ${maxFiles} 个文件`);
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
        const message = errorMessage(error);
        const reason = /超出工作区/.test(message)
          ? '位于工作区之外（可开启「允许发送工作区外的文件」）'
          : /文件不存在/.test(message)
            ? '文件不存在'
            : '无法读取文件';
        if (options.warn) log.warn(`附件无法自动发送（${input}）：${message}`);
        noteSkipped(chatKey, fallbackName, reason);
        return false;
      }
      if (resolved.size <= 0) return false;
      if (resolved.size > config.outbound.maxUploadBytes) {
        log.warn(
          `附件 ${resolved.name} 超过发送上限（${formatBytes(resolved.size)} > ${formatBytes(config.outbound.maxUploadBytes)}），未自动发送`,
        );
        noteSkipped(
          chatKey,
          resolved.name,
          `超过单文件上限（${formatBytes(resolved.size)} > ${formatBytes(config.outbound.maxUploadBytes)}）`,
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
        noteSkipped(chatKey, resolved.name, '读取文件失败');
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

  async function processMessage({ frame, chatKey, sessionKey, turnKey, target, chatType, senderName, type, streamId, prompt, summary, connection: active }) {
    let reporter = null;
    let streamClosed = false;
    let sessionId = '';
    let turnStartedAt = Date.now();
    let answerText = '';
    const presented = new Set();
    const replyPrefix = chatType === 'group' && senderName ? `回复 @${senderName}：\n\n` : '';
    async function finishReporter() {
      if (!reporter) return;
      const stopping = reporter;
      reporter = null;
      try {
        if (typeof stopping.stopAndDrain === 'function') await stopping.stopAndDrain();
        else stopping.stop?.();
      } catch {
        stopping.stop?.();
      }
    }
    async function sendFinal(text) {
      if (streamClosed) {
        await active.sendMarkdown(target, text);
      } else {
        await safeReplyFinal(active, frame, streamId, target, text);
      }
    }
    try {
      // Start the progress bubble before session preparation: creating or
      // resuming the DSH session, and waiting on a slow model, used to be
      // completely silent.
      const turnId = `${sessionKey}#${(++turnSeq).toString(36)}`;
      reporter = progress.start(turnId, {
        // The tracker only ever writes this turn's bubble: one message per turn.
        send: (text) => (typeof active.replyProgressStream === 'function'
          ? active.replyProgressStream(frame, streamId, text)
          : active.replyStream(frame, streamId, text, false)),
      });
      reporter?.setPhase?.('preparing');
      const agent = await bridge.ensureAgent(sessionKey, { chatId: target, chatType });
      sessionId = agent.session?.id ?? '';
      turnStartedAt = Date.now();
      reporter?.bindSession?.(sessionId);
      reporter?.setPhase?.('thinking');
      if (sessionId) {
        presentedDeliverables.set(sessionId, presented);
        awaitedSessions.add(sessionId);
        turnTraces.delete(sessionId);
      }
      activeTurns.set(chatKey, { streamId });
      const answer = await bridge.ask(agent, prompt, {
        onSlow: async () => {
          // Close the stream with the background notice; the tracker stays
          // alive for phase bookkeeping but writes nothing else, so the turn
          // still ends with exactly one bubble plus its attachments.
          reporter?.enterBackground?.();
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
      await finishReporter();
      const trace = sessionId ? turnTraces.get(sessionId) : null;
      if (sessionId) {
        awaitedSessions.delete(sessionId);
        turnTraces.delete(sessionId);
      }
      const reason = String(trace?.kind ?? 'completed');
      answerText = String(answer ?? '');
      if (reason === 'error') {
        // The turn aborted with a model/provider failure: prefer an actionable
        // message over the model's empty answer.
        throw new Error(trace?.message || '模型调用失败');
      }
      if (reason === 'aborted') {
        const stoppedRecently = now() - (lastStopRequestAt.get(chatKey) ?? 0) < 120000;
        status.record({
          direction: 'in',
          chatKey,
          chatType,
          type: String(type ?? 'message'),
          summary: stoppedRecently ? '用户停止了任务' : '任务被中断',
          status: 'cancelled',
        });
        // The "停止" command already replied; repeating it would be duplicate.
        if (!stoppedRecently) {
          answerText = '已停止当前任务。';
          await sendFinal(truncateUtf8(`${replyPrefix}${answerText}`, config.reply.maxBytes));
        }
        return;
      }
      if (reason === 'max-tokens') {
        answerText = `${answerText}\n\n（回答达到长度上限，已截断）`.trim();
      }
      if (reason === 'blocked') {
        answerText = '该请求被阻止，请稍后重试。';
      }
      const finalText = truncateUtf8(`${replyPrefix}${answerText}`, config.reply.maxBytes);
      await sendFinal(finalText);
      status.inc('replied');
      status.record({
        direction: 'in',
        chatKey,
        chatType,
        type: String(type ?? 'message'),
        summary: senderName ? `${senderName} · ${summary}` : summary,
        status: 'replied',
      });
    } catch (error) {
      await finishReporter();
      const message = errorMessage(error);
      const summaryText = errorSummary(error);
      log.warn(`处理企微消息失败：${summaryText || message}`);
      status.inc('failed');
      status.record({
        direction: 'in',
        chatKey,
        chatType,
        type: String(type ?? 'message'),
        summary: senderName ? `${senderName} · ${summaryText}` : summaryText,
        status: 'failed',
      });
      const errorText = truncateUtf8(`${replyPrefix}${userFacingError(error, config)}`, config.reply.maxBytes);
      try {
        await sendFinal(errorText);
      } catch (replyError) {
        log.warn(`发送错误回复失败：${errorMessage(replyError)}`);
        status.setSendError?.(errorMessage(replyError));
      }
    } finally {
      await finishReporter();
      if (sessionId) {
        awaitedSessions.delete(sessionId);
        turnTraces.delete(sessionId);
        presentedDeliverables.delete(sessionId);
      }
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
      await flushBufferedFiles(chatKey, active, target);
    }
  }

  /** Tell a waiting sender that their message is queued behind a running turn. */
  function notifyQueued(chatKey, target, depth) {
    const active = connection();
    if (!active?.isReady || !target) return;
    const last = lastQueueNoticeAt.get(chatKey) ?? 0;
    if (now() - last < 3000) return;
    lastQueueNoticeAt.set(chatKey, now());
    const text = `已收到，上一条还在处理，这条已排队（第 ${depth + 1} 位）。`;
    void active.sendMarkdown(target, text).catch((error) => log.debug(`发送排队提示失败：${errorMessage(error)}`));
  }

  function enqueue(queueKey, task, frame, target, noticeKey = queueKey) {
    let queue = queues.get(queueKey);
    if (!queue) {
      queue = { tail: Promise.resolve(), size: 0 };
      queues.set(queueKey, queue);
    }
    if (queue.size >= MAX_QUEUE_PER_CHAT) {
      const active = connection();
      if (active?.isReady) {
        void safeReplyFinal(active, frame, newStreamId(), target, '当前会话还有消息在处理，请稍后再试。').catch(() => {});
      }
      return;
    }
    if (queue.size > 0) notifyQueued(noticeKey, target, queue.size);
    queue.size += 1;
    queue.tail = queue.tail
      .then(task)
      .catch((error) => log.error(`企微消息队列任务失败：${errorMessage(error)}`))
      .finally(() => {
        queue.size -= 1;
        if (queue.size === 0 && queues.get(queueKey) === queue) queues.delete(queueKey);
      });
  }

  // --- inbound coalescing -------------------------------------------------

  function mergeWindowMs() {
    const value = Number(config.inbound.mergeWindowMs);
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.min(Math.trunc(value), MAX_MERGE_WINDOW_MS);
  }

  /**
   * Return the open batch for this conversation+sender, creating one and
   * starting its merge window on the first frame. A window of 0 disables
   * coalescing: the batch flushes as soon as its attachments settle.
   */
  function ensureBatch(turnKey, { chatKey, sessionKey, target, chatType, senderId = '', senderName = '' }) {
    let batch = batches.get(turnKey);
    if (batch) {
      if (target) batch.target = target;
      if (chatType) batch.chatType = chatType;
      if (senderName) batch.senderName = senderName;
      if (sessionKey) batch.sessionKey = sessionKey;
      return batch;
    }
    const windowMs = mergeWindowMs();
    batch = {
      turnKey,
      chatKey,
      sessionKey,
      target,
      chatType,
      senderId,
      senderName,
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
    batches.set(turnKey, batch);
    return batch;
  }

  /** Flush once the window is closed and every attachment download has settled. */
  function maybeFlushBatch(batch) {
    if (!batch || !batch.windowClosed || batch.pending > 0) return;
    if (batches.get(batch.turnKey) !== batch) return;
    if (batch.timer) {
      clearTimeout(batch.timer);
      batch.timer = null;
    }
    batches.delete(batch.turnKey);
    void deliverBatch(batch).catch((error) => log.error(`合并消息处理失败：${errorMessage(error)}`));
  }

  /** Drop every open batch, e.g. because the user sent a "new chat"/"stop" command. */
  function discardBatch(chatKey) {
    return discardBatchesForChat(chatKey);
  }

  function beginBatchItem({ frame, body, chatKey, sessionKey, target, chatType }) {
    const senderId = senderIdOf(body);
    const chatTypeIsGroup = chatType === 'group';
    const senderName = senderNameOf(body) || (chatTypeIsGroup ? senderAliasOf(chatKey, senderId) : '');
    const turnKey = turnKeyFor(body);
    const batch = ensureBatch(turnKey, { chatKey, sessionKey, target, chatType, senderId, senderName });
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

  async function sendAck(active, frame, streamId, queueKey) {
    if (!config.reply.auto || !config.reply.ackText) return;
    const queue = queues.get(queueKey);
    if (queue && queue.size > 0) return;
    try {
      await active.replyStream(frame, streamId, config.reply.ackText, false);
    } catch (error) {
      log.debug(`发送处理中提示失败：${errorMessage(error)}`);
    }
  }

  async function reportItemError(batch, item, active) {
    const message = item.error;
    const summaryText = errorSummary(new Error(message));
    log.warn(`处理企微附件失败：${summaryText || message}`);
    status.inc('failed');
    status.record({ direction: 'in', chatKey: batch.chatKey, chatType: batch.chatType, type: item.type, summary: summaryText || message, status: 'failed' });
    try {
      await sendNotice(
        active,
        item.frame,
        item.streamId,
        batch.target,
        truncateUtf8(userFacingError(new Error(message), config), config.reply.maxBytes),
      );
    } catch (replyError) {
      log.warn(`发送错误回复失败：${errorMessage(replyError)}`);
      status.setSendError?.(errorMessage(replyError));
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
    const pending = pendingFor(batch.turnKey);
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
      pendingAttachments.delete(batch.turnKey);
      const mergedSummary = pending
        ? `${summary} · 附带 ${pending.attachments.length} 个待处理附件`
        : summary;
      enqueue(
        batch.sessionKey,
        () =>
          processMessage({
            frame: primary.frame,
            chatKey: batch.chatKey,
            sessionKey: batch.sessionKey,
            turnKey: batch.turnKey,
            target: batch.target,
            chatType: batch.chatType,
            senderName: batch.chatType === 'group' ? batch.senderName : '',
            type: typeLabel,
            streamId: primary.streamId,
            prompt: buildPrompt(texts, merged),
            summary: mergedSummary,
            connection: active,
          }),
        primary.frame,
        batch.target,
        batch.chatKey,
      );
      return;
    }

    if (merged.length > 0) {
      const hadPending = Boolean(pending);
      pendingAttachments.set(batch.turnKey, { attachments: merged, updatedAt: now() });
      if (!hadPending) {
        const stagedText = batch.chatType === 'group' && batch.senderName
          ? `文件已收到，${batch.senderName}，请发送你的问题。`
          : config.inbound.pendingAckText;
        await sendNotice(active, primary?.frame ?? batch.items[0]?.frame, primary?.streamId ?? newStreamId(), batch.target, stagedText);
      }
      status.record({
        direction: 'in',
        chatKey: batch.chatKey,
        chatType: batch.chatType,
        type: typeLabel,
        summary: `${batch.senderName ? `${batch.senderName} · ` : ''}${summary}（已暂存，等待问句）`,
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
    const sessionKey = sessionKeyOf(body);
    const target = replyTargetOf(body);
    const chatType = body.chattype === 'group' ? 'group' : 'single';
    const type = body.msgtype;

    if (!state.rememberMsgId(body.msgid)) {
      log.debug(`忽略重复的企微消息 ${body.msgid}`);
      return;
    }
    if (body.chattype === 'group' && body.chatid) state.setLastGroupChat(body.chatid);

    status.inc('received');
    if (config.inbound.enabled === false) {
      // Disabled inbound processing still tells the sender once (throttled) so
      // the bot does not look dead, but never creates a session.
      const last = lastDisabledNoticeAt.get(chatKey) ?? 0;
      if (now() - last > 60000) {
        lastDisabledNoticeAt.set(chatKey, now());
        void active
          .sendMarkdown(target, '企业微信入站处理已停用，可在「设置 → 企业微信」重新开启。')
          .catch((error) => log.debug(`发送入站停用提示失败：${errorMessage(error)}`));
      }
      status.record({ direction: 'in', chatKey, chatType, type: String(type ?? 'message'), summary: '入站处理已停用', status: 'disabled' });
      return;
    }
    // 「工作区」卡片的文字兜底：卡片刚下发后的 5 分钟内，直接回复 1–6 也能切换。
    // This keeps the picker usable even if a WeCom client never delivers a
    // usable template-card event.
    const barePick = /^(\d{1,2})$/.exec(String(commandTextOf(body) ?? '').trim());
    if (barePick) {
      const pending = pendingWorkspacePicks.get(chatKey);
      if (pending && Number(pending.expiresAt) > now()) {
        const choice = pending.choices[Number(barePick[1]) - 1];
        if (choice?.path) {
          await performWorkspaceSwitch({ active, target, chatKey, chatType, sessionKey, choice });
          status.record({ direction: 'in', chatKey, chatType, type: String(type ?? 'message'), summary: `工作区：回复数字 ${barePick[1]}`, status: 'ok' });
          return;
        }
      } else if (pending) {
        pendingWorkspacePicks.delete(chatKey);
      }
    }
    const command = matchCommand(commandTextOf(body));
    if (command) {
      // "New chat" and "stop" cancel work that has not started yet, including
      // frames still waiting inside an open merge window.
      if (command === 'newSession' || command === 'stop') discardBatch(chatKey);
      if (command === 'newSession') clearPendingForChat(chatKey);
      await handleCommand(command, { frame, body, chatKey, sessionKey, target, chatType, active });
      return;
    }

    if (!SUPPORTED_MESSAGE_TYPES.has(type)) {
      const streamId = newStreamId();
      await sendNotice(active, frame, streamId, target, `暂不支持的消息类型：${type}（可发送文字、图片、文件、语音或视频）`);
      status.record({ direction: 'in', chatKey, chatType, type: String(type ?? 'message'), summary: `不支持的消息类型 ${type}`, status: 'unsupported' });
      return;
    }

    const { batch, item } = beginBatchItem({ frame, body, chatKey, sessionKey, target, chatType });
    if (hasQuestionText(item.texts) && !batch.ackSent) {
      batch.ackSent = true;
      await sendAck(active, frame, item.streamId, sessionKey);
    }
    await finishBatchItem(batch, item, active);
  }

  /** Current turn position of a live bridge session (null when not live). */
  function sessionTurnState(sessionId) {
    if (!sessionId) return null;
    try {
      const agents = ctx?.agents;
      const agent = typeof agents?.get === 'function' ? agents.get(sessionId) : null;
      if (!agent) return null;
      const projection = typeof agents.turnBoundaryOf === 'function' ? agents.turnBoundaryOf(agent.session) : null;
      return {
        lastTurn: Number(projection?.lastTurn ?? 0),
        running: projection?.openTurnStartSeq != null,
      };
    } catch {
      return null;
    }
  }

  function clearCardPending(sessionId) {
    const pending = pendingCardTurns.get(sessionId);
    if (!pending) return null;
    if (pending.remindTimer) clearTimeout(pending.remindTimer);
    if (pending.expireTimer) clearTimeout(pending.expireTimer);
    pendingCardTurns.delete(sessionId);
    return pending;
  }

  /** Deliver the answer of a card-triggered turn back to the chat that owns the card. */
  async function sendCardAnswer(session, event, pending) {
    const active = connection();
    if (!active?.isReady) {
      log.warn(`连接不可用，卡片点击产生的回答未回传（${pending.chatId}）`);
      return;
    }
    const reason = event?.data?.reason ?? {};
    const kind = reason.kind ?? 'completed';
    let text = '';
    if (kind === 'error') {
      text = userFacingError(new Error(reason.error?.message ?? '模型调用失败'), config);
    } else if (kind === 'aborted') {
      text = '已停止当前任务。';
    } else if (kind === 'max-tokens') {
      text = '回答达到长度上限，已截断。';
    } else if (kind === 'blocked') {
      text = '该请求被阻止，请稍后重试。';
    } else {
      text = lastAssistantText(session) || config.reply.emptyText;
    }
    const heading = pending.title ? `**${pending.title}**\n\n` : '';
    const body = truncateUtf8(`${heading}${text}`, config.reply.maxBytes);
    try {
      await active.sendMarkdown(pending.chatId, body);
      status.record({
        direction: 'out',
        chatKey: pending.chatKey,
        type: 'card',
        summary: `卡片回答：${String(text).slice(0, 40)}`,
        status: 'ok',
      });
      log.info(`卡片点击产生的回答已回传（${pending.chatId}，${kind}）`);
    } catch (error) {
      log.warn(`卡片回答回传失败：${errorMessage(error)}`);
    }
  }

  function handleCardTurnEnd(session, event) {
    const sessionId = String(session?.id ?? '');
    const pending = pendingCardTurns.get(sessionId);
    if (!pending) return;
    const turn = Number(event?.data?.turn ?? 0);
    if (turn < pending.expectedTurn) return;
    clearCardPending(sessionId);
    void sendCardAnswer(session, event, pending).catch((error) => log.warn(`卡片回答处理失败：${errorMessage(error)}`));
  }

  async function notifyCardUnavailable(active, target) {
    try {
      await active.sendMarkdown(target, '这张卡片已失效，请重新发送。');
    } catch (error) {
      log.debug(`回复卡片失效提示失败：${errorMessage(error)}`);
    }
  }

  /** Replace a card with a plain text_notice result. */
  async function updateCardNotice(active, frame, taskId, title, subtitle) {
    try {
      await active.updateCard(frame, {
        card_type: 'text_notice',
        main_title: { title },
        sub_title_text: truncateUtf8(String(subtitle ?? ''), 336),
        task_id: taskId,
      });
    } catch (error) {
      log.debug(`更新模板卡片失败：${errorMessage(error)}`);
    }
  }

  /**
   * Persist one workspace choice, drop the chat's session mapping (the old
   * session keeps its cwd) and confirm in the chat. Shared by the card button
   * path and the "reply with a number" fallback.
   *
   * @returns {Promise<string>} the effective workspace path, or '' on failure.
   */
  async function performWorkspaceSwitch({ active, target, chatKey, chatType, sessionKey, choice, taskId, frame }) {
    let workspace = '';
    let failure = '';
    if (typeof switchWorkspace !== 'function') {
      failure = '当前运行时还不支持切换工作区，请重启 DSH 或热重载插件代码';
    } else {
      try {
        const result = await switchWorkspace(choice.path);
        workspace = String(result?.workspace ?? choice.path);
      } catch (error) {
        failure = errorMessage(error);
      }
    }
    if (!workspace) {
      if (taskId && frame) await updateCardNotice(active, frame, taskId, '切换失败', failure || '未知错误');
      try {
        await active.sendMarkdown(target, `工作区切换失败：${failure || '未知错误'}`);
      } catch (error) {
        log.debug(`回复工作区切换失败提示失败：${errorMessage(error)}`);
      }
      status.record({ direction: 'in', chatKey, chatType: 'card', summary: `工作区切换失败：${failure || '未知错误'}`, status: 'failed' });
      return '';
    }
    // The mapped session was created in the old cwd, so drop it together with
    // anything still staged for this chat; the next message rebuilds in place.
    state.removeSession(sessionKey);
    clearPendingForChat(chatKey);
    discardBatchesForChat(chatKey);
    pendingWorkspacePicks.delete(chatKey);
    if (taskId && frame) await updateCardNotice(active, frame, taskId, '已切换工作区', workspace);
    const text = truncateUtf8(
      `已切换到工作区：\n${workspace}\n\n下一条消息会在新工作区里新建 DSH 会话。`,
      config.reply.maxBytes,
    );
    try {
      await active.sendMarkdown(target, text);
    } catch (error) {
      log.warn(`发送工作区切换确认失败：${errorMessage(error)}`);
    }
    status.record({ direction: 'in', chatKey, chatType, type: 'card', summary: `已切换工作区：${workspace}`, status: 'ok' });
    log.info(`工作区已切换（${chatKey}）：${workspace}`);
    return workspace;
  }

  /**
   * 「工作区」卡片的点击：解析出选项后走统一的切换流程。按钮 key（`ws:<i>`）、
   * 按钮文字（`1`–`6`）以及按钮在卡片里的位置都接受。
   */
  async function handleWorkspaceCardClick({ active, frame, record, button, eventKey, chatKey, chatType, target, sessionKey, taskId }) {
    const choices = Array.isArray(record.payload?.choices) ? record.payload.choices : [];
    const fromKey = /^ws:(\d+)$/.exec(String(button?.key ?? ''));
    let index = fromKey ? Number(fromKey[1]) : -1;
    if (index < 0) {
      const numeric = /^(\d+)$/.exec(String(eventKey ?? ''));
      if (numeric) index = Number(numeric[1]) - 1;
      else if (button) index = record.buttons.indexOf(button);
    }
    const choice = index >= 0 ? choices[index] : null;
    if (!choice?.path) {
      await updateCardNotice(active, frame, taskId, '选择已失效', '请重新发送「工作区」指令');
      await notifyCardUnavailable(active, target);
      status.record({ direction: 'in', chatKey, chatType, type: 'card', summary: '工作区卡片：未知选项', status: 'failed' });
      return;
    }
    await performWorkspaceSwitch({ active, target, chatKey, chatType, sessionKey, choice, taskId, frame });
  }

  /** Depth-first search for a string that satisfies `predicate`. */
  function deepFindString(value, predicate, depth = 0) {
    if (depth > 5 || value === null || value === undefined) return '';
    if (typeof value === 'string') {
      const text = value.trim();
      return text && predicate(text) ? text : '';
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const hit = deepFindString(item, predicate, depth + 1);
        if (hit) return hit;
      }
      return '';
    }
    if (typeof value === 'object') {
      for (const item of Object.values(value)) {
        const hit = deepFindString(item, predicate, depth + 1);
        if (hit) return hit;
      }
    }
    return '';
  }

  /**
   * Card click payloads from the WeCom smart-robot channel are not uniform
   * across clients: the identifying fields may sit on `body.event`, on `body`
   * itself, in camelCase, or `event` may even arrive as a JSON string. Pull the
   * fields from every shape seen in the wild instead of trusting one layout,
   * and as a last resort scan the whole payload for our own identifiers.
   */
  function parseCardEventBody(body) {
    let event = body?.event;
    if (typeof event === 'string') {
      try {
        event = JSON.parse(event);
      } catch {
        event = null;
      }
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) event = {};
    const pick = (...values) => {
      for (const value of values) {
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      }
      return '';
    };
    // Our own identifiers are unmistakable: task ids start with `wecom_` and
    // workspace buttons use `ws:<index>` keys. Scanning for them survives any
    // field-name change on the WeCom side.
    const deepTaskId = deepFindString(body, (text) => text.startsWith('wecom_'));
    const deepEventKey = deepFindString(body, (text) => /^ws:\d+$/.test(text));
    return {
      event,
      taskId: pick(
        event.task_id,
        event.taskId,
        event.taskID,
        event.TaskId,
        body?.task_id,
        body?.taskId,
        deepTaskId,
      ),
      eventKey: pick(
        event.event_key,
        event.eventKey,
        event.EventKey,
        event.key,
        event.option_id,
        body?.event_key,
        body?.eventKey,
        body?.key,
        deepEventKey,
      ),
      eventType: pick(event.eventtype, event.eventType, event.event_type, body?.eventtype, body?.eventType),
    };
  }

  /** Button lookup tolerant to `ws:2`, `2` or the button caption itself. */
  function findCardButton(record, eventKey) {
    if (!record || !Array.isArray(record.buttons) || !eventKey) return null;
    return (
      record.buttons.find((button) => button.key === eventKey)
      ?? record.buttons.find((button) => String(button.text) === String(eventKey))
      ?? null
    );
  }

  async function handleCardEvent(frame) {
    const body = frame?.body;
    if (!body || !config.cards.enabled) return;
    const active = connection();
    if (!active?.isReady) return;
    const parsed = parseCardEventBody(body);
    if (!state.rememberMsgId(body.msgid)) return;
    const chatKey = chatKeyOf(body);
    const chatType = body.chattype === 'group' ? 'group' : 'single';
    const target = replyTargetOf(body);
    const reportedTaskId = parsed.taskId;
    const eventKey = parsed.eventKey;
    // A click can legitimately lose its card: WeCom may omit `task_id`, and a
    // Host reload clears the in-memory registry. Both cases still carry the
    // chat and the button key, so fall back to the newest live card of this
    // conversation that actually owns that key before reporting the card dead.
    let taskId = reportedTaskId;
    let record = reportedTaskId ? cards.get(reportedTaskId) : null;
    let recovered = false;
    if (!record && eventKey) {
      const latest = cards.latest(
        (candidate) => (candidate.chatId === target || !candidate.chatId) && findCardButton(candidate, eventKey) !== null,
      );
      if (latest) {
        record = latest.record;
        taskId = latest.taskId;
        recovered = true;
      }
    }
    log.info(
      `企微卡片事件：task_id=${reportedTaskId || '(缺失)'} event_key=${eventKey || '(缺失)'} ` +
        `命中=${record ? (recovered ? `${taskId}（按按钮兜底）` : taskId) : '无'} 已知卡片=${cards.size}`,
    );
    if (!record) {
      // Warnings are bridged to harness.log, so this payload dump survives even
      // when the click cannot be routed; it is how an unexpected WeCom layout
      // gets identified next time.
      log.warn(
        `企微卡片事件无法匹配：event_key=${eventKey || '(缺失)'} task_id=${reportedTaskId || '(缺失)'} ` +
          `eventtype=${parsed.eventType || '(缺失)'} 载荷=${JSON.stringify(body).slice(0, 900)}`,
      );
      status.record({
        direction: 'in',
        chatKey,
        chatType,
        type: 'card',
        summary: `卡片事件未匹配（task_id=${reportedTaskId || '缺失'}，event_key=${eventKey || '缺失'}）`,
        status: 'expired',
      });
      await notifyCardUnavailable(active, target);
      return;
    }
    const button = findCardButton(record, eventKey);
    const replyTarget = record.chatId || target;
    if (record.kind === 'workspace') {
      await handleWorkspaceCardClick({
        active,
        frame,
        record,
        button,
        eventKey,
        chatKey,
        chatType,
        target: replyTarget,
        sessionKey: sessionKeyOf(body),
        taskId,
      });
      return;
    }
    const hasPrompt = Boolean(button?.prompt);
    const card = {
      card_type: 'text_notice',
      main_title: { title: hasPrompt ? '已收到，正在处理…' : '已收到操作' },
      sub_title_text: button ? `你选择了「${button.text}」` : '操作已记录',
      task_id: taskId,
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
    if (!hasPrompt) return;
    // A card click becomes a real turn: the answer must come back to this chat,
    // otherwise clicking a button looks like it went nowhere.
    clearCardPending(record.sessionId);
    const before = sessionTurnState(record.sessionId);
    const pending = {
      chatId: replyTarget,
      chatKey,
      title: record.title,
      expectedTurn: before ? (before.running ? before.lastTurn : before.lastTurn + 1) : 0,
      createdAt: now(),
      remindTimer: null,
      expireTimer: null,
    };
    pendingCardTurns.set(record.sessionId, pending);
    let started = false;
    try {
      started = Boolean(await bridge.promptSession(record.sessionId, button.prompt));
    } catch (error) {
      log.warn(`卡片按钮触发会话失败：${errorMessage(error)}`);
    }
    if (!started) {
      clearCardPending(record.sessionId);
      await notifyCardUnavailable(active, replyTarget);
      return;
    }
    if (!before) pending.expectedTurn = 0;
    try {
      await active.sendMarkdown(
        replyTarget,
        `${config.reply.ackText || '已收到，正在处理…'}（卡片：${record.title || '操作'}）`,
      );
    } catch (error) {
      log.debug(`回复卡片点击处理中提示失败：${errorMessage(error)}`);
    }
    pending.remindTimer = setTimeout(() => {
      if (!pendingCardTurns.has(record.sessionId)) return;
      void active
        .sendMarkdown(replyTarget, '⏳ 卡片操作仍在处理，完成后会把结果发到这里。')
        .catch((error) => log.debug(`发送卡片处理中提醒失败：${errorMessage(error)}`));
    }, CARD_REPLY_REMIND_MS);
    pending.remindTimer.unref?.();
    pending.expireTimer = setTimeout(() => {
      if (!pendingCardTurns.has(record.sessionId)) return;
      clearCardPending(record.sessionId);
      log.warn(`卡片回答等待超时，已放弃回传（${record.sessionId}）`);
    }, CARD_REPLY_TTL_MS);
    pending.expireTimer.unref?.();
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
    /** Runtime counters exposed through status.snapshot().runtime. */
    stats() {
      let queued = 0;
      for (const queue of queues.values()) queued += queue.size;
      return {
        activeTurns: activeTurns.size,
        queueDepth: queued,
        pendingChats: queues.size,
        bufferedFiles: [...bufferedFiles.values()].reduce((sum, list) => sum + list.length, 0),
      };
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
      skippedFiles.clear();
      lastQueueNoticeAt.clear();
      senderAliases.clear();
      turnTraces.clear();
      awaitedSessions.clear();
      lastDisabledNoticeAt.clear();
      lastStopRequestAt.clear();
      for (const sessionId of [...pendingCardTurns.keys()]) clearCardPending(sessionId);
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
