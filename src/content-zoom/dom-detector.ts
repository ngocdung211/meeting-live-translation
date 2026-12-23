import { RawSpeakerRead } from '../shared/segmenter';

const ZOOM_CONTAINER_SELECTORS = [
  '.live-transcription-subtitle__box',
  '#live-transcription-subtitle',
  '[class*="live-transcription-subtitle"]',
  '[class*="closed-caption-container"]',
  '[aria-label*="closed caption" i]',
  '[role="region"][aria-label*="caption" i]',
  '[role="region"][aria-label*="phụ đề" i]',
  '[role="region"][aria-label*="字幕"]'
];

const ZOOM_ITEM_SELECTORS = [
  '.live-transcription-subtitle__item',
  '[class*="caption-item"]',
  '[role="listitem"]'
];

const ZOOM_SPEAKER_SELECTORS = [
  '.live-transcription-subtitle__speaker',
  '.live-transcription-subtitle__name',
  '[class*="speaker" i]',
  '[class*="author" i]'
];

const ZOOM_TEXT_SELECTORS = [
  '.live-transcription-subtitle__text',
  '.live-transcription-subtitle__content',
  '[class*="subtitle__text" i]',
  '[class*="caption-text" i]'
];

const INLINE_SPEAKER_RE = /^([^:：\n]{1,40})[:：]\s*(.+)$/;

const blockDomKeyMap = new WeakMap<Element, string>();
let blockCounter = 1;

function getBlockKey(el: Element): string {
  let key = blockDomKeyMap.get(el);
  if (!key) {
    key = `zoom-b${blockCounter++}`;
    blockDomKeyMap.set(el, key);
  }
  return key;
}

function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function sanitizeMeetingToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/**
 * Returns a `zoom-`-prefixed meetingCode derived from `/wc/<id>/...` path
 * or `zoom-room` when no meeting ID is present in the URL.
 */
export function detectZoomMeetingCode(urlString?: string): string {
  let url: URL;
  try {
    url = new URL(urlString ?? window.location.href);
  } catch {
    return 'zoom-room';
  }

  const wcMatch = url.pathname.match(/\/wc\/([^/?#]+)/i);
  if (wcMatch?.[1] && !['join', 'home', 'leave'].includes(wcMatch[1].toLowerCase())) {
    const token = sanitizeMeetingToken(wcMatch[1]);
    if (token) return `zoom-${token}`;
  }

  const paramId =
    url.searchParams.get('meetingNumber') ||
    url.searchParams.get('mn') ||
    url.searchParams.get('confno');
  if (paramId) {
    const token = sanitizeMeetingToken(paramId);
    if (token) return `zoom-${token}`;
  }

  return 'zoom-room';
}

export function findZoomCaptionContainer(customRoot?: Element | null): HTMLElement | null {
  if (customRoot && document.contains(customRoot)) {
    return customRoot as HTMLElement;
  }

  for (const selector of ZOOM_CONTAINER_SELECTORS) {
    const matches = document.querySelectorAll<HTMLElement>(selector);
    for (const el of matches) {
      if (el.closest('#mbt-overlay-host')) continue;
      return el;
    }
  }
  return null;
}

function queryFirstText(root: Element, selectors: string[]): string {
  for (const selector of selectors) {
    const el = root.querySelector(selector);
    if (el) {
      const text = normalizeText(el.textContent || '');
      if (text) return text;
    }
  }
  return '';
}

function parseInlineSpeaker(raw: string): { speaker: string; text: string } {
  const cleaned = normalizeText(raw);
  const match = cleaned.match(INLINE_SPEAKER_RE);
  if (match && match[2].trim()) {
    return { speaker: match[1].trim(), text: match[2].trim() };
  }
  return { speaker: 'Speaker', text: cleaned };
}

export function extractZoomSpeakerBlocks(container: HTMLElement): RawSpeakerRead[] {
  let items: HTMLElement[] = [];
  for (const selector of ZOOM_ITEM_SELECTORS) {
    const found = Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
      (el) => !el.closest('#mbt-overlay-host')
    );
    if (found.length > 0) {
      items = found;
      break;
    }
  }

  if (items.length === 0) {
    const speaker = queryFirstText(container, ZOOM_SPEAKER_SELECTORS);
    const text = queryFirstText(container, ZOOM_TEXT_SELECTORS);
    if (text) {
      return [
        {
          blockKey: getBlockKey(container),
          speaker: speaker || 'Speaker',
          fullText: text
        }
      ];
    }
    const raw = normalizeText(container.textContent || '');
    if (!raw) return [];
    const parsed = speaker ? { speaker, text: raw.replace(speaker, '').trim() || raw } : parseInlineSpeaker(raw);
    return [
      {
        blockKey: getBlockKey(container),
        speaker: parsed.speaker,
        fullText: parsed.text
      }
    ];
  }

  const results: RawSpeakerRead[] = [];
  for (const item of items) {
    let speaker = queryFirstText(item, ZOOM_SPEAKER_SELECTORS);
    let fullText = queryFirstText(item, ZOOM_TEXT_SELECTORS);

    if (!fullText) {
      const raw = normalizeText(item.textContent || '');
      if (!raw) continue;
      if (speaker && raw.startsWith(speaker)) {
        fullText = raw.slice(speaker.length).replace(/^[:：]\s*/, '').trim();
      } else {
        const parsed = parseInlineSpeaker(raw);
        speaker = speaker || parsed.speaker;
        fullText = parsed.text;
      }
    }
    if (!fullText) continue;

    results.push({
      blockKey: getBlockKey(item),
      speaker: speaker || 'Speaker',
      fullText
    });
  }
  return results;
}

export function applyZoomNativeCaptionVisibility(
  container: HTMLElement | null,
  hide: boolean
): void {
  const prevHidden = document.querySelectorAll<HTMLElement>('[data-mbt-hidden="1"]');
  prevHidden.forEach((el) => {
    if (!hide || el !== container) {
      el.style.opacity = '';
      el.style.pointerEvents = '';
      delete el.dataset.mbtHidden;
      delete el.dataset.mbtCaptionSurface;
    }
  });

  if (container) {
    container.dataset.mbtCaptionSurface = 'true';
    if (hide) {
      container.style.opacity = '0.01';
      container.style.pointerEvents = 'none';
      container.dataset.mbtHidden = '1';
    }
  }
}
