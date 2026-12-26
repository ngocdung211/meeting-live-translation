import {
  clampPopupPosition,
  getViewportBounds,
  LookupPopup,
  snapshotRect,
  type LookupPopupCallbacks,
  type RectSnapshot
} from '../shared/dictionary-popup';
import type {
  CharacterEntry,
  DictionaryEntry,
  DictionaryReading,
  DictionarySpanMatch
} from '../shared/dictionary-types';
import {
  countUnicodeCharacters,
  formatPageTranslationError,
  PAGE_TRANSLATION_MAX_CHARS,
  type PageTranslationResult
} from '../shared/page-translation';
import { shouldEnableWebLearning } from '../shared/site-blacklist';
import {
  getReadingModeForHost,
  normalizeSiteHostname,
  type PageTranslationRequestMode,
  type PendingSettingsFocusSection,
  type ReadingAnnotationToken,
  type ReadingMode,
  type WebLearningPublicSettings
} from '../shared/types';
import {
  extractContextSentence,
  HAN_CHAR_RE,
  hitTestChineseAtPoint,
  type CaretHitResult
} from './caret-hit-test';
import { isExcludedWebTarget } from './exclusions';
import { READING_RUBY_ATTR, ReadingModeAnnotator } from './reading-mode';
import { TranslationCard } from './translation-card';

export const WEB_LEARNING_HOST_ID = 'mbt-web-learning-host';

const TRIGGER_STYLES = `
  .mbt-selection-trigger {
    all: initial;
    box-sizing: border-box;
    position: fixed;
    z-index: 2147483647;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 4px;
    width: 34px;
    height: 34px;
    border-radius: 999px;
    border: 1px solid #0284c7;
    background: #0f172a;
    color: #f8fafc;
    font: 600 12px/1.2 system-ui, sans-serif;
    box-shadow: 0 6px 18px rgba(2, 6, 23, 0.32);
    cursor: pointer;
    user-select: none;
  }
  .mbt-selection-trigger[hidden] { display: none; }
  .mbt-selection-trigger:hover { background: #0369a1; }
  .mbt-selection-trigger:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
  @media (prefers-color-scheme: light) {
    .mbt-selection-trigger {
      background: #ffffff;
      color: #0f172a;
      border-color: #0369a1;
    }
    .mbt-selection-trigger:hover { background: #e0f2fe; }
  }
`;

export interface WebLearningAdapter {
  lookupSpan: (text: string, anchorOffset: number) => Promise<DictionarySpanMatch | null>;
  lookupWordOffline: (word: string) => Promise<DictionaryEntry | CharacterEntry | null>;
  translateSenses?: (word: string, pinyin: string) => Promise<string[]>;
  translatePageText?: (req: {
    requestId: string;
    text: string;
    mode?: PageTranslationRequestMode;
    explain?: boolean;
    fromCaptionSurface?: boolean;
    allowRemoteFallback?: boolean;
  }) => Promise<PageTranslationResult>;
  cancelPageTranslation?: (requestId: string) => void | Promise<void>;
  openTranslateInSidePanel?: (req: { text: string; promptDownload?: boolean }) => void | Promise<void>;
  openSettingsInSidePanel?: (section: PendingSettingsFocusSection) => void | Promise<void>;
  copyText?: (text: string) => Promise<boolean>;
  annotateReading?: (
    texts: string[],
    mode: Exclude<ReadingMode, 'off'>
  ) => Promise<ReadingAnnotationToken[][]>;
}

export interface WebLearningControllerOptions {
  doc?: Document;
  win?: Window;
  url?: string;
  getSettings: () => WebLearningPublicSettings;
  adapter?: WebLearningAdapter;
  popupCallbacks?: LookupPopupCallbacks;
  hoverDelayMs?: number;
  closeDelayMs?: number;
  selectionDelayMs?: number;
}

interface PendingSelection {
  text: string;
  firstHanOffset: number;
  rect: RectSnapshot;
  range: Range;
  contextSentence: string;
}

function isDictionaryEntry(value: DictionaryEntry | CharacterEntry | null): value is DictionaryEntry {
  return Boolean(value && 'readings' in value && Array.isArray(value.readings));
}

function characterToDictionaryEntry(char: CharacterEntry | undefined, en: boolean): DictionaryEntry | null {
  if (!char) return null;
  const meanings = char.meanings.length > 0 ? char.meanings : char.english;
  const source: DictionaryReading['source'] = char.meanings.length > 0 ? 'cvdict' : 'cedict';
  const fallbackMeaning =
    char.hanViet.length > 0
      ? `Hán Việt: ${char.hanViet.join(', ')}`
      : en
        ? 'No offline definition available'
        : 'Chưa có nghĩa ngoại tuyến';

  const pinyinList = char.readings.length > 0 ? char.readings : [''];
  const readings: DictionaryReading[] = pinyinList.map((pinyin) => ({
    pinyin,
    source,
    senses: (meanings.length > 0 ? meanings : [fallbackMeaning]).map((meaning) => ({ meaning }))
  }));

  return {
    word: char.character,
    traditional: char.traditionalVariants?.[0] || char.character,
    simplified: char.simplifiedVariants?.[0] || char.character,
    readings,
    ...(char.hanViet.length > 0
      ? {
          hanViet: {
            reading: char.hanViet[0],
            source: 'character-derived',
            label: 'Hán Việt (ghép theo chữ)',
            isTranslation: false,
            complete: true,
            perChar: [
              {
                character: char.character,
                readings: char.hanViet,
                selected: char.hanViet[0]
              }
            ]
          }
        }
      : {}),
    characters: [char]
  };
}

