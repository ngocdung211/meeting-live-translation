import type { CharacterEntry, DictionaryEntry } from './dictionary-types';
import type { PageTranslationVocabItem } from './page-translation';
import { isHostBlacklisted, normalizeSiteHostname } from './site-blacklist';

declare const __DEV_BUILD__: boolean | undefined;

// Development and standalone targets have their own direct translation paths.
export const HOSTED_AI_UNCONFIGURED = typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__ &&
  typeof __DUNO_WORKER_ORIGIN__ === 'string' && !__DUNO_WORKER_ORIGIN__;

export type TranslationEngineMode = 'hybrid' | 'gemini_only' | 'google_free';
export type NotebookLMTargetMode = 'saved_notebook';
export type PinyinPosition = 'above' | 'below';
export type WordLookupMode = 'click' | 'hover' | 'off';
export type UiLocale = 'vi' | 'en' | 'zh-TW';
export const ACTIVE_READING_MODES = ['pinyin', 'han_viet', 'both', 'pinyin_char', 'han_viet_char', 'both_char'] as const;
export type ReadingMode = 'off' | typeof ACTIVE_READING_MODES[number];

export function isActiveReadingMode(mode: unknown): mode is Exclude<ReadingMode, 'off'> {
  return ACTIVE_READING_MODES.some((value) => value === mode);
}

export interface ReadingAppearance {
  rankLimit?: number;
  highlightRank?: number;
  translatePinyin?: boolean;
  translateHanViet?: boolean;
  // Legacy scales are read only during the v2.0 migration.
  captionHanViet?: boolean;
  captionPinyinSize?: number;
  captionHanVietSize?: number;
  hsk?: number;
  filterPinyin?: boolean;
  filterHanViet?: boolean;
  pinyinSize?: number;
  hanVietSize?: number;
  pinyinColor?: string;
  hanVietColor?: string;
  highlightColor?: string;
  highlightOpacity?: number;
}

export function normalizeReadingAppearance(value: ReadingAppearance = {}) {
  const bound = (n: number | undefined, min: number, max: number, fallback: number) =>
    Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n!))) : fallback;
  const color = (input?: string) => typeof input === 'string' && /^#[a-f0-9]{6}$/i.test(input)
    ? input : '';
  return {
    rankLimit: value.rankLimit,
    highlightRank: value.highlightRank,
    translatePinyin: value.translatePinyin === true,
    translateHanViet: value.translateHanViet === true,
    captionHanViet: value.captionHanViet === true,
    hsk: bound(value.hsk, 0, 6, 0),
    filterPinyin: value.filterPinyin === true,
    filterHanViet: value.filterHanViet === true,
    pinyinSize: bound(value.pinyinSize, 10, 300, 67),
    hanVietSize: bound(value.hanVietSize, 10, 300, 67),
    pinyinColor: color(value.pinyinColor),
    hanVietColor: color(value.hanVietColor),
    highlightColor: color(value.highlightColor) || '#ffcc00',
    highlightOpacity: bound(value.highlightOpacity, 0, 100, 0)
  };
}

export interface ReadingAnnotationToken {
  text: string;
  reading?: string;
  hanViet?: string;
  hanVietSource?: 'curated' | 'character-derived';
}
export type SpeechLang = 'zh-TW' | 'zh-CN';

export interface LanguageOption {
  code: string;
  labelVi: string;
  labelEn: string;
  promptName: string;
}

