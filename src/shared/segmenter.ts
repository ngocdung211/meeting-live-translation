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
const CLAUSE_BREAK_RE = /[，,、：:]/g;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

export interface SegmenterConfig {
  minSentences?: number; // Default 2
  minUnits?: number; // Default 12
  maxUnits?: number; // Scales dynamically from minUnits if omitted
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
 * - If 2 short sentences are still under `MIN_TWO_SENTENCE_UNITS` (~22 CJK chars),
 *   continues accumulating until long enough to avoid choppy 1-2 word breaks.
 * - Splits overly long unpunctuated run-on clauses cleanly at commas.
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
  const maxChunkUnits = Math.max(
    singleLongThreshold + 6,
    config.maxUnits ?? Math.round(minUnits * 3.4)
  );

  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return { sentences: [], endsWithStrongPunct: false };
  }

  // Step 1: Extract atomic sentences by terminal punctuation
  const atomicParts: { text: string; complete: boolean }[] = [];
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
      (i === cleaned.length - 1 || cleaned[i + 1] === ' ');

    if (isCjkStrong || isLatinPeriod) {
      const trimmed = buf.trim();
      if (trimmed) {
        for (const piece of splitLongClauseIfNeeded(trimmed, maxChunkUnits, minUnits)) {
          atomicParts.push({ text: piece, complete: true });
        }
      }
      buf = '';
    }
  }

  const trailing = buf.trim();
  const endsWithStrongPunct =
    (STRONG_END_RE.test(cleaned[cleaned.length - 1] || '') ||
      (cleaned.endsWith('.') && !/\d\.$/.test(cleaned))) &&
    trailing.length === 0;

  if (trailing) {
    const pieces = splitLongClauseIfNeeded(trailing, maxChunkUnits, minUnits);
    pieces.forEach((p, idx) => {
      atomicParts.push({
        text: p,
        complete: idx < pieces.length - 1
      });
    });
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

    if (accUnits >= Math.min(10, minUnits) && accUnits + itemUnits > maxChunkUnits) {
      groupedChunks.push(accParts.join(joinSep).trim());
      accParts = [];
      accSentenceCount = 0;
      accUnits = 0;
    }

    accParts.push(item.text);
    if (item.complete) {
      accSentenceCount += 1;
    }
    accUnits += itemUnits;

    const isReadyToBreak =
      item.complete &&
      ((accSentenceCount >= minSentences && accUnits >= minUnits) ||
        accUnits >= singleLongThreshold);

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

function splitLongClauseIfNeeded(
  text: string,
  maxUnits: number,
  minUnits = DEFAULT_MIN_UNITS
): string[] {
  if (getReadingUnits(text) <= maxUnits) {
    return [text];
  }

  const minClauseBreak = Math.max(6, Math.min(20, minUnits));
  const result: string[] = [];
  let remaining = text.trim();

  while (getReadingUnits(remaining) > maxUnits) {
    let splitIdx = -1;
    CLAUSE_BREAK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = CLAUSE_BREAK_RE.exec(remaining)) !== null) {
      const prefixUnits = getReadingUnits(remaining.slice(0, match.index + 1));
      if (prefixUnits >= minClauseBreak && prefixUnits <= maxUnits) {
        splitIdx = match.index + 1;
      } else if (prefixUnits > maxUnits) {
        if (splitIdx === -1 && prefixUnits <= maxUnits + 16) {
          splitIdx = match.index + 1;
        }
        break;
      }
    }

    if (splitIdx === -1) {
      const approxCharLimit = CJK_CHAR_RE.test(remaining)
        ? Math.max(16, Math.round(maxUnits))
        : Math.max(40, Math.round(maxUnits * 2.5));
      const spaceIdx = remaining.lastIndexOf(' ', approxCharLimit);
      splitIdx = spaceIdx >= 20 ? spaceIdx + 1 : Math.min(remaining.length, approxCharLimit);
    }

    const head = remaining.slice(0, splitIdx).trim();
    if (head) result.push(head);
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining) result.push(remaining);
  return result;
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
        speaker: read.speaker || 'Người nói',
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
