import { describe, expect, it } from 'vitest';
import type { VocabularyItem } from '../src/shared/types';
import { createVocabularyItemRecord } from '../src/shared/vocabulary';
import {
  exportVocabularyToCsv,
  exportVocabularyToJson,
  formatVocabularyForNotebookLM,
  formatVocabularyForQuizletAnki,
  parseAndValidateVocabularyImport
} from '../src/shared/vocabulary-io';

function sampleItem(overrides: Partial<Parameters<typeof createVocabularyItemRecord>[0]> = {}): VocabularyItem {
  return createVocabularyItemRecord(
    {
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng; năng lực tiềm ẩn',
      contextSentence: '這是一個很有潛力的市場。',
      createdAt: Date.UTC(2026, 11, 16, 10, 30, 0),
      ...overrides
    },
    { allowExistingSourceUrl: true }
  );
}

describe('Vocabulary JSON and UTF-8 CSV export & import', () => {
  it('exports versioned JSON with dates and never leaks API credentials', () => {
    const item = sampleItem({ sourceUrl: 'https://news.pts.org.tw/article/1' });
    const dirtyItem = {
      ...item,
      geminiApiKey: 'AIzaSecretKey123',
      groqApiKey: 'gsk_secret_456'
    } as unknown as VocabularyItem;

    const jsonText = exportVocabularyToJson([dirtyItem], new Date(Date.UTC(2026, 11, 16, 14, 0, 0)));
    expect(jsonText).not.toContain('AIzaSecretKey123');
    expect(jsonText).not.toContain('gsk_secret_456');

    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.exportedAt).toBe('2026-12-16T14:00:00.000Z');
    expect(parsed.exportedDate).toBe('2026-12-16');
    expect(parsed.itemCount).toBe(1);
    expect(parsed.items).toEqual([
      expect.objectContaining({
        id: item.id,
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        pinyin: 'qián lì',
        hanViet: 'tiềm lực',
        meaning: 'tiềm năng; năng lực tiềm ẩn',
        contextSentence: '這是一個很有潛力的市場。',
        sourceUrl: 'https://news.pts.org.tw/article/1',
        createdAt: Date.UTC(2026, 11, 16, 10, 30, 0),
        createdAtIso: '2026-12-16T10:30:00.000Z',
        updatedAtIso: '2026-12-16T10:30:00.000Z'
      })
    ]);
  });

  it('exports UTF-8 CSV with RFC 4180 quoting and spreadsheet formula-injection mitigation', () => {
    const quotedItem = sampleItem({
      word: '銀行',
      traditional: '銀行',
      simplified: '银行',
      pinyin: 'yín háng',
      hanViet: 'ngân hàng',
      meaning: 'ngân hàng, "nhà băng"\n(tổ chức tài chính)',
      contextSentence: '我去銀行, "ABC" 辦事。'
    });
    const injectionItem = sampleItem({
      word: '測試',
      pinyin: 'cè shì',
      meaning: '=HYPERLINK("http://evil.example","Click")',
      contextSentence: '+1+1',
      hanViet: '-SUM(A1:A2)'
    });
    const atItem: VocabularyItem = {
      ...sampleItem({
        word: '郵件',
        pinyin: 'yóu jiàn',
        meaning: '@IMPORTXML("http://evil.example","//a")'
      }),
      contextSentence: '\t=CMD()'
    };

    const csv = exportVocabularyToCsv([quotedItem, injectionItem, atItem]);
    expect(csv).not.toContain('AIza');
    const lines = csv.split('\n');
    expect(lines[0]).toBe(
      'word,traditional,simplified,pinyin,hanViet,meaning,contextSentence,sourceUrl,createdAt,updatedAt'
    );
    // Embedded quotes doubled and newlines preserved inside quotes
    expect(csv).toContain('"ngân hàng, ""nhà băng""\n(tổ chức tài chính)"');
    // Formula triggers prefixed with single quote
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.example"",""Click"")"`);
    expect(csv).toContain(`"'+1+1"`);
    expect(csv).toContain(`"'-SUM(A1:A2)"`);
    expect(csv).toContain(`"'@IMPORTXML(""http://evil.example"",""//a"")"`);
    expect(csv).toContain(`"'\t=CMD()"`);

    // Round-trip CSV import (including UTF-8 BOM)
    const preview = parseAndValidateVocabularyImport('\uFEFF' + csv, 'csv', []);
    expect(preview.errorCount).toBe(0);
    expect(preview.validItems).toHaveLength(3);
    expect(preview.validItems[0].meaning).toBe('ngân hàng, "nhà băng"\n(tổ chức tài chính)');
    expect(preview.validItems[1].meaning).toBe('=HYPERLINK("http://evil.example","Click")');
    expect(preview.validItems[1].hanViet).toBe('-SUM(A1:A2)');
    expect(preview.validItems[1].contextSentence).toBe('+1+1');
    expect(preview.validItems[2].meaning).toBe('@IMPORTXML("http://evil.example","//a")');
    expect(preview.validItems[2].contextSentence).toBe('=CMD()');

    // Re-importing exported CSV against the original items deduplicates cleanly
    const reimport = parseAndValidateVocabularyImport(csv, 'csv', [
      quotedItem,
      injectionItem,
      atItem
    ]);
    expect(reimport.errorCount).toBe(0);
    expect(reimport.validItems).toHaveLength(0);
    expect(reimport.duplicateCount).toBe(3);
    expect(reimport.canImport).toBe(false);
  });

  it('validates imports, previews counts and errors, rejects malformed records, and deduplicates without overwriting', () => {
    const existing = [
      sampleItem({
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        pinyin: 'qián lì',
        meaning: 'tiềm năng',
        contextSentence: 'Existing context.'
      })
    ];

    const rawJson = JSON.stringify({
      schemaVersion: 1,
      items: [
        // Duplicate of existing via Simplified variant + different whitespace/casing
        {
          word: '潜力',
          pinyin: ' Qián   lì ',
          meaning: 'Tiềm năng',
          contextSentence: 'Should NOT overwrite'
        },
        // Valid new item
        {
          word: '學習',
          traditional: '學習',
          simplified: '学习',
          pinyin: 'xué xí',
          hanViet: 'học tập',
          meaning: 'học tập',
          contextSentence: '我每天學習中文。',
          sourceUrl: 'javascript:alert(1)'
        },
        // Intra-file duplicate of 學習
        {
          word: '学习',
          pinyin: 'xué xí',
          meaning: 'học tập'
        },
        // Malformed: missing word
        {
          pinyin: 'wú xiào',
          meaning: 'missing word'
        },
        // Malformed: bare word without meaning/pinyin/hanViet
        {
          word: '空詞'
        },
        // Malformed: invalid createdAt
        {
          word: '錯誤',
          pinyin: 'cuò wù',
          meaning: 'lỗi',
          createdAt: 'not-a-valid-date'
        }
      ]
    });

    const preview = parseAndValidateVocabularyImport(rawJson, 'json', existing);
    expect(preview.totalRows).toBe(6);
    expect(preview.validItems).toHaveLength(1);
    expect(preview.validItems[0].word).toBe('學習');
    expect(preview.validItems[0].sourceUrl).toBeUndefined(); // javascript: stripped
    expect(preview.duplicateCount).toBe(2);
    expect(preview.errorCount).toBe(3);
    expect(preview.errors.map((e) => e.row)).toEqual([4, 5, 6]);
    expect(preview.canImport).toBe(true);

    // Completely malformed JSON or unsupported schemaVersion rejects cleanly
    const badJson = parseAndValidateVocabularyImport('{not valid json', 'json', existing);
    expect(badJson.canImport).toBe(false);
    expect(badJson.errorCount).toBeGreaterThan(0);
    expect(badJson.validItems).toHaveLength(0);

    const badSchema = parseAndValidateVocabularyImport(
      JSON.stringify({ schemaVersion: 99, items: [{ word: '好', meaning: 'tốt' }] }),
      'json',
      existing
    );
    expect(badSchema.canImport).toBe(false);
    expect(badSchema.errorCount).toBeGreaterThan(0);

    // Malformed CSV (unclosed quote / missing word header)
    const badCsvHeader = parseAndValidateVocabularyImport('pinyin,meaning\nhǎo,tốt', 'csv', existing);
    expect(badCsvHeader.canImport).toBe(false);
    expect(badCsvHeader.errorCount).toBeGreaterThan(0);

    const unclosedCsv = parseAndValidateVocabularyImport(
      'word,pinyin,meaning\n"好,hǎo,tốt',
      'csv',
      existing
    );
    expect(unclosedCsv.canImport).toBe(false);
    expect(unclosedCsv.errorCount).toBeGreaterThan(0);
  });
});

