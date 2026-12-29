import { setupHistory, type HistoryViewController } from './history-view';
import { languageLabel, t, usesTraditionalChinese } from './i18n';
import { annotateWords, highlightReading, knownReadings, readingVisibility } from '../shared/learning-readings';
import { defaultLearningRuntimeClient } from '../shared/learning-runtime-client';
import { createLocalTranslatorHost } from '../shared/local-translator-host';
import {
  watchTranslationProgress,
  watchTranslationStream,
  countUnicodeCharacters,
  formatPageTranslationError,
  PAGE_TRANSLATION_MAX_CHARS,
  type LocalTranslatorAvailability,
  type PageTranslationFailure,
  type PageTranslationResult
} from '../shared/page-translation';
import {
  createTranslationStudyView,
  type TranslationStudyView
} from '../shared/translation-study-view';
import {
  getHtmlLangTag,
  resolveTranslationPair,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  type ExtensionSettings,
  type PendingPageTranslation,
  type UiLocale
} from '../shared/types';

export interface TranslateTabDeps {
  getSettings: () => ExtensionSettings;
  saveSettings?: (patch: Partial<ExtensionSettings>) => Promise<unknown>;
  copyText: (text: string) => Promise<boolean>;
  onOpenSettings?: () => void;
  onActivateTranslateTab?: () => void;
}

export class TranslateTabController {
  private readingRevision = 0;
  private offlineRevision = 0;
  private requestSeq = 0;
  private activeRemoteRequestId: string | null = null;
  private activeLocalDownloadRequestId: string | null = null;
  private readonly localHost = createLocalTranslatorHost();
  private restrictedSource = false;
  private lastProbedPair = '';
  private historyController: HistoryViewController | null = null;

  private get localOnly(): boolean {
    return this.restrictedSource || this.deps.getSettings().pageTranslationMode === 'local_only';
  }

