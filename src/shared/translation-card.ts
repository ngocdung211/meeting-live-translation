import { isHostnameBlacklisted } from './site-blacklist';
import { highlightReading, knownReadings, readingVisibility } from './learning-readings';
import { saveSettings } from './content-settings';
import {
  defaultLearningRuntimeClient,
  type AnnotateReadingFn,
  type VocabularySaveResponse
} from './learning-runtime-client';
import { speakChineseText } from './speech';
import {
  clampPopupPosition,
  getViewportBounds,
  snapshotRect,
  type RectSnapshot
} from './dictionary-popup';
import {
  watchTranslationProgress,
  watchTranslationStream,
  formatPageTranslationError,
  validatePageTranslationText,
  type PageTranslationResult
} from './page-translation';
import {
  createTranslationStudyView,
  type TranslationStudyView
} from './translation-study-view';
import type { DictionaryEntry } from './dictionary-types';
import {
  getHtmlLangTag,
  HOSTED_AI_UNCONFIGURED,
  PAGE_TRANSLATION_MODES,
  type PageTranslationMode,
  type PendingSettingsFocusSection,
  type SaveVocabularyInput,
  type PageTranslationRequestMode,
  type UiLocale,
  type WebLearningPublicSettings
} from './types';

export const TRANSLATION_CARD_STYLES = `
  .mbt-tr-card {
    all: initial;
    box-sizing: border-box;
    position: fixed;
    z-index: 2147483647;
    width: min(var(--card-width, 390px), calc(100vw - 16px));
    max-height: calc(100vh - 16px);
    overflow: auto;
    overscroll-behavior: contain;
    padding: 12px;
    border: 1px solid #cbd5e1;
    border-radius: 12px;
    background: #ffffff;
    color: #0f172a;
    box-shadow: 0 10px 30px #02061745;
    font: 13.5px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
    user-select: text;
  }
  .mbt-tr-card[hidden] { display: none; }
  .mbt-tr-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }
  .mbt-tr-title-wrap {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .mbt-tr-title {
    font-weight: 700;
    font-size: 14px;
  }
  .mbt-tr-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .mbt-tr-provider {
    font-size: 11px;
    font-weight: 600;
    color: #0369a1;
  }
  .mbt-tr-provider[hidden] { display: none; }
  .mbt-tr-mode-select {
    color: #0f172a;
    background: #f8fafc;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    padding: 2px 6px;
    font: 11.5px/1.25 system-ui, sans-serif;
    max-width: 100%;
    cursor: pointer;
  }
  .mbt-tr-mode-select:hover { background: #e2e8f0; }
  .mbt-tr-mode-select:focus-visible { outline: 2px solid #0369a1; outline-offset: 2px; }
  .mbt-tr-toolbar {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .mbt-tr-card button {
    color: #0f172a;
    background: #f1f5f9;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    padding: 3px 8px;
    font: 12px/1.3 system-ui, sans-serif;
    cursor: pointer;
  }
  .mbt-tr-card button:hover { background: #e2e8f0; }
  .mbt-tr-card button:focus-visible { outline: 2px solid #0369a1; outline-offset: 2px; }
  .mbt-tr-card button[aria-pressed="true"] {
    border-color: #0369a1;
    background: #e0f2fe;
    color: #0c4a6e;
  }
  .mbt-tr-card button[hidden] { display: none; }
  .mbt-tr-source {
    margin-top: 8px;
    padding: 8px 10px;
    border-radius: 7px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    color: #475569;
    font-size: 12.5px;
    max-height: min(220px, 32vh);
    overflow-y: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .mbt-tr-unit {
    cursor: pointer;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    vertical-align: middle;
    max-width: 100%;
    text-align: center;
    margin-inline: 2px;
  }
  .mbt-tr-unit::before, .mbt-tr-unit::after {
    font-size: .62em;
    line-height: 1.2;
    user-select: none;
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .mbt-tr-unit[data-pinyin]::before { color: var(--card-py-color); font-size: var(--card-py-size); content: attr(data-pinyin); }
  .mbt-tr-unit[data-han-viet]::after { color: var(--card-hv-color); font-size: var(--card-hv-size); content: attr(data-han-viet); }
  .mbt-tr-loading {
    margin-top: 8px;
    color: #475569;
    font-size: 12.5px;
  }
  .mbt-tr-loading[hidden] { display: none; }
  .mbt-tr-output {
    margin-top: 8px;
    color: #0f172a;
    font-size: 14px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
    user-select: text;
  }
  .mbt-tr-output:lang(zh-Hans) {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif;
  }
  .mbt-tr-output:lang(zh-Hant) {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
  }
  .mbt-tr-output[hidden] { display: none; }
  .mbt-tr-vocab {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid #e2e8f0;
    user-select: text;
  }
  .mbt-tr-vocab[hidden] { display: none; }
  .mbt-tr-vocab-header {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: #475569;
    margin-bottom: 6px;
  }
  .mbt-tr-vocab-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .mbt-tr-vocab-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 7px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
  }
  .mbt-tr-vocab-main {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 6px;
    min-width: 0;
    font-size: 12.5px;
    line-height: 1.35;
  }
  .mbt-tr-vocab-word {
    font-weight: 700;
    color: #0f172a;
  }
  .mbt-tr-vocab-pinyin {
    font-size: 11.5px;
    color: #0369a1;
  }
  .mbt-tr-vocab-meaning {
    color: #334155;
  }
  .mbt-tr-vocab-save {
    flex-shrink: 0;
    font-size: 11px;
    padding: 2px 7px;
  }
  .mbt-tr-nuance {
    margin-top: 10px;
    padding: 8px 10px;
    border-radius: 7px;
    background: #f0f9ff;
    border: 1px solid #bae6fd;
    border-left: 3px solid #0284c7;
    color: #0c4a6e;
    font-size: 12.5px;
    line-height: 1.45;
    user-select: text;
  }
  .mbt-tr-nuance[hidden] { display: none; }
  .mbt-tr-nuance-label {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: #0369a1;
    margin-bottom: 2px;
  }
  .mbt-tr-nuance-body {
    white-space: pre-wrap;
    word-break: break-word;
  }
  .mbt-tr-consent {
    margin-top: 8px;
    padding: 9px 10px;
    border-radius: 8px;
    background: #f0f9ff;
    border: 1px solid #bae6fd;
    color: #0c4a6e;
    font-size: 12px;
    line-height: 1.45;
  }
  .mbt-tr-consent[hidden] { display: none; }
  .mbt-tr-consent-text {
    margin: 0 0 8px;
  }
  .mbt-tr-error {
    margin-top: 8px;
    padding: 7px 9px;
    border-radius: 7px;
    background: #fef3c7;
    color: #92400e;
    border: 1px solid #fcd34d;
    font-size: 12.5px;
  }
  .mbt-tr-error[hidden] { display: none; }
  .mbt-tr-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid #e2e8f0;
  }
  .mbt-tr-card .mbt-tr-primary {
    background: #0284c7;
    border-color: #0284c7;
    color: #ffffff;
  }
  .mbt-tr-card .mbt-tr-primary:hover { background: #0369a1; }
  .mbt-tr-card .mbt-tr-primary:disabled { opacity: 0.65; cursor: default; }
  .mbt-tr-card summary { cursor: pointer; padding: 6px 0; font-weight: 600; }
  .mbt-tr-loading::before {
    display: inline-block;
    content: "";
    width: 0.7em;
    height: 0.7em;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    margin-right: 6px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .mbt-tr-loading::before { animation: mbt-spin 1s linear infinite; }
  }
  @keyframes mbt-spin { to { transform: rotate(360deg); } }
  .mbt-tr-card[data-theme="dark"] {

    & {
      background: #0f172a;
      color: #f1f5f9;
      border-color: #334155;
      box-shadow: 0 10px 30px #02061799;
    }
    .mbt-tr-provider { color: #38bdf8; }
    .mbt-tr-mode-select {
      color: #f1f5f9;
      background: #1e293b;
      border-color: #475569;
    }
    .mbt-tr-mode-select:hover { background: #334155; }
    .mbt-tr-mode-select:focus-visible { outline-color: #38bdf8; }
    & button {
      color: #f1f5f9;
      background: #1e293b;
      border-color: #475569;
    }
    & button:hover { background: #334155; }
    & button[aria-pressed="true"] {
      border-color: #38bdf8;
      background: #0c4a6e;
      color: #e0f2fe;
    }
    .mbt-tr-source {
      background: #1e293b;
      border-color: #334155;
      color: #cbd5e1;
    }
    .mbt-tr-loading { color: #cbd5e1; }
    .mbt-tr-output { color: #f8fafc; }
    .mbt-tr-vocab { border-top-color: #334155; }
    .mbt-tr-vocab-header { color: #94a3b8; }
    .mbt-tr-vocab-row {
      background: #1e293b;
      border-color: #334155;
    }
    .mbt-tr-vocab-word { color: #f8fafc; }
    .mbt-tr-vocab-pinyin { color: #38bdf8; }
    .mbt-tr-vocab-meaning { color: #cbd5e1; }
    .mbt-tr-nuance {
      background: #0c2a3e;
      border-color: #1e4b68;
      border-left-color: #38bdf8;
      color: #e0f2fe;
    }
    .mbt-tr-nuance-label { color: #7dd3fc; }
    .mbt-tr-consent {
      background: #0c2a3e;
      border-color: #1e4b68;
      color: #e0f2fe;
    }
    .mbt-tr-error {
      background: #451a03;
      color: #fde68a;
      border-color: #b45309;
    }
    .mbt-tr-actions { border-top-color: #334155; }
  }
`;

