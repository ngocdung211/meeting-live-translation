import type { CaptionSettings } from './content-settings';
import type { WordLookupMode } from './types';
import type { CaptionMeaning } from './dictionary-types';
import {
  LookupPopup,
  snapshotRect,
  type LookupDetailsPayload,
  type LookupPopupCallbacks,
  type LookupVocabularyPayload,
  type RectSnapshot
} from './dictionary-popup';

export type { LookupDetailsPayload, LookupPopupCallbacks, LookupVocabularyPayload };
export { LookupPopup };

interface LookupChoice {
  word: string;
  pinyin: string;
  before: string;
  after: string;
  tokens: HTMLElement[];
  tokenWords: string[];
  anchorOffset: number;
}

const TOKEN = '[data-lookup-word]';
const CONTEXT_TOKEN = '[data-lookup-word], [data-caption-word]';
const HOVER_DELAY_MS = 300;
const CLOSE_DELAY_MS = 230;

const tokenWord = (node: HTMLElement | null): string =>
  node?.dataset.lookupWord ?? node?.dataset.captionWord ?? '';

const tokenPinyin = (node: HTMLElement | null): string =>
  node?.dataset.lookupPinyin ?? node?.dataset.captionPinyin ?? '';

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
    type: 'LOOKUP_WORD',
    word,
    targetLang,
    ...(candidates?.length ? { candidates } : {})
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
  private readonly popup: LookupPopup;
  private readonly observer: MutationObserver;
  private readonly win: Window;
  private readonly listeners = new AbortController();
  private anchor: HTMLElement | null = null;
  private anchorItem: HTMLElement | null = null;
  private anchorItemKey: { attr: 'data-seg-id' | 'data-group-id'; value: string } | null = null;
  private anchorWord = '';
  private anchorTokenIndex = -1;
  private lastAnchorRect: RectSnapshot | null = null;
  private openedByClick = false;
  private choices: LookupChoice[] = [];
  private selected?: LookupChoice;
  private hoverTimer?: number;
  private closeTimer?: number;

  private readonly lookup: (word: string, candidates?: string[]) => Promise<CaptionMeaning>;
  private readonly translateSenses: (word: string, pinyin: string) => Promise<string[]>;

  constructor(
    private readonly captions: HTMLElement,
    mount: HTMLElement | ShadowRoot,
    private readonly settings: () => CaptionSettings,
    lookup?: (word: string, candidates?: string[]) => Promise<CaptionMeaning>,
    translateSenses?: (word: string, pinyin: string) => Promise<string[]>,
    callbacks?: LookupPopupCallbacks
  ) {
    this.lookup =
      lookup ?? ((word, candidates) => requestMeaning(word, candidates, this.settings().targetLang || 'vi'));
    this.translateSenses = translateSenses ?? translateReading;
    const doc = mount.ownerDocument;
    this.win = doc.defaultView!;

    this.popup = new LookupPopup(mount, settings, callbacks, {
      isEventInsideTarget: (event) => {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        return path.some((node) => this.token(node)) || Boolean(this.token(event.target));
      },
      getAnchorRect: () => this.resolveAnchorRect(),
      onMouseEnterPopup: () => this.win.clearTimeout(this.closeTimer),
      onMouseLeavePopup: () => this.scheduleClose(),
      onClosed: (restoreFocus) => this.resetState(restoreFocus)
    });

    this.observer = new MutationObserver(this.onCaptionsMutated);
    const signal = this.listeners.signal;
    captions.addEventListener('mouseover', this.onOver, { signal });
    captions.addEventListener('mouseout', this.onOut, { signal });
    captions.addEventListener('click', this.onClick, { signal });
    captions.addEventListener('keydown', this.onKey, { signal });
    captions.addEventListener('scroll', () => this.popup.reposition(), { signal, passive: true });
  }

  private token(target: EventTarget | null): HTMLElement | null {
    const token = (target as HTMLElement | null)?.closest?.<HTMLElement>(TOKEN);
    return token && this.captions.contains(token) ? token : null;
  }

  private readonly onOver = (event: MouseEvent): void => {
    const word = this.token(event.target);
    const canHover = () => this.settings().wordLookupMode === 'hover' ||
      (event.altKey && this.settings().wordLookupMode === 'click');
    if (!word || word === this.token(event.relatedTarget) || !canHover()) return;
    this.win.clearTimeout(this.hoverTimer);
    this.win.clearTimeout(this.closeTimer);
    if (word === this.anchor || this.popup.isPinned()) return;
    this.hoverTimer = this.win.setTimeout(() => {
      if (this.captions.contains(word) && canHover()) {
        this.open(word, false);
      }
    }, HOVER_DELAY_MS);
  };

  private readonly scheduleClose = (): void => {
    this.win.clearTimeout(this.closeTimer);
    if (this.popup.isOpen() && !this.popup.isPinned() && !this.openedByClick && !this.popup.isHovering()) {
      this.closeTimer = this.win.setTimeout(() => this.close(), CLOSE_DELAY_MS);
    }
  };

  private readonly onOut = (event: MouseEvent): void => {
    const word = this.token(event.target);
    if (!word || word === this.token(event.relatedTarget)) return;
    this.win.clearTimeout(this.hoverTimer);
    if (!this.popup.element.contains(event.relatedTarget as Node | null)) this.scheduleClose();
  };

  private readonly onClick = (event: MouseEvent): void => {
    const word = this.token(event.target);
    if (!word || this.settings().wordLookupMode !== 'click') return;
    if (word === this.anchor) this.close();
    else this.open(word, true);
  };

  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.popup.isOpen()) {
      if (!this.popup.isPinned()) {
        event.stopPropagation();
        this.close(true);
      }
      return;
    }
    const word = this.token(event.target);
    if (!word || (event.key !== 'Enter' && event.key !== ' ') || this.settings().wordLookupMode === 'off') return;
    event.preventDefault();
    event.stopPropagation();
    this.open(word, true);
    this.popup.closeButton.focus();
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
    if (!this.popup.isOpen()) return;
    if (!this.captions.isConnected) {
      this.close();
      return;
    }
    if (this.anchor && this.captions.contains(this.anchor)) {
      // Keep the popup open even if adjacent live tokens change; just update positioning.
      this.popup.reposition();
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
      this.popup.reposition();
      return;
    }

    if (!this.popup.isPinned() && !this.popup.isHovering() && !this.openedByClick) {
      this.close();
      return;
    }
    if (!this.anchorItemKey && scopeTokens.length === 0) {
      this.close();
      return;
    }

    // Keep clicked/pinned/hovered popups open at the last anchor position if ASR edits or merges the clicked word.
    this.clearActiveHighlights();
    this.anchor = null;
    this.popup.reposition();
  };

  private resolveAnchorRect(): RectSnapshot | null {
    if (this.anchor && this.captions.contains(this.anchor)) {
      const liveRect = this.anchor.getBoundingClientRect();
      const clip = this.captions.getBoundingClientRect();
      if (clip.height && (liveRect.bottom <= clip.top || liveRect.top >= clip.bottom)) {
        if (!this.popup.isPinned()) {
          this.close();
          return null;
        }
        return this.lastAnchorRect;
      }
      this.lastAnchorRect = snapshotRect(liveRect);
      return this.lastAnchorRect;
    }
    return this.lastAnchorRect;
  }

  private buildContextSentence(choice: LookupChoice): string {
    const scope = this.resolveAnchorItem();
    const explicitSource = scope?.dataset.sourceText || scope?.dataset.copySource;
    if (explicitSource?.trim()) {
      return explicitSource.trim();
    }
    if (scope) {
      const tokens = Array.from(scope.querySelectorAll<HTMLElement>(CONTEXT_TOKEN))
        .map((node) => tokenWord(node))
        .filter(Boolean);
      if (tokens.length > 0) return tokens.join('');
    }
    return `${choice.before}${choice.word}${choice.after}`;
  }

  private open(anchor: HTMLElement, openedByClick: boolean): void {
    this.close();
    this.anchor = anchor;
    this.openedByClick = openedByClick;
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

    this.popup.openShell(this.lastAnchorRect, false);
    this.observer.observe(this.captions, { childList: true, subtree: true });
    void this.showMeaning(this.choices[this.choices.length - 1], true);
  }

  private selectChoice(choice: LookupChoice): void {
    this.clearActiveHighlights();
    this.selected = choice;
    this.applyActiveHighlights();
    this.popup.setHeadword(choice.word, choice.pinyin, this.buildContextSentence(choice));
  }

  private renderChoices(preferred: LookupChoice): void {
    const en = this.settings().uiLocale === 'en';
    this.popup.optionsContainer.replaceChildren();
    for (const count of [1, 2, 3]) {
      const choice =
        preferred.tokens.length === count
          ? preferred
          : this.choices.find(({ tokens }) => tokens.length === count);
      if (!choice || this.choices.length === 1) continue;
      const button = this.popup.element.ownerDocument.createElement('button');
      button.type = 'button';
      button.dataset.count = String(count);
      const label = en ? `${count} ${count === 1 ? 'word' : 'words'}` : `${count} từ`;
      button.textContent = `${label} · ${choice.word}`;
      button.setAttribute('aria-pressed', String(choice === this.selected));
      button.addEventListener('click', () => {
        if (choice !== this.selected) void this.showMeaning(choice);
      });
      this.popup.optionsContainer.append(button);
    }
  }

  private async showMeaning(choice: LookupChoice, auto = false): Promise<void> {
    const requestId = this.popup.nextRequestId();
    const en = this.settings().uiLocale === 'en';
    this.selectChoice(choice);
    if (auto) this.renderChoices(choice);
    this.popup.optionsContainer.querySelectorAll('button').forEach((button) => {
      button.setAttribute('aria-pressed', String(Number(button.dataset.count) === choice.tokens.length));
    });
    this.popup.showLoading(en);

    try {
      const candidates = auto
        ? this.choices.filter((candidate) => candidate !== choice).map(({ word }) => word)
        : [];
      const meaning = candidates.length
        ? await this.lookup(choice.word, candidates)
        : await this.lookup(choice.word);
      if (!this.popup.isCurrentRequest(requestId)) return;

      if ('readings' in meaning) {
        const matched = auto ? this.choices.find(({ word }) => word === meaning.word) ?? choice : choice;
        this.selectChoice(matched);
        const firstToken = matched.tokens[0];
        const lastToken = matched.tokens[matched.tokens.length - 1];
        const before =
          firstToken && this.captions.contains(firstToken)
            ? nextWordContext(firstToken, 'previous')
            : matched.before;
        const after =
          lastToken && this.captions.contains(lastToken)
            ? nextWordContext(lastToken, 'next')
            : matched.after;
        this.popup.showDictionaryEntry(
          meaning,
          { before, after, pinyin: matched.pinyin },
          en,
          (reading) => this.translateSenses(meaning.word, reading)
        );
        if (matched !== choice) {
          this.renderChoices(matched);
        }
      } else {
        this.popup.showMachineMeaning(meaning, choice.tokens.length, en);
      }
    } catch {
      if (!this.popup.isCurrentRequest(requestId)) return;
      this.popup.showError(en);
    }
  }

  private resetState(restoreFocus: boolean): void {
    this.win.clearTimeout(this.hoverTimer);
    this.win.clearTimeout(this.closeTimer);
    this.observer.disconnect();
    if (restoreFocus && this.anchor && this.captions.contains(this.anchor)) {
      this.anchor.focus();
    }
    this.clearActiveHighlights();
    this.anchor = null;
    this.anchorItem = null;
    this.anchorItemKey = null;
    this.anchorWord = '';
    this.anchorTokenIndex = -1;
    this.lastAnchorRect = null;
    this.openedByClick = false;
    this.selected = undefined;
    this.choices = [];
  }

  close(restoreFocus = false): void {
    if (this.popup.isOpen()) {
      this.popup.close(restoreFocus);
    } else {
      this.resetState(false);
    }
  }

  dispose(): void {
    this.close();
    this.listeners.abort();
    this.popup.dispose();
  }
}
