// @vitest-environment happy-dom
import { Window as HappyWindow } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CaptionSentenceTranslator,
  type CaptionSentenceTranslatorAdapter
} from '../src/shared/caption-sentence-translator';
import type { PageTranslationResult } from '../src/shared/page-translation';
import { FloatingSubtitleOverlay } from '../src/content-meet/floating-overlay';
import { DEFAULT_SETTINGS, type ExtensionSettings, type TranscriptSegment } from '../src/shared/types';
import { pickCaptionSettings, type CaptionSettings } from '../src/shared/content-settings';

function makeSettings(overrides: Partial<ExtensionSettings> = {}): CaptionSettings {
  return pickCaptionSettings({ ...DEFAULT_SETTINGS, ...overrides });
}

function makeRect(top: number, left = 40): DOMRect {
  return {
    left,
    top,
    right: left + 300,
    bottom: top + 40,
    width: 300,
    height: 40,
    x: left,
    y: top,
    toJSON: () => ({})
  } as DOMRect;
}

function makeItem(
  sourceText: string,
  options?: { plainOnly?: boolean; withRubyNoise?: boolean; doc?: Document; top?: number }
): HTMLElement {
  const doc = options?.doc ?? document;
  const item = doc.createElement('div');
  item.className = 'mbt-item';
  if (!options?.plainOnly) {
    item.dataset.sourceText = sourceText;
  }
  const srcWrap = doc.createElement('div');
  srcWrap.className = 'mbt-src-wrap';
  if (options?.withRubyNoise) {
    const line = doc.createElement('div');
    line.className = 'mbt-zh-line';
    const word = doc.createElement('span');
    word.className = 'mbt-word';
    word.innerHTML =
      '<span class="mbt-py">nǐ hǎo</span><span class="mbt-hz">你好</span><span class="mbt-gloss">xin chào</span>';
    line.append(word);
    srcWrap.append(line);
  } else {
    const plain = doc.createElement('div');
    plain.className = 'mbt-plain-src';
    plain.textContent = sourceText;
    srcWrap.append(plain);
  }
  item.append(srcWrap);
  item.getBoundingClientRect = () => makeRect(options?.top ?? 100);
  return item;
}

