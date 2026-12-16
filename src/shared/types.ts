import type { CharacterEntry, DictionaryEntry } from './dictionary-types';

export type TranslationEngineMode = 'hybrid' | 'gemini_only' | 'google_free';
export type NotebookLMTargetMode = 'saved_notebook';
export type PinyinPosition = 'above' | 'below';
export type WordLookupMode = 'click' | 'hover' | 'off';
export type UiLocale = 'vi' | 'en';
export type ReadingMode = 'off' | 'pinyin' | 'han_viet';

export interface ReadingAnnotationToken {
  text: string;
  reading?: string;
}
export type SpeechLang = 'zh-TW' | 'zh-CN';
export type SpeechLanguage = SpeechLang;

export interface LanguageOption {
  code: string;
  labelVi: string;
  labelEn: string;
  promptName: string;
}

export const SOURCE_LANGUAGES: LanguageOption[] = [
  { code: 'zh-TW', labelVi: 'Tiếng Trung (中文)', labelEn: 'Chinese (中文)', promptName: 'Chinese' },
  { code: 'en', labelVi: 'Tiếng Anh (English)', labelEn: 'English', promptName: 'English' },
  { code: 'ja', labelVi: 'Tiếng Nhật (日本語)', labelEn: 'Japanese (日本語)', promptName: 'Japanese' },
  { code: 'ko', labelVi: 'Tiếng Hàn (한국어)', labelEn: 'Korean (한국어)', promptName: 'Korean' },
  { code: 'vi', labelVi: 'Tiếng Việt', labelEn: 'Vietnamese', promptName: 'Vietnamese' },
  { code: 'fr', labelVi: 'Tiếng Pháp (Français)', labelEn: 'French', promptName: 'French' },
  { code: 'de', labelVi: 'Tiếng Đức (Deutsch)', labelEn: 'German', promptName: 'German' },
  { code: 'es', labelVi: 'Tiếng Tây Ban Nha (Español)', labelEn: 'Spanish', promptName: 'Spanish' },
  { code: 'th', labelVi: 'Tiếng Thái (ไทย)', labelEn: 'Thai', promptName: 'Thai' },
  { code: 'auto', labelVi: 'Tự nhận diện', labelEn: 'Auto-detect', promptName: 'the spoken language' }
];

export const TARGET_LANGUAGES: LanguageOption[] = [
  { code: 'vi', labelVi: 'Tiếng Việt', labelEn: 'Vietnamese', promptName: 'Vietnamese' },
  { code: 'en', labelVi: 'Tiếng Anh (English)', labelEn: 'English', promptName: 'English' },
  { code: 'zh-TW', labelVi: 'Tiếng Trung Phồn thể (繁體)', labelEn: 'Traditional Chinese', promptName: 'Traditional Chinese' },
  { code: 'zh-CN', labelVi: 'Tiếng Trung Giản thể (简体)', labelEn: 'Simplified Chinese', promptName: 'Simplified Chinese' },
  { code: 'ja', labelVi: 'Tiếng Nhật (日本語)', labelEn: 'Japanese', promptName: 'Japanese' },
  { code: 'ko', labelVi: 'Tiếng Hàn (한국어)', labelEn: 'Korean', promptName: 'Korean' },
  { code: 'fr', labelVi: 'Tiếng Pháp (Français)', labelEn: 'French', promptName: 'French' },
  { code: 'de', labelVi: 'Tiếng Đức (Deutsch)', labelEn: 'German', promptName: 'German' },
  { code: 'es', labelVi: 'Tiếng Tây Ban Nha (Español)', labelEn: 'Spanish', promptName: 'Spanish' }
];

export function getLanguagePromptName(code: string): string {
  const found =
    TARGET_LANGUAGES.find((l) => l.code === code) ||
    SOURCE_LANGUAGES.find((l) => l.code === code);
  return found ? found.promptName : code;
}

