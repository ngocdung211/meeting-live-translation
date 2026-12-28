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
  expect((await lookupCaptionDictionary('外勞'))?.readings[0].senses.map(s => s.meaning)).toEqual([
    'viết tắt của 外籍勞工 (外籍劳工) — wài jí láo gōng', 'lao động nước ngoài'
  ]);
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
  const translate = vi.fn(async () => 'tuyến phòng thủ thứ hai\nvị trí hỗ trợ\nhạng hai');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });
  expect(await translateDictionarySenses('二線', 'èr xiàn', translate))
    .toEqual(['tuyến phòng thủ thứ hai', 'vị trí hỗ trợ', 'hạng hai']);
  expect(translate).toHaveBeenCalledWith('second line of defense\nsecondary or supporting position\n(attributive) second-tier');
  translate.mockResolvedValueOnce('chỉ một dòng');
  await expect(translateDictionarySenses('二線', 'èr xiàn', translate)).rejects.toThrow();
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

  const secondLine = await lookupCaptionDictionary('二线');
  expect(secondLine?.readings.every((reading) => reading.source === 'cedict')).toBe(true);
  expect((await lookupCaptionDictionary('什麼'))?.readings.map(({ pinyin }) => pinyin)).toContain('shén me');

  // CVDICT entries resolve offline Vietnamese for both Traditional and Simplified without machine translation
  const qianliTrad = await lookupCaptionDictionary('潛力');
  const qianliSimp = await lookupCaptionDictionary('潜力');
  expect(qianliTrad?.traditional).toBe('潛力');
  expect(qianliTrad?.simplified).toBe('潜力');
  expect(qianliTrad?.readings[0].source).toBe('cvdict');
  expect(qianliTrad?.readings[0].senses.map((s) => s.meaning)).toEqual([
    'tiềm năng; năng lực tiềm ẩn'
  ]);
  expect(qianliSimp?.readings[0].senses).toEqual(qianliTrad?.readings[0].senses);

  const xingzou = await lookupCaptionDictionary('行走');
  expect(xingzou?.readings[0]).toMatchObject({
    pinyin: 'xíng zǒu',
    source: 'cvdict',
    senses: [{ meaning: 'đi bộ' }]
  });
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

  const translateBatch = vi.fn(async (words: string[]) => words.map((w) => (w === '春風' ? 'gió xuân' : w)));

  // 討論 (Wiktionary) and 呼吸 (CVDICT) have offline Vietnamese meanings -> 0 batch calls
  const offlineOnly = await lookupShortGlosses(
    [
      { word: '討論', pinyin: 'tǎo lùn' },
      { word: '呼吸', pinyin: 'hū xī' }
    ],
    'vi',
    translateBatch
  );
  expect(offlineOnly['討論|tǎo lùn']).toBe('Thảo luận');
  expect(offlineOnly['呼吸|hū xī']).toBe('thở');
  expect(translateBatch).not.toHaveBeenCalled();

  // 春風 only has English CC-CEDICT -> translated once via batch and then cached
  const mixed = await lookupShortGlosses(
    [
      { word: '討論', pinyin: 'tǎo lùn' },
      { word: '春風', pinyin: 'chūn fēng' }
    ],
    'vi',
    translateBatch
  );
  expect(mixed['討論|tǎo lùn']).toBe('Thảo luận');
  expect(mixed['春風|chūn fēng']).toBe('gió xuân');
  expect(translateBatch).toHaveBeenCalledTimes(1);
  expect(translateBatch).toHaveBeenCalledWith(['春風'], 'vi');

  // Cached hit avoids another batch call
  const cached = await lookupShortGlosses([{ word: '春風', pinyin: 'chūn fēng' }], 'vi', translateBatch);
  expect(cached['春風|chūn fēng']).toBe('gió xuân');
  expect(translateBatch).toHaveBeenCalledTimes(1);

  // If batch translation fails for an uncached CC-CEDICT word, gracefully falls back to English gloss
  clearShortGlossCache();
  const failingBatch = vi.fn(async () => { throw new Error('429'); });
  const fallback = await lookupShortGlosses([{ word: '春風', pinyin: 'chūn fēng' }], 'vi', failingBatch);
  expect(fallback['春風|chūn fēng']).toBe('spring…');
});