function makeMockAdapter(): CaptionSentenceTranslatorAdapter & {
  translatePageText: ReturnType<typeof vi.fn<CaptionSentenceTranslatorAdapter['translatePageText']>>;
  cancelPageTranslation: ReturnType<typeof vi.fn<NonNullable<CaptionSentenceTranslatorAdapter['cancelPageTranslation']>>>;
  openTranslateInSidePanel: ReturnType<typeof vi.fn<NonNullable<CaptionSentenceTranslatorAdapter['openTranslateInSidePanel']>>>;
  annotateReading: ReturnType<typeof vi.fn>;
  lookupWordOffline: ReturnType<typeof vi.fn>;
} {
  return {
    translatePageText: vi.fn<CaptionSentenceTranslatorAdapter['translatePageText']>(async (req) => ({
      ok: true,
      requestId: req.requestId,
      sourceText: req.text,
      translatedText: 'Xin chào thế giới',
      provider: 'gemini',
      providerLabel: 'Gemini',
      sourceLanguage: 'zh',
      targetLanguage: 'vi'
    } satisfies PageTranslationResult)),
    cancelPageTranslation: vi.fn<NonNullable<CaptionSentenceTranslatorAdapter['cancelPageTranslation']>>(),
    openTranslateInSidePanel: vi.fn<NonNullable<CaptionSentenceTranslatorAdapter['openTranslateInSidePanel']>>(),
    annotateReading: vi.fn(async (texts: string[]) => texts.map((text) => [{ text }])),
    lookupWordOffline: vi.fn(async () => null)
  };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('CaptionSentenceTranslator', () => {
  it('triggers ai_first translation with fromCaptionSurface and clean sourceText on Alt+Shift hover dwell', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const mount = document.createElement('div');
    const item = makeItem('你好世界', { withRubyNoise: true });
    container.append(item);
    document.body.append(container, mount);

    const adapter = makeMockAdapter();
    const translator = new CaptionSentenceTranslator(
      container,
      mount,
      () => makeSettings({ sentenceShortcut: 'alt_shift' }),
      { hoverDelayMs: 500, adapter }
    );

    const target = item.querySelector('.mbt-hz')!;
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    expect(adapter.translatePageText).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(499);
    expect(adapter.translatePageText).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await flush();

    expect(adapter.translatePageText).toHaveBeenCalledTimes(1);
    expect(adapter.translatePageText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '你好世界',
        mode: 'ai_first',
        fromCaptionSurface: true
      })
    );
    expect(translator.isOpen()).toBe(true);
    const card = mount.querySelector<HTMLElement>('.mbt-tr-card')!;
    expect(card.hidden).toBe(false);
    expect(card.textContent).toContain('Xin chào thế giới');

    translator.dispose();
  });

  it('falls back to .mbt-plain-src textContent when dataset.sourceText is absent and ignores empty items', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const mount = document.createElement('div');
    const emptyItem = makeItem('   ', { plainOnly: true });
    const plainItem = makeItem('今天天氣很好', { plainOnly: true });
    container.append(emptyItem, plainItem);
    document.body.append(container, mount);

    const adapter = makeMockAdapter();
    const translator = new CaptionSentenceTranslator(
      container,
      mount,
      () => makeSettings(),
      { hoverDelayMs: 500, adapter }
    );

    emptyItem.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(600);
    expect(adapter.translatePageText).not.toHaveBeenCalled();

    plainItem.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();

    expect(adapter.translatePageText).toHaveBeenCalledWith(
      expect.objectContaining({ text: '今天天氣很好', mode: 'ai_first', fromCaptionSurface: true })
    );

    translator.dispose();
  });

  it('respects ctrl_shift shortcut mode and disables triggering when sentenceShortcut is off', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const mount = document.createElement('div');
    const item = makeItem('謝謝大家');
    container.append(item);
    document.body.append(container, mount);

    let shortcut: ExtensionSettings['sentenceShortcut'] = 'off';
    const adapter = makeMockAdapter();
    const translator = new CaptionSentenceTranslator(
      container,
      mount,
      () => makeSettings({ sentenceShortcut: shortcut }),
      { hoverDelayMs: 500, adapter }
    );

    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ctrlKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(600);
    expect(adapter.translatePageText).not.toHaveBeenCalled();

    shortcut = 'ctrl_shift';
    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(600);
    expect(adapter.translatePageText).not.toHaveBeenCalled();

    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ctrlKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(adapter.translatePageText).toHaveBeenCalledTimes(1);
    expect(adapter.translatePageText).toHaveBeenCalledWith(
      expect.objectContaining({ text: '謝謝大家', mode: 'ai_first', fromCaptionSurface: true })
    );

    translator.dispose();
  });

  it('starts dwell on keydown when already hovering and cancels on keyup or Escape before dwell finishes', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const mount = document.createElement('div');
    const item = makeItem('我們開始開會');
    container.append(item);
    document.body.append(container, mount);

    const adapter = makeMockAdapter();
    const translator = new CaptionSentenceTranslator(
      container,
      mount,
      () => makeSettings({ sentenceShortcut: 'alt_shift' }),
      { hoverDelayMs: 500, adapter }
    );

    // Hover without modifiers first
    item.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    // Press shortcut -> starts dwell, release before 500ms -> cancels
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(300);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', altKey: true, shiftKey: false }));
    await vi.advanceTimersByTimeAsync(300);
    expect(adapter.translatePageText).not.toHaveBeenCalled();

    // Press shortcut again -> Escape before 500ms -> cancels
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(300);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await vi.advanceTimersByTimeAsync(300);
    expect(adapter.translatePageText).not.toHaveBeenCalled();

    // Press shortcut and hold full dwell -> opens card
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(adapter.translatePageText).toHaveBeenCalledTimes(1);
    expect(translator.isOpen()).toBe(true);

    translator.dispose();
  });

  it('stays open and anchored to the snapshot rect when live captions mutate or scroll underneath', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const mount = document.createElement('div');
    let dynamicTop = 120;
    const item = makeItem('第一句');
    item.getBoundingClientRect = () => makeRect(dynamicTop, 50);
    container.append(item);
    document.body.append(container, mount);

    const adapter = makeMockAdapter();
    const translator = new CaptionSentenceTranslator(
      container,
      mount,
      () => makeSettings(),
      { hoverDelayMs: 500, adapter }
    );

    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();

    const card = mount.querySelector<HTMLElement>('.mbt-tr-card')!;
    const initialLeft = card.style.left;
    const initialTop = card.style.top;
    expect(translator.isOpen()).toBe(true);

    // Mutate caption text, append a new row, shift item rect, and scroll
    item.dataset.sourceText = '第一句更新了';
    dynamicTop = 420;
    container.append(makeItem('第二句', { top: 480 }));
    container.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('scroll'));
    // Hovering a different item while open should not re-trigger or replace the card
    const second = container.querySelectorAll<HTMLElement>('.mbt-item')[1];
    second.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(600);

    expect(translator.isOpen()).toBe(true);
    expect(adapter.translatePageText).toHaveBeenCalledTimes(1);
    expect(card.style.left).toBe(initialLeft);
    expect(card.style.top).toBe(initialTop);

    translator.dispose();
  });

  it('dismisses the card via the close button and Escape', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const mount = document.createElement('div');
    const item = makeItem('關閉測試');
    container.append(item);
    document.body.append(container, mount);

    const adapter = makeMockAdapter();
    const translator = new CaptionSentenceTranslator(
      container,
      mount,
      () => makeSettings(),
      { hoverDelayMs: 500, adapter }
    );

    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(translator.isOpen()).toBe(true);

    mount.querySelector<HTMLButtonElement>('.mbt-tr-close')!.click();
    expect(translator.isOpen()).toBe(false);

    // Re-open and dismiss with Escape
    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(translator.isOpen()).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(translator.isOpen()).toBe(false);

    translator.dispose();
  });

  it('mounts cleanly in a PiP-like window body and cleans up listeners and DOM on dispose', async () => {
    vi.useFakeTimers();
    const pipWin = new HappyWindow();
    pipWin.setTimeout = window.setTimeout.bind(window);
    pipWin.clearTimeout = window.clearTimeout.bind(window);
    const pipDoc = pipWin.document as unknown as Document;
    const pipBody = pipWin.document.body as unknown as HTMLElement;
    const container = pipDoc.createElement('div');
    const item = makeItem('子母畫面測試', { doc: pipDoc });
    container.append(item);
    pipBody.append(container);

    const adapter = makeMockAdapter();
    const translator = new CaptionSentenceTranslator(
      container,
      pipBody,
      () => makeSettings(),
      { hoverDelayMs: 500, adapter }
    );

    const makePipMouseMove = () =>
      new pipWin.MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }) as unknown as Event;

    item.dispatchEvent(makePipMouseMove());
    await vi.advanceTimersByTimeAsync(500);
    await flush();

    expect(pipBody.querySelector('.mbt-tr-card')).not.toBeNull();
    expect(translator.isOpen()).toBe(true);

    translator.dispose();
    expect(pipBody.querySelector('.mbt-tr-card')).toBeNull();

    // Listeners must be torn down after dispose
    item.dispatchEvent(makePipMouseMove());
    await vi.advanceTimersByTimeAsync(600);
    expect(adapter.translatePageText).toHaveBeenCalledTimes(1);
  });

  it('uses opener source URL in a PiP about:blank window for localOnlySites checks and canExplain()', async () => {
    vi.useFakeTimers();
    const pipWin = new HappyWindow({ url: 'about:blank' });
    pipWin.setTimeout = window.setTimeout.bind(window);
    pipWin.clearTimeout = window.clearTimeout.bind(window);
    const pipDoc = pipWin.document as unknown as Document;
    const pipBody = pipWin.document.body as unknown as HTMLElement;
    const container = pipDoc.createElement('div');
    const item = makeItem('會議測試', { doc: pipDoc });
    container.append(item);
    pipBody.append(container);

    const adapter = makeMockAdapter();
    adapter.translatePageText.mockResolvedValue({
      ok: true,
      requestId: 'req-local',
      sourceText: '會議測試',
      translatedText: 'Kiểm tra cuộc họp',
      provider: 'local_translator',
      providerLabel: 'Local Translator',
      sourceLanguage: 'zh',
      targetLanguage: 'vi'
    });

    const translator = new CaptionSentenceTranslator(
      container,
      pipBody,
      () =>
        makeSettings({
          pageTranslationMode: 'auto_local',
          pageOnlineConsent: true,
          localOnlySites: ['meet.google.com']
        }),
      {
        hoverDelayMs: 500,
        adapter,
        getSourceUrl: () => 'https://meet.google.com/abc-defg-hij'
      }
    );

    const makePipMouseMove = () =>
      new pipWin.MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }) as unknown as Event;

    item.dispatchEvent(makePipMouseMove());
    await vi.advanceTimersByTimeAsync(500);
    await flush();

    expect(pipBody.querySelector<HTMLButtonElement>('.mbt-tr-ai-btn')?.hidden).toBe(true);
    expect(pipBody.querySelector<HTMLButtonElement>('.mbt-tr-prioritize-ai-btn')?.hidden).toBe(true);
    expect(pipBody.querySelector<HTMLButtonElement>('.mbt-tr-translation-settings-btn')?.hidden).toBe(true);
    expect(pipBody.querySelector<HTMLButtonElement>('.mbt-tr-explain')?.disabled).toBe(true);

    translator.dispose();
  });

  it('integrates with FloatingSubtitleOverlay using clean segment sourceText without ruby noise', async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn(async (msg: { type: string; requestId?: string; text?: string }) => {
      if (msg.type === 'TRANSLATE_PAGE_TEXT') {
        return {
          ok: true,
          requestId: msg.requestId,
          sourceText: msg.text,
          translatedText: 'Hôm nay thời tiết rất đẹp',
          provider: 'gemini',
          providerLabel: 'Gemini',
          sourceLanguage: 'zh',
          targetLanguage: 'vi'
        };
      }
      return { ok: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const overlay = new FloatingSubtitleOverlay({
      ...DEFAULT_SETTINGS,
      showPinyin: true,
      sentenceShortcut: 'alt_shift'
    });
    const seg: TranscriptSegment = {
      id: 'seg-1',
      meetingCode: 'abc',
      speaker: 'Alice',
      sourceText: '今天天氣很好。',
      translatedText: 'Thời tiết hôm nay tốt.',
      timestamp: 1,
      status: 'done',
      isFinal: true
    };
    overlay.setSegments([seg]);

    const shadow = document.getElementById('mbt-overlay-host')!.shadowRoot!;
    const item = shadow.querySelector<HTMLElement>('.mbt-item')!;
    expect(item.dataset.sourceText).toBe('今天天氣很好。');

    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'TRANSLATE_PAGE_TEXT',
        text: '今天天氣很好。',
        mode: 'ai_first',
        fromCaptionSurface: true
      })
    );
    expect(shadow.querySelector<HTMLElement>('.mbt-tr-card')?.hidden).toBe(false);

    overlay.dispose();
  });

  it('default adapter sends expected runtime messages including fromCaptionSurface and offlineOnly', async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn(async (msg: { type: string; requestId?: string; text?: string }) => {
      if (msg.type === 'TRANSLATE_PAGE_TEXT') {
        return {
          ok: true,
          requestId: msg.requestId,
          sourceText: msg.text,
          translatedText: 'Xin chào',
          provider: 'gemini',
          providerLabel: 'Gemini',
          sourceLanguage: 'zh',
          targetLanguage: 'vi'
        };
      }
      if (msg.type === 'ANNOTATE_READING_TEXT') {
        return { ok: true, annotations: [[{ text: '你好', reading: 'nǐ hǎo' }]] };
      }
      if (msg.type === 'LOOKUP_WORD') {
        return { ok: true, word: '你好', readings: [] };
      }
      return { ok: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const container = document.createElement('div');
    const mount = document.createElement('div');
    const item = makeItem('你好');
    container.append(item);
    document.body.append(container, mount);

    const translator = new CaptionSentenceTranslator(container, mount, () => makeSettings(), {
      hoverDelayMs: 500
    });

    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'TRANSLATE_PAGE_TEXT',
        text: '你好',
        mode: 'ai_first',
        fromCaptionSurface: true
      })
    );
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ANNOTATE_READING_TEXT',
        texts: ['你好']
      })
    );

    // Click annotated word unit to verify offlineOnly LOOKUP_WORD
    const unit = mount.querySelector<HTMLElement>('.mbt-tr-unit');
    unit?.click();
    await vi.advanceTimersByTimeAsync(400);
    await flush();
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'LOOKUP_WORD',
      word: '你好',
      offlineOnly: true
    });

    translator.dispose();
  });

  it('shows Character Entry fallback and translates nested lookup cleanly on Caption Surfaces', async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn(async (msg: { type: string; requestId?: string; text?: string }) => {
      if (msg.type === 'TRANSLATE_PAGE_TEXT') {
        return {
          ok: true,
          requestId: msg.requestId,
          sourceText: msg.text,
          translatedText: 'Đi',
          provider: 'gemini',
          providerLabel: 'Gemini',
          sourceLanguage: 'zh',
          targetLanguage: 'vi'
        };
      }
      if (msg.type === 'ANNOTATE_READING_TEXT') {
        return { ok: true, annotations: [[{ text: '行', reading: 'xíng' }]] };
      }
      if (msg.type === 'LOOKUP_WORD') {
        return {
          ok: true,
          character: {
            character: '行',
            readings: ['xíng'],
            hanViet: ['hành'],
            hanVietSource: 'unihan',
            radical: null,
            strokeCount: 6,
            meanings: ['đi lại'],
            english: ['to walk'],
            knownFields: {
              readings: true,
              hanViet: true,
              radical: false,
              strokeCount: true,
              meanings: true
            }
          }
        };
      }
      return { ok: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const container = document.createElement('div');
    const mount = document.createElement('div');
    const item = makeItem('行');
    container.append(item);
    document.body.append(container, mount);

    const translator = new CaptionSentenceTranslator(container, mount, () => makeSettings(), {
      hoverDelayMs: 500
    });

    item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();

    const unit = mount.querySelector<HTMLElement>('.mbt-tr-unit')!;
    unit.click();
    await vi.advanceTimersByTimeAsync(400);
    await flush();

    const popup = mount.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);
    expect(popup.textContent).toContain('đi lại');
    expect(popup.textContent).toContain('hành');

    // Escape closes nested lookup first, leaving the Caption Surface TranslationCard open.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(popup.hidden).toBe(true);
    expect(translator.isOpen()).toBe(true);

    // Second Escape closes the card.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(translator.isOpen()).toBe(false);

    translator.dispose();
  });
});
