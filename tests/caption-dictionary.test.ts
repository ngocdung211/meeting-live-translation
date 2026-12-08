import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { lookupCaptionDictionary } from '../src/background/caption-dictionary';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('chooses the first exact phrase containing the anchor and resolves both scripts offline', async () => {
  const fetchMock = vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz')));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });
  const phrase = await lookupCaptionDictionary('銀', ['在銀行上', '銀行']);
  expect(phrase?.word).toBe('銀行');
  expect(phrase?.readings[0]).toMatchObject({
    pinyin: 'yín háng',
    senses: [{ meaning: 'ngân hàng', pos: 'Danh từ' }]
  });
  expect((await lookupCaptionDictionary('银行'))?.traditional).toBe('銀行');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps independent readings and uses the single word for unknown phrases', async () => {
  const { lookupCaptionDictionary } = await import('../src/background/caption-dictionary');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });
  const result = await lookupCaptionDictionary('行', ['鱻龘爨']);
  expect(result?.word).toBe('行');
  expect(result?.readings.map(({ pinyin }) => pinyin)).toEqual(expect.arrayContaining(['xíng', 'háng']));
  expect(result?.readings.find(({ pinyin }) => pinyin === 'xíng')?.senses[0]).toMatchObject({
    meaning: 'được, ổn, chấp nhận được'
  });
  expect(await lookupCaptionDictionary('龘靐齾')).toBeUndefined();
});


it('keeps the numbered English senses separate in the optional Vietnamese translation', async () => {
  const { translateDictionarySenses } = await import('../src/background/caption-dictionary');
  const translate = vi.fn(async () => 'điện thoại\ncuộc gọi điện thoại\nsố điện thoại');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });
  expect(await translateDictionarySenses('電話', 'diàn huà', translate))
    .toEqual(['điện thoại', 'cuộc gọi điện thoại', 'số điện thoại']);
  expect(translate).toHaveBeenCalledWith('telephone\nphone call\nphone number');
  translate.mockResolvedValueOnce('chỉ một dòng');
  await expect(translateDictionarySenses('電話', 'diàn huà', translate)).rejects.toThrow();
});

it('keeps simplified aliases, variants and language provenance separate', async () => {
  const { lookupCaptionDictionary } = await import('../src/background/caption-dictionary');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  const island = await lookupCaptionDictionary('岛');
  expect(island?.traditional).toBe('島');
  expect(island?.readings[0].source).toBe('wiktionary');
  expect(island?.readings[0].english).toContain('island');
  expect(island?.readings[0].senses.some(({ meaning }) => meaning === 'island')).toBe(false);

  const spade = await lookupCaptionDictionary('铲');
  expect(spade?.readings.every((reading) => reading.source === 'cedict')).toBe(true);
  expect((await lookupCaptionDictionary('什麼'))?.readings.map(({ pinyin }) => pinyin)).toContain('shén me');
});

it('formats compact 1-3 word glosses within max character budget', async () => {
  const { formatShortGloss } = await import('../src/shared/inline-gloss');
  expect(formatShortGloss('to breathe (deeply)')).toBe('breathe');
  expect(formatShortGloss('Thảo luận, bàn bạc; trao đổi')).toBe('Thảo luận');
  expect(formatShortGloss('người phụ trách công việc')).toBe('người phụ…');
  expect(formatShortGloss('product (manufactured or developed)')).toBe('product');
});

