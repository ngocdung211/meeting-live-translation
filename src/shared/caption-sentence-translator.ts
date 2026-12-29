import type { CaptionSettings } from './content-settings';
import { snapshotRect, type RectSnapshot } from './dictionary-popup';
import type { CharacterEntry, DictionaryEntry } from './dictionary-types';
import {
  defaultLearningRuntimeClient,
  type VocabularySaveResponse
} from './learning-runtime-client';
import type { PageTranslationResult } from './page-translation';
import { normalizeSiteHostname } from './site-blacklist';
import { matchesSentenceShortcut, StudyCardHost } from './study-card-host';
import type {
  PageTranslationMode,
  PageTranslationRequestMode,
  PendingSettingsFocusSection,
  ReadingAnnotationToken,
  ReadingMode,
  SaveVocabularyInput,
  WebLearningPublicSettings
} from './types';

const DEFAULT_HOVER_DELAY_MS = 500;
const CAPTION_ITEM_SELECTOR = '.mbt-item';

export interface CaptionSentenceTranslatorAdapter {
  translatePageText: (req: {
    requestId: string;
    text: string;
    sourceLanguage?: string;
    targetLanguage?: string;
    mode?: PageTranslationRequestMode;
    fromCaptionSurface?: boolean;
    explain?: boolean;
    allowRemoteFallback?: boolean;
  }) => Promise<PageTranslationResult>;
  cancelPageTranslation?: (requestId: string) => void | Promise<void>;
  openTranslateInSidePanel?: (req: {
    text: string;
    sourceLanguage?: string;
    targetLanguage?: string;
    promptDownload?: boolean;
  }) => void | Promise<void>;
  openSettingsInSidePanel?: (section: PendingSettingsFocusSection) => void | Promise<void>;
  annotateReading?: (
    texts: string[],
    mode: Exclude<ReadingMode, 'off'>
  ) => Promise<ReadingAnnotationToken[][]>;
  lookupWordOffline?: (word: string) => Promise<DictionaryEntry | CharacterEntry | null | undefined>;
  translateSenses?: (word: string, pinyin: string) => Promise<string[]>;
  saveVocabulary?: (item: SaveVocabularyInput) => Promise<VocabularySaveResponse>;
  grantOnlineTranslationConsent?: (
    mode?: PageTranslationMode
  ) => Promise<WebLearningPublicSettings | void>;
}

export interface CaptionSentenceTranslatorOptions {
  hoverDelayMs?: number;
  adapter?: CaptionSentenceTranslatorAdapter;
  getSourceUrl?: () => string;
}

function createDefaultAdapter(): CaptionSentenceTranslatorAdapter {
  return {
    translatePageText: (req) =>
      defaultLearningRuntimeClient.translatePageText({
        ...req,
        fromCaptionSurface: true
      }),
    cancelPageTranslation: (requestId) =>
      defaultLearningRuntimeClient.cancelPageTranslation(requestId),
    openTranslateInSidePanel: (req) =>
      defaultLearningRuntimeClient.openTranslateInSidePanel(req),
    openSettingsInSidePanel: (section) =>
      defaultLearningRuntimeClient.openSettingsInSidePanel(section),
    annotateReading: (texts, mode) =>
      defaultLearningRuntimeClient.annotateReading(texts, mode),
    lookupWordOffline: (word) => defaultLearningRuntimeClient.lookupWordOffline(word),
    translateSenses: (word, pinyin) =>
      defaultLearningRuntimeClient.translateDictionarySenses(word, pinyin),
    saveVocabulary: (item) => defaultLearningRuntimeClient.saveVocabulary(item),
    grantOnlineTranslationConsent: (mode) =>
      defaultLearningRuntimeClient.grantOnlineTranslationConsent(mode)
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
  private readonly studyHost: StudyCardHost;
  private readonly listeners = new AbortController();

  private savedAnchorRect: RectSnapshot | null = null;
  private hoveredItem: HTMLElement | null = null;
  private pendingItem: HTMLElement | null = null;
  private hoverTimer: number | undefined;

  constructor(
    private readonly captionsContainer: HTMLElement,
    mount: HTMLElement | ShadowRoot,
    private readonly getSettings: () => CaptionSettings,
    options: CaptionSentenceTranslatorOptions = {}
  ) {
    this.adapter = options.adapter ?? createDefaultAdapter();
    this.hoverDelayMs = options.hoverDelayMs ?? DEFAULT_HOVER_DELAY_MS;
    this.win = mount.ownerDocument.defaultView!;

    this.studyHost = new StudyCardHost(mount, getSettings, {
      // Keep the card anchored to the snapshot rect across live caption scrolls and mutations.
      getAnchorRect: () => this.savedAnchorRect,
      getSourceHostname: options.getSourceUrl
        ? () => normalizeSiteHostname(options.getSourceUrl!()) ?? ''
        : undefined,
      annotate: this.adapter.annotateReading,
      lookupOffline: this.adapter.lookupWordOffline,
      translateSenses: this.adapter.translateSenses,
      saveVocabulary: this.adapter.saveVocabulary,
      grantOnlineTranslationConsent: this.adapter.grantOnlineTranslationConsent,
      onClosed: () => {
        this.savedAnchorRect = null;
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

  private cancelPendingDwell(): void {
    if (this.hoverTimer !== undefined) {
      this.win.clearTimeout(this.hoverTimer);
      this.hoverTimer = undefined;
    }
    this.pendingItem = null;
  }

  private scheduleDwell(item: HTMLElement): void {
    // Once open, leave the card undisturbed until explicitly dismissed.
    if (this.studyHost.isOpen()) return;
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
      if (this.studyHost.isOpen() || !this.captionsContainer.contains(item)) return;
      const latestText = extractSourceText(item);
      if (!latestText) return;
      this.savedAnchorRect = snapshotRect(item.getBoundingClientRect());
      this.studyHost.openAndTranslate(latestText, this.savedAnchorRect, 'ai_first');
    }, this.hoverDelayMs);
  }

  private readonly onPointerOverOrMove = (event: MouseEvent): void => {
    const item = this.findCaptionItem(event.target);
    this.hoveredItem = item;
    if (!item || !matchesSentenceShortcut(event, this.getSettings())) {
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
    if (!matchesSentenceShortcut(event, this.getSettings())) {
      this.cancelPendingDwell();
      return;
    }
    if (this.hoveredItem && this.captionsContainer.contains(this.hoveredItem)) {
      this.scheduleDwell(this.hoveredItem);
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (!matchesSentenceShortcut(event, this.getSettings())) {
      this.cancelPendingDwell();
    }
  };

  private readonly onWindowBlur = (): void => {
    this.hoveredItem = null;
    this.cancelPendingDwell();
  };

  applyAppearance(): void {
    this.studyHost.applyAppearance();
  }

  isOpen(): boolean {
    return this.studyHost.isOpen();
  }

  close(): void {
    this.cancelPendingDwell();
    this.studyHost.close();
  }

  dispose(): void {
    this.cancelPendingDwell();
    this.hoveredItem = null;
    this.listeners.abort();
    this.studyHost.dispose();
  }
}
