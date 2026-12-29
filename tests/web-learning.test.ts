// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CharacterEntry, DictionaryEntry, DictionarySpanMatch } from '../src/shared/dictionary-types';
import { DEFAULT_SETTINGS, type ExtensionSettings, type RuntimeMessage } from '../src/shared/types';
import { hitTestChineseAtPoint } from '../src/content-web/caret-hit-test';
import { WebLearningController, type WebLearningAdapter } from '../src/content-web/controller';
import { ReadingModeAnnotator } from '../src/content-web/reading-mode';

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function makeEntry(word: string, traditional: string, simplified: string, pinyin: string, meaning: string, hanVietReading?: string): DictionaryEntry {
  return {
    word,
    traditional,
    simplified,
    readings: [
      {
        pinyin,
        source: 'cvdict',
        senses: [{ meaning }]
      }
    ],
    ...(hanVietReading
      ? {
          hanViet: {
            reading: hanVietReading,
            source: 'curated',
            label: 'Hán Việt',
            isTranslation: false,
            complete: true,
            perChar: []
          }
        }
      : {})
  };
}

function makeSpanMatch(word: string, entry: DictionaryEntry, start = 0, end = word.length, alternatives: string[] = []): DictionarySpanMatch {
  return {
    entry,
    matchedWord: word,
    start,
    end,
    alternatives,
    characters: []
  };
}

function mockCaretHit(targetNode: Text, offset: number, hitEl: Element) {
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(hitEl);
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode: targetNode, offset })
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
  document.getElementById('mbt-web-learning-host')?.remove();
  document.getElementById('mbt-overlay-host')?.remove();
  window.getSelection()?.removeAllRanges();
});

