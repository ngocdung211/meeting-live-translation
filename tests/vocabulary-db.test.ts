import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildVocabularyDedupKey,
  normalizeVocabularyText
} from '../src/shared/vocabulary';
import {
  checkVocabularySaved,
  listVocabularyItems,
  removeVocabularyItem,
  resetVocabularyDbForTests,
  saveVocabularyItem,
  searchVocabularyItems
} from '../src/shared/vocabulary-db';

describe('Vocabulary IndexedDB persistence & deduplication', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
  });

  afterEach(() => {
    resetVocabularyDbForTests();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('persists VocabularyItems in versioned IndexedDB across worker suspension and browser restart', async () => {
    const saved = await saveVocabularyItem({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng; năng lực tiềm ẩn',
      contextSentence: '這是一個很有潛力的市場。',
      sourceUrl: 'https://news.pts.org.tw/article/1',
      createdAt: 1700000000000
    });

    expect(saved.duplicate).toBe(false);
    expect(saved.item).toMatchObject({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng; năng lực tiềm ẩn',
      contextSentence: '這是一個很有潛力的市場。',
      createdAt: 1700000000000
    });
    // sourceUrl capture must be off by default unless explicitly opted in
    expect(saved.item.sourceUrl).toBeUndefined();
    expect(typeof saved.item.id).toBe('string');
    expect(saved.item.id.length).toBeGreaterThan(0);

    // Simulate service worker suspension / module reload against the same IndexedDB instance
    resetVocabularyDbForTests();
    vi.resetModules();
    const dbMod = await import('../src/shared/vocabulary-db');
    const items = await dbMod.listVocabularyItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: saved.item.id,
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng; năng lực tiềm ẩn',
      contextSentence: '這是一個很有潛力的市場。'
    });
    expect(items[0].sourceUrl).toBeUndefined();
  });

  it('captures sanitized HTTP(S) sourceUrl only when captureSourceUrl is explicitly enabled', async () => {
    const optedIn = await saveVocabularyItem(
      {
        word: '銀行',
        traditional: '銀行',
        simplified: '银行',
        pinyin: 'yín háng',
        hanViet: 'ngân hàng',
        meaning: 'ngân hàng',
        contextSentence: '我去銀行辦事。',
        sourceUrl: 'https://user:pass@zh.wikipedia.org/wiki/銀行#section'
      },
      { captureSourceUrl: true }
    );
    expect(optedIn.item.sourceUrl).toBe('https://zh.wikipedia.org/wiki/%E9%8A%80%E8%A1%8C#section');

    const unsafeProto = await saveVocabularyItem(
      {
        word: '測試',
        pinyin: 'cè shì',
        meaning: 'kiểm thử',
        sourceUrl: 'chrome-extension://abc/sidepanel.html'
      },
      { captureSourceUrl: true }
    );
    expect(unsafeProto.item.sourceUrl).toBeUndefined();
  });

  it('deduplicates on normalized word + reading + sense without overwriting existing entries', async () => {
    const keyTrad = buildVocabularyDedupKey({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: '  Qián   lì ',
      meaning: 'Tiềm năng'
    });
    const keySimp = buildVocabularyDedupKey({
      word: '潜力',
      pinyin: 'qián lì',
      meaning: 'tiềm   năng'
    });
    expect(keyTrad).toBe(keySimp);
    expect(normalizeVocabularyText('  Tiềm   Năng ')).toBe('tiềm năng');

    const first = await saveVocabularyItem({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng',
      contextSentence: 'Original context sentence.',
      createdAt: 1000
    });
    expect(first.duplicate).toBe(false);

    // Second save with Simplified variant, extra whitespace, and different context must NOT overwrite
    const second = await saveVocabularyItem({
      word: '潜力',
      pinyin: ' Qián   lì ',
      hanViet: 'OTHER',
      meaning: 'Tiềm năng',
      contextSentence: 'New context that must not overwrite original.',
      createdAt: 2000
    });
    expect(second.duplicate).toBe(true);
    expect(second.item.id).toBe(first.item.id);
    expect(second.item.contextSentence).toBe('Original context sentence.');
    expect(second.item.hanViet).toBe('tiềm lực');

    // Different sense for same word + reading is stored as a distinct item
    const diffSense = await saveVocabularyItem({
      word: '潛力',
      pinyin: 'qián lì',
      meaning: 'nội lực tiềm tàng'
    });
    expect(diffSense.duplicate).toBe(false);

    const check = await checkVocabularySaved({
      word: '潜力',
      pinyin: 'qián lì',
      meaning: 'tiềm năng'
    });
    expect(check.saved).toBe(true);
    expect(check.item?.id).toBe(first.item.id);

    expect(await listVocabularyItems()).toHaveLength(2);
    expect(await removeVocabularyItem({ id: first.item.id })).toBe(true);
    expect(await removeVocabularyItem({ id: first.item.id })).toBe(false);
    expect(await listVocabularyItems()).toHaveLength(1);
  });

  it('searches saved items offline across headword, variants, pinyin, Hán Việt, meaning, and context', async () => {
    await saveVocabularyItem({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng phát triển',
      contextSentence: '這個市場很有潛力。',
      createdAt: 100
    });
    await saveVocabularyItem({
      word: '銀行',
      traditional: '銀行',
      simplified: '银行',
      pinyin: 'yín háng',
      hanViet: 'ngân hàng',
      meaning: 'ngân hàng thương mại',
      contextSentence: '我去銀行領錢。',
      createdAt: 200
    });

    expect((await searchVocabularyItems('潜力')).map((i) => i.word)).toEqual(['潛力']);
    expect((await searchVocabularyItems('tiềm lực')).map((i) => i.word)).toEqual(['潛力']);
    expect((await searchVocabularyItems('yin hang')).map((i) => i.word)).toEqual(['銀行']);
    expect((await searchVocabularyItems('領錢')).map((i) => i.word)).toEqual(['銀行']);
    expect((await searchVocabularyItems('thương mại')).map((i) => i.word)).toEqual(['銀行']);
    expect((await searchVocabularyItems('')).map((i) => i.word)).toEqual(['銀行', '潛力']);
  });
});
