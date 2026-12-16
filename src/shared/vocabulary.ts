import * as OpenCCT2CN from 'opencc-js/t2cn';
import type { SaveVocabularyInput, VocabularyItem } from './types';

const toSimplified: (text: string) => string = OpenCCT2CN.Converter({ from: 'tw', to: 'cn' });

export function normalizeVocabularyText(text: string): string {
  return (text || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeVocabularyWord(word: string, simplified?: string): string {
  const base = (simplified || word || '').normalize('NFC').trim();
  if (!base) return '';
  return toSimplified(base).normalize('NFC').trim().toLowerCase().replace(/\s+/g, '');
}

export function resolveVocabularyVariants(
  word: string,
  traditional?: string,
  simplified?: string
): { word: string; traditional: string; simplified: string } {
  const cleanWord = (word || '').normalize('NFC').trim();
  const cleanTrad = (traditional || '').normalize('NFC').trim() || cleanWord;
  const cleanSimp =
    (simplified || '').normalize('NFC').trim() ||
    (cleanWord ? toSimplified(cleanWord).normalize('NFC') : '');
  return {
    word: cleanWord,
    traditional: cleanTrad,
    simplified: cleanSimp
  };
}

export function buildVocabularyDedupKey(
  input: Pick<SaveVocabularyInput, 'word' | 'traditional' | 'simplified' | 'pinyin' | 'meaning'>
): string {
  const normWord = normalizeVocabularyWord(input.word, input.simplified);
  const normReading = normalizeVocabularyText(input.pinyin || '');
  const normSense = normalizeVocabularyText(input.meaning || '');
  return `${normWord}\u0000${normReading}\u0000${normSense}`;
}

export function sanitizeVocabularySourceUrl(raw?: string): string | undefined {
  const trimmed = (raw || '').trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function normalizeForToneInsensitiveSearch(text: string): string {
  return (text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchesVocabularyQuery(item: VocabularyItem, rawQuery: string): boolean {
  const cleanQuery = normalizeVocabularyText(rawQuery);
  if (!cleanQuery) return true;

  const simpQuery = normalizeVocabularyWord(rawQuery);
  const toneQuery = normalizeForToneInsensitiveSearch(rawQuery);

  const exactFields = [
    item.word,
    item.traditional,
    item.simplified,
    item.pinyin,
    item.hanViet,
    item.meaning,
    item.contextSentence
  ];
  for (const field of exactFields) {
    if (!field) continue;
    const normField = normalizeVocabularyText(field);
    if (normField.includes(cleanQuery)) return true;
    if (simpQuery && normalizeVocabularyWord(field).includes(simpQuery)) return true;
    if (toneQuery && normalizeForToneInsensitiveSearch(field).includes(toneQuery)) return true;
  }
  return false;
}

export function createVocabularyItemRecord(
  input: SaveVocabularyInput,
  options: { captureSourceUrl?: boolean; allowExistingSourceUrl?: boolean } = {}
): VocabularyItem {
  const variants = resolveVocabularyVariants(input.word, input.traditional, input.simplified);
  if (!variants.word) {
    throw new Error('Vocabulary word must not be empty');
  }
  const pinyin = (input.pinyin || '').normalize('NFC').trim();
  const hanViet = (input.hanViet || '').normalize('NFC').trim();
  const meaning = (input.meaning || '').normalize('NFC').trim();
  const contextSentence = (input.contextSentence || '').normalize('NFC').trim();
  const now = Date.now();
  const createdAt =
    typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : now;
  const updatedAt =
    typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
      ? input.updatedAt
      : createdAt;

  const shouldKeepSourceUrl = options.captureSourceUrl === true || options.allowExistingSourceUrl === true;
  const sourceUrl = shouldKeepSourceUrl ? sanitizeVocabularySourceUrl(input.sourceUrl) : undefined;

  const id =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `vocab-${now}-${Math.random().toString(36).slice(2, 10)}`;

  return {
    id,
    dedupKey: buildVocabularyDedupKey({
      word: variants.word,
      traditional: variants.traditional,
      simplified: variants.simplified,
      pinyin,
      meaning
    }),
    word: variants.word,
    traditional: variants.traditional,
    simplified: variants.simplified,
    pinyin,
    hanViet,
    meaning,
    contextSentence,
    ...(sourceUrl ? { sourceUrl } : {}),
    createdAt,
    updatedAt
  };
}