export const SOURCE_LANGUAGES: LanguageOption[] = [
  { code: 'zh-TW', labelVi: 'Tiếng Trung Phồn thể (繁體)', labelEn: 'Traditional Chinese (繁體)', promptName: 'Traditional Chinese' },
  { code: 'zh-CN', labelVi: 'Tiếng Trung Giản thể (简体)', labelEn: 'Simplified Chinese (简体)', promptName: 'Simplified Chinese' },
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

/**
 * Resolves a Translation Pair update, auto-swapping when the user picks
 * identical non-`auto` source and target languages.
 */
export function resolveTranslationPair(
  nextSourceLang: string,
  nextTargetLang: string,
  prevSourceLang: string,
  prevTargetLang: string
): { sourceLang: string; targetLang: string } {
  if (nextSourceLang === 'auto' || nextSourceLang !== nextTargetLang) {
    return { sourceLang: nextSourceLang, targetLang: nextTargetLang };
  }
  const canUsePrevSourceAsTarget =
    prevSourceLang !== 'auto' &&
    prevSourceLang !== nextTargetLang &&
    TARGET_LANGUAGES.some((l) => l.code === prevSourceLang);
  if (canUsePrevSourceAsTarget) {
    return { sourceLang: nextSourceLang, targetLang: prevSourceLang };
  }
  const canUsePrevTargetAsSource =
    prevTargetLang !== nextSourceLang &&
    SOURCE_LANGUAGES.some((l) => l.code === prevTargetLang);
  if (canUsePrevTargetAsSource) {
    return { sourceLang: prevTargetLang, targetLang: nextTargetLang };
  }
  return {
    sourceLang: nextSourceLang,
    targetLang: nextSourceLang === 'en' ? 'zh-TW' : 'en'
  };
}

export function getLanguagePromptName(code: string): string {
  const found =
    TARGET_LANGUAGES.find((l) => l.code === code) ||
    SOURCE_LANGUAGES.find((l) => l.code === code);
  return found ? found.promptName : code;
}

export function getTargetLanguageLabel(code: string, uiLocale: UiLocale = 'vi'): string {
  const found =
    TARGET_LANGUAGES.find((l) => l.code === code) ||
    TARGET_LANGUAGES.find((l) => code.startsWith(l.code));
  if (!found) return code;
  return uiLocale === 'en'
    ? found.promptName
    : found.labelVi.replace(/\s*\([^)]*\)$/, '');
}

/**
 * Maps an extension language code to a BCP-47 HTML `lang` attribute value
 * so browsers apply script-matched CJK font fallback (`zh-Hant` vs `zh-Hans`).
 */
