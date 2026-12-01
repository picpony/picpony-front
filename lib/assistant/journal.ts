import { MAX_CHAT_IMAGES, MAX_MESSAGE, obj, positiveId, str, type AssistantReceipt } from './protocol';
import { LS_KEYS } from '@/lib/constants';
import { randomId } from '@/lib/utils';

export interface JournalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export interface PendingChat {
  requestId: string;
  message: string;
  /** Lightweight count of attached images when this pending send had multimodal inputs (bytes stay in memory). */
  imageCount?: number;
}
/** An exchange in flight: the revisions it was sent against travel with the request id, since a
 *  replay must repeat the same body to be recognised (`assistant_quota::exchange`). */
export interface PendingExchange {
  requestId: string;
  coins: number;
  revision: number;
  configRevision: number;
  pointsPerCoin?: number;
}
export interface JournalEntry {
  state: 'started' | 'receipt';
  receipt?: AssistantReceipt;
  acknowledged?: boolean;
}
export const JOURNAL_EVENT = 'picpony-assistant-storage';
const STORAGE_BLOCKED = '浏览器未能保存操作记录，请允许本地存储后再试';
export const journalKey = (accountId: string, suffix: string) =>
  `${LS_KEYS.assistantStoragePrefix}:${accountId}:${suffix}`;
export const newRequestId = () => randomId();

function resolveBrowserStorage(): JournalStorage | null {
  try {
    if (typeof window !== 'undefined' && 'localStorage' in window) {
      return window.localStorage;
    }
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Lazy `localStorage` wrapper for `createReceiptJournal`. Accessing `window.localStorage` itself
 * throws a synchronous `SecurityError` in Firefox and Safari when site storage is blocked, so
 * lookup and every operation stay inside `try/catch`.
 */
export function browserJournalStorage(): JournalStorage {
  return {
    getItem(key) {
      try {
        return resolveBrowserStorage()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        const store = resolveBrowserStorage();
        if (!store) throw new Error(STORAGE_BLOCKED);
        store.setItem(key, value);
      } catch (error) {
        throw error instanceof Error && error.message === STORAGE_BLOCKED
          ? error
          : new Error(STORAGE_BLOCKED, { cause: error });
      }
    },
    removeItem(key) {
      try {
        const store = resolveBrowserStorage();
        if (!store) throw new Error(STORAGE_BLOCKED);
        store.removeItem(key);
      } catch (error) {
        throw error instanceof Error && error.message === STORAGE_BLOCKED
          ? error
          : new Error(STORAGE_BLOCKED, { cause: error });
      }
    },
  };
}

export function readJournalText(accountId: string, suffix: string): string | null {
  try {
    return resolveBrowserStorage()?.getItem(journalKey(accountId, suffix)) ?? null;
  } catch {
    return null;
  }
}
export function writeJournalText(accountId: string, suffix: string, value: string | null): void {
  const key = journalKey(accountId, suffix);
  try {
    const store = resolveBrowserStorage();
    if (!store) throw new Error(STORAGE_BLOCKED);
    if (value === null) store.removeItem(key);
    else store.setItem(key, value);
  } catch (error) {
    throw error instanceof Error && error.message === STORAGE_BLOCKED
      ? error
      : new Error(STORAGE_BLOCKED, { cause: error });
  }
  window.dispatchEvent(new Event(JOURNAL_EVENT));
}
export function sessionKeyFor(accountId: string): string {
  const previous = readJournalText(accountId, 'session');
  if (previous && /^[A-Za-z0-9._-]{1,80}$/.test(previous)) return previous;
  const key = `s_${newRequestId()}`;
  writeJournalText(accountId, 'session', key);
  return key;
}
export function parseExchange(text: string | null): PendingExchange | null {
  try {
    const value = obj(JSON.parse(text || 'null'));
    const coins = positiveId(value.coins);
    const rate = positiveId(value.pointsPerCoin);
    const revision = value.revision,
      configRevision = value.configRevision;
    if (!Number.isSafeInteger(revision) || !Number.isSafeInteger(configRevision)) return null;
    return coins && coins <= 100000 && str(value.requestId, 100)
      ? {
          requestId: str(value.requestId, 100),
          coins,
          revision: revision as number,
          configRevision: configRevision as number,
          ...(rate && rate <= 10000 ? { pointsPerCoin: rate } : {}),
        }
      : null;
  } catch {
    return null;
  }
}
export function parsePendingChat(text: string | null): PendingChat | null {
  try {
    const value = obj(JSON.parse(text || 'null'));
    if (typeof value.message !== 'string' || value.message.length > MAX_MESSAGE || !str(value.requestId, 100)) {
      return null;
    }
    const rawCount = positiveId(value.imageCount);
    const imageCount = rawCount >= 1 && rawCount <= MAX_CHAT_IMAGES ? rawCount : undefined;
    return {
      message: value.message,
      requestId: str(value.requestId, 100),
      ...(imageCount ? { imageCount } : {}),
    };
  } catch {
    return null;
  }
}

/** A persisted intent precedes dispatch; a missing answer is never permission to dispatch again. */
export function createReceiptJournal(storage: JournalStorage, accountId: string) {
  const key = journalKey(accountId, 'receipts');
  function read(): Record<string, JournalEntry> {
    let text: string | null;
    try {
      text = storage.getItem(key);
    } catch {
      return {};
    }
    if (!text) return {};
    if (text.length > 2_000_000) throw new Error('操作记录过大，请先核对未完成任务');
    try {
      return obj(JSON.parse(text)) as Record<string, JournalEntry>;
    } catch {
      return {};
    }
  }
  function put(id: string, entry: JournalEntry) {
    const entries = read();
    entries[id] = entry;
    for (const [oldId, old] of Object.entries(entries)) {
      if (Object.keys(entries).length <= 128) break;
      if (oldId !== id && old.acknowledged) delete entries[oldId];
    }
    if (Object.keys(entries).length > 128) {
      throw new Error('操作记录已满，请先核对历史任务');
    }
    try {
      storage.setItem(key, JSON.stringify(entries));
    } catch (error) {
      throw error instanceof Error && error.message === STORAGE_BLOCKED
        ? error
        : new Error(STORAGE_BLOCKED, { cause: error });
    }
  }
  return {
    get: (taskId: string, callId: string) => read()[`${taskId}:${callId}`],
    start: (taskId: string, callId: string) => put(`${taskId}:${callId}`, { state: 'started' }),
    save: (receipt: AssistantReceipt) => put(`${receipt.task_id}:${receipt.call_id}`, { state: 'receipt', receipt }),
    acknowledge: (taskId: string, callId: string) => {
      const id = `${taskId}:${callId}`,
        entry = read()[id];
      if (entry?.state === 'receipt') put(id, { ...entry, acknowledged: true });
    },
  };
}
