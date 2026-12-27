import { describe, expect, it } from 'vitest';
import { buildMarkdownExport, buildNotebookLMSource } from '../src/shared/exporter';
import { isValidNotebookLMUrl, MeetingSession } from '../src/shared/types';

const sampleSession: MeetingSession = {
  meetingCode: 'spk-fjkx-tis',
  title: 'Cuộc họp spk-fjkx-tis',
  startedAt: Date.UTC(2026, 10, 27, 3, 50, 0),
  updatedAt: Date.UTC(2026, 10, 27, 4, 20, 0),
  aiSummary: '### 1. Tóm tắt tổng quan\nThảo luận về hội chứng ngưng thở khi ngủ và chỉ số SpO2.',
  segments: [
    {
      id: '1',
      meetingCode: 'spk-fjkx-tis',
      speaker: 'Bạn',
      sourceText: '最好喝的東西好嗎？',
      translatedText: 'Điều tốt nhất để uống là gì?',
      pinyin: 'Zuì hǎo hē de dōngxī hǎo ma?',
      isFinal: true,
      status: 'done',
      engine: 'gemini',
      timestamp: Date.UTC(2026, 10, 27, 3, 50, 12)
    }
  ]
};

describe('exporter', () => {
  it('supports excluding Pinyin and/or Translation cleanly in Markdown & NotebookLM export', () => {
    // 1. Original Chinese ONLY (no Pinyin, no Translation)
    const mdOriginalOnly = buildMarkdownExport(sampleSession, [], {
      includePinyin: false,
      includeTranslation: false
    });
    expect(mdOriginalOnly).toContain('最好喝的東西好嗎？');
    expect(mdOriginalOnly).not.toContain('Zuì hǎo hē');
    expect(mdOriginalOnly).not.toContain('Điều tốt nhất để uống');

    const nbOriginalOnly = buildNotebookLMSource(sampleSession, [], {
      includePinyin: false,
      includeTranslation: false
    });
    expect(nbOriginalOnly.content).toContain('Bạn: 最好喝的東西好嗎？');
    expect(nbOriginalOnly.content).not.toContain('Zuì hǎo hē');
    expect(nbOriginalOnly.content).not.toContain('Điều tốt nhất để uống');

    // 2. Original + Translation (no Pinyin)
    const mdNoPinyin = buildMarkdownExport(sampleSession, [], {
      includePinyin: false,
      includeTranslation: true
    });
    expect(mdNoPinyin).toContain('最好喝的東西好嗎？');
    expect(mdNoPinyin).not.toContain('Zuì hǎo hē');
    expect(mdNoPinyin).toContain('Điều tốt nhất để uống là gì?');

    // 3. Full (Original + Pinyin + Translation)
    const mdFull = buildMarkdownExport(sampleSession, [], {
      includePinyin: true,
      includeTranslation: true
    });
    expect(mdFull).toContain('最好喝的東西好嗎？');
    expect(mdFull).toContain('Zuì hǎo hē de dōngxī hǎo ma?');
    expect(mdFull).toContain('Điều tốt nhất để uống là gì?');
  });

  it('validates both notebook.google.com and notebooklm.google.com URLs including /u/0/', () => {
    expect(
      isValidNotebookLMUrl('https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded')
    ).toBe(true);
    expect(
      isValidNotebookLMUrl('https://notebook.google.com/u/1/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded')
    ).toBe(true);
    expect(
      isValidNotebookLMUrl('https://notebooklm.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded')
    ).toBe(true);
    expect(isValidNotebookLMUrl('https://notebook.google.com/')).toBe(false);
  });

  it('localizes Markdown and NotebookLM export headers, metadata, placeholders, vocab tiers, and instructions by locale', () => {
    const emptyTransSession: MeetingSession = {
      meetingCode: 'abc-defg-hij',
      title: 'Weekly Sync',
      startedAt: Date.UTC(2026, 10, 27, 3, 50, 0),
      updatedAt: Date.UTC(2026, 10, 27, 4, 20, 0),
      aiSummary: 'Summary body',
      segments: [
        {
          id: '1',
          meetingCode: 'abc-defg-hij',
          speaker: '',
          sourceText: 'Hello team.',
          translatedText: '',
          isFinal: true,
          status: 'pending',
          timestamp: Date.UTC(2026, 10, 27, 3, 50, 12)
        }
      ]
    };
    const vocab = [
      {
        key: '缺氧',
        surface: '缺氧',
        simplified: '缺氧',
        pinyin: 'quē yǎng',
        level: 7,
        rank: 6000,
        meaning: 'hypoxia',
        count: 1,
        addedAt: Date.UTC(2026, 10, 27, 3, 50, 0)
      }
    ];

    const mdEn = buildMarkdownExport(emptyTransSession, vocab, {
      includePinyin: false,
      includeTranslation: true,
      locale: 'en'
    });
    expect(mdEn).toContain('MEETING CAPTIONS TRANSCRIPT (abc-defg-hij)');
    expect(mdEn).toContain('Session title: Weekly Sync');
    expect(mdEn).toContain('Meeting code: abc-defg-hij');
    expect(mdEn).toContain('Speakers: Unknown');
    expect(mdEn).toContain('Total segments: 1');
    expect(mdEn).toContain('--- SUMMARY & KEY POINTS ---');
    expect(mdEn).toContain('--- SAVED VOCABULARY ---');
    expect(mdEn).toContain('[Advanced]');
    expect(mdEn).toContain('--- FULL TRANSCRIPT ---');
    expect(mdEn).toContain('Source: Hello team.');
    expect(mdEn).toContain('Translation: (Not translated)');

    const nbEn = buildNotebookLMSource(emptyTransSession, vocab, {
      includePinyin: false,
      includeTranslation: true,
      locale: 'en'
    });
    expect(nbEn.title).toBe('Meeting — Weekly Sync (Bilingual)');
    expect(nbEn.content).toContain('# MEETING SOURCE TRANSCRIPT: Weekly Sync (abc-defg-hij)');
    expect(nbEn.content).toContain('Speakers: Participants');
    expect(nbEn.content).toContain('Context note for NotebookLM:');
    expect(nbEn.content).toContain('## MEETING SUMMARY');
    expect(nbEn.content).toContain('## SAVED VOCABULARY');
    expect(nbEn.content).toContain('[Specialized]');
    expect(nbEn.content).toContain('## CHRONOLOGICAL TRANSCRIPT');
    expect(nbEn.content).toContain('- Source: Hello team.');
    expect(nbEn.content).toContain('- Translation: (Pending translation)');

    const mdVi = buildMarkdownExport(emptyTransSession, vocab, {
      includePinyin: false,
      includeTranslation: true,
      locale: 'vi'
    });
    expect(mdVi).toContain('BIÊN BẢN PHỤ ĐỀ CUỘC HỌP (abc-defg-hij)');
    expect(mdVi).toContain('Người phát biểu: Không rõ');
    expect(mdVi).toContain('Dịch: (Chưa dịch)');

    const nbVi = buildNotebookLMSource(emptyTransSession, vocab, {
      includePinyin: false,
      includeTranslation: true,
      locale: 'vi'
    });
    expect(nbVi.title).toBe('Cuộc họp — Weekly Sync (Song ngữ)');
    expect(nbVi.content).toContain('Hướng dẫn ngữ cảnh cho NotebookLM:');
    expect(nbVi.content).toContain('- Dịch: (Đang dịch)');
  });
});

