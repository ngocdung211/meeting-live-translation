import {
  LookupPopup,
  type LookupPopupCallbacks,
  type RectSnapshot
} from './dictionary-popup';
import {
  formatHanVietLabel,
  localizeEntryForDisplay,
  type CharacterEntry,
  type DictionaryEntry,
  type DictionaryReading
} from './dictionary-types';
import {
  defaultLearningRuntimeClient,
  type AnnotateReadingFn,
  type VocabularySaveResponse
} from './learning-runtime-client';
import type { PageTranslationResult } from './page-translation';
import { TranslationCard } from './translation-card';
import type {
  PageTranslationMode,
  PageTranslationRequestMode,
  PendingSettingsFocusSection,
  SaveVocabularyInput,
  WebLearningPublicSettings
} from './types';

export interface SentenceShortcutSettings {
  sentenceShortcut?: WebLearningPublicSettings['sentenceShortcut'];
  webHoverLookupEnabled?: boolean;
}

export function matchesSentenceShortcut(
  event: KeyboardEvent | MouseEvent,
  settings: SentenceShortcutSettings
): boolean {
  if (!event.shiftKey || event.metaKey || settings.webHoverLookupEnabled === false) return false;
  switch (settings.sentenceShortcut ?? 'alt_shift') {
    case 'alt_shift':
      return event.altKey && !event.ctrlKey;
    case 'ctrl_shift':
      return event.ctrlKey && !event.altKey;
    default:
      return false;
  }
}

export function isDictionaryEntry(
  value: DictionaryEntry | CharacterEntry | null | undefined
): value is DictionaryEntry {
  return Boolean(
    value &&
      'word' in value &&
      typeof value.word === 'string' &&
      'readings' in value &&
      Array.isArray(value.readings)
  );
}