describe('WebLearningController — gating, Hover Lookup, Selection Lookup & Stale Guards', () => {
  it('skips protected URLs, disabled master toggle, and blacklisted hostnames; cleans up UI immediately when blacklisted', async () => {
    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeSpanMatch('潛力', makeEntry('潛力', '潛力', '潜力', 'qián lì', 'tiềm năng', 'tiềm lực'))),
      lookupWordOffline: vi.fn(async () => null)
    };

    const protectedCtrl = new WebLearningController({
      url: 'chrome://settings',
      getSettings: () => DEFAULT_SETTINGS,
      adapter
    });
    expect(protectedCtrl.isActive()).toBe(false);
    expect(document.getElementById('mbt-web-learning-host')).toBeNull();
    protectedCtrl.destroy();

    const blacklistedCtrl = new WebLearningController({
      url: 'https://zh.wikipedia.org/wiki/台灣',
      getSettings: () => ({ ...DEFAULT_SETTINGS, siteBlacklist: ['wikipedia.org'] }),
      adapter
    });
    expect(blacklistedCtrl.isActive()).toBe(false);
    expect(document.getElementById('mbt-web-learning-host')).toBeNull();
    blacklistedCtrl.destroy();

    let settings: ExtensionSettings = { ...DEFAULT_SETTINGS };
    const p = document.createElement('p');
    p.textContent = '潛力市場';
    document.body.append(p);
    mockCaretHit(p.firstChild as Text, 0, p);

    const activeCtrl = new WebLearningController({
      url: 'https://zh.wikipedia.org/wiki/台灣',
      getSettings: () => settings,
      adapter,
      hoverDelayMs: 0
    });
    expect(activeCtrl.isActive()).toBe(true);
    expect(document.getElementById('mbt-web-learning-host')).not.toBeNull();

    // Open popup via Alt+Hover
    p.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await flush();
    const host = document.getElementById('mbt-web-learning-host')!;
    expect(host.shadowRoot?.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);

    // Add current site to Site Blacklist -> all in-page UI removed immediately
    settings = { ...settings, siteBlacklist: ['zh.wikipedia.org'] };
    activeCtrl.updateSettings(settings);
    expect(activeCtrl.isActive()).toBe(false);
    expect(document.getElementById('mbt-web-learning-host')).toBeNull();

    activeCtrl.destroy();
  });

  it('opens LookupPopup only when Alt/Option is held, supports alternatives, and dismisses unpinned popup on Alt release', async () => {
    vi.useFakeTimers();
    const potentialEntry = makeEntry('潛力', '潛力', '潜力', 'qián lì', 'tiềm năng', 'tiềm lực');
    const singleEntry = makeEntry('潛', '潛', '潜', 'qián', 'lặn; tiềm ẩn', 'tiềm');

    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeSpanMatch('潛力', potentialEntry, 0, 2, ['潛'])),
      lookupWordOffline: vi.fn(async (word) => (word === '潛' ? singleEntry : potentialEntry))
    };

    const p = document.createElement('p');
    p.textContent = '潛力很大';
    document.body.append(p);
    mockCaretHit(p.firstChild as Text, 0, p);

    const ctrl = new WebLearningController({
      url: 'https://example.com/article',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      hoverDelayMs: 50,
      closeDelayMs: 150
    });

    // Normal hover without Alt never triggers lookup
    p.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: false, clientX: 10, clientY: 10 }));
    await vi.advanceTimersByTimeAsync(100);
    await flush();
    expect(adapter.lookupSpan).not.toHaveBeenCalled();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const popup = shadow.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(true);

    const highlights = new Map<string, Set<Range>>();
    vi.stubGlobal('CSS', { ...CSS, highlights });
    vi.stubGlobal('Highlight', class extends Set<Range> {
      constructor(range: Range) { super([range]); }
    });
    // Hover with Alt held opens longest matching word
    p.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await vi.advanceTimersByTimeAsync(60);
    await flush();
    expect(adapter.lookupSpan).toHaveBeenCalledWith('潛力很大', 0);
    expect(popup.hidden).toBe(false);
    expect(popup.querySelector('strong')?.textContent).toBe('潛力');
    expect(popup.querySelector('.mbt-lookup-hanviet')?.textContent).toContain('tiềm lực');

    expect([...highlights.get('mbt-phrase') ?? []].map(String)).toEqual(['潛力']);

    // Alternative word chip switches entry offline
    const altBtn = Array.from(popup.querySelectorAll<HTMLButtonElement>('.mbt-lookup-options button'))
      .find((btn) => btn.textContent === '潛');
    expect(altBtn).toBeDefined();
    altBtn!.click();
    await flush();
    expect(adapter.lookupWordOffline).toHaveBeenCalledWith('潛');
    expect(popup.querySelector('strong')?.textContent).toBe('潛');

    // Releasing Alt dismisses unpinned hover popup
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false }));
    expect(popup.hidden).toBe(true);

    expect(highlights.size).toBe(0);
    vi.unstubAllGlobals();

    // Re-open with Alt+Hover, move pointer into popup, then release Alt -> stays open!
    p.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await vi.advanceTimersByTimeAsync(60);
    await flush();
    expect(popup.hidden).toBe(false);
    popup.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false }));
    expect(popup.hidden).toBe(false);

    // Pressing Escape dismisses unpinned popup
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popup.hidden).toBe(true);

    ctrl.destroy();
  });

  it('shows Selection Lookup trigger without breaking selection and opens LookupPopup on click', async () => {
    const bankEntry = makeEntry('銀行', '銀行', '银行', 'yín háng', 'ngân hàng', 'ngân hàng');
    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeSpanMatch('銀行', bankEntry, 1, 3, ['銀'])),
      lookupWordOffline: vi.fn(async () => bankEntry)
    };

    const p = document.createElement('p');
    p.textContent = '「銀行」在這裡';
    document.body.append(p);

    const ctrl = new WebLearningController({
      url: 'https://example.com/news',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      selectionDelayMs: 0
    });

    const range = document.createRange();
    range.setStart(p.firstChild!, 0);
    range.setEnd(p.firstChild!, 4);
    range.getClientRects = () =>
      [{ left: 20, top: 40, right: 80, bottom: 60, width: 60, height: 20 }] as unknown as DOMRectList;
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const trigger = shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!;
    expect(trigger.hidden).toBe(false);
    // Native selection stays intact
    expect(window.getSelection()?.toString()).toBe('「銀行」');

    // Clicking trigger opens LookupPopup and stays open (not closed by outside-click listener)
    trigger.click();
    await flush();
    expect(adapter.lookupSpan).toHaveBeenCalledWith('「銀行」', 1);
    const popup = shadow.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);
    expect(popup.querySelector('strong')?.textContent).toBe('銀行');
    expect(trigger.hidden).toBe(true);

    // Outside click dismisses unpinned selection popup
    document.body.click();
    expect(popup.hidden).toBe(true);

    ctrl.destroy();
  });

  it('ignores stale hover responses when moving rapidly between words or cancelling before resolution', async () => {
    vi.useFakeTimers();
    let resolveFirst!: (val: DictionarySpanMatch) => void;
    let resolveSecond!: (val: DictionarySpanMatch) => void;

    const firstEntry = makeEntry('銀行', '銀行', '银行', 'yín háng', 'ngân hàng');
    const secondEntry = makeEntry('潛力', '潛力', '潜力', 'qián lì', 'tiềm năng');

    const adapter: WebLearningAdapter = {
      lookupSpan: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveSecond = resolve;
            })
        ),
      lookupWordOffline: vi.fn(async () => null)
    };

    const p = document.createElement('p');
    p.textContent = '銀行潛力';
    document.body.append(p);
    const textNode = p.firstChild as Text;

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(p);
    let currentOffset = 0;
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: textNode, offset: currentOffset })
    });

    const ctrl = new WebLearningController({
      url: 'https://example.com/test',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      hoverDelayMs: 20
    });

    // Hover word A ('銀')
    currentOffset = 0;
    p.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await vi.advanceTimersByTimeAsync(25);

    // Rapidly move to word B ('潛') before A resolves
    currentOffset = 2;
    p.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 40, clientY: 10 }));
    await vi.advanceTimersByTimeAsync(25);

    // Word B resolves first, then stale Word A resolves late
    resolveSecond(makeSpanMatch('潛力', secondEntry, 2, 4));
    await flush();
    resolveFirst(makeSpanMatch('銀行', firstEntry, 0, 2));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const popup = shadow.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);
    expect(popup.querySelector('strong')?.textContent).toBe('潛力');

    ctrl.destroy();
  });

  it('ignores late response if Alt is released before resolution and dismisses unpinned hover popup when moving pointer away', async () => {
    vi.useFakeTimers();
    let resolvePending!: (val: DictionarySpanMatch) => void;
    const potentialEntry = makeEntry('潛力', '潛力', '潜力', 'qián lì', 'tiềm năng');

    const adapter: WebLearningAdapter = {
      lookupSpan: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolvePending = resolve;
            })
        )
        .mockImplementationOnce(async () => makeSpanMatch('潛力', potentialEntry, 0, 2)),
      lookupWordOffline: vi.fn(async () => null)
    };

    const zh = document.createElement('p');
    zh.textContent = '潛力';
    const en = document.createElement('p');
    en.textContent = 'English text';
    document.body.append(zh, en);

    let hitTarget: { node: Text; el: Element } = { node: zh.firstChild as Text, el: zh };
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => hitTarget.el);
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: hitTarget.node, offset: 0 })
    });

    const ctrl = new WebLearningController({
      url: 'https://example.com/test',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      hoverDelayMs: 0,
      closeDelayMs: 120
    });

    // Start hover lookup, then release Alt BEFORE response arrives
    zh.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false }));
    resolvePending(makeSpanMatch('潛力', potentialEntry, 0, 2));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const popup = shadow.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(true);

    // Now open normally, then move pointer away to non-Chinese element while Alt is still held
    zh.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await flush();
    expect(popup.hidden).toBe(false);

    hitTarget = { node: en.firstChild as Text, el: en };
    en.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 200, clientY: 200 }));
    await vi.advanceTimersByTimeAsync(150);
    expect(popup.hidden).toBe(true);

    ctrl.destroy();
  });

  it('excludes extension Shadow DOMs and Meet/YouTube Caption Surfaces while keeping ordinary YouTube text lookup-capable', async () => {
    vi.useFakeTimers();
    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeSpanMatch('潛力', makeEntry('潛力', '潛力', '潜力', 'qián lì', 'tiềm năng'))),
      lookupWordOffline: vi.fn(async () => null)
    };

    // YouTube caption surface + ordinary YouTube title
    const ytCaption = document.createElement('div');
    ytCaption.className = 'ytp-caption-window-container';
    const ytSeg = document.createElement('span');
    ytSeg.className = 'ytp-caption-segment';
    ytSeg.textContent = '潛力';
    ytCaption.append(ytSeg);

    const ytTitle = document.createElement('h1');
    ytTitle.id = 'title';
    ytTitle.textContent = '潛力科技';

    document.body.append(ytCaption, ytTitle);

    const ctrl = new WebLearningController({
      url: 'https://www.youtube.com/watch?v=abc123def',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      hoverDelayMs: 0
    });

    // Hovering YouTube live caption segment does nothing
    mockCaretHit(ytSeg.firstChild as Text, 0, ytSeg);
    ytSeg.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(adapter.lookupSpan).not.toHaveBeenCalled();

    // Hovering ordinary YouTube video title works
    mockCaretHit(ytTitle.firstChild as Text, 0, ytTitle);
    ytTitle.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(adapter.lookupSpan).toHaveBeenCalledWith('潛力科技', 0);

    ctrl.destroy();
  });

  it('populates surrounding before/after context in LookupPopup for contextual disambiguation (US9)', async () => {
    const xingEntry: DictionaryEntry = {
      word: '行',
      traditional: '行',
      simplified: '行',
      readings: [
        { pinyin: 'háng', source: 'cvdict', senses: [{ meaning: 'hàng, dãy' }] },
        { pinyin: 'xíng', source: 'cvdict', senses: [{ meaning: 'được, ổn' }] }
      ]
    };
    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeSpanMatch('行', xingEntry, 2, 3)),
      lookupWordOffline: vi.fn(async () => xingEntry)
    };

    const p = document.createElement('p');
    p.textContent = '這樣行嗎？';
    document.body.append(p);
    mockCaretHit(p.firstChild as Text, 2, p);

    const ctrl = new WebLearningController({
      url: 'https://example.org/ctx',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      hoverDelayMs: 0,
      selectionDelayMs: 0
    });

    // 1. Alt+Hover at '行' inside '這樣行嗎？'
    p.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await flush();

    const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const popup = shadow.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);
    expect(popup.querySelector('.mbt-lookup-context')?.textContent).toContain('這樣行嗎？ — xíng');

    // Dismiss hover popup, then select just '行' inside the same paragraph
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false }));
    expect(popup.hidden).toBe(true);

    (adapter.lookupSpan as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeSpanMatch('行', xingEntry, 0, 1));
    const range = document.createRange();
    range.setStart(p.firstChild!, 2);
    range.setEnd(p.firstChild!, 3);
    range.getClientRects = () =>
      [{ left: 20, top: 40, right: 40, bottom: 60, width: 20, height: 20 }] as unknown as DOMRectList;
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
    await flush();

    expect(popup.hidden).toBe(false);
    expect(popup.querySelector('.mbt-lookup-context')?.textContent).toContain('這樣行嗎？ — xíng');

    ctrl.destroy();
  });
});