function getSelectionRect(range: Range): RectSnapshot {
  const rects = typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [];
  for (let i = rects.length - 1; i >= 0; i -= 1) {
    const r = rects[i];
    if (r.width > 0 || r.height > 0) {
      return snapshotRect(r);
    }
  }
  return snapshotRect(range.getBoundingClientRect());
}

function getCleanSelectionText(sel: Selection): string {
  if (sel.rangeCount === 0) return '';
  const raw = sel.toString();
  if (!raw) return '';
  const fragment = sel.getRangeAt(0).cloneContents();
  const readingRubies = fragment.querySelectorAll(`ruby[${READING_RUBY_ATTR}="1"]`);
  if (readingRubies.length === 0) return raw.trim();
  for (const ruby of Array.from(readingRubies)) {
    for (const annotation of Array.from(ruby.querySelectorAll('rt, rp'))) {
      annotation.remove();
    }
  }
  return (fragment.textContent ?? raw).trim();
}

function extractSelectionContext(range: Range, selectedText: string): string {
  const containerText = range.startContainer?.textContent;
  if (typeof containerText === 'string' && containerText.length > selectedText.length) {
    return extractContextSentence(containerText, range.startOffset) || selectedText.slice(0, 140);
  }
  return selectedText.slice(0, 140);
}

interface SurroundingContext {
  before: string;
  after: string;
}

