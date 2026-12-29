import type {
  SaveVocabularyInput,
  UiLocale,
  VocabularyImportError,
  VocabularyItem
} from './types';
import {
  buildVocabularyDedupKey,
  resolveVocabularyVariants,
  sanitizeVocabularySourceUrl
} from './vocabulary';

export const VOCABULARY_EXPORT_SCHEMA_VERSION = 1;

export interface ExportedVocabularyRecord {
  id: string;
  word: string;
  traditional: string;
  simplified: string;
  pinyin: string;
  hanViet: string;
  meaning: string;
  contextSentence: string;
  sourceUrl?: string;
  createdAt: number;
  createdAtIso: string;
  updatedAt: number;
  updatedAtIso: string;
}

export interface VocabularyJsonExport {
  schemaVersion: 1;
  exportedAt: string;
  exportedDate: string;
  itemCount: number;
  items: ExportedVocabularyRecord[];
}

export interface VocabularyImportPreview {
  format: 'json' | 'csv';
  totalRows: number;
  validItems: SaveVocabularyInput[];
  duplicateItems: SaveVocabularyInput[];
  duplicateCount: number;
  errorCount: number;
  errors: VocabularyImportError[];
  canImport: boolean;
}

const CSV_HEADERS = [
  'word',
  'traditional',
  'simplified',
  'pinyin',
  'hanViet',
  'meaning',
  'contextSentence',
  'sourceUrl',
  'createdAt',
  'updatedAt'
] as const;

const FORMULA_TRIGGER_RE = /^[\t\r ]*[=+\-@]|^[\t\r]/;

function toIsoSafe(ts: number): string {
  const valid = Number.isFinite(ts) ? ts : Date.now();
  return new Date(valid).toISOString();
}

export function exportVocabularyToJson(
  items: readonly VocabularyItem[],
  now: Date = new Date()
): string {
  // Explicitly allowlist vocabulary fields so settings or API credentials can never leak into exports.
  const safeItems: ExportedVocabularyRecord[] = items.map((item) => {
    const safeUrl = sanitizeVocabularySourceUrl(item.sourceUrl);
    const createdAt = Number.isFinite(item.createdAt) ? item.createdAt : now.getTime();
    const updatedAt = Number.isFinite(item.updatedAt) ? item.updatedAt : createdAt;
    return {
      id: String(item.id || ''),
      word: String(item.word || ''),
      traditional: String(item.traditional || item.word || ''),
      simplified: String(item.simplified || item.word || ''),
      pinyin: String(item.pinyin || ''),
      hanViet: String(item.hanViet || ''),
      meaning: String(item.meaning || ''),
      contextSentence: String(item.contextSentence || ''),
      ...(safeUrl ? { sourceUrl: safeUrl } : {}),
      createdAt,
      createdAtIso: toIsoSafe(createdAt),
      updatedAt,
      updatedAtIso: toIsoSafe(updatedAt)
    };
  });

  const exportedAt = now.toISOString();
  const payload: VocabularyJsonExport = {
    schemaVersion: VOCABULARY_EXPORT_SCHEMA_VERSION,
    exportedAt,
    exportedDate: exportedAt.slice(0, 10),
    itemCount: safeItems.length,
    items: safeItems
  };
  return JSON.stringify(payload, null, 2);
}

export function neutralizeCsvFormulaCell(raw: string): string {
  if (!raw) return '';
  return FORMULA_TRIGGER_RE.test(raw) ? `'${raw}` : raw;
}

export function unneutralizeCsvFormulaCell(raw: string): string {
  if (raw.startsWith("'") && FORMULA_TRIGGER_RE.test(raw.slice(1))) {
    return raw.slice(1);
  }
  return raw;
}

