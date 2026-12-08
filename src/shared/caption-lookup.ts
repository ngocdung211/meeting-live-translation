import type { ExtensionSettings, WordLookupMode } from './types';

import type { CaptionMeaning } from './dictionary-types';
import { renderDictionaryEntry } from './dictionary-popup';

interface LookupChoice {
  word: string;
  pinyin: string;
  before: string;
  after: string;
  tokens: HTMLElement[];
  tokenWords: string[];
  anchorOffset: number;
}

interface RectSnapshot {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function snapshotRect(rect: DOMRect | RectSnapshot): RectSnapshot {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height
  };
}

const TOKEN = '[data-lookup-word]';
const CONTEXT_TOKEN = '[data-lookup-word], [data-caption-word]';
const HOVER_DELAY_MS = 300;
const CLOSE_DELAY_MS = 230;

const tokenWord = (node: HTMLElement | null): string =>
  node?.dataset.lookupWord ?? node?.dataset.captionWord ?? '';

const tokenPinyin = (node: HTMLElement | null): string =>
  node?.dataset.lookupPinyin ?? node?.dataset.captionPinyin ?? '';

const popupStyles = `
  [data-lookup-word] { cursor: help; }
  [data-lookup-word]:focus-visible, [data-lookup-active] {
    outline: 2px solid #38bdf8;
    outline-offset: 2px;
    border-radius: 3px;
  }
  .mbt-lookup {
    all: initial;
    box-sizing: border-box;
    position: fixed;
    z-index: 2147483647;
    width: min(360px, calc(100vw - 16px));
    max-height: calc(100vh - 16px);
    overflow: auto;
    overscroll-behavior: contain;
    padding: 12px;
    border: 1px solid #cbd5e1;
    border-radius: 12px;
    background: #fff;
    color: #0f172a;
    box-shadow: 0 10px 30px #02061745;
    font: 14px/1.45 system-ui, sans-serif;
    user-select: text;
  }
  .mbt-lookup[hidden] { display: none; }
  .mbt-lookup header { display: flex; align-items: flex-start; gap: 8px; }
  .mbt-lookup strong { font-size: 21px; overflow-wrap: anywhere; }
  .mbt-lookup button {
    color: #0f172a;
    background: #f1f5f9;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    padding: 2px 7px;
    font: inherit;
    cursor: pointer;
  }
  .mbt-lookup button:focus-visible { outline: 2px solid #0369a1; outline-offset: 2px; }
  .mbt-lookup button[aria-pressed="true"] { border-color: #0369a1; background: #e0f2fe; }
  .mbt-lookup .mbt-lookup-close { margin-inline-start: auto; }
  .mbt-lookup .mbt-lookup-pinyin { color: #475569; }
  .mbt-lookup .mbt-lookup-options { display: flex; flex-wrap: wrap; gap: 5px; margin: 8px 0; }
  .mbt-lookup .mbt-lookup-result { margin-top: 6px; overflow-wrap: anywhere; }
  .mbt-lookup :is(ul, ol) { margin: 4px 0 0; padding-inline-start: 22px; }
  .mbt-lookup li { margin-block: 3px; }
  .mbt-lookup :is(h3, h4) { margin: 9px 0 0; }
  .mbt-lookup h3 { font-size: 13px; color: #475569; }
  .mbt-lookup h4 { font-size: 15px; color: #075985; }
  .mbt-lookup .mbt-lookup-example { display: block; color: #475569; }
  .mbt-lookup .mbt-lookup-tag {
    color: #334155;
    background: #e2e8f0;
    border-radius: 4px;
    padding-inline: 4px;
    font: 11px/1.5 system-ui, sans-serif;
  }
  .mbt-lookup .mbt-lookup-translate { margin-top: 5px; }
  .mbt-lookup .mbt-lookup-context {
    background: #e0f2fe;
    border-radius: 6px;
    padding: 6px 8px;
    margin-block: 6px;
  }
  .mbt-lookup :is(footer, summary) { margin-top: 6px; color: #475569; font-size: 12px; }
  .mbt-lookup :is(summary, a) { cursor: pointer; color: #075985; }
`;