it('resolves offline Vietnamese short glosses, batches machine translation, and falls back to CC-CEDICT English', async () => {
  const { lookupShortGlosses, clearShortGlossCache } = await import('../src/background/caption-dictionary');
  clearShortGlossCache();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  const translateBatch = vi.fn(async (words: string[]) => words.map((w) => (w === '呼吸' ? 'hô hấp' : w)));

  // 討論 has offline Vietnamese Wiktionary meaning -> 0 batch calls for it
  const offlineOnly = await lookupShortGlosses([{ word: '討論', pinyin: 'tǎo lùn' }], 'vi', translateBatch);
  expect(offlineOnly['討論|tǎo lùn']).toBe('Thảo luận');
  expect(translateBatch).not.toHaveBeenCalled();

  // 呼吸 only has English CC-CEDICT -> translated once via batch and then cached
  const mixed = await lookupShortGlosses(
    [
      { word: '討論', pinyin: 'tǎo lùn' },
      { word: '呼吸', pinyin: 'hū xī' }
    ],
    'vi',
    translateBatch
  );
  expect(mixed['討論|tǎo lùn']).toBe('Thảo luận');
  expect(mixed['呼吸|hū xī']).toBe('hô hấp');
  expect(translateBatch).toHaveBeenCalledTimes(1);
  expect(translateBatch).toHaveBeenCalledWith(['呼吸'], 'vi');

  // Cached hit avoids another batch call
  const cached = await lookupShortGlosses([{ word: '呼吸', pinyin: 'hū xī' }], 'vi', translateBatch);
  expect(cached['呼吸|hū xī']).toBe('hô hấp');
  expect(translateBatch).toHaveBeenCalledTimes(1);

  // If batch translation fails for an uncached CC-CEDICT word, gracefully falls back to English gloss
  clearShortGlossCache();
  const failingBatch = vi.fn(async () => { throw new Error('429'); });
  const fallback = await lookupShortGlosses([{ word: '呼吸', pinyin: 'hū xī' }], 'vi', failingBatch);
  expect(fallback['呼吸|hū xī']).toBe('breathe');
});

it('auto-localizes CC-CEDICT dictionary entries to Vietnamese with caching and offline fallback', async () => {
  const {
    lookupCaptionDictionary,
    localizeDictionaryEntry,
    clearTranslatedSensesCache
  } = await import('../src/background/caption-dictionary');
  clearTranslatedSensesCache();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  const phone = (await lookupCaptionDictionary('電話'))!;
  const translate = vi.fn(async () => 'điện thoại\ncuộc gọi điện thoại\nsố điện thoại');

  const localized = await localizeDictionaryEntry(phone, 'vi', translate);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(translate).toHaveBeenCalledWith('telephone\nphone call\nphone number', 'en');
  expect(localized.readings[0]).toMatchObject({
    pinyin: 'diàn huà',
    source: 'machine',
    senses: [
      { meaning: 'điện thoại' },
      { meaning: 'cuộc gọi điện thoại' },
      { meaning: 'số điện thoại' }
    ],
    english: ['telephone', 'phone call', 'phone number']
  });
  // Original entry was not mutated
  expect(phone.readings[0].source).toBe('cedict');

  // Repeat lookup uses cache without calling translate again
  const cached = await localizeDictionaryEntry(phone, 'vi', translate);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(cached.readings[0].source).toBe('machine');

  // Skips translation when targetLang is English or reading already has Vietnamese (Wiktionary)
  await localizeDictionaryEntry(phone, 'en', translate);
  const discuss = (await lookupCaptionDictionary('討論'))!;
  await localizeDictionaryEntry(discuss, 'vi', translate);
  expect(translate).toHaveBeenCalledTimes(1);

  // Falls back to direct Chinese translation when English batch mismatches line count
  clearTranslatedSensesCache();
  const fallbackTranslate = vi.fn(async (_text: string, sourceLang: 'en' | 'zh-TW') =>
    sourceLang === 'en' ? 'chỉ một dòng' : 'điện thoại bàn'
  );
  const direct = await localizeDictionaryEntry(phone, 'vi', fallbackTranslate);
  expect(direct.readings[0]).toMatchObject({
    source: 'machine',
    senses: [{ meaning: 'điện thoại bàn' }]
  });

  // Keeps offline CC-CEDICT English reading if both fail
  clearTranslatedSensesCache();
  const offline = await localizeDictionaryEntry(phone, 'vi', async () => { throw new Error('offline'); });
  expect(offline.readings[0].source).toBe('cedict');
  expect(offline.readings[0].senses[0].meaning).toBe('telephone');
});
