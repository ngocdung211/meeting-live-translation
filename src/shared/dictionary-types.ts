export interface DictionarySense {
  meaning: string;
  pos?: string;
  example?: [chinese: string, vietnamese: string];
}

export interface DictionaryReading {
  pinyin: string;
  source: 'editorial' | 'wiktionary' | 'machine' | 'cedict';
  senses: DictionarySense[];
  english?: string[];
}

export interface DictionaryEntry {
  word: string;
  traditional: string;
  simplified: string;
  readings: DictionaryReading[];
}

export type CaptionMeaning = DictionaryEntry | { meaning: string; details: string[] };
