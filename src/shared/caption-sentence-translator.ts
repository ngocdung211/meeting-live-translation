import { TranslationCard } from '../content-web/translation-card';
import type { CaptionSettings } from './content-settings';
import { LookupPopup, snapshotRect, type RectSnapshot } from './dictionary-popup';
import type { DictionaryEntry } from './dictionary-types';
import { formatPageTranslationError, type PageTranslationResult } from './page-translation';
import { normalizeSiteHostname } from './site-blacklist';
import type {
  PageTranslationRequestMode,
  PendingSettingsFocusSection,
  ReadingAnnotationToken,
  ReadingMode
} from './types';

const DEFAULT_HOVER_DELAY_MS = 500;
const CAPTION_ITEM_SELECTOR = '.mbt-item';

export interface CaptionSentenceTranslatorAdapter {
  translatePageText: (req: {
    requestId: string;
    text: string;
    mode?: PageTranslationRequestMode;
    fromCaptionSurface?: boolean;
    explain?: boolean;
    allowRemoteFallback?: boolean;
  }) => Promise<PageTranslationResult>;
  cancelPageTranslation?: (requestId: string) => void | Promise<void>;
  openTranslateInSidePanel?: (req: { text: string; promptDownload?: boolean }) => void | Promise<void>;
  openSettingsInSidePanel?: (section: PendingSettingsFocusSection) => void | Promise<void>;
  annotateReading?: (
    texts: string[],
    mode: Exclude<ReadingMode, 'off'>
  ) => Promise<ReadingAnnotationToken[][]>;
  lookupWordOffline?: (word: string) => Promise<DictionaryEntry | null | undefined>;
}

export interface CaptionSentenceTranslatorOptions {
  hoverDelayMs?: number;
  adapter?: CaptionSentenceTranslatorAdapter;
  getSourceUrl?: () => string;
}

