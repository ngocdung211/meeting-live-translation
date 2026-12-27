import { getReadingUnits } from '../shared/segmenter';

const YT_ID_RE = /^[a-zA-Z0-9_-]{6,20}$/;
const CJK_ANY_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const CJK_START_RE = /^[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const CJK_END_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]$/;
const HIDDEN_YT_STYLE_ID = 'mbt-hide-yt-captions-style';

export interface YouTubeStreamUpdate {
  blockKey: string;
  fullText: string;
  breakBefore: boolean;
}

/**
 * Extracts a stable `yt-<videoId>` session identifier on YouTube watch, live,
 * Shorts, and embed routes, returning empty string on non-video browse pages.
 */
export function detectYouTubeVideoId(
  loc: Pick<Location, 'pathname' | 'search'> = window.location
): string {
  const path = loc.pathname || '';
  if (path === '/watch' || path === '/watch/') {
    const params = new URLSearchParams(loc.search || '');
    const v = params.get('v')?.trim() || '';
    return YT_ID_RE.test(v) ? `yt-${v}` : '';
  }

  const routeMatch = path.match(/^\/(?:live|shorts|embed)\/([a-zA-Z0-9_-]{6,20})(?:\/|$)/);
  if (routeMatch && YT_ID_RE.test(routeMatch[1])) {
    return `yt-${routeMatch[1]}`;
  }

  return '';
}

export function getYouTubeVideoSpeaker(doc: Document = document): string {
  const el = doc.querySelector<HTMLElement>('#owner #channel-name a, ytd-channel-name a');
  const name = (el?.textContent || '').replace(/\s+/g, ' ').trim();
  return name || 'YouTube';
}

export function isYouTubeAdPlaying(doc: Document = document): boolean {
  return Boolean(
    doc.querySelector('.html5-video-player.ad-showing, .html5-video-player.ad-interrupting')
  );
}

export function getYouTubeSubtitlesButton(doc: Document = document): HTMLButtonElement | null {
  return doc.querySelector<HTMLButtonElement>(
    '#movie_player .ytp-subtitles-button, .html5-video-player .ytp-subtitles-button'
  );
}

export function getYouTubeCaptionState(doc: Document = document): 'on' | 'off' | 'unavailable' {
  const btn = getYouTubeSubtitlesButton(doc);
  if (!btn) return 'unavailable';
  if (
    btn.disabled ||
    btn.getAttribute('aria-disabled') === 'true' ||
    btn.style.display === 'none' ||
    doc.defaultView?.getComputedStyle(btn)?.display === 'none'
  ) {
    return 'unavailable';
  }
  return btn.getAttribute('aria-pressed') === 'true' ? 'on' : 'off';
}

export function triggerYouTubeCaptionsButton(doc: Document = document): boolean {
  if (getYouTubeCaptionState(doc) === 'unavailable') {
    return false;
  }
  const btn = getYouTubeSubtitlesButton(doc);
  if (!btn) return false;
  btn.click();
  return true;
}

export function findYouTubeCaptionContainer(doc: Document = document): HTMLElement | null {
  return doc.querySelector<HTMLElement>(
    '#movie_player .ytp-caption-window-container, .html5-video-player .ytp-caption-window-container'
  );
}

function cleanCaptionPiece(raw: string): string {
  return raw
    .replace(/\u200b/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function extractYouTubeCaptionText(container: HTMLElement): string {
  const visualLines = Array.from(container.querySelectorAll<HTMLElement>('.caption-visual-line'));
  if (visualLines.length > 0) {
    const lines: string[] = [];
    for (const line of visualLines) {
      const segments = Array.from(line.querySelectorAll<HTMLElement>('.ytp-caption-segment'));
      const raw =
        segments.length > 0
          ? segments.map((seg) => seg.textContent || '').join('')
          : line.textContent || '';
      const cleaned = cleanCaptionPiece(raw);
      if (cleaned) lines.push(cleaned);
    }
    return lines.join('\n');
  }

  const segments = Array.from(container.querySelectorAll<HTMLElement>('.ytp-caption-segment'));
  if (segments.length > 0) {
    const joined = segments.map((seg) => seg.textContent || '').join('');
    return cleanCaptionPiece(joined);
  }

  return '';
}

export function applyYouTubeNativeCaptionVisibility(
  hideNative: boolean,
  doc: Document = document
): void {
  let styleEl = doc.getElementById(HIDDEN_YT_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = HIDDEN_YT_STYLE_ID;
    doc.head.appendChild(styleEl);
  }
  if (styleEl) {
    // Keep opacity tiny rather than display:none so YouTube continues updating caption DOM nodes.
    styleEl.textContent = `
      html[data-mbt-hide-yt-captions="1"] .ytp-caption-window-container {
        opacity: 0.001 !important;
        pointer-events: none !important;
      }
    `;
  }

  if (hideNative) {
    doc.documentElement.dataset.mbtHideYtCaptions = '1';
  } else {
    delete doc.documentElement.dataset.mbtHideYtCaptions;
  }
}

function joinCaptionParts(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  if (CJK_END_RE.test(left) || CJK_START_RE.test(right)) {
    return `${left}${right}`;
  }
  return `${left} ${right}`;
}

function findSuffixPrefixOverlap(prev: string, next: string): number {
  if (!prev || !next) return 0;
  if (next.startsWith(prev)) return prev.length;
  if (prev.endsWith(next)) return next.length;

  const hasCjk = CJK_ANY_RE.test(prev + next);
  const minLen = hasCjk ? 2 : 5;
  const maxLen = Math.min(prev.length, next.length);

  for (let len = maxLen; len >= minLen; len--) {
    const prevStart = prev.length - len;
    if (!hasCjk) {
      if (prevStart > 0 && !/\s/.test(prev[prevStart - 1])) continue;
      if (len < next.length && !/\s/.test(next[len])) continue;
    }
    if (next.startsWith(prev.slice(prevStart))) {
      return len;
    }
  }

  return 0;
}

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) {
    i++;
  }
  return i;
}