describe('Background router offline-only lookup contract', () => {
  it('handles LOOKUP_SPAN and LOOKUP_WORD(offlineOnly: true) with zero remote network calls', async () => {
    const dictGz = readFileSync(join(process.cwd(), 'public/dictionary/entries.json.gz'));
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('dictionary/entries.json.gz')) {
        return new Response(dictGz);
      }
      throw new Error(`Unexpected network call: ${url}`);
    });
    vi.stubGlobal('fetch', fetchSpy);

    const storage: Record<string, unknown> = {};
    let listener!: (
      message: RuntimeMessage,
      sender: chrome.runtime.MessageSender,
      reply: (result: unknown) => void
    ) => void;

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async (keys: string | string[]) =>
            Object.fromEntries([keys].flat().map((k) => [k, structuredClone(storage[k])])),
          set: async (fields: Record<string, unknown>) => {
            Object.assign(storage, structuredClone(fields));
          },
          remove: async (key: string) => {
            delete storage[key];
          }
        },
        onChanged: { addListener: () => {} }
      },
      sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
      tabs: { query: async () => [] },
      runtime: {
        getURL: (path: string) => `chrome-extension://test/${path}`,
        onMessage: {
          addListener: (fn: typeof listener) => {
            listener = fn;
          }
        },
        sendMessage: async () => {}
      }
    });

    await import('../src/background/index');

    const spanRes = (await new Promise<unknown>((resolve) =>
      listener({ type: 'LOOKUP_SPAN', text: '這是一個潛力市場', anchorOffset: 4 }, {}, resolve)
    )) as { ok: boolean; match?: DictionarySpanMatch };

    expect(spanRes.ok).toBe(true);
    expect(spanRes.match?.matchedWord).toBe('潛力');
    expect(spanRes.match?.entry?.readings.length).toBeGreaterThan(0);

    const wordRes = (await new Promise<unknown>((resolve) =>
      listener({ type: 'LOOKUP_WORD', word: '潛', offlineOnly: true }, {}, resolve)
    )) as { ok: boolean; word?: string; character?: CharacterEntry };

    expect(wordRes.ok).toBe(true);
    expect(wordRes.word || wordRes.character?.character).toBe('潛');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('wires initWebLearning via GET_WEB_LEARNING_SETTINGS / WEB_LEARNING_SETTINGS_UPDATED without reading chrome.storage.local or exposing API keys', async () => {
    const manifest = JSON.parse(readFileSync(join(process.cwd(), 'public/manifest.json'), 'utf8')) as {
      permissions: string[];
      host_permissions: string[];
      optional_host_permissions: string[];
      content_scripts: Array<{ matches: string[]; js: string[] }>;
    };
    expect(manifest.permissions).toContain('scripting');
    expect(manifest.host_permissions).not.toContain('http://*/*');
    expect(manifest.host_permissions).not.toContain('https://*/*');
    expect(manifest.optional_host_permissions).toContain('http://*/*');
    expect(manifest.optional_host_permissions).toContain('https://*/*');
    expect(manifest.content_scripts.some((cs) => cs.js.includes('content-web.js'))).toBe(false);

    const storageGetSpy = vi.fn(async () => ({
      mbt_settings_v1: {
        ...DEFAULT_SETTINGS,
        geminiApiKey: 'AIzaSecretShouldNeverLeak',
        groqApiKey: 'gsk_SecretShouldNeverLeak'
      }
    }));
    const storageAddListenerSpy = vi.fn();
    let runtimeMessageListener: ((message: RuntimeMessage) => void) | undefined;

    const sendMessageSpy = vi.fn(async (msg: RuntimeMessage) => {
      if (msg.type === 'GET_WEB_LEARNING_SETTINGS') {
        return {
          ok: true,
          settings: {
            uiLocale: 'vi',
            webLearningEnabled: true,
            webHoverLookupEnabled: true,
            webSelectionLookupEnabled: true,
            pageTranslationMode: 'auto_local',
            siteReadingModes: {},
            siteBlacklist: [],
            speechLang: 'zh-TW',
            speechVoiceURI: '',
            speechRate: 1.0,
            vocabCaptureSourceUrl: false,
            geminiApiKey: 'AIzaSneakyKey',
            groqApiKey: 'gsk_SneakyKey'
          }
        };
      }
      return { ok: false };
    });

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: storageGetSpy,
          set: vi.fn(),
          remove: vi.fn()
        },
        onChanged: {
          addListener: storageAddListenerSpy,
          removeListener: vi.fn()
        }
      },
      runtime: {
        sendMessage: sendMessageSpy,
        onMessage: {
          addListener: (fn: typeof runtimeMessageListener) => {
            runtimeMessageListener = fn;
          },
          removeListener: vi.fn()
        }
      }
    });

    vi.stubGlobal('location', { href: 'https://example.org/article' });
    const mod = await import('../src/content-web/index');
    const ctrl = await mod.initWebLearning();
    await flush();

    expect(storageGetSpy).not.toHaveBeenCalled();
    expect(storageAddListenerSpy).not.toHaveBeenCalled();
    expect(sendMessageSpy).toHaveBeenCalledWith({ type: 'GET_WEB_LEARNING_SETTINGS' });
    expect(ctrl?.isActive()).toBe(true);
    expect(document.getElementById('mbt-web-learning-host')).not.toBeNull();

    const initialState = mod.getWebLearningSettings();
    expect(initialState).not.toHaveProperty('geminiApiKey');
    expect(initialState).not.toHaveProperty('groqApiKey');
    expect(JSON.stringify(initialState)).not.toContain('AIza');
    expect(JSON.stringify(initialState)).not.toContain('gsk_');

    // Disabling master toggle via WEB_LEARNING_SETTINGS_UPDATED removes all in-page UI immediately and stays key-free
    runtimeMessageListener?.({
      type: 'WEB_LEARNING_SETTINGS_UPDATED',
      settings: {
        ...initialState,
        webLearningEnabled: false,
        geminiApiKey: 'AIzaMustBeStripped',
        groqApiKey: 'gsk_MustBeStripped'
      } as unknown as typeof initialState
    });
    await flush();
    expect(ctrl?.isActive()).toBe(false);
    expect(document.getElementById('mbt-web-learning-host')).toBeNull();

    const updatedState = mod.getWebLearningSettings();
    expect(updatedState).not.toHaveProperty('geminiApiKey');
    expect(updatedState).not.toHaveProperty('groqApiKey');
    expect(JSON.stringify(updatedState)).not.toContain('AIza');
    expect(JSON.stringify(updatedState)).not.toContain('gsk_');

    mod.destroyWebLearning();
  });
});