it('resolves offline English short glosses without network calls and translates non-vi/non-en targets', async () => {
  const { lookupShortGlosses, clearShortGlossCache } = await import('../src/background/caption-dictionary');
  clearShortGlossCache();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  const translateBatch = vi.fn(async (words: string[], lang: string) =>
    words.map((w) => `${lang}:${w}`)
  );

  // English target resolves CC-CEDICT / Wiktionary / CVDICT English definitions offline with 0 batch calls
  const enGlosses = await lookupShortGlosses(
    [
      { word: '討論', pinyin: 'tǎo lùn' },
      { word: '呼吸', pinyin: 'hū xī' },
      { word: '春風', pinyin: 'chūn fēng' }
    ],
    'en',
    translateBatch
  );
  expect(enGlosses['討論|tǎo lùn']).toMatch(/discuss/i);
  expect(enGlosses['呼吸|hū xī']).toMatch(/breathe/i);
  expect(enGlosses['春風|chūn fēng']).toBe('spring…');
  expect(translateBatch).not.toHaveBeenCalled();

  // Non-vi/non-en target translates even words with offline Vietnamese meanings, and caches per targetLang
  const jaGlosses = await lookupShortGlosses(
    [
      { word: '討論', pinyin: 'tǎo lùn' },
      { word: '呼吸', pinyin: 'hū xī' }
    ],
    'ja',
    translateBatch
  );
  expect(jaGlosses['討論|tǎo lùn']).toBe('ja:討論');
  expect(jaGlosses['呼吸|hū xī']).toBe('ja:呼吸');
  expect(translateBatch).toHaveBeenCalledTimes(1);
  expect(translateBatch).toHaveBeenCalledWith(['討論', '呼吸'], 'ja');

  // If batch translation fails for non-vi/non-en, falls back to English gloss (never Vietnamese!)
  clearShortGlossCache();
  const jaFallback = await lookupShortGlosses(
    [{ word: '呼吸', pinyin: 'hū xī' }],
    'ja',
    async () => {
      throw new Error('offline');
    }
  );
  expect(jaFallback['呼吸|hū xī']).toMatch(/breathe/i);
  expect(jaFallback['呼吸|hū xī']).not.toMatch(/thở/i);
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

  const secondLine = (await lookupCaptionDictionary('二線'))!;
  const translate = vi.fn(async () => 'tuyến phòng thủ thứ hai\nvị trí hỗ trợ\nhạng hai');

  const localized = await localizeDictionaryEntry(secondLine, 'vi', translate);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(translate).toHaveBeenCalledWith(
    'second line of defense\nsecondary or supporting position\n(attributive) second-tier',
    'en'
  );
  expect(localized.readings[0]).toMatchObject({
    pinyin: 'èr xiàn',
    source: 'machine',
    senses: [
      { meaning: 'tuyến phòng thủ thứ hai' },
      { meaning: 'vị trí hỗ trợ' },
      { meaning: 'hạng hai' }
    ],
    english: ['second line of defense', 'secondary or supporting position', '(attributive) second-tier']
  });
  // Original entry was not mutated
  expect(secondLine.readings[0].source).toBe('cedict');

  // Repeat lookup uses cache without calling translate again
  const cached = await localizeDictionaryEntry(secondLine, 'vi', translate);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(cached.readings[0].source).toBe('machine');

  // Skips translation when targetLang is English or reading already has offline Vietnamese (Wiktionary / CVDICT)
  await localizeDictionaryEntry(secondLine, 'en', translate);
  const discuss = (await lookupCaptionDictionary('討論'))!;
  const phone = (await lookupCaptionDictionary('電話'))!;
  await localizeDictionaryEntry(discuss, 'vi', translate);
  await localizeDictionaryEntry(phone, 'vi', translate);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(phone.readings[0].source).toBe('cvdict');

  // Falls back to direct Chinese translation when English batch mismatches line count
  clearTranslatedSensesCache();
  const fallbackTranslate = vi.fn(async (_text: string, sourceLang: 'en' | 'zh-TW') =>
    sourceLang === 'en' ? 'chỉ một dòng' : 'tuyến hai'
  );
  const direct = await localizeDictionaryEntry(secondLine, 'vi', fallbackTranslate);
  expect(direct.readings[0]).toMatchObject({
    source: 'machine',
    senses: [{ meaning: 'tuyến hai' }]
  });

  // Keeps offline CC-CEDICT English reading if both fail
  clearTranslatedSensesCache();
  const offline = await localizeDictionaryEntry(secondLine, 'vi', async () => { throw new Error('offline'); });
  expect(offline.readings[0].source).toBe('cedict');
  expect(offline.readings[0].senses[0].meaning).toBe('second line of defense');
});