/**
 * Validates and normalizes both `notebook.google.com` and `notebooklm.google.com`
 * notebook URLs (including multi-account `/u/0/` paths and query params).
 */
export function normalizeNotebookLMUrl(raw: string): string {
  let trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  return trimmed;
}

export function isValidNotebookLMUrl(raw: string): boolean {
  const normalized = normalizeNotebookLMUrl(raw);
  return /^https:\/\/(?:notebook|notebooklm)\.google\.com\/(?:u\/\d+\/)?notebook\/[a-zA-Z0-9_-]+/i.test(
    normalized
  );
}

/**
 * Extracts a lowercase hostname from an HTTP(S) URL or bare host string.
 * Rejects browser-protected protocols (`chrome:`, `chrome-extension:`, `about:`, `file:`, etc.).
 */
export function normalizeSiteHostname(rawUrlOrHost: string): string | null {
  const trimmed = (rawUrlOrHost || '').trim();
  if (!trimmed) return null;
  if (trimmed.includes('://') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
      return host || null;
    } catch {
      return null;
    }
  }
  const hostOnly = trimmed.split('/')[0].split(':')[0].toLowerCase().replace(/\.+$/, '');
  if (!hostOnly || /\s/.test(hostOnly)) return null;
  return hostOnly;
}

export function isHostBlacklisted(
  settings: Pick<ExtensionSettings, 'siteBlacklist'>,
  host: string | null
): boolean {
  const normalized = host ? normalizeSiteHostname(host) : null;
  if (!normalized) return false;
  return (settings.siteBlacklist || []).some((entry) => normalizeSiteHostname(entry) === normalized);
}

export function getReadingModeForHost(
  settings: Pick<ExtensionSettings, 'siteReadingModes' | 'siteBlacklist'>,
  host: string | null
): ReadingMode {
  const normalized = host ? normalizeSiteHostname(host) : null;
  if (!normalized || isHostBlacklisted(settings, normalized)) return 'off';
  const mode = settings.siteReadingModes?.[normalized];
  return mode === 'pinyin' || mode === 'han_viet' ? mode : 'off';
}

export interface SavedNotebookInfo {
  id: string;
  title: string;
  url: string;
}

export interface SavedVocabItem {
  key: string;
  surface: string;
  pinyin: string;
  meaning: string;
  level: number;
  rank: number;
  contextSentence?: string;
  addedAt: number;
}

export interface ExtensionSettings {
  uiLocale: UiLocale;
  geminiApiKey: string;
  groqApiKey?: string;
  translationMode: TranslationEngineMode;
  liveModel: string;
  fallbackLiveModel: string;
  availableModels?: string[];
  sourceLang: string;
  targetLang: string;
  meetingContext: string;
  hideNativeCaptions: boolean;
  showFloatingBox: boolean;
  webHoverLookupEnabled?: boolean;
  webSelectionLookupEnabled?: boolean;
  showPinyin: boolean;
  showSentenceTranslation: boolean;
  showInlineGloss: boolean;
  wordLookupMode: WordLookupMode;
  speechLang?: SpeechLang;
  speechVoiceURI?: string;
  speechRate?: number;
  pinyinPosition: PinyinPosition;
  wordSpacing: boolean;
  wordGapPx: number; // Customizable inter-word spacing in pixels (0..28px)
  clauseGapPx: number; // Extra visual gap after commas/periods on both lines (0..48px)
  sentencesPerBlock: number; // Target sentences per block before breaking (1..4)
  minBlockUnits: number; // Minimum reading length before breaking (8..55)
  hidePinyinThreshold: number;
  hideLookupThreshold: number;
  enableLevelColor: boolean;
  highLevelThreshold: number;
  showSpeakerInOverlay: boolean;
  zhFontSize: number;
  pinyinFontSize: number;
  glossFontSize: number;
  viFontSize: number;
  zhColor: string;
  pinyinColor?: string;
  highLevelColor: string;
  savedWordColor: string;
  viColor: string;
  overlayBgColor: string;
  overlayOpacity: number;
  overlayHeight: number;
  overlayWidth?: number;
  overlayLeft?: number;
  overlayTop?: number;
  notebookTargetMode: NotebookLMTargetMode;
  defaultNotebookUrl: string;
  savedNotebooks?: SavedNotebookInfo[];
  exportIncludePinyin: boolean;
  exportIncludeTranslation: boolean;
  webLearningEnabled: boolean;
  pageTranslationMode?: 'auto_local' | 'local_only';
  pageTranslationCacheEnabled: boolean;
  siteReadingModes: Record<string, ReadingMode>;
  siteBlacklist: string[];
  vocabCaptureSourceUrl: boolean;
}

