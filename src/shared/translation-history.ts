import { requestToPromise, waitTransaction } from './idb';

export interface HistoryEntry {
  id: number;
  source: string;
  result: string;
  time: number;
  localOnly: boolean;
  manual?: boolean;
  sourceLanguage?: string;
  targetLanguage?: string;
}

export async function historyEnabled(): Promise<boolean> {
  return (await chrome.storage.local.get('translationHistoryEnabled')).translationHistoryEnabled === true;
}

async function withHistory<T>(
  mode: IDBTransactionMode, action: (store: IDBObjectStore) => Promise<T>
): Promise<T> {
  const open = indexedDB.open('translation-history', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('entries', {
    keyPath: 'id', autoIncrement: true
  });
  const db = await requestToPromise(open);
  try {
    const tx = db.transaction('entries', mode);
    const [result] = await Promise.all([action(tx.objectStore('entries')), waitTransaction(tx)]);
    return result;
  } finally {
    db.close();
  }
}

export function readHistory(): Promise<HistoryEntry[]> {
  return withHistory('readonly', async store => (await requestToPromise(store.getAll())).reverse());
}

export async function recordTranslation(
  source: string,
  result: string,
  localOnly: boolean,
  manual = false,
  sourceLanguage?: string,
  targetLanguage?: string
): Promise<void> {
  if (!(await historyEnabled())) return;
  await withHistory('readwrite', async store => {
    const entry: Omit<HistoryEntry, 'id'> = {
      source,
      result,
      time: Date.now(),
      localOnly,
      manual,
      ...(sourceLanguage ? { sourceLanguage } : {}),
      ...(targetLanguage ? { targetLanguage } : {})
    };
    await requestToPromise(store.add(entry));
    // Evict in the same transaction so concurrent tabs cannot exceed the limit.
    const keys = await requestToPromise(store.getAllKeys());
    if (keys.length > 500) store.delete(IDBKeyRange.upperBound(keys[keys.length - 501]));
  });
  await chrome.storage.local.set({ translationHistoryUpdated: crypto.randomUUID() });
}

export function deleteHistory(id?: number): Promise<void> {
  return withHistory('readwrite', store =>
    requestToPromise(id === undefined ? store.clear() : store.delete(id)));
}