export function formatCsvCell(raw: string): string {
  const neutralized = neutralizeCsvFormulaCell(raw);
  if (
    neutralized.startsWith("'") ||
    /[",\r\n]/.test(neutralized) ||
    /^\s|\s$/.test(neutralized)
  ) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function exportVocabularyToCsv(items: readonly VocabularyItem[]): string {
  const rows: string[] = [CSV_HEADERS.join(',')];
  for (const item of items) {
    const safeUrl = sanitizeVocabularySourceUrl(item.sourceUrl) ?? '';
    const createdIso = toIsoSafe(item.createdAt);
    const updatedIso = toIsoSafe(item.updatedAt ?? item.createdAt);
    const cells = [
      item.word || '',
      item.traditional || item.word || '',
      item.simplified || item.word || '',
      item.pinyin || '',
      item.hanViet || '',
      item.meaning || '',
      item.contextSentence || '',
      safeUrl,
      createdIso,
      updatedIso
    ];
    rows.push(cells.map((cell) => formatCsvCell(String(cell))).join(','));
  }
  return rows.join('\n');
}

function parseTimestamp(value: unknown, fieldName: string): { ok: true; value?: number } | { ok: false; message: string } {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: undefined };
  }
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? { ok: true, value }
      : { ok: false, message: `Invalid ${fieldName} timestamp` };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return { ok: true, value: undefined };
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num)) return { ok: true, value: num };
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return { ok: true, value: parsed };
    }
    return { ok: false, message: `Invalid ${fieldName} date` };
  }
  return { ok: false, message: `Invalid ${fieldName} type` };
}

function readOptionalString(
  obj: Record<string, unknown>,
  keys: string[],
  fieldLabel: string
): { ok: true; value?: string } | { ok: false; message: string } {
  for (const key of keys) {
    if (!(key in obj) || obj[key] === undefined || obj[key] === null) continue;
    if (typeof obj[key] !== 'string') {
      return { ok: false, message: `Field "${fieldLabel}" must be a string` };
    }
    return { ok: true, value: obj[key] as string };
  }
  return { ok: true, value: undefined };
}

function validateRecordObject(
  raw: unknown,
  rowNum: number
): { ok: true; input: SaveVocabularyInput } | { ok: false; error: VocabularyImportError } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: { row: rowNum, message: 'Record must be an object' } };
  }
  const obj = raw as Record<string, unknown>;

  const wordRes = readOptionalString(obj, ['word', 'headword', 'surface'], 'word');
  if (!wordRes.ok) return { ok: false, error: { row: rowNum, message: wordRes.message } };
  const word = (wordRes.value || '').normalize('NFC').trim();
  if (!word) {
    return { ok: false, error: { row: rowNum, message: 'Missing required "word"' } };
  }

  const tradRes = readOptionalString(obj, ['traditional', 'trad'], 'traditional');
  if (!tradRes.ok) return { ok: false, error: { row: rowNum, message: tradRes.message } };
  const simpRes = readOptionalString(obj, ['simplified', 'simp'], 'simplified');
  if (!simpRes.ok) return { ok: false, error: { row: rowNum, message: simpRes.message } };
  const pinyinRes = readOptionalString(obj, ['pinyin', 'reading'], 'pinyin');
  if (!pinyinRes.ok) return { ok: false, error: { row: rowNum, message: pinyinRes.message } };
  const hvRes = readOptionalString(obj, ['hanViet', 'han_viet', 'hanviet'], 'hanViet');
  if (!hvRes.ok) return { ok: false, error: { row: rowNum, message: hvRes.message } };
  const meaningRes = readOptionalString(obj, ['meaning', 'sense', 'definition'], 'meaning');
  if (!meaningRes.ok) return { ok: false, error: { row: rowNum, message: meaningRes.message } };
  const ctxRes = readOptionalString(
    obj,
    ['contextSentence', 'context_sentence', 'context'],
    'contextSentence'
  );
  if (!ctxRes.ok) return { ok: false, error: { row: rowNum, message: ctxRes.message } };
  const urlRes = readOptionalString(obj, ['sourceUrl', 'source_url'], 'sourceUrl');
  if (!urlRes.ok) return { ok: false, error: { row: rowNum, message: urlRes.message } };

  const pinyin = (pinyinRes.value || '').normalize('NFC').trim();
  const hanViet = (hvRes.value || '').normalize('NFC').trim();
  const meaning = (meaningRes.value || '').normalize('NFC').trim();
  if (!meaning && !pinyin && !hanViet) {
    return {
      ok: false,
      error: { row: rowNum, message: 'Entry must include at least meaning, pinyin, or hanViet' }
    };
  }

  const createdRes = parseTimestamp(obj.createdAt ?? obj.created_at ?? obj.createdAtIso, 'createdAt');
  if (!createdRes.ok) return { ok: false, error: { row: rowNum, message: createdRes.message } };
  const updatedRes = parseTimestamp(obj.updatedAt ?? obj.updated_at ?? obj.updatedAtIso, 'updatedAt');
  if (!updatedRes.ok) return { ok: false, error: { row: rowNum, message: updatedRes.message } };

  const variants = resolveVocabularyVariants(word, tradRes.value, simpRes.value);
  const safeUrl = sanitizeVocabularySourceUrl(urlRes.value);

  return {
    ok: true,
    input: {
      word: variants.word,
      traditional: variants.traditional,
      simplified: variants.simplified,
      pinyin,
      hanViet,
      meaning,
      contextSentence: (ctxRes.value || '').normalize('NFC').trim(),
      ...(safeUrl ? { sourceUrl: safeUrl } : {}),
      ...(createdRes.value !== undefined ? { createdAt: createdRes.value } : {}),
      ...(updatedRes.value !== undefined ? { updatedAt: updatedRes.value } : {})
    }
  };
}

