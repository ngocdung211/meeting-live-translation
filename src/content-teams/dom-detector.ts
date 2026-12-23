import { RawSpeakerRead } from '../shared/segmenter';

const TEAMS_CONTAINER_SELECTORS = [
  '[data-tid="closed-captions-renderer"]',
  '[data-tid="closed-caption-v2-window-wrapper"]',
  '[data-tid*="closed-caption"]',
  '[role="region"][aria-label*="caption" i]',
  '[role="region"][aria-label*="phụ đề" i]',
  '[role="region"][aria-label*="字幕"]'
];

const TEAMS_ITEM_SELECTORS = [
  '[data-tid="closed-caption-renderer-wrapper"]',
  '[data-tid="closed-caption-v2-item"]',
  '.fui-ChatMessageCompact',
  '[role="listitem"]'
];

const TEAMS_SPEAKER_SELECTORS = [
  '[data-tid="author"]',
  '[data-tid="closed-caption-author"]',
  '.ui-chat__message__author',
  '[class*="author" i]',
  '[class*="speaker" i]'
];

const TEAMS_TEXT_SELECTORS = [
  '[data-tid="closed-caption-text"]',
  '[data-tid="caption-text"]',
  '[class*="caption-text" i]',
  '.ui-chat__message__content'
];

const blockDomKeyMap = new WeakMap<Element, string>();
let blockCounter = 1;

function getBlockKey(el: Element): string {
  let key = blockDomKeyMap.get(el);
  if (!key) {
    key = `teams-b${blockCounter++}`;
    blockDomKeyMap.set(el, key);
  }
  return key;
}

function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function sanitizeMeetingToken(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned;
}

/**
 * Returns a `teams-`-prefixed meetingCode derived from the Teams Web URL,
 * or `teams-room` when no specific thread/meeting identifier is present.
 */
export function detectTeamsMeetingCode(urlString?: string): string {
  let url: URL;
  try {
    url = new URL(urlString ?? window.location.href);
  } catch {
    return 'teams-room';
  }

  const combined = `${url.pathname} ${url.hash} ${url.search}`;
  const threadMatch = combined.match(/19(?::|%3a)(?:meeting[_-])?([a-z0-9._-]+)/i);
  if (threadMatch?.[1]) {
    const token = sanitizeMeetingToken(threadMatch[1]);
    if (token) return `teams-${token}`;
  }

  const meetIdParam =
    url.searchParams.get('meetingId') ||
    url.searchParams.get('meeting') ||
    url.searchParams.get('callId');
  if (meetIdParam) {
    const token = sanitizeMeetingToken(meetIdParam);
    if (token) return `teams-${token}`;
  }

  const pathMatch = url.pathname.match(/\/(?:meet|meetup-join|v2)\/([^/?#]+)/i);
  if (pathMatch?.[1] && pathMatch[1].toLowerCase() !== 'conversations') {
    const token = sanitizeMeetingToken(pathMatch[1]);
    if (token) return `teams-${token}`;
  }

  return 'teams-room';
}

export function findTeamsCaptionContainer(customRoot?: Element | null): HTMLElement | null {
  if (customRoot && document.contains(customRoot)) {
    return customRoot as HTMLElement;
  }

  for (const selector of TEAMS_CONTAINER_SELECTORS) {
    const matches = document.querySelectorAll<HTMLElement>(selector);
    for (const el of matches) {
      if (el.closest('#mbt-overlay-host')) continue;
      // Avoid picking an empty child wrapper if a parent container is already matched cleanly.
      return el;
    }
  }
  return null;
}

function queryFirstText(root: Element, selectors: string[]): { el: Element | null; text: string } {
  for (const selector of selectors) {
    const el = root.querySelector(selector);
    if (el) {
      const text = normalizeText(el.textContent || '');
      if (text) return { el, text };
    }
  }
  return { el: null, text: '' };
}

export function extractTeamsSpeakerBlocks(container: HTMLElement): RawSpeakerRead[] {
  let items: HTMLElement[] = [];
  for (const selector of TEAMS_ITEM_SELECTORS) {
    const found = Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
      (el) => !el.closest('#mbt-overlay-host')
    );
    if (found.length > 0) {
      items = found;
      break;
    }
  }

  if (items.length === 0) {
    items = Array.from(container.children).filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement &&
        !child.closest('#mbt-overlay-host') &&
        normalizeText(child.textContent || '').length > 0
    );
  }

  if (items.length === 0) {
    const fallbackText = normalizeText(container.textContent || '');
    if (!fallbackText) return [];
    return [
      {
        blockKey: getBlockKey(container),
        speaker: 'Speaker',
        fullText: fallbackText
      }
    ];
  }

  const results: RawSpeakerRead[] = [];
  for (const item of items) {
    const speakerMatch = queryFirstText(item, TEAMS_SPEAKER_SELECTORS);
    const textMatch = queryFirstText(item, TEAMS_TEXT_SELECTORS);

    let fullText = textMatch.text;
    if (!fullText) {
      const raw = normalizeText(item.textContent || '');
      fullText = speakerMatch.text && raw.startsWith(speakerMatch.text)
        ? raw.slice(speakerMatch.text.length).trim()
        : raw;
    }
    if (!fullText) continue;

    const avatarImg = item.querySelector<HTMLImageElement>('img');
    results.push({
      blockKey: getBlockKey(item),
      speaker: speakerMatch.text || 'Speaker',
      avatarUrl: avatarImg?.src || undefined,
      fullText
    });
  }
  return results;
}

export function applyTeamsNativeCaptionVisibility(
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