export const DEFAULT_OVERLAY_WIDTH = 1050;
export const DEFAULT_OVERLAY_HEIGHT = 306;

export const DEFAULT_SETTINGS: ExtensionSettings = {
  uiLocale: 'vi',
  geminiApiKey: '',
  groqApiKey: '',
  translationMode: 'google_free',
  liveModel: 'gemma-4-31b-it',
  fallbackLiveModel: 'gemini-3.1-flash-lite',
  availableModels: ['gemma-4-31b-it', 'gemini-3.1-flash-lite'],
  sourceLang: 'zh-TW',
  targetLang: 'vi',
  meetingContext: '',
  hideNativeCaptions: true,
  showFloatingBox: true,
  webHoverLookupEnabled: true,
  webSelectionLookupEnabled: true,
  showPinyin: true,
  showSentenceTranslation: true,
  showInlineGloss: true,
  wordLookupMode: 'click',
  speechLang: 'zh-TW',
  speechVoiceURI: '',
  speechRate: 1.0,
  pinyinPosition: 'above',
  wordSpacing: true,
  wordGapPx: 11,
  clauseGapPx: 22,
  sentencesPerBlock: 2,
  minBlockUnits: 12,
  hidePinyinThreshold: 150,
  hideLookupThreshold: 150,
  enableLevelColor: true,
  highLevelThreshold: 600,
  showSpeakerInOverlay: false,
  zhFontSize: 18,
  pinyinFontSize: 12,
  glossFontSize: 11,
  viFontSize: 15,
  zhColor: '#ffffff',
  highLevelColor: '#fbbf24',
  savedWordColor: '#34d399',
  viColor: '#cbd5e1',
  overlayBgColor: '#0f172a',
  overlayOpacity: 0.88,
  overlayHeight: DEFAULT_OVERLAY_HEIGHT,
  notebookTargetMode: 'saved_notebook',
  defaultNotebookUrl: '',
  savedNotebooks: [],
  exportIncludePinyin: false,
  exportIncludeTranslation: true,
  webLearningEnabled: true,
  pageTranslationMode: 'auto_local',
  pageTranslationCacheEnabled: false,
  siteReadingModes: {},
  siteBlacklist: [],
  vocabCaptureSourceUrl: false
};

