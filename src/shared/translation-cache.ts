import { requestToPromise, waitTransaction } from './idb';
import type { PageTranslationProvider, PageTranslationVocabItem } from './page-translation';

const CACHE_DB_NAME = 'mbt_translation_cache_v1';
const CACHE_DB_VERSION = 1;
const CACHE_STORE_NAME = 'translations';
export const DEFAULT_MAX_TRANSLATION_CACHE_ENTRIES = 200;

export interface CachedPageTranslation {
  key: string;
  sourceText: string;
  translatedText: string;
  vocab?: PageTranslationVocabItem[];
  nuance?: string;
  sourceLanguage: string;
  targetLanguage: string;
  provider: PageTranslationProvider;
  model?: string;
  includeStudy?: boolean;
  contextHash?: string;
  updatedAt: number;
}

export interface TranslationCacheLookup {
  sourceText: string;
  sourceLanguage: string;
  targetLanguage: string;
  provider: PageTranslationProvider;
  includeStudy?: boolean;
  contextHash?: string;
}

export interface TranslationCacheOptions {
  enabled?: boolean;
  maxEntries?: number;
  now?: number;
}

function buildCacheKey(lookup: TranslationCacheLookup): string {
  return JSON.stringify([
    lookup.provider,
    lookup.sourceLanguage,
    lookup.targetLanguage,
    lookup.sourceText,
    Boolean(lookup.includeStudy),
    lookup.contextHash || ''
  ]);
}

function getIndexedDbFactory(): IDBFactory | null {
  try {
    if (typeof indexedDB !== 'undefined') return indexedDB;
  } catch {
    // Ignore restricted environment access
  }
  return null;
}

function openTranslationCacheDb(): Promise<IDBDatabase | null> {
  const factory = getIndexedDbFactory();
  if (!factory) return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      const req = factory.open(CACHE_DB_NAME, CACHE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
          const store = db.createObjectStore(CACHE_STORE_NAME, { keyPath: 'key' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getCachedPageTranslation(
  lookup: TranslationCacheLookup,
  opts: TranslationCacheOptions = {}
): Promise<CachedPageTranslation | null> {
  if (!opts.enabled) return null;
  const db = await openTranslationCacheDb();
  if (!db) return null;

  try {
    const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
    const store = tx.objectStore(CACHE_STORE_NAME);
    const key = buildCacheKey(lookup);
    const record = (await requestToPromise(store.get(key))) as CachedPageTranslation | undefined;
    await waitTransaction(tx);
    return record ?? null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function setCachedPageTranslation(
  entry: Omit<CachedPageTranslation, 'key' | 'updatedAt'>,
  opts: TranslationCacheOptions = {}
): Promise<void> {
  if (!opts.enabled) return;
  const maxEntries = Math.max(1, opts.maxEntries ?? DEFAULT_MAX_TRANSLATION_CACHE_ENTRIES);
  const db = await openTranslationCacheDb();
  if (!db) return;

  try {
    const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(CACHE_STORE_NAME);
    const record: CachedPageTranslation = {
      ...entry,
      key: buildCacheKey(entry),
      updatedAt: opts.now ?? Date.now()
    };
    await requestToPromise(store.put(record));

    const total = await requestToPromise(store.count());
    if (total > maxEntries) {
      let toDelete = total - maxEntries;
      const index = store.index('updatedAt');
      await new Promise<void>((resolve, reject) => {
        const cursorReq = index.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || toDelete <= 0) {
            resolve();
            return;
          }
          cursor.delete();
          toDelete -= 1;
          cursor.continue();
        };
        cursorReq.onerror = () => reject(cursorReq.error ?? new Error('Cursor failed'));
      });
    }

    await waitTransaction(tx);
  } catch {
    // Cache writes are best-effort; never fail a translation on storage errors.
  } finally {
    db.close();
  }
}

export async function clearTranslationCache(): Promise<void> {
  const db = await openTranslationCacheDb();
  if (!db) return;

  try {
    const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
    await requestToPromise(tx.objectStore(CACHE_STORE_NAME).clear());
    await waitTransaction(tx);
  } catch {
    // Ignore cleanup errors
  } finally {
    db.close();
  }
}

export async function getTranslationCacheCount(): Promise<number> {
  const db = await openTranslationCacheDb();
  if (!db) return 0;

  try {
    const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
    const count = await requestToPromise(tx.objectStore(CACHE_STORE_NAME).count());
    await waitTransaction(tx);
    return count;
  } catch {
    return 0;
  } finally {
    db.close();
  }
}