it('promotes offline CC-CEDICT English definitions as primary senses when targetLang starts with en', async () => {
  const { lookupCaptionDictionary, localizeDictionaryEntry } = await import(
    '../src/background/caption-dictionary'
  );
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  const translate = vi.fn(async () => 'should not be called');
  const bank = (await lookupCaptionDictionary('銀行'))!;
  const discuss = (await lookupCaptionDictionary('討論'))!;
  const phone = (await lookupCaptionDictionary('電話'))!;

  const bankEn = await localizeDictionaryEntry(bank, 'en', translate);
  expect(bankEn.readings[0].source).toBe('cedict');
  expect(bankEn.readings[0].senses.map((s) => s.meaning)).toContain('bank');
  expect(bankEn.readings[0].senses.map((s) => s.meaning)).not.toContain('ngân hàng');
  expect(bankEn.readings[0].english).toBeUndefined();
  // Original entry stays intact for Vietnamese target lookups
  expect(bank.readings[0].source).toBe('editorial');
  expect(bank.readings[0].senses[0].meaning).toBe('ngân hàng');

  const discussEn = await localizeDictionaryEntry(discuss, 'en-US', translate);
  expect(discussEn.readings[0].source).toBe('cedict');
  expect(discussEn.readings[0].senses.some((s) => /discuss|talk over/i.test(s.meaning))).toBe(true);
  expect(discussEn.readings[0].senses.some((s) => s.meaning.startsWith('CL:'))).toBe(false);

  const phoneEn = await localizeDictionaryEntry(phone, 'en', translate);
  expect(phoneEn.readings[0].source).toBe('cedict');
  expect(phoneEn.readings[0].senses.some((s) => /telephone/i.test(s.meaning))).toBe(true);
  expect(phoneEn.readings[0].senses.some((s) => /điện thoại/i.test(s.meaning))).toBe(false);

  expect(translate).not.toHaveBeenCalled();
});