it('translates only the stable pointer sentence once, preserving commas and cancelling on Escape', async () => {
  vi.useFakeTimers();
  const p = document.createElement('p');
  const target = '今天下午要去清華大學上課，晚上再回家。';
  p.textContent = '我昨天去台北買東西。' + target;
  document.body.append(p);
  mockCaretHit(p.firstChild as Text, p.textContent.indexOf('清'), p);
  const translatePageText = vi.fn<NonNullable<WebLearningAdapter['translatePageText']>>(
    () => new Promise(() => {})
  );
  const cancelPageTranslation = vi.fn();
  const ctrl = new WebLearningController({
    url: 'https://example.org',
    getSettings: () => DEFAULT_SETTINGS,
    adapter: { lookupSpan: vi.fn(), lookupWordOffline: vi.fn(), translatePageText, cancelPageTranslation }
  });
  try {
    const move = (clientX: number) => p.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true, altKey: true, shiftKey: true, clientX, clientY: 10
    }));
    move(10);
    await vi.advanceTimersByTimeAsync(499);
    expect(translatePageText).not.toHaveBeenCalled();
    move(11);
    await vi.advanceTimersByTimeAsync(1);
    expect(translatePageText).toHaveBeenCalledWith(expect.objectContaining({ text: target, mode: 'ai_first' }));
    move(12);
    await vi.advanceTimersByTimeAsync(600);
    expect(translatePageText).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(cancelPageTranslation).toHaveBeenCalledWith(translatePageText.mock.calls[0][0].requestId);
  } finally {
    ctrl.destroy();
  }
});