export function markLookupToken(
  node: HTMLElement,
  word: string,
  pinyin: string,
  mode: WordLookupMode,
  allowLookup = true
): void {
  if (mode === 'off' || !/^\p{Script=Han}+$/u.test(word)) return;
  if (!allowLookup) {
    // Keep passive word/pinyin metadata so neighboring harder words still get compound & phrase context.
    node.dataset.captionWord = word;
    node.dataset.captionPinyin = pinyin;
    return;
  }
  node.dataset.lookupWord = word;
  node.dataset.lookupPinyin = pinyin;
  node.tabIndex = 0;
  node.setAttribute('role', 'button');
}

async function requestMeaning(
  word: string,
  candidates?: string[],
  targetLang = 'vi'
): Promise<CaptionMeaning> {
  const response = await chrome.runtime.sendMessage({
    type: 'LOOKUP_WORD', word, targetLang, ...(candidates?.length ? { candidates } : {})
  });
  if (response?.ok && Array.isArray(response.readings) && response.readings.length) return response;
  if (response?.ok && typeof response.meaning === 'string' && response.meaning.trim()) return response;
  throw new Error('Lookup unavailable');
}

function nextWordContext(token: HTMLElement, direction: 'previous' | 'next'): string {
  const property = direction === 'previous' ? 'previousElementSibling' : 'nextElementSibling';
  const first = token[property] as HTMLElement | null;
  const firstWord = tokenWord(first);
  if (!firstWord) return '';
  const secondWord = tokenWord(first?.[property] as HTMLElement | null);
  return direction === 'previous' ? secondWord + firstWord : firstWord + secondWord;
}

async function translateReading(word: string, pinyin: string): Promise<string[]> {
  const response = await chrome.runtime.sendMessage({ type: 'TRANSLATE_DICTIONARY_SENSES', word, pinyin });
  if (!response?.ok || !Array.isArray(response.senses)) throw new Error('Translation unavailable');
  return response.senses;
}

function lookupChoices(anchor: HTMLElement): LookupChoice[] {
  const before: HTMLElement[] = [];
  const after: HTMLElement[] = [];
  let previous = anchor.previousElementSibling as HTMLElement | null;
  let next = anchor.nextElementSibling as HTMLElement | null;
  while (previous?.matches(CONTEXT_TOKEN) && before.length < 2) {
    before.unshift(previous);
    previous = previous.previousElementSibling as HTMLElement | null;
  }
  while (next?.matches(CONTEXT_TOKEN) && after.length < 2) {
    after.push(next);
    next = next.nextElementSibling as HTMLElement | null;
  }
  const choices: LookupChoice[] = [];
  // Longest exact match wins. For equal lengths, prefer starting at the clicked word.
  for (let length = 3; length >= 1; length -= 1) {
    for (let left = 0; left < length; left += 1) {
      const right = length - left - 1;
      if (left > before.length || right > after.length) continue;
      const tokens = [...before.slice(before.length - left), anchor, ...after.slice(0, right)];
      const tokenWords = tokens.map((token) => tokenWord(token));
      choices.push({
        word: tokenWords.join(''),
        pinyin: tokens.map((token) => tokenPinyin(token)).join(' ').trim(),
        before: nextWordContext(tokens[0], 'previous'),
        after: nextWordContext(tokens[tokens.length - 1], 'next'),
        tokens,
        tokenWords,
        anchorOffset: left
      });
    }
  }
  return choices;
}

export class CaptionLookup {
  private readonly popup: HTMLElement;
  private readonly style: HTMLStyleElement;
  private readonly headword: HTMLElement;
  private readonly pinyin: HTMLElement;
  private readonly options: HTMLElement;
  private readonly result: HTMLElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly observer: MutationObserver;
  private readonly popupResize: ResizeObserver;
  private readonly win: Window;
  private readonly listeners = new AbortController();
  private isOpen = false;
  private anchor: HTMLElement | null = null;
  private anchorItem: HTMLElement | null = null;
  private anchorItemKey: { attr: 'data-seg-id' | 'data-group-id'; value: string } | null = null;
  private anchorWord = '';
  private anchorTokenIndex = -1;
  private lastAnchorRect: RectSnapshot | null = null;
  private popupHovering = false;
  private choices: LookupChoice[] = [];
  private selected?: LookupChoice;
  private request = 0;
  private hoverTimer?: number;
  private closeTimer?: number;
  private pinned = false;

