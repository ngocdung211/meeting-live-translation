import type { UiLocale } from './types';

export interface RawSpeakerRead {
  blockKey: string;
  speaker: string;
  avatarUrl?: string;
  fullText: string;
}

export interface EmittedSegment {
  id: string;
  speaker: string;
  avatarUrl?: string;
  sourceText: string;
  isFinal: boolean;
  timestamp: number;
}

const STRONG_END_RE = /[。？！?!；;\n]+/;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const ENGLISH_ABBREVIATIONS = new Set([
  'dr.',
  'mr.',
  'mrs.',
  'ms.',
  'prof.',
  'sr.',
  'jr.',
  'st.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'u.s.',
  'u.k.',
  'no.',
  'fig.',
  'inc.',
  'ltd.',
  'corp.'
]);

export function isAbbreviationAt(text: string, dotIndex: number): boolean {
  if (text[dotIndex] !== '.') return false;
  let start = dotIndex;
  while (start > 0 && !/\s/.test(text[start - 1])) {
    start -= 1;
  }
  const token = text
    .slice(start, dotIndex + 1)
    .replace(/^[^A-Za-z]+/, '')
    .toLowerCase();
  return ENGLISH_ABBREVIATIONS.has(token);
}

export interface SegmenterConfig {
  minSentences?: number; // Default 2
  minUnits?: number; // Default 12
  maxUnits?: number; // Scales dynamically from minUnits if omitted
  locale?: UiLocale;
}

const DEFAULT_SPEAKER_VI = 'Người nói';
const DEFAULT_SPEAKER_EN = 'Speaker';

export function getFallbackSpeakerLabel(locale: UiLocale = 'vi'): string {
  return locale === 'en' ? DEFAULT_SPEAKER_EN : DEFAULT_SPEAKER_VI;
}

export function resolveSpeakerLabel(speaker: string | undefined, locale: UiLocale = 'vi'): string {
  const trimmed = (speaker || '').trim();
  if (!trimmed || trimmed === DEFAULT_SPEAKER_VI || trimmed === DEFAULT_SPEAKER_EN) {
    return getFallbackSpeakerLabel(locale);
  }
  return trimmed;
}

// Smart grouping defaults (1 CJK char = 1 unit, ~2.6 Latin chars = 1 unit)
const DEFAULT_MIN_SENTENCES = 2;
const DEFAULT_MIN_UNITS = 12;

export function normalizeForMatch(text: string): string {
  return text
    .replace(/[\s\u3000。？！?!；;，,、：:."“”'‘’（）()【】\[\]-]/g, '')
    .toLowerCase();
}

/**
 * Computes effective reading length where 1 CJK character = 1.0 unit
 * and 1 Latin/alphabetic character = 0.38 units.
 */
export function getReadingUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    if ('。？！?!；;，,、：:."“”()（）'.includes(ch)) continue;
    units += CJK_CHAR_RE.test(ch) ? 1 : 0.38;
  }
  return units;
}

/**
 * Splits continuous caption text into comfortable multi-sentence reading blocks:
 * - Prefers grouping 2 sentences together before breaking.
 * - If 2 short sentences are still under `minUnits`, continues accumulating until long enough.
 * - Splits overly long unpunctuated run-on clauses at commas once accumulated units reach `2 * minUnits`.
 */