const readingKeys = ['cardPinyin', 'cardHanViet', 'cardCharacters'] as const;
const HAN_CHAR_RE = /\p{Script=Han}/u;

function isTraditionalChineseUi(win: Window, locale?: UiLocale): boolean {
  if (locale === 'zh-TW') return true;
  const lang = win.navigator?.language || (typeof navigator !== 'undefined' ? navigator.language : '');
  return locale === 'en' && /^zh-(TW|HK|MO|Hant)(-|$)/i.test(lang);
}

function getModeLabel(mode: PageTranslationMode, en: boolean, zh: boolean): string {
  switch (mode) {
    case 'ai_first':
      return zh ? 'Gemini 翻譯' : 'Gemini Translate';
    case 'google_first':
      return 'Google Translate';
    case 'auto_local':
      return zh ? '本機優先' : en ? 'Local First' : 'Ưu tiên trên thiết bị';
    case 'local_only':
      return zh ? '僅限本機' : en ? 'Local Only' : 'Chỉ trên thiết bị';
  }
}

function getConsentCopy(
  mode: PageTranslationMode,
  en: boolean,
  zh: boolean
): { disclosure: string; button: string } {
  const isGoogle = mode === 'google_first';
  if (zh) {
    return {
      disclosure:
        'Duno 使用隨機安裝識別碼限制使用次數。Google 審查人員可能會查看傳送至免費 Gemini 服務的文字。請勿傳送個人資料或機密內容。',
      button: isGoogle ? '允許線上翻譯' : '允許 Gemini 翻譯'
    };
  }
  if (en) {
    return {
      disclosure:
        'Duno uses a random installation ID to limit requests. Google reviewers may see text sent to unpaid Gemini. Keep personal and confidential info offline.',
      button: isGoogle ? 'Allow Online Translate' : 'Allow Gemini Translate'
    };
  }
  return {
    disclosure:
      'Duno dùng mã cài đặt ngẫu nhiên để giới hạn lượt dịch. Người đánh giá của Google có thể xem nội dung gửi đến Gemini miễn phí. Không gửi thông tin cá nhân hay bí mật.',
    button: isGoogle ? 'Cho phép dịch trực tuyến' : 'Cho phép Gemini Translate'
  };
}

function toRequestMode(mode: PageTranslationMode): PageTranslationRequestMode {
  if (mode === 'ai_first') return 'ai_first';
  if (mode === 'local_only') return 'local_only';
  return 'auto_local';
}

