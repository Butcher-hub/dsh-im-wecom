/**
 * Durable, non-session bridge state: chat -> DSH session mapping, recent
 * message ids for replay protection, and the last active group chat.
 *
 * The file lives under $DSH_HOME/wecom/state.json (outside the workspace).
 */
import fs from 'node:fs';
import path from 'node:path';

const VERSION = 1;
const MAX_RECENT_MSGS = 200;
/** Per-message sessions accumulate one mapping each; keep the map bounded. */
const MAX_CHATS = 500;

function emptyState() {
  return { version: VERSION, chats: {}, recentMsgIds: [], lastGroupChatId: null, updatedAt: 0 };
}

function normalizeState(value) {
  const out = emptyState();
  if (!value || typeof value !== 'object') return out;
  if (value.chats && typeof value.chats === 'object') {
    for (const [key, record] of Object.entries(value.chats)) {
      if (!record || typeof record !== 'object' || typeof record.sessionId !== 'string') continue;
      out.chats[key] = {
        sessionId: record.sessionId,
        chatId: typeof record.chatId === 'string' ? record.chatId : '',
        chatType: record.chatType === 'group' ? 'group' : 'single',
        workspace: typeof record.workspace === 'string' ? record.workspace : '',
        updatedAt: Number(record.updatedAt) || 0,
      };
    }
  }
  if (Array.isArray(value.recentMsgIds)) {
    out.recentMsgIds = value.recentMsgIds.filter((id) => typeof id === 'string').slice(-MAX_RECENT_MSGS);
  }
  if (typeof value.lastGroupChatId === 'string' && value.lastGroupChatId) out.lastGroupChatId = value.lastGroupChatId;
  pruneChats(out.chats);
  return out;
}

/** Drop the least recently updated chat mappings beyond MAX_CHATS. */
function pruneChats(chats) {
  const keys = Object.keys(chats);
  if (keys.length <= MAX_CHATS) return;
  keys.sort((left, right) => (chats[left].updatedAt || 0) - (chats[right].updatedAt || 0));
  for (let index = 0; index < keys.length - MAX_CHATS; index += 1) delete chats[keys[index]];
}

export function createStateStore({ file, log, saveDelayMs = 400, now = Date.now }) {
  let data = emptyState();
  let timer = null;
  let disposed = false;

  function load() {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') log?.warn?.(`读取桥接状态失败：${error.message}`);
      return;
    }
    try {
      data = normalizeState(JSON.parse(text));
    } catch (error) {
      log?.warn?.(`桥接状态损坏，已备份并重建：${error.message}`);
      try {
        fs.renameSync(file, `${file}.corrupt-${now()}`);
      } catch {
        // Best-effort backup only.
      }
      data = emptyState();
    }
  }

  function saveNow() {
    if (disposed) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      data.updatedAt = now();
      const temp = `${file}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(temp, file);
    } catch (error) {
      log?.warn?.(`写入桥接状态失败：${error.message}`);
    }
  }

  function scheduleSave() {
    if (timer !== null || disposed) return;
    timer = setTimeout(() => {
      timer = null;
      saveNow();
    }, saveDelayMs);
    timer.unref?.();
  }

  function mutated() {
    scheduleSave();
  }

  load();

  return {
    file,
    getSession(chatKey) {
      return data.chats[chatKey] ?? null;
    },
    getSessionBySessionId(sessionId) {
      for (const [chatKey, record] of Object.entries(data.chats)) {
        if (record.sessionId === sessionId) return { chatKey, ...record };
      }
      return null;
    },
    setSession(chatKey, record) {
      data.chats[chatKey] = {
        sessionId: record.sessionId,
        chatId: record.chatId ?? '',
        chatType: record.chatType === 'group' ? 'group' : 'single',
        workspace: record.workspace ?? '',
        updatedAt: now(),
      };
      pruneChats(data.chats);
      mutated();
    },
    removeSession(chatKey) {
      if (data.chats[chatKey]) {
        delete data.chats[chatKey];
        mutated();
      }
    },
    rememberMsgId(msgid) {
      if (typeof msgid !== 'string' || msgid === '') return true;
      if (data.recentMsgIds.includes(msgid)) return false;
      data.recentMsgIds.push(msgid);
      if (data.recentMsgIds.length > MAX_RECENT_MSGS) data.recentMsgIds = data.recentMsgIds.slice(-MAX_RECENT_MSGS);
      mutated();
      return true;
    },
    isBridgeSession(sessionId) {
      return Object.values(data.chats).some((record) => record.sessionId === sessionId);
    },
    get lastGroupChatId() {
      return data.lastGroupChatId;
    },
    setLastGroupChat(chatId) {
      if (typeof chatId !== 'string' || !chatId || data.lastGroupChatId === chatId) return;
      data.lastGroupChatId = chatId;
      mutated();
    },
    get chatCount() {
      return Object.keys(data.chats).length;
    },
    snapshot() {
      return {
        chatCount: Object.keys(data.chats).length,
        lastGroupChatId: data.lastGroupChatId,
        recentMsgCount: data.recentMsgIds.length,
      };
    },
    flush() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      saveNow();
    },
    dispose() {
      this.flush();
      disposed = true;
    },
  };
}
