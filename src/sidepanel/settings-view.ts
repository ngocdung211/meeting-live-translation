import { analyzeChineseSentence, evaluateTokenVisualStyle } from '../shared/chinese-nlp';
import { appendTextWithClauseGaps } from '../shared/clause-gaps';
import {
  countUnicodeCharacters,
  PAGE_TRANSLATION_CONTEXT_MAX_CHARS
} from '../shared/page-translation';
import { defaultSitePermissions, formatOriginHost } from '../shared/site-permissions';
import { listChineseVoices } from '../shared/speech';
import {
  saveSettings,
  getSettings as readSavedSettings,
  resetSiteReadingMode,
  setSiteBlacklist,
  setSiteReadingMode,
  setTranslationMode
} from '../shared/storage';
import {
  ACTIVE_READING_MODES,
  DEFAULT_OVERLAY_HEIGHT,
  DEFAULT_SETTINGS,
  ExtensionSettings,
  GEMINI_MODELS,
  type GeminiKey,
  getHtmlLangTag,
  HOSTED_AI_UNCONFIGURED,
  getReadingModeForHost,
  isActiveReadingMode,
  isHostBlacklisted,
  isValidNotebookLMUrl,
  normalizeReadingAppearance,
  normalizeSiteHostname,
  PinyinPosition,
  type ReadingMode,
  resolveTranslationPair,
  RuntimeMessage,
  SavedNotebookInfo,
  SpeechLang,
  TranslationEngineMode,
  WordLookupMode
} from '../shared/types';
import type { SidePanelTab, WorkspaceStore } from './workspace-store';

export function sortNotebooksForPicker(
  notebooks: readonly SavedNotebookInfo[],
  locale: string
): SavedNotebookInfo[] {
  const alphabetical = new Intl.Collator(locale === 'en' ? 'en' : 'vi', {
    sensitivity: 'base', numeric: true
  });
  return [...notebooks].sort((first, second) => alphabetical.compare(first.title, second.title));
}

export interface SettingsViewController extends SidePanelTab {
  setup(): void;
  populate(s: ExtensionSettings): void;
  renderLivePreview(): void;
  refreshTranslationCacheStats(): Promise<void>;
  handleKeyStatus(msg: Extract<RuntimeMessage, { type: 'AI_KEY_STATUS' }>): void;
  renderView(s: ExtensionSettings): void;
  renderSiteReadingModes(s: ExtensionSettings): void;
  renderSiteBlacklist(s: ExtensionSettings): void;
  populateSpeechVoiceOptions(s: ExtensionSettings): void;
  renderKnownSettings(word?: string): Promise<void>;
  getReadingView(): string;
  setReadingView(view: string): void;
  focusTranslationModeSetting(): void;
  focusAiSettings(): void;
}

const EMPTY_SET = new Set<string>();

const SAMPLE_PREVIEW_SRC: Record<string, string> = {
  zh: '它有呼吸中止症，所以比較缺氧。',
  en: 'We should check sleep apnea and oxygen levels first.',
  ja: '睡眠時無呼吸症候群があると、酸素が不足しやすいです。',
  ko: '수면 무호흡증이 있으면 산소가 부족해지기 쉽습니다.',
  vi: 'Nếu bị ngưng thở khi ngủ thì cơ thể rất dễ thiếu oxy.',
  fr: 'En cas d’apnée du sommeil, le corps manque souvent d’oxygène.',
  de: 'Bei Schlafapnoe fehlt dem Körper oft Sauerstoff.',
  es: 'Con apnea del sueño, el cuerpo suele quedarse sin oxígeno.',
  th: 'หากมีภาวะหยุดหายใจขณะหลับ ร่างกายจะขาดออกซิเจนได้ง่าย'
};

const SAMPLE_PREVIEW_TARGET: Record<string, string> = {
  vi: 'Nó bị ngưng thở khi ngủ, nên sẽ tương đối thiếu oxy.',
  en: 'It has sleep apnea, so it becomes relatively low on oxygen.',
  ja: '睡眠時無呼吸症候群があるため、比較的酸素不足になります。',
  ko: '수면 무호흡증이 있어서 비교적 산소가 부족해집니다.',
  zh: '它有睡眠呼吸中止症，因此會比較缺氧。',
  'zh-TW': '它有睡眠呼吸中止症，因此會比較缺氧。',
  'zh-CN': '它有睡眠呼吸暂停症，因此会比较缺氧。',
  fr: 'Il souffre d’apnée du sommeil, donc il manque relativement d’oxygène.',
  de: 'Es hat Schlafapnoe und daher relativ wenig Sauerstoff.',
  es: 'Tiene apnea del sueño, por lo que le falta bastante oxígeno.',
  th: 'มีภาวะหยุดหายใจขณะหลับ จึงค่อนข้างขาดออกซิเจน'
};

const PREVIEW_INLINE_GLOSS: Record<string, Record<string, string>> = {
  呼吸: {
    vi: 'hô hấp',
    en: 'breathing',
    ja: '呼吸',
    ko: '호흡',
    fr: 'respiration',
    de: 'Atmung',
    es: 'respiración'
  },
  中止症: {
    vi: 'ngưng thở',
    en: 'apnea',
    ja: '無呼吸',
    ko: '무호흡',
    fr: 'apnée',
    de: 'Apnoe',
    es: 'apnea'
  },
  比較: {
    vi: 'khá là',
    en: 'fairly',
    ja: '比較的',
    ko: '비교적',
    fr: 'plutôt',
    de: 'ziemlich',
    es: 'bastante'
  },
  缺氧: {
    vi: 'thiếu oxy',
    en: 'hypoxia',
    ja: '酸欠',
    ko: '저산소',
    fr: 'hypoxie',
    de: 'Hypoxie',
    es: 'hipoxia'
  }
};

const PREVIEW_PUNCT_RE = /^[，,、；;。？！?!：:]$/;

const FONT_SIZES = [
  { row: 'cardChineseSize', setting: 'cardChineseSize', sizes: [14, 16, 18, 24, 36] },
  { row: 'cardVietnameseSize', setting: 'cardVietnameseSize', sizes: [12, 13, 14, 18, 28] },
  { row: 'ytSize', setting: 'fontSize', sizes: [12, 16, 20, 28, 36] },
  { row: 'pinyin', setting: 'pinyinSize', sizes: [50, 65, 85, 120, 150] },
  { row: 'hanViet', setting: 'hanVietSize', sizes: [50, 65, 85, 120, 150] },
  { row: 'zh', setting: 'zhFontSize', sizes: [12, 15, 18, 24, 32] },
  { row: 'vi', setting: 'viFontSize', sizes: [11, 13, 15, 20, 27] },
  { row: 'gloss', setting: 'glossFontSize', sizes: [9, 10, 11, 14, 18] }
] as const;