export interface TranslationCardHooks {
  lookupOffline?: (word: string) => Promise<DictionaryEntry | null | undefined>;
  annotate?: AnnotateReadingFn;
  onWordLookup?: (word: string, sentence: string, rect: RectSnapshot) => void;
  isEventInsideTarget?: (event: Event) => boolean;
  shouldIgnoreEscape?: () => boolean;
  getAnchorRect?: () => RectSnapshot | null;
  getSourceHostname?: () => string;
  onClosed?: () => void;
  onSwitchToLookup?: (sourceText: string, rect: RectSnapshot) => void;
  saveVocabulary?: (item: SaveVocabularyInput) => Promise<VocabularySaveResponse>;
  grantOnlineTranslationConsent?: (
    mode?: PageTranslationMode
  ) => Promise<WebLearningPublicSettings | void>;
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

export class TranslationCard {
  readonly element: HTMLElement;
  private readonly style: HTMLStyleElement;
  private readonly explainButton: HTMLButtonElement;
  private readonly explanation: HTMLElement;
  private readonly study: HTMLDetailsElement;
  private readonly analysis: HTMLElement;
  private readonly summary: HTMLElement;
  private readonly speakButton: HTMLButtonElement;
  private readonly saveButton: HTMLButtonElement;
  private readonly titleEl: HTMLElement;
  private readonly providerEl: HTMLElement;
  private readonly modeSelect: HTMLSelectElement;
  private readonly pinButton: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly readingControls: HTMLElement;
  private readonly readingButtons = new Map<typeof readingKeys[number], HTMLButtonElement>();
  private lookupTimer = 0;
  private annotationId = 0;
  private readonly sourceEl: HTMLElement;
  private readonly loadingEl: HTMLElement;
  private readonly outputEl: HTMLElement;
  private readonly vocabSectionEl: HTMLElement;
  private readonly vocabHeaderEl: HTMLElement;
  private readonly vocabListEl: HTMLUListElement;
  private readonly nuanceSectionEl: HTMLElement;
  private readonly nuanceLabelEl: HTMLElement;
  private readonly nuanceBodyEl: HTMLElement;
  private readonly consentBoxEl: HTMLElement;
  private readonly consentTextEl: HTMLParagraphElement;
  private readonly allowConsentButton: HTMLButtonElement;
  private readonly speechNotice: HTMLElement;
  private readonly errorEl: HTMLElement;
  private readonly copyButton: HTMLButtonElement;
  private readonly retryButton: HTMLButtonElement;
  private readonly openPanelButton: HTMLButtonElement;
  private readonly remoteButton: HTMLButtonElement;
  private readonly translateAiButton: HTMLButtonElement;
  private readonly prioritizeAiButton: HTMLButtonElement;
  private readonly openAiSettingsButton: HTMLButtonElement;
  private readonly switchLookupButton: HTMLButtonElement;

  private readonly savedVocabWords = new Set<string>();
  private readonly studyView: TranslationStudyView;

  private readonly win: Window;
  private readonly doc: Document;
  private readonly resizeObserver: ResizeObserver;
  private readonly listeners = new AbortController();
  private readonly internalEvents = new WeakSet<Event>();

  private openState = false;
  private pinnedState = false;
  private requestSeq = 0;
  private activeRequestId: string | null = null;
  private currentSourceText = '';
  private currentTranslatedText = '';
  private lastMode: PageTranslationRequestMode = 'auto_local';
  private selectedMode: PageTranslationMode = 'ai_first';
  private lastSettingsMode: PageTranslationMode | undefined;
  private inlineConsentGranted = false;
  private lastRect: RectSnapshot | null = null;
  private copyResetTimer?: number;

