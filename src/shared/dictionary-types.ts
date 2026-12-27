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