it('keeps hover offline with the shortcut disabled and translates on explicit popup action', async () => {
  vi.useFakeTimers();
  const p = document.createElement('p');
  p.tabIndex = 0;
  p.textContent = '潛力' + '很大'.repeat(24) + '。';
  document.body.append(p);
  p.focus();
  mockCaretHit(p.firstChild as Text, 0, p);
  const translatePageText = vi.fn(() => new Promise<never>(() => {}));
  const ctrl = new WebLearningController({
    url: 'https://example.org',
    getSettings: () => ({ ...DEFAULT_SETTINGS, sentenceShortcut: 'off' }),
    adapter: {
      lookupSpan: async () => makeSpanMatch('潛力', makeEntry('潛力', '潛力', '潜力', 'qián lì', 'potential')),
      lookupWordOffline: vi.fn(),
      translatePageText
    }
  });
  try {
    for (const shiftKey of [true, false]) {
      p.dispatchEvent(new MouseEvent('mousemove', {
        bubbles: true, altKey: true, shiftKey, clientX: 10, clientY: 10
      }));
      await vi.advanceTimersByTimeAsync(550);
      expect(translatePageText).not.toHaveBeenCalled();
    }
    const root = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
    const button = root.querySelector<HTMLButtonElement>('.mbt-lookup-to-translate')!;
    expect(button.hidden).toBe(false);
    button.click();
    expect(translatePageText).toHaveBeenCalledWith(expect.objectContaining({ text: p.textContent }));
    expect(document.activeElement).toBe(p);
  } finally {
    ctrl.destroy();
  }
});

