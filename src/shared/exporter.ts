import { pinyin } from 'pinyin-pro';
import {
  ExportFormatOptions,
  MeetingSession,
  SavedVocabItem,
  TranscriptSegment,
  UiLocale
} from './types';

const EXPORT_STRINGS: Record<
  'vi' | 'en',
  {
    mdHeading: (code: string) => string;
    mdSessionTitle: string;
    mdMeetingCode: string;
    mdDate: string;
    mdSpeakers: string;
    mdUnknownSpeaker: string;
    mdTotalSegments: string;
    mdSummaryHeading: string;
    mdVocabHeading: string;
    mdAdvancedTier: string;
    mdTranscriptHeading: string;
    sourceLabel: string;
    translationLabel: string;
    notTranslated: string;
    nbTitle: (label: string, bilingual: boolean) => string;
    nbHeading: (label: string, code: string) => string;
    nbDate: string;
    nbStartTime: string;
    nbSpeakers: string;
    nbParticipants: string;
    nbContextNote: string;
    nbSummaryHeading: string;
    nbVocabHeading: string;
    nbSpecializedTier: string;
    nbTranscriptHeading: string;
    pendingTranslation: string;
  }
> = {
  vi: {
    mdHeading: (code) => `BIÊN BẢN PHỤ ĐỀ CUỘC HỌP (${code})`,
    mdSessionTitle: 'Tên phiên họp',
    mdMeetingCode: 'Mã phòng họp',
    mdDate: 'Ngày họp',
    mdSpeakers: 'Người phát biểu',
    mdUnknownSpeaker: 'Không rõ',
    mdTotalSegments: 'Tổng số đoạn thoại',
    mdSummaryHeading: '--- TÓM TẮT & Ý CHÍNH ---',
    mdVocabHeading: '--- TỪ VỰNG ĐÃ ĐÁNH DẤU ---',
    mdAdvancedTier: 'Nâng cao',
    mdTranscriptHeading: '--- NỘI DUNG CHI TIẾT ---',
    sourceLabel: 'Gốc',
    translationLabel: 'Dịch',
    notTranslated: '(Chưa dịch)',
    nbTitle: (label, bilingual) =>
      bilingual ? `Cuộc họp — ${label} (Song ngữ)` : `Cuộc họp — ${label}`,
    nbHeading: (label, code) => `# TÀI LIỆU NGUỒN CUỘC HỌP: ${label} (${code})`,
    nbDate: 'Ngày',
    nbStartTime: 'Thời gian bắt đầu',
    nbSpeakers: 'Người phát biểu',
    nbParticipants: 'Người tham gia',
    nbContextNote:
      '> Hướng dẫn ngữ cảnh cho NotebookLM: Tài liệu này là bản ghi lời thoại trực tiếp từ cuộc họp kèm bản dịch tương ứng. Khi trả lời câu hỏi hoặc tóm tắt, hãy đối chiếu cả câu gốc và bản dịch để đạt độ chính xác cao nhất.',
    nbSummaryHeading: '## TÓM TẮT CUỘC HỌP',
    nbVocabHeading: '## DANH SÁCH TỪ VỰNG ĐÃ ĐÁNH DẤU',
    nbSpecializedTier: 'Chuyên ngành',
    nbTranscriptHeading: '## LỜI THOẠI THEO THỜI GIAN',
    pendingTranslation: '(Đang dịch)'
  },
  en: {
    mdHeading: (code) => `MEETING CAPTIONS TRANSCRIPT (${code})`,
    mdSessionTitle: 'Session title',
    mdMeetingCode: 'Meeting code',
    mdDate: 'Date',
    mdSpeakers: 'Speakers',
    mdUnknownSpeaker: 'Unknown',
    mdTotalSegments: 'Total segments',
    mdSummaryHeading: '--- SUMMARY & KEY POINTS ---',
    mdVocabHeading: '--- SAVED VOCABULARY ---',
    mdAdvancedTier: 'Advanced',
    mdTranscriptHeading: '--- FULL TRANSCRIPT ---',
    sourceLabel: 'Source',
    translationLabel: 'Translation',
    notTranslated: '(Not translated)',
    nbTitle: (label, bilingual) =>
      bilingual ? `Meeting — ${label} (Bilingual)` : `Meeting — ${label}`,
    nbHeading: (label, code) => `# MEETING SOURCE TRANSCRIPT: ${label} (${code})`,
    nbDate: 'Date',
    nbStartTime: 'Start time',
    nbSpeakers: 'Speakers',
    nbParticipants: 'Participants',
    nbContextNote:
      '> Context note for NotebookLM: This document is a live meeting transcript paired with its translations. When answering questions or summarizing, cross-reference both the source text and the translation for highest accuracy.',
    nbSummaryHeading: '## MEETING SUMMARY',
    nbVocabHeading: '## SAVED VOCABULARY',
    nbSpecializedTier: 'Specialized',
    nbTranscriptHeading: '## CHRONOLOGICAL TRANSCRIPT',
    pendingTranslation: '(Pending translation)'
  }
};