function createDefaultAdapter(): CaptionSentenceTranslatorAdapter {
  return {
    async translatePageText(req): Promise<PageTranslationResult> {
      const response = (await chrome.runtime.sendMessage({
        type: 'TRANSLATE_PAGE_TEXT',
        requestId: req.requestId,
        text: req.text,
        mode: req.mode,
        fromCaptionSurface: true,
        explain: req.explain,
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
    },
    async lookupWordOffline(word: string): Promise<DictionaryEntry | null> {
      const response = await chrome.runtime.sendMessage({
        type: 'LOOKUP_WORD',
        word,
        offlineOnly: true
      });
      if (response?.ok && Array.isArray(response.readings)) {
        return response as DictionaryEntry;
      }
      return null;
    }
  };
}

function extractSourceText(item: HTMLElement): string {
  const explicit = item.dataset.sourceText?.trim();
  if (explicit) return explicit;
  return item.querySelector('.mbt-plain-src')?.textContent?.trim() ?? '';
}

/**
 * Triggers on-demand AI TranslationCard for hovered `.mbt-item` rows on a Caption Surface
 * (floating overlay or Document PiP) without disturbing live caption scrolling or mutations.
 */
export class CaptionSentenceTranslator {
  private readonly adapter: CaptionSentenceTranslatorAdapter;
  private readonly hoverDelayMs: number;
  private readonly win: Window;
  private readonly card: TranslationCard;
  private readonly listeners = new AbortController();

  private nestedLookup: LookupPopup | null = null;
  private savedAnchorRect: RectSnapshot | null = null;
  private hoveredItem: HTMLElement | null = null;
  private pendingItem: HTMLElement | null = null;
  private hoverTimer: number | undefined;

  constructor(
    private readonly captionsContainer: HTMLElement,
    private readonly mount: HTMLElement | ShadowRoot,
    private readonly getSettings: () => CaptionSettings,
    options: CaptionSentenceTranslatorOptions = {}
  ) {
    this.adapter = options.adapter ?? createDefaultAdapter();
    this.hoverDelayMs = options.hoverDelayMs ?? DEFAULT_HOVER_DELAY_MS;
    this.win = mount.ownerDocument.defaultView!;

    this.card = new TranslationCard(mount, getSettings, {
      isEventInsideTarget: (event) => {
        if (!this.nestedLookup) return false;
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        return path.includes(this.nestedLookup.element);
      },
      // Keep the card anchored to the snapshot rect across live caption scrolls and mutations.
      getAnchorRect: () => this.savedAnchorRect,
      getSourceHostname: options.getSourceUrl
        ? () => normalizeSiteHostname(options.getSourceUrl!()) ?? ''
        : undefined,
      annotate: this.adapter.annotateReading,
      lookupOffline: this.adapter.lookupWordOffline,
      onWordLookup: (word, sentence, rect) => {
        void this.openNestedLookup(word, sentence, rect);
      },
      onClosed: () => {
        this.savedAnchorRect = null;
        this.nestedLookup?.close(false);
      },
      translatePageText: (req) =>
        this.adapter.translatePageText({
          ...req,
          fromCaptionSurface: true
        }),
      cancelPageTranslation: (requestId) => this.adapter.cancelPageTranslation?.(requestId),
      openTranslateInSidePanel: (req) => this.adapter.openTranslateInSidePanel?.(req),
      openSettingsInSidePanel: (section) => this.adapter.openSettingsInSidePanel?.(section)
    });

    const signal = this.listeners.signal;
    captionsContainer.addEventListener('mouseover', this.onPointerOverOrMove, { signal });
    captionsContainer.addEventListener('mousemove', this.onPointerOverOrMove, { signal });
    captionsContainer.addEventListener('mouseleave', this.onPointerLeave, { signal });
    this.win.addEventListener('keydown', this.onKeyDown, { signal });
    this.win.addEventListener('keyup', this.onKeyUp, { signal });
    this.win.addEventListener('blur', this.onWindowBlur, { signal });
  }

  private findCaptionItem(target: EventTarget | null): HTMLElement | null {
    // Avoid `instanceof Element` so cross-window Document PiP targets work reliably.
    const node = target as {
      closest?: (selector: string) => Element | null;
      parentElement?: Element | null;
    } | null;
    const item = (node?.closest?.(CAPTION_ITEM_SELECTOR) ??
      node?.parentElement?.closest?.(CAPTION_ITEM_SELECTOR) ??
      null) as HTMLElement | null;
    return item && this.captionsContainer.contains(item) ? item : null;
  }

  private matchesShortcut(event: KeyboardEvent | MouseEvent): boolean {
    const shortcut = this.getSettings().sentenceShortcut ?? 'alt_shift';
    if (shortcut === 'off') return false;
    if (shortcut === 'alt_shift') {
      return event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey;
    }
    if (shortcut === 'ctrl_shift') {
      return event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;
    }
    return false;
  }

  private cancelPendingDwell(): void {
    if (this.hoverTimer !== undefined) {
      this.win.clearTimeout(this.hoverTimer);
      this.hoverTimer = undefined;
    }
    this.pendingItem = null;
  }

  private scheduleDwell(item: HTMLElement): void {
    // Once open, leave the card undisturbed until explicitly dismissed.
    if (this.card.isOpen()) return;
    const sourceText = extractSourceText(item);
    if (!sourceText) {
      this.cancelPendingDwell();
      return;
    }
    if (this.pendingItem === item && this.hoverTimer !== undefined) return;
    this.cancelPendingDwell();
    this.pendingItem = item;
    this.hoverTimer = this.win.setTimeout(() => {
      this.hoverTimer = undefined;
      this.pendingItem = null;
      if (this.card.isOpen() || !this.captionsContainer.contains(item)) return;
      const latestText = extractSourceText(item);
      if (!latestText) return;
      this.savedAnchorRect = snapshotRect(item.getBoundingClientRect());
      this.card.openAndTranslate(latestText, this.savedAnchorRect, 'ai_first');
    }, this.hoverDelayMs);
  }

  private async openNestedLookup(word: string, sentence: string, rect: RectSnapshot): Promise<void> {
    if (!this.adapter.lookupWordOffline) return;
    if (!this.nestedLookup) {
      this.nestedLookup = new LookupPopup(this.mount, this.getSettings);
    }
    // Paint the nested lookup above the TranslationCard when both share max z-index.
    this.mount.append(this.nestedLookup.element);
    const en = this.getSettings().uiLocale === 'en';
    const requestId = this.nestedLookup.nextRequestId();
    this.nestedLookup.openShell(rect, false);
    this.nestedLookup.setHeadword(word, '', sentence);
    this.nestedLookup.showLoading(en);
    try {
      const entry = await this.adapter.lookupWordOffline(word);
      if (!this.nestedLookup.isCurrentRequest(requestId)) return;
      if (entry) {
        this.nestedLookup.showDictionaryEntry(
          entry,
          { before: '', after: '', pinyin: '' },
          en,
          async (pinyin) => {
            const response = await chrome.runtime.sendMessage({
              type: 'TRANSLATE_DICTIONARY_SENSES',
              word: entry.word,
              pinyin
            });
            if (!response?.ok || !Array.isArray(response.senses)) {
              throw new Error('Translation unavailable');
            }
            return response.senses;
          }
        );
      } else {
        this.nestedLookup.showError(en);
      }
    } catch {
      if (this.nestedLookup.isCurrentRequest(requestId)) {
        this.nestedLookup.showError(en);
      }
    }
  }

  private readonly onPointerOverOrMove = (event: MouseEvent): void => {
    const item = this.findCaptionItem(event.target);
    this.hoveredItem = item;
    if (!item || !this.matchesShortcut(event)) {
      this.cancelPendingDwell();
      return;
    }
    this.scheduleDwell(item);
  };

  private readonly onPointerLeave = (): void => {
    this.hoveredItem = null;
    this.cancelPendingDwell();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat) return;
    if (event.key === 'Escape') {
      this.cancelPendingDwell();
      return;
    }
    if (!this.matchesShortcut(event)) {
      this.cancelPendingDwell();
      return;
    }
    if (this.hoveredItem && this.captionsContainer.contains(this.hoveredItem)) {
      this.scheduleDwell(this.hoveredItem);
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (!this.matchesShortcut(event)) {
      this.cancelPendingDwell();
    }
  };

  private readonly onWindowBlur = (): void => {
    this.hoveredItem = null;
    this.cancelPendingDwell();
  };

  applyAppearance(): void {
    this.card.applyAppearance();
  }

  isOpen(): boolean {
    return this.card.isOpen();
  }

  close(): void {
    this.cancelPendingDwell();
    this.nestedLookup?.close(false);
    this.card.close();
  }

  dispose(): void {
    this.cancelPendingDwell();
    this.hoveredItem = null;
    this.listeners.abort();
    this.nestedLookup?.dispose();
    this.nestedLookup = null;
    this.card.dispose();
  }
}
