import { convert } from 'pinyin-pro';
import { formatShortGloss, glossItemKey } from '../shared/inline-gloss';
import type { DictionaryEntry, DictionaryReading, DictionarySense } from '../shared/dictionary-types';

type DataRow = [
  traditional: string,
  simplified: string,
  readings: Array<[pinyin: string, definitions: string[]]>,
  vietnamese?: Array<[meaning: string, pos: string | null]>
];

const editorial: Record<string, Record<string, DictionarySense[]>> = {
  行: {
    'xing2': [
      { meaning: 'được, ổn, chấp nhận được', example: ['這樣行嗎？', 'Như vậy được không?'] },
      { meaning: 'đi, di chuyển', pos: 'Động từ', example: ['我們步行回家。', 'Chúng tôi đi bộ về nhà.'] }
    ],
    'hang2': [
      { meaning: 'hàng, dòng', example: ['請看第一行。', 'Hãy xem dòng đầu tiên.'] },
      { meaning: 'ngành, nghề', pos: 'Danh từ', example: ['你做哪一行？', 'Bạn làm ngành gì?'] }
    ]
  },
  銀行: { 'yin2 hang2': [{ meaning: 'ngân hàng', pos: 'Danh từ' }] },
  行為: { 'xing2 wei2': [{ meaning: 'hành vi, cách cư xử', pos: 'Danh từ' }] },
  行動: { 'xing2 dong4': [{ meaning: 'hành động, bắt đầu làm', example: ['現在就行動。', 'Hãy hành động ngay.'] }] },
  學習: { 'xue2 xi2': [{ meaning: 'học, học tập', pos: 'Động từ', example: ['我在學習中文。', 'Tôi đang học tiếng Trung.'] }] },
  中文: { 'zhong1 wen2': [{ meaning: 'tiếng Trung, chữ viết tiếng Trung', pos: 'Danh từ' }] },
  工作: { 'gong1 zuo4': [{ meaning: 'làm việc', pos: 'Động từ' }, { meaning: 'công việc', pos: 'Danh từ' }] },
  工作人員: { 'gong1 zuo4 ren2 yuan2': [{ meaning: 'nhân viên, người phụ trách công việc', pos: 'Danh từ' }] },
  重: {
    'zhong4': [{ meaning: 'nặng', pos: 'Tính từ' }, { meaning: 'quan trọng, đáng coi trọng', pos: 'Tính từ' }],
    'chong2': [{ meaning: 'lại, thêm một lần', example: ['請重說一遍。', 'Xin hãy nói lại một lần.'] }]
  },
  還: {
    'hai2': [{ meaning: 'vẫn, còn', pos: 'Phó từ' }, { meaning: 'còn nữa, ngoài ra', pos: 'Phó từ' }],
    'huan2': [{ meaning: 'trả lại, hoàn trả', pos: 'Động từ', example: ['請還書。', 'Xin hãy trả sách.'] }]
  },
  長: {
    'chang2': [{ meaning: 'dài, lâu', pos: 'Tính từ' }],
    'zhang3': [{ meaning: 'lớn lên, mọc', pos: 'Động từ' }, { meaning: 'người đứng đầu', example: ['校長', 'hiệu trưởng'] }]
  },
  會: {
    'hui4': [
      { meaning: 'biết làm, có khả năng', example: ['我會說中文。', 'Tôi biết nói tiếng Trung.'] },
      { meaning: 'sẽ, có khả năng xảy ra', example: ['今天會下雨。', 'Hôm nay có thể sẽ mưa.'] },
      { meaning: 'hội, cuộc họp', pos: 'Danh từ' }
    ]
  }
};

let dictionary: Promise<Map<string, DataRow[]>> | undefined;

function getDictionary(): Promise<Map<string, DataRow[]>> {
  dictionary ??= loadDictionary().catch((error) => {
    dictionary = undefined;
    throw error;
  });
  return dictionary;
}