export function getHtmlLangTag(code?: string): string {
  const clean = (code || '').trim();
  if (!clean || clean === 'auto') return '';
  if (/^zh-(?:TW|HK|MO|Hant)(?:$|[-_])/i.test(clean)) return 'zh-Hant';
  if (/^zh-(?:CN|SG|Hans)(?:$|[-_])/i.test(clean)) return 'zh-Hans';
  return clean;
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

export { isHostBlacklisted, normalizeSiteHostname };

export function getReadingModeForHost(
  settings: Pick<ExtensionSettings, 'siteReadingModes' | 'siteBlacklist'>,
  host: string | null
): ReadingMode {
  const normalized = host ? normalizeSiteHostname(host) : null;
  if (!normalized || isHostBlacklisted(settings, normalized)) return 'off';
  const mode = settings.siteReadingModes?.[normalized];
  return mode === 'off' || isActiveReadingMode(mode) ? mode : 'pinyin';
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
  geminiKeys?: GeminiKey[];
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
  sentenceShortcut?: 'alt_shift' | 'ctrl_shift' | 'off';
  webHoverLookupEnabled?: boolean;
  readingAppearance?: ReadingAppearance;
  cardWidth?: number;
  cardIconSize?: number;
  cardPinyin?: boolean;
  cardHanViet?: boolean;
  cardCharacters?: boolean;
  cardChineseSize?: number;
  cardVietnameseSize?: number;
  cardTheme?: 'system' | 'dark' | 'light';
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
  youtube?: {
    enabled?: boolean;
    pinyin?: boolean;
    hanViet?: boolean;
    hideNative?: boolean;
    opacity?: number;
    bottom?: number;
    fontSize?: number;
    lines?: number;
  };
  overlayHeight: number;
  overlayWidth?: number;
  overlayLeft?: number;
  overlayTop?: number;
  notebookTargetMode: NotebookLMTargetMode;
  defaultNotebookUrl: string;
  vocabNotebookUrl?: string;
  savedNotebooks?: SavedNotebookInfo[];
  exportIncludePinyin: boolean;
  exportIncludeTranslation: boolean;
  webLearningEnabled: boolean;
  pageTranslationMode?: PageTranslationMode;
  captionOnlineConsent?: boolean;
  captionConsentOrigin?: string;
  pageConsentOrigin?: string;
  pageOnlineConsent?: boolean;
  pageHostedConsent?: boolean;
  hostedAiBaseUrl?: string;
  pageTranslationIncludeStudy?: boolean;
  pageTranslationContext?: string;
  localOnlySites?: string[];
  pageTranslationCacheEnabled: boolean;
  siteReadingModes: Record<string, ReadingMode>;
  siteBlacklist: string[];
  vocabCaptureSourceUrl: boolean;
}

export const DEFAULT_OVERLAY_WIDTH = 1050;
export const DEFAULT_OVERLAY_HEIGHT = 306;

export type WebLearningPublicSettings = Pick<
  ExtensionSettings,
  | 'uiLocale'
  | 'sourceLang'
  | 'targetLang'
  | 'webLearningEnabled'
  | 'sentenceShortcut'
  | 'webHoverLookupEnabled'
  | 'readingAppearance'
  | 'cardWidth'
  | 'cardIconSize'
  | 'cardPinyin'
  | 'cardHanViet'
  | 'cardCharacters'
  | 'cardChineseSize'
  | 'cardVietnameseSize'
  | 'cardTheme'
  | 'webSelectionLookupEnabled'
  | 'pageTranslationMode'
  | 'pageOnlineConsent'
  | 'pageHostedConsent'
  | 'localOnlySites'
  | 'siteReadingModes'
  | 'siteBlacklist'
  | 'speechLang'
  | 'speechVoiceURI'
  | 'speechRate'
  | 'vocabCaptureSourceUrl'
>;

export const DEFAULT_WEB_LEARNING_PUBLIC_SETTINGS: WebLearningPublicSettings = {
  uiLocale: 'vi',
  sourceLang: 'zh-TW',
  targetLang: 'vi',
  webLearningEnabled: true,
  sentenceShortcut: 'alt_shift',
  webHoverLookupEnabled: true,
  cardWidth: 390,
  cardIconSize: 34,
  cardPinyin: true,
  cardHanViet: false,
  cardCharacters: false,
  cardChineseSize: 18,
  cardVietnameseSize: 14,
  cardTheme: 'system',
  webSelectionLookupEnabled: true,
  pageTranslationMode: 'ai_first',
  siteReadingModes: {},
  siteBlacklist: [],
  speechLang: 'zh-TW',
  speechVoiceURI: '',
  speechRate: 1.0,
  vocabCaptureSourceUrl: false
};

/**
 * Explicitly allowlists public Web Learning settings and guarantees API keys are never exposed.
 */
export function pickWebLearningPublicSettings(
  raw?: Partial<ExtensionSettings> | null
): WebLearningPublicSettings {
  const s = raw ?? {};
  return {
    uiLocale: s.uiLocale === 'en' || s.uiLocale === 'zh-TW' ? s.uiLocale : 'vi',
    sourceLang:
      typeof s.sourceLang === 'string' && s.sourceLang.trim() ? s.sourceLang.trim() : 'zh-TW',
    targetLang:
      typeof s.targetLang === 'string' && s.targetLang.trim() ? s.targetLang.trim() : 'vi',
    webLearningEnabled: s.webLearningEnabled !== false,
    sentenceShortcut: s.sentenceShortcut ?? 'alt_shift',
    webHoverLookupEnabled: s.webHoverLookupEnabled !== false,
    ...(s.readingAppearance && { readingAppearance: normalizeReadingAppearance(s.readingAppearance) }),
    cardWidth: Math.min(720, Math.max(280, Number(s.cardWidth) || 390)),
    cardIconSize: Math.min(56, Math.max(24, Number(s.cardIconSize) || 34)),
    cardPinyin: s.cardPinyin !== false,
    cardHanViet: s.cardHanViet === true,
    cardCharacters: s.cardCharacters === true,
    cardChineseSize: Math.min(36, Math.max(14, Number(s.cardChineseSize) || 18)),
    cardVietnameseSize: Math.min(28, Math.max(12, Number(s.cardVietnameseSize) || 14)),
    cardTheme: s.cardTheme === 'dark' || s.cardTheme === 'light' ? s.cardTheme : 'system',
    webSelectionLookupEnabled: s.webSelectionLookupEnabled !== false,
    ...(typeof s.pageHostedConsent === 'boolean' && { pageHostedConsent: s.pageHostedConsent }),
    ...(typeof s.pageOnlineConsent === 'boolean' ? { pageOnlineConsent: s.pageOnlineConsent } : {}),
    localOnlySites: Array.isArray(s.localOnlySites) ? [...s.localOnlySites] : [],
    pageTranslationMode: s.pageTranslationMode ?? 'ai_first',
    siteReadingModes:
      s.siteReadingModes && typeof s.siteReadingModes === 'object'
        ? { ...s.siteReadingModes }
        : {},
    siteBlacklist: Array.isArray(s.siteBlacklist) ? [...s.siteBlacklist] : [],
    speechLang: s.speechLang === 'zh-CN' ? 'zh-CN' : 'zh-TW',
    speechVoiceURI: typeof s.speechVoiceURI === 'string' ? s.speechVoiceURI : '',
    speechRate:
      typeof s.speechRate === 'number' && Number.isFinite(s.speechRate) ? s.speechRate : 1.0,
    vocabCaptureSourceUrl: Boolean(s.vocabCaptureSourceUrl)
  };
}

// Legacy model IDs are accepted only by the Worker migration and developer tooling.
export const GEMINI_MODELS = typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__
  ? ['gemini-3.1-flash-lite']
  : ['gemini-3.1-flash-lite', 'gemma-4-31b-it'];

export const DEFAULT_SETTINGS: ExtensionSettings = {
  uiLocale: 'vi',
  geminiApiKey: '',
  groqApiKey: '',
  translationMode: 'google_free',
  liveModel: 'gemini-3.1-flash-lite',
  fallbackLiveModel: 'gemini-3.1-flash-lite',
  availableModels: [...GEMINI_MODELS],
  sourceLang: 'zh-TW',
  targetLang: 'vi',
  meetingContext: '',
  hideNativeCaptions: true,
  showFloatingBox: true,
  sentenceShortcut: 'alt_shift',
  webHoverLookupEnabled: true,
  cardWidth: 390,
  cardIconSize: 34,
  cardPinyin: true,
  cardHanViet: false,
  cardCharacters: false,
  cardChineseSize: 18,
  cardVietnameseSize: 14,
  cardTheme: 'system',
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
  hidePinyinThreshold: 0,
  hideLookupThreshold: 0,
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
  vocabNotebookUrl: '',
  savedNotebooks: [],
  exportIncludePinyin: false,
  exportIncludeTranslation: true,
  webLearningEnabled: true,
  pageTranslationMode: 'ai_first',
  pageTranslationIncludeStudy: true,
  pageTranslationContext: '',
  pageTranslationCacheEnabled: true,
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
  tabId?: number | null;
  hasSiteAccess?: boolean;
}

export interface PendingDictionaryDetails {
  word: string;
  entry?: DictionaryEntry;
  characters?: CharacterEntry[];
  pinyin?: string;
  contextSentence?: string;
  createdAt: number;
}

export const PAGE_TRANSLATION_MODES = ['ai_first', 'google_first', 'auto_local', 'local_only'] as const;
export type PageTranslationMode = (typeof PAGE_TRANSLATION_MODES)[number];
export type PageTranslationRequestMode = 'auto_local' | 'local_only' | 'remote_fallback' | 'ai_first';

export function isPageTranslationMode(value: unknown): value is PageTranslationMode {
  return typeof value === 'string' && (PAGE_TRANSLATION_MODES as readonly string[]).includes(value);
}

export type PendingSettingsFocusSection = 'page_translation' | 'ai';

export interface PendingPageTranslation {
  text: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  promptDownload?: boolean;
  createdAt: number;
}

export interface TranscriptSegment {
  sourceHost?: string;
  id: string;
  meetingCode: string;
  speaker: string;
  avatarUrl?: string;
  sourceText: string;
  translatedText: string;
  pinyin?: string;
  isFinal: boolean;
  status: 'local' | 'pending' | 'draft' | 'translating' | 'done' | 'error';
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
  locale?: UiLocale;
}

export interface PendingNotebookLMPayload {
  id: string;
  kind?: 'captions' | 'vocabulary';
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

export interface NotebookExportStatus {
  payloadId: string;
  kind: 'captions' | 'vocabulary';
  state: 'progress' | 'success' | 'fallback' | 'error';
  message: string;
  timestamp: number;
}

export type RuntimeMessage =
  | { type: 'AI_KEY_STATUS'; keyId: string; model: string; status: number; until?: number }
  | { type: 'UPDATE_CONTENT_SETTINGS'; patch: import('./content-settings').ContentPatch }
  | { type: 'CLEAR_NOTEBOOK_PAYLOAD' }
  | { type: 'GET_CAPTION_SETTINGS' }
  | { type: 'CAPTION_SETTINGS_UPDATED'; settings: import('./content-settings').CaptionSettings }
  | { type: 'GET_NOTEBOOK_STATE' }
  | { type: 'NOTEBOOK_PAYLOAD_UPDATED' }
  | { type: 'NOTEBOOK_EXPORT_STATUS'; status: NotebookExportStatus }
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
      confirmed?: boolean;
      sessionId?: string;
      meetingCode?: string;
    }
  | {
      type: 'EXPLAIN_SEGMENT';
      sourceHosts?: Array<string | undefined>;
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
  | {
      type: 'TRANSLATE_DICTIONARY_SENSES';
      word: string;
      pinyin: string;
      targetLang?: string;
    }
  | {
      type: 'LOOKUP_WORD_GLOSSES';
      words: Array<{ word: string; pinyin?: string }>;
      targetLang?: string;
    }
  | {
      type: 'TEST_GEMINI_KEY';
      keyId: string;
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
      type: 'PREPARE_VOCAB_NOTEBOOKLM';
      targetNotebookUrl?: string;
      items?: VocabularyItem[];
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
      type: 'GET_WEB_LEARNING_SETTINGS';
    }
  | {
      type: 'WEB_LEARNING_SETTINGS_UPDATED';
      settings: WebLearningPublicSettings;
    }
  | {
      type: 'GRANT_ONLINE_TRANSLATION_CONSENT';
      pageTranslationMode?: PageTranslationMode;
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
      mode?: PageTranslationRequestMode;
      explain?: boolean;
      fromCaptionSurface?: boolean;
      allowRemoteFallback?: boolean;
      bypassCache?: boolean;
    }
  | {
      type: 'PAGE_TRANSLATION_PROGRESS';
      provider: string;
      requestId: string;
    }
  | {
      type: 'PAGE_TRANSLATION_STREAM';
      requestId: string;
      translatedText: string;
      vocab?: PageTranslationVocabItem[];
      nuance?: string;
      providerLabel: string;
    }
  | {
      type: 'OPEN_SETTINGS_IN_SIDEPANEL';
      section: PendingSettingsFocusSection;
    }
  | {
      type: 'SETTINGS_FOCUS_REQUESTED';
      section: PendingSettingsFocusSection;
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
      locale?: UiLocale;
    }
  | {
      type: 'SIDEPANEL_CHECK_TRANSLATOR';
      sourceLanguage?: string;
      targetLanguage?: string;
    }
  | {
      type: 'SIDEPANEL_CANCEL_PAGE_TRANSLATION';
      requestId: string;
    }
  | {
      type: 'OFFSCREEN_TRANSLATE_PAGE';
      requestId: string;
      text: string;
      sourceLanguage?: string;
      targetLanguage?: string;
      locale?: UiLocale;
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
      type: 'COMMIT_LOCAL_PAGE_TRANSLATION';
      sourceText: string;
      translatedText: string;
      sourceLanguage: string;
      targetLanguage: string;
      restricted?: boolean;
      manual?: boolean;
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
  | { type: 'KNOWN_WORDS_LIST' }
  | { type: 'KNOWN_WORD_SET'; word: string; known: boolean }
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


export interface GeminiKey {
  id: string;
  name: string;
  apiKey: string;
  enabled: boolean;
}