function parseRfc4180Csv(text: string): { ok: true; rows: string[][] } | { ok: false; message: string } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      fieldStarted = false;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1;
      }
      row.push(field);
      if (row.length > 1 || row[0] !== '') {
        rows.push(row);
      }
      row = [];
      field = '';
      fieldStarted = false;
    } else {
      field += ch;
      fieldStarted = true;
    }
  }

  if (inQuotes) {
    return { ok: false, message: 'Malformed CSV: unclosed quoted field' };
  }

  if (fieldStarted || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') {
      rows.push(row);
    }
  }

  return { ok: true, rows };
}

function normalizeCsvHeader(rawHeader: string): string {
  const key = rawHeader.trim().toLowerCase().replace(/[\s_-]+/g, '');
  switch (key) {
    case 'word':
    case 'headword':
    case 'surface':
      return 'word';
    case 'traditional':
    case 'trad':
      return 'traditional';
    case 'simplified':
    case 'simp':
      return 'simplified';
    case 'pinyin':
    case 'reading':
      return 'pinyin';
    case 'hanviet':
      return 'hanViet';
    case 'meaning':
    case 'sense':
    case 'definition':
      return 'meaning';
    case 'contextsentence':
    case 'context':
      return 'contextSentence';
    case 'sourceurl':
      return 'sourceUrl';
    case 'createdat':
    case 'createdatiso':
      return 'createdAt';
    case 'updatedat':
    case 'updatedatiso':
      return 'updatedAt';
    default:
      return rawHeader.trim();
  }
}

export function detectVocabularyImportFormat(filename: string, content: string): 'json' | 'csv' {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.json')) return 'json';
  const stripped = content.replace(/^\uFEFF/, '').trimStart();
  return stripped.startsWith('{') || stripped.startsWith('[') ? 'json' : 'csv';
}

