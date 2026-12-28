import { getFallbackSpeakerLabel, RawSpeakerRead } from '../shared/segmenter';
import type { UiLocale } from '../shared/types';

const CAPTION_ARIA_KEYWORDS = [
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

const NON_CAPTION_ARIA_KEYWORDS = [
  'chat',
  'trò chuyện',
  'tin nhắn',
  'people',
  'mọi người',
  'người tham gia',
  'participant',
  'meeting details',
  'chi tiết cuộc họp',
  'activities',
  'hoạt động',
  'host controls',
  'bộ điều khiển'
];

// Material icon ligatures & Meet floating "Jump to bottom" UI strings across locales
const MEET_UI_NOISE_PATTERNS: RegExp[] = [
  /arrow_downward/gi,
  /arrow_upward/gi,
  /keyboard_arrow_down/gi,
  /expand_more/gi,
  /closed_caption(_off)?/gi,
  /chuyển xuống dưới cùng/gi,
  /cuộn xuống dưới cùng/gi,
  /jump to bottom/gi,
  /scroll to bottom/gi,
  /跳到最底部/g,
  /移至底部/g,
  /回到底部/g,
  /跳至底部/g,
  /下に移動/g,
  /맨 아래로 이동/g
];

export function stripMeetUiNoise(raw: string): string {
  let cleaned = raw;
  for (const re of MEET_UI_NOISE_PATTERNS) {
    cleaned = cleaned.replace(re, ' ');
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

const blockDomKeyMap = new WeakMap<Element, string>();
let blockCounter = 1;

function getBlockKey(el: Element): string {
  let key = blockDomKeyMap.get(el);
  if (!key) {
    key = `b${blockCounter++}`;
    blockDomKeyMap.set(el, key);
  }
  return key;
}

export function detectMeetingCode(): string {
  const match = window.location.pathname.match(/\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i);
  return match ? match[1].toLowerCase() : '';
}

export function findCaptionContainer(customRoot?: Element | null): HTMLElement | null {
  if (customRoot && document.contains(customRoot)) {
    return customRoot as HTMLElement;
  }

  const regions = Array.from(
    document.querySelectorAll<HTMLElement>('[role="region"], [role="log"]')
  );

  for (const region of regions) {
    if (region.closest('#mbt-overlay-host')) continue;
    const label = (region.getAttribute('aria-label') || '').toLowerCase();
    if (CAPTION_ARIA_KEYWORDS.some((kw) => label.includes(kw))) {
      return region;
    }
  }

  for (const region of regions) {
    if (region.closest('#mbt-overlay-host') || region.closest('aside')) continue;
    const label = (region.getAttribute('aria-label') || '').toLowerCase();
    if (NON_CAPTION_ARIA_KEYWORDS.some((kw) => label.includes(kw))) continue;

    const buttonCount = region.querySelectorAll('button').length;
    const hasAvatarImg = region.querySelectorAll('img').length > 0;
    const textLen = stripMeetUiNoise(region.textContent || '').length;

    if (hasAvatarImg && buttonCount <= 3 && textLen >= 2) {
      const rect = region.getBoundingClientRect();
      if (
        rect.height > 0 &&
        (rect.bottom >= window.innerHeight * 0.45 || region.dataset.mbtHidden === '1')
      ) {
        return region;
      }
    }
  }

  return null;
}

/**
 * Keeps Google Meet's native caption scroll area pinned to the bottom so Meet
 * continues auto-scrolling and avoids spawning the "Jump to bottom" button.
 */
function keepNativeContainerScrolledBottom(container: HTMLElement): void {
  if (container.scrollHeight > container.clientHeight) {
    container.scrollTop = container.scrollHeight;
  }
  const descendants = container.querySelectorAll<HTMLElement>('div');
  for (let i = 0; i < descendants.length; i++) {
    const el = descendants[i];
    if (el.scrollHeight > el.clientHeight + 8) {
      el.scrollTop = el.scrollHeight;
    }
  }
}

export function extractSpeakerBlocks(
  container: HTMLElement,
  locale: UiLocale = 'vi'
): RawSpeakerRead[] {
  keepNativeContainerScrolledBottom(container);
  const fallbackSpeaker = getFallbackSpeakerLabel(locale);

  const results: RawSpeakerRead[] = [];
  const imgs = Array.from(container.querySelectorAll('img'));

  if (imgs.length > 0) {
    const seenBlocks = new Set<Element>();

    for (const img of imgs) {
      let block: HTMLElement | null = img.parentElement;
      // Climb up to the speaker utterance wrapper, but STOP before swallowing
      // any outer scroll wrapper that holds Meet's "Jump to bottom" <button> or multiple avatars!
      while (
        block &&
        block.parentElement &&
        block.parentElement !== container &&
        block.parentElement.querySelectorAll('img').length === 1 &&
        block.parentElement.querySelectorAll('button, [role="button"]').length === 0
      ) {
        block = block.parentElement;
      }

      if (!block || seenBlocks.has(block)) continue;
      seenBlocks.add(block);

      const parsed = parseSingleSpeakerBlock(block, img, fallbackSpeaker);
      if (parsed) results.push(parsed);
    }

    if (results.length > 0) {
      return results;
    }
  }

  const children = Array.from(container.children) as HTMLElement[];
  for (const child of children) {
    if (
      child.tagName === 'BUTTON' ||
      child.tagName === 'STYLE' ||
      child.getAttribute('role') === 'button'
    ) {
      continue;
    }
    const text = stripMeetUiNoise(child.innerText || child.textContent || '');
    if (!text) continue;
    const lines = text
      .split('\n')
      .map((l) => stripMeetUiNoise(l))
      .filter(Boolean);
    if (lines.length === 0) continue;

    if (lines.length >= 2 && lines[0].length <= 32) {
      results.push({
        blockKey: getBlockKey(child),
        speaker: lines[0],
        fullText: lines.slice(1).join(' ')
      });
    } else {
      results.push({
        blockKey: getBlockKey(child),
        speaker: fallbackSpeaker,
        fullText: lines.join(' ')
      });
    }
  }

  return results;
}

function isIgnoredUiNode(el: HTMLElement): boolean {
  if (
    el.closest(
      'button, [role="button"], [role="tooltip"], [aria-hidden="true"], i, svg, script, style, .google-material-icons, .google-symbols, .material-icons-extended'
    )
  ) {
    return true;
  }
  return false;
}

function parseSingleSpeakerBlock(
  block: HTMLElement,
  img: HTMLImageElement,
  fallbackSpeaker: string
): RawSpeakerRead | null {
  const avatarUrl = img.src || undefined;
  const blockKey = getBlockKey(block);

  const leafTexts: { el: Element; text: string }[] = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || isIgnoredUiNode(parent)) continue;
    const val = stripMeetUiNoise(node.nodeValue || '');
    if (val) {
      leafTexts.push({ el: parent, text: val });
    }
  }

  if (leafTexts.length === 0) return null;

  let speaker = fallbackSpeaker;
  let textStartIndex = 0;

  if (leafTexts.length >= 2 && leafTexts[0].text.length <= 40) {
    speaker = leafTexts[0].text;
    textStartIndex = 1;
  } else if (img.alt && img.alt.trim().length <= 40) {
    speaker = stripMeetUiNoise(img.alt) || fallbackSpeaker;
  }

  const fullText = stripMeetUiNoise(
    leafTexts
      .slice(textStartIndex)
      .map((t) => t.text)
      .join(' ')
  );

  if (!fullText) return null;

  return {
    blockKey,
    speaker,
    avatarUrl,
    fullText
  };
}

const HIDDEN_STYLE_ID = 'mbt-hide-native-captions-style';

export function applyNativeCaptionVisibility(
  container: HTMLElement | null,
  hideNative: boolean
): void {
  let styleEl = document.getElementById(HIDDEN_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = HIDDEN_STYLE_ID;
    document.head.appendChild(styleEl);
  }

  styleEl.textContent = `
    [data-mbt-hidden="1"] {
      opacity: 0.001 !important;
      pointer-events: none !important;
      position: fixed !important;
      bottom: 0 !important;
      left: 0 !important;
      width: 560px !important;
      height: 180px !important;
      overflow: hidden !important;
      z-index: -9999 !important;
      user-select: none !important;
    }
  `;

  const prevHidden = document.querySelectorAll<HTMLElement>('[data-mbt-hidden="1"]');
  prevHidden.forEach((el) => {
    if (!hideNative || el !== container) {
      delete el.dataset.mbtHidden;
    }
  });

  if (container && hideNative) {
    container.dataset.mbtHidden = '1';
  }
}

export function triggerMeetCaptionsButton(): boolean {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('button'));
  for (const btn of buttons) {
    if (btn.closest('#mbt-overlay-host')) continue;
    const label = (
      (btn.getAttribute('aria-label') || '') +
      ' ' +
      (btn.getAttribute('data-tooltip-id') || '') +
      ' ' +
      (btn.textContent || '')
    ).toLowerCase();

    if (
      CAPTION_ARIA_KEYWORDS.some((kw) => label.includes(kw)) &&
      !label.includes('setting') &&
      !label.includes('cài đặt')
    ) {
      btn.click();
      return true;
    }
  }

  const icons = Array.from(document.querySelectorAll('i, span'));
  for (const icon of icons) {
    const txt = (icon.textContent || '').trim();
    if (txt === 'closed_caption' || txt === 'closed_caption_off') {
      const btn = icon.closest('button');
      if (btn) {
        btn.click();
        return true;
      }
    }
  }

  return false;
}

