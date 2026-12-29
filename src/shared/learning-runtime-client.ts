import type {
  CaptionMeaning,
  CharacterEntry,
  DictionaryEntry,
  DictionarySpanMatch
} from './dictionary-types';
import { formatPageTranslationError, type PageTranslationResult } from './page-translation';
import type {
  PageTranslationMode,
  PageTranslationRequestMode,
  PendingSettingsFocusSection,
  ReadingAnnotationToken,
  ReadingMode,
  RuntimeMessage,
  SaveVocabularyInput,
  UiLocale,
  WebLearningPublicSettings
} from './types';

export type RuntimeMessageSender = (message: RuntimeMessage) => Promise<unknown>;

export type AnnotateReadingFn = (
  texts: string[],
  mode: Exclude<ReadingMode, 'off'>
) => Promise<ReadingAnnotationToken[][]>;

export interface LookupWordOptions {
  candidates?: string[];
  targetLang?: string;
  offlineOnly?: boolean;
}

export interface DictionaryDetailsResponse {
  ok: true;
  query: string;
  entry?: DictionaryEntry;
  characters: CharacterEntry[];
  suggestions: string[];
}

export interface VocabularySaveResponse {
  ok: true;
  saved: boolean;
  duplicate: boolean;
  item?: { id?: string };
}

export interface VocabularyCheckInput {
  word: string;
  traditional?: string;
  simplified?: string;
  pinyin?: string;
  meaning?: string;
}

export interface VocabularyCheckResponse {
  saved: boolean;
  item?: { id?: string };
}

export interface VocabularyRemoveInput {
  id?: string;
  dedupKey?: string;
  word?: string;
  traditional?: string;
  simplified?: string;
  pinyin?: string;
  meaning?: string;
}

export interface OpenDictionaryDetailsInput {
  word: string;
  pinyin?: string;
  contextSentence?: string;
}

export interface PageTranslationRequest {
  requestId: string;
  text: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  locale?: UiLocale;
  mode?: PageTranslationRequestMode;
  explain?: boolean;
  fromCaptionSurface?: boolean;
  allowRemoteFallback?: boolean;
  bypassCache?: boolean;
}

export interface OpenTranslateInSidePanelRequest {
  text: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  promptDownload?: boolean;
}

/**
 * Typed client seam for all extension-runtime learning, lookup, annotation,
 * vocabulary, Page Translation, and Side Panel focus requests.
 */
export interface LearningRuntimeClient {
  isAvailable(): boolean;
  lookupSpan(text: string, anchorOffset: number): Promise<DictionarySpanMatch | null>;
  lookupWordOffline(word: string): Promise<DictionaryEntry | CharacterEntry | null>;
  lookupWord(word: string, options?: LookupWordOptions): Promise<CaptionMeaning>;
  lookupDictionaryDetails(query: string): Promise<DictionaryDetailsResponse | null>;
  translateDictionarySenses(word: string, pinyin: string, targetLang?: string): Promise<string[]>;
  annotateReading(
    texts: string[],
    mode?: Exclude<ReadingMode, 'off'>
  ): Promise<ReadingAnnotationToken[][]>;
  listKnownWords(): Promise<string[]>;
  setKnownWord(word: string, known: boolean): Promise<string[]>;
  saveVocabulary(item: SaveVocabularyInput): Promise<VocabularySaveResponse>;
  checkVocabulary(input: VocabularyCheckInput): Promise<VocabularyCheckResponse | null>;
  removeVocabulary(input: VocabularyRemoveInput): Promise<boolean>;
  openDictionaryDetails(details: OpenDictionaryDetailsInput): Promise<void>;
  translatePageText(req: PageTranslationRequest): Promise<PageTranslationResult>;
  cancelPageTranslation(requestId: string): void;
  openTranslateInSidePanel(req: OpenTranslateInSidePanelRequest): Promise<void>;
  openSettingsInSidePanel(section: PendingSettingsFocusSection): Promise<void>;
  grantOnlineTranslationConsent(mode?: PageTranslationMode): Promise<WebLearningPublicSettings>;
}

function hasChromeRuntimeSender(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function';
}

