// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DictionaryEntry, DictionarySpanMatch } from '../src/shared/dictionary-types';
import {
  formatPageTranslationError,
  formatPageTranslationProviderLabel,
  type PageTranslationResult
} from '../src/shared/page-translation';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../src/shared/types';
import { WebLearningController, type WebLearningAdapter } from '../src/content-web/controller';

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
      annotateReading: async () => [[{text: '台灣', reading: 'tái wān'}, {text: p.textContent!.slice(2)}]],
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
      item: expect.objectContaining({word: '台灣', contextSentence: p.textContent, meaning: 'Đài Loan'})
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
});
