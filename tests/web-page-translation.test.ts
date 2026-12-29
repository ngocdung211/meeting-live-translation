// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DictionaryEntry, DictionarySpanMatch } from '../src/shared/dictionary-types';
import {
  formatPageTranslationError,
  formatPageTranslationProviderLabel,
  type PageTranslationResult
} from '../src/shared/page-translation';
import { DEFAULT_SETTINGS, type ExtensionSettings, type RuntimeMessage } from '../src/shared/types';
import {
  createRuntimeWebLearningAdapter,
  WebLearningController,
  type WebLearningAdapter
} from '../src/content-web/controller';

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function selectTextNode(node: Text, start: number, end: number): void {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  range.getClientRects = () =>
    [{ left: 20, top: 40, right: 160, bottom: 60, width: 140, height: 20 }] as unknown as DOMRectList;
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

function makeEntry(word: string, pinyin: string, meaning: string): DictionaryEntry {
  return {
    word,
    traditional: word,
    simplified: word,
    readings: [{ pinyin, source: 'cvdict', senses: [{ meaning }] }]
  };
}

function makeSpanMatch(word: string, entry: DictionaryEntry): DictionarySpanMatch {
  return { entry, matchedWord: word, start: 0, end: word.length, alternatives: [], characters: [] };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.getElementById('mbt-web-learning-host')?.remove();
  window.getSelection()?.removeAllRanges();
});

