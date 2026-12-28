// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CaptionTokenRenderer, isChineseCaptionText } from '../src/shared/caption-token-renderer';
import { InlineGlossClient } from '../src/shared/inline-gloss';
import { CaptionReadings } from '../src/shared/learning-readings';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../src/shared/types';

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const plainEl = (doc: Document, text: string): HTMLElement => {
  const el = doc.createElement('div');
  el.className = 'plain';
  el.textContent = text;
  return el;
};

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('isChineseCaptionText', () => {
  it('detects Han captions while rejecting kana and optional non-Chinese sourceLang', () => {
    expect(isChineseCaptionText('我們學習中文')).toBe(true);
    expect(isChineseCaptionText('こんにちは中文')).toBe(false);
    expect(isChineseCaptionText('Hello world')).toBe(false);
    expect(isChineseCaptionText('我們學習中文', 'zh-TW')).toBe(true);
    expect(isChineseCaptionText('我們學習中文', 'auto')).toBe(true);
    expect(isChineseCaptionText('我們學習中文', 'en')).toBe(false);
  });
});

describe('CaptionTokenRenderer', () => {
  it('preserves unchanged prefix nodes and populated Hán Việt spans across live ASR updates', async () => {
    const sendMessage = vi.fn(async (msg: { type: string; texts?: string[] }) => {
      if (msg.type === 'KNOWN_WORDS_LIST') return { ok: true, words: [] };
      const map: Record<string, string> = {
        我們: 'chúng tôi',
        學習: 'học tập',
        中文: 'trung văn'
      };
      return {
        ok: true,
        annotations: (msg.texts ?? []).map((text) => [{ text, hanViet: map[text] ?? '' }])
      };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const renderer = new CaptionTokenRenderer({ prefix: 'mbt' });
    const settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      showInlineGloss: false,
      readingAppearance: { captionHanViet: true, hanVietSize: 67 }
    };

    renderer.render(container, '我們學習', settings, plainEl);
    await vi.waitFor(() => {
      expect(container.querySelectorAll('.mbt-hv')[0]?.textContent).toBe('chúng tôi');
    });

    const firstTokenBefore = container.querySelector<HTMLElement>('.mbt-word')!;
    const firstHvBefore = firstTokenBefore.querySelector<HTMLElement>('.mbt-hv')!;

    // Live ASR appends a new word; the newly built prefix tokens have empty pending HV spans.
    renderer.render(container, '我們學習中文', settings, plainEl);

    const tokensAfter = container.querySelectorAll<HTMLElement>('.mbt-word');
    expect(tokensAfter).toHaveLength(3);
    expect(tokensAfter[0]).toBe(firstTokenBefore);
    expect(tokensAfter[0].querySelector('.mbt-hv')).toBe(firstHvBefore);
    expect(tokensAfter[0].querySelector('.mbt-hv')?.textContent).toBe('chúng tôi');

    await vi.waitFor(() => {
      expect(tokensAfter[2].querySelector('.mbt-hv')?.textContent).toBe('trung văn');
    });
  });

  it('reconciles prefix when Hán Việt visibility or styling changes', async () => {
    const sendMessage = vi.fn(async (msg: { type: string; texts?: string[] }) => {
      if (msg.type === 'KNOWN_WORDS_LIST') return { ok: true, words: [] };
      return {
        ok: true,
        annotations: (msg.texts ?? []).map((text) => [{ text, hanViet: text === '我們' ? 'chúng tôi' : '' }])
      };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const renderer = new CaptionTokenRenderer({ prefix: 'seg' });

    const withHv: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      showInlineGloss: false,
      readingAppearance: { captionHanViet: true, hanVietSize: 67, hanVietColor: '#112233' }
    };
    const withLargerHv: ExtensionSettings = {
      ...withHv,
      readingAppearance: { captionHanViet: true, hanVietSize: 120, hanVietColor: '#445566' }
    };
    const withoutHv: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      showInlineGloss: false,
      readingAppearance: { captionHanViet: false }
    };

    renderer.render(container, '我們', withHv, plainEl);
    await vi.waitFor(() => {
      expect(container.querySelector('.seg-hv')?.textContent).toBe('chúng tôi');
    });
    const tokenInitial = container.querySelector('.seg-token');

    renderer.render(container, '我們', withLargerHv, plainEl);
    const tokenResized = container.querySelector('.seg-token');
    expect(tokenResized).not.toBe(tokenInitial);
    expect(tokenResized?.querySelector<HTMLElement>('.seg-hv')?.style.color).toBe('#445566');

    renderer.render(container, '我們', withoutHv, plainEl);
    expect(container.querySelector('.seg-hv')).toBeNull();
  });

  it('replaces Hán Việt text when a newly populated reading differs from the old span', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const readings = new CaptionReadings();
    const origAppend = readings.append.bind(readings);
    let currentLabel = 'cũ';
    vi.spyOn(readings, 'append').mockImplementation((parent, token, settings, legacyPinyin, prefix) => {
      origAppend(parent, token, settings, legacyPinyin, prefix);
      const hv = parent.querySelector<HTMLElement>(`.${prefix}-hv`);
      if (hv) hv.textContent = currentLabel;
    });

    const renderer = new CaptionTokenRenderer({ prefix: 'mbt', readings });
    const settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      showInlineGloss: false,
      readingAppearance: { captionHanViet: true }
    };

    renderer.render(container, '我們', settings, plainEl);
    const firstToken = container.querySelector('.mbt-word');
    expect(firstToken?.querySelector('.mbt-hv')?.textContent).toBe('cũ');

    currentLabel = 'mới';
    renderer.render(container, '我們', settings, plainEl);
    const updatedToken = container.querySelector('.mbt-word');
    expect(updatedToken).not.toBe(firstToken);
    expect(updatedToken?.querySelector('.mbt-hv')?.textContent).toBe('mới');
  });

  it('updates Inline Gloss nodes directly without scanning the container DOM and skips discarded prefix requests', async () => {
    let resolveBatch!: (value: Record<string, string>) => void;
    const deferredFetcher = vi.fn(
      (_words: Array<{ word: string; pinyin?: string }>) =>
        new Promise<Record<string, string>>((resolve) => {
          resolveBatch = resolve;
        })
    );

    const glossClient = new InlineGlossClient(deferredFetcher);
    const renderer = new CaptionTokenRenderer({ prefix: 'seg', glossClient });
    const settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      showInlineGloss: true,
      hideLookupThreshold: 150
    };

    const card1 = document.createElement('div');
    const card2 = document.createElement('div');
    const translationSibling = document.createElement('div');
    translationSibling.className = 'seg-vi';
    translationSibling.textContent = 'bản dịch';
    card1.append(document.createElement('div'), translationSibling);
    document.body.append(card1, card2);

    renderer.render(card1, '我們呼吸', settings, plainEl);
    renderer.render(card2, '呼吸', settings, plainEl);

    // Ensure direct node binding does not trigger container querySelectorAll scans on resolution
    const scanSpy = vi.spyOn(card1, 'querySelectorAll');
    const docScanSpy = vi.spyOn(document, 'querySelectorAll');

    await Promise.resolve();
    expect(deferredFetcher).toHaveBeenCalledTimes(1);

    resolveBatch({ '呼吸|hū xī': 'hô hấp' });
    await flush();

    expect(card1.querySelector('.seg-gloss')?.textContent).toBe('hô hấp');
    expect(card2.querySelector('.seg-gloss')?.textContent).toBe('hô hấp');
    expect(scanSpy).not.toHaveBeenCalled();
    expect(docScanSpy).not.toHaveBeenCalled();
    // Sibling .seg-vi stays intact during replace/reconcile
    expect(card1.querySelector('.seg-vi')?.textContent).toBe('bản dịch');

    // Extend card1 live text: discarded prefix token should not call glossClient.request again
    const reqSpy = vi.spyOn(glossClient, 'request');
    deferredFetcher.mockClear();
    renderer.render(card1, '我們呼吸中文', settings, plainEl);
    await flush();
    expect(reqSpy).not.toHaveBeenCalledWith('呼吸', expect.anything(), expect.anything(), expect.anything());
    expect(deferredFetcher).toHaveBeenCalledWith([{ word: '中文', pinyin: 'zhōng wén' }], 'vi');
    expect(card1.querySelector('.seg-gloss')?.textContent).toBe('hô hấp');
  });

  it('replaces source with plain element while keeping non-source siblings intact', () => {
    const container = document.createElement('div');
    const viAfter = document.createElement('div');
    viAfter.className = 'seg-vi';
    viAfter.textContent = 'Xin chào';
    document.body.appendChild(container);

    const renderer = new CaptionTokenRenderer({ prefix: 'seg' });
    renderer.render(container, '你好', DEFAULT_SETTINGS, plainEl);
    container.appendChild(viAfter);
    expect(container.querySelector('.seg-zh-tokens')).not.toBeNull();

    const isChinese = renderer.render(container, 'Hello world', DEFAULT_SETTINGS, plainEl);
    expect(isChinese).toBe(false);
    expect(container.querySelector('.seg-zh-tokens')).toBeNull();
    expect(container.querySelector('.plain')?.textContent).toBe('Hello world');
    expect(container.querySelector('.seg-vi')).toBe(viAfter);
  });

  it('respects sourceLang gating for mbt prefix', () => {
    const container = document.createElement('div');
    const renderer = new CaptionTokenRenderer({ prefix: 'mbt' });
    const enSettings: ExtensionSettings = { ...DEFAULT_SETTINGS, sourceLang: 'en' };

    const rendered = renderer.render(container, '我們學習', enSettings, plainEl);
    expect(rendered).toBe(false);
    expect(container.querySelector('.mbt-zh-line')).toBeNull();
    expect(container.querySelector('.plain')?.textContent).toBe('我們學習');
  });

  it('marks seg lookup tokens only when sourceLang is zh* or auto', () => {
    const container = document.createElement('div');
    const renderer = new CaptionTokenRenderer({ prefix: 'seg' });

    renderer.render(container, '我們', { ...DEFAULT_SETTINGS, sourceLang: 'en' }, plainEl);
    expect(container.querySelector('.seg-zh-tokens')).not.toBeNull();
    expect(container.querySelector('[data-lookup-word]')).toBeNull();

    renderer.render(container, '我們', { ...DEFAULT_SETTINGS, sourceLang: 'zh-TW' }, plainEl);
    expect(container.querySelector('[data-lookup-word="我們"]')).not.toBeNull();
  });

  it('refreshes Inline Gloss immediately when targetLang changes and ignores stale responses', async () => {
    const resolvers: Array<{ lang: string; resolve: (value: Record<string, string>) => void }> = [];
    const fetcher = vi.fn(
      (_words: Array<{ word: string; pinyin?: string }>, lang: string) =>
        new Promise<Record<string, string>>((resolve) => {
          resolvers.push({ lang, resolve });
        })
    );
    const glossClient = new InlineGlossClient(fetcher);
    const renderer = new CaptionTokenRenderer({ prefix: 'mbt', glossClient });
    const baseSettings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      showInlineGloss: true,
      hideLookupThreshold: 150
    };

    const container = document.createElement('div');
    document.body.appendChild(container);

    // 1. Render in Vietnamese and resolve
    renderer.render(container, '我們呼吸', { ...baseSettings, targetLang: 'vi' }, plainEl);
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledWith([{ word: '呼吸', pinyin: 'hū xī' }], 'vi');
    resolvers.shift()!.resolve({ '呼吸|hū xī': 'hô hấp' });
    await flush();
    expect(container.querySelector('.mbt-gloss')?.textContent).toBe('hô hấp');

    // 2. Switch targetLang to ja (starts in-flight request) -> stale vi text cleared immediately
    renderer.render(container, '我們呼吸', { ...baseSettings, targetLang: 'ja' }, plainEl);
    expect(container.querySelector('.mbt-gloss')?.textContent).toBe('');
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledWith([{ word: '呼吸', pinyin: 'hū xī' }], 'ja');
    const pendingJa = resolvers.shift()!;

    // 3. Switch targetLang to en before ja resolves -> resolves en, stale ja response must not overwrite
    renderer.render(container, '我們呼吸', { ...baseSettings, targetLang: 'en' }, plainEl);
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledWith([{ word: '呼吸', pinyin: 'hū xī' }], 'en');
    resolvers.shift()!.resolve({ '呼吸|hū xī': 'breathe' });
    await flush();
    expect(container.querySelector('.mbt-gloss')?.textContent).toBe('breathe');

    pendingJa.resolve({ '呼吸|hū xī': 'こきゅう' });
    await flush();
    expect(container.querySelector('.mbt-gloss')?.textContent).toBe('breathe');

    // 4. Switching back to vi restores cached Vietnamese gloss immediately with zero extra fetch
    fetcher.mockClear();
    renderer.render(container, '我們呼吸', { ...baseSettings, targetLang: 'vi' }, plainEl);
    await flush();
    expect(fetcher).not.toHaveBeenCalled();
    expect(container.querySelector('.mbt-gloss')?.textContent).toBe('hô hấp');
  });
});