export function formatClockTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatDateISO(ts: number): string {
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getUniqueSpeakers(segments: TranscriptSegment[]): string[] {
  const set = new Set<string>();
  for (const s of segments) {
    if (s.speaker?.trim()) set.add(s.speaker.trim());
  }
  return Array.from(set);
}

function resolvePinyinForExport(seg: TranscriptSegment): string {
  if (seg.pinyin?.trim()) return seg.pinyin.trim();
  if (/[\u4e00-\u9fff]/.test(seg.sourceText) && !/[\u3040-\u30ff]/.test(seg.sourceText)) {
    return pinyin(seg.sourceText, { toneType: 'symbol' });
  }
  return '';
}

function resolveExportLocale(locale?: UiLocale): 'vi' | 'en' {
  return locale === 'en' ? 'en' : 'vi';
}

/**
 * Generates a clean Markdown document respecting `includePinyin`, `includeTranslation`, and `locale` options.
 */
export function buildMarkdownExport(
  session: MeetingSession,
  savedVocab: SavedVocabItem[] = [],
  options: ExportFormatOptions = {}
): string {
  const includePinyin = options.includePinyin ?? false;
  const includeTranslation = options.includeTranslation ?? true;
  const s = EXPORT_STRINGS[resolveExportLocale(options.locale)];

  const dateStr = formatDateISO(session.startedAt);
  const startClock = formatClockTime(session.startedAt);
  const endClock = formatClockTime(session.updatedAt || Date.now());
  const speakers = getUniqueSpeakers(session.segments);

  const lines: string[] = [
    s.mdHeading(session.meetingCode),
    `====================================================`,
    `${s.mdSessionTitle}: ${session.title || `${dateStr} (${session.meetingCode})`}`,
    `${s.mdMeetingCode}: ${session.meetingCode}`,
    `${s.mdDate}: ${dateStr} (${startClock} – ${endClock})`,
    `${s.mdSpeakers}: ${speakers.length > 0 ? speakers.join(', ') : s.mdUnknownSpeaker}`,
    `${s.mdTotalSegments}: ${session.segments.length}`,
    ''
  ];

  if (session.aiSummary?.trim()) {
    lines.push(
      s.mdSummaryHeading,
      '',
      session.aiSummary.trim(),
      '',
      '----------------------------------------------------',
      ''
    );
  }

  if (savedVocab.length > 0) {
    lines.push(s.mdVocabHeading, '');
    for (const v of savedVocab) {
      const lvl = v.level <= 6 ? `HSK ${v.level}` : s.mdAdvancedTier;
      lines.push(`- ${v.surface} (${v.pinyin}) [${lvl}]: ${v.meaning}`);
    }
    lines.push('', '----------------------------------------------------', '');
  }

  lines.push(s.mdTranscriptHeading, '');

  for (const seg of session.segments) {
    const time = formatClockTime(seg.timestamp);
    if (!includePinyin && !includeTranslation) {
      lines.push(`[${time}] ${seg.speaker}: ${seg.sourceText}`, '');
      continue;
    }

    lines.push(`[${time}] ${seg.speaker}:`);
    const isZh = /[\u4e00-\u9fff]/.test(seg.sourceText) && !/[\u3040-\u30ff]/.test(seg.sourceText);
    const srcLabel = isZh ? '中文' : s.sourceLabel;
    lines.push(`  ${srcLabel}: ${seg.sourceText}`);

    if (includePinyin) {
      const py = resolvePinyinForExport(seg);
      if (py) {
        lines.push(`  Pinyin: ${py}`);
      }
    }

    if (includeTranslation) {
      lines.push(`  ${s.translationLabel}: ${seg.translatedText || s.notTranslated}`);
    }

    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Formats the meeting transcript optimized for Google NotebookLM, respecting
 * user's choice of `includePinyin`, `includeTranslation`, and `locale`.
 */
export function buildNotebookLMSource(
  session: MeetingSession,
  savedVocab: SavedVocabItem[] = [],
  options: ExportFormatOptions = {}
): {
  title: string;
  content: string;
} {
  const includePinyin = options.includePinyin ?? false;
  const includeTranslation = options.includeTranslation ?? true;
  const s = EXPORT_STRINGS[resolveExportLocale(options.locale)];

  const dateStr = formatDateISO(session.startedAt);
  const speakers = getUniqueSpeakers(session.segments);
  const cleanLabel = session.title?.trim() || `${dateStr} [${session.meetingCode}]`;
  const title = s.nbTitle(cleanLabel, includeTranslation);

  const header = [
    s.nbHeading(cleanLabel, session.meetingCode),
    `${s.nbDate}: ${dateStr} | ${s.nbStartTime}: ${formatClockTime(session.startedAt)}`,
    `${s.nbSpeakers}: ${speakers.join(', ') || s.nbParticipants}`,
    ''
  ];

  if (includeTranslation) {
    header.push(s.nbContextNote, '');
  }

  if (session.aiSummary?.trim()) {
    header.push(s.nbSummaryHeading, '', session.aiSummary.trim(), '');
  }

  if (savedVocab.length > 0) {
    header.push(s.nbVocabHeading, '');
    for (const v of savedVocab) {
      const lvl = v.level <= 6 ? `HSK ${v.level}` : s.nbSpecializedTier;
      header.push(`- ${v.surface} (${v.pinyin}) [${lvl}]: ${v.meaning}`);
    }
    header.push('');
  }

  header.push(s.nbTranscriptHeading, '');

  const bodyLines: string[] = [];
  for (const seg of session.segments) {
    const time = formatClockTime(seg.timestamp);

    if (!includePinyin && !includeTranslation) {
      bodyLines.push(`[${time}] ${seg.speaker}: ${seg.sourceText}`);
      continue;
    }

    bodyLines.push(`[${time}] ${seg.speaker}:`);
    bodyLines.push(`  - ${s.sourceLabel}: ${seg.sourceText}`);
    if (includePinyin) {
      const py = resolvePinyinForExport(seg);
      if (py) bodyLines.push(`  - Pinyin: ${py}`);
    }
    if (includeTranslation) {
      bodyLines.push(`  - ${s.translationLabel}: ${seg.translatedText || s.pendingTranslation}`);
    }
    bodyLines.push('');
  }

  return {
    title,
    content: [...header, ...bodyLines].join('\n')
  };
}