  constructor(
    mount: HTMLElement | ShadowRoot,
    private readonly getSettings: () => WebLearningPublicSettings,
    private readonly hooks: TranslationCardHooks
  ) {
    this.doc = mount.ownerDocument;
    this.win = this.doc.defaultView!;

    this.style = this.doc.createElement('style');
    this.style.textContent = TRANSLATION_CARD_STYLES;

    this.element = this.doc.createElement('section');
    this.element.className = 'mbt-tr-card';
    this.element.hidden = true;
    this.element.setAttribute('role', 'region');

    const header = this.doc.createElement('header');
    header.className = 'mbt-tr-header';

    const titleWrap = this.doc.createElement('div');
    titleWrap.className = 'mbt-tr-title-wrap';
    this.titleEl = this.doc.createElement('span');
    this.titleEl.className = 'mbt-tr-title';
    const metaRow = this.doc.createElement('div');
    metaRow.className = 'mbt-tr-meta';
    this.providerEl = this.doc.createElement('span');
    this.providerEl.className = 'mbt-tr-provider';
    this.providerEl.hidden = true;
    this.modeSelect = this.doc.createElement('select');
    this.modeSelect.className = 'mbt-tr-mode-select';
    for (const mode of PAGE_TRANSLATION_MODES) {
      const option = this.doc.createElement('option');
      option.value = mode;
      this.modeSelect.append(option);
    }
    this.modeSelect.addEventListener('change', () => void this.handleModeChange());
    metaRow.append(this.providerEl, this.modeSelect);
    titleWrap.append(this.titleEl, metaRow);

    const toolbar = this.doc.createElement('div');
    toolbar.className = 'mbt-tr-toolbar';
    this.pinButton = this.doc.createElement('button');
    this.pinButton.type = 'button';
    this.pinButton.className = 'mbt-tr-pin';
    this.pinButton.textContent = '📌';
    this.pinButton.setAttribute('aria-pressed', 'false');
    this.pinButton.addEventListener('click', () => this.setPinned(!this.pinnedState));

    this.closeButton = this.doc.createElement('button');
    this.closeButton.type = 'button';
    this.closeButton.className = 'mbt-tr-close';
    this.closeButton.textContent = '×';
    this.closeButton.addEventListener('click', () => this.close());

    toolbar.append(this.pinButton, this.closeButton);
    header.append(titleWrap, toolbar);

    this.sourceEl = this.doc.createElement('div');
    this.sourceEl.className = 'mbt-tr-source';

    this.loadingEl = this.doc.createElement('div');
    this.loadingEl.className = 'mbt-tr-loading';
    this.loadingEl.setAttribute('role', 'status');
    this.loadingEl.hidden = true;

    this.outputEl = this.doc.createElement('div');
    this.outputEl.className = 'mbt-tr-output';
    this.outputEl.hidden = true;

    this.vocabSectionEl = this.doc.createElement('div');
    this.vocabSectionEl.className = 'mbt-tr-vocab';
    this.vocabSectionEl.hidden = true;
    this.vocabHeaderEl = this.doc.createElement('div');
    this.vocabHeaderEl.className = 'mbt-tr-vocab-header';
    this.vocabListEl = this.doc.createElement('ul');
    this.vocabListEl.className = 'mbt-tr-vocab-list';
    this.vocabSectionEl.append(this.vocabHeaderEl, this.vocabListEl);

    this.nuanceSectionEl = this.doc.createElement('div');
    this.nuanceSectionEl.className = 'mbt-tr-nuance';
    this.nuanceSectionEl.hidden = true;
    this.nuanceLabelEl = this.doc.createElement('div');
    this.nuanceLabelEl.className = 'mbt-tr-nuance-label';
    this.nuanceBodyEl = this.doc.createElement('div');
    this.nuanceBodyEl.className = 'mbt-tr-nuance-body';
    this.nuanceSectionEl.append(this.nuanceLabelEl, this.nuanceBodyEl);
    this.studyView = createTranslationStudyView({
      doc: this.doc,
      sectionEl: this.vocabSectionEl,
      listEl: this.vocabListEl,
      headerEl: this.vocabHeaderEl,
      nuanceSectionEl: this.nuanceSectionEl,
      nuanceBodyEl: this.nuanceBodyEl,
      visibilityMode: 'hidden',
      classes: {
        row: 'mbt-tr-vocab-row',
        main: 'mbt-tr-vocab-main',
        word: 'mbt-tr-vocab-word',
        pinyin: 'mbt-tr-vocab-pinyin',
        meaning: 'mbt-tr-vocab-meaning',
        saveButton: 'mbt-tr-vocab-save'
      },
      savedWords: this.savedVocabWords,
      onSave: (saveBtn, item) => this.saveVocabulary(saveBtn, item)
    });

    this.consentBoxEl = this.doc.createElement('div');
    this.consentBoxEl.className = 'mbt-tr-consent';
    this.consentBoxEl.setAttribute('role', 'region');
    this.consentBoxEl.hidden = true;
    this.consentTextEl = this.doc.createElement('p');
    this.consentTextEl.className = 'mbt-tr-consent-text';
    this.allowConsentButton = this.doc.createElement('button');
    this.allowConsentButton.type = 'button';
    this.allowConsentButton.className = 'mbt-tr-allow-consent mbt-tr-primary';
    this.allowConsentButton.addEventListener('click', (event) => {
      void this.handleAllowOnlineConsent(event);
    });
    this.consentBoxEl.append(this.consentTextEl, this.allowConsentButton);

    this.errorEl = this.doc.createElement('div');
    this.errorEl.className = 'mbt-tr-error';
    this.errorEl.setAttribute('role', 'alert');
    this.errorEl.hidden = true;

    const actions = this.doc.createElement('div');
    actions.className = 'mbt-tr-actions';

    this.copyButton = this.doc.createElement('button');
    this.copyButton.type = 'button';
    this.copyButton.className = 'mbt-tr-copy';
    this.copyButton.hidden = true;
    this.copyButton.addEventListener('click', () => void this.handleCopy());

    this.retryButton = this.doc.createElement('button');
    this.retryButton.type = 'button';
    this.retryButton.className = 'mbt-tr-retry';
    this.retryButton.hidden = true;
    this.retryButton.addEventListener('click', () => void this.runTranslation(this.lastMode));

    this.openPanelButton = this.doc.createElement('button');
    this.openPanelButton.type = 'button';
    this.openPanelButton.className = 'mbt-tr-open-panel mbt-tr-primary';
    this.openPanelButton.hidden = true;
    this.openPanelButton.addEventListener('click', () => {
      const settings = this.getSettings();
      const sourceLanguage = settings.sourceLang?.trim();
      const targetLanguage = settings.targetLang?.trim();
      void this.hooks.openTranslateInSidePanel?.({
        text: this.currentSourceText,
        ...(sourceLanguage ? { sourceLanguage } : {}),
        ...(targetLanguage ? { targetLanguage } : {}),
        promptDownload: true
      });
    });

    this.remoteButton = this.doc.createElement('button');
    this.remoteButton.type = 'button';
    this.remoteButton.className = 'mbt-tr-remote-btn';
    this.remoteButton.hidden = true;
    this.remoteButton.addEventListener('click', () => void this.runTranslation('remote_fallback'));

    this.translateAiButton = this.doc.createElement('button');
    this.translateAiButton.type = 'button';
    this.translateAiButton.className = 'mbt-tr-ai-btn mbt-tr-primary';
    this.translateAiButton.hidden = true;
    this.translateAiButton.addEventListener('click', () => void this.runTranslation('remote_fallback'));

    this.prioritizeAiButton = this.doc.createElement('button');
    this.prioritizeAiButton.type = 'button';
    this.prioritizeAiButton.className = 'mbt-tr-prioritize-ai-btn';
    this.prioritizeAiButton.hidden = true;
    this.prioritizeAiButton.addEventListener('click', () => {
      void this.hooks.openSettingsInSidePanel?.('page_translation');
    });

    this.openAiSettingsButton = this.doc.createElement('button');
    this.openAiSettingsButton.type = 'button';
    this.openAiSettingsButton.className = 'mbt-tr-open-ai-settings-btn mbt-tr-primary';
    this.openAiSettingsButton.hidden = true;
    this.openAiSettingsButton.addEventListener('click', () => {
      void this.hooks.openSettingsInSidePanel?.('ai');
    });

    this.switchLookupButton = this.doc.createElement('button');
    this.switchLookupButton.type = 'button';
    this.switchLookupButton.className = 'mbt-tr-to-lookup';
    this.switchLookupButton.hidden = true;
    this.switchLookupButton.addEventListener('click', () => {
      const text = this.currentSourceText;
      const rect = this.lastRect;
      this.close();
      if (text && rect) {
        this.hooks.onSwitchToLookup?.(text, rect);
      }
    });

    actions.append(
      this.copyButton,
      this.retryButton,
      this.translateAiButton,
      this.prioritizeAiButton,
      this.openAiSettingsButton,
      this.openPanelButton,
      this.remoteButton
    );

    this.study = this.doc.createElement('details');
    this.summary = this.doc.createElement('summary');
    this.speakButton = this.doc.createElement('button');
    this.speakButton.type = 'button';
    this.speakButton.className = 'mbt-tr-speak';
    this.speechNotice = this.doc.createElement('div');
    this.speechNotice.setAttribute('role', 'status');
    const speak = (text: string) => {
      const result = speakChineseText(text, this.getSettings(), {
        win: this.win,
        onErrorWarning: message => { this.speechNotice.textContent = message; }
      });
      this.speechNotice.textContent = result.warning ?? '';
    };
    this.speakButton.addEventListener('click', () => speak(this.currentSourceText));
    this.sourceEl.addEventListener('dblclick', event => {
      this.win.clearTimeout(this.lookupTimer);
      const unit = (event.target as Element).closest('.mbt-tr-unit');
      speak(unit?.textContent || this.currentSourceText);
    });
    this.saveButton = this.doc.createElement('button');
    this.saveButton.type = 'button';
    this.saveButton.className = 'mbt-tr-save';
    this.saveButton.addEventListener('click', () => void this.saveVocabulary(this.saveButton, {
      word: this.currentSourceText, meaning: this.currentTranslatedText, pinyin: ''
    }));
    this.study.append(this.summary, this.speakButton, this.saveButton, this.switchLookupButton);
    this.analysis = this.doc.createElement('div');
    this.analysis.className = 'mbt-tr-analysis';
    this.explainButton = this.doc.createElement('button');
    this.explainButton.type = 'button';
    this.explainButton.className = 'mbt-tr-explain';
    this.explainButton.addEventListener('click', () => void this.explainSentence());
    this.explanation = this.doc.createElement('div');
    this.explanation.setAttribute('role', 'status');
    this.explanation.style.whiteSpace = 'pre-wrap';
    this.study.append(this.explainButton, this.explanation, this.analysis);
    this.study.addEventListener('toggle', () => {
      if (this.study.open && !this.analysis.childElementCount) void this.analyzeSentence();
    });
    this.element.addEventListener('mousedown', event => {
      if ((event.target as Element).closest('button,summary')) event.preventDefault();
    });
    this.win.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change',
      () => this.applyAppearance(), {signal: this.listeners.signal});