it('machine-translates English senses for non-vi/non-en targets, falls back to English offline, and localizes Hán Việt labels by uiLocale', async () => {
  const {
    lookupCaptionDictionary,
    lookupDictionarySpan,
    lookupDictionaryDetails,
    localizeDictionaryEntry,
    translateDictionarySenses,
    clearTranslatedSensesCache
  } = await import('../src/background/caption-dictionary');
  clearTranslatedSensesCache();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  // Non-vi/non-en target translates even cvdict/editorial/wiktionary readings from English
  const phone = (await lookupCaptionDictionary('電話', [], 'en'))!;
  expect(phone.hanViet?.label).toBe('Hán Việt (character-derived)');
  const phoneVi = (await lookupCaptionDictionary('電話', [], 'vi'))!;
  expect(phoneVi.hanViet?.label).toBe('Hán Việt (ghép theo chữ)');

  const spanEn = await lookupDictionarySpan('每天行走', 2, 'en');
  expect(spanEn?.entry?.hanViet?.label).toBe('Hán Việt (character-derived)');
  const detailsEn = await lookupDictionaryDetails('潛力', 'en');
  expect(detailsEn.entry?.hanViet?.label).toBe('Hán Việt (character-derived)');

  const translate = vi.fn(async (text: string, sourceLang: 'en' | 'zh-TW') => {
    expect(sourceLang).toBe('en');
    return text.split('\n').map((line) => `ja:${line}`).join('\n');
  });

  const phoneJa = await localizeDictionaryEntry(phone, 'ja', translate);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(phoneJa.readings[0].source).toBe('machine');
  expect(phoneJa.readings[0].senses[0].meaning).toMatch(/^ja:/);
  expect(phoneJa.readings[0].senses[0].meaning).not.toContain('điện thoại');
  expect(phoneJa.readings[0].english?.some((d) => /telephone/i.test(d))).toBe(true);

  // Offline fallback for non-vi/non-en keeps English (never Vietnamese!)
  clearTranslatedSensesCache();
  const phoneJaOffline = await localizeDictionaryEntry(phone, 'ja', async () => {
    throw new Error('offline');
  });
  expect(phoneJaOffline.readings[0].source).toBe('cedict');
  expect(phoneJaOffline.readings[0].senses.some((s) => /telephone/i.test(s.meaning))).toBe(true);
  expect(phoneJaOffline.readings[0].senses.some((s) => /điện thoại/i.test(s.meaning))).toBe(false);

  // On-demand translateDictionarySenses also works for readings whose raw source is cvdict/wiktionary/editorial
  const onDemand = vi.fn(async (text: string) =>
    text.split('\n').map((line) => `ja:${line}`).join('\n')
  );
  const translatedPhone = await translateDictionarySenses('電話', 'diàn huà', onDemand);
  expect(onDemand).toHaveBeenCalledTimes(1);
  expect(translatedPhone[0]).toMatch(/^ja:/);
});

it('unifies CC-CEDICT English conversion and formats cross-references consistently', async () => {
  const { lookupCaptionDictionary } = await import('../src/background/caption-dictionary');
  const { localizeEntryForDisplay, toEnglishReading } = await import('../src/shared/dictionary-types');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  const synthetic = {
    word: '測試',
    traditional: '測試',
    simplified: '测试',
    readings: [
      {
        pinyin: 'cè shì',
        source: 'editorial' as const,
        senses: [{ meaning: 'kiểm thử' }],
        english: ['CL:個|个[ge4]', 'see 傳統|传统[chuan2 tong3]']
      }
    ]
  };
  const formatted = toEnglishReading(synthetic.readings[0], (m) => m.replace('傳統|传统[chuan2 tong3]', '傳統 (传统) — chuán tǒng'));
  expect(formatted.source).toBe('cedict');
  expect(formatted.senses).toEqual([{ meaning: 'see 傳統 (传统) — chuán tǒng' }]);

  const localized = localizeEntryForDisplay(synthetic, 'en', {
    formatMeaning: (m) => m.replace('傳統|传统[chuan2 tong3]', '傳統 (传统) — chuán tǒng')
  });
  expect(localized.readings[0].senses).toEqual([{ meaning: 'see 傳統 (传统) — chuán tǒng' }]);

  // Real dictionary entries with reading.english must not expose raw trad|simp[num] cross-refs
  const rawRefRe = /\p{Script=Han}+\|\p{Script=Han}+\[[a-zA-ZüÜ:0-5 ]+\]/u;
  const candidates = ['學習', '討論', '電話', '銀行', '潛力', '二線'];
  for (const word of candidates) {
    const entry = await lookupCaptionDictionary(word);
    for (const reading of entry?.readings ?? []) {
      for (const def of reading.english ?? []) {
        expect(def, `${word} english cross-ref`).not.toMatch(rawRefRe);
      }
    }
  }
});