it('translates surrounding non-Chinese sentence on Alt+Shift / Ctrl+Shift only when sourceLang is non-Chinese, while keeping plain Alt+Hover strictly Chinese-only', async () => {
  vi.useFakeTimers();
  const p = document.createElement('p');
  const first = 'Intro line.';
  const target = 'Dr. Smith tested the U.S. system at 3.14 GHz.';
  const third = 'Closing line.';
  p.textContent = `${first} ${target} ${third}`;
  document.body.append(p);
  mockCaretHit(p.firstChild as Text, p.textContent.indexOf('system'), p);

  let settings: ExtensionSettings = {
    ...DEFAULT_SETTINGS,
    sourceLang: 'en',
    targetLang: 'zh-TW',
    sentenceShortcut: 'alt_shift'
  };
  const lookupSpan = vi.fn();
  const translatePageText = vi.fn<NonNullable<WebLearningAdapter['translatePageText']>>(
    () => new Promise(() => {})
  );
  const ctrl = new WebLearningController({
    url: 'https://example.org/en-article',
    getSettings: () => settings,
    adapter: { lookupSpan, lookupWordOffline: vi.fn(), translatePageText },
    hoverDelayMs: 0
  });
  try {
    // Plain Alt+Hover stays strictly Chinese-only even when sourceLang is en
    p.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true, altKey: true, shiftKey: false, clientX: 10, clientY: 10
    }));
    await vi.advanceTimersByTimeAsync(200);
    await flush();
    expect(lookupSpan).not.toHaveBeenCalled();
    expect(translatePageText).not.toHaveBeenCalled();

    // Alt+Shift extracts and translates the surrounding English sentence
    p.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true, altKey: true, shiftKey: true, clientX: 10, clientY: 10
    }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(translatePageText).toHaveBeenCalledTimes(1);
    expect(translatePageText).toHaveBeenCalledWith(expect.objectContaining({
      text: target,
      sourceLanguage: 'en',
      targetLanguage: 'zh-TW',
      mode: 'ai_first'
    }));

    // Close card, switch to ctrl_shift shortcut with sourceLang=auto -> works
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    settings = { ...settings, sourceLang: 'auto', sentenceShortcut: 'ctrl_shift' };
    ctrl.updateSettings(settings);
    p.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true, ctrlKey: true, shiftKey: true, clientX: 12, clientY: 10
    }));
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(translatePageText).toHaveBeenCalledTimes(2);
    expect(translatePageText).toHaveBeenLastCalledWith(expect.objectContaining({
      text: target,
      sourceLanguage: 'auto',
      targetLanguage: 'zh-TW',
      mode: 'ai_first'
    }));

    // Close card, switch to zh-TW -> non-Chinese sentence hover suppressed
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    settings = { ...settings, sourceLang: 'zh-TW', targetLang: 'vi', sentenceShortcut: 'alt_shift' };
    ctrl.updateSettings(settings);
    p.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true, altKey: true, shiftKey: true, clientX: 14, clientY: 10
    }));
    await vi.advanceTimersByTimeAsync(600);
    await flush();
    expect(translatePageText).toHaveBeenCalledTimes(2);

    // Noisy non-Chinese hover target (pure URL / number) suppressed even in en mode
    settings = { ...settings, sourceLang: 'en', targetLang: 'zh-TW', sentenceShortcut: 'alt_shift' };
    ctrl.updateSettings(settings);
    const noisy = document.createElement('p');
    noisy.textContent = 'https://example.com/docs';
    document.body.append(noisy);
    mockCaretHit(noisy.firstChild as Text, 4, noisy);
    noisy.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true, altKey: true, shiftKey: true, clientX: 16, clientY: 10
    }));
    await vi.advanceTimersByTimeAsync(600);
    await flush();
    expect(translatePageText).toHaveBeenCalledTimes(2);
  } finally {
    ctrl.destroy();
  }
});