export function parseAndValidateVocabularyImport(
  rawContent: string,
  format: 'json' | 'csv',
  existingItems: readonly Pick<VocabularyItem, 'dedupKey' | 'word' | 'traditional' | 'simplified' | 'pinyin' | 'meaning'>[]
): VocabularyImportPreview {
  const stripped = (rawContent || '').replace(/^\uFEFF/, '');
  const emptyPreview = (errors: VocabularyImportError[], totalRows = 0): VocabularyImportPreview => ({
    format,
    totalRows,
    validItems: [],
    duplicateItems: [],
    duplicateCount: 0,
    errorCount: errors.length,
    errors,
    canImport: false
  });

  if (!stripped.trim()) {
    return emptyPreview([{ row: 0, message: 'Import content is empty' }]);
  }

  const candidateRecords: Array<{ row: number; record: unknown }> = [];
  const errors: VocabularyImportError[] = [];

  if (format === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripped);
    } catch {
      return emptyPreview([{ row: 0, message: 'Malformed JSON syntax' }]);
    }

    let rawList: unknown;
    if (Array.isArray(parsed)) {
      rawList = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (obj.schemaVersion !== undefined && obj.schemaVersion !== VOCABULARY_EXPORT_SCHEMA_VERSION) {
        return emptyPreview([
          {
            row: 0,
            message: `Unsupported schemaVersion: ${String(obj.schemaVersion)}`
          }
        ]);
      }
      rawList = obj.items ?? obj.entries ?? obj.vocabulary;
    }

    if (!Array.isArray(rawList)) {
      return emptyPreview([{ row: 0, message: 'JSON must contain an "items" array' }]);
    }

    rawList.forEach((rec, idx) => {
      candidateRecords.push({ row: idx + 1, record: rec });
    });
  } else {
    const csvRes = parseRfc4180Csv(stripped);
    if (!csvRes.ok) {
      return emptyPreview([{ row: 0, message: csvRes.message }]);
    }
    if (csvRes.rows.length < 2) {
      return emptyPreview([{ row: 0, message: 'CSV must include a header row and at least one data row' }]);
    }

    const headers = csvRes.rows[0].map(normalizeCsvHeader);
    if (!headers.includes('word')) {
      return emptyPreview([{ row: 1, message: 'CSV header is missing required "word" column' }]);
    }
    if (!headers.includes('meaning') && !headers.includes('pinyin') && !headers.includes('hanViet')) {
      return emptyPreview([
        { row: 1, message: 'CSV header must include "meaning", "pinyin", or "hanViet"' }
      ]);
    }

    for (let i = 1; i < csvRes.rows.length; i += 1) {
      const cells = csvRes.rows[i];
      const rowNum = i + 1;
      if (cells.length !== headers.length) {
        errors.push({
          row: rowNum,
          message: `Expected ${headers.length} columns, found ${cells.length}`
        });
        continue;
      }
      const obj: Record<string, string> = {};
      headers.forEach((header, colIdx) => {
        if (header) obj[header] = unneutralizeCsvFormulaCell(cells[colIdx]);
      });
      candidateRecords.push({ row: rowNum, record: obj });
    }
  }

  const totalRows = candidateRecords.length + errors.length;
  const existingKeys = new Set(
    existingItems.map((item) => item.dedupKey || buildVocabularyDedupKey(item))
  );
  const seenKeys = new Set<string>();
  const validItems: SaveVocabularyInput[] = [];
  const duplicateItems: SaveVocabularyInput[] = [];

  for (const { row, record } of candidateRecords) {
    const validated = validateRecordObject(record, row);
    if (!validated.ok) {
      errors.push(validated.error);
      continue;
    }
    const key = buildVocabularyDedupKey(validated.input);
    if (existingKeys.has(key) || seenKeys.has(key)) {
      duplicateItems.push(validated.input);
      continue;
    }
    seenKeys.add(key);
    validItems.push(validated.input);
  }

  errors.sort((a, b) => a.row - b.row);

  return {
    format,
    totalRows,
    validItems,
    duplicateItems,
    duplicateCount: duplicateItems.length,
    errorCount: errors.length,
    errors,
    canImport: validItems.length > 0
  };
}