describe('Vocabulary study formatters (NotebookLM & Quizlet/Anki)', () => {
  it('formats vocabulary for NotebookLM in vi and en with script variants, study prompt, and no secret leaks', () => {
    const dirtyItem = {
      ...sampleItem({
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        pinyin: 'qián lì',
        hanViet: 'tiềm lực',
        meaning: 'tiềm năng; năng lực tiềm ẩn',
        contextSentence: '這是一個很有潛力的市場。',
        sourceUrl: 'https://private.example/secret-path'
      }),
      geminiApiKey: 'AIzaSecretLeak'
    } as unknown as VocabularyItem;
    const sameScriptItem = sampleItem({
      word: '你好',
      traditional: '你好',
      simplified: '你好',
      pinyin: 'nǐ hǎo',
      hanViet: '',
      meaning: 'xin chào',
      contextSentence: ''
    });

    const viDoc = formatVocabularyForNotebookLM([dirtyItem, sameScriptItem], 'vi');
    expect(viDoc.title).toContain('2');
    expect(viDoc.content).toContain('Flashcards');
    expect(viDoc.content).toContain('Quiz');
    expect(viDoc.content).toContain('Audio Overview');
    expect(viDoc.content).toContain('潛力');
    expect(viDoc.content).toContain('潜力');
    expect(viDoc.content).toContain('qián lì');
    expect(viDoc.content).toContain('tiềm lực');
    expect(viDoc.content).toContain('tiềm năng; năng lực tiềm ẩn');
    expect(viDoc.content).toContain('這是一個很有潛力的市場。');
    expect(viDoc.content).toContain('### 2. 你好');
    expect(viDoc.content).not.toContain('你好 (你好)');
    expect(viDoc.content).not.toContain('AIzaSecretLeak');
    expect(viDoc.content).not.toContain('private.example');

    const enDoc = formatVocabularyForNotebookLM([dirtyItem], 'en');
    expect(enDoc.title).toMatch(/1/);
    expect(enDoc.content).toContain('Flashcards');
    expect(enDoc.content).toContain('Quiz');
    expect(enDoc.content).toContain('Audio Overview');
    expect(enDoc.content).toContain('Meaning:');
    expect(enDoc.content).toContain('Context:');
    expect(enDoc.content).not.toContain('Nghĩa:');
  });

  it('formats 2-column TSV for Quizlet/Anki and sanitizes embedded tabs, CR, and LF', () => {
    const messyItem = sampleItem({
      word: '銀行',
      traditional: '銀行',
      simplified: '银行',
      pinyin: 'yín\tháng\n',
      hanViet: 'ngân\r\nhàng',
      meaning: 'ngân hàng\t"tổ chức\ntài chính"',
      contextSentence: '我去銀行\r\n辦事\t今天。'
    });
    const minimalItem = sampleItem({
      word: '好',
      traditional: '好',
      simplified: '好',
      pinyin: '',
      hanViet: '',
      meaning: 'tốt',
      contextSentence: ''
    });

    expect(formatVocabularyForQuizletAnki([])).toBe('');

    const tsv = formatVocabularyForQuizletAnki([messyItem, minimalItem]);
    expect(tsv).not.toContain('\r');
    const rows = tsv.split('\n');
    expect(rows).toHaveLength(2);

    // Exactly one tab separating front and back per row
    expect(rows[0].split('\t')).toEqual([
      '銀行 (yín háng)',
      'ngân hàng "tổ chức tài chính" · Hán Việt: ngân hàng · 我去銀行 辦事 今天。'
    ]);
    expect(rows[1].split('\t')).toEqual(['好', 'tốt']);
  });
});