function hexToRgba(hex: string, alpha: number): string {
  const clean = (hex || '#0f172a').replace('#', '');
  if (clean.length !== 6) return `rgba(15, 23, 42, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getPreviewSamplePair(sourceLang: string, targetLang: string): { src: string; trans: string } {
  const srcKey = sourceLang.startsWith('zh') || sourceLang === 'auto' ? 'zh' : sourceLang;
  const src = SAMPLE_PREVIEW_SRC[srcKey] || SAMPLE_PREVIEW_SRC.en;
  const trans = SAMPLE_PREVIEW_TARGET[targetLang] || SAMPLE_PREVIEW_TARGET.en;
  return { src, trans };
}

function formatSpeechRateLabel(rate: number): string {
  const rounded = Math.round(rate * 100) / 100;
  return `${Number.isInteger(rounded * 10) ? rounded.toFixed(1) : String(rounded)}x`;
}

function syncPresetSelectValue(selectEl: HTMLSelectElement, numericValue: number): void {
  const strVal = String(numericValue);
  const hasMatch = Array.from(selectEl.options).some((opt) => opt.value === strVal);
  selectEl.value = hasMatch ? strVal : 'custom';
}

function syncModelSelectOptions(
  selectEl: HTMLSelectElement,
  models: string[],
  selectedValue: string,
  extraBottomOption?: { value: string; label: string }
): void {
  selectEl.innerHTML = '';
  for (const m of models) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    selectEl.appendChild(opt);
  }
  if (extraBottomOption) {
    const extraOpt = document.createElement('option');
    extraOpt.value = extraBottomOption.value;
    extraOpt.textContent = extraBottomOption.label;
    selectEl.appendChild(extraOpt);
  }
  selectEl.value = selectedValue;
}

const APPEARANCE_PREVIEW_TARGET: Record<string, string> = {
  vi: 'Việc học',
  en: 'Studying',
  zh: '學習',
  'zh-TW': '學習',
  'zh-CN': '学习',
  ja: '勉強',
  ko: '공부',
  fr: 'Étudier',
  de: 'Lernen',
  es: 'Estudiar',
  th: 'การเรียน'
};

type KeyTestState =
  | { kind: 'testing' }
  | { kind: 'result'; model: string; latencyMs: number; ok: boolean; error?: string }
  | { kind: 'conn_failed' };

/**
 * Encapsulates Side Panel Settings UI wiring, search, live preview,
 * scoped resets, API key management, per-site Reading Mode & Blacklist lists.
 */
export function createSettingsView(store: WorkspaceStore): SettingsViewController {
  const {
    getSettings,
    setSettings,
    getActiveSiteState,
    setActiveSiteState,
    t,
    readingModeLabel
  } = store;

  let readingView = 'card';
  const keyActivity = new Map<string, Extract<RuntimeMessage, { type: 'AI_KEY_STATUS' }>>();
  const keyResults = new Map<string, KeyTestState>();

  const geminiGroupEl = document.getElementById('gemini-config-group') as HTMLDivElement;
  const advancedAiGroupEl = document.getElementById('advanced-ai-group') as HTMLDivElement;
  const savedNotebookGroupEl = document.getElementById('saved-notebook-group') as HTMLDivElement;
  const chineseSettingsGroupEl = document.getElementById('chinese-settings-group') as HTMLDivElement;
  const rowShowInlineGlossEl = document.getElementById('row-show-inline-gloss') as HTMLLabelElement | null;
  const previewBoxEl = document.getElementById('live-preview-box') as HTMLDivElement;

  function truncatePageContext(raw: string): string {
    return Array.from(raw).slice(0, PAGE_TRANSLATION_CONTEXT_MAX_CHARS).join('');
  }

  function renderPrivacy(s: ExtensionSettings): void {
    const pageModeSel = document.getElementById(
      'sel-page-translation-mode'
    ) as HTMLSelectElement | null;
    if (pageModeSel) {
      pageModeSel.value = s.pageTranslationMode ?? 'auto_local';
      const consent = document.querySelector<HTMLInputElement>('#page-online-consent')!;
      consent.disabled = pageModeSel.value === 'local_only';
      const captions = document.querySelector<HTMLInputElement>('#caption-online-consent')!;
      captions.disabled = consent.disabled;
      captions.checked = !captions.disabled && s.captionOnlineConsent === true;
      consent.checked = !consent.disabled && s.pageOnlineConsent === true;
      const hosted = document.querySelector<HTMLInputElement>('#page-hosted-consent');
      if (hosted) {
        hosted.checked = !consent.disabled && s.pageHostedConsent === true;
        // An upgraded user can still revoke previously granted permission.
        hosted.disabled = consent.disabled || (HOSTED_AI_UNCONFIGURED && !hosted.checked);
      }
      updateConsentWarning();
    }
  }

  function updateConsentWarning(): void {
    const mode = document.getElementById('sel-page-translation-mode') as HTMLSelectElement | null;
    const consent = document.getElementById('page-online-consent') as HTMLInputElement | null;
    const warning = document.getElementById('page-online-consent-warning');
    if (!mode || !consent || !warning) return;
    const needsOnline = mode.value === 'ai_first' || mode.value === 'google_first';
    warning.classList.toggle('hidden', !(needsOnline && !consent.checked &&
      !document.querySelector<HTMLInputElement>('#page-hosted-consent')?.checked));
  }

  function updatePageContextCounter(locale = getSettings()?.uiLocale): void {
    const pageContextInp = document.getElementById(
      'inp-page-translation-context'
    ) as HTMLTextAreaElement | null;
    const countEl = document.getElementById('lbl-page-translation-context-count');
    if (!pageContextInp || !countEl) return;
    const count = countUnicodeCharacters(pageContextInp.value);
    const loc = locale === 'en' ? 'en-US' : 'vi-VN';
    countEl.textContent = `${count.toLocaleString(loc)} / ${PAGE_TRANSLATION_CONTEXT_MAX_CHARS.toLocaleString(loc)}`;
    countEl.classList.toggle('over-limit', count > PAGE_TRANSLATION_CONTEXT_MAX_CHARS);
  }

  function renderLivePreview(): void {
    const settings = getSettings();
    if (!previewBoxEl || !settings) return;
    previewBoxEl.style.background = hexToRgba(
      settings.overlayBgColor || '#0f172a',
      settings.overlayOpacity ?? 0.88
    );
    previewBoxEl.innerHTML = '';

    const isChinese =
      (settings.sourceLang || 'zh-TW').startsWith('zh') || settings.sourceLang === 'auto';
    const clauseGap = settings.clauseGapPx ?? 22;
    const wordGap = settings.wordSpacing === false ? 0 : (settings.wordGapPx ?? 11);
    const sample = getPreviewSamplePair(settings.sourceLang || 'zh-TW', settings.targetLang || 'vi');

    if (isChinese) {
      const zhLine = document.createElement('div');
      zhLine.className = `pv-zh-line ${settings.pinyinPosition === 'below' ? 'pinyin-below' : ''}`;
      zhLine.style.columnGap = `${wordGap}px`;
      zhLine.style.setProperty('--pv-gloss-size', `${settings.glossFontSize || 11}px`);
      let lineHasGloss = false;

      const clauseTokens = analyzeChineseSentence(sample.src);
      clauseTokens.forEach((tok, tIdx) => {
        if (!tok.isChineseWord) {
          const p = document.createElement('span');
          p.textContent = tok.surface;
          p.style.fontSize = `${settings.zhFontSize}px`;
          p.style.color = settings.zhColor || '#ffffff';
          p.style.marginLeft = `-${Math.round(wordGap * 0.5)}px`;
          if (PREVIEW_PUNCT_RE.test(tok.surface.trim()) && tIdx < clauseTokens.length - 1) {
            p.style.marginRight = `${clauseGap}px`;
          }
          zhLine.appendChild(p);
          return;
        }

        const st = evaluateTokenVisualStyle(tok, settings, EMPTY_SET, EMPTY_SET);
        const wEl = document.createElement('span');
        wEl.className = 'pv-word';
        wEl.style.color =
          st.colorType === 'high'
            ? settings.highLevelColor || '#fbbf24'
            : settings.zhColor || '#ffffff';

        if (settings.showPinyin && (!settings.readingAppearance?.filterPinyin || st.showPinyin) && tok.pinyin) {
          const py = document.createElement('span');
          py.className = 'pv-py';
          py.style.fontSize = `${settings.zhFontSize * (settings.readingAppearance?.pinyinSize ?? 67) / 100}px`;
          if (settings.pinyinColor) py.style.color = settings.pinyinColor;
          py.textContent = tok.pinyin;
          wEl.appendChild(py);
        }

        const hz = document.createElement('span');
        hz.className = 'pv-hz';
        hz.style.fontSize = `${settings.zhFontSize}px`;
        hz.textContent = tok.surface;
        wEl.appendChild(hz);

        const previewGloss = PREVIEW_INLINE_GLOSS[tok.surface];
        const targetLang = settings.targetLang || 'vi';
        const glossText =
          !targetLang.startsWith('zh') && previewGloss
            ? targetLang === 'vi'
              ? previewGloss.vi
              : previewGloss[targetLang] || previewGloss.en
            : '';
        if (st.showInlineGloss && glossText) {
          lineHasGloss = true;
          wEl.classList.add('has-word-gloss');
          const glossEl = document.createElement('span');
          glossEl.className = 'pv-gloss';
          glossEl.style.color = settings.viColor || '#cbd5e1';
          glossEl.textContent = glossText;
          wEl.appendChild(glossEl);
        }

        zhLine.appendChild(wEl);
      });
      if (lineHasGloss) zhLine.classList.add('has-gloss');
      previewBoxEl.appendChild(zhLine);
    } else {
      const srcLine = document.createElement('div');
      srcLine.style.fontSize = `${settings.zhFontSize}px`;
      srcLine.style.color = settings.zhColor || '#ffffff';
      appendTextWithClauseGaps(srcLine, sample.src, {
        className: 'pv-clause-sep',
        marginRightPx: clauseGap
      });
      previewBoxEl.appendChild(srcLine);
    }

    const targetLang = settings.targetLang || 'vi';
    const viLine = document.createElement('div');
    viLine.className = 'pv-vi';
    const targetLangTag = getHtmlLangTag(targetLang);
    if (targetLangTag) viLine.setAttribute('lang', targetLangTag);
    viLine.classList.toggle('hidden', settings.showSentenceTranslation === false);
    viLine.style.fontSize = `${settings.viFontSize}px`;
    viLine.style.color = settings.viColor || '#cbd5e1';
    appendTextWithClauseGaps(viLine, sample.trans, {
      className: 'pv-clause-sep',
      marginRightPx: clauseGap,
      compactCjkPunct: targetLang.startsWith('zh')
    });
    previewBoxEl.appendChild(viLine);
  }

  function renderReadingAppearance(s: ExtensionSettings): void {
    const prefs = normalizeReadingAppearance(s.readingAppearance);
    for (const input of document.querySelectorAll<HTMLInputElement>('[data-reading-pref]')) {
      const value = prefs[input.dataset.readingPref as keyof typeof prefs];
      if (typeof value === 'boolean') input.checked = value;
      else if (input.type === 'color' && !value) input.value = '#64748b';
      else input.value = String(value);
    }
  }

  function renderSiteReadingModes(s: ExtensionSettings): void {
    const listEl = document.getElementById('site-reading-modes-list');
    const resetAllBtn = document.getElementById('btn-reset-all-reading-modes') as HTMLButtonElement | null;
    if (!listEl) return;

    const normalizedMap = new Map<string, ReadingMode>();
    for (const [rawHost, mode] of Object.entries(s.siteReadingModes || {})) {
      const host = normalizeSiteHostname(rawHost);
      if (!host || (mode !== 'off' && !isActiveReadingMode(mode))) continue;
      normalizedMap.set(host, mode);
    }
    const entries = Array.from(normalizedMap.entries()).sort(([a], [b]) => a.localeCompare(b));
    resetAllBtn?.classList.toggle('hidden', entries.length === 0);
    listEl.innerHTML = '';

    if (entries.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'site-reading-empty';
      emptyEl.textContent = t('siteReadingModesEmpty');
      listEl.appendChild(emptyEl);
      return;
    }

    const isEn = s.uiLocale === 'en';
    for (const [host, mode] of entries) {
      const row = document.createElement('div');
      row.className = 'site-reading-item';

      const hostSpan = document.createElement('span');
      hostSpan.className = 'site-reading-host';
      hostSpan.textContent = host;

      const controls = document.createElement('div');
      controls.className = 'site-reading-controls';

      const modeSelect = document.createElement('select');
      modeSelect.className = 'mini-select site-reading-select';
      modeSelect.dataset.host = host;
      modeSelect.setAttribute(
        'aria-label',
        isEn ? `Reading Mode for ${host}` : `Chế độ đọc cho ${host}`
      );

      for (const choice of ['off', ...ACTIVE_READING_MODES] as ReadingMode[]) {
        const option = document.createElement('option');
        option.value = choice;
        option.textContent = readingModeLabel(choice);
        modeSelect.append(option);
      }
      modeSelect.value = mode;
      modeSelect.addEventListener('change', async () => {
        const nextMode = modeSelect.value;
        if (nextMode !== 'off' && !isActiveReadingMode(nextMode)) return;
        const next = await setSiteReadingMode(host, nextMode);
        setSettings(next);
        const activeSiteState = getActiveSiteState();
        if (activeSiteState.supported && activeSiteState.hostname === host) {
          setActiveSiteState({
            ...activeSiteState,
            readingMode: getReadingModeForHost(next, host)
          });
        }
        renderSiteReadingModes(next);
      });

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'btn btn-xs site-reading-reset-btn';
      resetBtn.dataset.host = host;
      resetBtn.textContent = t('btnResetSiteReadingMode');
      resetBtn.setAttribute(
        'aria-label',
        isEn ? `Reset Reading Mode for ${host}` : `Đặt lại chế độ đọc cho ${host}`
      );
      resetBtn.addEventListener('click', async () => {
        const next = await resetSiteReadingMode(host);
        setSettings(next);
        const activeSiteState = getActiveSiteState();
        if (activeSiteState.supported && activeSiteState.hostname === host) {
          setActiveSiteState({
            ...activeSiteState,
            readingMode: getReadingModeForHost(next, host)
          });
        }
        renderSiteReadingModes(next);
      });

      controls.append(modeSelect, resetBtn);
      row.append(hostSpan, controls);
      listEl.appendChild(row);
    }
  }

  function renderSiteBlacklist(s: ExtensionSettings): void {
    const listEl = document.getElementById('site-blacklist-list');
    if (!listEl) return;
    const normalizedHosts = Array.from(
      new Set(
        (s.siteBlacklist || [])
          .map((entry) => normalizeSiteHostname(entry))
          .filter((entry): entry is string => Boolean(entry))
      )
    );
    listEl.innerHTML = '';

    if (normalizedHosts.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'blacklist-empty';
      emptyEl.textContent = t('blacklistEmpty');
      listEl.appendChild(emptyEl);
      return;
    }

    for (const host of normalizedHosts) {
      const row = document.createElement('div');
      row.className = 'blacklist-item';

      const hostSpan = document.createElement('span');
      hostSpan.className = 'blacklist-host';
      hostSpan.textContent = host;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-xs blacklist-remove-btn';
      removeBtn.dataset.host = host;
      removeBtn.textContent = t('btnRemoveBlacklist');
      removeBtn.addEventListener('click', async () => {
        const next = await setSiteBlacklist(host, false);
        setSettings(next);
        const activeSiteState = getActiveSiteState();
        if (activeSiteState.supported && activeSiteState.hostname) {
          setActiveSiteState({
            ...activeSiteState,
            blacklisted: isHostBlacklisted(next, activeSiteState.hostname),
            readingMode: getReadingModeForHost(next, activeSiteState.hostname)
          });
        }
        renderSiteBlacklist(next);
      });

      row.append(hostSpan, removeBtn);
      listEl.appendChild(row);
    }
  }

  async function refreshTranslationCacheStats(): Promise<void> {
    const statusEl = document.getElementById('translation-cache-status');
    if (!statusEl) return;
    const res = await chrome.runtime
      .sendMessage({ type: 'GET_PAGE_TRANSLATION_CACHE_STATS' })
      .catch(() => null);
    if (res?.ok && typeof res.count === 'number') {
      const isEn = getSettings()?.uiLocale === 'en';
      statusEl.textContent = isEn
        ? `Cached translations: ${res.count}`
        : `Đã lưu trong bộ nhớ đệm: ${res.count} mục`;
    }
  }

  function populateSpeechVoiceOptions(s: ExtensionSettings): void {
    const voiceSel = document.getElementById('sel-speech-voice') as HTMLSelectElement | null;
    const hintEl = document.getElementById('speech-voice-hint');
    if (!voiceSel) return;

    const voices = listChineseVoices();
    const desired = (s.speechVoiceURI || '').trim();
    voiceSel.innerHTML = '';

    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = t('speechVoiceAuto');
    voiceSel.appendChild(autoOpt);

    for (const voice of voices) {
      const opt = document.createElement('option');
      opt.value = voice.voiceURI || voice.name;
      opt.textContent = `${voice.name} (${voice.lang})`;
      voiceSel.appendChild(opt);
    }

    if (desired && !Array.from(voiceSel.options).some((opt) => opt.value === desired)) {
      const savedOpt = document.createElement('option');
      savedOpt.value = desired;
      savedOpt.textContent = desired;
      voiceSel.appendChild(savedOpt);
    }

    voiceSel.value = desired;
    hintEl?.classList.toggle('hidden', voices.length > 0);
  }

  function syncFontSizes(current: ExtensionSettings): void {
    const en = current.uiLocale === 'en';
    const levels = en
      ? ['Very small', 'Small', 'Medium', 'Large', 'Very large']
      : ['Rất nhỏ', 'Nhỏ', 'Vừa', 'Lớn', 'Rất lớn'];
    document.documentElement.style.setProperty(
      '--seg-gloss-size',
      `${current.glossFontSize || 11}px`
    );
    for (const { row, setting, sizes } of FONT_SIZES) {
      const group = document.getElementById(`font-levels-${row}`);
      const relative = setting === 'pinyinSize' || setting === 'hanVietSize';
      const currentVal = relative ? normalizeReadingAppearance(current.readingAppearance)[setting]
        : setting === 'fontSize' ? current.youtube?.fontSize ?? 20
        : current[setting] ?? DEFAULT_SETTINGS[setting] ?? sizes[2];
      // Highlight the nearest preset without rewriting a saved custom size.
      const active = [...sizes].reduce((closest, size) =>
        Math.abs(size - currentVal) < Math.abs(closest - currentVal) ? size : closest
      );
      group?.querySelectorAll('button').forEach((button, index) => {
        const label = `${levels[index]} (${sizes[index]}${relative ? '%' : ' px'})`;
        button.title = label;
        button.setAttribute('aria-label', label);
        button.setAttribute('aria-pressed', String(sizes[index] === active));
      });
    }
  }

  function setupFontSizes(): void {
    for (const { row, setting, sizes } of FONT_SIZES) {
      const group = document.getElementById(`font-levels-${row}`)!;
      sizes.forEach((size, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'A';
        button.style.fontSize = `${12 + index * 3}px`;
        button.addEventListener('click', () => {
          const settings = getSettings();
          if (setting === 'pinyinSize' || setting === 'hanVietSize') {
            const readingAppearance = normalizeReadingAppearance({ ...settings.readingAppearance, [setting]: size });
            saveSettings({ readingAppearance }).catch(console.warn);
          } else if (setting === 'fontSize') {
            saveSettings({ youtube: { ...settings.youtube, fontSize: size } }).catch(console.warn);
          } else {
            saveSettings({ [setting]: size }).catch(console.warn);
          }
        });
        group.append(button);
      });
    }
    syncFontSizes(getSettings());
  }

  function updateKeyActivity(): void {
    document.querySelectorAll<HTMLElement>('#key-list [data-key-id]').forEach(label => {
      const state = keyActivity.get(label.dataset.keyId!);
      if (!state || (state.until && state.until <= Date.now())) {
        label.textContent = ` · ${t('keyStatusStandby')}`;
        return;
      }
      const status =
        state.status === 0 ? t('keyStatusActive')
        : state.status === 200 ? t('keyStatusLastUsed')
        : [401, 403].includes(state.status) ? t('keyStatusCheckAuth')
        : state.status === 429 ? t('keyStatusCooldown')
        : state.status === 503 ? t('keyStatusOverloaded')
        : t('keyStatusInterrupted');
      label.textContent = ` · ${status} · ${state.model}`;
    });
  }

  function formatKeyResult(state: KeyTestState | undefined): string {
    if (!state) return t('keyUntested');
    if (state.kind === 'testing') return t('keyTesting');
    if (state.kind === 'conn_failed') return t('keyConnectionFailed');
    return `${state.model} · ${state.latencyMs} ms · ${state.ok ? 'OK' : state.error}`;
  }

  async function persistKeys(keys: GeminiKey[]): Promise<boolean> {
    const status = document.getElementById('key-test-result')!;
    try {
      const next = await saveSettings({ geminiKeys: keys });
      setSettings(next);
      renderKeys(next);
      status.textContent = t('keySaved');
      return true;
    } catch {
      status.textContent = t('keyStorageError');
      const current = getSettings();
      if (current) renderKeys(current);
      return false;
    }
  }

  async function checkKey(keyId: string): Promise<void> {
    if (typeof __DEV_BUILD__ === 'boolean' ? __DEV_BUILD__ : true) {
      const settings = getSettings();
      if (!settings?.geminiKeys?.some(key => key.id === keyId && key.enabled)) return;
      if (keyResults.get(keyId)?.kind === 'testing') return;
      const model = (document.getElementById('sel-live-model') as HTMLSelectElement).value;
      if (!GEMINI_MODELS.includes(model)) return;
      keyResults.set(keyId, { kind: 'testing' });
      renderKeys(settings);
      try {
        const result = await chrome.runtime.sendMessage({ type: 'TEST_GEMINI_KEY', keyId, model });
        keyResults.set(keyId, {
          kind: 'result',
          model,
          latencyMs: result.latencyMs,
          ok: Boolean(result.ok),
          error: result.error
        });
      } catch {
        keyResults.set(keyId, { kind: 'conn_failed' });
      }
      renderKeys(getSettings());
    }
  }

  function renderKeys(current: ExtensionSettings): void {
    if (!(typeof __DEV_BUILD__ === 'boolean' ? __DEV_BUILD__ : true)) {
      return;
    }
    const list = document.getElementById('key-list')!;
    list.replaceChildren();
    const keys = current.geminiKeys ?? [];
    keys.forEach((key, index) => {
      const row = document.createElement('div');
      const name = document.createElement('input');
      name.setAttribute('aria-label', t('keyNameLabel'));
      name.value = key.name;
      const update = (fields: Partial<GeminiKey>) =>
        persistKeys(keys.map(item => item.id === key.id ? { ...item, ...fields } : item));
      name.onchange = () => update({ name: name.value.trim() || key.name });
      row.append(
        name,
        ` •••• ${t('keySaved')} · `,
        key.enabled ? formatKeyResult(keyResults.get(key.id)) : t('keyDisabled')
      );
      if (key.enabled) {
        const activity = document.createElement('span');
        activity.dataset.keyId = key.id;
        row.append(activity);
      }
      const controls = document.createElement('div');
      function button(label: string, action: () => void, disabled = false) {
        const element = document.createElement('button');
        element.className = 'btn btn-sm';
        element.type = 'button';
        element.textContent = label;
        element.disabled = disabled;
        element.onclick = action;
        controls.append(element);
      }
      const move = (offset: number) => {
        const reordered = [...keys];
        reordered.splice(index, 1);
        reordered.splice(index + offset, 0, key);
        void persistKeys(reordered);
      };
      button(t('btnTestKey'), () => checkKey(key.id), !key.enabled);
      button('↑', () => move(-1), !index);
      button('↓', () => move(1), index === keys.length - 1);
      button(
        key.enabled ? t('btnDisableKey') : t('btnEnableKey'),
        () => update({ enabled: !key.enabled })
      );
      button(t('btnRemoveKey'), () => persistKeys(keys.filter(item => item.id !== key.id)));
      row.append(controls);
      list.append(row);
    });
    updateKeyActivity();
  }

  function previewAppearance(): void {
    const settings = getSettings();
    const preview = document.querySelector<HTMLElement>('#appearance-preview')!;
    const [pinyin, chinese, hanViet, targetSample] = preview.querySelectorAll<HTMLElement>('span,strong');
    const value = (id: string) => document.querySelector<HTMLInputElement>('#' + id)!.value;
    const pref = (name: string) => document.querySelector<HTMLInputElement>(`[data-reading-pref="${name}"]`)!.value;
    preview.dataset.view = readingView;
    pinyin.hidden = !document.querySelector<HTMLInputElement>('#view-py')!.checked;
    hanViet.hidden = !document.querySelector<HTMLInputElement>('#view-hv')!.checked;
    targetSample.hidden = readingView === 'web';
    const targetLang = settings.targetLang || 'vi';
    targetSample.textContent =
      APPEARANCE_PREVIEW_TARGET[targetLang] ||
      (settings.uiLocale === 'en' ? APPEARANCE_PREVIEW_TARGET.en : APPEARANCE_PREVIEW_TARGET.vi);
    const targetLangTag = getHtmlLangTag(targetLang);
    if (targetLangTag) targetSample.setAttribute('lang', targetLangTag);
    else targetSample.removeAttribute('lang');
    const prefs = normalizeReadingAppearance(settings.readingAppearance);
    preview.style.colorScheme = value('cardTheme') === 'system' ? 'light dark' : value('cardTheme');
    preview.style.width = value('cardWidth') + 'px';
    const base = readingView === 'youtube' ? settings.youtube?.fontSize ?? 20
      : readingView === 'meet' ? settings.zhFontSize
      : readingView === 'card' ? settings.cardChineseSize ?? 18 : 18;
    preview.style.fontSize = base + 'px';
    const translationSize = readingView === 'youtube' ? Math.round(base * 0.9)
      : readingView === 'meet' ? settings.viFontSize
      : readingView === 'card' ? settings.cardVietnameseSize ?? 14 : 14;
    targetSample.style.fontSize = translationSize + 'px';
    pinyin.style.fontSize = prefs.pinyinSize + '%';
    hanViet.style.fontSize = prefs.hanVietSize + '%';
    pinyin.style.color = settings.pinyinColor || 'inherit';
    hanViet.style.color = settings.readingAppearance?.hanVietColor || 'inherit';
    chinese.style.background = `color-mix(in srgb, ${value('inp-high-color')} ${pref('highlightOpacity')}%, transparent)`;
  }

  async function renderKnownSettings(word?: string): Promise<void> {
    const list = document.getElementById('known-settings-list')!;
    try {
      const result = await chrome.runtime.sendMessage(word
        ? { type: 'KNOWN_WORD_SET', word, known: false }
        : { type: 'KNOWN_WORDS_LIST' });
      if (!result?.ok) throw new Error();
      list.textContent = result.words.length ? '' : t('knownEmpty');
      for (const entry of result.words) {
        const button = document.createElement('button');
        button.className = 'btn btn-secondary btn-xs';
        button.textContent = t('unmarkKnown') + ' · ' + entry;
        button.onclick = () => void renderKnownSettings(entry);
        list.append(button);
      }
    } catch {
      list.textContent = t('knownError');
    }
  }

  function renderView(s: ExtensionSettings): void {
    const activeSiteState = getActiveSiteState();
    for (const section of document.querySelectorAll<HTMLElement>('[data-settings-view]')) {
      section.hidden = section.dataset.settingsView !== readingView;
    }
    const py = document.querySelector<HTMLInputElement>('#view-py')!;
    const hv = document.querySelector<HTMLInputElement>('#view-hv')!;
    const prefs = s.readingAppearance;
    const mode = activeSiteState.readingMode;
    const yt = s.youtube;
    const views: Record<string, boolean[]> = {
      web: [/^(pinyin|both)/.test(mode), /^(han_viet|both)/.test(mode)],
      card: [s.cardPinyin !== false, s.cardHanViet !== false],
      panel: [!!prefs?.translatePinyin, !!prefs?.translateHanViet],
      youtube: [yt?.pinyin ?? true, !!yt?.hanViet],
      meet: [s.showPinyin, !!prefs?.captionHanViet]
    };
    [py.checked, hv.checked] = views[readingView];
    py.disabled = hv.disabled = readingView === 'web' &&
      (!activeSiteState.supported || activeSiteState.blacklisted || !activeSiteState.hostname);
    const note = document.getElementById('view-note')!;
    note.textContent = py.disabled ? t('viewDisabled') : readingView === 'web'
      ? activeSiteState.hostname : t('viewOnly');
    for (const button of document.querySelectorAll<HTMLElement>('.reading-tabs button')) {
      button.setAttribute('aria-pressed', String(button.dataset.view === readingView));
    }
    const video = { enabled: true, hideNative: true, opacity: 50, bottom: 5, fontSize: 20, lines: 1, ...yt };
    for (const field of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-yt]')) {
      const value = video[field.dataset.yt as keyof typeof video];
      if (field instanceof HTMLInputElement && field.type === 'checkbox') field.checked = Boolean(value);
      else field.value = String(value);
    }
    previewAppearance();
  }

  function setupReadingViews(): void {
    const py = document.querySelector<HTMLInputElement>('#view-py')!;
    const hv = document.querySelector<HTMLInputElement>('#view-hv')!;
    for (const button of document.querySelectorAll<HTMLButtonElement>('.reading-tabs button')) {
      button.onclick = () => {
        readingView = button.dataset.view!;
        renderView(getSettings());
      };
    }
    py.onchange = hv.onchange = async () => {
      const settings = getSettings();
      const pinyin = py.checked, hanViet = hv.checked;
      const prefs = settings.readingAppearance;
      switch (readingView) {
        case 'web': {
          const mode = pinyin ? (hanViet ? 'both' : 'pinyin') : hanViet ? 'han_viet' : 'off';
          document.querySelector<HTMLButtonElement>(`.site-mode-btn[data-reading-mode="${mode}"]`)?.click();
          return;
        }
        case 'card': await saveSettings({ cardPinyin: pinyin, cardHanViet: hanViet }); break;
        case 'panel': await saveSettings({ readingAppearance: { ...prefs, translatePinyin: pinyin, translateHanViet: hanViet } }); break;
        case 'meet': await saveSettings({ showPinyin: pinyin, readingAppearance: { ...prefs, captionHanViet: hanViet } }); break;
        case 'youtube': await saveSettings({ youtube: { ...settings.youtube, pinyin, hanViet } }); break;
      }
    };
    document.getElementById('quick-settings')!.addEventListener('change', event => {
      const field = event.target;
      if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement) || !field.dataset.yt) return;
      const settings = getSettings();
      if (!field.value || !field.checkValidity()) return renderView(settings);
      const value = field instanceof HTMLInputElement && field.type === 'checkbox' ? field.checked : Number(field.value);
      void saveSettings({ youtube: { ...settings.youtube, [field.dataset.yt]: value } });
    });
  }

  function setupSettingsSearch(): void {
    const search = document.querySelector<HTMLInputElement>('#settings-search')!;
    const groups = document.querySelectorAll<HTMLDetailsElement>('#tab-settings > details');
    const previous = new Map<HTMLDetailsElement, boolean>();
    let beforeSearch: string | undefined;
    for (const group of groups) {
      group.addEventListener('toggle', () => {
        if (!group.open || group.hasAttribute('data-basic') || search.value.trim()) return;
        for (const other of groups) if (other !== group && !other.hasAttribute('data-basic')) other.open = false;
      });
    }
    const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\p{M}]/gu, '').replaceAll('đ', 'd');
    search.oninput = () => {
      const query = fold(search.value.trim());
      // Search across views without exposing several sets of controls at once.
      if (query) beforeSearch ??= readingView;
      const matches = new Set<string>();
      if (query) {
        for (const section of document.querySelectorAll<HTMLElement>('[data-settings-view], .reading-tabs button')) {
          if (fold(section.textContent || '').includes(query)) {
            matches.add(section.dataset.settingsView ?? section.dataset.view!);
          }
        }
      }
      const view = matches.size === 1 ? [...matches][0] : beforeSearch;
      if (view && view !== readingView) {
        readingView = view;
        renderView(getSettings());
      }
      if (!query) beforeSearch = undefined;
      for (const group of groups) {
        group.hidden = !fold(group.textContent || '').includes(query);
        for (const section of [group, ...group.querySelectorAll<HTMLDetailsElement>('details')]) {
          if (!query) {
            section.open = previous.get(section) ?? section.open;
            previous.delete(section);
          } else {
            if (!previous.has(section)) previous.set(section, section.open);
            section.open = !group.hidden && fold(section.textContent || '').includes(query);
          }
        }
      }
      document.getElementById('settings-empty')!.hidden = [...groups].some(group => !group.hidden);
    };
  }

  function setupPreferenceActions(): void {
    document.getElementById('manage-history')!.onclick = () => {
      document.querySelector<HTMLButtonElement>('[data-top-tab="translate"]')!.click();
      const history = document.querySelector<HTMLDetailsElement>('#translation-history')!;
      history.open = true;
      history.querySelector('summary')!.focus();
    };
    const known = document.querySelector<HTMLDetailsElement>('#known-settings')!;
    known.ontoggle = () => {
      if (known.open) void renderKnownSettings();
    };

    document.getElementById('reset-card')!.onclick = () => {
      const { cardWidth, cardIconSize, cardChineseSize, cardVietnameseSize, cardTheme } = DEFAULT_SETTINGS;
      saveSettings({ cardWidth, cardIconSize, cardChineseSize, cardVietnameseSize, cardTheme }).catch(console.warn);
    };
    document.getElementById('reset-annotations')!.onclick = () => {
      const settings = getSettings();
      // Keep proficiency and known-word filters when restoring visual preferences.
      const readingAppearance = normalizeReadingAppearance({
        ...settings.readingAppearance, pinyinSize: 67, hanVietSize: 67,
        pinyinColor: '', hanVietColor: '', highlightOpacity: 0
      });
      saveSettings({ readingAppearance, pinyinColor: undefined, highLevelColor: DEFAULT_SETTINGS.highLevelColor }).catch(console.warn);
    };
    setupReadingViews();
    document.getElementById('tab-settings')!.oninput = event => {
      previewAppearance();
      const input = event.target;
      if (input instanceof HTMLInputElement && input.type === 'color' && input.dataset.readingPref) {
        const preview = document.querySelectorAll<HTMLElement>('#appearance-preview span');
        preview[input.id === 'inp-pinyin-color' ? 0 : 1].style.color = input.value;
      }
    };
  }

  function setupSettingsActions(): void {
    const groqKeyInp = document.getElementById('inp-groq-api-key') as HTMLInputElement | null;
    const toggleGroqKeyBtn = document.getElementById('btn-toggle-groq-key') as HTMLButtonElement | null;
    const testGroqKeyBtn = document.getElementById('btn-test-groq-key') as HTMLButtonElement | null;
    const groqTestResultEl = document.getElementById('groq-key-test-result') as HTMLDivElement | null;
    const opacityInp = document.getElementById('inp-opacity') as HTMLInputElement;
    const opacityLbl = document.getElementById('lbl-opacity') as HTMLSpanElement;
    const speechRateRng = document.getElementById('rng-speech-rate') as HTMLInputElement | null;
    const speechRateLbl = document.getElementById('lbl-speech-rate') as HTMLSpanElement | null;

    const wordGapRng = document.getElementById('rng-word-gap') as HTMLInputElement;
    const wordGapLbl = document.getElementById('lbl-word-gap') as HTMLSpanElement;

    const clauseGapRng = document.getElementById('rng-clause-gap') as HTMLInputElement;
    const clauseGapLbl = document.getElementById('lbl-clause-gap') as HTMLSpanElement;

    const minUnitsRng = document.getElementById('rng-min-units') as HTMLInputElement;
    const minUnitsNum = document.getElementById('inp-min-units') as HTMLInputElement;

    const hidePresetSel = document.getElementById('sel-hide-pinyin-preset') as HTMLSelectElement;
    const hideRng = document.getElementById('rng-hide-pinyin') as HTMLInputElement;
    const hideNum = document.getElementById('inp-hide-pinyin') as HTMLInputElement;

    const hideLookupPresetSel = document.getElementById('sel-hide-lookup-preset') as HTMLSelectElement;
    const hideLookupRng = document.getElementById('rng-hide-lookup') as HTMLInputElement;
    const hideLookupNum = document.getElementById('inp-hide-lookup') as HTMLInputElement;

    const highRng = document.getElementById('rng-high-level') as HTMLInputElement;
    const highNum = document.getElementById('inp-high-level') as HTMLInputElement;

    setupFontSizes();
    const engineSelect = document.getElementById('sel-translation-mode') as HTMLSelectElement;
    const engineStatus = document.getElementById('engine-save-status') as HTMLElement;
    if (HOSTED_AI_UNCONFIGURED) {
      engineSelect.disabled = true;
      document.querySelector<HTMLOptionElement>('#sel-page-translation-mode option[value="ai_first"]')!.disabled = true;
      document.querySelector<HTMLInputElement>('#chk-page-translation-include-study')!.disabled = true;
      document.querySelector<HTMLTextAreaElement>('#inp-page-translation-context')!.disabled = true;
      document.getElementById('hosted-unavailable')!.classList.remove('hidden');
    }
    engineSelect.addEventListener('change', async () => {
      engineStatus.classList.add('hidden');
      try {
        await setTranslationMode(engineSelect.value as TranslationEngineMode);
      } catch {
        const settings = getSettings();
        engineSelect.value =
          settings.translationMode === 'gemini_only' ? 'hybrid' : settings.translationMode;
        engineStatus.textContent = t('statusEngineSaveError');
        engineStatus.classList.remove('hidden');
      }
    });

    const pinyinColor = document.getElementById('inp-pinyin-color') as HTMLInputElement;
    const savePinyinColor = () => saveSettings({ pinyinColor: pinyinColor.value }).catch(console.warn);
    pinyinColor.addEventListener('change', savePinyinColor);

    document.getElementById('btn-reset-overlay-pos')?.addEventListener('click', async () => {
      await saveSettings({
        overlayWidth: undefined, overlayHeight: DEFAULT_OVERLAY_HEIGHT,
        overlayLeft: undefined, overlayTop: undefined
      });
      await chrome.runtime.sendMessage({ type: 'RESET_OVERLAY_POSITION' }).catch(() => {});
    });

    document.getElementById('btn-clear-translation-cache')?.addEventListener('click', async () => {
      const statusEl = document.getElementById('translation-cache-status');
      const isEn = getSettings()?.uiLocale === 'en';
      await chrome.runtime.sendMessage({ type: 'CLEAR_PAGE_TRANSLATION_CACHE' }).catch(() => {});
      if (statusEl) {
        statusEl.textContent = isEn
          ? 'Translation cache cleared (0 entries).'
          : 'Đã xoá bộ nhớ đệm dịch trang (0 mục).';
      }
    });

    document.getElementById('btn-preset-dark')?.addEventListener('click', async () => {
      await saveSettings({
        overlayBgColor: '#0f172a',
        zhColor: '#ffffff',
        pinyinColor: undefined,
        highLevelColor: '#fbbf24',
        viColor: '#cbd5e1',
        overlayOpacity: 0.88
      });
    });

    document.getElementById('btn-preset-light')?.addEventListener('click', async () => {
      await saveSettings({
        overlayBgColor: '#ffffff',
        zhColor: '#334155',
        pinyinColor: undefined,
        highLevelColor: '#d97706',
        viColor: '#0f172a',
        overlayOpacity: 0.95
      });
    });

    hidePresetSel.addEventListener('change', () => {
      if (hidePresetSel.value !== 'custom') {
        hideRng.value = hidePresetSel.value;
        hideNum.value = hidePresetSel.value;
        bindSave();
      }
    });
    hideRng.addEventListener('input', () => {
      hideNum.value = hideRng.value;
      syncPresetSelectValue(hidePresetSel, Number(hideRng.value));
      bindSave();
    });
    hideNum.addEventListener('change', () => {
      const clamped = Math.max(0, Math.min(5000, Number(hideNum.value || 0)));
      hideNum.value = String(clamped);
      hideRng.value = String(clamped);
      syncPresetSelectValue(hidePresetSel, clamped);
      bindSave();
    });

    hideLookupPresetSel.addEventListener('change', () => {
      if (hideLookupPresetSel.value !== 'custom') {
        hideLookupRng.value = hideLookupPresetSel.value;
        hideLookupNum.value = hideLookupPresetSel.value;
        bindSave();
      }
    });
    hideLookupRng.addEventListener('input', () => {
      hideLookupNum.value = hideLookupRng.value;
      syncPresetSelectValue(hideLookupPresetSel, Number(hideLookupRng.value));
      bindSave();
    });
    hideLookupNum.addEventListener('change', () => {
      const clamped = Math.max(0, Math.min(5000, Number(hideLookupNum.value || 0)));
      hideLookupNum.value = String(clamped);
      hideLookupRng.value = String(clamped);
      syncPresetSelectValue(hideLookupPresetSel, clamped);
      bindSave();
    });

    minUnitsRng.addEventListener('input', () => {
      minUnitsNum.value = minUnitsRng.value;
      bindSave();
    });
    minUnitsNum.addEventListener('change', () => {
      const clamped = Math.max(5, Math.min(80, Number(minUnitsNum.value || 12)));
      minUnitsNum.value = String(clamped);
      minUnitsRng.value = String(Math.min(60, clamped));
      bindSave();
    });

    highRng.addEventListener('input', () => {
      highNum.value = highRng.value;
      bindSave();
    });
    highNum.addEventListener('change', () => {
      const clamped = Math.max(0, Math.min(5000, Number(highNum.value || 0)));
      highNum.value = String(clamped);
      highRng.value = String(clamped);
      bindSave();
    });

    if (typeof __DEV_BUILD__ !== 'boolean' || __DEV_BUILD__) {
      const apiKeyInp = document.getElementById('inp-api-key') as HTMLInputElement;
      const toggleKeyBtn = document.getElementById('btn-toggle-key') as HTMLButtonElement;
      const testKeyBtn = document.getElementById('btn-test-key') as HTMLButtonElement;
      const testResultEl = document.getElementById('key-test-result') as HTMLDivElement;

      toggleKeyBtn.addEventListener('click', () => {
        const isPwd = apiKeyInp.type === 'password';
        apiKeyInp.type = isPwd ? 'text' : 'password';
        toggleKeyBtn.textContent = isPwd ? t('btnHideKey') : t('btnShowKey');
      });

      document.getElementById('btn-save-key')!.onclick = async () => {
        const apiKey = apiKeyInp.value.trim();
        const keys = getSettings()?.geminiKeys ?? [];
        if (!apiKey || keys.some(key => key.apiKey === apiKey)) {
          testResultEl.textContent = t('keyEnterNew');
          return;
        }
        if (await persistKeys([...keys, {
          id: crypto.randomUUID(), name: `Key ${keys.length + 1}`, apiKey, enabled: true
        }])) {
          apiKeyInp.value = '';
          apiKeyInp.type = 'password';
          toggleKeyBtn.textContent = t('btnShowKey');
        }
      };

      testKeyBtn.onclick = async () => {
        testKeyBtn.disabled = true;
        try {
          for (const key of getSettings()?.geminiKeys ?? []) {
            if (key.enabled) await checkKey(key.id);
          }
        } finally {
          testKeyBtn.disabled = false;
        }
      };
    }

    if ((typeof __DEV_BUILD__ !== 'boolean' || __DEV_BUILD__) && groqKeyInp && toggleGroqKeyBtn && testGroqKeyBtn && groqTestResultEl) {
      toggleGroqKeyBtn.addEventListener('click', () => {
        const isPwd = groqKeyInp.type === 'password';
        groqKeyInp.type = isPwd ? 'text' : 'password';
        toggleGroqKeyBtn.textContent = isPwd ? t('btnHideKey') : t('btnShowKey');
      });

      testGroqKeyBtn.addEventListener('click', async () => {
        const settings = getSettings();
        const isEn = settings?.uiLocale === 'en';
        const key = groqKeyInp.value.trim() || settings?.groqApiKey;
        if (!key) {
          groqTestResultEl.textContent = isEn
            ? 'Please enter a Groq API Key first'
            : 'Hãy nhập Groq API Key trước';
          return;
        }

        testGroqKeyBtn.disabled = true;
        groqTestResultEl.textContent = isEn ? 'Testing...' : 'Đang kiểm tra...';
        try {
          const { testGroqApiKey } = await import('../shared/groq-whisper');
          const res = await testGroqApiKey(key);
          groqTestResultEl.textContent = res.ok ? 'OK' : t('groqCheckError');
        } catch {
          groqTestResultEl.textContent = t('groqStorageCheckError');
        } finally {
          testGroqKeyBtn.disabled = false;
        }
      });
    }

    const bindSave = () => {
      const settings = getSettings();
      const srcSelect = document.getElementById('sel-source-lang') as HTMLSelectElement;
      const tgtSelect = document.getElementById('sel-target-lang') as HTMLSelectElement;
      const pair = resolveTranslationPair(
        srcSelect.value,
        tgtSelect.value,
        settings?.sourceLang || 'zh-TW',
        settings?.targetLang || 'vi'
      );
      if (srcSelect.value !== pair.sourceLang) srcSelect.value = pair.sourceLang;
      if (tgtSelect.value !== pair.targetLang) tgtSelect.value = pair.targetLang;
      const srcLang = pair.sourceLang;
      const isChineseOrAuto = srcLang.startsWith('zh') || srcLang === 'auto';
      chineseSettingsGroupEl.classList.toggle('hidden', !isChineseOrAuto);
      rowShowInlineGlossEl?.classList.toggle('hidden', !isChineseOrAuto);

      const enableLvlColor = (document.getElementById('chk-enable-level-color') as HTMLInputElement)
        .checked;
      document
        .getElementById('high-level-threshold-wrap')
        ?.classList.toggle('hidden', !enableLvlColor);
      document
        .getElementById('row-high-color')
        ?.classList.toggle('hidden', !isChineseOrAuto || !enableLvlColor);

      const opVal = Number(opacityInp.value || 0.88);
      opacityLbl.textContent = `${Math.round(opVal * 100)}%`;

      const rawSpeechRate = Number(speechRateRng?.value || 1);
      const speechRateVal = Number.isFinite(rawSpeechRate)
        ? Math.min(2, Math.max(0.5, rawSpeechRate))
        : 1.0;
      if (speechRateLbl) {
        speechRateLbl.textContent = formatSpeechRateLabel(speechRateVal);
      }

      const gapVal = Number(wordGapRng.value ?? 11);
      wordGapLbl.textContent = String(gapVal);

      const clauseGapVal = Number(clauseGapRng.value ?? 22);
      clauseGapLbl.textContent = String(clauseGapVal);

      const minUnitsVal = Math.max(5, Math.min(80, Number(minUnitsNum.value ?? 12)));
      const sentencesPerBlockVal = Number(
        (document.getElementById('sel-sentences-per-block') as HTMLSelectElement).value || 2
      );

      const wordLookupMode = (document.getElementById('sel-word-lookup') as HTMLSelectElement)
        .value as WordLookupMode;
      const showSentenceTranslation =
        (document.getElementById('chk-show-sentence-trans') as HTMLInputElement | null)?.checked ?? true;
      const showInlineGloss =
        (document.getElementById('chk-show-inline-gloss') as HTMLInputElement | null)?.checked ?? true;
      document
        .getElementById('hide-lookup-threshold-block')
        ?.classList.toggle('hidden', !showInlineGloss);
      document
        .getElementById('row-gloss-font-size')
        ?.classList.toggle('hidden', !isChineseOrAuto || !showInlineGloss);

      const next: Partial<ExtensionSettings> = {
        sourceLang: srcLang,
        targetLang: pair.targetLang,
        liveModel: (document.getElementById('sel-live-model') as HTMLSelectElement)?.value || settings!.liveModel,
        fallbackLiveModel: (document.getElementById('sel-fallback-model') as HTMLSelectElement)?.value || settings!.fallbackLiveModel,
        meetingContext: (document.getElementById('inp-meeting-context') as HTMLInputElement)?.value ?? settings!.meetingContext,
        hideNativeCaptions: (document.getElementById('chk-hide-native') as HTMLInputElement).checked,
        showFloatingBox: (document.getElementById('chk-show-floating') as HTMLInputElement).checked,
        showSentenceTranslation,
        showInlineGloss,
        wordLookupMode,
        pinyinPosition: (document.getElementById('sel-pinyin-pos') as HTMLSelectElement)
          .value as PinyinPosition,
        wordSpacing: gapVal > 0,
        wordGapPx: gapVal,
        clauseGapPx: clauseGapVal,
        sentencesPerBlock: sentencesPerBlockVal,
        minBlockUnits: minUnitsVal,
        hidePinyinThreshold: Number(hideNum.value || 0),
        hideLookupThreshold: Number(hideLookupNum.value || 0),
        enableLevelColor: enableLvlColor,
        highLevelThreshold: Number(highNum.value || 600),
        showSpeakerInOverlay: (document.getElementById('chk-show-speaker') as HTMLInputElement)
          .checked,
        zhColor: (document.getElementById('inp-zh-color') as HTMLInputElement).value,
        highLevelColor: (document.getElementById('inp-high-color') as HTMLInputElement).value,
        viColor: (document.getElementById('inp-vi-color') as HTMLInputElement).value,
        overlayBgColor: (document.getElementById('inp-bg-color') as HTMLInputElement).value,
        overlayOpacity: opVal,
        overlayHeight: Number(
          (document.getElementById('inp-box-height') as HTMLInputElement).value || DEFAULT_OVERLAY_HEIGHT
        ),
        pageTranslationCacheEnabled: Boolean(
          (document.getElementById('chk-page-translation-cache') as HTMLInputElement | null)?.checked
        ),
        webLearningEnabled:
          (document.getElementById('chk-web-learning-enabled') as HTMLInputElement | null)?.checked ??
          true,
        sentenceShortcut: (document.querySelector<HTMLSelectElement>('#sentence-shortcut')?.value ??
          'alt_shift') as ExtensionSettings['sentenceShortcut'],
        webHoverLookupEnabled:
          (document.getElementById('chk-web-hover-lookup') as HTMLInputElement | null)?.checked ??
          true,
        webSelectionLookupEnabled:
          (document.getElementById('chk-web-selection-lookup') as HTMLInputElement | null)?.checked ??
          true,
        vocabCaptureSourceUrl: Boolean(
          (document.getElementById('chk-settings-vocab-capture-url') as HTMLInputElement | null)
            ?.checked
        ),
        speechLang: ((document.getElementById('sel-speech-lang') as HTMLSelectElement | null)
          ?.value === 'zh-CN'
          ? 'zh-CN'
          : 'zh-TW') as SpeechLang,
        speechVoiceURI:
          (document.getElementById('sel-speech-voice') as HTMLSelectElement | null)?.value || '',
        speechRate: speechRateVal
      };
      saveSettings(next).catch(() => {});
    };

    document.getElementById('tab-settings')?.addEventListener('change', event => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !input.dataset.readingPref ||
          input.id === 'inp-pinyin-color') return;
      const settings = getSettings();
      const value = input.type === 'checkbox' ? input.checked
        : ['number', 'range'].includes(input.type) ? input.valueAsNumber : input.value;
      const readingAppearance = normalizeReadingAppearance({
        ...settings.readingAppearance, [input.dataset.readingPref]: value
      });
      const updated = { ...settings, readingAppearance };
      setSettings(updated);
      renderReadingAppearance(updated);
      saveSettings({ readingAppearance }).catch(console.warn);
    });

    if ((typeof __DEV_BUILD__ !== 'boolean' || __DEV_BUILD__) && groqKeyInp && toggleGroqKeyBtn && groqTestResultEl) {
      document.getElementById('remove-groq')!.onclick = () => {
        groqKeyInp.value = '';
        groqKeyInp.dispatchEvent(new Event('change'));
      };
      groqKeyInp.onchange = async () => {
        try {
          const groqApiKey = groqKeyInp.value.trim();
          await saveSettings({ groqApiKey });
          groqKeyInp.value = '';
          groqKeyInp.type = 'password';
          toggleGroqKeyBtn.textContent = t('btnShowKey');
          groqTestResultEl.textContent = groqApiKey ? t('keySaved') : t('keyRemoved');
        } catch {
          groqTestResultEl.textContent = t('groqStorageError');
        }
      };
    }
    for (const id of ['cardWidth', 'cardIconSize']) {
      const input = document.querySelector<HTMLInputElement>('#' + id);
      input?.addEventListener('change', () => {
        const size = Math.min(Number(input.max), Math.max(Number(input.min), input.valueAsNumber || Number(input.defaultValue)));
        input.value = String(size);
        saveSettings({ [id]: size }).catch(console.warn);
      });
    }
    const theme = document.querySelector<HTMLSelectElement>('#cardTheme');
    theme?.addEventListener('change', () => {
      saveSettings({ cardTheme: theme.value as ExtensionSettings['cardTheme'] }).catch(console.warn);
    });

    const mode = document.querySelector<HTMLSelectElement>('#sel-page-translation-mode')!;
    const consent = document.querySelector<HTMLInputElement>('#page-online-consent')!;
    const captions = document.querySelector<HTMLInputElement>('#caption-online-consent')!;
    const hosted = document.querySelector<HTMLInputElement>('#page-hosted-consent')!;
    const error = document.getElementById('consent-save-error')!;
    async function persistPrivacy(change: Partial<ExtensionSettings>): Promise<void> {
      // Serialize edits so a rejected write cannot roll back a later choice.
      const controls = [captions, consent, hosted, mode];
      for (const control of controls) control.disabled = true;
      let saved: ExtensionSettings;
      try {
        saved = await saveSettings(change);
        error.classList.add('hidden');
      } catch {
        saved = await readSavedSettings().catch(() => getSettings());
        error.textContent = t('consentSaveError');
        error.classList.remove('hidden');
      }
      mode.disabled = false;
      renderPrivacy(saved);
    }
    captions.onchange = () => void persistPrivacy({ captionOnlineConsent: captions.checked });
    hosted.onchange = () => void persistPrivacy({ pageHostedConsent: hosted.checked });
    consent.onchange = () => void persistPrivacy({ pageOnlineConsent: consent.checked });
    mode.onchange = () => {
      const local = mode.value === 'local_only';
      if (local) captions.checked = hosted.checked = consent.checked = false;
      updateConsentWarning();
      void persistPrivacy({
        pageTranslationMode: mode.value as ExtensionSettings['pageTranslationMode'],
        ...(local ? { pageOnlineConsent: false, pageHostedConsent: false, captionOnlineConsent: false } : {})
      });
    };
    const includeStudyChk = document.getElementById(
      'chk-page-translation-include-study'
    ) as HTMLInputElement | null;
    includeStudyChk?.addEventListener('change', () => {
      saveSettings({ pageTranslationIncludeStudy: includeStudyChk.checked }).catch(console.warn);
    });
    const pageContextInp = document.getElementById(
      'inp-page-translation-context'
    ) as HTMLTextAreaElement | null;
    pageContextInp?.addEventListener('input', () => updatePageContextCounter());
    pageContextInp?.addEventListener('change', () => {
      const trimmed = truncatePageContext(pageContextInp.value);
      if (trimmed !== pageContextInp.value) pageContextInp.value = trimmed;
      updatePageContextCounter();
      saveSettings({ pageTranslationContext: trimmed }).catch(console.warn);
    });
    const siteOnly = document.querySelector<HTMLInputElement>('#local-only-site')!;
    siteOnly.onchange = () => {
      const host = getActiveSiteState().hostname;
      if (!host) return;
      const sites = new Set(getSettings().localOnlySites);
      if (siteOnly.checked) sites.add(host);
      else sites.delete(host);
      saveSettings({ localOnlySites: [...sites] }).catch(console.warn);
    };

    const controlIds = [
      'sel-source-lang',
      'sel-target-lang',
      'sel-live-model',
      'sel-fallback-model',
      'inp-meeting-context',
      'chk-hide-native',
      'chk-show-floating',
      'chk-show-speaker',
      'sel-sentences-per-block',
      'rng-min-units',
      'rng-clause-gap',
      'chk-show-sentence-trans',
      'chk-show-inline-gloss',
      'sel-word-lookup',
      'sel-pinyin-pos',
      'rng-word-gap',
      'chk-enable-level-color',
      'inp-zh-color',
      'inp-high-color',
      'inp-vi-color',
      'inp-bg-color',
      'inp-opacity',
      'inp-box-height',
      'chk-page-translation-cache',
      'chk-web-learning-enabled',
      'sentence-shortcut',
      'chk-web-hover-lookup',
      'chk-web-selection-lookup',
      'chk-settings-vocab-capture-url',
      'sel-speech-lang',
      'sel-speech-voice',
      'rng-speech-rate'
    ];

    controlIds.forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener('change', bindSave);
      if (el instanceof HTMLInputElement && (el.type === 'color' || el.type === 'range')) {
        el.addEventListener('input', bindSave);
      }
    });

    if (typeof window !== 'undefined' && window.speechSynthesis?.addEventListener) {
      window.speechSynthesis.addEventListener('voiceschanged', () => {
        const settings = getSettings();
        if (settings) populateSpeechVoiceOptions(settings);
      });
    }

    const blacklistInp = document.getElementById('inp-blacklist-host') as HTMLInputElement | null;
    const blacklistAddBtn = document.getElementById('btn-add-blacklist');
    const blacklistStatusEl = document.getElementById('blacklist-status');

    const addBlacklistHost = async () => {
      const raw = blacklistInp?.value || '';
      const host = normalizeSiteHostname(raw);
      if (!host) {
        if (blacklistStatusEl) {
          blacklistStatusEl.textContent = t('blacklistInvalid');
          blacklistStatusEl.classList.remove('hidden');
        }
        return;
      }
      blacklistStatusEl?.classList.add('hidden');
      if (blacklistInp) blacklistInp.value = '';
      const next = await setSiteBlacklist(host, true);
      setSettings(next);
      const activeSiteState = getActiveSiteState();
      if (activeSiteState.supported && activeSiteState.hostname) {
        setActiveSiteState({
          ...activeSiteState,
          blacklisted: isHostBlacklisted(next, activeSiteState.hostname),
          readingMode: getReadingModeForHost(next, activeSiteState.hostname)
        });
      }
      renderSiteBlacklist(next);
    };

    blacklistAddBtn?.addEventListener('click', () => {
      addBlacklistHost().catch(() => {});
    });
    blacklistInp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addBlacklistHost().catch(() => {});
      }
    });

    document.getElementById('btn-reset-all-reading-modes')?.addEventListener('click', () => {
      saveSettings({ siteReadingModes: {} })
        .then((next) => {
          setSettings(next);
          const activeSiteState = getActiveSiteState();
          if (activeSiteState.supported && activeSiteState.hostname) {
            setActiveSiteState({
              ...activeSiteState,
              readingMode: getReadingModeForHost(next, activeSiteState.hostname)
            });
          }
          renderSiteReadingModes(next);
        })
        .catch(() => {});
    });
  }

  function populate(s: ExtensionSettings): void {
    const devBuild = typeof __DEV_BUILD__ !== 'boolean' || __DEV_BUILD__;
    if (devBuild) {
      const modelPool = GEMINI_MODELS;
      document.getElementById('model-warning')!.textContent =
        !modelPool.includes(s.liveModel) ||
        (s.fallbackLiveModel !== 'none' && !modelPool.includes(s.fallbackLiveModel))
          ? t('modelWarningUnsupported') : '';

      syncModelSelectOptions(
        document.getElementById('sel-live-model') as HTMLSelectElement,
        modelPool,
        s.liveModel || 'gemini-3.1-flash-lite'
      );
      syncModelSelectOptions(
        document.getElementById('sel-fallback-model') as HTMLSelectElement,
        modelPool,
        s.fallbackLiveModel || 'gemini-3.1-flash-lite',
        {
          value: 'none',
          label: s.uiLocale === 'en' ? 'Google Translate only' : 'Chỉ Google Translate'
        }
      );
    }

    const srcLang = s.sourceLang || 'zh-TW';
    (document.getElementById('sel-source-lang') as HTMLSelectElement).value = srcLang;
    (document.getElementById('sel-target-lang') as HTMLSelectElement).value = s.targetLang || 'vi';

    const isChineseOrAuto = srcLang.startsWith('zh') || srcLang === 'auto';
    chineseSettingsGroupEl.classList.toggle('hidden', !isChineseOrAuto);
    rowShowInlineGlossEl?.classList.toggle('hidden', !isChineseOrAuto);

    renderKeys(s);
    renderPrivacy(s);
    const includeStudyChk = document.getElementById(
      'chk-page-translation-include-study'
    ) as HTMLInputElement | null;
    if (includeStudyChk) includeStudyChk.checked = s.pageTranslationIncludeStudy !== false;
    const pageContextInp = document.getElementById(
      'inp-page-translation-context'
    ) as HTMLTextAreaElement | null;
    if (pageContextInp) {
      pageContextInp.value = truncatePageContext(s.pageTranslationContext || '');
      updatePageContextCounter(s.uiLocale);
    }
    const cacheChk = document.getElementById('chk-page-translation-cache') as HTMLInputElement | null;
    if (cacheChk) cacheChk.checked = Boolean(s.pageTranslationCacheEnabled);
    const webLearningChk = document.getElementById(
      'chk-web-learning-enabled'
    ) as HTMLInputElement | null;
    renderReadingAppearance(s);
    if (webLearningChk) webLearningChk.checked = s.webLearningEnabled !== false;
    const sentenceShortcut = document.querySelector<HTMLSelectElement>('#sentence-shortcut');
    if (sentenceShortcut) sentenceShortcut.value = s.sentenceShortcut ?? 'alt_shift';
    const webHoverChk = document.getElementById('chk-web-hover-lookup') as HTMLInputElement | null;
    if (webHoverChk) webHoverChk.checked = s.webHoverLookupEnabled !== false;
    const cardWidth = document.querySelector<HTMLInputElement | HTMLSelectElement>('#cardWidth');
    if (cardWidth) cardWidth.value = String(s.cardWidth ?? 390);
    const cardIconSize = document.querySelector<HTMLInputElement | HTMLSelectElement>('#cardIconSize');
    if (cardIconSize) cardIconSize.value = String(s.cardIconSize ?? 34);
    const cardTheme = document.querySelector<HTMLInputElement | HTMLSelectElement>('#cardTheme');
    if (cardTheme) cardTheme.value = String(s.cardTheme ?? 'system');
    const webSelChk = document.getElementById('chk-web-selection-lookup') as HTMLInputElement | null;
    if (webSelChk) webSelChk.checked = s.webSelectionLookupEnabled !== false;
    const settingsUrlChk = document.getElementById(
      'chk-settings-vocab-capture-url'
    ) as HTMLInputElement | null;
    if (settingsUrlChk) settingsUrlChk.checked = Boolean(s.vocabCaptureSourceUrl);
    renderSiteReadingModes(s);
    renderSiteBlacklist(s);

    const speechLangSel = document.getElementById('sel-speech-lang') as HTMLSelectElement | null;
    if (speechLangSel) speechLangSel.value = s.speechLang === 'zh-CN' ? 'zh-CN' : 'zh-TW';
    populateSpeechVoiceOptions(s);
    const speechRate = typeof s.speechRate === 'number' && Number.isFinite(s.speechRate)
      ? Math.min(2, Math.max(0.5, s.speechRate))
      : 1.0;
    const speechRateRng = document.getElementById('rng-speech-rate') as HTMLInputElement | null;
    const speechRateLbl = document.getElementById('lbl-speech-rate');
    if (speechRateRng) speechRateRng.value = String(speechRate);
    if (speechRateLbl) speechRateLbl.textContent = formatSpeechRateLabel(speechRate);
    const groqKeyInput = document.getElementById('inp-groq-api-key') as HTMLInputElement | null;
    if (groqKeyInput) {
      groqKeyInput.placeholder = s.groqApiKey
        ? t('groqPlaceholderSaved')
        : t('groqPlaceholderEmpty');
    }
    (document.getElementById('sel-translation-mode') as HTMLSelectElement).value =
      HOSTED_AI_UNCONFIGURED ? 'google_free' : s.translationMode === 'gemini_only' ? 'hybrid' : s.translationMode;
    if (devBuild) {
      geminiGroupEl.classList.remove('hidden');
      advancedAiGroupEl.classList.remove('hidden');
    }

    const contextInput = document.querySelector<HTMLInputElement>('#inp-meeting-context');
    if (contextInput) contextInput.value = s.meetingContext || '';
    (document.getElementById('chk-hide-native') as HTMLInputElement).checked = s.hideNativeCaptions;
    (document.getElementById('chk-show-floating') as HTMLInputElement).checked = s.showFloatingBox;
    (document.getElementById('chk-show-speaker') as HTMLInputElement).checked =
      Boolean(s.showSpeakerInOverlay);

    const chkSentenceTrans = document.getElementById('chk-show-sentence-trans') as HTMLInputElement | null;
    if (chkSentenceTrans) chkSentenceTrans.checked = s.showSentenceTranslation !== false;
    const chkInlineGloss = document.getElementById('chk-show-inline-gloss') as HTMLInputElement | null;
    if (chkInlineGloss) chkInlineGloss.checked = s.showInlineGloss !== false;
    (document.getElementById('sel-word-lookup') as HTMLSelectElement).value = s.wordLookupMode;
    (document.getElementById('sel-pinyin-pos') as HTMLSelectElement).value =
      s.pinyinPosition || 'above';

    const gapPx = s.wordGapPx ?? 11;
    (document.getElementById('rng-word-gap') as HTMLInputElement).value = String(gapPx);
    (document.getElementById('lbl-word-gap') as HTMLSpanElement).textContent = String(gapPx);

    const clauseGap = s.clauseGapPx ?? 22;
    (document.getElementById('rng-clause-gap') as HTMLInputElement).value = String(clauseGap);
    (document.getElementById('lbl-clause-gap') as HTMLSpanElement).textContent = String(clauseGap);

    const minUnits = s.minBlockUnits ?? 12;
    (document.getElementById('rng-min-units') as HTMLInputElement).value = String(
      Math.min(60, minUnits)
    );
    (document.getElementById('inp-min-units') as HTMLInputElement).value = String(minUnits);

    (document.getElementById('sel-sentences-per-block') as HTMLSelectElement).value = String(
      s.sentencesPerBlock ?? 2
    );

    const hideVal = s.hidePinyinThreshold ?? 150;
    (document.getElementById('rng-hide-pinyin') as HTMLInputElement).value = String(hideVal);
    (document.getElementById('inp-hide-pinyin') as HTMLInputElement).value = String(hideVal);
    syncPresetSelectValue(
      document.getElementById('sel-hide-pinyin-preset') as HTMLSelectElement,
      hideVal
    );

    const hideLookupVal = s.hideLookupThreshold ?? 150;
    (document.getElementById('rng-hide-lookup') as HTMLInputElement).value = String(hideLookupVal);
    (document.getElementById('inp-hide-lookup') as HTMLInputElement).value = String(hideLookupVal);
    syncPresetSelectValue(
      document.getElementById('sel-hide-lookup-preset') as HTMLSelectElement,
      hideLookupVal
    );
    document
      .getElementById('hide-lookup-threshold-block')
      ?.classList.toggle('hidden', s.showInlineGloss === false);
    document
      .getElementById('row-gloss-font-size')
      ?.classList.toggle('hidden', !isChineseOrAuto || s.showInlineGloss === false);

    const enableLvlColor = s.enableLevelColor !== false;
    (document.getElementById('chk-enable-level-color') as HTMLInputElement).checked = enableLvlColor;
    document.getElementById('high-level-threshold-wrap')?.classList.toggle('hidden', !enableLvlColor);
    document
      .getElementById('row-high-color')
      ?.classList.toggle('hidden', !isChineseOrAuto || !enableLvlColor);

    const highVal = s.highLevelThreshold ?? 600;
    (document.getElementById('rng-high-level') as HTMLInputElement).value = String(highVal);
    (document.getElementById('inp-high-level') as HTMLInputElement).value = String(highVal);

    syncFontSizes(s);
    (document.getElementById('inp-pinyin-color') as HTMLInputElement).value =
      s.pinyinColor || s.zhColor;
    (document.getElementById('inp-zh-color') as HTMLInputElement).value = s.zhColor || '#ffffff';
    (document.getElementById('inp-high-color') as HTMLInputElement).value =
      s.highLevelColor || '#fbbf24';
    (document.getElementById('inp-vi-color') as HTMLInputElement).value = s.viColor || '#cbd5e1';
    (document.getElementById('inp-bg-color') as HTMLInputElement).value =
      s.overlayBgColor || '#0f172a';

    renderView(s);
    const op = s.overlayOpacity ?? 0.88;
    (document.getElementById('inp-opacity') as HTMLInputElement).value = String(op);
    (document.getElementById('lbl-opacity') as HTMLSpanElement).textContent = `${Math.round(
      op * 100
    )}%`;
    (document.getElementById('inp-box-height') as HTMLInputElement).value = String(
      s.overlayHeight || DEFAULT_OVERLAY_HEIGHT
    );

    savedNotebookGroupEl.classList.remove('hidden');
    (document.getElementById('inp-default-notebook-url') as HTMLInputElement).value =
      s.defaultNotebookUrl || '';
    document
      .getElementById('default-nb-guide')
      ?.classList.toggle('hidden', isValidNotebookLMUrl(s.defaultNotebookUrl || ''));
    (document.getElementById('chk-export-translation') as HTMLInputElement).checked =
      s.exportIncludeTranslation !== false;
    (document.getElementById('chk-export-pinyin') as HTMLInputElement).checked = Boolean(
      s.exportIncludePinyin
    );

    const savedSel = document.getElementById('sel-saved-notebooks') as HTMLSelectElement;
    const notebooks = sortNotebooksForPicker(s.savedNotebooks || [], s.uiLocale);
    const isEn = s.uiLocale === 'en';
    savedSel.innerHTML = '';
    const placeholderOpt = document.createElement('option');
    placeholderOpt.value = '';
    placeholderOpt.textContent =
      notebooks.length > 0
        ? isEn
          ? '-- Select one of your Notebooks --'
          : '-- Chọn một Notebook của bạn --'
        : isEn
        ? '-- Open notebook.google.com once to auto-list --'
        : '-- Mở notebook.google.com 1 lần để tự lấy danh sách --';
    savedSel.appendChild(placeholderOpt);

    for (const nb of notebooks) {
      const opt = document.createElement('option');
      opt.value = nb.url;
      opt.textContent = nb.title;
      savedSel.appendChild(opt);
    }
    savedSel.value = notebooks.some((nb) => nb.url === s.defaultNotebookUrl)
      ? s.defaultNotebookUrl
      : '';
  }

  const unsubActiveSite = store.subscribeActiveSite(() => {
    if (readingView === 'web') renderView(getSettings());
  });
  const unsubSiteModes = store.subscribeSettings((next, prev) => {
    if (next.siteReadingModes !== prev.siteReadingModes) {
      renderSiteReadingModes(next);
    }
  });

  const handleKeyStatus = (msg: Extract<RuntimeMessage, { type: 'AI_KEY_STATUS' }>): void => {
    for (const [id, state] of keyActivity) {
      if (!state.until) keyActivity.delete(id);
    }
    keyActivity.set(msg.keyId, msg);
    updateKeyActivity();
    if (msg.until) setTimeout(updateKeyActivity, Math.max(0, msg.until - Date.now()));
  };

  const focusTranslationModeSetting = (): void => {
    const search = document.querySelector<HTMLInputElement>('#settings-search');
    if (search) {
      search.value = '';
      search.dispatchEvent(new Event('input'));
    }
    const mode = document.getElementById('sel-page-translation-mode');
    const details =
      (document.getElementById('translation-settings') as HTMLDetailsElement | null) ||
      mode?.closest('details');
    if (details) {
      details.open = true;
      details.scrollIntoView?.({ block: 'start' });
    }
    mode?.focus();
  };

  const focusAiSettings = (): void => {
    const details = document.getElementById('ai-settings') as HTMLDetailsElement | null;
    if (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) {
      if (details) {
        details.open = false;
        details.hidden = true;
      }
      return;
    }
    const search = document.querySelector<HTMLInputElement>('#settings-search');
    if (search) {
      search.value = '';
      search.dispatchEvent(new Event('input'));
    }
    if (details) {
      details.open = true;
      details.scrollIntoView?.({ block: 'start' });
    }
    const target =
      (document.getElementById('inp-api-key') as HTMLElement | null) ||
      document.querySelector<HTMLElement>('#key-list button');
    requestAnimationFrame(() => {
      if (target?.isConnected && !target.closest('[hidden]')) target.focus();
    });
  };

  const renderSiteAccessSettings = async (): Promise<void> => {
    const statusEl = document.getElementById('site-access-status');
    const grantAllBtn = document.getElementById('btn-settings-grant-all-sites') as HTMLButtonElement | null;
    const revokeAllBtn = document.getElementById('btn-settings-revoke-all-sites') as HTMLButtonElement | null;
    const listEl = document.getElementById('granted-sites-list');
    if (!statusEl || !listEl) return;

    const summary = await defaultSitePermissions.listGrantedSites();
    if (summary.allSites) {
      statusEl.textContent = t('siteAccessAllGranted');
      grantAllBtn?.classList.add('hidden');
      revokeAllBtn?.classList.remove('hidden');
    } else if (summary.origins.length > 0) {
      statusEl.textContent = t('siteAccessCustomCount');
      grantAllBtn?.classList.remove('hidden');
      revokeAllBtn?.classList.add('hidden');
    } else {
      statusEl.textContent = t('siteAccessNone');
      grantAllBtn?.classList.remove('hidden');
      revokeAllBtn?.classList.add('hidden');
    }

    listEl.innerHTML = '';
    for (const origin of summary.origins) {
      const row = document.createElement('div');
      row.className = 'granted-site-row';
      const label = document.createElement('span');
      label.textContent = formatOriginHost(origin);
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-xs';
      removeBtn.textContent = t('btnRevokeSite');
      removeBtn.addEventListener('click', async () => {
        await defaultSitePermissions.revokeSiteAccess(origin);
        await renderSiteAccessSettings();
      });
      row.append(label, removeBtn);
      listEl.appendChild(row);
    }
  };

  const handlePermissionChange = (): void => {
    if (store.getActiveTab() === 'settings') {
      void renderSiteAccessSettings();
    }
  };

  return {
    id: 'settings',
    setup() {
      setupSettingsSearch();
      setupPreferenceActions();
      setupSettingsActions();
      document.getElementById('btn-settings-grant-all-sites')?.addEventListener('click', async () => {
        const state = store.getActiveSiteState();
        await defaultSitePermissions.requestAllSitesAccess(state.tabId ?? undefined);
        await renderSiteAccessSettings();
      });
      document.getElementById('btn-settings-revoke-all-sites')?.addEventListener('click', async () => {
        await defaultSitePermissions.revokeAllSitesAccess();
        await renderSiteAccessSettings();
      });
      if (typeof chrome !== 'undefined' && chrome.permissions) {
        chrome.permissions.onAdded?.addListener(handlePermissionChange);
        chrome.permissions.onRemoved?.addListener(handlePermissionChange);
      }
    },
    onActivate() {
      refreshTranslationCacheStats().catch(() => {});
      void renderSiteAccessSettings();
    },
    onSettingsChanged(next) {
      populate(next);
      renderLivePreview();
    },
    onLocaleChanged() {
      if (document.querySelector<HTMLDetailsElement>('#known-settings')?.open) {
        void renderKnownSettings();
      }
      if (document.getElementById('translation-cache-status') && store.getActiveTab() === 'settings') {
        refreshTranslationCacheStats().catch(() => {});
      }
      const current = getSettings();
      if (typeof __DEV_BUILD__ !== 'boolean' || __DEV_BUILD__) {
        const apiKeyInp = document.getElementById('inp-api-key') as HTMLInputElement | null;
        const toggleKeyBtn = document.getElementById('btn-toggle-key');
        if (apiKeyInp && toggleKeyBtn) {
          toggleKeyBtn.textContent = apiKeyInp.type === 'text' ? t('btnHideKey') : t('btnShowKey');
        }
        const groqKeyInp = document.getElementById('inp-groq-api-key') as HTMLInputElement | null;
        const toggleGroqBtn = document.getElementById('btn-toggle-groq-key');
        if (groqKeyInp && toggleGroqBtn) {
          toggleGroqBtn.textContent = groqKeyInp.type === 'text' ? t('btnHideKey') : t('btnShowKey');
        }
      }
      populateSpeechVoiceOptions(current);
      renderSiteReadingModes(current);
      renderSiteBlacklist(current);
      void renderSiteAccessSettings();
    },
    onMessage(msg) {
      if (msg.type === 'AI_KEY_STATUS') {
        handleKeyStatus(msg);
        return false;
      }
      if (msg.type === 'SETTINGS_FOCUS_REQUESTED') {
        if (msg.section === 'page_translation' || msg.section === 'ai') {
          store.setActiveTab('settings');
          if (msg.section === 'ai') focusAiSettings();
          else focusTranslationModeSetting();
        }
        return false;
      }
      return false;
    },
    dispose() {
      unsubActiveSite();
      unsubSiteModes();
      if (typeof chrome !== 'undefined' && chrome.permissions) {
        (chrome.permissions.onAdded as { removeListener?: (cb: () => void) => void } | undefined)?.removeListener?.(handlePermissionChange);
        (chrome.permissions.onRemoved as { removeListener?: (cb: () => void) => void } | undefined)?.removeListener?.(handlePermissionChange);
      }
    },
    populate,
    renderLivePreview,
    refreshTranslationCacheStats,
    handleKeyStatus,
    renderView,
    renderSiteReadingModes,
    renderSiteBlacklist,
    populateSpeechVoiceOptions,
    renderKnownSettings,
    getReadingView: () => readingView,
    setReadingView(view: string) {
      readingView = view;
    },
    focusTranslationModeSetting,
    focusAiSettings
  };
}
