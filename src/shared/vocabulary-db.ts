import type { SaveVocabularyInput, VocabularyItem } from './types';
import {
  buildVocabularyDedupKey,
  createVocabularyItemRecord,
  matchesVocabularyQuery
} from './vocabulary';

export const VOCABULARY_DB_NAME = 'mbt_vocabulary_db';
export const VOCABULARY_DB_VERSION = 1;
export const VOCABULARY_STORE_NAME = 'vocabulary';

let dbPromise: Promise<IDBDatabase> | null = null;

export function resetVocabularyDbForTests(): void {
  if (dbPromise) {
    dbPromise.then((db) => db.close()).catch(() => {});
  }
  dbPromise = null;
}

function getIndexedDbFactory(): IDBFactory {
  if (typeof indexedDB === 'undefined') {
    throw new Error('IndexedDB is unavailable in this context');
  }
  return indexedDB;
}

function openVocabularyDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const idb = getIndexedDbFactory();
    const request = idb.open(VOCABULARY_DB_NAME, VOCABULARY_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.objectStoreNames.contains(VOCABULARY_STORE_NAME)
        ? request.transaction!.objectStore(VOCABULARY_STORE_NAME)
        : db.createObjectStore(VOCABULARY_STORE_NAME, { keyPath: 'id' });

      if (!store.indexNames.contains('dedupKey')) {
        store.createIndex('dedupKey', 'dedupKey', { unique: true });
      }
      if (!store.indexNames.contains('createdAt')) {
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('Failed to open vocabulary IndexedDB'));
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('Vocabulary IndexedDB upgrade blocked'));
    };
  });

  return dbPromise;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

async function withVocabularyStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore, tx: IDBTransaction) => Promise<T>
): Promise<T> {
  let db = await openVocabularyDb();
  let tx: IDBTransaction;
  try {
    tx = db.transaction(VOCABULARY_STORE_NAME, mode);
  } catch {
    // Reopen cleanly if the cached database handle was closed during worker suspension.
    dbPromise = null;
    db = await openVocabularyDb();
    tx = db.transaction(VOCABULARY_STORE_NAME, mode);
  }

  const completion = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });

  const store = tx.objectStore(VOCABULARY_STORE_NAME);
  try {
    const result = await fn(store, tx);
    await completion;
    return result;
  } catch (err) {
    try {
      tx.abort();
    } catch {
      // Transaction may already be finished/aborted
    }
    await completion.catch(() => {});
    throw err;
  }
}

function sortVocabularyItems(items: VocabularyItem[]): VocabularyItem[] {
  return [...items].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

export async function listVocabularyItems(): Promise<VocabularyItem[]> {
  return withVocabularyStore('readonly', async (store) => {
    const raw = (await requestToPromise(store.getAll())) as VocabularyItem[];
    return sortVocabularyItems(raw || []);
  });
}

export async function searchVocabularyItems(query: string): Promise<VocabularyItem[]> {
  const all = await listVocabularyItems();
  if (!query.trim()) return all;
  return all.filter((item) => matchesVocabularyQuery(item, query));
}

export async function checkVocabularySaved(
  input: Pick<SaveVocabularyInput, 'word' | 'traditional' | 'simplified' | 'pinyin' | 'meaning'>
): Promise<{ saved: boolean; item?: VocabularyItem }> {
  const dedupKey = buildVocabularyDedupKey(input);
  return withVocabularyStore('readonly', async (store) => {
    const idx = store.index('dedupKey');
    const existing = (await requestToPromise(idx.get(dedupKey))) as VocabularyItem | undefined;
    return existing ? { saved: true, item: existing } : { saved: false };
  });
}

export async function saveVocabularyItem(
  input: SaveVocabularyInput,
  options: { captureSourceUrl?: boolean } = {}
): Promise<{ item: VocabularyItem; duplicate: boolean }> {
  const record = createVocabularyItemRecord(input, {
    captureSourceUrl: options.captureSourceUrl === true
  });

  return withVocabularyStore('readwrite', async (store) => {
    const idx = store.index('dedupKey');
    const existing = (await requestToPromise(idx.get(record.dedupKey))) as VocabularyItem | undefined;
    if (existing) {
      return { item: existing, duplicate: true };
    }
    await requestToPromise(store.add(record));
    return { item: record, duplicate: false };
  });
}

export async function removeVocabularyItem(target: {
  id?: string;
  dedupKey?: string;
  word?: string;
  traditional?: string;
  simplified?: string;
  pinyin?: string;
  meaning?: string;
}): Promise<boolean> {
  return withVocabularyStore('readwrite', async (store) => {
    let targetId = target.id?.trim();
    if (!targetId) {
      const key =
        target.dedupKey ||
        (target.word
          ? buildVocabularyDedupKey({
              word: target.word,
              traditional: target.traditional,
              simplified: target.simplified,
              pinyin: target.pinyin,
              meaning: target.meaning
            })
          : '');
      if (!key) return false;
      const found = (await requestToPromise(store.index('dedupKey').get(key))) as
        | VocabularyItem
        | undefined;
      if (!found) return false;
      targetId = found.id;
    } else {
      const existing = (await requestToPromise(store.get(targetId))) as VocabularyItem | undefined;
      if (!existing) return false;
    }

    await requestToPromise(store.delete(targetId));
    return true;
  });
}

export async function importVocabularyItems(
  inputs: SaveVocabularyInput[]
): Promise<{ added: VocabularyItem[]; duplicateCount: number }> {
  if (inputs.length === 0) {
    return { added: [], duplicateCount: 0 };
  }

  return withVocabularyStore('readwrite', async (store) => {
    const idx = store.index('dedupKey');
    const seenKeys = new Set<string>();
    const added: VocabularyItem[] = [];
    let duplicateCount = 0;

    for (const input of inputs) {
      const record = createVocabularyItemRecord(input, { allowExistingSourceUrl: true });
      if (seenKeys.has(record.dedupKey)) {
        duplicateCount += 1;
        continue;
      }
      const existing = (await requestToPromise(idx.get(record.dedupKey))) as
        | VocabularyItem
        | undefined;
      if (existing) {
        seenKeys.add(record.dedupKey);
        duplicateCount += 1;
        continue;
      }
      seenKeys.add(record.dedupKey);
      await requestToPromise(store.add(record));
      added.push(record);
    }

    return { added, duplicateCount };
  });
}
