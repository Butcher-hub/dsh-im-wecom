/**
 * In-memory registry of template-card interactions. A card task id maps to the
 * chat/session it belongs to plus its button definitions; clicking a button can
 * optionally inject a predefined prompt into the bound DSH session.
 *
 * `kind` tags cards that need custom click handling instead of prompt
 * injection (currently the workspace picker, `kind: 'workspace'`), and
 * `payload` carries the data that handling needs.
 */
import { randomUUID } from 'node:crypto';

const MAX_CARDS = 200;

export function createCardStore({ config, log, now = Date.now }) {
  const cards = new Map();

  function newTaskId() {
    return `wecom_${now().toString(36)}_${randomUUID().slice(0, 8)}`;
  }

  function prune() {
    if (cards.size <= MAX_CARDS) return;
    const sorted = [...cards.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
    const remove = sorted.length - MAX_CARDS;
    for (let index = 0; index < remove; index += 1) cards.delete(sorted[index][0]);
  }

  return {
    create(record) {
      const taskId = newTaskId();
      cards.set(taskId, {
        chatId: typeof record.chatId === 'string' ? record.chatId : '',
        sessionId: typeof record.sessionId === 'string' ? record.sessionId : '',
        buttons: Array.isArray(record.buttons) ? record.buttons : [],
        title: typeof record.title === 'string' ? record.title : '',
        kind: typeof record.kind === 'string' ? record.kind : '',
        payload: record.payload && typeof record.payload === 'object' ? record.payload : null,
        createdAt: now(),
      });
      prune();
      return taskId;
    },
    get(taskId) {
      if (typeof taskId !== 'string' || !taskId) return null;
      const record = cards.get(taskId);
      if (!record) return null;
      if (now() - record.createdAt > config.cards.ttlMs) {
        cards.delete(taskId);
        return null;
      }
      return record;
    },
    findButton(record, eventKey) {
      if (!record || !Array.isArray(record.buttons)) return null;
      return record.buttons.find((button) => button.key === eventKey) ?? null;
    },
    /**
     * Newest live card matching `predicate`. Used when a click arrives without
     * a usable `task_id` (WeCom may omit it, and a Host reload drops the map):
     * the event still carries the chat and the button key, which is enough to
     * find the card the user actually clicked.
     *
     * @param {(record: object, taskId: string) => boolean} [predicate]
     * @returns {{ taskId: string, record: object } | null}
     */
    latest(predicate) {
      let best = null;
      for (const [taskId, record] of cards.entries()) {
        if (now() - record.createdAt > config.cards.ttlMs) continue;
        if (typeof predicate === 'function' && !predicate(record, taskId)) continue;
        if (!best || record.createdAt >= best.record.createdAt) best = { taskId, record };
      }
      return best;
    },
    delete(taskId) {
      cards.delete(taskId);
    },
    get size() {
      return cards.size;
    },
    clear() {
      cards.clear();
      log?.debug?.('卡片注册表已清空');
    },
  };
}