async function loadDictionary(): Promise<Map<string, DataRow[]>> {
  const dictionaryUrl =
    typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function'
      ? chrome.runtime.getURL('dictionary/entries.json.gz')
      : './dictionary/entries.json.gz';
  const response = await fetch(dictionaryUrl);
  if (!response.ok || !response.body) throw new Error('Local dictionary unavailable');
  const decoded = response.body.pipeThrough(new DecompressionStream('gzip'));
  const rows: DataRow[] = await new Response(decoded).json();
  const index = new Map<string, DataRow[]>();
  for (const row of rows) {
    const [traditional, simplified] = row;
    for (const spelling of traditional === simplified ? [traditional] : [traditional, simplified]) {
      const existing = index.get(spelling);
      if (existing) existing.push(row);
      else index.set(spelling, [row]);
    }
  }
  return index;
}

function toReading(row: DataRow, rawPinyin: string, definitions: string[]): DictionaryReading {
  const normalized = rawPinyin.toLowerCase().replace(/[^a-z0-9ü]+/g, '');
  const edited = Object.entries(editorial[row[0]] ?? {}).find(([key]) =>
    key.replaceAll(' ', '') === normalized
  )?.[1];
  const pinyin = convert(rawPinyin.replaceAll('u:', 'v'), { format: 'numToSymbol' })
    .replace(/(?<=[a-zü])5(?![\p{L}\p{N}])/gu, '');
  if (edited) return { pinyin, source: 'editorial', senses: edited, english: definitions };
  if (row[3]?.length) {
    return {
      pinyin,
      source: 'wiktionary',
      senses: row[3].map(([meaning, pos]) => ({ meaning, pos: pos ?? undefined })),
      english: definitions
    };
  }
  const senses = definitions.filter((definition) => !definition.startsWith('CL:'));
  return { pinyin, source: 'cedict', senses: (senses.length ? senses : definitions).map((meaning) => ({ meaning })) };
}

export async function lookupCaptionDictionary(
  word: string,
  candidates: string[] = []
): Promise<DictionaryEntry | undefined> {
  const index = await getDictionary();
  const matched = [...candidates, word].find((candidate) => index.has(candidate));
  if (!matched) return;
  const rows = [...index.get(matched)!].sort((a, b) => rowRank(a, matched) - rowRank(b, matched));
  const readings = new Map<string, DictionaryReading>();
  for (const row of rows) {
    for (const [pinyin, definitions] of row[2]) {
      const reading = toReading(row, pinyin, definitions);
      const existing = readings.get(reading.pinyin);
      readings.set(reading.pinyin, existing ? mergeReadings(existing, reading) : reading);
    }
  }
  const [traditional, simplified] = rows[0];
  return { word: matched, traditional, simplified, readings: [...readings.values()] };
}

function rowRank(row: DataRow, word: string): number {
  if (row[0] === word) return 0;
  const referenceOnly = row[2].every(([, definitions]) =>
    definitions.every((definition) => /^(?:old |archaic )?variant of /.test(definition))
  );
  return referenceOnly ? 2 : 1;
}

function mergeReadings(first: DictionaryReading, second: DictionaryReading): DictionaryReading {
  const priority: Record<DictionaryReading['source'], number> = {
    editorial: 0,
    wiktionary: 1,
    machine: 2,
    cedict: 3
  };
  const preferred = priority[first.source] <= priority[second.source] ? first : second;
  const alternative = preferred === first ? second : first;
  const known = new Set(preferred.senses.map(({ meaning }) => meaning));
  const senses = alternative.source === preferred.source ?
    [...preferred.senses, ...alternative.senses.filter(({ meaning }) => !known.has(meaning))] :
    preferred.senses;
  if (preferred.source === 'cedict') return { ...preferred, senses };
  const alternativeEnglish = alternative.source === 'cedict' ?
    alternative.senses.map(({ meaning }) => meaning) : alternative.english ?? [];
  return { ...preferred, senses, english: [...new Set([...(preferred.english ?? []), ...alternativeEnglish])] };
}