export function splitIntoSentences(
  rawText: string,
  config: SegmenterConfig = {}
): {
  sentences: string[];
  endsWithStrongPunct: boolean;
} {
  const minSentences = Math.max(1, config.minSentences ?? DEFAULT_MIN_SENTENCES);
  const minUnits = Math.max(4, config.minUnits ?? DEFAULT_MIN_UNITS);
  const singleLongThreshold = Math.max(minUnits + 10, Math.round(minUnits * 2.2));
  const commaBreakThreshold = minUnits * 2;

  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return { sentences: [], endsWithStrongPunct: false };
  }

  // Step 1: Extract atomic sentences and comma clauses (never slice mid-clause)
  const atomicParts: { text: string; kind: 'sentence' | 'comma' | 'trailing' }[] = [];
  let buf = '';

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    buf += ch;

    const isCjkStrong = '。？！?!；;\n'.includes(ch);
    const isLatinPeriod =
      ch === '.' &&
      !(
        i > 0 &&
        /\d/.test(cleaned[i - 1]) &&
        i + 1 < cleaned.length &&
        /\d/.test(cleaned[i + 1])
      ) &&
      !isAbbreviationAt(cleaned, i) &&
      (i === cleaned.length - 1 || cleaned[i + 1] === ' ');

    const isCjkComma = ch === '，';
    const isLatinComma =
      ch === ',' &&
      !(
        i > 0 &&
        /\d/.test(cleaned[i - 1]) &&
        i + 1 < cleaned.length &&
        /\d/.test(cleaned[i + 1])
      ) &&
      (i === cleaned.length - 1 || cleaned[i + 1] === ' ');

    if (isCjkStrong || isLatinPeriod) {
      const trimmed = buf.trim();
      if (trimmed) {
        atomicParts.push({ text: trimmed, kind: 'sentence' });
      }
      buf = '';
    } else if (isCjkComma || isLatinComma) {
      const trimmed = buf.trim();
      if (trimmed) {
        atomicParts.push({ text: trimmed, kind: 'comma' });
      }
      buf = '';
    }
  }

  const trailing = buf.trim();
  const endsWithStrongPunct =
    (STRONG_END_RE.test(cleaned[cleaned.length - 1] || '') ||
      (cleaned.endsWith('.') &&
        !/\d\.$/.test(cleaned) &&
        !isAbbreviationAt(cleaned, cleaned.length - 1))) &&
    trailing.length === 0;

  if (trailing) {
    atomicParts.push({ text: trailing, kind: 'trailing' });
  }

  // Step 2: Group atomic sentences into smart chunks according to user's `minSentences` & `minUnits`
  const groupedChunks: string[] = [];
  let accParts: string[] = [];
  let accSentenceCount = 0;
  let accUnits = 0;

  const hasCjkContent = CJK_CHAR_RE.test(cleaned);
  const joinSep = hasCjkContent ? '' : ' ';

  for (let i = 0; i < atomicParts.length; i++) {
    const item = atomicParts[i];
    const itemUnits = getReadingUnits(item.text);
    if (itemUnits === 0) continue;

    accParts.push(item.text);
    if (item.kind === 'sentence') {
      accSentenceCount += 1;
    }
    accUnits += itemUnits;

    const isReadyToBreak =
      (item.kind === 'sentence' &&
        ((accSentenceCount >= minSentences && accUnits >= minUnits) ||
          accUnits >= singleLongThreshold)) ||
      (item.kind === 'comma' && accUnits >= commaBreakThreshold);

    if (isReadyToBreak && i < atomicParts.length - 1) {
      groupedChunks.push(accParts.join(joinSep).trim());
      accParts = [];
      accSentenceCount = 0;
      accUnits = 0;
    }
  }

  if (accParts.length > 0) {
    groupedChunks.push(accParts.join(joinSep).trim());
  }

  return {
    sentences: groupedChunks.filter((s) => normalizeForMatch(s).length > 0),
    endsWithStrongPunct
  };
}

interface BlockTracker {
  blockKey: string;
  speaker: string;
  avatarUrl?: string;
  committedNorms: string[];
  nextSeq: number;
  liveId: string | null;
  liveText: string;
  liveStartedAt: number;
  lastUpdatedAt: number;
}

export class RollingCaptionProcessor {
  private blocks = new Map<string, BlockTracker>();
  private recentCommittedBySpeaker = new Map<string, { norm: string; ts: number }[]>();
  private meetingCode: string;
  private config: SegmenterConfig = {
    minSentences: DEFAULT_MIN_SENTENCES,
    minUnits: DEFAULT_MIN_UNITS
  };

  constructor(meetingCode: string, config?: SegmenterConfig) {
    this.meetingCode = meetingCode;
    if (config) this.config = { ...this.config, ...config };
  }

  public setMeetingCode(code: string): void {
    this.meetingCode = code;
  }

  public setConfig(config: SegmenterConfig): void {
    this.config = { ...this.config, ...config };
  }