function sendViaChromeRuntime(message: RuntimeMessage): Promise<unknown> {
  if (!hasChromeRuntimeSender()) {
    return Promise.reject(new Error('Extension runtime unavailable'));
  }
  return chrome.runtime.sendMessage(message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

export interface LearningRuntimeClientOptions {
  getLocale?: () => UiLocale;
}

export function createLearningRuntimeClient(
  sender?: RuntimeMessageSender,
  options: LearningRuntimeClientOptions = {}
): LearningRuntimeClient {
  const send: RuntimeMessageSender = sender ?? sendViaChromeRuntime;

  return {
    isAvailable(): boolean {
      return sender ? true : hasChromeRuntimeSender();
    },

    async lookupSpan(text: string, anchorOffset: number): Promise<DictionarySpanMatch | null> {
      const response = asRecord(await send({ type: 'LOOKUP_SPAN', text, anchorOffset }));
      if (response?.ok && response.match) {
        return response.match as DictionarySpanMatch;
      }
      return null;
    },

    async lookupWordOffline(word: string): Promise<DictionaryEntry | CharacterEntry | null> {
      const response = asRecord(await send({ type: 'LOOKUP_WORD', word, offlineOnly: true }));
      if (response?.ok && typeof response.word === 'string' && Array.isArray(response.readings)) {
        return response as unknown as DictionaryEntry;
      }
      if (response?.ok && response.character) {
        return response.character as CharacterEntry;
      }
      return null;
    },

    async lookupWord(word: string, options: LookupWordOptions = {}): Promise<CaptionMeaning> {
      const response = asRecord(
        await send({
          type: 'LOOKUP_WORD',
          word,
          ...(options.targetLang ? { targetLang: options.targetLang } : {}),
          ...(options.candidates?.length ? { candidates: options.candidates } : {}),
          ...(options.offlineOnly ? { offlineOnly: true } : {})
        })
      );
      if (response?.ok && Array.isArray(response.readings) && response.readings.length) {
        return response as unknown as CaptionMeaning;
      }
      if (response?.ok && typeof response.meaning === 'string' && response.meaning.trim()) {
        return response as unknown as CaptionMeaning;
      }
      throw new Error('Lookup unavailable');
    },

    async lookupDictionaryDetails(query: string): Promise<DictionaryDetailsResponse | null> {
      const response = asRecord(await send({ type: 'LOOKUP_DICTIONARY_DETAILS', query }));
      if (response?.ok) {
        return response as unknown as DictionaryDetailsResponse;
      }
      return null;
    },

    async translateDictionarySenses(
      word: string,
      pinyin: string,
      targetLang?: string
    ): Promise<string[]> {
      const response = asRecord(
        await send({
          type: 'TRANSLATE_DICTIONARY_SENSES',
          word,
          pinyin,
          ...(targetLang ? { targetLang } : {})
        })
      );
      if (!response?.ok || !Array.isArray(response.senses)) {
        throw new Error('Translation unavailable');
      }
      return response.senses as string[];
    },

    async annotateReading(
      texts: string[],
      mode: Exclude<ReadingMode, 'off'> = 'both'
    ): Promise<ReadingAnnotationToken[][]> {
      const response = asRecord(await send({ type: 'ANNOTATE_READING_TEXT', texts, mode }));
      if (response?.ok && Array.isArray(response.annotations)) {
        return response.annotations as ReadingAnnotationToken[][];
      }
      return texts.map((text) => [{ text }]);
    },

    async listKnownWords(): Promise<string[]> {
      const response = asRecord(await send({ type: 'KNOWN_WORDS_LIST' }));
      if (!response?.ok || !Array.isArray(response.words)) {
        throw new Error('Known words unavailable');
      }
      return response.words as string[];
    },

    async setKnownWord(word: string, known: boolean): Promise<string[]> {
      const response = asRecord(await send({ type: 'KNOWN_WORD_SET', word, known }));
      if (!response?.ok || !Array.isArray(response.words)) {
        throw new Error('Could not update known words');
      }
      return response.words as string[];
    },

    async saveVocabulary(item: SaveVocabularyInput): Promise<VocabularySaveResponse> {
      const response = asRecord(await send({ type: 'VOCABULARY_SAVE', item }));
      if (!response?.ok) {
        throw new Error('Save failed');
      }
      return {
        ok: true,
        saved: Boolean(response.saved ?? true),
        duplicate: Boolean(response.duplicate),
        ...(response.item ? { item: response.item as { id?: string } } : {})
      };
    },

    async checkVocabulary(input: VocabularyCheckInput): Promise<VocabularyCheckResponse | null> {
      const response = asRecord(
        await send({
          type: 'VOCABULARY_CHECK',
          word: input.word,
          ...(input.traditional ? { traditional: input.traditional } : {}),
          ...(input.simplified ? { simplified: input.simplified } : {}),
          ...(input.pinyin !== undefined ? { pinyin: input.pinyin } : {}),
          ...(input.meaning !== undefined ? { meaning: input.meaning } : {})
        })
      );
      if (!response?.ok) return null;
      return {
        saved: Boolean(response.saved),
        ...(response.item ? { item: response.item as { id?: string } } : {})
      };
    },

    async removeVocabulary(input: VocabularyRemoveInput): Promise<boolean> {
      const response = asRecord(
        await send({
          type: 'VOCABULARY_REMOVE',
          ...(input.id ? { id: input.id } : {}),
          ...(input.dedupKey ? { dedupKey: input.dedupKey } : {}),
          ...(input.word ? { word: input.word } : {}),
          ...(input.traditional ? { traditional: input.traditional } : {}),
          ...(input.simplified ? { simplified: input.simplified } : {}),
          ...(input.pinyin !== undefined ? { pinyin: input.pinyin } : {}),
          ...(input.meaning !== undefined ? { meaning: input.meaning } : {})
        })
      );
      if (!response?.ok) {
        throw new Error('Remove failed');
      }
      return Boolean(response.removed ?? true);
    },

    async openDictionaryDetails(details: OpenDictionaryDetailsInput): Promise<void> {
      await send({
        type: 'OPEN_DICTIONARY_DETAILS',
        word: details.word,
        ...(details.pinyin ? { pinyin: details.pinyin } : {}),
        ...(details.contextSentence ? { contextSentence: details.contextSentence } : {})
      }).catch(() => {});
    },

    async translatePageText(req: PageTranslationRequest): Promise<PageTranslationResult> {
      const response = asRecord(
        await send({
          type: 'TRANSLATE_PAGE_TEXT',
          requestId: req.requestId,
          text: req.text,
          ...(req.sourceLanguage !== undefined ? { sourceLanguage: req.sourceLanguage } : {}),
          ...(req.targetLanguage !== undefined ? { targetLanguage: req.targetLanguage } : {}),
          ...(req.mode !== undefined ? { mode: req.mode } : {}),
          ...(req.explain !== undefined ? { explain: req.explain } : {}),
          ...(req.fromCaptionSurface !== undefined
            ? { fromCaptionSurface: req.fromCaptionSurface }
            : {}),
          ...(req.allowRemoteFallback !== undefined
            ? { allowRemoteFallback: req.allowRemoteFallback }
            : {}),
          ...(req.bypassCache !== undefined ? { bypassCache: req.bypassCache } : {})
        })
      ) as PageTranslationResult | null;
      if (response && typeof response.ok === 'boolean') {
        return response;
      }
      const fallbackLocale = req.locale ?? options.getLocale?.() ?? 'en';
      return {
        ok: false,
        requestId: req.requestId,
        code: 'REMOTE_ERROR',
        error: formatPageTranslationError('REMOTE_ERROR', fallbackLocale)
      };
    },

    cancelPageTranslation(requestId: string): void {
      send({ type: 'CANCEL_PAGE_TRANSLATION', requestId }).catch(() => {});
    },

    async openTranslateInSidePanel(req: OpenTranslateInSidePanelRequest): Promise<void> {
      await send({
        type: 'OPEN_TRANSLATE_IN_SIDEPANEL',
        text: req.text,
        ...(req.sourceLanguage !== undefined ? { sourceLanguage: req.sourceLanguage } : {}),
        ...(req.targetLanguage !== undefined ? { targetLanguage: req.targetLanguage } : {}),
        ...(req.promptDownload !== undefined ? { promptDownload: req.promptDownload } : {})
      }).catch(() => {});
    },

    async openSettingsInSidePanel(section: PendingSettingsFocusSection): Promise<void> {
      await send({
        type: 'OPEN_SETTINGS_IN_SIDEPANEL',
        section
      }).catch(() => {});
    },

    async grantOnlineTranslationConsent(
      mode?: PageTranslationMode
    ): Promise<WebLearningPublicSettings> {
      const response = asRecord(
        await send({
          type: 'GRANT_ONLINE_TRANSLATION_CONSENT',
          ...(mode ? { pageTranslationMode: mode } : {})
        })
      );
      if (!response?.ok) {
        throw new Error(
          typeof response?.error === 'string' && response.error
            ? response.error
            : 'Consent grant failed'
        );
      }
      return response.settings as WebLearningPublicSettings;
    }
  };
}

export const defaultLearningRuntimeClient = createLearningRuntimeClient();