export async function translateDictionarySenses(
  word: string, pinyin: string, translate: (text: string) => Promise<string>
): Promise<string[]> {
  const entry = await lookupCaptionDictionary(word);
  const reading = entry?.readings.find((item) => item.pinyin === pinyin && item.source === 'cedict');
  if (!reading) throw new Error('Dictionary reading unavailable');
  const english = reading.senses.map(({ meaning }) => meaning);
  const vietnamese = (await translate(english.join('\n'))).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (vietnamese.length !== english.length) throw new Error('Unexpected dictionary translation');
  return vietnamese;
}

const MAX_SHORT_GLOSS_CACHE = 3000;
const shortGlossCache = new Map<string, string>();
const MAX_TRANSLATED_SENSES_CACHE = 2000;
const translatedSensesCache = new Map<string, string[]>();

function setShortGlossCache(cacheKey: string, gloss: string): void {
  shortGlossCache.delete(cacheKey);
  shortGlossCache.set(cacheKey, gloss);
  if (shortGlossCache.size > MAX_SHORT_GLOSS_CACHE) {
    const oldest = shortGlossCache.keys().next().value;
    if (oldest !== undefined) shortGlossCache.delete(oldest);
  }
}

export function clearShortGlossCache(): void {
  shortGlossCache.clear();
}

function setTranslatedSensesCache(cacheKey: string, senses: string[]): void {
  translatedSensesCache.delete(cacheKey);
  translatedSensesCache.set(cacheKey, senses);
  if (translatedSensesCache.size > MAX_TRANSLATED_SENSES_CACHE) {
    const oldest = translatedSensesCache.keys().next().value;
    if (oldest !== undefined) translatedSensesCache.delete(oldest);
  }
}

export function clearTranslatedSensesCache(): void {
  translatedSensesCache.clear();
}

/**
 * Automatically localizes CC-CEDICT English readings into the target language (default Vietnamese)
 * with LRU caching, preserving the original English definitions for reference and falling back
 * gracefully to offline English if machine translation is unavailable.
 */
export async function localizeDictionaryEntry(
  entry: DictionaryEntry,
  targetLang: string,
  translate: (text: string, sourceLang: 'en' | 'zh-TW') => Promise<string>
): Promise<DictionaryEntry> {
  const lang = (targetLang || 'vi').trim() || 'vi';
  if (lang.startsWith('en')) return entry;

  const localizedReadings: DictionaryReading[] = entry.readings.map((r) => ({ ...r }));
  const uncachedIndices: Array<{
    index: number;
    cacheKey: string;
    lines: string[];
    originalEnglish: string[];
  }> = [];

  for (let i = 0; i < localizedReadings.length; i++) {
    const reading = localizedReadings[i];
    if (reading.source !== 'cedict') continue;
    const originalEnglish = reading.senses.map((s) => s.meaning);
    const cacheKey = `${lang}|${entry.word}|${reading.pinyin}`;
    const cached = translatedSensesCache.get(cacheKey);
    if (cached && cached.length > 0) {
      localizedReadings[i] = {
        pinyin: reading.pinyin,
        source: 'machine',
        senses: cached.map((meaning) => ({ meaning })),
        english: originalEnglish
      };
      continue;
    }

    if (uncachedIndices.length < 2) {
      const lines = originalEnglish.slice(0, 6);
      if (lines.length > 0) {
        uncachedIndices.push({ index: i, cacheKey, lines, originalEnglish });
      }
    }
  }

  if (uncachedIndices.length === 0) {
    return { ...entry, readings: localizedReadings };
  }

  const allLines = uncachedIndices.flatMap((u) => u.lines);
  let batchTranslated: string[] = [];
  try {
    const raw = await translate(allLines.join('\n'), 'en');
    batchTranslated = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    batchTranslated = [];
  }

  if (batchTranslated.length === allLines.length) {
    let offset = 0;
    for (const item of uncachedIndices) {
      const slice = batchTranslated.slice(offset, offset + item.lines.length);
      offset += item.lines.length;
      setTranslatedSensesCache(item.cacheKey, slice);
      localizedReadings[item.index] = {
        pinyin: localizedReadings[item.index].pinyin,
        source: 'machine',
        senses: slice.map((meaning) => ({ meaning })),
        english: item.originalEnglish
      };
    }
    return { ...entry, readings: localizedReadings };
  }

  // Fallback when batch line count mismatches or English->target fails: translate Chinese word directly.
  const first = uncachedIndices[0];
  try {
    const direct = (await translate(entry.word, 'zh-TW')).trim();
    if (direct && direct !== entry.word) {
      const senses = [direct];
      setTranslatedSensesCache(first.cacheKey, senses);
      localizedReadings[first.index] = {
        pinyin: localizedReadings[first.index].pinyin,
        source: 'machine',
        senses: senses.map((meaning) => ({ meaning })),
        english: first.originalEnglish
      };
    }
  } catch {
    // Keep offline CC-CEDICT English reading + manual retry button when offline.
  }

  return { ...entry, readings: localizedReadings };
}

