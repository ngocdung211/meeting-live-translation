import { editorialPhrases } from './editorial-phrases';
import { convert, pinyin, pinyin as toSentencePinyin } from 'pinyin-pro';
import { toSimplifiedKey } from '../shared/chinese-nlp';
import { formatShortGloss, glossItemKey } from '../shared/inline-gloss';
import type { ReadingAnnotationToken, ReadingMode, UiLocale } from '../shared/types';
import {
  filterClassifierDefinitions,
  formatHanVietLabel,
  type CharacterEntry,
  type CharacterRadical,
  type DictionaryEntry,
  type DictionaryExample,
  type DictionaryReading,
  type DictionaryReadingSource,
  type DictionarySense,
  type DictionarySpanMatch,
  type DictionarySynonymGroup,
  type DictionarySynonymWord,
  type HanVietCharPart,
  type HanVietReading
} from '../shared/dictionary-types';

type ReadingTuple = [
  pinyin: string,
  definitions: string[],
  cvdict?: string[]
];

type DataRow = [
  traditional: string,
  simplified: string,
  readings: ReadingTuple[],
  vietnamese?: Array<[meaning: string, pos: string | null]>
];

type RawCharacterTuple = [
  mandarin: string,
  vietnamese: string,
  rsUnicode: string,
  totalStrokes: string,
  definition: string,
  traditionalVariants?: string,
  simplifiedVariants?: string
];

type RawExampleTuple = [chinese: string, vietnamese: string];

type RawSynsetTuple = [
  synsetId: string,
  pos: string,
  memberIndices: number[],
  definition?: string
];

interface DictionaryBundlePayload {
  v?: number;
  entries: DataRow[];
  characters?: Record<string, RawCharacterTuple>;
  examples?: RawExampleTuple[];
  exampleRefs?: Record<string, number[]>;
  synsets?: RawSynsetTuple[];
}

interface LoadedDictionary {
  rows: DataRow[];
  rowIndices: Map<DataRow, number>;
  index: Map<string, DataRow[]>;
  characters: Map<string, RawCharacterTuple>;
  examples: RawExampleTuple[];
  exampleRefs: Map<number, number[]>;
  synsetsByRow: Map<number, RawSynsetTuple[]>;
  maxWordLength: number;
}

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

let dictionary: Promise<LoadedDictionary> | undefined;

function getDictionary(): Promise<LoadedDictionary> {
  dictionary ??= loadDictionary().catch((error) => {
    dictionary = undefined;
    throw error;
  });
  return dictionary;
}

async function loadDictionary(): Promise<LoadedDictionary> {
  const dictionaryUrl =
    typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function'
      ? chrome.runtime.getURL('dictionary/entries.json.gz')
      : './dictionary/entries.json.gz';
  const response = await fetch(dictionaryUrl);
  if (!response.ok || !response.body) throw new Error('Local dictionary unavailable');
  const decoded = response.body.pipeThrough(new DecompressionStream('gzip'));
  const payload: DataRow[] | DictionaryBundlePayload = await new Response(decoded).json();
  const rows = Array.isArray(payload) ? payload : payload.entries;
  // Append so the bundle's example and synonym row references stay stable.
  for (const [traditional, simplified, pinyin, meaning] of editorialPhrases) {
    rows.push([traditional, simplified, [[pinyin, []]]]);
    editorial[traditional] = { [pinyin]: [{ meaning }] };
  }
  const rawChars = Array.isArray(payload) ? {} : (payload.characters ?? {});
  const examples = Array.isArray(payload) ? [] : (payload.examples ?? []);
  const rawExampleRefs = Array.isArray(payload) ? {} : (payload.exampleRefs ?? {});
  const rawSynsets = Array.isArray(payload) ? [] : (payload.synsets ?? []);

  const index = new Map<string, DataRow[]>();
  const rowIndices = new Map<DataRow, number>();
  let maxWordLength = 1;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    rowIndices.set(row, i);
    const [traditional, simplified] = row;
    for (const spelling of traditional === simplified ? [traditional] : [traditional, simplified]) {
      const len = Array.from(spelling).length;
      if (len > maxWordLength) maxWordLength = len;
      const existing = index.get(spelling);
      if (existing) existing.push(row);
      else index.set(spelling, [row]);
    }
  }

  const exampleRefs = new Map<number, number[]>();
  for (const [key, refs] of Object.entries(rawExampleRefs)) {
    const rowIdx = Number(key);
    if (Number.isInteger(rowIdx) && Array.isArray(refs) && refs.length > 0) {
      exampleRefs.set(rowIdx, refs);
    }
  }

  const synsetsByRow = new Map<number, RawSynsetTuple[]>();
  for (const synset of rawSynsets) {
    const members = synset[2];
    if (!Array.isArray(members)) continue;
    for (const memberIdx of members) {
      const list = synsetsByRow.get(memberIdx);
      if (list) list.push(synset);
      else synsetsByRow.set(memberIdx, [synset]);
    }
  }

  const characters = new Map<string, RawCharacterTuple>(Object.entries(rawChars));
  return { rows, rowIndices, index, characters, examples, exampleRefs, synsetsByRow, maxWordLength };
}