it('resolves longest anchor-spanning match, mixed-script boundaries, homographs, and single-char fallback', async () => {
  const { lookupCaptionDictionary, lookupDictionarySpan } = await import('../src/background/caption-dictionary');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  // Unsorted candidates still pick the longest exact match
  const unordered = await lookupCaptionDictionary('行', ['行', '銀行', '在銀行ATM']);
  expect(unordered?.word).toBe('銀行');
  expect(unordered?.alternatives).toEqual(['行']);

  // Context-sensitive readings across 銀行/银行 and 行走
  const bankTrad = await lookupDictionarySpan('我在台灣銀行ATM取款', 4); // anchor on 銀
  expect(bankTrad?.matchedWord).toBe('銀行');
  expect(bankTrad?.entry?.traditional).toBe('銀行');
  expect(bankTrad?.entry?.simplified).toBe('银行');
  expect(bankTrad?.entry?.readings[0].pinyin).toBe('yín háng');
  expect(bankTrad?.alternatives).toContain('銀');

  const bankSimp = await lookupDictionarySpan('我在台湾银行ATM取款', 5); // anchor on 行 inside 银行
  expect(bankSimp?.matchedWord).toBe('银行');
  expect(bankSimp?.entry?.traditional).toBe('銀行');
  expect(bankSimp?.entry?.readings[0].pinyin).toBe('yín háng');
  expect(bankSimp?.alternatives).toContain('行');

  const walk = await lookupDictionarySpan('每天行走10000步', 2); // anchor on 行 inside 行走
  expect(walk?.matchedWord).toBe('行走');
  expect(walk?.entry?.readings[0].pinyin).toBe('xíng zǒu');
  expect(walk?.entry?.readings[0].senses[0].meaning).toBe('đi bộ');
  expect(walk?.alternatives).toContain('行');

  // Mixed-script boundary: Latin/digits never fuse into Chinese lookup span
  const potential = await lookupDictionarySpan('這潛力potential', 1); // anchor on 潛
  expect(potential?.matchedWord).toBe('潛力');
  expect(potential?.entry?.readings[0].senses[0].meaning).toBe('tiềm năng; năng lực tiềm ẩn');

  const potentialSimp = await lookupDictionarySpan('这潜力potential', 2); // anchor on 力
  expect(potentialSimp?.matchedWord).toBe('潜力');
  expect(potentialSimp?.entry?.traditional).toBe('潛力');

  // Single-character fallback when no multi-char entry spans anchor
  const singleFallback = await lookupDictionarySpan('鱻銀行', 0); // anchor on 鱻
  expect(singleFallback?.matchedWord).toBe('鱻');
  expect(singleFallback?.entry?.word).toBe('鱻');

  // Homograph preservation on standalone 行
  const singleXing = await lookupDictionarySpan('這行嗎', 1);
  expect(singleXing?.matchedWord).toBe('行');
  expect(singleXing?.entry?.readings.map((r) => r.pinyin)).toEqual(
    expect.arrayContaining(['xíng', 'háng', 'héng'])
  );

  // Unknown non-Hanzi or unmapped PUA anchor
  expect(await lookupDictionarySpan('hello world', 2)).toBeUndefined();
  expect(await lookupDictionarySpan('\uE000\uE001', 0)).toBeUndefined();
});

it('returns Unihan Character Entries with explicit known/unknown field indicators', async () => {
  const { lookupCharacterEntry } = await import('../src/background/caption-dictionary');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  const qianTrad = await lookupCharacterEntry('潛');
  expect(qianTrad).toMatchObject({
    character: '潛',
    readings: ['qián'],
    hanViet: ['tiềm'],
    hanVietSource: 'unihan',
    radical: { number: 85, glyph: '水', simplified: false, residualStrokes: 12 },
    strokeCount: 15,
    knownFields: {
      readings: true,
      hanViet: true,
      radical: true,
      strokeCount: true,
      english: true
    }
  });
  expect(qianTrad?.english).toEqual(expect.arrayContaining(['hide', 'hidden, secret, latent']));

  // Simplified character resolves glyph radical/strokes directly and inherits Hán Việt from traditional variant
  const yinSimp = await lookupCharacterEntry('银');
  expect(yinSimp).toMatchObject({
    character: '银',
    readings: ['yín'],
    hanViet: ['ngân'],
    hanVietSource: 'unihan-variant',
    radical: { number: 167, glyph: '金', simplified: true, residualStrokes: 6 },
    strokeCount: 11,
    traditionalVariants: ['銀']
  });

  // Character with known radical/strokes/pinyin/meaning but missing Unihan Hán Việt
  const bing = await lookupCharacterEntry('靐');
  expect(bing).toEqual({
    character: '靐',
    readings: ['bìng'],
    hanViet: [],
    hanVietSource: 'unknown',
    radical: { number: 173, glyph: '雨', simplified: false, residualStrokes: 31 },
    strokeCount: 39,
    meanings: ['sấm sét'],
    english: ['thunder'],
    knownFields: {
      readings: true,
      hanViet: false,
      radical: true,
      strokeCount: true,
      meanings: true,
      english: true
    }
  });

  // Unihan-only character with known radical/strokes/pinyin and missing Hán Việt, Vietnamese, and English
  const rareChar = await lookupCharacterEntry('㑸');
  expect(rareChar).toEqual({
    character: '㑸',
    readings: ['yáo'],
    hanViet: [],
    hanVietSource: 'unknown',
    radical: { number: 9, glyph: '人', simplified: false, residualStrokes: 10 },
    strokeCount: 12,
    meanings: [],
    english: [],
    knownFields: {
      readings: true,
      hanViet: false,
      radical: true,
      strokeCount: true,
      meanings: false,
      english: false
    }
  });

  expect(await lookupCharacterEntry('A')).toBeUndefined();
  expect(await lookupCharacterEntry('\uE000')).toBeUndefined();
});