export async function lookupShortGlosses(
  items: Array<{ word: string; pinyin?: string }>,
  targetLang: string,
  translateBatch: (words: string[], targetLang: string) => Promise<string[]>
): Promise<Record<string, string>> {
  const lang = (targetLang || 'vi').trim() || 'vi';
  const result: Record<string, string> = {};
  const seen = new Set<string>();
  const missing: Array<{
    itemKey: string;
    word: string;
    cacheKey: string;
    englishFallback: string;
  }> = [];

  for (const item of items) {
    const word = (item.word || '').trim();
    if (!word) continue;
    const itemKey = glossItemKey(word, item.pinyin);
    if (seen.has(itemKey)) continue;
    seen.add(itemKey);

    const cacheKey = `${lang}|${itemKey}`;
    const cached = shortGlossCache.get(cacheKey);
    if (cached !== undefined) {
      result[itemKey] = cached;
      continue;
    }

    const entry = await lookupCaptionDictionary(word).catch(() => undefined);
    const preferredPinyin = (item.pinyin ?? '').trim();
    const reading =
      entry?.readings.find((r) => r.pinyin === preferredPinyin) ?? entry?.readings[0];
    const rawEnglish =
      reading?.source === 'cedict' ? reading.senses[0]?.meaning : reading?.english?.[0];
    const englishFallback = rawEnglish ? formatShortGloss(rawEnglish) : '';

    if (
      lang.startsWith('vi') &&
      reading &&
      (reading.source === 'editorial' || reading.source === 'wiktionary') &&
      reading.senses[0]?.meaning
    ) {
      const gloss = formatShortGloss(reading.senses[0].meaning);
      if (gloss) {
        setShortGlossCache(cacheKey, gloss);
        result[itemKey] = gloss;
        continue;
      }
    }

    if (lang.startsWith('en') && englishFallback) {
      setShortGlossCache(cacheKey, englishFallback);
      result[itemKey] = englishFallback;
      continue;
    }

    missing.push({ itemKey, word, cacheKey, englishFallback });
  }

  if (missing.length > 0) {
    const uniqueWords = [...new Set(missing.map((m) => m.word))];
    const translated = await translateBatch(uniqueWords, lang).catch(() => []);
    const translatedByWord = new Map<string, string>();
    if (translated.length === uniqueWords.length) {
      uniqueWords.forEach((word, idx) => {
        const line = (translated[idx] ?? '').trim();
        if (!line || line === word) return;
        const formatted = formatShortGloss(line);
        if (formatted) translatedByWord.set(word, formatted);
      });
    }

    for (const item of missing) {
      const gloss = translatedByWord.get(item.word);
      if (gloss) {
        setShortGlossCache(item.cacheKey, gloss);
        result[item.itemKey] = gloss;
      } else if (item.englishFallback) {
        result[item.itemKey] = item.englishFallback;
      }
    }
  }

  return result;
}