export interface VocabularyItem {
  id: string;
  dedupKey: string;
  word: string;
  traditional: string;
  simplified: string;
  pinyin: string;
  hanViet: string;
  meaning: string;
  contextSentence: string;
  sourceUrl?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SaveVocabularyInput {
  word: string;
  traditional?: string;
  simplified?: string;
  pinyin?: string;
  hanViet?: string;
  meaning?: string;
  contextSentence?: string;
  sourceUrl?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface VocabularyImportError {
  row: number;
  message: string;
}

export interface ActiveSiteState {
  hostname: string | null;
  url: string;
  supported: boolean;
  readingMode: ReadingMode;
  blacklisted: boolean;
}

export interface PendingDictionaryDetails {
  word: string;
  entry?: DictionaryEntry;
  characters?: CharacterEntry[];
  pinyin?: string;
  contextSentence?: string;
  createdAt: number;
}

export type PageTranslationMode = 'auto_local' | 'local_only' | 'remote_fallback';

export interface PendingPageTranslation {
  text: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  promptDownload?: boolean;
  createdAt: number;
}

export interface TranscriptSegment {
  id: string;
  meetingCode: string;
  speaker: string;
  avatarUrl?: string;
  sourceText: string;
  translatedText: string;
  pinyin?: string;
  isFinal: boolean;
  status: 'pending' | 'draft' | 'translating' | 'done' | 'error';
  engine?: 'gemini' | 'google_fast';
  timestamp: number;
}

export interface MeetingSession {
  id?: string;
  meetingCode: string;
  title: string;
  startedAt: number;
  updatedAt: number;
  segments: TranscriptSegment[];
  aiSummary?: string;
}

export interface ExportFormatOptions {
  includePinyin?: boolean;
  includeTranslation?: boolean;
}

export interface PendingNotebookLMPayload {
  id: string;
  title: string;
  meetingCode: string;
  content: string;
  sessionSnapshot?: MeetingSession;
  exportOptions?: ExportFormatOptions;
  segmentCount: number;
  targetMode: NotebookLMTargetMode;
  targetNotebookUrl?: string;
  autoTriggered?: boolean;
  createdAt: number;
}

export type RuntimeMessage =
  | {
      type: 'CAPTION_SEGMENT_UPSERT';
      segment: Omit<TranscriptSegment, 'translatedText' | 'pinyin' | 'status' | 'engine'>;
    }
  | {
      type: 'RETRY_TRANSLATION';
    }
  | {
      type: 'GET_SESSION_STATE';
      meetingCode?: string;
    }
  | {
      type: 'GET_SESSION_ARCHIVE';
    }
  | {
      type: 'DELETE_ARCHIVED_SESSION';
      sessionId: string;
    }
  | {
      type: 'RENAME_SESSION';
      sessionId: string;
      title: string;
    }
  | {
      type: 'CLEAR_SESSION';
      meetingCode?: string;
    }
  | {
      type: 'OPEN_SIDE_PANEL';
    }
  | {
      type: 'GENERATE_SUMMARY';
      sessionId?: string;
      meetingCode?: string;
    }
  | {
      type: 'EXPLAIN_SEGMENT';
      segmentId: string;
      sourceText: string;
      contextText: string;
    }
  | {
      type: 'LOOKUP_WORD';
      word: string;
      candidates?: string[];
      targetLang?: string;
      offlineOnly?: boolean;
    }
  | {
      type: 'LOOKUP_SPAN';
      text: string;
      anchorOffset: number;
    }
  | {
      type: 'LOOKUP_CHARACTER';
      char: string;
    }
  | { type: 'TRANSLATE_DICTIONARY_SENSES'; word: string; pinyin: string }
  | {
      type: 'LOOKUP_WORD_GLOSSES';
      words: Array<{ word: string; pinyin?: string }>;
      targetLang?: string;
    }
  | {
      type: 'TEST_GEMINI_KEY';
      apiKey: string;
      model: string;
    }
  | {
      type: 'PREPARE_NOTEBOOKLM';
      sessionId?: string;
      meetingCode?: string;
      sessionSnapshot?: MeetingSession;
      exportOptions?: ExportFormatOptions;
      targetMode?: NotebookLMTargetMode;
      targetNotebookUrl?: string;
      useSampleIfEmpty?: boolean;
    }
  | {
      type: 'TOGGLE_PIP_WINDOW';
    }
  | {
      type: 'INJECT_DEMO_CAPTIONS';
    }
  | {
      type: 'TOGGLE_MEET_CC';
    }
  | {
      type: 'GET_MEET_STATUS';
    }
  | {
      type: 'RESET_OVERLAY_POSITION';
    }
  | {
      type: 'SESSION_UPDATED';
      session: MeetingSession;
    }
  | {
      type: 'SEGMENT_TRANSLATED';
      segment: TranscriptSegment;
    }
  | {
      type: 'GET_ACTIVE_SITE_STATE';
    }
  | {
      type: 'SET_SITE_READING_MODE';
      hostname: string;
      mode: ReadingMode;
    }
  | {
      type: 'SET_SITE_BLACKLIST';
      hostname: string;
      blacklisted: boolean;
    }
  | {
      type: 'SITE_STATE_UPDATED';
      hostname: string;
      readingMode: ReadingMode;
      blacklisted: boolean;
    }
  | {
      type: 'LOOKUP_DICTIONARY_DETAILS';
      query: string;
    }
  | {
      type: 'OPEN_DICTIONARY_DETAILS';
      word: string;
      entry?: DictionaryEntry;
      pinyin?: string;
      contextSentence?: string;
    }
  | {
      type: 'DICTIONARY_DETAILS_REQUESTED';
      details: PendingDictionaryDetails;
    }
  | {
      type: 'DICTIONARY_DETAILS_OPENED';
      word: string;
      entry?: DictionaryEntry;
      pinyin?: string;
    }
  | {
      type: 'TRANSLATE_PAGE_TEXT';
      requestId: string;
      text: string;
      sourceLanguage?: string;
      targetLanguage?: string;
      mode?: PageTranslationMode;
      allowRemoteFallback?: boolean;
      bypassCache?: boolean;
    }
  | {
      type: 'CANCEL_PAGE_TRANSLATION';
      requestId: string;
    }
  | {
      type: 'CHECK_LOCAL_TRANSLATOR';
      sourceLanguage?: string;
      targetLanguage?: string;
    }
  | {
      type: 'OPEN_TRANSLATE_IN_SIDEPANEL';
      text: string;
      sourceLanguage?: string;
      targetLanguage?: string;
      promptDownload?: boolean;
    }
  | {
      type: 'PAGE_TRANSLATION_REQUESTED';
      payload: PendingPageTranslation;
    }
  | {
      type: 'SIDEPANEL_LOCAL_TRANSLATE';
      requestId: string;
      text: string;
      sourceLanguage?: string;
      targetLanguage?: string;
    }
  | {
      type: 'SIDEPANEL_CHECK_TRANSLATOR';
      sourceLanguage?: string;
      targetLanguage?: string;
    }
  | {
      type: 'OFFSCREEN_TRANSLATE_PAGE';
      requestId: string;
      text: string;
      sourceLanguage?: string;
      targetLanguage?: string;
    }
  | {
      type: 'OFFSCREEN_CHECK_TRANSLATOR';
      sourceLanguage?: string;
      targetLanguage?: string;
    }
  | {
      type: 'OFFSCREEN_CANCEL_PAGE_TRANSLATION';
      requestId: string;
    }
  | {
      type: 'GET_PAGE_TRANSLATION_CACHE_STATS';
    }
  | {
      type: 'CLEAR_PAGE_TRANSLATION_CACHE';
    }
  | {
      type: 'ANNOTATE_READING_TEXT';
      texts: string[];
      mode: Exclude<ReadingMode, 'off'>;
    }
  | {
      type: 'VOCABULARY_LIST';
      query?: string;
    }
  | {
      type: 'VOCABULARY_SAVE';
      item: SaveVocabularyInput;
    }
  | {
      type: 'VOCABULARY_CHECK';
      word: string;
      traditional?: string;
      simplified?: string;
      pinyin?: string;
      meaning?: string;
    }
  | {
      type: 'VOCABULARY_REMOVE';
      id?: string;
      dedupKey?: string;
      word?: string;
      traditional?: string;
      simplified?: string;
      pinyin?: string;
      meaning?: string;
    }
  | {
      type: 'VOCABULARY_EXPORT';
      format: 'json' | 'csv';
    }
  | {
      type: 'VOCABULARY_IMPORT';
      format: 'json' | 'csv';
      content: string;
    }
  | {
      type: 'VOCABULARY_UPDATED';
    };