    const controls = this.doc.createElement('div');
    for (const key of readingKeys) {
      const button = this.doc.createElement('button');
      button.type = 'button';
      if (key === 'cardCharacters') button.className = 'mbt-tr-characters';
      button.addEventListener('click', () => {
        void saveSettings({[key]: button.getAttribute('aria-pressed') !== 'true'});
      });
      this.readingButtons.set(key, button);
      controls.append(button);
    }
    this.readingControls = controls;
    controls.hidden = !hooks.annotate;
    this.element.append(
      header,
      controls,
      this.sourceEl,
      this.loadingEl,
      this.outputEl,
      this.vocabSectionEl,
      this.nuanceSectionEl,
      this.consentBoxEl,
      this.errorEl,
      this.speechNotice,
      actions,
      this.study
    );
    mount.append(this.style, this.element);

    this.resizeObserver = new ResizeObserver(() => this.reposition());
    this.resizeObserver.observe(this.element);

    const signal = this.listeners.signal;
    const markInternal = (event: Event) => {
      this.internalEvents.add(event);
    };
    this.element.addEventListener('pointerdown', markInternal, { capture: true, signal });
    this.element.addEventListener('click', markInternal, { capture: true, signal });
    this.element.addEventListener('keydown', this.onKeyDown, { signal });
    this.win.addEventListener('keydown', this.onKeyDown, { signal });
    this.win.addEventListener('pointerdown', this.onOutsidePointerOrClick, { signal });
    this.win.addEventListener('click', this.onOutsidePointerOrClick, { signal });
    this.win.addEventListener('resize', () => this.reposition(), { signal });
    this.win.addEventListener('scroll', () => this.reposition(), { signal, passive: true });
  }

  isOpen(): boolean {
    return this.openState;
  }

  isPinned(): boolean {
    return this.pinnedState;
  }

  setPinned(pinned: boolean): void {
    this.pinnedState = pinned;
    this.pinButton.setAttribute('aria-pressed', String(pinned));
  }

  openAndTranslate(
    text: string,
    rect: RectSnapshot,
    mode: Extract<PageTranslationRequestMode, 'auto_local' | 'ai_first'> = 'auto_local'
  ): void {
    const settings = this.getSettings();
    const en = settings.uiLocale === 'en';
    this.cancelInFlight();
    this.openState = true;
    this.lastRect = snapshotRect(rect);
    this.currentSourceText = text.trim();
    this.currentTranslatedText = '';
    this.lastSettingsMode = settings.pageTranslationMode ?? 'ai_first';
    this.selectedMode = this.lastSettingsMode;
    this.savedVocabWords.clear();
    this.studyView.clear();
    this.setPinned(false);
    this.syncLabels(en);
    this.applyAppearance();
    this.study.open = false;
    this.analysis.replaceChildren();
    this.saveButton.disabled = false;
    this.sourceEl.textContent = this.currentSourceText;
    this.element.hidden = false;
    this.reposition();

    void this.runTranslation(mode);
  }

  applyAppearance(): void {
    const settings = this.getSettings();
    const explicitRevoked =
      typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__
        ? settings.pageHostedConsent === false
        : settings.pageOnlineConsent === false;
    if (explicitRevoked) {
      this.inlineConsentGranted = false;
    }
    const incomingMode = settings.pageTranslationMode ?? 'ai_first';
    if (incomingMode !== this.lastSettingsMode) {
      this.lastSettingsMode = incomingMode;
      this.selectedMode = incomingMode;
    }
    this.syncModeSelect(settings);
    this.syncConsentCopy(settings);
    const hasHan = HAN_CHAR_RE.test(this.currentSourceText);
    this.readingControls.hidden = !this.hooks.annotate || !hasHan;
    if (this.openState && this.hooks.annotate) {
      if (hasHan) {
        const labels = ['Pinyin', 'Hán Việt', settings.uiLocale === 'en' ? 'Characters' : 'Từng chữ'];
        readingKeys.forEach((key, index) => {
          const button = this.readingButtons.get(key)!;
          button.textContent = labels[index];
          button.setAttribute('aria-pressed', String(settings[key] ?? (key === 'cardPinyin')));
        });
      }
      void this.renderReadings(this.hooks.annotate, settings);
    }
    const systemDark = this.win.matchMedia?.('(prefers-color-scheme: dark)').matches;
    this.element.dataset.theme = settings.cardTheme && settings.cardTheme !== 'system'
      ? settings.cardTheme : systemDark ? 'dark' : 'light';
    this.element.style.setProperty('--card-width', `${settings.cardWidth ?? 390}px`);
    const prefs = settings.readingAppearance;
    this.sourceEl.style.setProperty('--card-py-size', `${prefs?.pinyinSize ?? 67}%`);
    this.sourceEl.style.setProperty('--card-py-color', prefs?.pinyinColor || 'inherit');
    this.sourceEl.style.setProperty('--card-hv-size', `${prefs?.hanVietSize ?? 67}%`);
    this.sourceEl.style.setProperty('--card-hv-color', prefs?.hanVietColor || 'inherit');
    this.sourceEl.style.fontSize = `${settings.cardChineseSize ?? 18}px`;
    this.outputEl.style.fontSize = `${settings.cardVietnameseSize ?? 14}px`;
    const targetLangTag = getHtmlLangTag(settings.targetLang);
    if (targetLangTag) {
      this.outputEl.setAttribute('lang', targetLangTag);
    } else {
      this.outputEl.removeAttribute('lang');
    }
  }