function normalizeSenseKey(meaning: string): string {
  return meaning.normalize('NFC').trim().toLowerCase();
}

function appendDistinctSenses(target: DictionarySense[], incoming: DictionarySense[]): DictionarySense[] {
  const seen = new Set(target.map((s) => normalizeSenseKey(s.meaning)));
  const merged = [...target];
  for (const sense of incoming) {
    const key = normalizeSenseKey(sense.meaning);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(sense);
  }
  return merged;
}

function formatNumberedPinyin(rawPinyin: string): string {
  return convert(rawPinyin.replaceAll('u:', 'v'), { format: 'numToSymbol' })
    .replace(/(?<=[a-zü])5(?![\p{L}\p{N}])/gu, '')
    .normalize('NFC');
}

function formatDefinition(meaning: string): string {
  // CEDICT cross-references embed both scripts and numbered tones.
  return meaning.normalize('NFC').replace(
    /(\p{Script=Han}+)\|(\p{Script=Han}+)\[([a-zA-ZüÜ:0-5 ]+)\]/gu,
    (_, trad, simp, reading) => `${trad} (${simp}) — ${formatNumberedPinyin(reading)}`
  );
}

function toReading(
  row: DataRow,
  rawPinyin: string,
  definitions: string[],
  cvdictDefs: string[] = []
): DictionaryReading {
  const normalized = rawPinyin.toLowerCase().replace(/[^a-z0-9ü]+/g, '');
  const edited = Object.entries(editorial[row[0]] ?? {}).find(([key]) =>
    key.replaceAll(' ', '') === normalized
  )?.[1];
  const pinyin = formatNumberedPinyin(rawPinyin);
  const cvdictSenses: DictionarySense[] = filterClassifierDefinitions(cvdictDefs).map((meaning) => ({
    meaning: formatDefinition(meaning),
    source: 'cvdict'
  }));
  const wiktionarySenses: DictionarySense[] = (row[3] ?? []).map(([meaning, pos]) => ({
    meaning: formatDefinition(meaning),
    pos: pos ?? undefined,
    source: 'wiktionary'
  }));
  const english = definitions.length ? definitions.map((d) => d.normalize('NFC')) : undefined;

  if (edited) {
    return {
      pinyin,
      source: 'editorial',
      senses: edited.map((s) => ({ ...s, source: 'editorial' as const })),
      ...(english ? { english } : {})
    };
  }
  if (wiktionarySenses.length) {
    return {
      pinyin,
      source: 'wiktionary',
      senses: appendDistinctSenses(wiktionarySenses, cvdictSenses),
      ...(english ? { english } : {})
    };
  }
  if (cvdictSenses.length) {
    return {
      pinyin,
      source: 'cvdict',
      senses: cvdictSenses,
      ...(english ? { english } : {})
    };
  }
  const senses = filterClassifierDefinitions(definitions).map((meaning) => ({
    meaning: formatDefinition(meaning)
  }));
  return { pinyin, source: 'cedict', senses };
}

const HAN_CHAR_RE = /\p{Script=Han}/u;

// Standard 214 Kangxi radical CJK Unified Ideographs (1-indexed via `number - 1`).
const KANGXI_RADICAL_GLYPHS = Array.from(
  '一丨丶丿乙亅二亠人儿入八冂冖冫几凵刀力勹匕匚匸十卜卩厂厶又口囗土士夂夊夕大女子宀寸小尢尸屮山巛工己巾干幺广廴廾弋弓彐彡彳心戈戶手支攴文斗斤方无日曰月木欠止歹殳毋比毛氏气水火爪父爻爿片牙牛犬玄玉瓜瓦甘生用田疋疒癶白皮皿目矛矢石示禸禾穴立竹米糸缶网羊羽老而耒耳聿肉臣自至臼舌舛舟艮色艸虍虫血行衣襾見角言谷豆豕豸貝赤走足身車辛辰辵邑酉釆里金長門阜隶隹雨青非面革韋韭音頁風飛食首香馬骨高髟鬥鬯鬲鬼魚鳥鹵鹿麥麻黃黍黑黹黽鼎鼓鼠鼻齊齒龍龜龠'
);

const CURATED_HAN_VIET: Record<string, string> = {
  銀行: 'ngân hàng',
  行為: 'hành vi',
  行動: 'hành động',
  學習: 'học tập',
  中文: 'Trung văn',
  工作: 'công tác',
  工作人員: 'công tác nhân viên'
};