function sanitizeTsvCell(raw: string): string {
  return String(raw || '').replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatHeadwordWithVariants(item: Pick<VocabularyItem, 'word' | 'traditional' | 'simplified'>): string {
  const word = String(item.word || '').trim();
  const trad = String(item.traditional || '').trim();
  const simp = String(item.simplified || '').trim();
  if (trad && simp && trad !== simp) {
    const primary = word || trad;
    const alt = primary === trad ? simp : trad;
    return `${primary} (${alt})`;
  }
  return word || trad || simp;
}

/**
 * Formats saved Vocabulary Items into a structured Markdown/text study sheet
 * tailored for NotebookLM Flashcards, Quiz, and Audio Overview generation.
 */
export function formatVocabularyForNotebookLM(
  items: readonly VocabularyItem[],
  locale: UiLocale = 'vi'
): { title: string; content: string } {
  const isEn = locale === 'en';
  const count = items.length;
  const title = isEn
    ? `Chinese Vocabulary Sheet (${count} items)`
    : `Sổ từ vựng tiếng Trung (${count} từ)`;

  const headerLines = isEn
    ? [
        `# ${title}`,
        `Total saved items: ${count}`,
        '> Study prompt for NotebookLM: Use this vocabulary sheet to create Flashcards (Chinese + Pinyin on front; Hán Việt, meaning, and example context on back), a short Quiz testing usage in context, and a conversational Audio Overview reviewing pronunciation and distinctions between words.',
        ''
      ]
    : [
        `# ${title}`,
        `Tổng số mục từ vựng: ${count}`,
        '> Gợi ý học tập cho NotebookLM: Hãy dùng danh sách từ vựng này để tạo Flashcards (mặt trước: chữ Hán + Pinyin; mặt sau: âm Hán Việt, nghĩa và câu ngữ cảnh), bài kiểm tra Quiz ngắn theo ngữ cảnh và Audio Overview giúp luyện nghe, phát âm và phân biệt cách dùng từ.',
        ''
      ];

  const blocks = items.map((item, idx) => {
    const heading = formatHeadwordWithVariants(item);
    const lines = [`### ${idx + 1}. ${heading}`];
    const pinyin = String(item.pinyin || '').trim();
    const hanViet = String(item.hanViet || '').trim();
    const meaning = String(item.meaning || '').trim();
    const context = String(item.contextSentence || '').trim();

    if (pinyin) lines.push(`- Pinyin: ${pinyin}`);
    if (hanViet) lines.push(`- Hán Việt: ${hanViet}`);
    if (meaning) lines.push(`- ${isEn ? 'Meaning' : 'Nghĩa'}: ${meaning}`);
    if (context) lines.push(`- ${isEn ? 'Context' : 'Ngữ cảnh'}: ${context}`);
    return lines.join('\n');
  });

  const content = [...headerLines, blocks.join('\n\n')].join('\n').trimEnd();
  return { title, content };
}

/**
 * Formats saved Vocabulary Items into 2-column TSV rows safe for Quizlet Import
 * and Anki (`Word (Pinyin)\tMeaning · Hán Việt: ... · Context`), replacing any
 * embedded tabs, CR, or LF inside cells so rows never break.
 */
export function formatVocabularyForQuizletAnki(items: readonly VocabularyItem[]): string {
  const rows: string[] = [];
  for (const item of items) {
    const word = sanitizeTsvCell(item.word || item.traditional || item.simplified || '');
    if (!word) continue;
    const pinyin = sanitizeTsvCell(item.pinyin);
    const hanViet = sanitizeTsvCell(item.hanViet);
    const meaning = sanitizeTsvCell(item.meaning);
    const context = sanitizeTsvCell(item.contextSentence);

    const front = pinyin ? `${word} (${pinyin})` : word;
    const backParts: string[] = [];
    if (meaning) backParts.push(meaning);
    if (hanViet) backParts.push(`Hán Việt: ${hanViet}`);
    if (context) backParts.push(context);
    rows.push(`${front}\t${backParts.join(' · ')}`);
  }
  return rows.join('\n');
}
