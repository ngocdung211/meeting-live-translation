import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetVocabularyDbForTests } from '../src/shared/vocabulary-db';

async function startBackgroundWorker(initialSettings: Record<string, unknown> = {}) {
  vi.resetModules();
  const store: Record<string, unknown> = {
    mbt_gemma4_clean_v10: true,
    mbt_settings_v1: {
      geminiApiKey: 'AIzaTestSecretKeyShouldNeverExport',
      groqApiKey: 'gsk_TestSecretKeyShouldNeverExport',
      ...initialSettings
    }
  };
  const runtimeMessages: unknown[] = [];
  let onMessage!: (message: unknown, sender: object, reply: (res: unknown) => void) => void;

  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          Object.fromEntries([keys].flat().map((k) => [k, structuredClone(store[k])])),
        set: async (fields: Record<string, unknown>) => {
          Object.assign(store, structuredClone(fields));
        },
        remove: async (key: string) => {
          delete store[key];
        }
      },
      onChanged: { addListener: () => {} }
    },
    sidePanel: {
      setPanelBehavior: async () => {},
      open: vi.fn(async () => {})
    },
    tabs: {
      query: vi.fn(async () => []),
      sendMessage: vi.fn(async () => {})
    },
    runtime: {
      getURL: (p: string) => 'chrome-extension://test/' + p,
      onMessage: {
        addListener: (fn: typeof onMessage) => {
          onMessage = fn;
        }
      },
      sendMessage: vi.fn(async (message: unknown) => {
        runtimeMessages.push(message);
      })
    }
  });

  await import('../src/background/index');
  const send = (message: unknown, sender: object = {}) =>
    new Promise<Record<string, unknown>>((resolve) =>
      onMessage(message, sender, (res) => resolve(res as Record<string, unknown>))
    );
  return { send, store, runtimeMessages };
}

