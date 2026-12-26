import { setupHistory } from './history-view';
import { recordTranslation } from '../shared/translation-history';
import { annotateWords, highlightReading, knownReadings, readingVisibility } from '../shared/learning-readings';
import {
  watchTranslationProgress,
  watchTranslationStream,
  countUnicodeCharacters,
  detectChineseSourceCandidates,
  formatPageTranslationError,
  formatPageTranslationProviderLabel,
  getChromeTranslatorApi,
  PAGE_TRANSLATION_MAX_CHARS,
  probeLocalTranslatorAvailability,
  translateWithLocalTranslator,
  validatePageTranslationText,
  type LocalTranslatorAvailability,
  type PageTranslationResult,
  type PageTranslationVocabItem
} from '../shared/page-translation';
import {
  getCachedPageTranslation,
  setCachedPageTranslation
} from '../shared/translation-cache';
import type {
  ExtensionSettings,
  PendingPageTranslation,
  UiLocale
} from '../shared/types';

export interface TranslateTabDeps {
  getSettings: () => ExtensionSettings;
  copyText: (text: string) => Promise<boolean>;
  onOpenSettings?: () => void;
  onActivateTranslateTab?: () => void;
}

export class TranslateTabController {
  private readingRevision = 0;
  private requestSeq = 0;
  private activeAbort: AbortController | null = null;
  private activeRemoteRequestId: string | null = null;
  private readonly backgroundLocalControllers = new Map<string, AbortController>();
  private readonly cancelledBackgroundRequestIds = new Set<string>();
  private restrictedSource = false;

  private get localOnly(): boolean {
    return this.restrictedSource || this.deps.getSettings().pageTranslationMode === 'local_only';
  }