  private packFailed = false;
  private lastMode: 'local' | 'remote' = 'local';
  private lastTranslatedText = '';
  private activeStreamSourceText = '';
  private readonly savedVocabWords = new Set<string>();
  private studyView: TranslationStudyView | null = null;
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: TranslateTabDeps) {
    this.populateLanguageControls();
    this.wireEvents();
    this.historyController = setupHistory(this.isEn(), this.deps.copyText, (source, localOnly) => {
      this.getEl<HTMLTextAreaElement>('inp-translate-source')!.value = source;
      this.updateCharCounter();
      this.restrictedSource = localOnly;
      this.syncSettingsState();
      void this.runRemoteTranslation(true, false);
    });
    this.updateCharCounter();
    this.syncSettingsState();
  }

  private populateLanguageControls(): void {
    const locale = this.getLocale();
    const settings = this.deps.getSettings();
    const srcSel = this.getEl<HTMLSelectElement>('sel-translate-source-lang');
    const tgtSel = this.getEl<HTMLSelectElement>('sel-translate-target-lang');
    const swapBtn = this.getEl<HTMLButtonElement>('btn-translate-swap-langs');

    if (srcSel) {
      srcSel.innerHTML = '';
      for (const lang of SOURCE_LANGUAGES) {
        const opt = document.createElement('option');
        opt.value = lang.code;
        opt.textContent = languageLabel(lang, locale);
        srcSel.appendChild(opt);
      }
      srcSel.value = settings.sourceLang || 'zh-TW';
    }

    if (tgtSel) {
      tgtSel.innerHTML = '';
      for (const lang of TARGET_LANGUAGES) {
        const opt = document.createElement('option');
        opt.value = lang.code;
        opt.textContent = languageLabel(lang, locale);
        tgtSel.appendChild(opt);
      }
      tgtSel.value = settings.targetLang || 'en';
    }

    if (swapBtn) {
      const label = t('btnSwapLanguages', locale);
      swapBtn.setAttribute('aria-label', label);
      swapBtn.title = label;
    }
    this.syncSwapButtonState();
  }

  private canSwapPair(sourceLang: string, targetLang: string): boolean {
    return (
      sourceLang !== 'auto' &&
      TARGET_LANGUAGES.some((l) => l.code === sourceLang) &&
      SOURCE_LANGUAGES.some((l) => l.code === targetLang)
    );
  }

  private syncSwapButtonState(): void {
    const swapBtn = this.getEl<HTMLButtonElement>('btn-translate-swap-langs');
    if (!swapBtn) return;
    const { sourceLang, targetLang } = this.deps.getSettings();
    swapBtn.disabled = !this.canSwapPair(sourceLang, targetLang);
  }

  private syncLanguageControls(): boolean {
    const { sourceLang, targetLang } = this.deps.getSettings();
    const srcSel = this.getEl<HTMLSelectElement>('sel-translate-source-lang');
    const tgtSel = this.getEl<HTMLSelectElement>('sel-translate-target-lang');
    if (srcSel && srcSel.value !== sourceLang) srcSel.value = sourceLang;
    if (tgtSel && tgtSel.value !== targetLang) tgtSel.value = targetLang;
    this.syncSwapButtonState();
    const pairKey = `${sourceLang}->${targetLang}`;
    if (pairKey !== this.lastProbedPair) {
      this.lastProbedPair = pairKey;
      return true;
    }
    return false;
  }

  private resetTranslation(): void {
    this.cancelActiveRequest();
    this.hidePrompts();
    this.hideError();
    this.hideResult();
  }

  private async persistPair(sourceLang: string, targetLang: string): Promise<void> {
    this.resetTranslation();
    const srcSel = this.getEl<HTMLSelectElement>('sel-translate-source-lang');
    const tgtSel = this.getEl<HTMLSelectElement>('sel-translate-target-lang');
    if (srcSel) srcSel.value = sourceLang;
    if (tgtSel) tgtSel.value = targetLang;
    this.lastProbedPair = `${sourceLang}->${targetLang}`;
    const swapBtn = this.getEl<HTMLButtonElement>('btn-translate-swap-langs');
    if (swapBtn) {
      swapBtn.disabled = !this.canSwapPair(sourceLang, targetLang);
    }
    if (this.deps.saveSettings) {
      await this.deps.saveSettings({ sourceLang, targetLang });
    }
    void this.refreshAvailability(sourceLang, targetLang);
  }

  private async refreshReadings(): Promise<void> {
    const revision = ++this.readingRevision;
    const source = this.getEl<HTMLElement>('translate-source-preview');
    const text = source?.textContent;
    if (!source || !text) return;
    const prefs = this.deps.getSettings().readingAppearance;
    source.textContent = text;
    if (!prefs?.translatePinyin && !prefs?.translateHanViet) return;
    if (!/[\u4e00-\u9fff\u3400-\u4dbf]/.test(text)) return;
    try {
      const [[tokens], known] = await Promise.all([annotateWords([text]), knownReadings(prefs)]);
      if (revision !== this.readingRevision || tokens?.map(t => t.text).join('') !== text) return;
      source.style.setProperty('--translate-py', `${prefs?.pinyinSize ?? 67}%`);
      source.style.setProperty('--translate-py-color', prefs?.pinyinColor || 'inherit');
      source.style.setProperty('--translate-hv', `${prefs?.hanVietSize ?? 67}%`);
      source.style.setProperty('--translate-hv-color', prefs?.hanVietColor || 'inherit');
      source.replaceChildren(...tokens.map(token => {
        if (!token.reading && !token.hanViet) return token.text;
        const unit = document.createElement('span');
        unit.textContent = token.text;
        const visible = readingVisibility(token.text, known, prefs);
        if (visible.difficult) highlightReading(unit, prefs);
        if (prefs.translatePinyin && visible.pinyin && token.reading) unit.dataset.pinyin = token.reading;
        if (prefs.translateHanViet && visible.hanViet && token.hanViet) unit.dataset.hanViet = token.hanViet;
        return unit;
      }));
    } catch {
      // Leave the original source visible when offline annotations are unavailable.
    }
  }

  syncSettingsState(): void {
    const pairChanged = this.syncLanguageControls();
    if (pairChanged) {
      this.resetTranslation();
      void this.refreshAvailability();
    }
    if (this.packFailed) this.showPackFailure();
    void this.refreshReadings();
    const localOnly = (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) || this.localOnly ||
      this.deps.getSettings().pageOnlineConsent !== undefined;
    const remoteBtn = this.getEl<HTMLButtonElement>('btn-translate-remote');
    if (remoteBtn) {
      if (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) {
        remoteBtn.hidden = this.localOnly;
        remoteBtn.textContent = usesTraditionalChinese(this.getLocale()) ? '線上翻譯設定'
          : this.isEn() ? 'Online settings' : 'Cài đặt dịch trực tuyến';
      } else remoteBtn.hidden = localOnly;
    }
    if (localOnly) {
      this.getEl<HTMLElement>('translate-remote-prompt')?.classList.add('hidden');
    }
  }

  private getEl<T extends HTMLElement>(id: string): T | null {
    return document.getElementById(id) as T | null;
  }

  private isEn(): boolean {
    return (this.deps.getSettings().uiLocale || 'vi') === 'en';
  }

  private getLocale(): UiLocale {
    return this.deps.getSettings().uiLocale || 'vi';
  }

  private wireEvents(): void {
    const srcSel = this.getEl<HTMLSelectElement>('sel-translate-source-lang');
    const tgtSel = this.getEl<HTMLSelectElement>('sel-translate-target-lang');
    const onPairChange = () => {
      if (!srcSel || !tgtSel) return;
      const prev = this.deps.getSettings();
      const pair = resolveTranslationPair(
        srcSel.value,
        tgtSel.value,
        prev.sourceLang,
        prev.targetLang
      );
      void this.persistPair(pair.sourceLang, pair.targetLang);
    };
    srcSel?.addEventListener('change', onPairChange);
    tgtSel?.addEventListener('change', onPairChange);

    this.getEl<HTMLButtonElement>('btn-translate-swap-langs')?.addEventListener('click', () => {
      const { sourceLang, targetLang } = this.deps.getSettings();
      if (!this.canSwapPair(sourceLang, targetLang)) {
        return;
      }
      void this.persistPair(targetLang, sourceLang);
    });

    const textarea = this.getEl<HTMLTextAreaElement>('inp-translate-source');
    textarea?.addEventListener('input', () => {
      if (!textarea.value.trim()) this.restrictedSource = false;
      this.syncSettingsState();
      this.resetTranslation();
      this.updateCharCounter();
    });

    this.getEl<HTMLButtonElement>('btn-translate-clear')?.addEventListener('click', () => {
      this.resetTranslation();
      if (textarea) textarea.value = '';
      this.restrictedSource = false;
      this.syncSettingsState();
      this.updateCharCounter();
    });

    this.getEl<HTMLButtonElement>('btn-translate-local')?.addEventListener('click', () => {
      void this.runLocalTranslation(false);
    });

    this.getEl<HTMLButtonElement>('btn-translate-download')?.addEventListener('click', () => {
      void this.runLocalTranslation(true);
    });

    this.getEl<HTMLButtonElement>('btn-translate-remote')?.addEventListener('click', () => {
      void this.runRemoteTranslation();
    });

    this.getEl<HTMLButtonElement>('btn-translate-remote-confirm')?.addEventListener('click', () => {
      void this.runRemoteTranslation();
    });

    this.getEl<HTMLButtonElement>('btn-translate-cancel')?.addEventListener('click', () => {
      this.cancelActiveRequest();
    });

    this.getEl<HTMLButtonElement>('btn-translate-copy')?.addEventListener('click', () => {
      void this.handleCopy();
    });

    this.getEl<HTMLButtonElement>('btn-translate-retry')?.addEventListener('click', () => {
      if (this.lastMode === 'remote') {
        void this.runRemoteTranslation(true);
      } else {
        void this.runLocalTranslation(false, true);
      }
    });

    this.getEl<HTMLButtonElement>('btn-translate-error-retry')?.addEventListener('click', () => {
      if (this.lastMode === 'remote') {
        void this.runRemoteTranslation(true);
      } else {
        void this.runLocalTranslation(false, true);
      }
    });

    this.getEl<HTMLButtonElement>('btn-translate-open-settings')?.addEventListener('click', () => {
      this.deps.onOpenSettings?.();
    });
  }

  applyLocale(locale: UiLocale): void {
    this.populateLanguageControls();
    this.historyController?.applyLocale(locale === 'en');
    if (this.packFailed) this.showPackFailure();
    this.updateCharCounter();
    void this.refreshAvailability();
  }

  async refreshAvailability(
    sourceOverride?: string,
    targetOverride?: string
  ): Promise<LocalTranslatorAvailability> {
    const statusEl = this.getEl<HTMLElement>('lbl-local-translator-status');
    const en = this.isEn();
    const settings = this.deps.getSettings();
    const sourceLang = sourceOverride ?? settings.sourceLang;
    const targetLang = targetOverride ?? settings.targetLang;
    this.lastProbedPair = `${sourceLang}->${targetLang}`;
    const probe = await this.localHost.probe(sourceLang, targetLang);

    if (statusEl && !this.packFailed && this.lastProbedPair === `${sourceLang}->${targetLang}`) {
      statusEl.dataset.availability = probe.availability;
      statusEl.textContent = this.formatAvailabilityLabel(
        probe.availability,
        en,
        sourceLang,
        targetLang
      );
    }
    return probe.availability;
  }

  private formatAvailabilityLabel(
    status: LocalTranslatorAvailability,
    en: boolean,
    sourceLang: string,
    targetLang: string
  ): string {
    if (usesTraditionalChinese(this.getLocale())) {
      return {
        available: '可在此裝置上翻譯',
        downloadable: '首次翻譯需要下載語言套件',
        downloading: '正在下載語言套件…',
        unavailable: '裝置不支援這組語言',
        unsupported: '此瀏覽器不支援離線翻譯'
      }[status];
    }
    switch (status) {
      case 'available':
        return en ? 'Local Translator: Ready (On-device)' : 'Local Translator: Sẵn sàng (Trên thiết bị)';
      case 'downloadable':
        return en
          ? 'Local Translator: Language pack downloadable'
          : 'Local Translator: Cần tải gói ngôn ngữ';
      case 'downloading':
        return en ? 'Local Translator: Downloading…' : 'Local Translator: Đang tải gói ngôn ngữ…';
      case 'unavailable':
        return en
          ? `Local Translator: Unavailable for ${sourceLang}→${targetLang}`
          : `Local Translator: Không hỗ trợ cặp ${sourceLang}→${targetLang}`;
      case 'unsupported':
        return en ? 'Local Translator: Unsupported in this browser' : 'Local Translator: Trình duyệt chưa hỗ trợ';
    }
  }

  private updateCharCounter(): void {
    const textarea = this.getEl<HTMLTextAreaElement>('inp-translate-source');
    const countEl = this.getEl<HTMLElement>('lbl-translate-char-count');
    if (!textarea || !countEl) return;
    const count = countUnicodeCharacters(textarea.value.trim());
    const locale = this.getLocale() === 'en' ? 'en-US' : 'vi-VN';
    countEl.textContent = `${count.toLocaleString(locale)} / ${PAGE_TRANSLATION_MAX_CHARS.toLocaleString(locale)}`;
    countEl.classList.toggle('over-limit', count > PAGE_TRANSLATION_MAX_CHARS);
  }

  private downloadHintTimer?: number;

  private setBusy(busy: boolean, label?: string): void {
    if (!busy) {
      window.clearTimeout(this.downloadHintTimer);
      this.getEl('translate-download-progress')?.classList.add('hidden');
      this.getEl('lbl-translate-download-progress')?.classList.add('hidden');
    }
    const downloadBtn = this.getEl<HTMLButtonElement>('btn-translate-download');
    if (downloadBtn) downloadBtn.disabled = busy;
    const statusBox = this.getEl<HTMLElement>('translate-loading-row');
    const statusLabel = this.getEl<HTMLElement>('lbl-translate-loading');
    const cancelBtn = this.getEl<HTMLButtonElement>('btn-translate-cancel');
    const localBtn = this.getEl<HTMLButtonElement>('btn-translate-local');
    const remoteBtn = this.getEl<HTMLButtonElement>('btn-translate-remote');

    if (statusBox) statusBox.classList.toggle('hidden', !busy);
    if (statusLabel && label) statusLabel.textContent = label;
    if (cancelBtn) cancelBtn.hidden = !busy;
    if (localBtn) localBtn.disabled = busy;
    if (remoteBtn) remoteBtn.disabled = busy;
  }

  private hidePrompts(): void {
    this.offlineRevision++;
    this.getEl('offline-reading')?.classList.add('hidden');
    this.getEl('offline-words')?.replaceChildren();
    this.getEl('offline-meaning')?.replaceChildren();
    this.getEl<HTMLElement>('translate-download-prompt')?.classList.add('hidden');
    this.getEl<HTMLElement>('translate-remote-prompt')?.classList.add('hidden');
  }

  // A pack is only needed for the full translation. Reading and word lookup
  // use bundled data even when an online provider was previously authorized.
  private async offerOfflineReading(): Promise<void> {
    const panel = this.getEl('offline-reading');
    const words = this.getEl('offline-words');
    const meaning = this.getEl('offline-meaning');
    const text = this.getEl<HTMLTextAreaElement>('inp-translate-source')?.value.trim();
    const { sourceLang, readingAppearance: prefs } = this.deps.getSettings();
    if (!panel || !words || !meaning || !text || !sourceLang?.startsWith('zh') ||
        !/\p{Script=Han}/u.test(text) || !panel.classList.contains('hidden')) return;
    const revision = ++this.offlineRevision;
    const chars = Array.from(text);
    const sample = chars.slice(0, 120).join('');
    const [[tokens], known] = await Promise.all([annotateWords([sample]), knownReadings(prefs)]);
    if (revision !== this.offlineRevision || !tokens?.some(token => token.reading)) return;
    let selection = 0;
    for (const token of tokens) {
      if (!token.reading) {
        words.append(token.text);
        continue;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-xs';
      button.setAttribute('aria-pressed', 'false');
      const visible = readingVisibility(token.text, known, prefs);
      if (visible.pinyin) {
        const reading = document.createElement('small');
        reading.textContent = token.reading;
        button.append(reading);
      }
      button.append(token.text);
      button.addEventListener('click', async () => {
        const current = ++selection;
        words.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
        button.setAttribute('aria-pressed', 'true');
        meaning.textContent = '…';
        const entry = await defaultLearningRuntimeClient.lookupWordOffline(token.text).catch(() => null);
        if (current !== selection || revision !== this.offlineRevision) return;
        const senses = !entry ? [] : 'word' in entry
          ? entry.readings.flatMap(r => r.senses.map(s => s.meaning))
          : entry.english;
        meaning.textContent = token.text + ' — ' +
          (senses.slice(0, 3).join(' · ') || t('offlineNoMeaning', this.getLocale()));
      });
      words.append(button);
    }
    if (chars.length > 120) words.append('…');
    panel.classList.remove('hidden');
  }

  private hideError(): void {
    if (this.packFailed) {
      this.packFailed = false;
      this.updatePackLabels();
      void this.refreshAvailability();
    }
    this.getEl<HTMLElement>('translate-error-box')?.classList.add('hidden');
  }

  private getStudyView(): TranslationStudyView | null {
    const sectionEl = this.getEl<HTMLElement>('translate-vocab-section');
    const listEl = this.getEl<HTMLUListElement>('translate-vocab-list');
    const nuanceSectionEl = this.getEl<HTMLElement>('translate-nuance-section');
    const nuanceBodyEl = this.getEl<HTMLElement>('translate-nuance-text');
    if (!sectionEl || !listEl || !nuanceSectionEl || !nuanceBodyEl) return null;
    if (!this.studyView) {
      this.studyView = createTranslationStudyView({
        doc: document,
        sectionEl,
        listEl,
        nuanceSectionEl,
        nuanceBodyEl,
        visibilityMode: 'class',
        classes: {
          row: 'translate-vocab-row',
          main: 'translate-vocab-main',
          word: 'translate-vocab-word',
          pinyin: 'translate-vocab-pinyin',
          meaning: 'translate-vocab-meaning',
          saveButton: 'btn btn-xs translate-vocab-save'
        },
        savedWords: this.savedVocabWords,
        onSave: (button, item) => this.saveVocabItem(button, item)
      });
    }
    return this.studyView;
  }

  private clearStudySections(): void {
    this.getStudyView()?.clear();
  }

  private async saveVocabItem(
    button: HTMLButtonElement,
    item: { word: string; pinyin: string; meaning: string; contextSentence: string }
  ): Promise<void> {
    const expectedSource = this.activeStreamSourceText;
    const en = this.isEn();
    button.disabled = true;
    try {
      const ok = await defaultLearningRuntimeClient.saveVocabulary(item);
      if (!ok) throw new Error('Save failed');
      if (this.activeStreamSourceText === expectedSource) {
        this.savedVocabWords.add(item.word);
        button.textContent = usesTraditionalChinese(this.getLocale()) ? '已儲存' : en ? 'Saved' : 'Đã lưu';
      }
    } catch {
      if (this.activeStreamSourceText !== expectedSource) return;
      button.disabled = false;
      button.textContent = t('btnRetry', this.getLocale());
    }
  }

  private setOutputLangTag(outputEl: HTMLElement | null, targetLang?: string): void {
    if (!outputEl) return;
    const tag = getHtmlLangTag(targetLang);
    if (tag) {
      outputEl.setAttribute('lang', tag);
    } else {
      outputEl.removeAttribute('lang');
    }
  }

  private hideResult(): void {
    this.getEl<HTMLElement>('translate-result-card')?.classList.add('hidden');
    this.readingRevision++;
    this.getEl('translate-source-preview')?.replaceChildren();
    this.getEl('translate-output-text')?.replaceChildren();
    this.setOutputLangTag(this.getEl<HTMLElement>('translate-output-text'));
    this.clearStudySections();
    this.savedVocabWords.clear();
    this.activeStreamSourceText = '';
    this.lastTranslatedText = '';
  }

  private updatePackLabels(): void {
    const download = this.getEl('btn-translate-download');
    const status = this.getEl('lbl-local-translator-status');
    const description = this.getEl('translate-download-prompt')?.querySelector('p');
    const locale = this.getLocale();
    if (description) description.hidden = this.packFailed;
    if (download) download.textContent = t(this.packFailed ? 'retryDownload' : 'btnTranslateDownload', locale);
    if (status) status.textContent = this.packFailed ? t('packFailed', locale) : '';
  }

  private showPackFailure(): void {
    void this.offerOfflineReading();
    this.packFailed = true;
    this.updatePackLabels();
    const local = this.localOnly;
    const message = usesTraditionalChinese(this.getLocale())
      ? 'Chrome 無法安裝語言套件。請稍後再試。' +
        (local ? '' : '也可以在設定中查看線上翻譯選項。')
      : this.isEn()
        ? 'Chrome couldn’t install this language pack. Try again later.' +
          (local ? '' : ' You can review online options in Settings.')
        : 'Chrome chưa cài được gói ngôn ngữ này. Hãy thử lại sau.' +
          (local ? '' : ' Bạn có thể xem các lựa chọn dịch trực tuyến trong Cài đặt.');
    this.showError(message, { showSettings: !local });
  }

  private failureMessage(failure?: PageTranslationFailure): string {
    // The worker only knows the shared en/vi locale. Use the panel language for recovery.
    const locale = this.getLocale();
    if (!usesTraditionalChinese(locale)) return failure?.error ?? formatPageTranslationError('REMOTE_ERROR', locale);
    const { code = 'REMOTE_ERROR', maxChars } = failure ?? {};
    switch (code) {
      case 'EMPTY_TEXT': return '請輸入或選取要翻譯的文字。';
      case 'TEXT_TOO_LONG': return `請將文字縮短至 ${(maxChars ?? PAGE_TRANSLATION_MAX_CHARS).toLocaleString('zh-TW')} 字以內再試一次。`;
      case 'LOCAL_UNAVAILABLE': return '此裝置不支援這組語言，請試試其他語言組合。';
      case 'LOCAL_DOWNLOADABLE': return '請先下載語言套件。';
      case 'LOCAL_DOWNLOADING': return '正在下載語言套件，請稍候。';
      case 'CONSENT_REQUIRED': return '請在設定中確認是否允許線上翻譯。';
      case 'OFFLINE': return '目前沒有網路連線。請檢查連線，或使用裝置上的翻譯功能。';
      case 'RATE_LIMITED':
      case 'QUOTA_EXCEEDED': return '翻譯服務忙碌中。請稍後再試，或使用裝置上的翻譯功能。';
      case 'TIMEOUT': return '翻譯等候時間過長，請稍後再試。';
      case 'CANCELLED': return '已取消翻譯。';
      case 'UNKNOWN': return '無法完成翻譯，請再試一次。';
      default: return '目前無法使用線上翻譯。請稍後再試，或使用裝置上的翻譯功能。';
    }
  }

  private showError(
    message: string,
    options: { showRetry?: boolean; showSettings?: boolean } = {}
  ): void {
    const box = this.getEl<HTMLElement>('translate-error-box');
    const msgEl = this.getEl<HTMLElement>('translate-error-text');
    const retryBtn = this.getEl<HTMLButtonElement>('btn-translate-error-retry');
    const settingsBtn = this.getEl<HTMLButtonElement>('btn-translate-open-settings');
    if (msgEl) msgEl.textContent = message;
    if (retryBtn) retryBtn.hidden = !options.showRetry;
    if (settingsBtn) settingsBtn.hidden = !options.showSettings;
    box?.classList.remove('hidden');
  }

  private renderSuccess(
    result: Extract<PageTranslationResult, { ok: true }>
  ): void {
    this.hideError();
    this.hidePrompts();
    const card = this.getEl<HTMLElement>('translate-result-card');
    const providerEl = this.getEl<HTMLElement>('lbl-translate-provider');
    const sourceEl = this.getEl<HTMLElement>('translate-source-preview');
    const outputEl = this.getEl<HTMLElement>('translate-output-text');
    const en = this.isEn();

    this.lastTranslatedText = result.translatedText;
    this.activeStreamSourceText = result.sourceText;

    if (providerEl) {
      const cacheSuffix = result.fromCache ? t('cacheSuffix', this.getLocale()) : '';
      providerEl.textContent = `${result.providerLabel}${cacheSuffix}`;
    }
    if (sourceEl) sourceEl.textContent = result.sourceText;
    void this.refreshReadings();
    if (outputEl) {
      outputEl.textContent = result.translatedText;
      this.setOutputLangTag(outputEl, result.targetLanguage || this.deps.getSettings().targetLang);
    }

    const isAi = result.provider === 'gemini';
    const studyView = this.getStudyView();
    studyView?.renderVocab(isAi ? result.vocab : undefined, en, result.sourceText);
    studyView?.renderNuance(isAi ? result.nuance : undefined);
    card?.classList.remove('hidden');
  }

  private cancelActiveRequest(): void {
    this.requestSeq += 1;
    if (this.activeLocalDownloadRequestId) {
      const reqId = this.activeLocalDownloadRequestId;
      this.activeLocalDownloadRequestId = null;
      this.localHost.cancel(reqId);
    }
    if (this.activeRemoteRequestId) {
      const reqId = this.activeRemoteRequestId;
      this.activeRemoteRequestId = null;
      defaultLearningRuntimeClient.cancelPageTranslation(reqId);
    }
    this.setBusy(false);
  }

  private updateDownloadProgress(loaded: number): void {
    const progressEl = this.getEl<HTMLProgressElement>('translate-download-progress');
    const pctEl = this.getEl<HTMLElement>('lbl-translate-download-progress');
    const normalized = loaded <= 1 ? Math.round(loaded * 100) : Math.round(loaded);
    const clamped = Math.max(0, Math.min(100, normalized));
    if (progressEl) {
      progressEl.classList.remove('hidden');
      progressEl.value = clamped;
    }
    if (pctEl) {
      pctEl.classList.remove('hidden');
      pctEl.textContent = `${clamped}%`;
    }
  }

  /**
   * Preserves ADR-0002: Chrome Translator.create() language-pack downloads must
   * start synchronously inside the Side Panel click gesture. All ordinary
   * translation policy, cache keying, and history recording route through the
   * background PageTranslationCoordinator.
   */
  async runLocalTranslation(allowDownload: boolean, bypassCache = false): Promise<void> {
    if (!allowDownload) {
      return this.runRemoteTranslation(bypassCache, false);
    }

    const started = Date.now();
    const rawText = this.getEl<HTMLTextAreaElement>('inp-translate-source')?.value || '';
    const locale = this.getLocale();
    const en = locale === 'en';
    const settings = this.deps.getSettings();

    this.cancelActiveRequest();
    this.hideError();

    this.lastMode = 'local';
    const seq = ++this.requestSeq;
    const requestId = `sp-dl-${crypto.randomUUID()}`;
    this.activeLocalDownloadRequestId = requestId;

    const downloading = usesTraditionalChinese(locale) ? '正在下載語言套件，稍後會在裝置上翻譯…'
      : en ? 'Downloading the language pack to translate on this device…'
        : 'Đang tải gói ngôn ngữ để dịch trên thiết bị…';
    // Chrome controls download speed. Offer recovery without interrupting a slow transfer.
    const showProgress = (loaded: number) => {
      this.updateDownloadProgress(loaded);
      this.setBusy(true, downloading);
      window.clearTimeout(this.downloadHintTimer);
      this.downloadHintTimer = window.setTimeout(() => {
        if (seq !== this.requestSeq) return;
        this.setBusy(true, usesTraditionalChinese(locale)
          ? '還在等待 Chrome。可以按「取消」並檢查網路，原文會保留。'
          : en ? 'Still waiting for Chrome. You can cancel and check your connection. Your text will stay here.'
            : 'Vẫn đang chờ Chrome. Bạn có thể huỷ và kiểm tra kết nối. Văn bản sẽ được giữ lại.');
      }, 12000);
    };
    showProgress(0);

    const result = await this.localHost.translate({
      requestId,
      text: rawText,
      sourceLanguage: settings.sourceLang,
      targetLanguage: settings.targetLang,
      allowDownload: true,
      locale,
      onDownloadProgress: (loaded) => {
        if (seq === this.requestSeq) {
          showProgress(loaded);
        }
      }
    });

    if (seq !== this.requestSeq) return;
    this.activeLocalDownloadRequestId = null;
    this.setBusy(false);

    if (result.ok) {
      void chrome.runtime
        .sendMessage({
          type: 'COMMIT_LOCAL_PAGE_TRANSLATION',
          sourceText: result.sourceText,
          translatedText: result.translatedText,
          sourceLanguage: result.sourceLanguage,
          targetLanguage: result.targetLanguage,
          restricted: this.restrictedSource,
          manual: !this.restrictedSource
        })
        .catch(() => {});
      this.renderSuccess({
        ...result,
        providerLabel: `${result.providerLabel} · ${Date.now() - started} ms`
      });
      void this.refreshAvailability();
      return;
    }

    this.hideResult();
    if (result.code === 'EMPTY_TEXT' || result.code === 'TEXT_TOO_LONG') {
      this.hidePrompts();
      this.showError(this.failureMessage(result));
      return;
    }

    const hideRemotePrompt = (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) || this.localOnly || settings.pageOnlineConsent !== undefined;
    if (result.code === 'LOCAL_DOWNLOADABLE' || result.code === 'LOCAL_DOWNLOADING') {
      this.getEl<HTMLElement>('translate-download-prompt')?.classList.remove('hidden');
      this.getEl<HTMLElement>('translate-remote-prompt')?.classList.toggle('hidden', hideRemotePrompt);
      void this.refreshAvailability();
      return;
    }

    if (result.code === 'LOCAL_UNAVAILABLE') {
      // Retry the user's explicit pack download without invoking any online provider.
      this.getEl<HTMLElement>('translate-download-prompt')?.classList.remove('hidden');
      this.showPackFailure();
      return;
    }

    if (result.code !== 'CANCELLED') {
      this.showError(this.failureMessage(result), { showRetry: true });
    }
  }

  async runRemoteTranslation(bypassCache = false, explicit = true): Promise<void> {
    const localOnly = this.localOnly;
    if (explicit && typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) {
      this.deps.onOpenSettings?.();
      return;
    }
    if (explicit && localOnly) {
      return;
    }
    const rawText = this.getEl<HTMLTextAreaElement>('inp-translate-source')?.value || '';
    const trimmedText = rawText.trim();
    const locale = this.getLocale();
    const en = locale === 'en';

    this.cancelActiveRequest();
    this.hideError();

    this.lastMode = explicit ? 'remote' : 'local';
    this.hidePrompts();
    this.hideResult();
    this.activeStreamSourceText = trimmedText;
    const seq = ++this.requestSeq;
    const requestId = `sp-remote-${crypto.randomUUID()}`;
    this.activeRemoteRequestId = requestId;
    this.setBusy(true, usesTraditionalChinese(locale) ? '翻譯中…' : en ? 'Translating…' : 'Đang dịch…');

    const stop = watchTranslationProgress(requestId, (provider) => {
      if (seq === this.requestSeq) this.setBusy(true, `${provider}…`);
    });
    const stopStream = watchTranslationStream(requestId, (chunk) => {
      if (seq !== this.requestSeq) return;
      if (chunk.translatedText) {
        const card = this.getEl<HTMLElement>('translate-result-card');
        const providerEl = this.getEl<HTMLElement>('lbl-translate-provider');
        const sourceEl = this.getEl<HTMLElement>('translate-source-preview');
        const outputEl = this.getEl<HTMLElement>('translate-output-text');
        this.lastTranslatedText = chunk.translatedText;
        if (providerEl) providerEl.textContent = chunk.providerLabel;
        if (sourceEl && sourceEl.textContent !== trimmedText) {
          sourceEl.textContent = trimmedText;
          void this.refreshReadings();
        }
        if (outputEl) {
          outputEl.textContent = chunk.translatedText;
          this.setOutputLangTag(outputEl, this.deps.getSettings().targetLang);
        }
        card?.classList.remove('hidden');
      }
      const studyView = this.getStudyView();
      studyView?.renderVocab(chunk.vocab, en, trimmedText);
      studyView?.renderNuance(chunk.nuance);
    });
    try {
      const settings = this.deps.getSettings();
      const response = await defaultLearningRuntimeClient.translatePageText({
        requestId,
        text: rawText,
        sourceLanguage: settings.sourceLang,
        targetLanguage: settings.targetLang,
        locale,
        mode: localOnly ? 'local_only' : explicit ? 'remote_fallback' : 'auto_local',
        allowRemoteFallback: explicit,
        bypassCache
      });

      if (seq !== this.requestSeq) return;
      this.activeRemoteRequestId = null;
      this.setBusy(false);

      if (!response) {
        this.showError(this.failureMessage(), { showRetry: true });
        return;
      }

      if (response.ok) {
        this.renderSuccess(response);
        if (response.provider === 'local_translator') {
          void this.refreshAvailability();
        }
        return;
      }

      this.hideResult();
      if (response.code === 'CANCELLED') return;

      if (response.code === 'LOCAL_DOWNLOADABLE' || response.code === 'LOCAL_DOWNLOADING') {
        void this.offerOfflineReading();
        this.getEl<HTMLElement>('translate-download-prompt')?.classList.remove('hidden');
        this.getEl<HTMLElement>('translate-remote-prompt')?.classList.toggle(
          'hidden',
          !response.canOfferRemoteFallback
        );
        void this.refreshAvailability();
        return;
      }

      if (response.code === 'LOCAL_UNAVAILABLE') {
        void this.offerOfflineReading();
        this.getEl<HTMLElement>('translate-download-prompt')?.classList.add('hidden');
        if (response.canOfferRemoteFallback) {
          this.getEl<HTMLElement>('translate-remote-prompt')?.classList.remove('hidden');
        } else {
          this.showError(this.failureMessage(response), { showRetry: true, showSettings: !this.localOnly });
        }
        void this.refreshAvailability();
        return;
      }

      if (response.canDownloadLocal) {
        this.getEl('translate-download-prompt')?.classList.remove('hidden');
      }
      this.showError(this.failureMessage(response), {
        showRetry:
          response.code !== 'EMPTY_TEXT' &&
          response.code !== 'TEXT_TOO_LONG' &&
          response.code !== 'MISSING_API_KEY' &&
          response.code !== 'AUTH_ERROR',
        showSettings: response.code === 'MISSING_API_KEY' || response.code === 'AUTH_ERROR'
      });
    } catch {
      if (seq !== this.requestSeq) return;
      this.activeRemoteRequestId = null;
      this.setBusy(false);
      this.showError(this.failureMessage(), { showRetry: true });
    } finally {
      stop();
      stopStream();
    }
  }

  private async handleCopy(): Promise<void> {
    if (!this.lastTranslatedText) return;
    const btn = this.getEl<HTMLButtonElement>('btn-translate-copy');
    const ok = await this.deps.copyText(this.lastTranslatedText);
    if (!btn) return;
    btn.textContent = t(ok ? 'btnCopied' : 'btnCopyFail', this.getLocale());
    if (this.copyResetTimer) clearTimeout(this.copyResetTimer);
    this.copyResetTimer = setTimeout(() => {
      btn.textContent = t('btnCopy', this.getLocale());
    }, 1500);
  }

  async loadPendingTranslation(pending: PendingPageTranslation): Promise<void> {
    this.restrictedSource = true;
    this.syncSettingsState();
    this.deps.onActivateTranslateTab?.();
    const textarea = this.getEl<HTMLTextAreaElement>('inp-translate-source');
    if (textarea) {
      textarea.value = pending.text || '';
      this.updateCharCounter();
    }
    this.resetTranslation();
    const seq = this.requestSeq;
    const avail = await this.refreshAvailability();
    if (seq !== this.requestSeq) return;
    const localOnly = (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) || this.localOnly ||
      this.deps.getSettings().pageOnlineConsent !== undefined;
    if (pending.promptDownload || avail === 'downloadable' || avail === 'downloading') {
      void this.offerOfflineReading();
      this.getEl<HTMLElement>('translate-download-prompt')?.classList.remove('hidden');
      this.getEl<HTMLElement>('translate-remote-prompt')?.classList.toggle('hidden', localOnly);
      return;
    }

    if (avail === 'available' && pending.text) {
      await this.runLocalTranslation(false);
      return;
    }

    if (pending.text && !localOnly) {
      this.getEl<HTMLElement>('translate-remote-prompt')?.classList.remove('hidden');
    }
  }

  async handleBackgroundLocalCheck(
    sourceLanguage?: string,
    targetLanguage?: string
  ): Promise<{ ok: true; availability: LocalTranslatorAvailability; sourceLanguage: string; targetLanguage: string }> {
    const settings = this.deps.getSettings();
    const probe = await this.localHost.probe(
      sourceLanguage || settings.sourceLang,
      targetLanguage || settings.targetLang
    );
    return { ok: true, ...probe };
  }

  cancelBackgroundLocalTranslate(requestId: string): void {
    this.localHost.cancel(requestId);
  }

  handleBackgroundLocalTranslate(
    requestId: string,
    text: string,
    sourceLanguage?: string,
    targetLanguage?: string,
    locale?: UiLocale
  ): Promise<PageTranslationResult> {
    const settings = this.deps.getSettings();
    return this.localHost.translate({
      requestId,
      text,
      sourceLanguage: sourceLanguage || settings.sourceLang,
      targetLanguage: targetLanguage || settings.targetLang,
      allowDownload: false,
      locale: locale ?? this.getLocale()
    });
  }
}