describe('Background vocabulary message handlers', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
  });

  afterEach(() => {
    resetVocabularyDbForTests();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('keeps known words across scripts and worker reloads independently of vocabulary', async () => {
    const first = await startBackgroundWorker();
    const list = { type: 'KNOWN_WORDS_LIST' };
    const mark = { type: 'KNOWN_WORD_SET', word: '銀行', known: true };
    const saved = await first.send({
      type: 'VOCABULARY_SAVE', item: { word: '銀行', meaning: 'bank', pinyin: 'yín háng' }
    });
    expect(saved.saved).toBe(true);
    expect(await first.send(list)).toMatchObject({ words: [] });
    expect(await first.send(mark)).toMatchObject({ words: ['银行'] });
    expect((await first.send({ type: 'VOCABULARY_REMOVE', id: (saved.item as { id: string }).id })).ok).toBe(true);
    const second = await startBackgroundWorker();
    Object.assign(second.store, first.store);
    expect(await second.send(list)).toMatchObject({ words: ['银行'] });
    expect(await second.send({ ...mark, word: '银行', known: false })).toMatchObject({ words: [] });
  });

  it('saves, checks, lists, removes, and persists VocabularyItems across worker restart while enforcing opt-in sourceUrl', async () => {
    const worker1 = await startBackgroundWorker({ vocabCaptureSourceUrl: false });

    // Even if a caller passes sourceUrl, background enforces vocabCaptureSourceUrl=false default
    const saveRes = await worker1.send({
      type: 'VOCABULARY_SAVE',
      item: {
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        pinyin: 'qián lì',
        hanViet: 'tiềm lực',
        meaning: 'tiềm năng',
        contextSentence: '這個市場很有潛力。',
        sourceUrl: 'https://zh.wikipedia.org/wiki/潛力'
      }
    });
    expect(saveRes.ok).toBe(true);
    expect(saveRes.saved).toBe(true);
    expect(saveRes.duplicate).toBe(false);
    expect((saveRes.item as Record<string, unknown>).sourceUrl).toBeUndefined();
    expect(worker1.runtimeMessages).toContainEqual({ type: 'VOCABULARY_UPDATED' });

    // Simulate service worker suspension + restart (new worker module load, same IndexedDB)
    resetVocabularyDbForTests();
    const worker2 = await startBackgroundWorker({ vocabCaptureSourceUrl: true });

    const listRes = await worker2.send({ type: 'VOCABULARY_LIST' });
    expect(listRes.ok).toBe(true);
    expect(listRes.items as Array<Record<string, unknown>>).toHaveLength(1);
    expect((listRes.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      word: '潛力',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng'
    });

    const checkRes = await worker2.send({
      type: 'VOCABULARY_CHECK',
      word: '潜力',
      pinyin: 'qián lì',
      meaning: 'tiềm năng'
    });
    expect(checkRes.ok).toBe(true);
    expect(checkRes.saved).toBe(true);

    // When vocabCaptureSourceUrl=true, sourceUrl is captured on new items
    const optedInSave = await worker2.send({
      type: 'VOCABULARY_SAVE',
      item: {
        word: '銀行',
        traditional: '銀行',
        simplified: '银行',
        pinyin: 'yín háng',
        hanViet: 'ngân hàng',
        meaning: 'ngân hàng',
        contextSentence: '我去銀行。',
        sourceUrl: 'https://news.pts.org.tw/article/1'
      }
    });
    expect((optedInSave.item as Record<string, unknown>).sourceUrl).toBe(
      'https://news.pts.org.tw/article/1'
    );

    const searchRes = await worker2.send({ type: 'VOCABULARY_LIST', query: 'ngân hàng' });
    expect((searchRes.items as Array<{ word: string }>).map((i) => i.word)).toEqual(['銀行']);

    const removeRes = await worker2.send({
      type: 'VOCABULARY_REMOVE',
      id: (optedInSave.item as { id: string }).id
    });
    expect(removeRes).toEqual({ ok: true, removed: true });
    expect(worker2.runtimeMessages).toContainEqual({ type: 'VOCABULARY_UPDATED' });
  });

  it('exports JSON/CSV without API credentials and safely imports with validation and deduplication', async () => {
    const worker = await startBackgroundWorker();

    await worker.send({
      type: 'VOCABULARY_SAVE',
      item: {
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        pinyin: 'qián lì',
        hanViet: 'tiềm lực',
        meaning: 'tiềm năng',
        contextSentence: 'Original sentence.'
      }
    });

    const jsonExport = await worker.send({ type: 'VOCABULARY_EXPORT', format: 'json' });
    expect(jsonExport.ok).toBe(true);
    expect(String(jsonExport.content)).not.toContain('AIzaTestSecretKeyShouldNeverExport');
    expect(String(jsonExport.content)).not.toContain('gsk_TestSecretKeyShouldNeverExport');
    expect(JSON.parse(String(jsonExport.content))).toMatchObject({
      schemaVersion: 1,
      itemCount: 1
    });

    const csvExport = await worker.send({ type: 'VOCABULARY_EXPORT', format: 'csv' });
    expect(csvExport.ok).toBe(true);
    expect(String(csvExport.content)).toContain('潛力');
    expect(String(csvExport.content)).not.toContain('AIzaTestSecretKeyShouldNeverExport');

    // Reject completely malformed import without corrupting existing items
    const badImport = await worker.send({
      type: 'VOCABULARY_IMPORT',
      format: 'json',
      content: '{invalid-json'
    });
    expect(badImport.ok).toBe(false);
    expect(((await worker.send({ type: 'VOCABULARY_LIST' })).items as unknown[])).toHaveLength(1);

    // Mixed valid + duplicate + malformed records
    const mixedImport = await worker.send({
      type: 'VOCABULARY_IMPORT',
      format: 'json',
      content: JSON.stringify({
        schemaVersion: 1,
        items: [
          {
            word: '潜力',
            pinyin: 'qián lì',
            meaning: 'tiềm năng',
            contextSentence: 'Must not overwrite'
          },
          {
            word: '學習',
            pinyin: 'xué xí',
            hanViet: 'học tập',
            meaning: 'học tập',
            contextSentence: '我們一起學習。'
          },
          {
            pinyin: 'invalid-no-word',
            meaning: 'bad'
          }
        ]
      })
    });
    expect(mixedImport.ok).toBe(true);
    expect(mixedImport.addedCount).toBe(1);
    expect(mixedImport.duplicateCount).toBe(1);
    expect(mixedImport.errorCount).toBe(1);

    const afterList = (await worker.send({ type: 'VOCABULARY_LIST' })).items as Array<{
      word: string;
      contextSentence: string;
    }>;
    expect(afterList).toHaveLength(2);
    expect(afterList.find((i) => i.word === '潛力')?.contextSentence).toBe('Original sentence.');
  });
});