export function characterToDictionaryEntry(
  char: CharacterEntry | undefined,
  en: boolean,
  targetLang = en ? 'en' : 'vi'
): DictionaryEntry | null {
  if (!char) return null;
  const isVietnameseTarget = targetLang.startsWith('vi');
  const useVietnamese = isVietnameseTarget && char.meanings.length > 0;
  const meanings = useVietnamese ? char.meanings : char.english;
  const source: DictionaryReading['source'] = useVietnamese ? 'cvdict' : 'cedict';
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
            label: formatHanVietLabel('character-derived', en ? 'en' : 'vi'),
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

export function resolveOfflineDictionaryEntry(
  value: DictionaryEntry | CharacterEntry | null | undefined,
  en: boolean,
  targetLang = en ? 'en' : 'vi'
): DictionaryEntry | null {
  return isDictionaryEntry(value)
    ? localizeEntryForDisplay(value, targetLang)
    : characterToDictionaryEntry(value ?? undefined, en, targetLang);
}

export interface StudyCardHostOptions {
  /** Optional shared LookupPopup (e.g. webpage hover/selection popup). When omitted, a dedicated nested popup is created lazily. */
  popup?: LookupPopup;
  popupCallbacks?: LookupPopupCallbacks;
  lookupOffline?: (word: string) => Promise<DictionaryEntry | CharacterEntry | null | undefined>;
  translateSenses?: (word: string, pinyin: string) => Promise<string[]>;
  saveVocabulary?: (item: SaveVocabularyInput) => Promise<VocabularySaveResponse>;
  grantOnlineTranslationConsent?: (
    mode?: PageTranslationMode
  ) => Promise<WebLearningPublicSettings | void>;
  annotate?: AnnotateReadingFn;
  getAnchorRect?: () => RectSnapshot | null;
  getSourceHostname?: () => string;
  isEventInsideCardTarget?: (event: Event) => boolean;
  onBeforeNestedLookup?: (word: string, sentence: string, rect: RectSnapshot) => void;
  onClosed?: () => void;
  onSwitchToLookup?: (sourceText: string, rect: RectSnapshot) => void;
  translatePageText: (req: {
    requestId: string;
    text: string;
    sourceLanguage?: string;
    targetLanguage?: string;
    mode?: PageTranslationRequestMode;
    explain?: boolean;
    fromCaptionSurface?: boolean;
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
  copyText?: (text: string) => Promise<boolean>;
}

/**
 * Shared floating study-card host coordinating a TranslationCard with a nested LookupPopup:
 * stacking order, outside-click/Escape dismissal priority, and single-character
 * Character Entry fallback across both webpages and Caption Surfaces.
 */
export class StudyCardHost {
  readonly card: TranslationCard;
  private ownedPopup: LookupPopup | null = null;
  private readonly sharedPopup: LookupPopup | null;
  private readonly translateSenses: (word: string, pinyin: string) => Promise<string[]>;

  constructor(
    private readonly mount: HTMLElement | ShadowRoot,
    private readonly getSettings: () => WebLearningPublicSettings,
    private readonly options: StudyCardHostOptions
  ) {
    this.sharedPopup = options.popup ?? null;
    this.translateSenses =
      options.translateSenses ??
      ((word, pinyin) => defaultLearningRuntimeClient.translateDictionarySenses(word, pinyin));

    const lookupOffline = options.lookupOffline;
    this.card = new TranslationCard(mount, getSettings, {
      isEventInsideTarget: (event) => {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        const popupEl = this.getActivePopup()?.element;
        if (popupEl && path.includes(popupEl)) return true;
        return Boolean(options.isEventInsideCardTarget?.(event));
      },
      shouldIgnoreEscape: () => {
        const popup = this.getActivePopup();
        return Boolean(popup && popup.isOpen() && !popup.isPinned());
      },
      getAnchorRect: options.getAnchorRect,
      getSourceHostname: options.getSourceHostname,
      annotate: options.annotate,
      lookupOffline: lookupOffline
        ? async (word) => {
            const resolved = await lookupOffline(word);
            const settings = this.getSettings();
            return resolveOfflineDictionaryEntry(
              resolved,
              settings.uiLocale === 'en',
              settings.targetLang || 'vi'
            );
          }
        : undefined,
      saveVocabulary: options.saveVocabulary,
      grantOnlineTranslationConsent: options.grantOnlineTranslationConsent,
      onWordLookup: (word, sentence, rect) => {
        void this.openNestedLookup(word, sentence, rect);
      },
      onClosed: () => {
        this.ownedPopup?.close(false);
        options.onClosed?.();
      },
      onSwitchToLookup: options.onSwitchToLookup,
      translatePageText: options.translatePageText,
      cancelPageTranslation: options.cancelPageTranslation,
      openTranslateInSidePanel: options.openTranslateInSidePanel,
      openSettingsInSidePanel: options.openSettingsInSidePanel,
      copyText: options.copyText
    });
  }

  private getActivePopup(): LookupPopup | null {
    return this.sharedPopup ?? this.ownedPopup;
  }

  private ensurePopup(): LookupPopup {
    if (this.sharedPopup) return this.sharedPopup;
    if (!this.ownedPopup) {
      this.ownedPopup = new LookupPopup(
        this.mount,
        this.getSettings,
        this.options.popupCallbacks
      );
    }
    return this.ownedPopup;
  }

  getCardElement(): HTMLElement {
    return this.card.element;
  }

  isOpen(): boolean {
    return this.card.isOpen();
  }

  isPinned(): boolean {
    return this.card.isPinned();
  }

  applyAppearance(): void {
    this.card.applyAppearance();
  }

  openAndTranslate(
    text: string,
    rect: RectSnapshot,
    mode: Extract<PageTranslationRequestMode, 'auto_local' | 'ai_first'> = 'auto_local'
  ): void {
    this.card.openAndTranslate(text, rect, mode);
  }

  async openNestedLookup(word: string, sentence: string, rect: RectSnapshot): Promise<void> {
    if (!this.options.lookupOffline) return;
    this.options.onBeforeNestedLookup?.(word, sentence, rect);
    const popup = this.ensurePopup();
    // Both surfaces share maximum z-index; append last so the nested lookup paints above the card.
    this.mount.append(popup.element);
    popup.optionsContainer.replaceChildren();
    const settings = this.getSettings();
    const en = settings.uiLocale === 'en';
    const requestId = popup.nextRequestId();
    popup.openShell(rect, false);
    popup.setHeadword(word, '', sentence);
    popup.showLoading(en);

    try {
      const resolved = await this.options.lookupOffline(word);
      if (!popup.isCurrentRequest(requestId)) return;
      const entry = resolveOfflineDictionaryEntry(resolved, en, settings.targetLang || 'vi');
      if (!entry) {
        popup.showError(en);
        return;
      }
      const primaryPinyin = entry.readings[0]?.pinyin ?? '';
      popup.setHeadword(entry.word, primaryPinyin, sentence);
      popup.showDictionaryEntry(
        entry,
        { before: '', after: '', pinyin: primaryPinyin },
        en,
        (pinyin) => this.translateSenses(entry.word, pinyin)
      );
    } catch {
      if (popup.isCurrentRequest(requestId)) {
        popup.showError(en);
      }
    }
  }

  close(): void {
    this.ownedPopup?.close(false);
    this.card.close();
  }

  dispose(): void {
    this.ownedPopup?.dispose();
    this.ownedPopup = null;
    this.card.dispose();
  }
}