  public processBlock(read: RawSpeakerRead, now = Date.now()): EmittedSegment[] {
    const emitted: EmittedSegment[] = [];
    const { sentences } = splitIntoSentences(read.fullText, this.config);
    if (sentences.length === 0) return emitted;

    let tracker = this.blocks.get(read.blockKey);
    if (!tracker) {
      tracker = {
        blockKey: read.blockKey,
        speaker: read.speaker || getFallbackSpeakerLabel(this.config.locale),
        avatarUrl: read.avatarUrl,
        committedNorms: [],
        nextSeq: 1,
        liveId: null,
        liveText: '',
        liveStartedAt: now,
        lastUpdatedAt: now
      };
      this.blocks.set(read.blockKey, tracker);
    }

    if (read.speaker) tracker.speaker = read.speaker;
    if (read.avatarUrl) tracker.avatarUrl = read.avatarUrl;
    tracker.lastUpdatedAt = now;

    const currentNorms = sentences.map(normalizeForMatch);

    // Align with already committed chunks (supports top-truncation by Meet AND prefix expansion if a short flushed tail grew)
    let startIdx = 0;
    if (tracker.committedNorms.length > 0) {
      const lastCommitted = tracker.committedNorms[tracker.committedNorms.length - 1];
      let foundIdx = -1;
      for (let i = currentNorms.length - 1; i >= 0; i--) {
        if (
          currentNorms[i] === lastCommitted ||
          (lastCommitted.length >= 8 &&
            currentNorms[i].length >= 8 &&
            currentNorms[i].startsWith(lastCommitted.slice(0, Math.min(14, lastCommitted.length))) &&
            Math.abs(currentNorms[i].length - lastCommitted.length) <= 3)
        ) {
          foundIdx = i;
          break;
        }
      }

      if (foundIdx !== -1) {
        startIdx = foundIdx + 1;
      } else {
        // Check if currentNorms[i] starts with lastCommitted (happens if speaker paused long, flushed a short chunk, then resumed!)
        for (let i = 0; i < currentNorms.length; i++) {
          if (lastCommitted.length >= 3 && currentNorms[i].startsWith(lastCommitted)) {
            // Strip already-flushed prefix from sentences[i] so we don't repeat it!
            const approxCut = findRawPrefixCut(sentences[i], lastCommitted);
            if (approxCut > 0 && approxCut < sentences[i].length) {
              sentences[i] = sentences[i].slice(approxCut).trim();
              currentNorms[i] = normalizeForMatch(sentences[i]);
              startIdx = i;
              break;
            }
          }
        }
        if (startIdx === 0) {
          for (
            let c = tracker.committedNorms.length - 2;
            c >= Math.max(0, tracker.committedNorms.length - 5);
            c--
          ) {
            const idx = currentNorms.lastIndexOf(tracker.committedNorms[c]);
            if (idx !== -1) {
              startIdx = idx + 1;
              break;
            }
          }
        }
      }
    }

    const unseenChunks = sentences.slice(startIdx).filter((s) => normalizeForMatch(s).length > 0);
    if (unseenChunks.length === 0) return emitted;

    const tailNormLen = normalizeForMatch(unseenChunks[unseenChunks.length - 1]).length;
    let commitCount = 0;
    if (unseenChunks.length >= 2) {
      commitCount = tailNormLen >= 2 ? unseenChunks.length - 1 : Math.max(0, unseenChunks.length - 2);
    }

    for (let i = 0; i < commitCount; i++) {
      const chunk = unseenChunks[i];
      const norm = normalizeForMatch(chunk);
      if (!norm) continue;

      if (this.isRecentlyCommittedDuplicate(tracker.speaker, norm, now)) {
        tracker.committedNorms.push(norm);
        continue;
      }

      const segId =
        tracker.liveId ?? `${this.meetingCode}-${tracker.blockKey}-s${tracker.nextSeq++}`;
      const segTs = tracker.liveId ? tracker.liveStartedAt : now;
      tracker.liveId = null;
      tracker.liveText = '';

      tracker.committedNorms.push(norm);
      this.recordCommitted(tracker.speaker, norm, now);

      emitted.push({
        id: segId,
        speaker: tracker.speaker,
        avatarUrl: tracker.avatarUrl,
        sourceText: chunk,
        isFinal: true,
        timestamp: segTs
      });
    }

    const remainingLive = unseenChunks.slice(commitCount).join(' ').trim();
    if (remainingLive && normalizeForMatch(remainingLive).length > 0) {
      if (!tracker.liveId) {
        tracker.liveId = `${this.meetingCode}-${tracker.blockKey}-s${tracker.nextSeq++}`;
        tracker.liveStartedAt = now;
      }
      if (tracker.liveText !== remainingLive) {
        tracker.liveText = remainingLive;
        emitted.push({
          id: tracker.liveId,
          speaker: tracker.speaker,
          avatarUrl: tracker.avatarUrl,
          sourceText: remainingLive,
          isFinal: false,
          timestamp: tracker.liveStartedAt
        });
      }
    }

    return emitted;
  }