describe('Reading Mode copy sanitizer & Threads context exclusion (v2.3 T1)', () => {
  function dispatchCopy(target: EventTarget = document) {
    const data: Record<string, string> = {};
    const setData = vi.fn((type: string, value: string) => {
      data[type] = value;
    });
    const event = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      configurable: true,
      value: { setData }
    });
    target.dispatchEvent(event);
    return { event, data, setData };
  }

  function selectContents(node: Node) {
    const range = document.createRange();
    range.selectNodeContents(node);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    return range;
  }

  it('copies clean single-line Chinese text without spurious newlines or phonetic text across Reading Modes and keeps dual-row alignment intact', async () => {
    const sentence = '妳必須接受你很可愛很漂亮這件事';
    const chars = Array.from(sentence);
    const annotate = vi.fn(async (texts: string[], mode: Exclude<import('../src/shared/types').ReadingMode, 'off'>) =>
      texts.map((text) => {
        if (text === sentence) {
          return chars.map((ch, idx) => ({
            text: ch,
            reading: mode.startsWith('han_viet') ? `hv${idx}` : `py${idx}`,
            ...(mode.startsWith('both') && idx !== 1 ? { hanViet: `hv${idx}` } : {})
          }));
        }
        return Array.from(text).map((ch) => ({
          text: ch,
          reading: mode.startsWith('han_viet') ? 'hv' : 'py',
          ...(mode.startsWith('both') ? { hanViet: 'hv' } : {})
        }));
      })
    );

    const p = document.createElement('p');
    p.textContent = sentence;
    document.body.append(p);

    const reader = new ReadingModeAnnotator({
      doc: document,
      win: window,
      annotate,
      mutationDelayMs: 0
    });

    try {
      for (const mode of ['pinyin', 'han_viet', 'both', 'both_char'] as const) {
        await reader.setMode(mode);
        const rubies = Array.from(p.querySelectorAll<HTMLElement>('ruby[data-mbt-reading="1"]'));
        expect(rubies.length).toBe(chars.length);

        // Insert a spurious newline between the first two adjacent ruby nodes to simulate layout/serialization noise.
        const spuriousNl = document.createTextNode('\n');
        rubies[0].after(spuriousNl);
        // Add an <rp> element to verify both <rt> and <rp> are stripped.
        const rp = document.createElement('rp');
        rp.textContent = '(';
        rubies[0].append(rp);

        if (mode === 'both') {
          // Dual-row alignment padding stays intact when one reading row is missing.
          expect(rubies[1].style.paddingBottom).toBeTruthy();
        }

        selectContents(p);
        const { event, data } = dispatchCopy(p);
        expect(event.defaultPrevented).toBe(true);
        expect(data['text/plain']).toBe(sentence);
        spuriousNl.remove();
        rp.remove();
      }

      // Preserve real block/line breaks (<br>, <p>, <div>) across multi-paragraph annotated text.
      const article = document.createElement('article');
      article.innerHTML = '<p>第一行<br>第二行</p>\n<p>第三行</p><div>第四行</div>';
      document.body.replaceChildren(article);
      await reader.setMode('off');
      await reader.setMode('pinyin');
      selectContents(article);
      const multi = dispatchCopy(article);
      expect(multi.event.defaultPrevented).toBe(true);
      expect(multi.data['text/plain']).toBe('第一行\n第二行\n第三行\n第四行');

      // Plain unannotated selection is left untouched so native copy & rich text work.
      const plain = document.createElement('span');
      plain.textContent = 'Hello world';
      document.body.append(plain);
      selectContents(plain);
      const plainCopy = dispatchCopy(plain);
      expect(plainCopy.event.defaultPrevented).toBe(false);

      // Toggling Reading Mode off removes the copy listener completely.
      await reader.setMode('off');
      const rawRuby = document.createElement('p');
      rawRuby.innerHTML = '<ruby data-mbt-reading="1">妳<rt>nǐ</rt></ruby>\n<ruby data-mbt-reading="1">必<rt>bì</rt></ruby>';
      document.body.append(rawRuby);
      selectContents(rawRuby);
      const afterOff = dispatchCopy(rawRuby);
      expect(afterOff.event.defaultPrevented).toBe(false);
    } finally {
      reader.destroy();
    }
  });

  it('excludes sibling Threads UI controls and non-ruby inline-flex/block/grid boundaries from hover and selection context while preserving ruby and reading wrappers', async () => {
    const post = document.createElement('div');
    post.innerHTML = [
      '<span>我愛你</span>',
      '<span role="button">Translate</span>',
      '<button>Like 3.8K</button>',
      '<button>Reply 2</button>',
      '<button>Repost 590</button>',
      '<button>Share 2K</button>',
      '<span role="menuitem">Save</span>',
      '<span role="tab">Follow</span>',
      '<span role="navigation">NavLink</span>',
      '<div role="toolbar"><button>ToolbarBtn</button></div>',
      '<nav>TopNav</nav>',
      '<footer>FooterText</footer>',
      '<header>HeaderText</header>',
      '<span style="display: inline-flex">FlexBadge</span>',
      '<span style="display: inline-block">BlockBadge</span>',
      '<span style="display: inline-grid">GridBadge</span>'
    ].join('');
    document.body.append(post);

    const textSpan = post.querySelector('span')!;
    const textNode = textSpan.firstChild as Text;
    mockCaretHit(textNode, 0, textSpan);

    // 1. Direct caret hit-test must capture strictly '我愛你'.
    const hit = hitTestChineseAtPoint(document, 10, 10);
    expect(hit).not.toBeNull();
    expect(hit!.text).toBe('我愛你');
    expect(hit!.contextSentence).toBe('我愛你');

    // 2. Saving a Vocabulary Item from Selection Lookup via container-element Range (startContainer = post)
    // must capture strictly '我愛你' without leaking sibling controls.
    const loveEntry = makeEntry('我愛你', '我愛你', '我爱你', 'wǒ ài nǐ', 'anh yêu em');
    const savedItems: Array<{ contextSentence?: string }> = [];
    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeSpanMatch('我愛你', loveEntry, 0, 3)),
      lookupWordOffline: vi.fn(async () => loveEntry)
    };
    const ctrl = new WebLearningController({
      url: 'https://www.threads.net/@demo/post/1',
      getSettings: () => DEFAULT_SETTINGS,
      adapter,
      popupCallbacks: {
        onSaveVocabulary: (item) => {
          savedItems.push(item);
          return true;
        }
      },
      hoverDelayMs: 0,
      selectionDelayMs: 0
    });

    try {
      const range = document.createRange();
      range.setStart(post, 0);
      range.setEnd(post, 1);
      range.getClientRects = () =>
        [{ left: 10, top: 20, right: 60, bottom: 40, width: 50, height: 20 }] as unknown as DOMRectList;
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();

      const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
      shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!.click();
      await flush();
      shadow.querySelector<HTMLButtonElement>('.mbt-lookup-save-vocab')!.click();
      await flush();

      expect(savedItems).toHaveLength(1);
      const ctx = savedItems[0].contextSentence ?? '';
      expect(ctx).toBe('我愛你');
      for (const leaked of ['Translate', 'Like', '3.8K', 'Reply', 'Repost', 'Share', 'Save', 'Follow', 'NavLink', 'ToolbarBtn', 'TopNav', 'FooterText', 'HeaderText', 'FlexBadge', 'BlockBadge', 'GridBadge']) {
        expect(ctx).not.toContain(leaked);
      }
    } finally {
      ctrl.destroy();
    }

    // 3. Hovering text INSIDE a button still works when the button contains hitNode.
    const btn = post.querySelector('button')!;
    btn.textContent = '追蹤';
    mockCaretHit(btn.firstChild as Text, 0, btn);
    const btnHit = hitTestChineseAtPoint(document, 10, 10);
    expect(btnHit?.text).toBe('追蹤');

    // 4. Reading Mode inline-flex rubies, data-mbt-reading-wrap spans, and simple inline spans stay joined.
    const readingHost = document.createElement('div');
    readingHost.style.display = 'flex';
    readingHost.innerHTML =
      '<span data-mbt-reading-wrap="1">' +
      '<ruby data-mbt-reading="1" style="display: inline-flex">我<rt>wǒ</rt></ruby>' +
      '<ruby data-mbt-reading="1" style="display: inline-flex">愛<rt>ài</rt></ruby>' +
      '<span>你</span>' +
      '</span>';
    document.body.append(readingHost);
    const firstBase = readingHost.querySelector('ruby')!.firstChild as Text;
    mockCaretHit(firstBase, 0, readingHost.querySelector('ruby')!);
    const readingHit = hitTestChineseAtPoint(document, 10, 10);
    expect(readingHit?.text).toBe('我愛你');
    expect(readingHit?.contextSentence).toBe('我愛你');
  });

  it('strips orphaned <rt>/<rp> text in Selection Lookup even when selection starts or ends inside a ruby node', async () => {
    const container = document.createElement('p');
    container.innerHTML =
      '<ruby data-mbt-reading="1">我<rt>wǒ</rt><rp>(</rp></ruby>' +
      '<ruby data-mbt-reading="1">愛<rt>ài</rt></ruby>' +
      '<span>你</span>';
    document.body.append(container);

    const lookupSpan = vi.fn(async () =>
      makeSpanMatch('愛你', makeEntry('愛你', '愛你', '爱你', 'ài nǐ', 'yêu em'), 0, 2)
    );
    const ctrl = new WebLearningController({
      url: 'https://example.org/ruby-orphan',
      getSettings: () => DEFAULT_SETTINGS,
      adapter: { lookupSpan, lookupWordOffline: vi.fn(async () => null) },
      selectionDelayMs: 0
    });

    try {
      // Selection starts directly inside the first ruby's <rt> and ends at '你'.
      const firstRtText = container.querySelector('rt')!.firstChild as Text;
      const lastSpanText = container.querySelector('span')!.firstChild as Text;
      const range = document.createRange();
      range.setStart(firstRtText, 0);
      range.setEnd(lastSpanText, 1);
      range.getClientRects = () =>
        [{ left: 10, top: 20, right: 60, bottom: 40, width: 50, height: 20 }] as unknown as DOMRectList;
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);

      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();

      const shadow = document.getElementById('mbt-web-learning-host')!.shadowRoot!;
      const trigger = shadow.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!;
      // Note: controller checks isExcludedWebTarget(sel.anchorNode) so start inside <rt> hides trigger;
      // verify orphaned <rt> inside a non-excluded span still strips cleanly when anchorNode is the base text or parent.
      expect(trigger.hidden).toBe(true);

      // Start at container child index 0's <rp> or base text through span, so anchorNode is element `container` (not <rt>).
      const spanRange = document.createRange();
      spanRange.setStart(container, 0);
      spanRange.setEnd(lastSpanText, 1);
      spanRange.getClientRects = () =>
        [{ left: 10, top: 20, right: 60, bottom: 40, width: 50, height: 20 }] as unknown as DOMRectList;
      sel.removeAllRanges();
      sel.addRange(spanRange);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();
      expect(trigger.hidden).toBe(false);
      trigger.click();
      await flush();
      expect(lookupSpan).toHaveBeenCalledWith('我愛你', 0);

      // Orphaned <rt> inside a native (non data-mbt-reading) partial clone must also be stripped.
      const nativeContainer = document.createElement('div');
      nativeContainer.innerHTML = '<span>我</span><rt>wǒ</rt><rp>)</rp><span>愛你</span>';
      document.body.append(nativeContainer);
      const nativeRange = document.createRange();
      nativeRange.selectNodeContents(nativeContainer);
      nativeRange.getClientRects = () =>
        [{ left: 10, top: 20, right: 60, bottom: 40, width: 50, height: 20 }] as unknown as DOMRectList;
      sel.removeAllRanges();
      sel.addRange(nativeRange);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await flush();
      expect(trigger.hidden).toBe(false);
      trigger.click();
      await flush();
      expect(lookupSpan).toHaveBeenLastCalledWith('我愛你', 0);
    } finally {
      ctrl.destroy();
    }
  });
});