it('labels character-derived Hán Việt explicitly and never presents it as Vietnamese translation', async () => {
  const { lookupCaptionDictionary, lookupDictionarySpan } = await import('../src/background/caption-dictionary');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz'))));
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  // 潛力 / 潜力: character-derived Hán Việt ('tiềm lực') is distinct from Vietnamese meaning ('tiềm năng; năng lực tiềm ẩn')
  const qianli = await lookupCaptionDictionary('潜力');
  expect(qianli?.hanViet).toMatchObject({
    reading: 'tiềm lực',
    source: 'character-derived',
    isTranslation: false,
    complete: true
  });
  expect(qianli?.hanViet?.label).toMatch(/ghép theo chữ|character-derived/i);
  expect(qianli?.readings[0].senses.map((s) => s.meaning)).not.toContain('tiềm lực');

  // 行走: character-derived Hán Việt ('hàng tẩu') is marked character-derived and never presented as translation ('đi bộ')
  const xingzou = await lookupCaptionDictionary('行走');
  expect(xingzou?.hanViet).toMatchObject({
    reading: 'hàng tẩu',
    source: 'character-derived',
    isTranslation: false,
    complete: true
  });
  expect(xingzou?.readings[0].senses.map((s) => s.meaning)).toEqual(['đi bộ']);

  // 銀行: curated word-level Hán Việt
  const yinhang = await lookupCaptionDictionary('銀行');
  expect(yinhang?.hanViet).toMatchObject({
    reading: 'ngân hàng',
    source: 'curated',
    isTranslation: false,
    complete: true
  });

  // Span lookup on Unihan-only character returns CharacterEntry without fabricating DictionaryEntry
  const rareSpan = await lookupDictionarySpan('㑸ATM', 0);
  expect(rareSpan?.entry).toBeUndefined();
  expect(rareSpan?.matchedWord).toBe('㑸');
  expect(rareSpan?.characters[0].knownFields.hanViet).toBe(false);
  expect(rareSpan?.characters[0].knownFields.radical).toBe(true);
});

it('meets warm offline lookup p95 < 100 ms with zero additional network calls', async () => {
  const {
    lookupCaptionDictionary,
    lookupDictionarySpan,
    lookupCharacterEntry
  } = await import('../src/background/caption-dictionary');
  const fetchMock = vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz')));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  // Warm load
  await lookupCaptionDictionary('銀行');
  expect(fetchMock).toHaveBeenCalledTimes(1);

  const queries = [
    () => lookupCaptionDictionary('潛力'),
    () => lookupCaptionDictionary('潜力'),
    () => lookupCaptionDictionary('銀行'),
    () => lookupCaptionDictionary('银行'),
    () => lookupCaptionDictionary('行走'),
    () => lookupDictionarySpan('我在台灣銀行ATM取款', 4),
    () => lookupDictionarySpan('每天行走10000步', 2),
    () => lookupDictionarySpan('這潛力potential', 1),
    () => lookupCharacterEntry('潛'),
    () => lookupCharacterEntry('银')
  ];

  const samplesMs: number[] = [];
  for (let i = 0; i < 200; i++) {
    const start = performance.now();
    await queries[i % queries.length]();
    samplesMs.push(performance.now() - start);
  }
  samplesMs.sort((a, b) => a - b);
  const p95 = samplesMs[Math.floor(samplesMs.length * 0.95)];
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(p95).toBeLessThan(100);
});

