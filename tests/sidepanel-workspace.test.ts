// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DictionaryEntry } from '../src/shared/dictionary-types';
import type { RuntimeMessage } from '../src/shared/types';

const loadSidePanelHtml = () =>
  readFileSync(resolve(__dirname, '../src/sidepanel/sidepanel.html'), 'utf8').replace(
    /<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g,
    ''
  );

interface StubOptions {
  initialSettings?: Record<string, unknown>;
  activeSiteState?: {
    hostname: string | null;
    url: string;
    supported: boolean;
    readingMode: import('../src/shared/types').ReadingMode;
    blacklisted: boolean;
  };
  onRuntimeMessage?: (msg: RuntimeMessage) => unknown;
}

function setupSidePanelEnvironment(options: StubOptions = {}) {
  const store: Record<string, unknown> = {
    mbt_settings_v1: options.initialSettings ?? {},
    mbt_gemma4_clean_v10: true
  };
  const storageListeners: Array<
    (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
  > = [];
  const runtimeListeners: Array<(msg: RuntimeMessage) => void> = [];
  const tabActivatedListeners: Array<() => void> = [];

  let siteState = options.activeSiteState ?? {
    hostname: 'zh.wikipedia.org',
    url: 'https://zh.wikipedia.org/wiki/台灣',
    supported: true,
    readingMode: 'off' as const,
    blacklisted: false
  };

  const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
    const custom = options.onRuntimeMessage?.(msg);
    if (custom !== undefined) return custom;

    switch (msg.type) {
      case 'GET_SESSION_STATE':
        return { ok: true, session: null, archive: [] };
      case 'GET_MEET_STATUS':
        return { ok: true, hasMeetTab: false, inRoom: false, captionDetected: false, meetingCode: '', platform: 'meet' };
      case 'GET_ACTIVE_SITE_STATE':
        return { ok: true, ...siteState };
      case 'SET_SITE_READING_MODE':
        siteState = {
          ...siteState,
          readingMode: siteState.blacklisted ? 'off' : msg.mode
        };
        return { ok: true, hostname: siteState.hostname, readingMode: siteState.readingMode, blacklisted: siteState.blacklisted };
      case 'SET_SITE_BLACKLIST':
        siteState = {
          ...siteState,
          blacklisted: msg.blacklisted,
          readingMode: msg.blacklisted ? 'off' : siteState.readingMode
        };
        return { ok: true, hostname: siteState.hostname, readingMode: siteState.readingMode, blacklisted: siteState.blacklisted };
      default:
        return { ok: true, archive: [] };
    }
  });

  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          Object.fromEntries([keys].flat().map((k) => [k, structuredClone(store[k])])),
        set: async (fields: Record<string, unknown>) => {
          const changes: Record<string, chrome.storage.StorageChange> = {};
          for (const [k, v] of Object.entries(fields)) {
            changes[k] = { oldValue: store[k], newValue: structuredClone(v) };
            store[k] = structuredClone(v);
          }
          for (const cb of storageListeners) cb(changes, 'local');
        },
        remove: async (key: string) => {
          delete store[key];
        }
      },
      onChanged: {
        addListener: (cb: (typeof storageListeners)[number]) => storageListeners.push(cb),
        removeListener: () => {}
      }
    },
    tabs: {
      onActivated: { addListener: (cb: () => void) => tabActivatedListeners.push(cb) },
      onUpdated: { addListener: () => {} }
    },
    runtime: {
      getURL: (p: string) => 'chrome-extension://test/' + p,
      onMessage: { addListener: (cb: (msg: RuntimeMessage) => void) => runtimeListeners.push(cb) },
      sendMessage
    }
  });

  return {
    store,
    sendMessage,
    setSiteState: (next: typeof siteState) => {
      siteState = next;
    },
    triggerTabActivated: () => tabActivatedListeners.forEach((cb) => cb()),
    deliverRuntimeMessage: (msg: RuntimeMessage) => runtimeListeners.forEach((cb) => cb(msg))
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

describe('Side Panel Current Site Bar & Workspace', () => {
  it('displays active tab hostname and toggles Reading Mode and Site Blacklist controls', async () => {
    vi.useFakeTimers();
    const env = setupSidePanelEnvironment();
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const hostEl = document.getElementById('current-site-host')!;
    const blacklistBtn = document.getElementById('btn-site-blacklist') as HTMLButtonElement;
    const pinyinBtn = document.querySelector<HTMLButtonElement>(
      '[data-reading-mode="pinyin"]'
    )!;
    const hanVietBtn = document.querySelector<HTMLButtonElement>(
      '[data-reading-mode="han_viet"]'
    )!;
    const offBtn = document.querySelector<HTMLButtonElement>('[data-reading-mode="off"]')!;

    expect(hostEl.textContent).toBe('zh.wikipedia.org');
    expect(blacklistBtn.disabled).toBe(false);
    expect(blacklistBtn.getAttribute('aria-pressed')).toBe('false');
    expect(offBtn.getAttribute('aria-pressed')).toBe('true');

    const dropdown = document.querySelector<HTMLDetailsElement>('.site-bar-reading')!;
    const choice = document.getElementById('current-reading-mode')!;
    expect(choice.textContent).toBe('Tắt');
    dropdown.open = true;
    pinyinBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'SET_SITE_READING_MODE',
      hostname: 'zh.wikipedia.org',
      mode: 'pinyin'
    });
    expect(choice.textContent).toBe('Pinyin');
    expect(dropdown.open).toBe(false);
    expect(pinyinBtn.hidden).toBe(true);
    expect(pinyinBtn.getAttribute('aria-pressed')).toBe('true');
    expect(offBtn.getAttribute('aria-pressed')).toBe('false');

    const both = document.querySelector<HTMLButtonElement>('[data-reading-mode="both"]')!;
    both.click();
    await vi.advanceTimersByTimeAsync(0);
    document.getElementById('site-character-mode')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'SET_SITE_READING_MODE', hostname: 'zh.wikipedia.org', mode: 'both_char'
    });
    expect(choice.textContent).toBe('Cả hai · Từng chữ');
    expect(both.getAttribute('aria-pressed')).toBe('true');

    // Blacklisting disables Reading Mode buttons and sets readingMode back to off
    blacklistBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'SET_SITE_BLACKLIST',
      hostname: 'zh.wikipedia.org',
      blacklisted: true
    });
    expect(blacklistBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pinyinBtn.disabled).toBe(true);
    expect(hanVietBtn.disabled).toBe(true);
    expect(offBtn.getAttribute('aria-pressed')).toBe('true');

    // Switching to an unsupported chrome:// tab disables all site controls
    env.setSiteState({
      hostname: null,
      url: 'chrome://extensions',
      supported: false,
      readingMode: 'off',
      blacklisted: false
    });
    env.triggerTabActivated();
    await vi.advanceTimersByTimeAsync(0);
    expect(blacklistBtn.disabled).toBe(true);
    expect(offBtn.disabled).toBe(true);
  });

  it('switches five top-level tabs cleanly with keyboard navigation, Vietnamese/English copy, and dark mode CSS', async () => {
    vi.useFakeTimers();
    setupSidePanelEnvironment();
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const topTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.top-tab'));
    expect(topTabs.map((t) => t.dataset.topTab)).toEqual([
      'live',
      'dictionary',
      'translate',
      'vocabulary',
      'settings'
    ]);
    expect(topTabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('top-panel-live')?.hidden).toBe(false);
    expect(document.getElementById('top-panel-dictionary')?.hidden).toBe(true);

    // ArrowRight moves focus and activates Dictionary tab
    topTabs[0].focus();
    topTabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(topTabs[1].getAttribute('aria-selected')).toBe('true');
    expect(topTabs[1].tabIndex).toBe(0);
    expect(topTabs[0].tabIndex).toBe(-1);
    expect(document.getElementById('top-panel-dictionary')?.hidden).toBe(false);
    expect(document.getElementById('top-panel-live')?.hidden).toBe(true);

    // End jumps to Settings, Home jumps back to Live Captions
    topTabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(topTabs[4].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('top-panel-settings')?.hidden).toBe(false);

    topTabs[4].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(topTabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('top-panel-live')?.hidden).toBe(false);

    // Vietnamese copy by default, toggles cleanly to English
    expect(topTabs[1].textContent?.trim()).toBe('Từ điển');
    document.getElementById('btn-ui-lang')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(topTabs[1].textContent?.trim()).toBe('Dictionary');

    // System light/dark mode support + visible focus indicators in CSS
    const css = readFileSync(resolve(__dirname, '../src/sidepanel/sidepanel.css'), 'utf8');
    expect(css).toContain('@media (prefers-color-scheme: dark)');
    expect(css).toContain('.top-tab:focus-visible');
  });

  it('searches Dictionary tab, renders Hán Việt, senses, speech playback with missing-voice warning, and expandable Character Entries with unknown markers', async () => {
    vi.useFakeTimers();

    const qianliEntry: DictionaryEntry = {
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      readings: [
        {
          pinyin: 'qián lì',
          source: 'cvdict',
          senses: [{ meaning: 'tiềm năng; năng lực tiềm ẩn', source: 'cvdict' }],
          english: ['potential', 'capacity']
        }
      ],
      hanViet: {
        reading: 'tiềm lực',
        source: 'character-derived',
        label: 'Hán Việt (ghép theo chữ)',
        isTranslation: false,
        complete: true,
        perChar: [
          { character: '潛', readings: ['tiềm'], selected: 'tiềm' },
          { character: '力', readings: ['lực'], selected: 'lực' }
        ]
      },
      characters: [
        {
          character: '潛',
          readings: ['qián'],
          hanViet: ['tiềm'],
          hanVietSource: 'unihan',
          radical: { number: 85, glyph: '水', simplified: false, residualStrokes: 12 },
          strokeCount: 15,
          meanings: [],
          english: ['hide', 'latent'],
          knownFields: {
            readings: true,
            hanViet: true,
            radical: true,
            strokeCount: true,
            meanings: false,
            english: true
          }
        },
        {
          character: '㑸',
          readings: ['yáo'],
          hanViet: [],
          hanVietSource: 'unknown',
          radical: { number: 9, glyph: '人', simplified: false, residualStrokes: 10 },
          strokeCount: 12,
          meanings: [],
          english: [],
          knownFields: {
            readings: true,
            hanViet: false,
            radical: true,
            strokeCount: true,
            meanings: false,
            english: false
          }
        }
      ]
    };

    const env = setupSidePanelEnvironment({
      onRuntimeMessage: (msg) => {
        if (msg.type === 'LOOKUP_DICTIONARY_DETAILS') {
          return {
            ok: true,
            query: msg.query,
            entry: qianliEntry,
            characters: qianliEntry.characters ?? [],
            suggestions: []
          };
        }
        return undefined;
      }
    });

    const speakMock = vi.fn();
    const cancelMock = vi.fn();
    let voices: Array<{ lang: string; voiceURI: string }> = [{ lang: 'zh-TW', voiceURI: 'zh-tw-1' }];
    vi.stubGlobal('speechSynthesis', {
      speak: speakMock,
      cancel: cancelMock,
      getVoices: () => voices.map(v => ({ localService: true, ...v }))
    });
    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        text: string;
        lang = '';
        rate = 1;
        voice: unknown = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }
    );

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-dictionary')?.click();
    const searchInput = document.getElementById('inp-dict-search') as HTMLInputElement;
    const searchForm = document.getElementById('dict-search-form') as HTMLFormElement;
    searchInput.value = '潛力';
    searchForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'LOOKUP_DICTIONARY_DETAILS',
      query: '潛力'
    });

    const container = document.getElementById('dict-details-container')!;
    expect(container.textContent).toContain('潛力');
    expect(container.textContent).toContain('Giản thể: 潜力');
    expect(container.textContent).toContain('qián lì');
    expect(container.textContent).toContain('Hán Việt (ghép theo chữ)');
    expect(container.textContent).toContain('tiềm lực');
    expect(container.textContent).toContain('tiềm năng; năng lực tiềm ẩn');

    // Expandable Character Entry breakdowns show known fields and explicitly mark unknown fields
    const charCards = Array.from(container.querySelectorAll<HTMLDetailsElement>('.dict-char-card'));
    expect(charCards).toHaveLength(2);
    expect(charCards[0].textContent).toContain('水');
    expect(charCards[0].textContent).toContain('15 nét');
    expect(charCards[1].textContent).toContain('Chưa có dữ liệu');

    // Speech playback uses zh-TW by default
    document.getElementById('btn-dict-speak')?.click();
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(speakMock).toHaveBeenCalledTimes(1);
    expect(speakMock.mock.calls[0][0]).toMatchObject({ text: '潛力', lang: 'zh-TW', rate: 1 });

    // Missing Chinese voice shows clear non-blocking warning
    voices = [{ lang: 'en-US', voiceURI: 'en-1' }];
    document.getElementById('btn-dict-speak')?.click();
    const notice = document.getElementById('dict-speech-notice')!;
    expect(notice.classList.contains('hidden')).toBe(false);
    expect(notice.textContent).toContain('zh-TW');
  });

  it('supports on-demand CC-CEDICT translation and ignores stale search responses in Dictionary tab', async () => {
    vi.useFakeTimers();

    let resolveFirst!: (val: unknown) => void;
    const firstPromise = new Promise((r) => {
      resolveFirst = r;
    });

    const erxianEntry: DictionaryEntry = {
      word: '二線',
      traditional: '二線',
      simplified: '二线',
      readings: [
        {
          pinyin: 'èr xiàn',
          source: 'cedict',
          senses: [{ meaning: 'second line of defense' }]
        }
      ],
      characters: []
    };

    const env = setupSidePanelEnvironment({
      onRuntimeMessage: (msg) => {
        if (msg.type === 'LOOKUP_DICTIONARY_DETAILS') {
          if (msg.query === '舊詞') return firstPromise;
          return { ok: true, query: msg.query, entry: erxianEntry, characters: [], suggestions: [] };
        }
        if (msg.type === 'TRANSLATE_DICTIONARY_SENSES') {
          return { ok: true, senses: ['tuyến phòng thủ thứ hai'] };
        }
        return undefined;
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-dictionary')?.click();
    const searchInput = document.getElementById('inp-dict-search') as HTMLInputElement;
    const searchForm = document.getElementById('dict-search-form') as HTMLFormElement;

    // Start first slow request
    searchInput.value = '舊詞';
    searchForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    // Immediately submit second request before first resolves
    searchInput.value = '二線';
    searchForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(document.getElementById('dict-details-container')?.textContent).toContain('二線');

    // Late resolution of first request must be ignored
    resolveFirst({
      ok: true,
      query: '舊詞',
      entry: { word: '舊詞', traditional: '舊詞', simplified: '旧词', readings: [] },
      characters: []
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(document.getElementById('dict-details-container')?.textContent).toContain('二線');
    expect(document.getElementById('dict-details-container')?.textContent).not.toContain('舊詞');

    // Explicit on-demand CC-CEDICT translation
    const translateBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('#dict-details-container button'))
      .find((b) => b.textContent?.includes('Dịch các nghĩa'));
    expect(translateBtn).toBeDefined();
    translateBtn!.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'TRANSLATE_DICTIONARY_SENSES',
      word: '二線',
      pinyin: 'èr xiàn'
    });
    expect(document.getElementById('dict-details-container')?.textContent).toContain('tuyến phòng thủ thứ hai');
  });

  it('opens Dictionary tab populated with entry via pending details on startup and live DICTIONARY_DETAILS_OPENED message', async () => {
    vi.useFakeTimers();

    const bankEntry: DictionaryEntry = {
      word: '銀行',
      traditional: '銀行',
      simplified: '银行',
      readings: [
        {
          pinyin: 'yín háng',
          source: 'editorial',
          senses: [{ meaning: 'ngân hàng', pos: 'Danh từ' }]
        }
      ],
      hanViet: {
        reading: 'ngân hàng',
        source: 'curated',
        label: 'Hán Việt',
        isTranslation: false,
        complete: true,
        perChar: [
          { character: '銀', readings: ['ngân'], selected: 'ngân' },
          { character: '行', readings: ['hàng'], selected: 'hàng' }
        ]
      },
      characters: [
        {
          character: '銀',
          readings: ['yín'],
          hanViet: ['ngân'],
          hanVietSource: 'unihan',
          radical: { number: 167, glyph: '金', simplified: false, residualStrokes: 6 },
          strokeCount: 14,
          meanings: ['bạc'],
          english: ['silver'],
          knownFields: {
            readings: true,
            hanViet: true,
            radical: true,
            strokeCount: true,
            meanings: true,
            english: true
          }
        }
      ]
    };

    const env = setupSidePanelEnvironment();
    env.store.mbt_pending_dict_details_v1 = {
      word: '銀行',
      entry: bankEntry,
      pinyin: 'yín háng',
      createdAt: Date.now()
    };

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    // Cold-start consumed pending details -> opened Dictionary tab directly
    expect(document.getElementById('top-tab-dictionary')?.getAttribute('aria-selected')).toBe('true');
    expect((document.getElementById('inp-dict-search') as HTMLInputElement).value).toBe('銀行');
    expect(document.getElementById('dict-details-container')?.textContent).toContain('ngân hàng');
    expect(env.store.mbt_pending_dict_details_v1).toBeUndefined();

    // Switch back to Live Captions, then receive live DICTIONARY_DETAILS_OPENED message
    document.getElementById('top-tab-live')?.click();
    expect(document.getElementById('top-tab-live')?.getAttribute('aria-selected')).toBe('true');

    const walkEntry: DictionaryEntry = {
      word: '行走',
      traditional: '行走',
      simplified: '行走',
      readings: [
        { pinyin: 'xíng zǒu', source: 'cvdict', senses: [{ meaning: 'đi bộ' }] }
      ],
      characters: [
        {
          character: '行',
          readings: ['xíng', 'háng'],
          hanViet: ['hành', 'hàng'],
          hanVietSource: 'unihan',
          radical: { number: 144, glyph: '行', simplified: false, residualStrokes: 0 },
          strokeCount: 6,
          meanings: ['đi'],
          english: ['walk'],
          knownFields: {
            readings: true,
            hanViet: true,
            radical: true,
            strokeCount: true,
            meanings: true,
            english: true
          }
        }
      ]
    };

    env.deliverRuntimeMessage({
      type: 'DICTIONARY_DETAILS_REQUESTED',
      details: {
        word: '行走',
        entry: walkEntry,
        pinyin: 'xíng zǒu',
        createdAt: Date.now()
      }
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(document.getElementById('top-tab-dictionary')?.getAttribute('aria-selected')).toBe('true');
    expect((document.getElementById('inp-dict-search') as HTMLInputElement).value).toBe('行走');
    expect(document.getElementById('dict-details-container')?.textContent).toContain('đi bộ');
  });

  it('displays attested examples and sense-linked synonyms with provenance labels and explicit unavailable states in Dictionary tab', async () => {
    vi.useFakeTimers();

    const xuexiEntry: DictionaryEntry = {
      word: '學習',
      traditional: '學習',
      simplified: '学习',
      readings: [
        { pinyin: 'xué xí', source: 'editorial', senses: [{ meaning: 'học, học tập', pos: 'Động từ' }] }
      ],
      examples: [
        {
          chinese: '我在學習中文。',
          pinyin: 'wǒ zài xué xí zhōng wén 。',
          vietnamese: 'Tôi đang học tiếng Trung.',
          source: 'editorial'
        },
        {
          chinese: '到了最後，大家一定要靠自己學習。',
          vietnamese: 'Rốt cuộc, ai cũng phải tự học thôi.',
          source: 'tatoeba'
        }
      ],
      synonyms: [
        {
          synsetId: 'cow-00604576-v',
          pos: 'v',
          definition: '获取知识',
          source: 'cow',
          words: [
            { word: '學會', traditional: '學會', simplified: '学会', pinyin: 'xué huì' },
            { word: '記憶', traditional: '記憶', simplified: '记忆', pinyin: 'jì yì' }
          ]
        }
      ],
      characters: []
    };

    const bareEntry: DictionaryEntry = {
      word: '二線',
      traditional: '二線',
      simplified: '二线',
      readings: [{ pinyin: 'èr xiàn', source: 'cedict', senses: [{ meaning: 'second line of defense' }] }],
      characters: []
    };

    const env = setupSidePanelEnvironment({
      onRuntimeMessage: (msg) => {
        if (msg.type === 'LOOKUP_DICTIONARY_DETAILS') {
          if (msg.query === '學習') {
            return { ok: true, query: '學習', entry: xuexiEntry, characters: [], suggestions: [] };
          }
          return { ok: true, query: msg.query, entry: bareEntry, characters: [], suggestions: [] };
        }
        return undefined;
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-dictionary')?.click();
    const searchInput = document.getElementById('inp-dict-search') as HTMLInputElement;
    const searchForm = document.getElementById('dict-search-form') as HTMLFormElement;

    searchInput.value = '學習';
    searchForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);

    const container = document.getElementById('dict-details-container')!;
    const examplesSec = container.querySelector('.dict-examples-section')!;
    expect(examplesSec.textContent).toContain('我在學習中文。');
    expect(examplesSec.textContent).toContain('wǒ zài xué xí zhōng wén 。');
    expect(examplesSec.textContent).toContain('Biên tập');
    expect(examplesSec.textContent).toContain('Tatoeba');
    expect(examplesSec.textContent).toContain('Rốt cuộc, ai cũng phải tự học thôi.');
    // Second example has no pinyin -> omits .dict-example-py node cleanly
    const exampleCards = Array.from(examplesSec.querySelectorAll('.dict-example-card'));
    expect(exampleCards[0].querySelector('.dict-example-py')?.textContent).toBe('wǒ zài xué xí zhōng wén 。');
    expect(exampleCards[1].querySelector('.dict-example-py')).toBeNull();

    const synonymsSec = container.querySelector('.dict-synonyms-section')!;
    expect(synonymsSec.textContent).toContain('Chinese Open Wordnet');
    expect(synonymsSec.textContent).toContain('Động từ');
    expect(synonymsSec.textContent).toContain('获取知识');
    const synChip = Array.from(synonymsSec.querySelectorAll<HTMLButtonElement>('.dict-chip')).find(
      (b) => b.textContent === '學會'
    );
    expect(synChip).toBeDefined();

    // Clicking synonym chip triggers search for that synonym
    synChip!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'LOOKUP_DICTIONARY_DETAILS',
      query: '學會'
    });

    // Entry without examples or synonyms displays explicit unavailable states
    expect(container.querySelector('.dict-examples-section .dict-unavailable')?.textContent).toContain(
      'Chưa có câu ví dụ'
    );
    expect(container.querySelector('.dict-synonyms-section .dict-unavailable')?.textContent).toContain(
      'Chưa có từ đồng nghĩa'
    );
  });

  it('promotes English definitions, hides Vietnamese examples and character meanings, and shows target-aware machine badges in Dictionary tab', async () => {
    vi.useFakeTimers();

    const sampleEntry: DictionaryEntry = {
      word: '學習',
      traditional: '學習',
      simplified: '学习',
      readings: [
        {
          pinyin: 'xué xí',
          source: 'editorial',
          senses: [
            {
              meaning: 'học, học tập',
              example: ['我在學習中文。', 'Tôi đang học tiếng Trung.']
            }
          ],
          english: ['to learn', 'to study']
        }
      ],
      hanViet: {
        reading: 'học tập',
        source: 'character-derived',
        label: 'Hán Việt (ghép theo chữ)',
        isTranslation: false,
        complete: true,
        perChar: []
      },
      examples: [
        {
          chinese: '我在學習中文。',
          pinyin: 'wǒ zài xué xí zhōng wén 。',
          vietnamese: 'Tôi đang học tiếng Trung.',
          source: 'editorial'
        }
      ],
      characters: [
        {
          character: '學',
          readings: ['xué'],
          hanViet: ['học'],
          hanVietSource: 'unihan',
          radical: { number: 39, glyph: '子', simplified: false, residualStrokes: 13 },
          strokeCount: 16,
          meanings: ['học'],
          english: ['learn', 'study'],
          knownFields: {
            readings: true,
            hanViet: true,
            radical: true,
            strokeCount: true,
            meanings: true,
            english: true
          }
        }
      ]
    };

    const machineEntry: DictionaryEntry = {
      word: '二線',
      traditional: '二線',
      simplified: '二线',
      readings: [
        {
          pinyin: 'èr xiàn',
          source: 'cedict',
          senses: [{ meaning: 'second line of defense' }]
        },
        {
          pinyin: 'èr xiàn 2',
          source: 'machine',
          senses: [{ meaning: '第二線' }],
          english: ['second line']
        }
      ],
      characters: []
    };

    const env = setupSidePanelEnvironment({
      initialSettings: { uiLocale: 'en', targetLang: 'en' },
      onRuntimeMessage: (msg) => {
        if (msg.type === 'LOOKUP_DICTIONARY_DETAILS') {
          return {
            ok: true,
            query: msg.query,
            entry: msg.query === '二線' ? machineEntry : sampleEntry,
            characters: msg.query === '二線' ? [] : sampleEntry.characters ?? [],
            suggestions: []
          };
        }
        if (msg.type === 'TRANSLATE_DICTIONARY_SENSES') {
          return { ok: true, senses: ['防衛の第二線'] };
        }
        return undefined;
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-dictionary')?.click();
    const searchInput = document.getElementById('inp-dict-search') as HTMLInputElement;
    const searchForm = document.getElementById('dict-search-form') as HTMLFormElement;
    searchInput.value = '學習';
    searchForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);

    const container = document.getElementById('dict-details-container')!;
    expect(container.textContent).toContain('to learn');
    expect(container.textContent).not.toContain('học, học tập');
    expect(container.textContent).not.toContain('Tôi đang học tiếng Trung.');
    expect(container.querySelector('.dict-examples-section')).toBeNull();
    expect(container.querySelector('.dict-sub-details')).toBeNull();
    expect(container.textContent).toContain('Hán Việt (character-derived)');
    expect(container.querySelector('.dict-char-card')?.textContent).toContain('learn; study');
    expect(container.querySelector('.dict-char-card')?.textContent).not.toContain('EN:');
    expect(container.querySelector('.dict-char-card')?.textContent).not.toContain('học;');
    expect(Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Translate meanings'))).toBeUndefined();

    // Switching targetLang to ja refreshes Dictionary tab automatically and hides Vietnamese char meanings
    env.sendMessage.mockClear();
    await chrome.storage.local.set({
      mbt_settings_v1: { ...(env.store.mbt_settings_v1 as Record<string, unknown>), targetLang: 'ja' }
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'LOOKUP_DICTIONARY_DETAILS',
      query: '學習'
    });
    expect(container.querySelector('.dict-char-card')?.textContent).toContain('EN: learn; study');
    expect(container.querySelector('.dict-char-card')?.textContent).not.toContain('học;');

    searchInput.value = '二線';
    searchForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(container.textContent).toContain('Japanese · machine');
    const jaBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((b) => b.textContent?.includes('Translate meanings to Japanese'));
    expect(jaBtn).toBeDefined();
    jaBtn!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(container.textContent).toContain('Japanese (machine translation)');
    expect(container.textContent).toContain('防衛の第二線');
  });

  it('localizes fallback error messages for NotebookLM prepare and summary generation in Vietnamese', async () => {
    setupSidePanelEnvironment({
      initialSettings: {
        uiLocale: 'vi',
        defaultNotebookUrl: 'https://notebooklm.google.com/notebook/test-1',
        geminiApiKey: 'key-1'
      },
      onRuntimeMessage: (msg) => {
        if (msg.type === 'GET_SESSION_STATE') {
          return {
            ok: true,
            session: {
              id: 's1',
              meetingCode: 'abc-defg-hij',
              title: 'Cuộc họp test',
              startedAt: 1,
              updatedAt: 1,
              segments: [
                {
                  id: 'seg-1',
                  meetingCode: 'abc-defg-hij',
                  speaker: 'Host',
                  sourceText: '你好',
                  translatedText: 'Xin chào',
                  isFinal: true,
                  status: 'done',
                  timestamp: 1
                }
              ]
            }
          };
        }
        if (msg.type === 'PREPARE_NOTEBOOKLM') return { ok: false };
        if (msg.type === 'GENERATE_SUMMARY') return { ok: false };
        return undefined;
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.waitFor(() => {
      expect(document.getElementById('btn-generate-summary')).not.toBeNull();
    });

    document.getElementById('top-tab-live')?.click();
    await vi.waitFor(() => {
      const sel = document.getElementById('sel-export-session') as HTMLSelectElement | null;
      expect(sel && sel.options.length > 0).toBe(true);
    });
    const summaryBtn = document.getElementById('btn-generate-summary') as HTMLButtonElement;
    vi.stubGlobal('confirm', vi.fn(() => true));
    summaryBtn.disabled = false;
    summaryBtn.click();
    await vi.waitFor(() => {
      expect(document.getElementById('summary-output')?.textContent).toContain('Không thể tạo tóm tắt');
    });

    const urlInp = document.getElementById('inp-default-notebook-url') as HTMLInputElement;
    urlInp.value = 'https://notebooklm.google.com/notebook/test-1';
    const nblmBtn = document.getElementById('btn-send-notebooklm') as HTMLButtonElement;
    nblmBtn.disabled = false;
    nblmBtn.click();
    await vi.waitFor(() => {
      expect(document.getElementById('export-status')?.textContent).toContain(
        'Không thể chuẩn bị dữ liệu NotebookLM'
      );
    });
  });
});

it('lets a beginner skip, revisit and try an offline word without granting access', async () => {
  vi.useFakeTimers();
  const env = setupSidePanelEnvironment();
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);

  const guide = document.querySelector<HTMLDetailsElement>('#quick-start')!;
  expect(guide.open).toBe(true);
  document.getElementById('quick-skip')!.click();
  expect(guide.open).toBe(false);
  guide.querySelector('summary')!.click();
  expect(guide.open).toBe(true);
  document.getElementById('quick-word')!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(document.getElementById('top-panel-dictionary')?.hidden).toBe(false);
  expect(document.querySelector<HTMLInputElement>('#inp-dict-search')?.value).toBe('潛力');
  expect(env.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'INJECT_DEMO_CAPTIONS' }));
});

describe('Side Panel NotebookLM Export Status', () => {
  it('renders live captions export status updates, ignores vocabulary kind, and shows inline Retry Copy / Download .txt on fallback and error', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          copied.push(text);
        })
      }
    });
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test-export');
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      const env = setupSidePanelEnvironment({
        initialSettings: { uiLocale: 'en', defaultNotebookUrl: 'https://notebooklm.google.com/notebook/test-1' },
        onRuntimeMessage: (msg) => {
          if (msg.type === 'GET_SESSION_STATE') {
            return {
              ok: true,
              archive: [],
              session: {
                id: 's-exp',
                meetingCode: 'abc-defg-hij',
                title: 'Weekly Sync',
                startedAt: Date.UTC(2026, 11, 29, 5, 0, 0),
                updatedAt: Date.UTC(2026, 11, 29, 5, 5, 0),
                segments: [
                  {
                    id: 'seg-1',
                    meetingCode: 'abc-defg-hij',
                    speaker: 'Host',
                    sourceText: '你好世界',
                    translatedText: 'Hello world',
                    isFinal: true,
                    status: 'done',
                    timestamp: Date.UTC(2026, 11, 29, 5, 1, 0)
                  }
                ]
              }
            };
          }
          return undefined;
        }
      });

      document.body.innerHTML = loadSidePanelHtml();
      await import('../src/sidepanel/index');
      await vi.waitFor(() => {
        const sel = document.getElementById('sel-export-session') as HTMLSelectElement | null;
        expect(sel && sel.options.length > 0).toBe(true);
      });
      await new Promise((r) => setTimeout(r, 0));

      const statusEl = document.getElementById('export-status')!;

      // Progress update
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p1',
          kind: 'captions',
          state: 'progress',
          message: 'Opening Add source dialog...',
          timestamp: Date.now()
        }
      });
      expect(statusEl.classList.contains('hidden')).toBe(false);
      expect(statusEl.classList.contains('progress')).toBe(true);
      expect(statusEl.textContent).toContain('Opening Add source dialog...');
      expect(statusEl.querySelectorAll('button').length).toBe(0);

      // Vocabulary status must be ignored by Live Captions export panel
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p-vocab',
          kind: 'vocabulary',
          state: 'success',
          message: 'Vocabulary source pasted and saved to Notebook automatically!',
          timestamp: Date.now()
        }
      });
      expect(statusEl.textContent).toContain('Opening Add source dialog...');

      // Success update
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p1',
          kind: 'captions',
          state: 'success',
          message: 'Caption source pasted and saved to Notebook automatically!',
          timestamp: Date.now()
        }
      });
      expect(statusEl.classList.contains('warn')).toBe(false);
      expect(statusEl.classList.contains('progress')).toBe(false);
      expect(statusEl.textContent).toContain('Caption source pasted and saved to Notebook automatically!');
      expect(statusEl.querySelectorAll('button').length).toBe(0);

      // Fallback update shows inline Retry Copy and Download .txt actions
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p1',
          kind: 'captions',
          state: 'fallback',
          message: 'Timed out. Press Cmd+V / Ctrl+V.',
          timestamp: Date.now()
        }
      });
      expect(statusEl.classList.contains('warn')).toBe(true);
      const buttons = Array.from(statusEl.querySelectorAll('button'));
      expect(buttons.map((b) => b.textContent)).toEqual(['Retry Copy', 'Download .txt']);

      buttons[0].click();
      await vi.waitFor(() => expect(copied.some((txt) => txt.includes('你好世界'))).toBe(true));

      // Re-deliver error state (since Retry Copy updates status note) and verify Download .txt works
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p1',
          kind: 'captions',
          state: 'error',
          message: 'DOM crash during export',
          timestamp: Date.now()
        }
      });
      expect(statusEl.classList.contains('error')).toBe(true);
      expect(statusEl.classList.contains('warn')).toBe(true);
      const errButtons = Array.from(statusEl.querySelectorAll('button'));
      expect(errButtons.map((b) => b.textContent)).toEqual(['Retry Copy', 'Download .txt']);
      errButtons[1].click();
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      clickSpy.mockRestore();
    }
  });

  it('restores recent captions status (< 5 min) on setup and ignores stale or vocabulary statuses', async () => {
    const env = setupSidePanelEnvironment({
      initialSettings: { uiLocale: 'en' }
    });
    env.store.mbt_notebooklm_status_v1 = {
      payloadId: 'recent-1',
      kind: 'captions',
      state: 'success',
      message: 'Caption source pasted and saved to Notebook automatically!',
      timestamp: Date.now() - 60_000
    };
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.waitFor(() => {
      expect(document.getElementById('export-status')?.textContent).toContain(
        'Caption source pasted and saved to Notebook automatically!'
      );
    });
    expect(document.getElementById('export-status')?.classList.contains('hidden')).toBe(false);

    // Stale status (>= 5 min old) is ignored on fresh reopen
    vi.resetModules();
    document.body.replaceChildren();
    const envStale = setupSidePanelEnvironment({ initialSettings: { uiLocale: 'en' } });
    envStale.store.mbt_notebooklm_status_v1 = {
      payloadId: 'stale-1',
      kind: 'captions',
      state: 'success',
      message: 'Should not appear',
      timestamp: Date.now() - 5 * 60_000 - 1000
    };
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('export-status')?.classList.contains('hidden')).toBe(true);

    // Recent vocabulary status is ignored on fresh reopen
    vi.resetModules();
    document.body.replaceChildren();
    const envVocab = setupSidePanelEnvironment({ initialSettings: { uiLocale: 'en' } });
    envVocab.store.mbt_notebooklm_status_v1 = {
      payloadId: 'vocab-1',
      kind: 'vocabulary',
      state: 'success',
      message: 'Vocabulary exported',
      timestamp: Date.now() - 10_000
    };
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('export-status')?.classList.contains('hidden')).toBe(true);
  });
});
