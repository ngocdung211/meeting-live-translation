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
});
