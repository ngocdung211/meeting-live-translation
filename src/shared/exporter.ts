import { pinyin } from 'pinyin-pro';
import {
  ExportFormatOptions,
  MeetingSession,
  SavedVocabItem,
  TranscriptSegment
} from './types';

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

/**
 * Generates a clean Markdown document respecting `includePinyin` and `includeTranslation` options.
 */
export function buildMarkdownExport(
  session: MeetingSession,
  savedVocab: SavedVocabItem[] = [],
  options: ExportFormatOptions = {}
): string {
  const includePinyin = options.includePinyin ?? false;
  const includeTranslation = options.includeTranslation ?? true;

  const dateStr = formatDateISO(session.startedAt);
  const startClock = formatClockTime(session.startedAt);
  const endClock = formatClockTime(session.updatedAt || Date.now());
  const speakers = getUniqueSpeakers(session.segments);

  const lines: string[] = [
    `BIÊN BẢN PHỤ ĐỀ CUỘC HỌP GOOGLE MEET (${session.meetingCode})`,
    `====================================================`,
    `Tên phiên họp: ${session.title || `${dateStr} (${session.meetingCode})`}`,
    `Mã phòng họp: ${session.meetingCode}`,
    `Ngày họp: ${dateStr} (${startClock} – ${endClock})`,
    `Người phát biểu: ${speakers.length > 0 ? speakers.join(', ') : 'Không rõ'}`,
    `Tổng số đoạn thoại: ${session.segments.length}`,
    ''
  ];

  if (session.aiSummary?.trim()) {
    lines.push('--- TÓM TẮT & Ý CHÍNH ---', '', session.aiSummary.trim(), '', '----------------------------------------------------', '');
  }

  if (savedVocab.length > 0) {
    lines.push('--- TỪ VỰNG ĐÃ ĐÁNH DẤU ---', '');
    for (const v of savedVocab) {
      const lvl = v.level <= 6 ? `HSK ${v.level}` : 'Nâng cao';
      lines.push(`- ${v.surface} (${v.pinyin}) [${lvl}]: ${v.meaning}`);
    }
    lines.push('', '----------------------------------------------------', '');
  }

  lines.push('--- NỘI DUNG CHI TIẾT ---', '');

  for (const seg of session.segments) {
    const time = formatClockTime(seg.timestamp);
    if (!includePinyin && !includeTranslation) {
      lines.push(`[${time}] ${seg.speaker}: ${seg.sourceText}`, '');
      continue;
    }

    lines.push(`[${time}] ${seg.speaker}:`);
    const isZh = /[\u4e00-\u9fff]/.test(seg.sourceText) && !/[\u3040-\u30ff]/.test(seg.sourceText);
    const srcLabel = isZh ? '中文' : 'Gốc';
    lines.push(`  ${srcLabel}: ${seg.sourceText}`);

    if (includePinyin) {
      const py = resolvePinyinForExport(seg);
      if (py) {
        lines.push(`  Pinyin: ${py}`);
      }
    }

    if (includeTranslation) {
      lines.push(`  Dịch: ${seg.translatedText || '(Chưa dịch)'}`);
    }

    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Formats the meeting transcript optimized for Google NotebookLM, respecting
 * user's choice of whether to include Pinyin and/or Translation.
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

  const dateStr = formatDateISO(session.startedAt);
  const speakers = getUniqueSpeakers(session.segments);
  const cleanLabel = session.title?.trim() || `${dateStr} [${session.meetingCode}]`;
  const title = includeTranslation
    ? `Google Meet — ${cleanLabel} (Song ngữ)`
    : `Google Meet — ${cleanLabel}`;

  const header = [
    `# TÀI LIỆU NGUỒN CUỘC HỌP GOOGLE MEET: ${cleanLabel} (${session.meetingCode})`,
    `Ngày: ${dateStr} | Thời gian bắt đầu: ${formatClockTime(session.startedAt)}`,
    `Người phát biểu: ${speakers.join(', ') || 'Người tham gia'}`,
    ''
  ];

  if (includeTranslation) {
    header.push(
      '> Hướng dẫn ngữ cảnh cho NotebookLM: Tài liệu này là bản ghi lời thoại trực tiếp từ cuộc họp kèm bản dịch tương ứng. Khi trả lời câu hỏi hoặc tóm tắt, hãy đối chiếu cả câu gốc và bản dịch để đạt độ chính xác cao nhất.',
      ''
    );
  }

  if (session.aiSummary?.trim()) {
    header.push('## TÓM TẮT CUỘC HỌP', '', session.aiSummary.trim(), '');
  }

  if (savedVocab.length > 0) {
    header.push('## DANH SÁCH TỪ VỰNG ĐÃ ĐÁNH DẤU', '');
    for (const v of savedVocab) {
      const lvl = v.level <= 6 ? `HSK ${v.level}` : 'Chuyên ngành';
      header.push(`- ${v.surface} (${v.pinyin}) [${lvl}]: ${v.meaning}`);
    }
    header.push('');
  }

  header.push('## LỜI THOẠI THEO THỜI GIAN', '');

  const bodyLines: string[] = [];
  for (const seg of session.segments) {
    const time = formatClockTime(seg.timestamp);

    if (!includePinyin && !includeTranslation) {
      bodyLines.push(`[${time}] ${seg.speaker}: ${seg.sourceText}`);
      continue;
    }

    bodyLines.push(`[${time}] ${seg.speaker}:`);
    bodyLines.push(`  - Gốc: ${seg.sourceText}`);
    if (includePinyin) {
      const py = resolvePinyinForExport(seg);
      if (py) bodyLines.push(`  - Pinyin: ${py}`);
    }
    if (includeTranslation) {
      bodyLines.push(`  - Dịch: ${seg.translatedText || '(Đang dịch)'}`);
    }
    bodyLines.push('');
  }

  return {
    title,
    content: [...header, ...bodyLines].join('\n')
  };
}