  private lastMode: 'local' | 'remote' = 'local';
  private lastTranslatedText = '';
  private activeStreamSourceText = '';
  private readonly savedVocabWords = new Set<string>();
  private readonly vocabRowEls = new Map<string, HTMLLIElement>();
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: TranslateTabDeps) {
    this.wireEvents();
    setupHistory(this.isEn(), this.deps.copyText, (source, localOnly) => {
      this.getEl<HTMLTextAreaElement>('inp-translate-source')!.value = source;
      this.updateCharCounter();
      this.restrictedSource = localOnly;
      this.syncSettingsState();
      void this.runRemoteTranslation(true, false);
    });
    this.updateCharCounter();
    this.syncSettingsState();
    void this.refreshAvailability();
  }

  private async refreshReadings(): Promise<void> {
    const revision = ++this.readingRevision;
    const source = this.getEl<HTMLElement>('translate-source-preview');
    const text = source?.textContent;
    if (!source || !text) return;
    const prefs = this.deps.getSettings().readingAppearance;
    source.textContent = text;
    if (!prefs?.translatePinyin && !prefs?.translateHanViet) return;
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
    void this.refreshReadings();
    const localOnly = this.localOnly ||
      this.deps.getSettings().pageOnlineConsent !== undefined;
    const remoteBtn = this.getEl<HTMLButtonElement>('btn-translate-remote');
    if (remoteBtn) remoteBtn.hidden = localOnly;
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
    const textarea = this.getEl<HTMLTextAreaElement>('inp-translate-source');
    textarea?.addEventListener('input', () => {
      if (!textarea.value.trim()) this.restrictedSource = false;
      this.syncSettingsState();
      this.cancelActiveRequest();
      this.hideResult();
      this.updateCharCounter();
    });

    this.getEl<HTMLButtonElement>('btn-translate-clear')?.addEventListener('click', () => {
      this.cancelActiveRequest();
      if (textarea) textarea.value = '';
      this.restrictedSource = false;
      this.syncSettingsState();
      this.updateCharCounter();
      this.hidePrompts();
      this.hideError();
      this.hideResult();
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

  applyLocale(_locale: UiLocale): void {
    this.updateCharCounter();
    void this.refreshAvailability();
  }

  async refreshAvailability(): Promise<LocalTranslatorAvailability> {
    const statusEl = this.getEl<HTMLElement>('lbl-local-translator-status');
    const en = this.isEn();
    const text = this.getEl<HTMLTextAreaElement>('inp-translate-source')?.value || '';
    const candidates = detectChineseSourceCandidates(text, this.deps.getSettings().sourceLang);
    const probe = await probeLocalTranslatorAvailability(getChromeTranslatorApi(), candidates, 'vi');

    if (statusEl) {
      statusEl.dataset.availability = probe.availability;
      statusEl.textContent = this.formatAvailabilityLabel(probe.availability, en);
    }
    return probe.availability;
  }

  private formatAvailabilityLabel(status: LocalTranslatorAvailability, en: boolean): string {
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
        return en ? 'Local Translator: Unavailable for zh→vi' : 'Local Translator: Không hỗ trợ cặp Trung→Việt';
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

  private setBusy(busy: boolean, label?: string): void {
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
    this.getEl<HTMLElement>('translate-download-prompt')?.classList.add('hidden');
    this.getEl<HTMLElement>('translate-remote-prompt')?.classList.add('hidden');
  }

  private hideError(): void {
    this.getEl<HTMLElement>('translate-error-box')?.classList.add('hidden');
  }

  private clearStudySections(): void {
    const vocabSection = this.getEl<HTMLElement>('translate-vocab-section');
    const vocabList = this.getEl<HTMLUListElement>('translate-vocab-list');
    const nuanceSection = this.getEl<HTMLElement>('translate-nuance-section');
    const nuanceText = this.getEl<HTMLElement>('translate-nuance-text');
    vocabSection?.classList.add('hidden');
    vocabList?.replaceChildren();
    this.vocabRowEls.clear();
    nuanceSection?.classList.add('hidden');
    if (nuanceText) nuanceText.textContent = '';
  }

  private renderVocab(vocab: PageTranslationVocabItem[] | undefined, contextSentence: string): void {
    const section = this.getEl<HTMLElement>('translate-vocab-section');
    const list = this.getEl<HTMLUListElement>('translate-vocab-list');
    if (!section || !list) return;

    if (!vocab || vocab.length === 0) {
      section.classList.add('hidden');
      list.replaceChildren();
      this.vocabRowEls.clear();
      return;
    }

    const en = this.isEn();
    const nextKeys = new Set<string>();
    const orderedRows: HTMLLIElement[] = [];

    for (const item of vocab) {
      const word = item.word.trim();
      if (!word || nextKeys.has(word)) continue;
      nextKeys.add(word);

      let row = this.vocabRowEls.get(word);
      const isSaved = this.savedVocabWords.has(word);
      if (!row) {
        row = document.createElement('li');
        row.className = 'translate-vocab-row';
        row.dataset.word = word;

        const main = document.createElement('div');
        main.className = 'translate-vocab-main';

        const wordEl = document.createElement('span');
        wordEl.className = 'translate-vocab-word';
        const pinyinEl = document.createElement('span');
        pinyinEl.className = 'translate-vocab-pinyin';
        const meaningEl = document.createElement('span');
        meaningEl.className = 'translate-vocab-meaning';
        main.append(wordEl, pinyinEl, meaningEl);

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'btn btn-xs translate-vocab-save';
        saveBtn.addEventListener('click', () => {
          void this.saveVocabItem(saveBtn, {
            word,
            pinyin: saveBtn.dataset.pinyin || '',
            meaning: saveBtn.dataset.meaning || '',
            contextSentence: saveBtn.dataset.contextSentence || contextSentence
          });
        });

        row.append(main, saveBtn);
        this.vocabRowEls.set(word, row);
      }

      row.querySelector('.translate-vocab-word')!.textContent = word;
      const pinyinEl = row.querySelector<HTMLElement>('.translate-vocab-pinyin')!;
      pinyinEl.textContent = item.pinyin;
      pinyinEl.hidden = !item.pinyin;
      row.querySelector('.translate-vocab-meaning')!.textContent = item.meaning;

      const saveBtn = row.querySelector<HTMLButtonElement>('.translate-vocab-save')!;
      saveBtn.dataset.pinyin = item.pinyin;
      saveBtn.dataset.meaning = item.meaning;
      saveBtn.dataset.contextSentence = contextSentence;
      if (isSaved) {
        saveBtn.disabled = true;
        saveBtn.textContent = en ? 'Saved' : 'Đã lưu';
      } else if (!saveBtn.disabled) {
        saveBtn.textContent = en ? 'Save' : 'Lưu';
      }

      orderedRows.push(row);
    }

    for (const [key] of this.vocabRowEls) {
      if (!nextKeys.has(key)) this.vocabRowEls.delete(key);
    }

    if (orderedRows.length === 0) {
      section.classList.add('hidden');
      list.replaceChildren();
      return;
    }

    list.replaceChildren(...orderedRows);
    section.classList.remove('hidden');
  }

  private renderNuance(nuance: string | undefined): void {
    const section = this.getEl<HTMLElement>('translate-nuance-section');
    const textEl = this.getEl<HTMLElement>('translate-nuance-text');
    if (!section || !textEl) return;
    const trimmed = nuance?.trim() || '';
    if (!trimmed) {
      section.classList.add('hidden');
      textEl.textContent = '';
      return;
    }
    textEl.textContent = trimmed;
    section.classList.remove('hidden');
  }

  private async saveVocabItem(
    button: HTMLButtonElement,
    item: { word: string; pinyin: string; meaning: string; contextSentence: string }
  ): Promise<void> {
    const expectedSource = this.activeStreamSourceText;
    const en = this.isEn();
    button.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'VOCABULARY_SAVE',
        item
      });
      if (!response?.ok) throw new Error('Save failed');
      if (this.activeStreamSourceText === expectedSource) {
        this.savedVocabWords.add(item.word);
        button.textContent = en ? 'Saved' : 'Đã lưu';
      }
    } catch {
      if (this.activeStreamSourceText !== expectedSource) return;
      button.disabled = false;
      button.textContent = en ? 'Retry' : 'Thử lại';
    }
  }

  private hideResult(): void {
    this.getEl<HTMLElement>('translate-result-card')?.classList.add('hidden');
    this.clearStudySections();
    this.savedVocabWords.clear();
    this.activeStreamSourceText = '';
    this.lastTranslatedText = '';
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
      const cacheSuffix = result.fromCache
        ? en
          ? ' · Cached'
          : ' · Bộ nhớ đệm'
        : '';
      providerEl.textContent = `${result.providerLabel}${cacheSuffix}`;
    }
    if (sourceEl) sourceEl.textContent = result.sourceText;
    void this.refreshReadings();
    if (outputEl) outputEl.textContent = result.translatedText;

    const isAi = result.provider === 'gemini';
    this.renderVocab(isAi ? result.vocab : undefined, result.sourceText);
    this.renderNuance(isAi ? result.nuance : undefined);
    card?.classList.remove('hidden');
  }

  private cancelActiveRequest(): void {
    this.requestSeq += 1;
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    if (this.activeRemoteRequestId) {
      const reqId = this.activeRemoteRequestId;
      this.activeRemoteRequestId = null;
      chrome.runtime
        .sendMessage({ type: 'CANCEL_PAGE_TRANSLATION', requestId: reqId })
        .catch(() => {});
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

  async runLocalTranslation(allowDownload: boolean, bypassCache = false): Promise<void> {
    if (!allowDownload && this.deps.getSettings().pageOnlineConsent === true) {
      return this.runRemoteTranslation(bypassCache, false);
    }
    const started = Date.now();
    const textarea = this.getEl<HTMLTextAreaElement>('inp-translate-source');
    const rawText = textarea?.value || '';
    const locale = this.getLocale();
    const en = locale === 'en';
    const validation = validatePageTranslationText(rawText);

    this.cancelActiveRequest();
    this.hideError();

    if (!validation.ok) {
      this.hideResult();
      this.hidePrompts();
      this.showError(
        formatPageTranslationError(validation.code, locale, {
          charCount: validation.charCount,
          maxChars: validation.maxChars
        })
      );
      return;
    }

    this.lastMode = 'local';
    const seq = ++this.requestSeq;
    const requestId = `sp-local-${seq}`;
    const controller = new AbortController();
    this.activeAbort = controller;

    const settings = this.deps.getSettings();
    const candidates = detectChineseSourceCandidates(validation.text, settings.sourceLang);

    if (settings.pageTranslationCacheEnabled && !bypassCache) {
      for (const candidate of candidates) {
        const cached = await getCachedPageTranslation(
          {
            sourceText: validation.text,
            sourceLanguage: candidate,
            targetLanguage: 'vi',
            provider: 'local_translator'
          },
          { enabled: true }
        );
        if (seq !== this.requestSeq || controller.signal.aborted) return;
        if (cached) {
          this.activeAbort = null;
          this.setBusy(false);
          void recordTranslation(validation.text, cached.translatedText, this.localOnly, !this.restrictedSource).catch(() => {});
          this.renderSuccess({
            ok: true,
            requestId,
            sourceText: cached.sourceText,
            translatedText: cached.translatedText,
            provider: 'local_translator',
            providerLabel: formatPageTranslationProviderLabel('local_translator', locale) + ' · ' + (Date.now() - started) + ' ms',
            sourceLanguage: cached.sourceLanguage,
            targetLanguage: cached.targetLanguage,
            fromCache: true
          });
          return;
        }
      }
    }

    if (allowDownload) {
      this.updateDownloadProgress(0);
    }

    this.setBusy(
      true,
      allowDownload
        ? en
          ? 'Downloading language pack & translating on-device…'
          : 'Đang tải gói ngôn ngữ & dịch trên thiết bị…'
        : en
          ? 'Translating locally on-device…'
          : 'Đang dịch trên thiết bị…'
    );

    const result = await translateWithLocalTranslator(getChromeTranslatorApi(), {
      requestId,
      text: validation.text,
      sourceCandidates: candidates,
      targetLanguage: 'vi',
      allowDownload,
      locale,
      signal: controller.signal,
      onDownloadProgress: (loaded) => {
        if (seq === this.requestSeq) {
          this.updateDownloadProgress(loaded);
        }
      }
    });

    if (seq !== this.requestSeq || controller.signal.aborted) return;
    this.activeAbort = null;
    this.setBusy(false);

    if (result.ok) {
      if (settings.pageTranslationCacheEnabled) {
        await setCachedPageTranslation(
          {
            sourceText: result.sourceText,
            translatedText: result.translatedText,
            sourceLanguage: result.sourceLanguage,
            targetLanguage: result.targetLanguage,
            provider: 'local_translator'
          },
          { enabled: true }
        );
      }
      void recordTranslation(result.sourceText, result.translatedText, this.localOnly, !this.restrictedSource).catch(() => {});
      this.renderSuccess({...result, providerLabel: result.providerLabel + ' · ' + (Date.now() - started) + ' ms'});
      void this.refreshAvailability();
      return;
    }

    this.hideResult();
    const localOnly = this.localOnly || settings.pageOnlineConsent !== undefined;
    if (result.code === 'LOCAL_DOWNLOADABLE' || result.code === 'LOCAL_DOWNLOADING') {
      this.getEl<HTMLElement>('translate-download-prompt')?.classList.remove('hidden');
      this.getEl<HTMLElement>('translate-remote-prompt')?.classList.toggle('hidden', localOnly);
      void this.refreshAvailability();
      return;
    }

    if (result.code === 'LOCAL_UNAVAILABLE') {
      this.getEl<HTMLElement>('translate-download-prompt')?.classList.add('hidden');
      if (localOnly) {
        this.showError(result.error, { showRetry: true });
      } else {
        this.getEl<HTMLElement>('translate-remote-prompt')?.classList.remove('hidden');
      }
      void this.refreshAvailability();
      return;
    }

    if (result.code !== 'CANCELLED') {
      this.showError(result.error, { showRetry: true });
    }
  }

  async runRemoteTranslation(bypassCache = false, explicit = true): Promise<void> {
    const localOnly = this.localOnly;
    if (explicit && localOnly) {
      return;
    }
    const textarea = this.getEl<HTMLTextAreaElement>('inp-translate-source');
    const rawText = textarea?.value || '';
    const locale = this.getLocale();
    const en = locale === 'en';
    const validation = validatePageTranslationText(rawText);

    this.cancelActiveRequest();
    this.hideError();

    if (!validation.ok) {
      this.hideResult();
      this.hidePrompts();
      this.showError(
        formatPageTranslationError(validation.code, locale, {
          charCount: validation.charCount,
          maxChars: validation.maxChars
        })
      );
      return;
    }

    this.lastMode = explicit ? 'remote' : 'local';
    this.hidePrompts();
    this.hideResult();
    this.activeStreamSourceText = validation.text;
    const seq = ++this.requestSeq;
    const requestId = `sp-remote-${crypto.randomUUID()}`;
    this.activeRemoteRequestId = requestId;
    this.setBusy(
      true,
      en ? 'Translating…' : 'Đang dịch…'
    );

    const stop = watchTranslationProgress(requestId, provider => {
      if (seq === this.requestSeq) this.setBusy(true, provider + '…');
    });
    const stopStream = watchTranslationStream(requestId, chunk => {
      if (seq !== this.requestSeq) return;
      if (chunk.translatedText) {
        const card = this.getEl<HTMLElement>('translate-result-card');
        const providerEl = this.getEl<HTMLElement>('lbl-translate-provider');
        const sourceEl = this.getEl<HTMLElement>('translate-source-preview');
        const outputEl = this.getEl<HTMLElement>('translate-output-text');
        this.lastTranslatedText = chunk.translatedText;
        if (providerEl) providerEl.textContent = chunk.providerLabel;
        if (sourceEl && sourceEl.textContent !== validation.text) {
          sourceEl.textContent = validation.text;
          void this.refreshReadings();
        }
        if (outputEl) outputEl.textContent = chunk.translatedText;
        card?.classList.remove('hidden');
      }
      this.renderVocab(chunk.vocab, validation.text);
      this.renderNuance(chunk.nuance);
    });
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'TRANSLATE_PAGE_TEXT',
        requestId,
        text: validation.text,
        sourceLanguage: this.deps.getSettings().sourceLang,
        targetLanguage: 'vi',
        mode: localOnly ? 'local_only' : explicit ? 'remote_fallback' : 'auto_local',
        allowRemoteFallback: explicit,
        bypassCache
      })) as PageTranslationResult | undefined;

      if (seq !== this.requestSeq) return;
      this.activeRemoteRequestId = null;
      this.setBusy(false);

      if (!response) {
        this.showError(formatPageTranslationError('REMOTE_ERROR', locale), { showRetry: true });
        return;
      }

      if (response.ok) {
        this.renderSuccess(response);
        return;
      }

      this.hideResult();
      if (response.code === 'CANCELLED') return;
      if (response.canDownloadLocal) this.getEl('translate-download-prompt')?.classList.remove('hidden');
      this.showError(response.error, {
        showRetry: response.code !== 'MISSING_API_KEY' && response.code !== 'AUTH_ERROR',
        showSettings: response.code === 'MISSING_API_KEY' || response.code === 'AUTH_ERROR'
      });
    } catch {
      if (seq !== this.requestSeq) return;
      this.activeRemoteRequestId = null;
      this.setBusy(false);
      this.showError(formatPageTranslationError('REMOTE_ERROR', locale), { showRetry: true });
    } finally {
      stop();
      stopStream();
    }
  }

  private async handleCopy(): Promise<void> {
    if (!this.lastTranslatedText) return;
    const btn = this.getEl<HTMLButtonElement>('btn-translate-copy');
    const en = this.isEn();
    const ok = await this.deps.copyText(this.lastTranslatedText);
    if (!btn) return;
    btn.textContent = ok ? (en ? 'Copied' : 'Đã chép') : (en ? 'Failed' : 'Lỗi');
    if (this.copyResetTimer) clearTimeout(this.copyResetTimer);
    this.copyResetTimer = setTimeout(() => {
      if (btn) btn.textContent = 'Copy';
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
    this.hideError();
    this.hideResult();
    this.hidePrompts();

    const avail = await this.refreshAvailability();
    const localOnly = this.localOnly ||
      this.deps.getSettings().pageOnlineConsent !== undefined;
    if (pending.promptDownload || avail === 'downloadable' || avail === 'downloading') {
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
    targetLanguage = 'vi'
  ): Promise<{ ok: true; availability: LocalTranslatorAvailability; sourceLanguage: string; targetLanguage: string }> {
    const candidates = detectChineseSourceCandidates('', sourceLanguage);
    const probe = await probeLocalTranslatorAvailability(
      getChromeTranslatorApi(),
      candidates,
      targetLanguage
    );
    return { ok: true, ...probe };
  }

  cancelBackgroundLocalTranslate(requestId: string): void {
    if (!requestId) return;
    this.cancelledBackgroundRequestIds.add(requestId);
    if (this.cancelledBackgroundRequestIds.size > 100) {
      const oldest = this.cancelledBackgroundRequestIds.values().next().value;
      if (oldest !== undefined) this.cancelledBackgroundRequestIds.delete(oldest);
    }
    const controller = this.backgroundLocalControllers.get(requestId);
    if (controller) {
      controller.abort();
      this.backgroundLocalControllers.delete(requestId);
    }
  }

  async handleBackgroundLocalTranslate(
    requestId: string,
    text: string,
    sourceLanguage?: string,
    targetLanguage = 'vi'
  ): Promise<PageTranslationResult> {
    if (this.cancelledBackgroundRequestIds.has(requestId)) {
      return {
        ok: false,
        requestId,
        code: 'CANCELLED',
        error: formatPageTranslationError('CANCELLED', this.getLocale())
      };
    }
    const controller = new AbortController();
    this.backgroundLocalControllers.set(requestId, controller);
    const candidates = detectChineseSourceCandidates(text, sourceLanguage);
    try {
      return await translateWithLocalTranslator(getChromeTranslatorApi(), {
        requestId,
        text,
        sourceCandidates: candidates,
        targetLanguage,
        allowDownload: false,
        locale: this.getLocale(),
        signal: controller.signal
      });
    } finally {
      if (this.backgroundLocalControllers.get(requestId) === controller) {
        this.backgroundLocalControllers.delete(requestId);
      }
    }
  }
}