  /**
   * Finalizes an idle live tail when the speaker stops speaking:
   * - If the live chunk is already comfortably long (>= 22 units), finalize after `normalIdleMs` (~2.6s).
   * - If the live chunk is still short (< 22 units), wait longer (`shortIdleMs` ~4.5s) so natural
   *   breathing pauses between sentences keep accumulating into the same block!
   */
  public flushIdle(now = Date.now(), normalIdleMs = 2600, shortIdleMs = 4500): EmittedSegment[] {
    const emitted: EmittedSegment[] = [];
    const minTarget = this.config.minUnits ?? DEFAULT_MIN_UNITS;
    for (const tracker of this.blocks.values()) {
      if (!tracker.liveId || !tracker.liveText) continue;
      const units = getReadingUnits(tracker.liveText);
      const requiredIdle = units >= minTarget ? normalIdleMs : shortIdleMs;

      if (now - tracker.lastUpdatedAt >= requiredIdle) {
        const norm = normalizeForMatch(tracker.liveText);
        if (norm && !this.isRecentlyCommittedDuplicate(tracker.speaker, norm, now)) {
          tracker.committedNorms.push(norm);
          this.recordCommitted(tracker.speaker, norm, now);
          emitted.push({
            id: tracker.liveId,
            speaker: tracker.speaker,
            avatarUrl: tracker.avatarUrl,
            sourceText: tracker.liveText,
            isFinal: true,
            timestamp: tracker.liveStartedAt
          });
        }
        tracker.liveId = null;
        tracker.liveText = '';
      }
    }
    return emitted;
  }

  /**
   * Immediately finalizes any active live tail segments (used on seek, navigation, or topic switch).
   */
  public flushAll(now = Date.now()): EmittedSegment[] {
    return this.flushIdle(now, 0, 0);
  }

  /**
   * Clears tracked speaker blocks and recent duplicate history across video/room transitions.
   */
  public reset(): void {
    this.blocks.clear();
    this.recentCommittedBySpeaker.clear();
  }

  private isRecentlyCommittedDuplicate(speaker: string, norm: string, now: number): boolean {
    const list = this.recentCommittedBySpeaker.get(speaker);
    if (!list) return false;
    return list.some((item) => now - item.ts < 25000 && item.norm === norm);
  }

  private recordCommitted(speaker: string, norm: string, now: number): void {
    const list = this.recentCommittedBySpeaker.get(speaker) || [];
    const filtered = list.filter((item) => now - item.ts < 30000);
    filtered.push({ norm, ts: now });
    this.recentCommittedBySpeaker.set(speaker, filtered);
  }
}

function findRawPrefixCut(rawSentence: string, normPrefix: string): number {
  let acc = '';
  for (let i = 0; i < rawSentence.length; i++) {
    acc = normalizeForMatch(rawSentence.slice(0, i + 1));
    if (acc === normPrefix) {
      // Also advance past any trailing punctuation/space right after the matched prefix
      let end = i + 1;
      while (end < rawSentence.length && /[\s。？！?!；;，,、：:.]/.test(rawSentence[end])) {
        end++;
      }
      return end;
    }
  }
  return 0;
}