function parseRadical(rsUnicode: string): CharacterRadical | null {
  const first = rsUnicode.trim().split(/\s+/)[0];
  if (!first) return null;
  const match = /^(\d+)('?)\.(\d+)$/.exec(first);
  if (!match) return null;
  const number = Number(match[1]);
  const residualStrokes = Number(match[3]);
  if (!Number.isFinite(number) || number < 1 || number > KANGXI_RADICAL_GLYPHS.length) return null;
  return {
    number,
    glyph: KANGXI_RADICAL_GLYPHS[number - 1],
    simplified: match[2] === "'",
    residualStrokes
  };
}

function parseStrokeCount(totalStrokes: string): number | null {
  const first = totalStrokes.trim().split(/\s+/)[0];
  if (!first) return null;
  const parsed = Number(first);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function splitSpaceTokens(raw: string): string[] {
  const trimmed = raw.normalize('NFC').trim();
  if (!trimmed) return [];
  return [...new Set(trimmed.split(/\s+/).filter(Boolean))];
}

function splitSemicolonMeanings(raw: string): string[] {
  const trimmed = raw.normalize('NFC').trim();
  if (!trimmed) return [];
  return [...new Set(trimmed.split(/\s*;\s*/).map((part) => part.trim()).filter(Boolean))];
}

function buildCharacterEntry(char: string, loaded: LoadedDictionary): CharacterEntry | undefined {
  const normalized = char.normalize('NFC');
  if (Array.from(normalized).length !== 1 || !HAN_CHAR_RE.test(normalized)) return undefined;

  const raw = loaded.characters.get(normalized);
  const singleRows = loaded.index.get(normalized);
  if (!raw && !singleRows?.length) return undefined;

  const readings = splitSpaceTokens(raw?.[0] ?? '');
  let hanViet = splitSpaceTokens(raw?.[1] ?? '');
  let hanVietSource: CharacterEntry['hanVietSource'] = hanViet.length ? 'unihan' : 'unknown';

  const tradVariants = raw?.[5] ? Array.from(raw[5]) : [];
  const simpVariants = raw?.[6] ? Array.from(raw[6]) : [];

  if (hanViet.length === 0 && tradVariants.length > 0) {
    const inherited: string[] = [];
    for (const variant of tradVariants) {
      const variantHv = splitSpaceTokens(loaded.characters.get(variant)?.[1] ?? '');
      for (const hv of variantHv) {
        if (!inherited.includes(hv)) inherited.push(hv);
      }
    }
    if (inherited.length > 0) {
      hanViet = inherited;
      hanVietSource = 'unihan-variant';
    }
  }

  const radical = parseRadical(raw?.[2] ?? '');
  const strokeCount = parseStrokeCount(raw?.[3] ?? '');
  const english = splitSemicolonMeanings(raw?.[4] ?? '');
  const meanings: string[] = [];

  if (singleRows?.length) {
    for (const row of [...singleRows].sort((a, b) => rowRank(a, normalized) - rowRank(b, normalized))) {
      for (const [rawPinyin, definitions, cvdictDefs] of row[2]) {
        const reading = toReading(row, rawPinyin, definitions, cvdictDefs);
        if (!readings.includes(reading.pinyin)) readings.push(reading.pinyin);
        if (reading.source !== 'cedict') {
          for (const sense of reading.senses) {
            if (!meanings.includes(sense.meaning)) meanings.push(sense.meaning);
          }
          for (const enDef of reading.english ?? []) {
            if (!english.includes(enDef)) english.push(enDef);
          }
        } else {
          for (const sense of reading.senses) {
            if (!english.includes(sense.meaning)) english.push(sense.meaning);
          }
        }
      }
    }
  }

  return {
    character: normalized,
    readings,
    hanViet,
    hanVietSource,
    radical,
    strokeCount,
    meanings,
    english,
    ...(tradVariants.length ? { traditionalVariants: tradVariants } : {}),
    ...(simpVariants.length ? { simplifiedVariants: simpVariants } : {}),
    knownFields: {
      readings: readings.length > 0,
      hanViet: hanViet.length > 0,
      radical: radical !== null,
      strokeCount: strokeCount !== null,
      meanings: meanings.length > 0,
      english: english.length > 0
    }
  };
}

function buildCharactersForText(text: string, loaded: LoadedDictionary): CharacterEntry[] {
  const entries: CharacterEntry[] = [];
  const seen = new Set<string>();
  for (const ch of Array.from(text.normalize('NFC'))) {
    if (!HAN_CHAR_RE.test(ch) || seen.has(ch)) continue;
    seen.add(ch);
    const charEntry = buildCharacterEntry(ch, loaded);
    if (charEntry) entries.push(charEntry);
  }
  return entries;
}

function buildWordHanViet(
  matched: string,
  traditional: string,
  loaded: LoadedDictionary,
  charEntries: CharacterEntry[],
  uiLocale: UiLocale = 'vi'
): HanVietReading | undefined {
  const byChar = new Map(charEntries.map((entry) => [entry.character, entry]));
  const hanChars = Array.from(matched.normalize('NFC')).filter((ch) => HAN_CHAR_RE.test(ch));
  if (hanChars.length === 0) return undefined;

  const perChar: HanVietCharPart[] = hanChars.map((ch) => {
    const entry = byChar.get(ch) ?? buildCharacterEntry(ch, loaded);
    const readings = entry?.hanViet ?? [];
    return {
      character: ch,
      readings,
      selected: readings[0] ?? null
    };
  });

  const curated = CURATED_HAN_VIET[traditional];
  if (curated) {
    return {
      reading: curated,
      source: 'curated',
      label: formatHanVietLabel('curated', uiLocale),
      isTranslation: false,
      complete: true,
      perChar
    };
  }

  if (perChar.every((part) => part.selected === null)) {
    return undefined;
  }

  const complete = perChar.every((part) => part.selected !== null);
  return {
    reading: perChar.map((part) => part.selected ?? '?').join(' '),
    source: 'character-derived',
    label: formatHanVietLabel('character-derived', uiLocale),
    isTranslation: false,
    complete,
    perChar
  };
}

export async function lookupCharacterEntry(char: string): Promise<CharacterEntry | undefined> {
  const loaded = await getDictionary();
  return buildCharacterEntry(char, loaded);
}

export async function lookupCharactersInText(text: string): Promise<CharacterEntry[]> {
  const loaded = await getDictionary();
  return buildCharactersForText(text, loaded);
}

export interface DictionaryDetailsResult {
  query: string;
  entry?: DictionaryEntry;
  characters: CharacterEntry[];
  suggestions: string[];
}

/**
 * Performs an offline-only dictionary search returning an exact word entry (when found),
 * all constituent CharacterEntry breakdowns, and sub-word match suggestions for phrases.
 */
export async function lookupDictionaryDetails(
  query: string,
  uiLocale: UiLocale = 'vi'
): Promise<DictionaryDetailsResult> {
  const normalized = (query || '').normalize('NFC').trim();
  if (!normalized) {
    return { query: '', entry: undefined, characters: [], suggestions: [] };
  }

  const loaded = await getDictionary();
  const entry = await lookupCaptionDictionary(normalized, [], uiLocale).catch(() => undefined);
  const characters = entry?.characters ?? buildCharactersForText(normalized, loaded);
  const suggestions = new Set<string>(entry?.alternatives ?? []);

  if (!entry && Array.from(normalized).length > 1) {
    let offset = 0;
    while (offset < normalized.length) {
      const cp = normalized.codePointAt(offset)!;
      const ch = String.fromCodePoint(cp);
      if (HAN_CHAR_RE.test(ch)) {
        const span = await lookupDictionarySpan(normalized, offset, uiLocale).catch(() => undefined);
        if (span?.entry && span.matchedWord !== normalized) {
          suggestions.add(span.matchedWord);
        }
      }
      offset += ch.length;
    }
  }

  return {
    query: normalized,
    entry,
    characters,
    suggestions: [...suggestions].slice(0, 8)
  };
}

const MAX_TATOEBA_EXAMPLES_PER_ENTRY = 3;
const MAX_SYNONYM_GROUPS = 6;
const MAX_SYNONYMS_PER_GROUP = 10;

function formatSentencePinyin(chinese: string): string | undefined {
  if (!HAN_CHAR_RE.test(chinese)) return undefined;
  const formatted = toSentencePinyin(chinese, { toneType: 'symbol', nonZh: 'consecutive' })
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC');
  return formatted || undefined;
}

function buildExamplesForEntry(
  sortedRows: DataRow[],
  readings: DictionaryReading[],
  loaded: LoadedDictionary
): DictionaryExample[] {
  const results: DictionaryExample[] = [];
  const seenChinese = new Set<string>();

  for (const reading of readings) {
    if (reading.source !== 'editorial') continue;
    for (const sense of reading.senses) {
      if (!sense.example) continue;
      const chinese = sense.example[0].normalize('NFC').trim();
      const vietnamese = sense.example[1].normalize('NFC').trim();
      if (!chinese || !vietnamese || seenChinese.has(chinese)) continue;
      seenChinese.add(chinese);
      const pinyin = formatSentencePinyin(chinese);
      results.push({ chinese, vietnamese, ...(pinyin ? { pinyin } : {}), source: 'editorial' });
    }
  }

  let tatoebaCount = 0;
  for (const row of sortedRows) {
    if (tatoebaCount >= MAX_TATOEBA_EXAMPLES_PER_ENTRY) break;
    const rowIdx = loaded.rowIndices.get(row);
    if (rowIdx === undefined) continue;
    const refs = loaded.exampleRefs.get(rowIdx);
    if (!refs?.length) continue;
    for (const exIdx of refs) {
      if (tatoebaCount >= MAX_TATOEBA_EXAMPLES_PER_ENTRY) break;
      const tuple = loaded.examples[exIdx];
      if (!tuple) continue;
      const chinese = tuple[0].normalize('NFC').trim();
      const vietnamese = tuple[1].normalize('NFC').trim();
      if (!chinese || !vietnamese || seenChinese.has(chinese)) continue;
      seenChinese.add(chinese);
      const pinyin = formatSentencePinyin(chinese);
      results.push({ chinese, vietnamese, ...(pinyin ? { pinyin } : {}), source: 'tatoeba' });
      tatoebaCount += 1;
    }
  }

  return results;
}

function buildSynonymsForEntry(
  matched: string,
  sortedRows: DataRow[],
  loaded: LoadedDictionary
): DictionarySynonymGroup[] {
  const [primaryTrad, primarySimp] = sortedRows[0];
  const preferSimplified = matched === primarySimp && matched !== primaryTrad;
  const groups: DictionarySynonymGroup[] = [];
  const seenSynsetIds = new Set<string>();

  for (const row of sortedRows) {
    if (groups.length >= MAX_SYNONYM_GROUPS) break;
    const rowIdx = loaded.rowIndices.get(row);
    if (rowIdx === undefined) continue;
    const synsets = loaded.synsetsByRow.get(rowIdx);
    if (!synsets?.length) continue;

    for (const [synsetId, pos, memberIndices, definition] of synsets) {
      if (groups.length >= MAX_SYNONYM_GROUPS) break;
      if (seenSynsetIds.has(synsetId)) continue;
      seenSynsetIds.add(synsetId);

      const words: DictionarySynonymWord[] = [];
      const seenSimp = new Set<string>();
      for (const memberIdx of memberIndices) {
        if (words.length >= MAX_SYNONYMS_PER_GROUP) break;
        const memberRow = loaded.rows[memberIdx];
        if (!memberRow) continue;
        const [memberTrad, memberSimp, memberReadings] = memberRow;
        if (memberTrad === primaryTrad || memberSimp === primarySimp || seenSimp.has(memberSimp)) {
          continue;
        }
        seenSimp.add(memberSimp);
        const rawPy = memberReadings[0]?.[0];
        const pinyin = rawPy ? formatNumberedPinyin(rawPy) : undefined;
        words.push({
          word: preferSimplified ? memberSimp : memberTrad,
          traditional: memberTrad,
          simplified: memberSimp,
          ...(pinyin ? { pinyin } : {})
        });
      }

      if (words.length > 0) {
        groups.push({
          synsetId,
          ...(pos ? { pos } : {}),
          ...(definition ? { definition } : {}),
          source: 'cow',
          words
        });
      }
    }
  }

  return groups;
}

function buildEntryFromRows(
  matched: string,
  rows: DataRow[],
  loaded: LoadedDictionary,
  alternatives: string[] = [],
  uiLocale: UiLocale = 'vi'
): DictionaryEntry {
  const sorted = [...rows].sort((a, b) => rowRank(a, matched) - rowRank(b, matched));
  const readings = new Map<string, DictionaryReading>();
  for (const row of sorted) {
    for (const [pinyin, definitions, cvdictDefs] of row[2]) {
      const reading = toReading(row, pinyin, definitions, cvdictDefs);
      const existing = readings.get(reading.pinyin);
      readings.set(reading.pinyin, existing ? mergeReadings(existing, reading) : reading);
    }
  }
  const [traditional, simplified] = sorted[0];
  const readingList = [...readings.values()];
  const characters = buildCharactersForText(matched, loaded);
  const hanViet = buildWordHanViet(matched, traditional, loaded, characters, uiLocale);
  const examples = buildExamplesForEntry(sorted, readingList, loaded);
  const synonyms = buildSynonymsForEntry(matched, sorted, loaded);
  return {
    word: matched,
    traditional,
    simplified,
    readings: readingList,
    ...(hanViet ? { hanViet } : {}),
    ...(characters.length ? { characters } : {}),
    ...(alternatives.length ? { alternatives } : {}),
    ...(examples.length ? { examples } : {}),
    ...(synonyms.length ? { synonyms } : {})
  };
}

export async function lookupCaptionDictionary(
  word: string,
  candidates: string[] = [],
  uiLocale: UiLocale = 'vi'
): Promise<DictionaryEntry | undefined> {
  const loaded = await getDictionary();
  const { index } = loaded;
  const normalizedWord = word.normalize('NFC');
  if (!normalizedWord) return;

  const seen = new Set<string>();
  const orderedInputs: Array<{ text: string; len: number; isAnchor: boolean; order: number }> = [];
  const rawList = [...candidates.map((c) => c.normalize('NFC')), normalizedWord];
  for (let i = 0; i < rawList.length; i++) {
    const text = rawList[i];
    if (!text || seen.has(text)) continue;
    seen.add(text);
    orderedInputs.push({
      text,
      len: Array.from(text).length,
      isAnchor: text === normalizedWord,
      order: i
    });
  }

  orderedInputs.sort((a, b) => {
    if (b.len !== a.len) return b.len - a.len;
    if (a.isAnchor !== b.isAnchor) return a.isAnchor ? -1 : 1;
    return a.order - b.order;
  });

  const hits = orderedInputs.filter((item) => index.has(item.text)).map((item) => item.text);
  if (!hits.length) return;
  const [matched, ...alternatives] = hits;
  return buildEntryFromRows(matched, index.get(matched)!, loaded, alternatives, uiLocale);
}

/**
 * Resolves the longest dictionary entry spanning the Hanzi character at `anchorOffset`
 * within a Chinese or mixed-script sentence, preserving shorter alternatives and
 * falling back to single-character lookup when no multi-character compound matches.
 */
export async function lookupDictionarySpan(
  text: string,
  anchorOffset: number,
  uiLocale: UiLocale = 'vi'
): Promise<DictionarySpanMatch | undefined> {
  const nfcText = text.normalize('NFC');
  if (!nfcText || anchorOffset < 0 || anchorOffset >= nfcText.length) return;

  const loaded = await getDictionary();
  const { index, maxWordLength } = loaded;
  const codepoints: Array<{ ch: string; utf16Start: number; utf16End: number }> = [];
  let anchorCpIndex = -1;
  for (let offset = 0; offset < nfcText.length; ) {
    const cp = nfcText.codePointAt(offset)!;
    const ch = String.fromCodePoint(cp);
    const nextOffset = offset + ch.length;
    if (anchorOffset >= offset && anchorOffset < nextOffset) {
      anchorCpIndex = codepoints.length;
    }
    codepoints.push({ ch, utf16Start: offset, utf16End: nextOffset });
    offset = nextOffset;
  }

  if (anchorCpIndex === -1 || !HAN_CHAR_RE.test(codepoints[anchorCpIndex].ch)) return;

  let runStart = anchorCpIndex;
  while (runStart > 0 && HAN_CHAR_RE.test(codepoints[runStart - 1].ch)) runStart--;
  let runEnd = anchorCpIndex + 1;
  while (runEnd < codepoints.length && HAN_CHAR_RE.test(codepoints[runEnd].ch)) runEnd++;

  const maxSpan = Math.min(maxWordLength, runEnd - runStart);
  const hits: Array<{ word: string; start: number; end: number }> = [];
  const seen = new Set<string>();

  for (let length = maxSpan; length >= 1; length--) {
    for (let left = 0; left < length; left++) {
      const startIdx = anchorCpIndex - left;
      const endIdx = startIdx + length;
      if (startIdx < runStart || endIdx > runEnd) continue;
      const candidate = codepoints
        .slice(startIdx, endIdx)
        .map((c) => c.ch)
        .join('');
      if (!seen.has(candidate) && index.has(candidate)) {
        seen.add(candidate);
        hits.push({
          word: candidate,
          start: codepoints[startIdx].utf16Start,
          end: codepoints[endIdx - 1].utf16End
        });
      }
    }
  }

  if (hits.length > 0) {
    const primary = hits[0];
    const alternatives = hits.slice(1).map((h) => h.word);
    const entry = buildEntryFromRows(
      primary.word,
      index.get(primary.word)!,
      loaded,
      alternatives,
      uiLocale
    );
    return {
      entry,
      matchedWord: primary.word,
      start: primary.start,
      end: primary.end,
      alternatives,
      characters: entry.characters ?? []
    };
  }

  const anchor = codepoints[anchorCpIndex];
  const charEntry = buildCharacterEntry(anchor.ch, loaded);
  if (!charEntry) return;
  return {
    entry: undefined,
    matchedWord: anchor.ch,
    start: anchor.utf16Start,
    end: anchor.utf16End,
    alternatives: [],
    characters: [charEntry]
  };
}

function rowRank(row: DataRow, word: string): number {
  if (row[0] === word) return 0;
  const referenceOnly = row[2].every(([, definitions]) =>
    definitions.length > 0 &&
    definitions.every((definition) => /^(?:old |archaic )?variant of /.test(definition))
  );
  return referenceOnly ? 2 : 1;
}

function mergeReadings(first: DictionaryReading, second: DictionaryReading): DictionaryReading {
  const priority: Record<DictionaryReadingSource, number> = {
    editorial: 0,
    wiktionary: 1,
    cvdict: 2,
    machine: 3,
    cedict: 4
  };
  const preferred = priority[first.source] <= priority[second.source] ? first : second;
  const alternative = preferred === first ? second : first;
  const senses =
    preferred.source === 'cedict' && alternative.source === 'cedict'
      ? appendDistinctSenses(preferred.senses, alternative.senses)
      : preferred.source !== 'cedict' && alternative.source !== 'cedict'
        ? appendDistinctSenses(preferred.senses, alternative.senses)
        : preferred.senses;
  if (preferred.source === 'cedict') return { ...preferred, senses };
  const alternativeEnglish = alternative.source === 'cedict' ?
    alternative.senses.map(({ meaning }) => meaning) : alternative.english ?? [];
  return { ...preferred, senses, english: [...new Set([...(preferred.english ?? []), ...alternativeEnglish])] };
}

function getEnglishSourceLines(reading: DictionaryReading): string[] {
  if (reading.source === 'cedict') {
    return reading.senses.map(({ meaning }) => meaning);
  }
  if (reading.english?.length) {
    return filterClassifierDefinitions(reading.english).map((meaning) => formatDefinition(meaning));
  }
  return [];
}

export async function translateDictionarySenses(
  word: string, pinyin: string, translate: (text: string) => Promise<string>
): Promise<string[]> {
  const entry = await lookupCaptionDictionary(word);
  const reading = entry?.readings.find((item) => item.pinyin === pinyin);
  const english = reading ? getEnglishSourceLines(reading) : [];
  if (!reading || english.length === 0) throw new Error('Dictionary reading unavailable');
  const translated = (await translate(english.join('\n'))).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (translated.length !== english.length) throw new Error('Unexpected dictionary translation');
  return translated;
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

function toEnglishReading(reading: DictionaryReading): DictionaryReading {
  if (reading.source === 'cedict') return { ...reading };
  if (!reading.english?.length) return { ...reading };
  const senses = filterClassifierDefinitions(reading.english).map((meaning) => ({
    meaning: formatDefinition(meaning)
  }));
  return {
    pinyin: reading.pinyin,
    source: 'cedict',
    senses
  };
}

/**
 * Localizes Dictionary Entry readings into the target language (default Vietnamese)
 * with LRU caching: promotes offline CC-CEDICT English definitions when target is `en`,
 * preserves original English definitions for reference on non-`en` targets, and falls back
 * gracefully to offline English if machine translation is unavailable.
 */
export async function localizeDictionaryEntry(
  entry: DictionaryEntry,
  targetLang: string,
  translate: (text: string, sourceLang: 'en' | 'zh-TW') => Promise<string>
): Promise<DictionaryEntry> {
  const lang = (targetLang || 'vi').trim() || 'vi';
  if (lang.startsWith('en')) {
    return {
      ...entry,
      readings: entry.readings.map((reading) => toEnglishReading(reading))
    };
  }

  const isVietnamese = lang.startsWith('vi');
  const localizedReadings: DictionaryReading[] = entry.readings.map((r) => ({ ...r }));
  const uncachedIndices: Array<{
    index: number;
    cacheKey: string;
    lines: string[];
    originalEnglish: string[];
  }> = [];

  for (let i = 0; i < localizedReadings.length; i++) {
    const reading = localizedReadings[i];
    if (isVietnamese && reading.source !== 'cedict') continue;
    if (!isVietnamese && reading.source === 'machine') continue;

    const originalEnglish = getEnglishSourceLines(reading);
    const cacheKey = `${lang}|${entry.word}|${reading.pinyin}`;
    const cached = translatedSensesCache.get(cacheKey);
    if (cached && cached.length > 0) {
      localizedReadings[i] = {
        pinyin: reading.pinyin,
        source: 'machine',
        senses: cached.map((meaning) => ({ meaning })),
        ...(originalEnglish.length ? { english: originalEnglish } : {})
      };
      continue;
    }

    // Never leave Vietnamese curated senses on top for non-vi targets when offline.
    if (!isVietnamese && originalEnglish.length > 0) {
      localizedReadings[i] = {
        pinyin: reading.pinyin,
        source: 'cedict',
        senses: originalEnglish.map((meaning) => ({ meaning }))
      };
    }

    if (uncachedIndices.length < 2) {
      const lines = originalEnglish.slice(0, 6);
      if (lines.length > 0 || !isVietnamese) {
        uncachedIndices.push({ index: i, cacheKey, lines, originalEnglish });
      }
    }
  }

  if (uncachedIndices.length === 0) {
    return { ...entry, readings: localizedReadings };
  }

  const translatable = uncachedIndices.filter((u) => u.lines.length > 0);
  const allLines = translatable.flatMap((u) => u.lines);
  let batchTranslated: string[] = [];
  if (allLines.length > 0) {
    try {
      const raw = await translate(allLines.join('\n'), 'en');
      batchTranslated = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      batchTranslated = [];
    }
  }

  if (allLines.length > 0 && batchTranslated.length === allLines.length) {
    let offset = 0;
    for (const item of translatable) {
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
        ...(first.originalEnglish.length ? { english: first.originalEnglish } : {})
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
    const rawEnglish = reading ? getEnglishSourceLines(reading)[0] : undefined;
    const englishFallback = rawEnglish ? formatShortGloss(rawEnglish) : '';

    if (
      lang.startsWith('vi') &&
      reading &&
      (reading.source === 'editorial' || reading.source === 'wiktionary' || reading.source === 'cvdict') &&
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

const readingSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('zh-TW', { granularity: 'word' })
    : null;

function segmentHanRunWithDictionary(hanRun: string, index: Map<string, DataRow[]>): string[] {
  const rawSegments: string[] = [];
  if (readingSegmenter) {
    for (const part of readingSegmenter.segment(hanRun)) {
      if (part.segment) rawSegments.push(part.segment);
    }
  } else {
    rawSegments.push(...Array.from(hanRun));
  }

  // Merge adjacent single-character segments when they form an exact multi-character dictionary word
  // (e.g., 還 + 書 -> 還書) so compound readings take precedence over standalone polyphone defaults.
  const merged: string[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const cur = rawSegments[i];
    const next = rawSegments[i + 1];
    if (
      next &&
      Array.from(cur).length === 1 &&
      Array.from(next).length === 1 &&
      index.has(cur + next)
    ) {
      merged.push(cur + next);
      i += 1;
      continue;
    }
    merged.push(cur);
  }
  return merged;
}

function getPrimaryDictionaryPinyin(word: string, loaded: LoadedDictionary): string | null {
  const rows = loaded.index.get(word);
  if (!rows || rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => rowRank(a, word) - rowRank(b, word));
  const firstTuple = sorted[0]?.[2]?.[0];
  if (!firstTuple) return null;
  return toReading(sorted[0], firstTuple[0], firstTuple[1], firstTuple[2]).pinyin || null;
}

function getContextualPinyinFallback(hanRun: string, hanChars: string[], loaded: LoadedDictionary): string[] {
  const simpRun = toSimplifiedKey(hanRun);
  const simpChars = Array.from(simpRun);
  const rawArr =
    simpChars.length === hanChars.length
      ? pinyin(simpRun, { type: 'array', toneType: 'symbol' })
      : [];
  const aligned =
    rawArr.length === hanChars.length
      ? rawArr
      : hanChars.map((ch) => pinyin(toSimplifiedKey(ch), { type: 'array', toneType: 'symbol' })[0] ?? '');

  return aligned.map((py, idx) => {
    const ch = hanChars[idx];
    if (py && py !== ch && !HAN_CHAR_RE.test(py)) {
      return py.normalize('NFC');
    }
    return buildCharacterEntry(ch, loaded)?.readings[0] ?? '';
  });
}

function annotateSingleReadingText(
  text: string,
  mode: Exclude<ReadingMode, 'off'>,
  loaded: LoadedDictionary
): ReadingAnnotationToken[] {
  if (!text) return [];
  const characters = mode.endsWith('_char');
  const showPinyin = !mode.startsWith('han_viet');
  const showHanViet = !mode.startsWith('pinyin');
  const tokens: ReadingAnnotationToken[] = [];
  const codepoints = Array.from(text);

  let i = 0;
  while (i < codepoints.length) {
    if (!HAN_CHAR_RE.test(codepoints[i])) {
      let j = i + 1;
      while (j < codepoints.length && !HAN_CHAR_RE.test(codepoints[j])) j++;
      tokens.push({ text: codepoints.slice(i, j).join('') });
      i = j;
      continue;
    }

    let j = i + 1;
    while (j < codepoints.length && HAN_CHAR_RE.test(codepoints[j])) j++;
    const hanChars = codepoints.slice(i, j);
    const hanRun = hanChars.join('');
    const segments = segmentHanRunWithDictionary(hanRun, loaded.index);
    const fallbackPinyins =
      showPinyin ? getContextualPinyinFallback(hanRun, hanChars, loaded) : [];

    let cpCursor = 0;
    for (const seg of segments) {
      const segLen = Array.from(seg).length;
      const pinyin = !showPinyin ? '' :
        (segLen >= 2 ? getPrimaryDictionaryPinyin(seg, loaded) : null) ??
        fallbackPinyins.slice(cpCursor, cpCursor + segLen).filter(Boolean).join(' ');
      const hv = !showHanViet ? undefined :
        buildWordHanViet(seg, loaded.index.get(seg)?.[0]?.[0] ?? seg, loaded, []);
      // Split only after resolving the whole word so 行 in 銀行 stays háng.
      const syllables = pinyin.split(/\s+/);
      const readings = hv?.reading.split(/\s+/);
      const units = characters ? Array.from(seg) : [seg];
      units.forEach((unit, index) => {
        const token: ReadingAnnotationToken = { text: unit };
        const py = !characters ? pinyin : syllables.length === segLen
          ? syllables[index] : fallbackPinyins[cpCursor + index];
        if (py) token.reading = py;
        const vi = characters ? readings?.[index] : hv?.reading;
        if (hv && vi && vi !== '?') {
          token.hanVietSource = hv.source;
          if (showPinyin) token.hanViet = vi;
          else token.reading = vi;
        }
        tokens.push(token);
      });
      cpCursor += segLen;
    }
    i = j;
  }

  return tokens;
}

/**
 * Resolves offline Reading Mode annotations for a batch of webpage strings
 * with zero network calls, preserving original Chinese script and non-Han runs verbatim.
 */
export async function annotateReadingTexts(
  texts: string[],
  mode: Exclude<ReadingMode, 'off'>
): Promise<ReadingAnnotationToken[][]> {
  const loaded = await getDictionary();
  return texts.map((text) => annotateSingleReadingText(text, mode, loaded));
}