it('attaches capped attested Tatoeba/editorial examples and COW sense-linked synonyms with provenance and omits missing data', async () => {
  const { lookupCaptionDictionary, lookupDictionaryDetails } = await import(
    '../src/background/caption-dictionary'
  );
  const fetchMock = vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz')));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });

  // 學習 has both editorial example and up to 3 Tatoeba examples + COW synonyms
  const xuexi = await lookupCaptionDictionary('學習');
  expect(xuexi?.examples?.length).toBeGreaterThanOrEqual(2);
  expect(xuexi?.examples?.some((ex) => ex.source === 'editorial')).toBe(true);
  const xuexiTatoeba = xuexi?.examples?.filter((ex) => ex.source === 'tatoeba') ?? [];
  expect(xuexiTatoeba.length).toBeGreaterThan(0);
  expect(xuexiTatoeba.length).toBeLessThanOrEqual(3);
  expect(xuexiTatoeba[0]).toMatchObject({
    chinese: expect.stringMatching(/學習|学习/),
    vietnamese: expect.any(String),
    pinyin: expect.any(String),
    source: 'tatoeba'
  });
  expect(xuexi?.synonyms?.length).toBeGreaterThan(0);
  expect(xuexi?.synonyms?.[0]).toMatchObject({
    source: 'cow',
    synsetId: expect.stringMatching(/^cow-/),
    words: expect.arrayContaining([
      expect.objectContaining({
        traditional: expect.any(String),
        simplified: expect.any(String)
      })
    ])
  });

  // 銀行 has Tatoeba example(s) but NO COW synonyms (never fabricated)
  const yinhang = await lookupCaptionDictionary('銀行');
  expect(yinhang?.examples?.some((ex) => ex.source === 'tatoeba')).toBe(true);
  expect(yinhang?.synonyms).toBeUndefined();

  // 潛力 (Traditional) & 潜力 (Simplified) have COW synonyms in matching script, but NO examples
  const qianliTrad = await lookupDictionaryDetails('潛力');
  expect(qianliTrad.entry?.examples).toBeUndefined();
  expect(qianliTrad.entry?.synonyms?.length).toBeGreaterThan(0);
  const tradSynWords = qianliTrad.entry?.synonyms?.flatMap((g) => g.words.map((w) => w.word)) ?? [];
  expect(tradSynWords).toContain('潛能');

  const qianliSimp = await lookupDictionaryDetails('潜力');
  const simpSynWords = qianliSimp.entry?.synonyms?.flatMap((g) => g.words.map((w) => w.word)) ?? [];
  expect(simpSynWords).toContain('潜能');

  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps each phrase and character at every pointer offset without correcting the source', async () => {
  const { lookupDictionarySpan } = await import('../src/background/caption-dictionary');
  const fetchAsset = vi.fn(async () => new Response(readFileSync('public/dictionary/entries.json.gz')));
  vi.stubGlobal('fetch', fetchAsset);
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://test/' + path } });
  for (const words of [
    ['用', '機', '腿', '換來的', '駕照', '嗎'],
    ['用', '雞腿', '換來的', '駕照', '嗎'],
    ['第一次', '看到', '真的', '小綠人'],
    ['清華大學', '人才', '輩出'],
    ['换来的']
  ]) {
    const text = words.join('');
    let start = 0;
    for (const word of words) {
      const end = start + word.length;
      for (let i = start; i < end; i++) {
        const span = await lookupDictionarySpan(text, i);
        expect(span).toMatchObject({ matchedWord: word, start, end });
        expect(span?.characters.map(c => c.character).join('')).toBe(word);
      }
      start = end;
    }
  }
  expect(fetchAsset.mock.calls).toEqual([['chrome-extension://test/dictionary/entries.json.gz']]);
});