describe('In-page Selection Page Translation Card (TranslationCard + WebLearningController)', () => {
  it('opens Page Translation card for Chinese sentence selections, shows active provider, copy & retry, and dismisses cleanly', async () => {
    const p = document.createElement('p');
    p.textContent = '台灣的半導體產業發展非常迅速。';
    document.body.append(p);

    const copyText = vi.fn(async () => true);
    const translatePageText = vi.fn(async (req): Promise<PageTranslationResult> => ({
      ok: true,
      requestId: req.requestId,
      sourceText: req.text,
      translatedText: 'Ngành bán dẫn Đài Loan phát triển rất nhanh.',
      provider: 'local_translator',
      providerLabel: formatPageTranslationProviderLabel('local_translator', 'vi'),
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    }));

    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeSpanMatch('台灣', makeEntry('台灣', 'tái wān', 'Đài Loan'))),
      lookupWordOffline: async word => word === '台灣' ? makeEntry(word, 'tái wān', 'Đài Loan') : null,
      translatePageText,
      annotateReading: async ([text]) => [[{text: '台灣', reading: 'tái wān'}, {text: text.slice(2)}]],
      copyText
    };

    const settings = {...DEFAULT_SETTINGS, pageOnlineConsent: true};
    const ctrl = new WebLearningController({
      url: 'https://example.org/news',
      getSettings: () => settings,
      adapter,
      selectionDelayMs: 0
    });

    selectTextNode(p.firstChild as Text, 0, p.textContent.length);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const trigger = shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!;
    expect(trigger.hidden).toBe(false);

    trigger.click();
    await flush();

    expect(translatePageText).toHaveBeenCalledTimes(1);
    expect(translatePageText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '台灣的半導體產業發展非常迅速。',
        mode: 'auto_local'
      })
    );

    const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
    expect(card.hidden).toBe(false);
    expect(card.querySelector('.mbt-tr-provider')?.textContent).toContain('Local Translator');
    expect(card.querySelector('.mbt-tr-source')?.textContent).toBe('台灣的半導體產業發展非常迅速。');
    expect(card.querySelector('.mbt-tr-output')?.textContent).toBe(
      'Ngành bán dẫn Đài Loan phát triển rất nhanh.'
    );

    expect(card.querySelector('[data-pinyin]')?.textContent).toBe('台灣');
    settings.readingAppearance = { filterPinyin: true };
    const words: string[] = ['台湾'];
    vi.stubGlobal('chrome', { runtime: { sendMessage: async () => ({ok: true, words}) } });
    ctrl.updateSettings(settings);
    await flush();
    expect(card.querySelector('[data-pinyin]')).toBeNull();
    words.pop();
    ctrl.updateSettings(settings);
    await flush();
    expect(card.querySelector('[data-pinyin]')?.textContent).toBe('台灣');
    settings.cardPinyin = false;
    ctrl.updateSettings(settings);
    await flush();
    expect(card.querySelector('[data-pinyin]')).toBeNull();
    expect(translatePageText).toHaveBeenCalledTimes(1);

    const study = card.querySelector('details')!;
    study.open = true;
    await vi.waitFor(() => expect(study.textContent).toContain('tái wān'));
    expect(study.textContent).toContain('Đài Loan');
    expect(study.querySelectorAll('.mbt-tr-analysis button')).toHaveLength(2);
    const sendMessage = vi.fn(async () => ({ok: true}));
    vi.stubGlobal('chrome', {runtime: {sendMessage}});
    const save = study.querySelector<HTMLButtonElement>('.mbt-tr-analysis button')!;
    save.click();
    await flush();
    save.click();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'VOCABULARY_SAVE',
      item: expect.objectContaining({word: '台灣', contextSentence: '台灣的半導體產業發展非常迅速。', meaning: 'Đài Loan'})
    });
    vi.unstubAllGlobals();
    study.open = false;
    expect(card.querySelector('.mbt-tr-output')?.textContent).toBe('Ngành bán dẫn Đài Loan phát triển rất nhanh.');
    expect(translatePageText).toHaveBeenCalledTimes(1);

    // Copy control works
    card.querySelector<HTMLButtonElement>('.mbt-tr-copy')!.click();
    await flush();
    expect(copyText).toHaveBeenCalledWith('Ngành bán dẫn Đài Loan phát triển rất nhanh.');

    // Retry control works manually
    card.querySelector<HTMLButtonElement>('.mbt-tr-retry')!.click();
    await flush();
    expect(translatePageText).toHaveBeenCalledTimes(2);

    const explain = study.querySelector<HTMLButtonElement>('.mbt-tr-explain')!;
    explain.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(translatePageText).toHaveBeenCalledTimes(2);
    translatePageText.mockImplementationOnce(async req => ({
      ok: true, requestId: req.requestId, sourceText: req.text, provider: 'gemini',
      sourceLanguage: 'zh-Hant', targetLanguage: 'vi', providerLabel: 'Gemini',
      translatedText: 'Ngữ pháp'
    }));
    explain.click();
    await flush();
    expect(translatePageText.mock.calls[2][0].explain).toBe(true);
    expect(study.textContent).toContain('Ngữ pháp');
    expect(card.querySelector('.mbt-tr-output')?.textContent).toContain('Ngành bán dẫn');
    explain.click();

    // Escape closes unpinned card
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(card.hidden).toBe(true);
    await flush();
    expect(study.textContent).not.toContain('Ngành bán dẫn');

    ctrl.destroy();
  });

  it('enforces the 5,000 Unicode character limit without silent truncation or backend calls', async () => {
    const p = document.createElement('p');
    p.textContent = '𠀀'.repeat(5001);
    document.body.append(p);

    const translatePageText = vi.fn();
    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => null),
      lookupWordOffline: vi.fn(async () => null),
      translatePageText
    };

    const ctrl = new WebLearningController({
      url: 'https://example.org/long',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      selectionDelayMs: 0
    });

    selectTextNode(p.firstChild as Text, 0, p.textContent.length);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
    await flush();

    expect(translatePageText).not.toHaveBeenCalled();
    const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
    expect(card.hidden).toBe(false);
    expect(card.querySelector('.mbt-tr-error')?.textContent).toContain('5.000');

    ctrl.destroy();
  });

  it('ignores stale/cancelled responses when card closes or a newer translation supersedes it', async () => {
    const p = document.createElement('p');
    p.textContent = '第一段需要翻譯的中文句子。第二段需要翻譯的中文句子。';
    document.body.append(p);

    let resolveFirst!: (res: PageTranslationResult) => void;
    let resolveSecond!: (res: PageTranslationResult) => void;
    const cancelPageTranslation = vi.fn();
    const translatePageText = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<PageTranslationResult>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<PageTranslationResult>((resolve) => {
            resolveSecond = resolve;
          })
      );

    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => null),
      lookupWordOffline: vi.fn(async () => null),
      translatePageText,
      cancelPageTranslation
    };

    const ctrl = new WebLearningController({
      url: 'https://example.org/stale',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      selectionDelayMs: 0
    });

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const trigger = shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!;
    const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;

    // Trigger first translation, then close card before it resolves
    selectTextNode(p.firstChild as Text, 0, 12);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();
    trigger.click();
    await flush();

    card.querySelector<HTMLButtonElement>('.mbt-tr-close')!.click();
    expect(cancelPageTranslation).toHaveBeenCalledTimes(1);

    resolveFirst({
      ok: true,
      requestId: 'stale-1',
      sourceText: '第一段需要翻譯的中文句子。',
      translatedText: 'Stale output must stay hidden',
      provider: 'local_translator',
      providerLabel: 'Local Translator',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    });
    await flush();
    expect(card.hidden).toBe(true);

    // Trigger second translation; if card stays open it renders second result
    selectTextNode(p.firstChild as Text, 12, p.textContent.length);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();
    trigger.click();
    await flush();

    resolveSecond({
      ok: true,
      requestId: 'fresh-2',
      sourceText: '第二段需要翻譯的中文句子。',
      translatedText: 'Câu tiếng Trung thứ hai cần dịch.',
      provider: 'local_translator',
      providerLabel: 'Local Translator',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    });
    await flush();
    expect(card.hidden).toBe(false);
    expect(card.querySelector('.mbt-tr-output')?.textContent).toBe('Câu tiếng Trung thứ hai cần dịch.');

    ctrl.destroy();
  });

  it('offers Side Panel download button and explicit Gemini Remote Fallback without implicit remote transmission or key exposure', async () => {
    const settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      geminiApiKey: 'AIzaShouldNeverTouchContentScript'
    };

    const p = document.createElement('p');
    p.textContent = '這是一個測試句子，用來驗證離線翻譯。';
    document.body.append(p);

    const openTranslateInSidePanel = vi.fn(async () => {});
    const translatePageText = vi.fn(async (req): Promise<PageTranslationResult> => {
      if (req.mode === 'remote_fallback') {
        expect(req.allowRemoteFallback).toBe(true);
        return {
          ok: false,
          requestId: req.requestId,
          code: 'RATE_LIMITED',
          error: formatPageTranslationError('RATE_LIMITED', 'vi', { retryAfterMs: 10_000 }),
          retryAfterMs: 10_000
        };
      }
      return {
        ok: false,
        requestId: req.requestId,
        code: 'LOCAL_DOWNLOADABLE',
        error: formatPageTranslationError('LOCAL_DOWNLOADABLE', 'vi'),
        availability: 'downloadable',
        canDownloadLocal: true,
        canOfferRemoteFallback: true
      };
    });

    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => null),
      lookupWordOffline: vi.fn(async () => null),
      translatePageText,
      openTranslateInSidePanel
    };

    const ctrl = new WebLearningController({
      url: 'https://example.org/dl',
      getSettings: () => settings,
      adapter,
      selectionDelayMs: 0
    });

    selectTextNode(p.firstChild as Text, 0, p.textContent.length);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
    await flush();

    // Only local request ran; zero remote transmission occurred
    expect(translatePageText).toHaveBeenCalledTimes(1);
    const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
    expect(shadow.innerHTML).not.toContain('AIzaShouldNeverTouchContentScript');

    // Open Side Panel button sends handoff request
    const openPanelBtn = card.querySelector<HTMLButtonElement>('.mbt-tr-open-panel')!;
    expect(openPanelBtn.hidden).toBe(false);
    openPanelBtn.click();
    await flush();
    expect(openTranslateInSidePanel).toHaveBeenCalledWith({
      text: '這是一個測試句子，用來驗證離線翻譯。',
      sourceLanguage: 'zh-TW',
      targetLanguage: 'vi',
      promptDownload: true
    });

    // Explicit Remote Fallback click sends remote_fallback with consent, handles 429 cleanly with zero auto-retry
    const remoteBtn = card.querySelector<HTMLButtonElement>('.mbt-tr-remote-btn')!;
    expect(remoteBtn.hidden).toBe(false);
    remoteBtn.click();
    await flush();
    expect(translatePageText).toHaveBeenCalledTimes(2);
    expect(card.querySelector('.mbt-tr-error')?.textContent).toContain('429');

    ctrl.destroy();
  });

  it('allows switching between LookupPopup (for short word selection) and Page Translation card', async () => {
    const p = document.createElement('p');
    p.textContent = '銀行';
    document.body.append(p);

    const bankEntry = makeEntry('銀行', 'yín háng', 'ngân hàng');
    const translatePageText = vi.fn(async (req): Promise<PageTranslationResult> => ({
      ok: true,
      requestId: req.requestId,
      sourceText: req.text,
      translatedText: 'Ngân hàng',
      provider: 'local_translator',
      providerLabel: 'Local Translator (Trên thiết bị)',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    }));

    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeSpanMatch('銀行', bankEntry)),
      lookupWordOffline: vi.fn(async () => bankEntry),
      translatePageText
    };

    const ctrl = new WebLearningController({
      url: 'https://example.org/switch',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      selectionDelayMs: 0
    });

    selectTextNode(p.firstChild as Text, 0, 2);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
    await flush();

    // Short word opens LookupPopup first
    const popup = shadow.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);
    expect(popup.querySelector('strong')?.textContent).toBe('銀行');

    // Switch button inside LookupPopup switches to Page Translation card
    const switchBtn = popup.querySelector<HTMLButtonElement>('.mbt-lookup-to-translate')!;
    expect(switchBtn).not.toBeNull();
    switchBtn.click();
    await flush();

    const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
    expect(popup.hidden).toBe(true);
    expect(card.hidden).toBe(false);
    expect(card.querySelector('.mbt-tr-output')?.textContent).toBe('Ngân hàng');

    ctrl.destroy();
  });

  it('keeps a pinned TranslationCard open when performing Alt+Hover LookupPopup, while closing unpinned TranslationCard (US17)', async () => {
    const passage = document.createElement('p');
    passage.textContent = '台灣的半導體產業發展非常迅速。';
    const wordEl = document.createElement('p');
    wordEl.textContent = '潛力';
    document.body.append(passage, wordEl);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(wordEl);
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: wordEl.firstChild as Text, offset: 0 })
    });

    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeSpanMatch('潛力', makeEntry('潛力', 'qián lì', 'tiềm năng'))),
      lookupWordOffline: vi.fn(async () => null),
      translatePageText: vi.fn(async (req): Promise<PageTranslationResult> => ({
        ok: true,
        requestId: req.requestId,
        sourceText: req.text,
        translatedText: 'Ngành bán dẫn Đài Loan phát triển rất nhanh.',
        provider: 'local_translator',
        providerLabel: 'Local Translator',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi'
      }))
    };

    const ctrl = new WebLearningController({
      url: 'https://example.org/pinned',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      hoverDelayMs: 0,
      selectionDelayMs: 0
    });

    selectTextNode(passage.firstChild as Text, 0, passage.textContent.length);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
    await flush();

    const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
    const popup = shadow.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(card.hidden).toBe(false);

    // Pin the TranslationCard, then Alt+Hover over '潛力'
    card.querySelector<HTMLButtonElement>('.mbt-tr-pin')!.click();
    expect(card.querySelector('.mbt-tr-pin')?.getAttribute('aria-pressed')).toBe('true');

    wordEl.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await flush();

    expect(popup.hidden).toBe(false);
    expect(card.hidden).toBe(false);

    // Unpin the card, close hover popup, then Alt+Hover again -> unpinned card closes
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false }));
    card.querySelector<HTMLButtonElement>('.mbt-tr-pin')!.click();
    wordEl.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await flush();

    expect(popup.hidden).toBe(false);
    expect(card.hidden).toBe(true);

    ctrl.destroy();
  });

  it('streams 3-section TranslationCard live, preserves saved vocab state, copies plain text only, and ignores stale chunks', async () => {
    const listeners: Array<(msg: RuntimeMessage) => void> = [];
    const sendMessage = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage,
        onMessage: {
          addListener: (cb: (msg: RuntimeMessage) => void) => listeners.push(cb),
          removeListener: (cb: (msg: RuntimeMessage) => void) => {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          }
        }
      }
    });

    const p = document.createElement('p');
    p.textContent = '這家店很有儀式感，而且CP值很高。';
    document.body.append(p);

    let activeReqId = '';
    let resolveTranslate!: (res: PageTranslationResult) => void;
    const copyText = vi.fn(async () => true);

    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => null),
      lookupWordOffline: vi.fn(async () => null),
      copyText,
      translatePageText: vi.fn((req) => {
        activeReqId = req.requestId;
        return new Promise<PageTranslationResult>((resolve) => {
          resolveTranslate = resolve;
        });
      })
    };

    const settings: ExtensionSettings = { ...DEFAULT_SETTINGS, uiLocale: 'en', pageOnlineConsent: true };
    const ctrl = new WebLearningController({
      url: 'https://example.org/stream',
      getSettings: () => settings,
      adapter,
      selectionDelayMs: 0
    });

    selectTextNode(p.firstChild as Text, 0, p.textContent.length);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
    await flush();

    const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
    expect(card.querySelector<HTMLElement>('.mbt-tr-vocab')!.hidden).toBe(true);
    expect(card.querySelector<HTMLElement>('.mbt-tr-nuance')!.hidden).toBe(true);

    // First streaming chunk reveals translation + vocab + nuance
    listeners.forEach((cb) =>
      cb({
        type: 'PAGE_TRANSLATION_STREAM',
        requestId: activeReqId,
        providerLabel: 'Gemini · gemini-3.1-flash-lite',
        translatedText: 'Quán này rất có sự chỉn chu,',
        vocab: [{ word: '儀式感', pinyin: 'yí shì gǎn', meaning: 'sự chỉn chu / lãng mạn' }],
        nuance: 'Khen trải nghiệm tinh tế.'
      })
    );

    expect(card.querySelector<HTMLElement>('.mbt-tr-loading')!.hidden).toBe(true);
    expect(card.querySelector('.mbt-tr-output')?.textContent).toBe('Quán này rất có sự chỉn chu,');
    expect(card.querySelector('.mbt-tr-provider')?.textContent).toContain('Gemini');
    expect(card.querySelector<HTMLElement>('.mbt-tr-vocab')!.hidden).toBe(false);
    expect(card.querySelector('.mbt-tr-vocab-header')?.textContent).toBe('Key Vocabulary');
    expect(card.querySelector<HTMLElement>('.mbt-tr-nuance')!.hidden).toBe(false);
    expect(card.querySelector('.mbt-tr-nuance-label')?.textContent).toBe('Implied Meaning');

    // Save vocab word mid-stream
    const firstSaveBtn = card.querySelector<HTMLButtonElement>('.mbt-tr-vocab-save')!;
    firstSaveBtn.click();
    await flush();
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'VOCABULARY_SAVE',
      item: {
        word: '儀式感',
        pinyin: 'yí shì gǎn',
        meaning: 'sự chỉn chu / lãng mạn',
        contextSentence: '這家店很有儀式感，而且CP值很高。'
      }
    });
    expect(firstSaveBtn.textContent).toBe('Saved');
    expect(firstSaveBtn.disabled).toBe(true);

    // Second streaming chunk adds second word; first word stays Saved
    listeners.forEach((cb) =>
      cb({
        type: 'PAGE_TRANSLATION_STREAM',
        requestId: activeReqId,
        providerLabel: 'Gemini · gemini-3.1-flash-lite',
        translatedText: 'Quán này rất có sự chỉn chu, lại còn rất đáng tiền.',
        vocab: [
          { word: '儀式感', pinyin: 'yí shì gǎn', meaning: 'sự chỉn chu / lãng mạn' },
          { word: 'CP值', pinyin: 'CP zhí', meaning: 'tỉ lệ giá trị / giá cả' }
        ],
        nuance: 'Khen cả cảm xúc lẫn giá tiền.'
      })
    );
    const saveBtns = card.querySelectorAll<HTMLButtonElement>('.mbt-tr-vocab-save');
    expect(saveBtns).toHaveLength(2);
    expect(saveBtns[0].disabled).toBe(true);
    expect(saveBtns[0].textContent).toBe('Saved');
    expect(saveBtns[1].disabled).toBe(false);

    // Copy copies plain translation only
    card.querySelector<HTMLButtonElement>('.mbt-tr-copy')!.click();
    await flush();
    expect(copyText).toHaveBeenCalledWith('Quán này rất có sự chỉn chu, lại còn rất đáng tiền.');

    // Final result preserves Saved button and renames Deep Explain
    resolveTranslate({
      ok: true,
      requestId: activeReqId,
      sourceText: '這家店很有儀式感，而且CP值很高。',
      translatedText: 'Quán này rất có sự chỉn chu, lại còn rất đáng tiền.',
      vocab: [
        { word: '儀式感', pinyin: 'yí shì gǎn', meaning: 'sự chỉn chu / lãng mạn' },
        { word: 'CP值', pinyin: 'CP zhí', meaning: 'tỉ lệ giá trị / giá cả' }
      ],
      nuance: 'Khen cả cảm xúc lẫn giá tiền.',
      provider: 'gemini',
      providerLabel: 'Gemini · gemini-3.1-flash-lite',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    });
    await flush();
    expect(card.querySelector('.mbt-tr-explain')?.textContent).toBe('Deep Explain · Gemini');
    expect(card.querySelectorAll<HTMLButtonElement>('.mbt-tr-vocab-save')[0].textContent).toBe('Saved');

    // Closing removes stream listener and hides study sections
    card.querySelector<HTMLButtonElement>('.mbt-tr-close')!.click();
    expect(listeners).toHaveLength(0);
    expect(card.querySelector<HTMLElement>('.mbt-tr-vocab')!.hidden).toBe(true);
    expect(card.querySelector<HTMLElement>('.mbt-tr-nuance')!.hidden).toBe(true);

    ctrl.destroy();
  });

  it('shows Local Translator action bar according to pageOnlineConsent and local_only/localOnlySites, and opens AI settings on key errors', async () => {
    const cases: Array<{
      label: string;
      settings: Partial<ExtensionSettings>;
      url?: string;
      expectAi: boolean;
      expectPrioritize: boolean;
      expectSettings: boolean;
    }> = [
      {
        label: 'consent undefined',
        settings: { pageOnlineConsent: undefined, pageTranslationMode: 'auto_local' },
        expectAi: true,
        expectPrioritize: true,
        expectSettings: false
      },
      {
        label: 'consent true',
        settings: { pageOnlineConsent: true, pageTranslationMode: 'auto_local' },
        expectAi: true,
        expectPrioritize: true,
        expectSettings: false
      },
      {
        label: 'consent false',
        settings: { pageOnlineConsent: false, pageTranslationMode: 'auto_local' },
        expectAi: false,
        expectPrioritize: false,
        expectSettings: true
      },
      {
        label: 'global local_only',
        settings: { pageOnlineConsent: true, pageTranslationMode: 'local_only' },
        expectAi: false,
        expectPrioritize: false,
        expectSettings: false
      },
      {
        label: 'site in localOnlySites',
        settings: { pageOnlineConsent: true, pageTranslationMode: 'auto_local', localOnlySites: ['localhost'] },
        expectAi: false,
        expectPrioritize: false,
        expectSettings: false
      }
    ];

    for (const c of cases) {
      document.body.replaceChildren();
      const p = document.createElement('p');
      p.textContent = '台灣的半導體產業發展非常迅速。';
      document.body.append(p);

      const openSettingsInSidePanel = vi.fn();
      const translatePageText = vi.fn(async (req): Promise<PageTranslationResult> => ({
        ok: true,
        requestId: req.requestId,
        sourceText: req.text,
        translatedText: 'Ngành bán dẫn Đài Loan.',
        provider: 'local_translator',
        providerLabel: 'Local Translator',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi'
      }));

      const ctrl = new WebLearningController({
        url: c.url ?? 'https://example.org/news',
        getSettings: () => ({ ...DEFAULT_SETTINGS, ...c.settings }),
        adapter: {
          lookupSpan: vi.fn(async () => null),
          lookupWordOffline: vi.fn(async () => null),
          translatePageText,
          openSettingsInSidePanel
        },
        selectionDelayMs: 0
      });

      selectTextNode(p.firstChild as Text, 0, p.textContent.length);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();

      const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
      shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
      await flush();

      const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
      const aiBtn = card.querySelector<HTMLButtonElement>('.mbt-tr-ai-btn')!;
      const prioritizeBtn = card.querySelector<HTMLButtonElement>('.mbt-tr-prioritize-ai-btn')!;
      const modeSelect = card.querySelector<HTMLSelectElement>('.mbt-tr-mode-select')!;

      expect(!aiBtn.hidden, `${c.label}: aiBtn`).toBe(c.expectAi);
      expect(!prioritizeBtn.hidden, `${c.label}: prioritizeBtn`).toBe(c.expectPrioritize);
      expect(card.querySelector('.mbt-tr-translation-settings-btn')).toBeNull();
      expect(modeSelect.hidden).toBe(false);
      expect(card.querySelector('.mbt-tr-explain')?.textContent).toBe('Giải thích sâu hơn · Gemini');

      if (c.expectPrioritize) {
        prioritizeBtn.click();
        expect(openSettingsInSidePanel).toHaveBeenCalledWith('page_translation');
      }
      if (c.expectAi) {
        aiBtn.click();
        await flush();
        expect(translatePageText).toHaveBeenLastCalledWith(
          expect.objectContaining({ mode: 'remote_fallback', allowRemoteFallback: true })
        );
      }
      ctrl.destroy();
    }

    // MISSING_API_KEY and AUTH_ERROR show Open AI Settings button
    for (const code of ['MISSING_API_KEY', 'AUTH_ERROR'] as const) {
      document.body.replaceChildren();
      const p = document.createElement('p');
      p.textContent = '台灣的半導體產業發展非常迅速。';
      document.body.append(p);
      const openSettingsInSidePanel = vi.fn();
      const ctrl = new WebLearningController({
        url: 'https://example.org/key-err',
        getSettings: () => ({ ...DEFAULT_SETTINGS, pageOnlineConsent: true }),
        adapter: {
          lookupSpan: vi.fn(async () => null),
          lookupWordOffline: vi.fn(async () => null),
          openSettingsInSidePanel,
          translatePageText: vi.fn(async (req): Promise<PageTranslationResult> => ({
            ok: false,
            requestId: req.requestId,
            code,
            error: formatPageTranslationError(code, 'vi')
          }))
        },
        selectionDelayMs: 0
      });

      selectTextNode(p.firstChild as Text, 0, p.textContent.length);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();
      const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
      shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
      await flush();

      const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
      const openAiBtn = card.querySelector<HTMLButtonElement>('.mbt-tr-open-ai-settings-btn')!;
      expect(openAiBtn.hidden).toBe(false);
      expect(card.querySelector<HTMLButtonElement>('.mbt-tr-retry')!.hidden).toBe(true);
      openAiBtn.click();
      expect(openSettingsInSidePanel).toHaveBeenCalledWith('ai');
      ctrl.destroy();
    }
  });

  it('runtime adapter sends OPEN_SETTINGS_IN_SIDEPANEL and forwards fromCaptionSurface', async () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const adapter = createRuntimeWebLearningAdapter();
    await adapter.openSettingsInSidePanel?.('ai');
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'OPEN_SETTINGS_IN_SIDEPANEL',
      section: 'ai'
    });
    await adapter.translatePageText?.({
      requestId: 'r-cap-1',
      text: '你好',
      fromCaptionSurface: true
    });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'TRANSLATE_PAGE_TEXT',
        requestId: 'r-cap-1',
        fromCaptionSurface: true
      })
    );
    await adapter.grantOnlineTranslationConsent?.('google_first');
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'GRANT_ONLINE_TRANSLATION_CONSENT',
      pageTranslationMode: 'google_first'
    });
  });

  it('reveals Selection Lookup trigger and opens TranslationCard directly for non-Chinese text when sourceLang is en/auto/ja', async () => {
    for (const sourceLang of ['en', 'auto', 'ja']) {
      document.body.replaceChildren();
      const p = document.createElement('p');
      p.textContent = 'semiconductor';
      document.body.append(p);

      const lookupSpan = vi.fn(async () => null);
      const translatePageText = vi.fn(async (req): Promise<PageTranslationResult> => ({
        ok: true,
        requestId: req.requestId,
        sourceText: req.text,
        translatedText: '半導體',
        provider: 'local_translator',
        providerLabel: 'Local Translator',
        sourceLanguage: sourceLang,
        targetLanguage: 'zh-TW'
      }));

      const ctrl = new WebLearningController({
        url: 'https://example.org/en',
        getSettings: () => ({
          ...DEFAULT_SETTINGS,
          uiLocale: 'en',
          sourceLang,
          targetLang: 'zh-TW'
        }),
        adapter: {
          lookupSpan,
          lookupWordOffline: vi.fn(async () => null),
          translatePageText
        },
        selectionDelayMs: 0
      });

      selectTextNode(p.firstChild as Text, 0, p.textContent.length);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();

      const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
      const trigger = shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!;
      expect(trigger.hidden, `sourceLang=${sourceLang}`).toBe(false);
      expect(trigger.getAttribute('aria-label')).toBe('Translate selected text');

      trigger.click();
      await flush();

      expect(lookupSpan).not.toHaveBeenCalled();
      expect(translatePageText).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'semiconductor',
          sourceLanguage: sourceLang,
          targetLanguage: 'zh-TW',
          mode: 'auto_local'
        })
      );
      expect(shadow.querySelector<HTMLElement>('.mbt-lookup')!.hidden).toBe(true);
      const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
      expect(card.hidden).toBe(false);
      expect(card.querySelector('.mbt-tr-output')?.textContent).toBe('半導體');
      expect(card.querySelector('.mbt-tr-output')?.getAttribute('lang')).toBe('zh-Hant');

      ctrl.destroy();
    }
  });

  it('ignores noisy non-Chinese selections (URLs, numbers, punctuation-only, single-char) while allowing meaningful short text', async () => {
    const noisySamples = [
      'https://example.com/articles/123?ref=top',
      'http://localhost:3000/test',
      'www.nytimes.com',
      'github.com/ngocdung211/meeting-live-translation',
      'example.com',
      '12345',
      '3.14159',
      '$100.00',
      '2026-12-27',
      '40%',
      '+886-912-345-678',
      '...',
      '!!!',
      '—',
      '()[]{}',
      'a',
      'I'
    ];
    const validSamples = ['AI', 'Node.js', 'Visit https://example.com now', 'café'];

    const p = document.createElement('p');
    document.body.append(p);
    const ctrl = new WebLearningController({
      url: 'https://example.org/noise',
      getSettings: () => ({
        ...DEFAULT_SETTINGS,
        uiLocale: 'en',
        sourceLang: 'en',
        targetLang: 'zh-TW'
      }),
      adapter: {
        lookupSpan: vi.fn(async () => null),
        lookupWordOffline: vi.fn(async () => null),
        translatePageText: vi.fn()
      },
      selectionDelayMs: 0
    });

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const trigger = shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!;

    for (const sample of noisySamples) {
      p.textContent = sample;
      selectTextNode(p.firstChild as Text, 0, sample.length);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();
      expect(trigger.hidden, `should suppress noisy: ${sample}`).toBe(true);
    }

    for (const sample of validSamples) {
      p.textContent = sample;
      selectTextNode(p.firstChild as Text, 0, sample.length);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();
      expect(trigger.hidden, `should allow valid: ${sample}`).toBe(false);
    }

    ctrl.destroy();
  });

  it('suppresses floating trigger on pure non-Chinese selection when sourceLang is zh-TW or zh-CN and hides an active trigger when switching to Chinese source', async () => {
    const p = document.createElement('p');
    p.textContent = 'Semiconductor supply chain resilience';
    document.body.append(p);

    let settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      uiLocale: 'vi',
      sourceLang: 'en',
      targetLang: 'zh-TW'
    };
    const ctrl = new WebLearningController({
      url: 'https://example.org/zh-gate',
      getSettings: () => settings,
      adapter: {
        lookupSpan: vi.fn(async () => null),
        lookupWordOffline: vi.fn(async () => null),
        translatePageText: vi.fn()
      },
      selectionDelayMs: 0
    });

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const trigger = shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!;

    // Active when sourceLang is en (Vietnamese Interface Language label check too)
    selectTextNode(p.firstChild as Text, 0, p.textContent.length);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();
    expect(trigger.hidden).toBe(false);
    expect(trigger.getAttribute('aria-label')).toBe('Dịch đoạn văn bản đã chọn');

    // Switching to zh-TW hides the active non-Chinese trigger immediately
    settings = { ...settings, sourceLang: 'zh-TW', targetLang: 'vi' };
    ctrl.updateSettings(settings);
    expect(trigger.hidden).toBe(true);

    // Selecting pure non-Chinese text while in zh-TW or zh-CN stays hidden
    for (const sourceLang of ['zh-TW', 'zh-CN']) {
      settings = { ...settings, sourceLang, targetLang: 'vi' };
      ctrl.updateSettings(settings);
      selectTextNode(p.firstChild as Text, 0, p.textContent.length);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();
      expect(trigger.hidden, `sourceLang=${sourceLang}`).toBe(true);
    }

    ctrl.destroy();
  });

  it('replaces Translation settings button with inline mode select that allows native mousedown, persists mode, and re-translates immediately', async () => {
    const p = document.createElement('p');
    p.textContent = '台灣的半導體產業發展非常迅速。';
    document.body.append(p);

    const settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      uiLocale: 'vi',
      pageOnlineConsent: true,
      pageTranslationMode: 'ai_first'
    };
    const sendMessage = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const translatePageText = vi.fn(async (req): Promise<PageTranslationResult> => ({
      ok: true,
      requestId: req.requestId,
      sourceText: req.text,
      translatedText: `Translated (${settings.pageTranslationMode}/${req.mode})`,
      provider: settings.pageTranslationMode === 'local_only' ? 'local_translator' : 'gemini',
      providerLabel: 'Provider',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    }));

    const ctrl = new WebLearningController({
      url: 'https://example.org/mode-select',
      getSettings: () => settings,
      adapter: {
        lookupSpan: vi.fn(async () => null),
        lookupWordOffline: vi.fn(async () => null),
        translatePageText
      },
      selectionDelayMs: 0
    });

    selectTextNode(p.firstChild as Text, 0, p.textContent.length);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
    await flush();

    const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
    expect(card.querySelector('.mbt-tr-translation-settings-btn')).toBeNull();

    const select = card.querySelector<HTMLSelectElement>('.mbt-tr-mode-select')!;
    expect(select).not.toBeNull();
    expect(select.hidden).toBe(false);
    expect(select.value).toBe('ai_first');
    expect(Array.from(select.options).map((opt) => [opt.value, opt.textContent])).toEqual([
      ['ai_first', 'Gemini Translate'],
      ['google_first', 'Google Translate'],
      ['auto_local', 'Ưu tiên trên thiết bị'],
      ['local_only', 'Chỉ trên thiết bị']
    ]);

    // mousedown on <select> must NOT be prevented so native dropdown opens
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    select.dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(false);

    // Switching mode persists via UPDATE_CONTENT_SETTINGS and immediately re-translates
    select.value = 'local_only';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'UPDATE_CONTENT_SETTINGS',
      patch: { pageTranslationMode: 'local_only' }
    });
    expect(translatePageText).toHaveBeenCalledTimes(2);
    expect(translatePageText).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: 'local_only' })
    );

    // Switching to google_first persists and re-translates via auto_local request (coordinator reads stored mode)
    select.value = 'google_first';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'UPDATE_CONTENT_SETTINGS',
      patch: { pageTranslationMode: 'google_first' }
    });
    expect(translatePageText).toHaveBeenCalledTimes(3);
    expect(translatePageText).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: 'auto_local' })
    );

    // Localized zh-TW labels
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-TW');
    settings.uiLocale = 'en';
    ctrl.updateSettings(settings);
    expect(Array.from(select.options).map((opt) => [opt.value, opt.textContent])).toEqual([
      ['ai_first', 'Gemini 翻譯'],
      ['google_first', 'Google Translate'],
      ['auto_local', '本機優先'],
      ['local_only', '僅限本機']
    ]);

    ctrl.destroy();
  });

  it('renders inline consent disclosure on CONSENT_REQUIRED without download prompt, rejects synthetic clicks, and grants consent + re-translates on trusted click', async () => {
    const p = document.createElement('p');
    p.textContent = '台灣的半導體產業發展非常迅速。';
    document.body.append(p);

    let settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      uiLocale: 'vi',
      pageOnlineConsent: undefined,
      pageHostedConsent: undefined,
      pageTranslationMode: 'ai_first'
    };

    const grantOnlineTranslationConsent = vi.fn(async (mode) => {
      settings = {
        ...settings,
        pageOnlineConsent: true,
        pageHostedConsent: true,
        ...(mode ? { pageTranslationMode: mode } : {})
      };
      return {
        ...settings
      };
    });
    const sendMessage = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const translatePageText = vi.fn(async (req): Promise<PageTranslationResult> => {
      if (!settings.pageOnlineConsent) {
        return {
          ok: false,
          requestId: req.requestId,
          code: 'CONSENT_REQUIRED',
          error: formatPageTranslationError('CONSENT_REQUIRED', settings.uiLocale),
          canDownloadLocal: true
        };
      }
      return {
        ok: true,
        requestId: req.requestId,
        sourceText: req.text,
        translatedText: 'Ngành bán dẫn Đài Loan phát triển rất nhanh.',
        provider: 'gemini',
        providerLabel: 'Gemini Translate',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi'
      };
    });

    const ctrl = new WebLearningController({
      url: 'https://example.org/consent',
      getSettings: () => settings,
      adapter: {
        lookupSpan: vi.fn(async () => null),
        lookupWordOffline: vi.fn(async () => null),
        translatePageText,
        openTranslateInSidePanel: vi.fn(),
        grantOnlineTranslationConsent
      },
      selectionDelayMs: 0
    });

    selectTextNode(p.firstChild as Text, 0, p.textContent.length);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
    await flush();

    const card = shadow.querySelector<HTMLElement>('.mbt-tr-card')!;
    const consentBox = card.querySelector<HTMLElement>('.mbt-tr-consent')!;
    const allowBtn = card.querySelector<HTMLButtonElement>('.mbt-tr-allow-consent')!;
    const openPanelBtn = card.querySelector<HTMLButtonElement>('.mbt-tr-open-panel')!;
    const errorEl = card.querySelector<HTMLElement>('.mbt-tr-error')!;

    expect(consentBox).not.toBeNull();
    expect(consentBox.hidden).toBe(false);
    expect(errorEl.hidden).toBe(true);
    expect(openPanelBtn.hidden).toBe(true);
    expect(consentBox.textContent).toMatch(/ngẫu nhiên|random installation ID/i);
    expect(consentBox.textContent).toMatch(/người đánh giá của Google|Google reviewers/i);
    expect(consentBox.textContent).toMatch(/cá nhân|personal/i);
    expect(allowBtn.textContent).toBe('Cho phép Gemini Translate');

    // Synthetic click (isTrusted: false) MUST be rejected
    const syntheticClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    allowBtn.dispatchEvent(syntheticClick);
    await flush();
    expect(grantOnlineTranslationConsent).not.toHaveBeenCalled();
    expect(translatePageText).toHaveBeenCalledTimes(1);
    expect(consentBox.hidden).toBe(false);

    // Switching to google_first updates inline allow button label
    const select = card.querySelector<HTMLSelectElement>('.mbt-tr-mode-select')!;
    settings = { ...settings, uiLocale: 'en', pageTranslationMode: 'google_first' };
    select.value = 'google_first';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(allowBtn.textContent).toBe('Allow Online Translate');

    // zh-TW localization check
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-TW');
    settings = { ...settings, uiLocale: 'en', pageTranslationMode: 'ai_first' };
    ctrl.updateSettings(settings);
    expect(allowBtn.textContent).toBe('允許 Gemini 翻譯');
    expect(consentBox.textContent).toContain('隨機安裝識別碼');
    expect(consentBox.textContent).toContain('Google 審查人員');
    vi.restoreAllMocks();

    // Restore vi/ai_first and dispatch a trusted click
    settings = { ...settings, uiLocale: 'vi', pageTranslationMode: 'ai_first' };
    ctrl.updateSettings(settings);
    const trustedClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    Object.defineProperty(trustedClick, 'isTrusted', { value: true });
    allowBtn.dispatchEvent(trustedClick);
    await flush();

    expect(grantOnlineTranslationConsent).toHaveBeenCalledWith('ai_first');
    expect(consentBox.hidden).toBe(true);
    expect(card.querySelector('.mbt-tr-output')?.textContent).toBe(
      'Ngành bán dẫn Đài Loan phát triển rất nhanh.'
    );

    ctrl.destroy();
  });
});
