import { getTargetLanguageLabel, type UiLocale } from './types';

export type DictionaryReadingSource = 'editorial' | 'wiktionary' | 'cvdict' | 'machine' | 'cedict';
export type DictionaryExampleSource = 'editorial' | 'tatoeba';
export type DictionarySynonymSource = 'cow';

export interface DictionaryExample {
  chinese: string;
  vietnamese: string;
  pinyin?: string;
  source: DictionaryExampleSource;
}

export interface DictionarySynonymWord {
  word: string;
  traditional: string;
  simplified: string;
  pinyin?: string;
}

export interface DictionarySynonymGroup {
  synsetId: string;
  pos?: string;
  definition?: string;
  source: DictionarySynonymSource;
  words: DictionarySynonymWord[];
}

export interface DictionarySense {
  meaning: string;
  pos?: string;
  example?: [chinese: string, vietnamese: string];
  source?: DictionaryReadingSource;
}

export interface DictionaryReading {
  pinyin: string;
  source: DictionaryReadingSource;
  senses: DictionarySense[];
  english?: string[];
}

export interface HanVietCharPart {
  character: string;
  readings: string[];
  selected: string | null;
}

export interface HanVietReading {
  reading: string;
  source: 'curated' | 'character-derived';
  label: string;
  isTranslation: false;
  complete: boolean;
  perChar: HanVietCharPart[];
}

export interface CharacterRadical {
  number: number;
  glyph: string;
  simplified: boolean;
  residualStrokes: number;
}

export interface CharacterEntry {
  character: string;
  readings: string[];
  hanViet: string[];
  hanVietSource: 'unihan' | 'unihan-variant' | 'unknown';
  radical: CharacterRadical | null;
  strokeCount: number | null;
  meanings: string[];
  english: string[];
  traditionalVariants?: string[];
  simplifiedVariants?: string[];
  knownFields: {
    readings: boolean;
    hanViet: boolean;
    radical: boolean;
    strokeCount: boolean;
    meanings: boolean;
    english: boolean;
  };
}

export interface DictionaryEntry {
  word: string;
  traditional: string;
  simplified: string;
  readings: DictionaryReading[];
  hanViet?: HanVietReading;
  characters?: CharacterEntry[];
  alternatives?: string[];
  examples?: DictionaryExample[];
  synonyms?: DictionarySynonymGroup[];
}

export interface DictionarySpanMatch {
  entry?: DictionaryEntry;
  matchedWord: string;
  start: number;
  end: number;
  alternatives: string[];
  characters: CharacterEntry[];
}

export type CaptionMeaning = DictionaryEntry | { meaning: string; details: string[] };

/**
 * Orders dictionary readings so the contextual/preferred Pinyin comes first.
 * When `preferCurated` is true (default), machine-imported CC-CEDICT fallbacks
 * are placed after curated Vietnamese sources.
 */
export function sortDictionaryReadings(
  readings: DictionaryReading[],
  preferredPinyin?: string,
  options: { preferCurated?: boolean } = {}
): DictionaryReading[] {
  const pref = (preferredPinyin || '').trim();
  const preferCurated = options.preferCurated !== false;
  const rank = (reading: DictionaryReading) =>
    (pref && reading.pinyin === pref ? 0 : 1) +
    (preferCurated && reading.source === 'cedict' ? 2 : 0);
  return [...readings].sort((a, b) => rank(a) - rank(b));
}

export function filterClassifierDefinitions(definitions: string[]): string[] {
  const nonClassifiers = definitions.filter(
    (definition) => !definition.startsWith('CL:') && !definition.startsWith('LT:')
  );
  return nonClassifiers.length ? nonClassifiers : definitions;
}

export function formatHanVietLabel(
  source: HanVietReading['source'],
  uiLocale: UiLocale = 'vi'
): string {
  if (source === 'character-derived') {
    return uiLocale === 'en' ? 'Hán Việt (character-derived)' : 'Hán Việt (ghép theo chữ)';
  }
  return 'Hán Việt';
}

export function formatMachineReadingBadge(
  targetLang: string,
  uiLocale: UiLocale = 'vi'
): string {
  const lang = (targetLang || 'vi').trim() || 'vi';
  const label = getTargetLanguageLabel(lang, uiLocale);
  if (uiLocale === 'en') {
    return `${label} · machine`;
  }
  return lang.startsWith('vi') ? 'Dịch máy' : `${label} · dịch máy`;
}

export function getDictionaryTargetLabels(
  targetLang: string,
  uiLocale: UiLocale = 'vi'
): { targetLabel: string; targetLabelVi: string; translateButtonLabel: string } {
  const targetLabel = getTargetLanguageLabel(targetLang, uiLocale);
  const targetLabelVi = targetLabel.replace(/^Tiếng/, 'tiếng');
  const translateButtonLabel =
    uiLocale === 'en'
      ? `Translate meanings to ${targetLabel}`
      : `Dịch các nghĩa sang ${targetLabelVi}`;
  return { targetLabel, targetLabelVi, translateButtonLabel };
}

/**
 * Converts a non-CEDICT reading into a CC-CEDICT English reading when offline
 * English definitions exist, optionally formatting each definition string.
 */
export function toEnglishReading(
  reading: DictionaryReading,
  formatMeaning: (meaning: string) => string = (meaning) => meaning
): DictionaryReading {
  if (reading.source === 'cedict') return { ...reading };
  if (!reading.english?.length) return { ...reading };
  return {
    pinyin: reading.pinyin,
    source: 'cedict',
    senses: filterClassifierDefinitions(reading.english).map((meaning) => ({
      meaning: formatMeaning(meaning)
    }))
  };
}

/**
 * Ensures dictionary readings displayed for non-Vietnamese targets never keep
 * curated Vietnamese senses on top when offline CC-CEDICT English definitions exist.
 */
export function localizeEntryForDisplay(
  entry: DictionaryEntry,
  targetLang: string,
  options: { formatMeaning?: (meaning: string) => string } = {}
): DictionaryEntry {
  const lang = (targetLang || 'vi').trim() || 'vi';
  if (lang.startsWith('vi')) return entry;

  let changed = false;
  const readings = entry.readings.map((reading) => {
    if (reading.source === 'cedict') return reading;
    if (!lang.startsWith('en') && reading.source === 'machine') return reading;
    if (!reading.english?.length) return reading;
    changed = true;
    return toEnglishReading(reading, options.formatMeaning);
  });

  return changed ? { ...entry, readings } : entry;
}