function extractSurroundingContext(
  text: string,
  start: number,
  end: number,
  radius = 16
): SurroundingContext {
  const safeStart = Math.max(0, Math.min(start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(end, text.length));
  return {
    before: text.slice(Math.max(0, safeStart - radius), safeStart),
    after: text.slice(safeEnd, Math.min(text.length, safeEnd + radius))
  };
}

function resolveSelectionSurrounding(
  selection: PendingSelection,
  match: DictionarySpanMatch
): SurroundingContext {
  const containerText = selection.range.startContainer?.textContent;
  if (
    typeof containerText === 'string' &&
    selection.range.startContainer === selection.range.endContainer &&
    selection.range.startContainer.nodeType === Node.TEXT_NODE &&
    selection.range.toString() === selection.text
  ) {
    return extractSurroundingContext(
      containerText,
      selection.range.startOffset + match.start,
      selection.range.startOffset + match.end
    );
  }
  const fromSelection = extractSurroundingContext(selection.text, match.start, match.end);
  if (fromSelection.before || fromSelection.after) {
    return fromSelection;
  }
  const idx = selection.contextSentence.indexOf(match.matchedWord);
  if (idx >= 0) {
    return extractSurroundingContext(
      selection.contextSentence,
      idx,
      idx + match.matchedWord.length
    );
  }
  return { before: '', after: '' };
}

export function createRuntimeWebLearningAdapter(): WebLearningAdapter {
  return {
    async lookupSpan(text: string, anchorOffset: number): Promise<DictionarySpanMatch | null> {
      const response = await chrome.runtime.sendMessage({
        type: 'LOOKUP_SPAN',
        text,
        anchorOffset
      });
      if (response?.ok && response.match) {
        return response.match as DictionarySpanMatch;
      }
      return null;
    },
    async lookupWordOffline(word: string): Promise<DictionaryEntry | CharacterEntry | null> {
      const response = await chrome.runtime.sendMessage({
        type: 'LOOKUP_WORD',
        word,
        offlineOnly: true
      });
      if (response?.ok && Array.isArray(response.readings)) {
        return response as DictionaryEntry;
      }
      if (response?.ok && response.character) {
        return response.character as CharacterEntry;
      }
      return null;
    },
    async translateSenses(word: string, pinyin: string): Promise<string[]> {
      const response = await chrome.runtime.sendMessage({
        type: 'TRANSLATE_DICTIONARY_SENSES',
        word,
        pinyin
      });
      if (!response?.ok || !Array.isArray(response.senses)) {
        throw new Error('Translation unavailable');
      }
      return response.senses;
    },
    async translatePageText(req): Promise<PageTranslationResult> {
      const response = (await chrome.runtime.sendMessage({
        type: 'TRANSLATE_PAGE_TEXT',
        requestId: req.requestId,
        text: req.text,
        mode: req.mode,
        explain: req.explain,
        ...(req.fromCaptionSurface !== undefined ? { fromCaptionSurface: req.fromCaptionSurface } : {}),
        allowRemoteFallback: req.allowRemoteFallback
      })) as PageTranslationResult | undefined;
      if (response && typeof response.ok === 'boolean') {
        return response;
      }
      return {
        ok: false,
        requestId: req.requestId,
        code: 'REMOTE_ERROR',
        error: formatPageTranslationError('REMOTE_ERROR', 'vi')
      };
    },
    cancelPageTranslation(requestId: string): void {
      chrome.runtime.sendMessage({ type: 'CANCEL_PAGE_TRANSLATION', requestId }).catch(() => {});
    },
    async openTranslateInSidePanel(req): Promise<void> {
      await chrome.runtime
        .sendMessage({
          type: 'OPEN_TRANSLATE_IN_SIDEPANEL',
          text: req.text,
          promptDownload: req.promptDownload
        })
        .catch(() => {});
    },
    async openSettingsInSidePanel(section): Promise<void> {
      await chrome.runtime
        .sendMessage({
          type: 'OPEN_SETTINGS_IN_SIDEPANEL',
          section
        })
        .catch(() => {});
    },
    async annotateReading(
      texts: string[],
      mode: Exclude<ReadingMode, 'off'>
    ): Promise<ReadingAnnotationToken[][]> {
      const response = await chrome.runtime.sendMessage({
        type: 'ANNOTATE_READING_TEXT',
        texts,
        mode
      });
      if (response?.ok && Array.isArray(response.annotations)) {
        return response.annotations as ReadingAnnotationToken[][];
      }
      return texts.map((text) => [{ text }]);
    }
  };
}

const HAN_CHAR_GLOBAL_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/g;
const PASSAGE_PUNCT_RE = /[，,。？！?!；;：\n]/;

function isPassageSelection(text: string): boolean {
  if (countUnicodeCharacters(text) > PAGE_TRANSLATION_MAX_CHARS) return true;
  if (PASSAGE_PUNCT_RE.test(text)) return true;
  const hanMatches = text.match(HAN_CHAR_GLOBAL_RE);
  return (hanMatches?.length ?? 0) > 4;
}

export class WebLearningController {
  private readonly doc: Document;
  private readonly win: Window;
  private readonly url: string;
  private readonly getSettings: () => WebLearningPublicSettings;
  private readonly adapter: WebLearningAdapter;
  private readonly popupCallbacks: LookupPopupCallbacks;
  private readonly hoverDelayMs: number;
  private readonly closeDelayMs: number;
  private readonly selectionDelayMs: number;

  private active = false;
  private destroyed = false;
  private listeners: AbortController | null = null;
  private hostEl: HTMLElement | null = null;
  private selectionTrigger: HTMLButtonElement | null = null;
  private popup: LookupPopup | null = null;
  private switchToTranslateBtn: HTMLButtonElement | null = null;
  private translationCard: TranslationCard | null = null;
  private lastSelectionSnapshot: PendingSelection | null = null;
  private readingMode: ReadingModeAnnotator | null = null;

  private sentenceTimer?: number;
  private popupHit: CaretHitResult | null = null;
  private hoverSentence = '';
  private altKeyHeld = false;
  private lastPointer: { x: number; y: number } | null = null;
  private hoverTimer?: number;
  private closeTimer?: number;
  private selectionTimer?: number;

  private activeRequestId = 0;
  private openedBy: 'hover' | 'selection' | null = null;
  private activeHoverKey = '';
  private highlightStyle?: HTMLStyleElement;
  private activeSpanRange: Range | null = null;
  private lastAnchorRect: RectSnapshot | null = null;
  private pendingSelection: PendingSelection | null = null;

  constructor(options: WebLearningControllerOptions) {
    this.doc = options.doc ?? document;
    this.win = options.win ?? this.doc.defaultView ?? window;
    this.url = options.url ?? this.win.location?.href ?? '';
    this.getSettings = options.getSettings;
    this.adapter = options.adapter ?? createRuntimeWebLearningAdapter();
    this.popupCallbacks = options.popupCallbacks ?? {};
    this.hoverDelayMs = options.hoverDelayMs ?? 80;
    this.closeDelayMs = options.closeDelayMs ?? 200;
    this.selectionDelayMs = options.selectionDelayMs ?? 80;

    if (shouldEnableWebLearning(this.getSettings(), this.url)) {
      this.activate(this.getSettings());
    }
  }

  isActive(): boolean {
    return this.active;
  }

  getReadingMode(): ReadingMode {
    return this.readingMode?.getMode() ?? 'off';
  }

  updateSettings(nextSettings: WebLearningPublicSettings): void {
    if (this.destroyed) return;
    const shouldBeActive = shouldEnableWebLearning(nextSettings, this.url);
    if (!shouldBeActive) {
      this.deactivate();
      return;
    }
    if (!this.active) {
      this.activate(nextSettings);
      return;
    }
    this.cancelSentenceHover();
    this.translationCard?.applyAppearance();
    if (this.pendingSelection) this.showSelectionTrigger(getSelectionRect(this.pendingSelection.range));
    void this.syncReadingMode(nextSettings);
    if (nextSettings.webHoverLookupEnabled === false) {
      this.win.clearTimeout(this.hoverTimer);
      if (this.popup?.isOpen() && this.openedBy === 'hover' && !this.popup.isPinned()) {
        this.activeRequestId += 1;
        this.popup.close(false);
      }
    }
    if (nextSettings.webSelectionLookupEnabled === false) {
      this.win.clearTimeout(this.selectionTimer);
      this.hideSelectionTrigger();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.deactivate();
  }

  private activate(initialSettings?: WebLearningPublicSettings): void {
    if (this.active || this.destroyed) return;
    this.active = true;

    const existing = this.doc.getElementById(WEB_LEARNING_HOST_ID);
    if (existing) existing.remove();

    const host = this.doc.createElement('div');
    host.id = WEB_LEARNING_HOST_ID;
    host.setAttribute('data-mbt-extension-ui', 'true');
    const shadow = host.attachShadow({ mode: 'open' });

    const style = this.doc.createElement('style');
    style.textContent = TRIGGER_STYLES;

    const trigger = this.doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'mbt-selection-trigger';
    trigger.hidden = true;
    trigger.innerHTML = `<svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true"
      fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2 5h13M8.5 2v3M12 5Q11 13 3 17M5 9q2 4 6 6M12 22l5-13 5 13M14 18h6"/>
    </svg>`;

    // Preserve native page text selection when pressing the floating selection trigger.
    const preserveSelection = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    trigger.addEventListener('pointerdown', preserveSelection);
    trigger.addEventListener('mousedown', preserveSelection);
    trigger.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.onSelectionTriggerClick();
    });

    shadow.append(style, trigger);
    (this.doc.documentElement || this.doc.body).append(host);

    this.hostEl = host;
    this.selectionTrigger = trigger;
    this.popup = new LookupPopup(shadow, this.getSettings, this.popupCallbacks, {
      isEventInsideTarget: (event) => {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        return Boolean(
          (this.selectionTrigger && path.includes(this.selectionTrigger)) ||
            (this.translationCard && path.includes(this.translationCard.element))
        );
      },
      getAnchorRect: () => this.resolveAnchorRect(),
      onMouseEnterPopup: () => this.win.clearTimeout(this.closeTimer),
      onMouseLeavePopup: () => this.scheduleHoverClose(),
      onClosed: () => this.resetLookupState()
    });

    const footerActions = this.popup.element.querySelector('.mbt-lookup-footer-actions');
    if (footerActions) {
      const switchBtn = this.doc.createElement('button');
      switchBtn.type = 'button';
      switchBtn.className = 'mbt-lookup-to-translate';
      switchBtn.hidden = true;
      switchBtn.addEventListener('mousedown', preserveSelection);
      switchBtn.addEventListener('click', () => {
        if (this.popupHit) {
          if (this.doc.getSelection()?.isCollapsed) this.translateSentence(this.popupHit);
          else {
            this.evaluateSelection();
            this.onSelectionTriggerClick();
          }
          return;
        }
        const snapshot = this.lastSelectionSnapshot;
        this.popup?.close(false);
        if (snapshot) {
          this.openTranslationForSelection(snapshot);
        }
      });
      footerActions.prepend(switchBtn);
      this.switchToTranslateBtn = switchBtn;
    }

    this.translationCard = new TranslationCard(shadow, this.getSettings, {
      isEventInsideTarget: (event) => {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        return Boolean(
          (this.popup && path.includes(this.popup.element)) ||
          (this.selectionTrigger && path.includes(this.selectionTrigger)) ||
            (this.switchToTranslateBtn && path.includes(this.switchToTranslateBtn))
        );
      },
      getAnchorRect: () => this.resolveAnchorRect(),
      annotate: this.adapter.annotateReading,
      lookupOffline: async word => {
        const entry = await this.adapter.lookupWordOffline(word);
        return isDictionaryEntry(entry) ? entry :
          characterToDictionaryEntry(entry ?? undefined, this.getSettings().uiLocale === 'en');
      },
      onWordLookup: (word, sentence, rect) => {
        if (!this.popup) return;
        this.activeSpanRange = null;
        this.lastAnchorRect = rect;
        this.openedBy = 'selection';
        if (this.switchToTranslateBtn) this.switchToTranslateBtn.hidden = true;
        // Both surfaces use the maximum z-index. Paint the nested lookup last.
        shadow.append(this.popup.element);
        this.popup.openShell(rect, false);
        void this.selectAlternativeWord(word, [word], sentence, { before: '', after: '' });
      },
      onSwitchToLookup: () => {
        const snapshot = this.lastSelectionSnapshot;
        if (snapshot) {
          void this.performSelectionLookup(snapshot);
        }
      },
      translatePageText: (req) =>
        this.adapter.translatePageText
          ? this.adapter.translatePageText(req)
          : Promise.resolve({
              ok: false,
              requestId: req.requestId,
              code: 'LOCAL_UNAVAILABLE',
              error: formatPageTranslationError(
                'LOCAL_UNAVAILABLE',
                this.getSettings().uiLocale || 'vi'
              )
            }),
      cancelPageTranslation: (reqId) => this.adapter.cancelPageTranslation?.(reqId),
      openTranslateInSidePanel: (req) => this.adapter.openTranslateInSidePanel?.(req),
      openSettingsInSidePanel: (section) => this.adapter.openSettingsInSidePanel?.(section),
      copyText: this.adapter.copyText
    });

    if (this.adapter.annotateReading) {
      this.readingMode = new ReadingModeAnnotator({
        doc: this.doc,
        win: this.win,
        annotate: this.adapter.annotateReading
      });
      void this.syncReadingMode(initialSettings ?? this.getSettings());
    }
    this.listeners = new AbortController();
    const signal = this.listeners.signal;
    this.doc.addEventListener('mousemove', this.onMouseMove, { signal, passive: true });
    this.doc.addEventListener('mouseup', this.onMouseUp, { signal, passive: true });
    this.doc.addEventListener('selectionchange', this.onSelectionChange, { signal });
    this.win.addEventListener('keydown', this.onKeyDown, { signal });
    this.win.addEventListener('keyup', this.onKeyUp, { signal });
    this.doc.addEventListener('mouseleave', this.cancelSentenceHover, { signal });
    this.win.addEventListener('blur', this.onWindowBlur, { signal });
    this.doc.addEventListener(
      'scroll',
      () => {
        this.cancelSentenceHover();
        this.lastPointer = null;
        if (this.selectionTrigger && !this.selectionTrigger.hidden && this.pendingSelection) {
          this.positionSelectionTrigger(getSelectionRect(this.pendingSelection.range));
        }
      },
      { capture: true, passive: true, signal }
    );
  }

  private deactivate(): void {
    this.cancelSentenceHover();
    this.active = false;
    this.activeRequestId += 1;
    this.altKeyHeld = false;
    this.lastPointer = null;
    this.win.clearTimeout(this.hoverTimer);
    this.win.clearTimeout(this.closeTimer);
    this.win.clearTimeout(this.selectionTimer);
    this.listeners?.abort();
    this.listeners = null;

    this.popup?.dispose();
    this.popup = null;
    this.switchToTranslateBtn = null;
    this.translationCard?.dispose();
    this.translationCard = null;
    this.readingMode?.destroy();
    this.readingMode = null;
    this.selectionTrigger = null;
    this.hostEl?.remove();
    this.hostEl = null;
    this.resetLookupState();
    this.pendingSelection = null;
    this.lastSelectionSnapshot = null;
  }

  private readingRevision = 0;

  private async syncReadingMode(settings: WebLearningPublicSettings): Promise<void> {
    if (!this.readingMode) return Promise.resolve();
    const hostname = normalizeSiteHostname(this.url);
    const nextMode = shouldEnableWebLearning(settings, this.url)
      ? getReadingModeForHost(settings, hostname)
      : 'off';
    const revision = ++this.readingRevision;
    const reader = this.readingMode;
    const prefs = settings.readingAppearance;
    let known: string[] = [];
    if (nextMode !== 'off' && (prefs?.filterPinyin || prefs?.filterHanViet || prefs?.highlightOpacity)
      && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      const response = await chrome.runtime.sendMessage({ type: 'KNOWN_WORDS_LIST' }).catch(() => null);
      if (revision !== this.readingRevision || reader !== this.readingMode) return;
      if (response?.ok && Array.isArray(response.words)) known = response.words;
    }
    return reader.setMode(nextMode, prefs, known);
  }

  private clearHighlight(): void {
    if (!this.highlightStyle) return;
    CSS.highlights.delete('mbt-phrase');
    this.highlightStyle.remove();
    this.highlightStyle = undefined;
  }

  private resetLookupState(): void {
    this.win.clearTimeout(this.closeTimer);
    this.popupHit = null;
    this.openedBy = null;
    this.activeHoverKey = '';
    this.clearHighlight();
    this.activeSpanRange = null;
    this.lastAnchorRect = null;
    if (this.switchToTranslateBtn) {
      this.switchToTranslateBtn.hidden = true;
    }
  }

  private resolveAnchorRect(): RectSnapshot | null {
    if (this.activeSpanRange && this.activeSpanRange.startContainer.isConnected) {
      const liveRect = snapshotRect(this.activeSpanRange.getBoundingClientRect());
      if (liveRect.width > 0 || liveRect.height > 0) {
        this.lastAnchorRect = liveRect;
      }
    }
    return this.lastAnchorRect;
  }

  private isEventInsideHost(target: EventTarget | null): boolean {
    if (!this.hostEl || !(target instanceof Node)) return false;
    return target === this.hostEl || this.hostEl.contains(target);
  }

  private readonly cancelSentenceHover = (): void => {
    this.win.clearTimeout(this.sentenceTimer);
    this.hoverSentence = '';
  };

  private matchesSentenceShortcut(event: KeyboardEvent | MouseEvent): boolean {
    const settings = this.getSettings();
    if (!event.shiftKey || event.metaKey || settings.webHoverLookupEnabled === false) return false;
    switch (settings.sentenceShortcut ?? 'alt_shift') {
      case 'alt_shift': return event.altKey && !event.ctrlKey;
      case 'ctrl_shift': return event.ctrlKey && !event.altKey;
      default: return false;
    }
  }

  private scheduleSentenceHover(x: number, y: number): void {
    this.win.clearTimeout(this.hoverTimer);
    if (this.popup?.isPinned() || this.translationCard?.isPinned()) return;
    const hit = hitTestChineseAtPoint(this.doc, x, y);
    if (!hit || !this.doc.getSelection()?.isCollapsed) {
      this.cancelSentenceHover();
      return;
    }
    if (hit.sentence === this.hoverSentence) return;
    this.cancelSentenceHover();
    this.hoverSentence = hit.sentence;
    this.sentenceTimer = this.win.setTimeout(() => {
      if (hit.textNode.isConnected && this.doc.getSelection()?.isCollapsed &&
          !this.translationCard?.isPinned() && !this.popup?.isPinned()) {
        this.translateSentence(hit, 'ai_first');
      }
    }, 500);
  }

  private translateSentence(
    hit: CaretHitResult,
    mode: Extract<PageTranslationRequestMode, 'auto_local' | 'ai_first'> = 'auto_local'
  ): void {
    const range = hit.createSpanRange(hit.anchorOffset, hit.anchorOffset + 1);
    if (!range) return;
    this.openTranslationForSelection({
      text: hit.sentence,
      firstHanOffset: hit.sentence.search(HAN_CHAR_RE),
      contextSentence: hit.sentence,
      rect: hit.anchorRect,
      range
    }, mode);
  }

  private readonly onMouseMove = (event: MouseEvent): void => {
    if (!this.active) return;
    if (this.popup?.isHovering() || this.isEventInsideHost(event.target)) {
      this.lastPointer = null;
      this.cancelSentenceHover();
      return;
    }

    this.lastPointer = { x: event.clientX, y: event.clientY };
    this.altKeyHeld = event.altKey;
    if (this.matchesSentenceShortcut(event)) {
      this.scheduleSentenceHover(event.clientX, event.clientY);
      return;
    }
    this.cancelSentenceHover();

    if (
      event.shiftKey ||
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      this.getSettings().webHoverLookupEnabled === false
    ) {
      this.win.clearTimeout(this.hoverTimer);
      if (this.popup?.isOpen() && this.openedBy === 'hover' && !this.popup.isPinned()) {
        if (!event.altKey) {
          this.activeRequestId += 1;
          this.popup.close(false);
        } else {
          this.scheduleHoverClose();
        }
      }
      return;
    }

    if (this.popup?.isPinned()) return;

    this.scheduleHoverHitTest(event.clientX, event.clientY);
  };

  private scheduleHoverHitTest(clientX: number, clientY: number): void {
    this.win.clearTimeout(this.hoverTimer);
    const run = () => {
      if (
        !this.active ||
        !this.altKeyHeld ||
        this.popup?.isHovering() ||
        this.popup?.isPinned() ||
        this.getSettings().webHoverLookupEnabled === false
      ) {
        return;
      }
      const hit = hitTestChineseAtPoint(this.doc, clientX, clientY);
      if (!hit) {
        this.activeHoverKey = '';
        this.scheduleHoverClose();
        return;
      }
      const hoverKey = `${hit.charOffset}:${hit.text}`;
      if (hoverKey === this.activeHoverKey && this.popup?.isOpen()) {
        this.win.clearTimeout(this.closeTimer);
        return;
      }
      this.win.clearTimeout(this.closeTimer);
      this.activeHoverKey = hoverKey;
      void this.performHoverLookup(hit);
    };

    if (this.hoverDelayMs <= 0) {
      run();
    } else {
      this.hoverTimer = this.win.setTimeout(run, this.hoverDelayMs);
    }
  }

  private scheduleHoverClose(): void {
    this.win.clearTimeout(this.closeTimer);
    if (!this.popup?.isOpen() || this.openedBy !== 'hover' || this.popup.isPinned() || this.popup.isHovering()) {
      return;
    }
    this.closeTimer = this.win.setTimeout(() => {
      if (this.popup?.isOpen() && this.openedBy === 'hover' && !this.popup.isPinned() && !this.popup.isHovering()) {
        this.activeRequestId += 1;
        this.popup.close(false);
      }
    }, this.closeDelayMs);
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.active) return;
    if (event.repeat) return;
    if (event.key === 'Shift' || event.key === 'Escape') this.win.clearTimeout(this.hoverTimer);
    if (event.key === 'Escape' || !this.matchesSentenceShortcut(event)) {
      this.cancelSentenceHover();
    } else if (this.lastPointer && ['Alt', 'Control', 'Shift'].includes(event.key)) {
      this.scheduleSentenceHover(this.lastPointer.x, this.lastPointer.y);
      return;
    }
    if (event.key === 'Alt' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      this.altKeyHeld = true;
      if (
        this.lastPointer &&
        !this.popup?.isHovering() &&
        !this.popup?.isPinned() &&
        this.getSettings().webHoverLookupEnabled !== false
      ) {
        this.scheduleHoverHitTest(this.lastPointer.x, this.lastPointer.y);
      }
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (!this.active) return;
    if (!this.matchesSentenceShortcut(event)) this.cancelSentenceHover();
    if (event.key === 'Alt' || !event.altKey) {
      this.altKeyHeld = false;
      this.win.clearTimeout(this.hoverTimer);
      if (this.openedBy === 'hover' && !this.popup?.isPinned() && !this.popup?.isHovering()) {
        this.activeRequestId += 1;
        this.popup?.close(false);
      }
    } else if (event.shiftKey || event.key === 'Shift') {
      this.scheduleSelectionEvaluation();
    }
  };

  private readonly onWindowBlur = (): void => {
    this.cancelSentenceHover();
    this.altKeyHeld = false;
    this.win.clearTimeout(this.hoverTimer);
    if (this.openedBy === 'hover' && !this.popup?.isPinned()) {
      this.activeRequestId += 1;
      this.popup?.close(false);
    }
  };

  private readonly onMouseUp = (event: MouseEvent): void => {
    if (!this.active || this.isEventInsideHost(event.target)) return;
    this.scheduleSelectionEvaluation(0);
  };

  private readonly onSelectionChange = (): void => {
    if (!this.active) return;
    if (!this.doc.getSelection()?.isCollapsed) this.cancelSentenceHover();
    this.scheduleSelectionEvaluation(this.selectionDelayMs);
  };

  private scheduleSelectionEvaluation(delayMs = this.selectionDelayMs): void {
    this.win.clearTimeout(this.selectionTimer);
    if (delayMs <= 0) {
      this.evaluateSelection();
    } else {
      this.selectionTimer = this.win.setTimeout(() => this.evaluateSelection(), delayMs);
    }
  }

  private evaluateSelection(): void {
    if (!this.active || this.getSettings().webSelectionLookupEnabled === false) {
      this.hideSelectionTrigger();
      return;
    }
    const activeEl = this.doc.activeElement;
    if (activeEl && isExcludedWebTarget(activeEl, this.win)) {
      this.hideSelectionTrigger();
      return;
    }
    const sel = this.doc.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      this.hideSelectionTrigger();
      return;
    }
    if (
      isExcludedWebTarget(sel.anchorNode, this.win) ||
      isExcludedWebTarget(sel.focusNode, this.win)
    ) {
      this.hideSelectionTrigger();
      return;
    }

    const rawText = getCleanSelectionText(sel);
    if (!rawText || !HAN_CHAR_RE.test(rawText)) {
      this.hideSelectionTrigger();
      return;
    }

    const range = sel.getRangeAt(0);
    const rect = getSelectionRect(range);
    const firstHanOffset = rawText.search(HAN_CHAR_RE);
    this.pendingSelection = {
      text: rawText,
      firstHanOffset: firstHanOffset >= 0 ? firstHanOffset : 0,
      rect,
      range: range.cloneRange(),
      contextSentence: extractSelectionContext(range, rawText)
    };
    this.showSelectionTrigger(rect);
  }

  private showSelectionTrigger(rect: RectSnapshot): void {
    if (!this.selectionTrigger) return;
    const en = this.getSettings().uiLocale === 'en';
    const label = en ? 'Look up selected Chinese text' : 'Tra nghĩa đoạn chữ Hán đã chọn';
    this.selectionTrigger.setAttribute('aria-label', label);
    this.selectionTrigger.title = label;
    this.selectionTrigger.hidden = false;
    const size = this.getSettings().cardIconSize ?? 34;
    this.selectionTrigger.style.width = this.selectionTrigger.style.height = `${size}px`;
    this.positionSelectionTrigger(rect);
  }

  private positionSelectionTrigger(rect: RectSnapshot): void {
    if (!this.selectionTrigger || this.selectionTrigger.hidden) return;
    const bounds = getViewportBounds(this.win, this.doc);
    const width = this.selectionTrigger.offsetWidth || 34;
    const height = this.selectionTrigger.offsetHeight || 26;
    const anchor = {
      ...rect,
      left: rect.right > rect.left ? rect.right + 4 : rect.left
    };
    const pos = clampPopupPosition(anchor, width, height, bounds, 6);
    this.selectionTrigger.style.left = `${pos.left}px`;
    this.selectionTrigger.style.top = `${pos.top}px`;
  }

  private hideSelectionTrigger(): void {
    this.pendingSelection = null;
    if (this.selectionTrigger) {
      this.selectionTrigger.hidden = true;
    }
  }

  private onSelectionTriggerClick(): void {
    const snapshot = this.pendingSelection;
    if (!snapshot || !this.active) return;
    this.hideSelectionTrigger();
    this.lastSelectionSnapshot = snapshot;
    if (isPassageSelection(snapshot.text)) {
      this.openTranslationForSelection(snapshot);
    } else {
      void this.performSelectionLookup(snapshot);
    }
  }

  private openTranslationForSelection(
    selection: PendingSelection,
    mode: Extract<PageTranslationRequestMode, 'auto_local' | 'ai_first'> = 'auto_local'
  ): void {
    if (!this.translationCard) return;
    this.activeRequestId += 1;
    this.popup?.close(false);
    this.lastSelectionSnapshot = selection;
    this.clearHighlight();
    this.activeSpanRange = selection.range;
    this.lastAnchorRect = selection.rect;
    this.translationCard.openAndTranslate(selection.text, selection.rect, mode);
  }

  private async performHoverLookup(hit: CaretHitResult): Promise<void> {
    if (!this.popup) return;
    if (this.translationCard && !this.translationCard.isPinned()) {
      this.translationCard.close();
    }
    const reqId = ++this.activeRequestId;
    const popupReqId = this.popup.nextRequestId();
    const en = this.getSettings().uiLocale === 'en';

    this.openedBy = 'hover';
    this.clearHighlight();
    this.activeSpanRange = null;
    this.lastAnchorRect = hit.anchorRect;
    this.popupHit = hit;
    if (this.switchToTranslateBtn) {
      this.switchToTranslateBtn.textContent = en ? 'Translate sentence' : 'Dịch câu';
      this.switchToTranslateBtn.hidden = false;
    }
    this.popup.openShell(hit.anchorRect, false);
    this.popup.setHeadword(hit.text[hit.anchorOffset] || '', '', hit.contextSentence);
    this.popup.showLoading(en);

    try {
      const match = await this.adapter.lookupSpan(hit.text, hit.anchorOffset);
      if (this.isStale(reqId, popupReqId)) return;
      if (!match) {
        this.popup.close(false);
        return;
      }

      const spanRange = hit.createSpanRange(match.start, match.end);
      if (spanRange) {
        this.activeSpanRange = spanRange;
        // Keep native selections and page event handlers intact.
        if (typeof Highlight !== 'undefined' && CSS.highlights) {
          this.highlightStyle = this.doc.createElement('style');
          this.highlightStyle.textContent = '::highlight(mbt-phrase) { background: #fde68a; color: #111827; }';
          this.doc.head.append(this.highlightStyle);
          CSS.highlights.set('mbt-phrase', new Highlight(spanRange));
        }
        const rect = snapshotRect(spanRange.getBoundingClientRect());
        if (rect.width > 0 || rect.height > 0) {
          this.lastAnchorRect = rect;
        }
      }

      const surrounding = extractSurroundingContext(hit.text, match.start, match.end);
      this.renderSpanMatch(match, hit.contextSentence, surrounding, reqId, popupReqId);
    } catch {
      if (this.isStale(reqId, popupReqId)) return;
      this.popup.showError(en);
    }
  }

  private async performSelectionLookup(selection: PendingSelection): Promise<void> {
    if (!this.popup) return;
    this.translationCard?.close();
    const reqId = ++this.activeRequestId;
    const popupReqId = this.popup.nextRequestId();
    const en = this.getSettings().uiLocale === 'en';

    this.popupHit = null;
    this.openedBy = 'selection';
    this.lastSelectionSnapshot = selection;
    this.activeHoverKey = '';
    this.clearHighlight();
    this.activeSpanRange = selection.range;
    this.lastAnchorRect = selection.rect;
    this.popup.openShell(selection.rect, false);
    if (this.switchToTranslateBtn) {
      this.switchToTranslateBtn.textContent = en ? 'Translate' : 'Dịch đoạn';
      this.switchToTranslateBtn.hidden = false;
    }
    const previewWord = selection.text.slice(selection.firstHanOffset, selection.firstHanOffset + 4);
    this.popup.setHeadword(previewWord, '', selection.contextSentence);
    this.popup.showLoading(en);

    try {
      const match = await this.adapter.lookupSpan(selection.text, selection.firstHanOffset);
      if (this.isStale(reqId, popupReqId)) return;
      if (!match) {
        this.popup.showError(en);
        return;
      }

      const surrounding = resolveSelectionSurrounding(selection, match);
      this.renderSpanMatch(match, selection.contextSentence, surrounding, reqId, popupReqId);
    } catch {
      if (this.isStale(reqId, popupReqId)) return;
      this.popup.showError(en);
    }
  }

  private isStale(reqId: number, popupReqId: number): boolean {
    return (
      this.destroyed ||
      !this.active ||
      !this.popup ||
      reqId !== this.activeRequestId ||
      !this.popup.isCurrentRequest(popupReqId)
    );
  }

  private renderSpanMatch(
    match: DictionarySpanMatch,
    contextSentence: string,
    surrounding: SurroundingContext,
    reqId: number,
    popupReqId: number
  ): void {
    if (!this.popup) return;
    const en = this.getSettings().uiLocale === 'en';
    const entry = match.entry ?? characterToDictionaryEntry(match.characters[0], en);
    if (!entry) {
      this.popup.showError(en);
      return;
    }

    this.renderAlternativeChips(
      [match.matchedWord, ...match.alternatives.slice(0, 4)],
      match.matchedWord,
      contextSentence,
      surrounding
    );
    this.showResolvedEntry(entry, contextSentence, surrounding);

    if (this.isStale(reqId, popupReqId)) return;
    this.popup.reposition();
  }

  private renderAlternativeChips(
    words: string[],
    activeWord: string,
    contextSentence: string,
    surrounding: SurroundingContext
  ): void {
    if (!this.popup) return;
    const uniqueWords = Array.from(new Set(words.filter(Boolean)));
    this.popup.optionsContainer.replaceChildren();
    if (uniqueWords.length <= 1) return;

    for (const word of uniqueWords) {
      const button = this.doc.createElement('button');
      button.type = 'button';
      button.textContent = word;
      button.setAttribute('aria-pressed', String(word === activeWord));
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-pressed') === 'true') return;
        void this.selectAlternativeWord(word, uniqueWords, contextSentence, surrounding);
      });
      this.popup.optionsContainer.append(button);
    }
  }

  private async selectAlternativeWord(
    word: string,
    allWords: string[],
    contextSentence: string,
    surrounding: SurroundingContext
  ): Promise<void> {
    if (!this.popup) return;
    const reqId = ++this.activeRequestId;
    const popupReqId = this.popup.nextRequestId();
    const en = this.getSettings().uiLocale === 'en';

    this.renderAlternativeChips(allWords, word, contextSentence, surrounding);
    this.popup.setHeadword(word, '', contextSentence);
    this.popup.showLoading(en);

    try {
      const resolved = await this.adapter.lookupWordOffline(word);
      if (this.isStale(reqId, popupReqId)) return;
      const entry = isDictionaryEntry(resolved)
        ? resolved
        : characterToDictionaryEntry(resolved ?? undefined, en);
      if (!entry) {
        this.popup.showError(en);
        return;
      }
      this.showResolvedEntry(entry, contextSentence, surrounding);
    } catch {
      if (this.isStale(reqId, popupReqId)) return;
      this.popup.showError(en);
    }
  }

  private showResolvedEntry(
    entry: DictionaryEntry,
    contextSentence: string,
    surrounding: SurroundingContext = { before: '', after: '' }
  ): void {
    if (!this.popup) return;
    const en = this.getSettings().uiLocale === 'en';
    const primaryPinyin = entry.readings[0]?.pinyin ?? '';
    this.popup.setHeadword(entry.word, primaryPinyin, contextSentence);
    this.popup.showDictionaryEntry(
      entry,
      { before: surrounding.before, after: surrounding.after, pinyin: primaryPinyin },
      en,
      (pinyin) =>
        this.adapter.translateSenses
          ? this.adapter.translateSenses(entry.word, pinyin)
          : Promise.reject(new Error('Translation unavailable'))
    );
  }
}
