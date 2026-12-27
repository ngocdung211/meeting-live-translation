import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/types';
import {
  clearTranslationCache,
  getCachedPageTranslation,
  getTranslationCacheCount,
  setCachedPageTranslation
} from '../src/shared/translation-cache';

afterEach(async () => {
  await clearTranslationCache();
});

describe('Bounded IndexedDB TranslationCache (off by default & clearable)', () => {
  it('defaults pageTranslationCacheEnabled to false in DEFAULT_SETTINGS', () => {
    expect(DEFAULT_SETTINGS.pageTranslationCacheEnabled).toBe(false);
  });

  it('does not read or write IndexedDB when cache is disabled', async () => {
    await setCachedPageTranslation(
      {
        sourceText: '今天天氣很好',
        translatedText: 'Hôm nay thời tiết rất đẹp',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi',
        provider: 'local_translator'
      },
      { enabled: false }
    );

    expect(await getTranslationCacheCount()).toBe(0);
    const hit = await getCachedPageTranslation(
      {
        sourceText: '今天天氣很好',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi',
        provider: 'local_translator'
      },
      { enabled: false }
    );
    expect(hit).toBeNull();
  });

  it('persists entries, evicts oldest entries past maxEntries bound, and clears cleanly', async () => {
    await setCachedPageTranslation(
      {
        sourceText: '第一句',
        translatedText: 'Câu 1',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi',
        provider: 'local_translator'
      },
      { enabled: true, maxEntries: 2, now: 100 }
    );
    await setCachedPageTranslation(
      {
        sourceText: '第二句',
        translatedText: 'Câu 2',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi',
        provider: 'local_translator'
      },
      { enabled: true, maxEntries: 2, now: 200 }
    );
    await setCachedPageTranslation(
      {
        sourceText: '第三句',
        translatedText: 'Câu 3',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi',
        provider: 'gemini',
        model: 'gemma-4-31b-it'
      },
      { enabled: true, maxEntries: 2, now: 300 }
    );

    expect(await getTranslationCacheCount()).toBe(2);

    // Oldest ('第一句') should be evicted
    const evicted = await getCachedPageTranslation(
      {
        sourceText: '第一句',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi',
        provider: 'local_translator'
      },
      { enabled: true }
    );
    expect(evicted).toBeNull();

    const hit2 = await getCachedPageTranslation(
      {
        sourceText: '第二句',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi',
        provider: 'local_translator'
      },
      { enabled: true }
    );
    expect(hit2?.translatedText).toBe('Câu 2');
    expect(hit2?.provider).toBe('local_translator');

    const hit3 = await getCachedPageTranslation(
      {
        sourceText: '第三句',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi',
        provider: 'gemini'
      },
      { enabled: true }
    );
    expect(hit3?.translatedText).toBe('Câu 3');
    expect(hit3?.model).toBe('gemma-4-31b-it');

    await clearTranslationCache();
    expect(await getTranslationCacheCount()).toBe(0);
  });

  it('keys cache entries by includeStudy and contextHash and stores/restores vocab and nuance', async () => {
    const vocab = [{ word: '雞腿', pinyin: 'jītuǐ', meaning: 'đùi gà' }];
    await setCachedPageTranslation(
      {
        sourceText: '你是用雞腿換來的駕照嗎？',
        translatedText: 'Bạn đổi đùi gà lấy bằng lái à?',
        vocab,
        nuance: 'Mỉa mai kỹ năng lái xe.',
        sourceLanguage: 'zh-TW',
        targetLanguage: 'vi',
        provider: 'gemini',
        model: 'gemini-3.1-flash-lite',
        includeStudy: true,
        contextHash: 'abcd1234'
      },
      { enabled: true }
    );

    const hit = await getCachedPageTranslation(
      {
        sourceText: '你是用雞腿換來的駕照嗎？',
        sourceLanguage: 'zh-TW',
        targetLanguage: 'vi',
        provider: 'gemini',
        includeStudy: true,
        contextHash: 'abcd1234'
      },
      { enabled: true }
    );
    expect(hit).toMatchObject({
      translatedText: 'Bạn đổi đùi gà lấy bằng lái à?',
      vocab,
      nuance: 'Mỉa mai kỹ năng lái xe.'
    });

    const wrongStudy = await getCachedPageTranslation(
      {
        sourceText: '你是用雞腿換來的駕照嗎？',
        sourceLanguage: 'zh-TW',
        targetLanguage: 'vi',
        provider: 'gemini',
        includeStudy: false,
        contextHash: 'abcd1234'
      },
      { enabled: true }
    );
    expect(wrongStudy).toBeNull();

    const wrongCtx = await getCachedPageTranslation(
      {
        sourceText: '你是用雞腿換來的駕照嗎？',
        sourceLanguage: 'zh-TW',
        targetLanguage: 'vi',
        provider: 'gemini',
        includeStudy: true,
        contextHash: '00000000'
      },
      { enabled: true }
    );
    expect(wrongCtx).toBeNull();
  });
});