  private async renderReadings(annotate: AnnotateReadingFn, settings: WebLearningPublicSettings): Promise<void> {
    const id = ++this.annotationId;
    const text = this.currentSourceText;
    if (!HAN_CHAR_RE.test(text)) return;
    try {
      const words = knownReadings(settings.readingAppearance);
      const [tokens] = await annotate([text], settings.cardCharacters ? 'both_char' : 'both');
      const known = await words;
      if (id !== this.annotationId || !this.openState || tokens?.map(t => t.text).join('') !== text) return;
      // Generated readings leave the original sentence intact for selection and copying.
      this.sourceEl.replaceChildren(...tokens.map(token => {
        if (!HAN_CHAR_RE.test(token.text)) return token.text;
        const unit = this.doc.createElement('span');
        unit.className = 'mbt-tr-unit';
        unit.textContent = token.text;
        unit.tabIndex = 0;
        unit.setAttribute('role', 'button');
        const lookup = () => {
          if (!unit.isConnected || !this.openState) return;
          this.hooks.onWordLookup?.(token.text, text, snapshotRect(unit.getBoundingClientRect()));
        };
        unit.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          lookup();
        });
        unit.addEventListener('click', event => {
          this.win.clearTimeout(this.lookupTimer);
          // Give double-click speech and drag selections precedence over lookup.
          const selection = this.doc.getSelection();
          if (event.detail > 1 || (selection && !selection.isCollapsed &&
              (this.sourceEl.contains(selection.anchorNode) || selection.containsNode(unit, true)))) return;
          this.lookupTimer = this.win.setTimeout(lookup, 350);
        });
        const visible = readingVisibility(token.text, known, settings.readingAppearance);
        if (visible.difficult) highlightReading(unit, settings.readingAppearance);
        if (visible.pinyin && settings.cardPinyin !== false && token.reading) unit.dataset.pinyin = token.reading;
        if (visible.hanViet && settings.cardHanViet === true && token.hanViet) {
          unit.dataset.hanViet = token.hanViet;
          if (token.hanVietSource === 'character-derived') {
            unit.title = settings.uiLocale === 'en' ? 'Character-derived Hán Việt' : 'Hán Việt ghép từ từng chữ';
          }
        }
        return unit;
      }));
    } catch {
      // Keep the source readable when the offline dictionary is unavailable.
    }
  }

  private async analyzeSentence(): Promise<void> {
    const { annotate, lookupOffline } = this.hooks;
    if (!annotate || !lookupOffline) return;
    const contextSentence = this.currentSourceText;
    if (!HAN_CHAR_RE.test(contextSentence)) {
      this.analysis.replaceChildren();
      return;
    }
    const en = this.getSettings().uiLocale === 'en';
    const list = this.doc.createElement('ol');
    list.textContent = en ? 'Analyzing…' : 'Đang phân tích…';
    this.analysis.replaceChildren(list);
    try {
      // Always segment by word, even when the source shows individual characters.
      const [tokens] = await annotate([contextSentence], 'both');
      const words = tokens.filter(token => HAN_CHAR_RE.test(token.text));
      if (!words.length) throw new Error('No words');
      list.replaceChildren();
      const entries = new Map<string, DictionaryEntry | null | undefined>();
      for (const {text: word, reading, hanViet} of words) {
        if (!list.isConnected || !this.openState) return;
        if (!entries.has(word)) entries.set(word, await lookupOffline(word).catch(() => null));
        const entry = entries.get(word);
        const match = entry?.readings.find(r => r.pinyin === reading) ?? entry?.readings[0];
        const pinyin = reading || match?.pinyin;
        const meaning = match?.senses[0]?.meaning || match?.english?.[0];
        const row = this.doc.createElement('li');
        const missing = en ? 'No dictionary meaning' : 'Chưa có nghĩa trong từ điển';
        row.textContent = [word, pinyin, hanViet, meaning || missing].filter(Boolean).join(' · ') + ' ';
        const button = this.doc.createElement('button');
        button.type = 'button';
        button.textContent = en ? 'Save' : 'Lưu';
        button.addEventListener('click', () => void this.saveVocabulary(button, {
          word, pinyin, hanViet, meaning, contextSentence,
          traditional: entry?.traditional, simplified: entry?.simplified
        }));
        row.append(button);
        list.append(row);
      }
    } catch {
      list.textContent = en ? 'Analysis unavailable' : 'Không thể phân tích câu';
    }
  }

  private async saveVocabulary(button: HTMLButtonElement, item: SaveVocabularyInput): Promise<void> {
    const source = this.currentSourceText;
    const en = this.getSettings().uiLocale === 'en';
    button.disabled = true;
    try {
      const save =
        this.hooks.saveVocabulary ??
        ((payload: SaveVocabularyInput) => defaultLearningRuntimeClient.saveVocabulary(payload));
      await save(item);
      if (this.currentSourceText === source) {
        this.savedVocabWords.add(item.word);
        button.textContent = en ? 'Saved' : 'Đã lưu';
      }
    } catch {
      if (this.currentSourceText !== source) return;
      button.disabled = false;
      button.textContent = en ? 'Save failed – retry' : 'Lỗi lưu – thử lại';
    }
  }

  private syncLabels(en: boolean): void {
    this.summary.textContent = en ? 'Study' : 'Học thêm';
    this.speakButton.textContent = en ? 'Pronounce' : 'Phát âm';
    this.saveButton.textContent = en ? 'Save to Vocabulary' : 'Lưu vào từ vựng';
    this.vocabHeaderEl.textContent = en ? 'Key Vocabulary' : 'Từ vựng nổi bật';
    this.nuanceLabelEl.textContent = en ? 'Implied Meaning' : 'Hàm ý';
    this.element.setAttribute('aria-label', en ? 'Page Translation' : 'Dịch đoạn văn');
    this.titleEl.textContent = en ? 'Page Translation' : 'Dịch trang';
    this.closeButton.setAttribute('aria-label', en ? 'Close' : 'Đóng');
    this.pinButton.setAttribute('aria-label', en ? 'Pin card' : 'Ghim thẻ');
    const zh = isTraditionalChineseUi(this.win, this.getSettings().uiLocale);
    this.copyButton.textContent = zh ? '複製' : en ? 'Copy' : 'Sao chép';
    this.retryButton.textContent = en ? 'Retry' : 'Thử lại';
    this.openPanelButton.textContent = en
      ? 'Open Side Panel to download'
      : 'Mở Side Panel để tải gói ngôn ngữ';
    this.remoteButton.textContent = en
      ? 'Use Gemini Translate'
      : 'Dùng Gemini Translate';
    this.translateAiButton.textContent = 'Gemini Translate';
    this.prioritizeAiButton.textContent = 'Gemini Translate →';
    this.syncModeSelect(this.getSettings());
    this.openAiSettingsButton.textContent = en
      ? 'Open Gemini Translate Settings'
      : 'Mở Cài đặt Gemini Translate';
    this.switchLookupButton.textContent = en ? 'Word Lookup' : 'Tra từ';
    this.switchLookupButton.hidden =
      !this.hooks.onSwitchToLookup || !HAN_CHAR_RE.test(this.currentSourceText);
  }

  private syncModeSelect(settings: WebLearningPublicSettings): void {
    const en = settings.uiLocale === 'en';
    const zh = isTraditionalChineseUi(this.win, settings.uiLocale);
    this.modeSelect.setAttribute(
      'aria-label',
      zh ? '網頁翻譯方式' : en ? 'Page translation mode' : 'Chế độ dịch trang'
    );
    Array.from(this.modeSelect.options).forEach((option) => {
      const mode = option.value as PageTranslationMode;
      option.textContent = getModeLabel(mode, en, zh);
    });
    this.modeSelect.value = this.selectedMode;
  }

  private syncConsentCopy(settings: WebLearningPublicSettings): void {
    const en = settings.uiLocale === 'en';
    const zh = isTraditionalChineseUi(this.win, settings.uiLocale);
    const copy = getConsentCopy(this.selectedMode, en, zh);
    this.consentBoxEl.setAttribute('aria-label', copy.button);
    this.consentTextEl.textContent = copy.disclosure;
    this.allowConsentButton.textContent = copy.button;
  }

  private async handleModeChange(): Promise<void> {
    const nextMode = this.modeSelect.value as PageTranslationMode;
    if (!PAGE_TRANSLATION_MODES.includes(nextMode)) return;
    const previousMode = this.selectedMode;
    this.selectedMode = nextMode;
    this.lastSettingsMode = nextMode;
    this.syncConsentCopy(this.getSettings());
    try {
      await saveSettings({ pageTranslationMode: nextMode });
    } catch {
      // Persistence failed: restore the previous mode instead of translating with an unsaved one.
      this.selectedMode = previousMode;
      this.lastSettingsMode = previousMode;
      this.modeSelect.value = previousMode;
      this.syncConsentCopy(this.getSettings());
      return;
    }
    if (!this.openState) return;
    await this.runTranslation(toRequestMode(nextMode));
  }

  private async handleAllowOnlineConsent(event: Event): Promise<void> {
    if (!event.isTrusted) return;
    const selectedMode = this.selectedMode;
    const modeToPersist =
      selectedMode === 'ai_first' || selectedMode === 'google_first' ? selectedMode : undefined;
    this.allowConsentButton.disabled = true;
    try {
      const grant =
        this.hooks.grantOnlineTranslationConsent ??
        ((mode?: PageTranslationMode) =>
          defaultLearningRuntimeClient.grantOnlineTranslationConsent(mode));
      await grant(modeToPersist);
      this.inlineConsentGranted = true;
      this.consentBoxEl.hidden = true;
      this.errorEl.hidden = true;
      const retryMode =
        selectedMode === 'ai_first' || selectedMode === 'google_first'
          ? toRequestMode(selectedMode)
          : this.lastMode;
      await this.runTranslation(retryMode);
    } catch {
      this.allowConsentButton.disabled = false;
      this.errorEl.textContent = formatPageTranslationError(
        'REMOTE_ERROR',
        this.getSettings().uiLocale || 'vi'
      );
      this.errorEl.hidden = false;
      this.reposition();
    }
  }

  private canExplain(): boolean {
    const settings = this.getSettings();
    const host = this.hooks.getSourceHostname?.() ?? this.win.location.hostname;
    const consent = typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__
      ? settings.pageHostedConsent : settings.pageOnlineConsent;
    return (consent === true || this.inlineConsentGranted) && settings.pageTranslationMode !== 'local_only' &&
      !isHostnameBlacklisted(host, settings.localOnlySites) &&
      !isHostnameBlacklisted(host, settings.siteBlacklist);
  }

  private async explainSentence(): Promise<void> {
    if (this.activeRequestId || !this.canExplain() || !this.openState) return;
    const requestId = 'explain-' + crypto.randomUUID();
    this.activeRequestId = requestId;
    this.explainButton.disabled = true;
    this.explanation.textContent = 'Gemini…';
    try {
      const settings = this.getSettings();
      const sourceLanguage = settings.sourceLang?.trim();
      const targetLanguage = settings.targetLang?.trim();
      const result = await this.hooks.translatePageText({
        requestId,
        text: this.currentSourceText,
        ...(sourceLanguage ? { sourceLanguage } : {}),
        ...(targetLanguage ? { targetLanguage } : {}),
        explain: true
      });
      if (this.activeRequestId !== requestId) return;
      this.explanation.textContent = result.ok
        ? result.providerLabel + '\n' + result.translatedText : 'Gemini · ' + result.error;
    } catch {
      if (this.activeRequestId === requestId) {
        this.explanation.textContent = formatPageTranslationError('REMOTE_ERROR', this.getSettings().uiLocale);
      }
    } finally {
      if (this.activeRequestId === requestId) {
        this.activeRequestId = null;
        this.explainButton.disabled = !this.canExplain();
        this.reposition();
      }
    }
  }

  private cancelInFlight(): void {
    this.explanation.textContent = '';
    this.explainButton.hidden = true;
    this.requestSeq += 1;
    if (this.activeRequestId) {
      const reqId = this.activeRequestId;
      this.activeRequestId = null;
      void Promise.resolve(this.hooks.cancelPageTranslation?.(reqId)).catch(() => {});
    }
  }

  private async runTranslation(mode: PageTranslationRequestMode): Promise<void> {
    const locale = this.getSettings().uiLocale || 'vi';
    const en = locale === 'en';
    this.cancelInFlight();
    this.lastMode = mode;

    this.providerEl.hidden = true;
    this.outputEl.hidden = true;
    this.studyView.clear();
    this.speechNotice.textContent = '';
    this.consentBoxEl.hidden = true;
    this.errorEl.hidden = true;
    this.copyButton.hidden = true;
    this.retryButton.hidden = true;
    this.openPanelButton.hidden = true;
    this.remoteButton.hidden = true;
    this.translateAiButton.hidden = true;
    this.prioritizeAiButton.hidden = true;
    this.openAiSettingsButton.hidden = true;

    const validation = validatePageTranslationText(this.currentSourceText);
    if (!validation.ok) {
      this.loadingEl.hidden = true;
      this.errorEl.textContent = formatPageTranslationError(validation.code, locale, {
        charCount: validation.charCount,
        maxChars: validation.maxChars
      });
      this.errorEl.hidden = false;
      this.reposition();
      return;
    }

    const seq = ++this.requestSeq;
    const requestId = `web-tr-${crypto.randomUUID()}`;
    this.activeRequestId = requestId;

    this.loadingEl.textContent =
      mode === 'remote_fallback'
        ? en
          ? 'Translating via Gemini (Remote Fallback)…'
          : 'Đang dịch qua Gemini (Từ xa)…'
        : en
          ? 'Translating…'
          : 'Đang dịch…';
    this.loadingEl.hidden = false;
    this.reposition();

    const stop = watchTranslationProgress(requestId, provider => {
      if (this.activeRequestId === requestId) this.loadingEl.textContent = provider + '…';
    });
    const stopStream = watchTranslationStream(requestId, chunk => {
      if (!this.openState || seq !== this.requestSeq || this.activeRequestId !== requestId) return;
      if (chunk.translatedText) {
        this.loadingEl.hidden = true;
        this.currentTranslatedText = chunk.translatedText;
        this.providerEl.textContent = chunk.providerLabel;
        this.providerEl.hidden = false;
        this.outputEl.textContent = chunk.translatedText;
        this.outputEl.hidden = false;
        this.copyButton.hidden = false;
      }
      this.studyView.renderVocab(chunk.vocab, en, this.currentSourceText);
      this.studyView.renderNuance(chunk.nuance);
      this.reposition();
    });
    try {
      const settings = this.getSettings();
      const sourceLanguage = settings.sourceLang?.trim();
      const targetLanguage = settings.targetLang?.trim();
      const result = await this.hooks.translatePageText({
        requestId,
        text: validation.text,
        ...(sourceLanguage ? { sourceLanguage } : {}),
        ...(targetLanguage ? { targetLanguage } : {}),
        mode,
        allowRemoteFallback: mode === 'remote_fallback'
      });

      if (!this.openState || seq !== this.requestSeq) return;
      this.activeRequestId = null;
      this.loadingEl.hidden = true;

      if (result.ok) {
        this.explainButton.hidden = HOSTED_AI_UNCONFIGURED;
        this.explainButton.disabled = !this.canExplain();
        this.explainButton.textContent = en ? 'Deep Explain · Gemini' : 'Giải thích sâu hơn · Gemini';
        this.currentTranslatedText = result.translatedText;
        this.providerEl.textContent = result.providerLabel + (result.fromCache ? ' · Cache' : '');
        this.providerEl.hidden = false;
        this.outputEl.textContent = result.translatedText;
        const resultLangTag = getHtmlLangTag(
          result.targetLanguage || this.getSettings().targetLang
        );
        if (resultLangTag) {
          this.outputEl.setAttribute('lang', resultLangTag);
        } else {
          this.outputEl.removeAttribute('lang');
        }
        this.outputEl.hidden = false;
        this.copyButton.hidden = false;
        this.retryButton.hidden = false;
        this.studyView.renderVocab(result.vocab, en, this.currentSourceText);
        this.studyView.renderNuance(result.nuance);

        if (result.provider === 'local_translator') {
          const settings = this.getSettings();
          const host = this.hooks.getSourceHostname?.() ?? this.win.location.hostname;
          const isLocalOnly =
            settings.pageTranslationMode === 'local_only' ||
            isHostnameBlacklisted(host, settings.localOnlySites);
          if (!isLocalOnly) {
            if (!HOSTED_AI_UNCONFIGURED && (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__
                ? settings.pageHostedConsent === true : settings.pageOnlineConsent !== false)) {
              this.translateAiButton.hidden = false;
              this.prioritizeAiButton.hidden = false;
            }
          }
        }
        this.reposition();
        return;
      }

      this.studyView.clear();
      if (result.code === 'CANCELLED') return;

      if (result.code === 'CONSENT_REQUIRED') {
        this.syncConsentCopy(this.getSettings());
        this.allowConsentButton.disabled = false;
        this.consentBoxEl.hidden = false;
        this.reposition();
        return;
      }

      this.errorEl.textContent = result.error;
      this.errorEl.hidden = false;
      const isKeyError = result.code === 'MISSING_API_KEY' || result.code === 'AUTH_ERROR';
      this.retryButton.hidden = isKeyError;
      if (isKeyError) {
        this.openAiSettingsButton.hidden = false;
      }
      if (result.canDownloadLocal && this.hooks.openTranslateInSidePanel) {
        this.openPanelButton.hidden = false;
      }
      if (result.canOfferRemoteFallback && this.getSettings().pageTranslationMode !== 'local_only') {
        this.remoteButton.hidden = false;
      }
      this.reposition();
    } catch {
      if (!this.openState || seq !== this.requestSeq) return;
      this.activeRequestId = null;
      this.loadingEl.hidden = true;
      this.studyView.clear();
      this.errorEl.textContent = formatPageTranslationError('REMOTE_ERROR', locale);
      this.errorEl.hidden = false;
      this.retryButton.hidden = false;
      this.reposition();
    } finally {
      stop();
      stopStream();
    }
  }

  private async handleCopy(): Promise<void> {
    if (!this.currentTranslatedText) return;
    const en = this.getSettings().uiLocale === 'en';
    let ok = false;
    if (this.hooks.copyText) {
      ok = await this.hooks.copyText(this.currentTranslatedText).catch(() => false);
    } else {
      try {
        await navigator.clipboard.writeText(this.currentTranslatedText);
        ok = true;
      } catch {
        ok = false;
      }
    }
    const zh = isTraditionalChineseUi(this.win, this.getSettings().uiLocale);
    this.copyButton.textContent = ok
      ? zh ? '已複製' : en ? 'Copied' : 'Đã chép'
      : zh ? '失敗' : en ? 'Failed' : 'Lỗi';
    this.win.clearTimeout(this.copyResetTimer);
    this.copyResetTimer = this.win.setTimeout(() => {
      this.copyButton.textContent = zh ? '複製' : en ? 'Copy' : 'Sao chép';
    }, 1500);
  }

  reposition(explicitRect?: RectSnapshot): void {
    if (!this.openState) return;
    const rect = explicitRect ?? this.hooks.getAnchorRect?.() ?? this.lastRect;
    if (!rect) return;
    this.lastRect = snapshotRect(rect);
    const bounds = getViewportBounds(this.win, this.doc);
    const pos = clampPopupPosition(
      rect,
      this.element.offsetWidth || 360,
      this.element.offsetHeight || 160,
      bounds
    );
    this.element.style.left = `${pos.left}px`;
    this.element.style.top = `${pos.top}px`;
  }

  close(): void {
    if (!this.openState) return;
    this.cancelInFlight();
    this.win.clearTimeout(this.lookupTimer);
    this.openState = false;
    this.setPinned(false);
    this.currentSourceText = '';
    this.currentTranslatedText = '';
    this.savedVocabWords.clear();
    this.studyView.clear();
    this.lastRect = null;
    this.element.hidden = true;
    this.hooks.onClosed?.();
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!event.cancelBubble && event.key === 'Escape' && this.openState && !this.pinnedState) {
      if (this.hooks.shouldIgnoreEscape?.()) return;
      event.stopPropagation();
      this.close();
    }
  };

  private readonly onOutsidePointerOrClick = (event: Event): void => {
    if (!this.openState || this.pinnedState) return;
    if (this.internalEvents.has(event) || this.hooks.isEventInsideTarget?.(event)) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.includes(this.element)) return;
    this.close();
  };

  dispose(): void {
    this.win.clearTimeout(this.copyResetTimer);
    this.close();
    this.listeners.abort();
    this.resizeObserver.disconnect();
    this.element.remove();
    this.style.remove();
  }
}