function extractTrailingUnpunctuatedTail(text: string): string {
  let lastBreak = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ('。？！?!；;'.includes(ch)) {
      lastBreak = i;
    } else if (
      ch === '.' &&
      !(i > 0 && /\d/.test(text[i - 1]) && i + 1 < text.length && /\d/.test(text[i + 1])) &&
      (i === text.length - 1 || text[i + 1] === ' ')
    ) {
      lastBreak = i;
    }
  }
  return lastBreak >= 0 ? text.slice(lastBreak + 1).trim() : text.trim();
}

function endsWithStrongPunctuation(text: string): boolean {
  return (
    /[。？！?!；;]$/.test(text) ||
    (text.endsWith('.') && !/\d\.$/.test(text))
  );
}

/**
 * Normalizes both YouTube auto-generated 2-line roll-up ASR captions and
 * manual SRT/VTT cue replacements into clean progressive block feeds for RollingCaptionProcessor.
 */
export class YouTubeCaptionStream {
  private prevWindowText = '';
  private buffer = '';
  private blockCounter = 1;

  public reset(): void {
    this.prevWindowText = '';
    this.buffer = '';
    this.blockCounter += 1;
  }

  public ingest(
    rawWindowText: string,
    options?: { minUnits?: number }
  ): YouTubeStreamUpdate | null {
    const lines = rawWindowText
      .split(/\r?\n/)
      .map((line) => cleanCaptionPiece(line))
      .filter(Boolean);
    let flat = '';
    for (const line of lines) {
      flat = joinCaptionParts(flat, line);
    }
    if (!flat) return null;

    const minUnits = Math.max(6, options?.minUnits ?? 12);
    const maxUnpunctuatedUnits = Math.max(20, minUnits * 2);

    if (!this.prevWindowText) {
      this.prevWindowText = flat;
      this.buffer = flat;
      return {
        blockKey: `yt-b${this.blockCounter}`,
        fullText: this.buffer,
        breakBefore: false
      };
    }

    if (flat === this.prevWindowText) {
      return null;
    }

    const overlap = findSuffixPrefixOverlap(this.prevWindowText, flat);
    if (overlap > 0) {
      const delta = flat.slice(overlap).trim();
      this.prevWindowText = flat;
      if (!delta) return null;

      const tail = extractTrailingUnpunctuatedTail(this.buffer);
      const shouldRotateLongBuffer =
        this.buffer.length > 1600 && endsWithStrongPunctuation(this.buffer);

      if (getReadingUnits(tail) >= maxUnpunctuatedUnits || shouldRotateLongBuffer) {
        this.blockCounter += 1;
        this.buffer = delta;
        return {
          blockKey: `yt-b${this.blockCounter}`,
          fullText: this.buffer,
          breakBefore: true
        };
      }

      this.buffer = joinCaptionParts(this.buffer, delta);
      return {
        blockKey: `yt-b${this.blockCounter}`,
        fullText: this.buffer,
        breakBefore: false
      };
    }

    // Check for minor ASR tail correction before treating as an unrelated cue replacement.
    const hasCjk = CJK_ANY_RE.test(this.prevWindowText + flat);
    const minRevisionPrefix = hasCjk ? 3 : 8;
    const cpl = commonPrefixLength(this.prevWindowText, flat);
    if (
      cpl >= minRevisionPrefix &&
      cpl >= Math.min(this.prevWindowText.length, flat.length) * 0.6 &&
      this.buffer.endsWith(this.prevWindowText)
    ) {
      this.buffer =
        this.buffer.slice(0, this.buffer.length - this.prevWindowText.length) + flat;
      this.prevWindowText = flat;
      return {
        blockKey: `yt-b${this.blockCounter}`,
        fullText: this.buffer,
        breakBefore: false
      };
    }

    const prevEndsStrong = endsWithStrongPunctuation(this.buffer);
    const prevUnits = getReadingUnits(this.buffer);
    this.prevWindowText = flat;

    if (prevUnits >= minUnits || prevEndsStrong) {
      this.blockCounter += 1;
      this.buffer = flat;
      return {
        blockKey: `yt-b${this.blockCounter}`,
        fullText: this.buffer,
        breakBefore: true
      };
    }

    // Separate short cues with a space so adjacent CJK lines don't fuse into false compounds.
    this.buffer = `${this.buffer} ${flat}`;
    return {
      blockKey: `yt-b${this.blockCounter}`,
      fullText: this.buffer,
      breakBefore: false
    };
  }
}