  private readonly lookup: (word: string, candidates?: string[]) => Promise<CaptionMeaning>;
  private readonly translateSenses: (word: string, pinyin: string) => Promise<string[]>;

  constructor(
    private readonly captions: HTMLElement,
    mount: HTMLElement | ShadowRoot,
    private readonly settings: () => ExtensionSettings,
    lookup?: (word: string, candidates?: string[]) => Promise<CaptionMeaning>,
    translateSenses?: (word: string, pinyin: string) => Promise<string[]>
  ) {
    this.lookup =
      lookup ?? ((word, candidates) => requestMeaning(word, candidates, this.settings().targetLang || 'vi'));
    this.translateSenses = translateSenses ?? translateReading;
    const doc = mount.ownerDocument;
    this.win = doc.defaultView!;
    this.style = doc.createElement('style');
    this.style.textContent = popupStyles;
    this.popup = doc.createElement('section');
    this.popup.className = 'mbt-lookup';
    this.popup.hidden = true;
    this.popup.setAttribute('role', 'region');
    const header = doc.createElement('header');
    this.headword = doc.createElement('strong');
    this.closeButton = doc.createElement('button');
    this.closeButton.type = 'button';
    this.closeButton.className = 'mbt-lookup-close';
    this.closeButton.textContent = '×';
    this.closeButton.addEventListener('click', () => this.close(true));
    header.append(this.headword, this.closeButton);

    this.pinyin = doc.createElement('div');
    this.pinyin.className = 'mbt-lookup-pinyin';
    this.options = doc.createElement('div');
    this.options.className = 'mbt-lookup-options';
    this.result = doc.createElement('div');
    this.result.className = 'mbt-lookup-result';
    this.result.setAttribute('role', 'status');
    this.popup.append(header, this.pinyin, this.options, this.result);
    mount.append(this.style, this.popup);

    this.observer = new MutationObserver(this.onCaptionsMutated);
    this.popupResize = new ResizeObserver(this.position);
    this.popupResize.observe(this.popup);
    const signal = this.listeners.signal;
    captions.addEventListener('mouseover', this.onOver, { signal });
    captions.addEventListener('mouseout', this.onOut, { signal });
    captions.addEventListener('click', this.onClick, { signal });
    captions.addEventListener('keydown', this.onKey, { signal });
    captions.addEventListener('scroll', this.position, { signal });
    this.popup.addEventListener('mouseenter', () => {
      this.popupHovering = true;
      this.win.clearTimeout(this.closeTimer);
    }, { signal });
    this.popup.addEventListener('mouseleave', () => {
      this.popupHovering = false;
      this.scheduleClose();
    }, { signal });
    this.popup.addEventListener('keydown', this.onKey, { signal });
    this.win.addEventListener('resize', this.position, { signal });
    this.win.addEventListener('pointerdown', this.onOutsidePress, { signal });
    this.win.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.isOpen) this.close();
    }, { signal });
  }

  private token(target: EventTarget | null): HTMLElement | null {
    const token = (target as HTMLElement | null)?.closest?.<HTMLElement>(TOKEN);
    return token && this.captions.contains(token) ? token : null;
  }

  private readonly onOver = (event: MouseEvent): void => {
    const word = this.token(event.target);
    if (!word || word === this.token(event.relatedTarget) || this.settings().wordLookupMode !== 'hover') return;
    this.win.clearTimeout(this.hoverTimer);
    this.win.clearTimeout(this.closeTimer);
    if (word === this.anchor || this.pinned) return;
    this.hoverTimer = this.win.setTimeout(() => {
      if (this.captions.contains(word) && this.settings().wordLookupMode === 'hover') this.open(word);
    }, HOVER_DELAY_MS);
  };

  private readonly scheduleClose = (): void => {
    this.win.clearTimeout(this.closeTimer);
    if (this.isOpen && !this.pinned) {
      this.closeTimer = this.win.setTimeout(() => this.close(), CLOSE_DELAY_MS);
    }
  };

  private readonly onOut = (event: MouseEvent): void => {
    const word = this.token(event.target);
    if (!word || word === this.token(event.relatedTarget)) return;
    this.win.clearTimeout(this.hoverTimer);
    if (!this.popup.contains(event.relatedTarget as Node | null)) this.scheduleClose();
  };

  private readonly onClick = (event: MouseEvent): void => {
    const word = this.token(event.target);
    if (!word || this.settings().wordLookupMode !== 'click') return;
    if (word === this.anchor) this.close();
    else this.open(word, true);
  };

  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.isOpen) {
      event.stopPropagation();
      this.close(true);
      return;
    }
    const word = this.token(event.target);
    if (!word || (event.key !== 'Enter' && event.key !== ' ') || this.settings().wordLookupMode === 'off') return;
    event.preventDefault();
    event.stopPropagation();
    this.open(word, true);
    this.closeButton.focus();
  };

  private readonly onOutsidePress = (event: PointerEvent): void => {
    if (!this.isOpen) return;
    const path = event.composedPath();
    if (!path.includes(this.popup) && !path.some((node) => this.token(node))) this.close();
  };

  private clearActiveHighlights(): void {
    this.selected?.tokens.forEach((token) => token.removeAttribute('data-lookup-active'));
    this.anchor?.removeAttribute('data-lookup-active');
  }

  private applyActiveHighlights(): void {
    const connected = this.selected?.tokens.filter((token) => this.captions.contains(token)) ?? [];
    if (connected.length > 0) {
      connected.forEach((token) => token.setAttribute('data-lookup-active', ''));
    } else if (this.anchor && this.captions.contains(this.anchor)) {
      this.anchor.setAttribute('data-lookup-active', '');
    }
  }

  private resolveAnchorItem(): HTMLElement | null {
    if (this.anchorItem && this.captions.contains(this.anchorItem)) {
      return this.anchorItem;
    }
    if (!this.anchorItemKey) return null;
    const { attr, value } = this.anchorItemKey;
    const candidates = this.captions.querySelectorAll<HTMLElement>(`[${attr}]`);
    for (const el of candidates) {
      if (el.getAttribute(attr) === value) {
        this.anchorItem = el;
        return el;
      }
    }
    this.anchorItem = null;
    return null;
  }

  private rebindChoices(scopeContextTokens: HTMLElement[], anchorContextIndex: number): void {
    for (const choice of this.choices) {
      const start = anchorContextIndex - choice.anchorOffset;
      const end = start + choice.tokenWords.length;
      if (start < 0 || end > scopeContextTokens.length) continue;
      const slice = scopeContextTokens.slice(start, end);
      if (slice.every((token, i) => tokenWord(token) === choice.tokenWords[i])) {
        choice.tokens = slice;
      }
    }
  }

  private readonly onCaptionsMutated = (): void => {
    if (!this.isOpen) return;
    if (!this.captions.isConnected) {
      this.close();
      return;
    }
    if (this.anchor && this.captions.contains(this.anchor)) {
      // Keep the popup open even if adjacent live tokens change; just update positioning.
      this.position();
      return;
    }

    const item = this.resolveAnchorItem();
    if (this.anchorItemKey && !item) {
      this.close();
      return;
    }

    const scope = item ?? this.captions;
    const scopeTokens = Array.from(scope.querySelectorAll<HTMLElement>(TOKEN));
    let bestToken: HTMLElement | null = null;
    let bestIndex = -1;
    let bestDistance = Infinity;
    for (let idx = 0; idx < scopeTokens.length; idx += 1) {
      const candidate = scopeTokens[idx];
      if ((candidate.dataset.lookupWord ?? '') !== this.anchorWord) continue;
      const distance = Math.abs(idx - this.anchorTokenIndex);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestToken = candidate;
        bestIndex = idx;
      }
    }

    if (bestToken) {
      const contextTokens = Array.from(scope.querySelectorAll<HTMLElement>(CONTEXT_TOKEN));
      this.clearActiveHighlights();
      this.anchor = bestToken;
      this.anchorTokenIndex = bestIndex;
      this.rebindChoices(contextTokens, contextTokens.indexOf(bestToken));
      this.applyActiveHighlights();
      this.position();
      return;
    }

    if (!this.pinned && !this.popupHovering) {
      this.close();
      return;
    }
    if (!this.anchorItemKey && scopeTokens.length === 0) {
      this.close();
      return;
    }

    // Keep pinned/hovered popups open at the last anchor position if ASR edits or merges the clicked word.
    this.clearActiveHighlights();
    this.anchor = null;
    this.position();
  };

  private open(anchor: HTMLElement, pinned = false): void {
    this.close();
    this.isOpen = true;
    this.anchor = anchor;
    this.pinned = pinned;
    this.anchorWord = anchor.dataset.lookupWord ?? '';
    const item = anchor.closest<HTMLElement>('[data-seg-id], [data-group-id]');
    if (item && this.captions.contains(item)) {
      this.anchorItem = item;
      if (item.dataset.segId) {
        this.anchorItemKey = { attr: 'data-seg-id', value: item.dataset.segId };
      } else if (item.dataset.groupId) {
        this.anchorItemKey = { attr: 'data-group-id', value: item.dataset.groupId };
      }
    }
    const scopeTokens = Array.from((this.anchorItem ?? this.captions).querySelectorAll<HTMLElement>(TOKEN));
    this.anchorTokenIndex = scopeTokens.indexOf(anchor);
    this.lastAnchorRect = snapshotRect(anchor.getBoundingClientRect());
    this.choices = lookupChoices(anchor);
    const en = this.settings().uiLocale === 'en';
    this.popup.setAttribute('aria-label', en ? 'Chinese word lookup' : 'Tra nghĩa tiếng Trung');
    this.closeButton.setAttribute('aria-label', en ? 'Close' : 'Đóng');
    this.options.replaceChildren();
    this.popup.hidden = false;
    this.observer.observe(this.captions, { childList: true, subtree: true });
    void this.showMeaning(this.choices[this.choices.length - 1], true);
  }

  private selectChoice(choice: LookupChoice): void {
    this.clearActiveHighlights();
    this.selected = choice;
    this.applyActiveHighlights();
    this.headword.textContent = choice.word;
    this.pinyin.textContent = choice.pinyin;
  }

  private renderChoices(preferred: LookupChoice): void {
    const en = this.settings().uiLocale === 'en';
    for (const count of [1, 2, 3]) {
      const choice = preferred.tokens.length === count ? preferred :
        this.choices.find(({ tokens }) => tokens.length === count);
      if (!choice || this.choices.length === 1) continue;
      const button = this.popup.ownerDocument.createElement('button');
      button.type = 'button';
      button.dataset.count = String(count);
      const label = en ? `${count} ${count === 1 ? 'word' : 'words'}` : `${count} từ`;
      button.textContent = `${label} · ${choice.word}`;
      button.setAttribute('aria-pressed', String(choice === this.selected));
      button.addEventListener('click', () => {
        if (choice !== this.selected) void this.showMeaning(choice);
      });
      this.options.append(button);
    }
  }

  private async showMeaning(choice: LookupChoice, auto = false): Promise<void> {
    const request = ++this.request;
    const en = this.settings().uiLocale === 'en';
    this.selectChoice(choice);
    if (auto) this.renderChoices(choice);
    this.options.querySelectorAll('button').forEach((button) => {
      button.setAttribute('aria-pressed', String(Number(button.dataset.count) === choice.tokens.length));
    });
    this.result.textContent = en ? 'Looking up…' : 'Đang tra nghĩa…';
    this.position();

    try {
      const candidates = auto ? this.choices.filter((candidate) => candidate !== choice).map(({ word }) => word) : [];
      const meaning = candidates.length ? await this.lookup(choice.word, candidates) : await this.lookup(choice.word);
      if (request !== this.request || !this.isOpen) return;
      if ('readings' in meaning) {
        const matched = auto ? this.choices.find(({ word }) => word === meaning.word) ?? choice : choice;
        this.selectChoice(matched);
        const pinyin = this.pinyin.textContent ?? '';
        this.pinyin.textContent = '';
        const firstToken = matched.tokens[0];
        const lastToken = matched.tokens[matched.tokens.length - 1];
        const before = firstToken && this.captions.contains(firstToken)
          ? nextWordContext(firstToken, 'previous')
          : matched.before;
        const after = lastToken && this.captions.contains(lastToken)
          ? nextWordContext(lastToken, 'next')
          : matched.after;
        renderDictionaryEntry(this.result, meaning, { before, after, pinyin }, en,
          (reading) => this.translateSenses(meaning.word, reading));
        if (matched !== choice) {
          this.options.replaceChildren();
          this.renderChoices(matched);
        }
      } else {
        this.renderMachineMeaning(meaning, choice.tokens.length, en);
      }
    } catch {
      if (request !== this.request || !this.isOpen) return;
      this.result.textContent = en ? 'Meaning unavailable. Try again.' : 'Chưa tra được nghĩa. Hãy thử lại.';
    }
    this.position();
  }

  private renderMachineMeaning(
    meaning: Exclude<CaptionMeaning, { readings: unknown }>, count: number, en: boolean
  ): void {
    const document = this.popup.ownerDocument;
    const label = document.createElement('h3');
    label.textContent = en ? (count > 1 ? 'Phrase translation' : 'Machine translation') :
      (count > 1 ? 'Bản dịch cụm' : 'Bản dịch máy');
    this.result.replaceChildren(label, document.createTextNode(meaning.meaning));
    if (!meaning.details?.length) return;
    const list = document.createElement('ul');
    for (const detail of meaning.details) {
      const item = document.createElement('li');
      item.textContent = detail;
      list.append(item);
    }
    this.result.append(list);
  }

  private readonly position = (): void => {
    if (!this.isOpen) return;
    let rect: RectSnapshot;
    if (this.anchor && this.captions.contains(this.anchor)) {
      const liveRect = this.anchor.getBoundingClientRect();
      const clip = this.captions.getBoundingClientRect();
      if (clip.height && (liveRect.bottom <= clip.top || liveRect.top >= clip.bottom)) {
        this.close();
        return;
      }
      rect = snapshotRect(liveRect);
      this.lastAnchorRect = rect;
    } else if (this.lastAnchorRect) {
      rect = this.lastAnchorRect;
    } else {
      return;
    }
    const gap = 8;
    const width = this.popup.offsetWidth;
    const height = this.popup.offsetHeight;
    const bottom = rect.bottom + gap;
    const above = rect.top - gap - height;
    const preferredTop = bottom + height <= this.win.innerHeight - gap || above < gap
      ? bottom : above;
    this.popup.style.left = `${Math.max(gap, Math.min(rect.left, this.win.innerWidth - width - gap))}px`;
    this.popup.style.top = `${Math.max(gap, Math.min(preferredTop, this.win.innerHeight - height - gap))}px`;
  };

  close(restoreFocus = false): void {
    this.win.clearTimeout(this.hoverTimer);
    this.win.clearTimeout(this.closeTimer);
    this.observer.disconnect();
    this.request += 1;
    if (restoreFocus && this.anchor && this.captions.contains(this.anchor)) this.anchor.focus();
    this.clearActiveHighlights();
    this.isOpen = false;
    this.anchor = null;
    this.anchorItem = null;
    this.anchorItemKey = null;
    this.anchorWord = '';
    this.anchorTokenIndex = -1;
    this.lastAnchorRect = null;
    this.popupHovering = false;
    this.pinned = false;
    this.selected = undefined;
    this.choices = [];
    this.popup.hidden = true;
  }

  dispose(): void {
    this.close();
    this.listeners.abort();
    this.popupResize.disconnect();
    this.popup.remove();
    this.style.remove();
  }
}