// Match the inactive-call prompt as a dialog, never a page-wide "Continue" button.
export const MEET_DIALOG_SELECTOR = 'dialog, [role="dialog"], [role="alertdialog"]';
const INACTIVE_PROMPTS = [
  /^(?:are you still (?:there|in (?:this |the )?(?:meeting|call))|still there)(?:[?!.]|$)/iu,
  /^you(?: are|['’]re) the only (?:one here|participant(?: in (?:the |this )?(?:call|meeting))?)(?:[?!.]|$)/iu,
  /^bạn (?:vẫn|còn) (?:đang )?(?:ở |tham gia )?(?:trong )?(?:cuộc họp|cuộc gọi|đây)(?: chứ| không)?(?:[?!.]|$)/iu,
  /^[你您][還还]在(?:通話|通话|會議|会议)中[嗎吗](?:[?？!！。]|$)/u
];
const STAY_CALL = /^(?:stay(?: in (?:the |this )?(?:call|meeting))?|keep (?:me in )?(?:the )?call|continue (?:the )?(?:call|meeting)|(?:ở lại|tiếp tục) (?:cuộc gọi|cuộc họp)|(?:留在|繼續|继续)(?:通話|通话|會議|会议))$/iu;
const LEAVE_CALL = /^(?:leave|end)(?: (?:the |this )?(?:call|meeting))?$|^(?:rời|kết thúc) (?:cuộc gọi|cuộc họp)$|^(?:離開|离开|結束|结束)(?:通話|通话|會議|会议)$/iu;
const CONTINUE_CALL = /^(?:continue|tiếp tục|繼續|继续|ở lại)$/iu;

export function findMeetStayButton(root: Document = document): HTMLButtonElement | null {
  const clean = (value?: string | null) => (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const unavailable = (node: HTMLElement) => {
    if (node.closest('[hidden], [inert], [aria-hidden="true"]')) return true;
    for (let element: HTMLElement | null = node; element; element = element.parentElement) {
      const style = root.defaultView?.getComputedStyle(element);
      if (style?.display === 'none' || style?.visibility === 'hidden') return true;
    }
    return false;
  };

  for (const dialog of root.querySelectorAll<HTMLElement>(MEET_DIALOG_SELECTOR)) {
    if ((dialog.tagName === 'DIALOG' && !dialog.hasAttribute('open')) || unavailable(dialog)) continue;
    const labelled = dialog.getAttribute('aria-labelledby')?.split(/\s+/)
      .map((id) => root.getElementById(id)?.textContent).filter(Boolean).join(' ');
    const title = clean(labelled || dialog.getAttribute('aria-label') ||
      dialog.querySelector('[role="heading"], h1, h2, h3')?.textContent || dialog.textContent);
    if (!INACTIVE_PROMPTS.some((pattern) => pattern.test(title))) continue;

    const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).filter(
      (button) => button.closest(MEET_DIALOG_SELECTOR) === dialog && !button.disabled &&
        button.getAttribute('aria-disabled') !== 'true' && !unavailable(button)
    );
    const label = (button: HTMLButtonElement) => clean(button.getAttribute('aria-label') || button.textContent);
    const explicit = buttons.find((button) => STAY_CALL.test(label(button)));
    if (explicit) return explicit;
    if (buttons.some((button) => LEAVE_CALL.test(label(button)))) {
      const proceed = buttons.find((button) => CONTINUE_CALL.test(label(button)));
      if (proceed) return proceed;
    }
  }
  return null;
}
