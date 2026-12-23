const EXTENSION_HOST_SELECTOR = [
  '#mbt-overlay-host',
  '#mbt-notebooklm-helper-host',
  '#mbt-web-learning-host',
  '[data-mbt-extension-ui="true"]'
].join(', ');

const YOUTUBE_CAPTION_SELECTOR = [
  '.ytp-caption-window-container',
  '.caption-window',
  '.ytp-caption-segment',
  '.caption-visual-line'
].join(', ');

const MEETING_CAPTION_SELECTOR = [
  '[data-tid="closed-captions-renderer"]',
  '[data-tid="closed-caption-v2-window-wrapper"]',
  '[data-tid*="closed-caption"]',
  '.live-transcription-subtitle__box',
  '#live-transcription-subtitle',
  '[class*="live-transcription-subtitle"]'
].join(', ');

const MEET_CAPTION_ARIA_KEYWORDS = [
  'caption',
  'captions',
  'phụ đề',
  'phu de',
  '字幕',
  'subtítulo',
  'subtitulo',
  'sous-titre',
  'untertitel',
  '자막',
  'คำบรรยาย'
];

const NON_CONTENT_SELECTOR = [
  'input',
  'textarea',
  'select',
  'option',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  'code',
  'pre',
  'kbd',
  'samp',
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'video',
  'audio',
  'iframe',
  'object',
  'embed',
  'rt',
  'rp',
  '[hidden]',
  '[aria-hidden="true"]'
].join(', ');

function isElementHiddenByStyle(
  el: Element,
  win?: Window,
  hiddenStyleCache?: WeakMap<Element, boolean>
): boolean {
  const targetWin = win ?? el.ownerDocument?.defaultView;
  if (!targetWin || typeof targetWin.getComputedStyle !== 'function') return false;
  const visited: Element[] = [];
  let current: Element | null = el;
  let hidden = false;
  while (current && current.nodeType === Node.ELEMENT_NODE) {
    const cached = hiddenStyleCache?.get(current);
    if (cached !== undefined) {
      hidden = cached;
      break;
    }
    visited.push(current);
    try {
      const style = targetWin.getComputedStyle(current);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse'
      ) {
        hidden = true;
        break;
      }
    } catch {
      hidden = false;
      break;
    }
    current = current.parentElement;
  }
  if (hiddenStyleCache) {
    for (const node of visited) {
      hiddenStyleCache.set(node, hidden);
    }
  }
  return hidden;
}

function isInsideMeetCaptionRegion(el: Element): boolean {
  if (el.closest('[data-mbt-hidden="1"], [data-mbt-caption-surface="true"]')) {
    return true;
  }
  const region = el.closest('[role="region"], [role="log"]');
  if (!region) return false;
  const label = (region.getAttribute('aria-label') || '').toLowerCase();
  return MEET_CAPTION_ARIA_KEYWORDS.some((kw) => label.includes(kw));
}

/**
 * Returns true when `node` belongs to extension UI, Meet/YouTube live Caption Surfaces,
 * editable inputs, code blocks, ruby phonetic annotations, or hidden DOM.
 */
export function isExcludedWebTarget(
  node: Node | null,
  win?: Window,
  hiddenStyleCache?: WeakMap<Element, boolean>
): boolean {
  if (!node) return true;

  const root = typeof node.getRootNode === 'function' ? node.getRootNode() : null;
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) {
    return isExcludedWebTarget(root.host, win, hiddenStyleCache);
  }

  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el) return true;

  if (el.closest(EXTENSION_HOST_SELECTOR)) return true;
  if (el.closest(YOUTUBE_CAPTION_SELECTOR)) return true;
  if (el.closest(MEETING_CAPTION_SELECTOR)) return true;
  if (isInsideMeetCaptionRegion(el)) return true;
  if (el.closest(NON_CONTENT_SELECTOR)) return true;
  const editableHost = el.closest('[contenteditable]');
  if (editableHost && editableHost.getAttribute('contenteditable')?.toLowerCase() !== 'false') {
    return true;
  }
  if ('isContentEditable' in el && (el as HTMLElement).isContentEditable === true) {
    return true;
  }
  if (isElementHiddenByStyle(el, win, hiddenStyleCache)) return true;

  return false;
}

/**
 * Returns true if `el` itself or any ancestor is an extension host or live Caption Surface
 * (used when walking block subtrees without discarding ordinary page elements).
 */
export function isExtensionOrCaptionContainer(el: Element): boolean {
  return Boolean(
    el.closest(EXTENSION_HOST_SELECTOR) ||
      el.closest(YOUTUBE_CAPTION_SELECTOR) ||
      el.closest(MEETING_CAPTION_SELECTOR) ||
      isInsideMeetCaptionRegion(el)
  );
}
