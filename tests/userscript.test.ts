// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { __MBT_US_NO_AUTO_INIT__?: boolean }).__MBT_US_NO_AUTO_INIT__ = true;

import {
  annotateSubtree,
  clearAllAnnotations,
  extractCleanText,
  httpRequest,
  init,
  loadConfig,
  resetUserscriptForTests,
  saveConfig,
  toPinyinArray
} from '../src/userscript/index';

describe('Threads iOS Safari Userscript', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetUserscriptForTests();
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    document.getElementById('mbt-us-ui-host')?.remove();

    const store = new Map<string, string>();
    const memStorage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      key: (idx: number) => Array.from(store.keys())[idx] ?? null
    };
    Object.defineProperty(window, 'localStorage', { value: memStorage, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: memStorage, configurable: true });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (globalThis as { GM?: unknown }).GM;
  });

  it('produces accurate polyphonic Pinyin for Traditional Chinese (Taiwan/HK Threads posts)', () => {
    const py = toPinyinArray('我覺得台灣很棒什麼時候去');
    expect(py).toEqual([
      'wǒ',
      'jué',
      'de',
      'tái',
      'wān',
      'hěn',
      'bàng',
      'shén',
      'me',
      'shí',
      'hòu',
      'qù'
    ]);
  });

  it('annotates standalone TEXT_NODEs as well as element subtrees and strips <rt> on clean text extraction', () => {
    const post = document.createElement('div');
    post.setAttribute('dir', 'auto');
    document.body.appendChild(post);

    // Simulate React inserting a bare Text node dynamically
    const dynamicText = document.createTextNode('你好 Threads 世界');
    post.appendChild(dynamicText);
    annotateSubtree(dynamicText);

    const rubies = post.querySelectorAll('ruby[data-mbt-us-ruby="1"]');
    expect(rubies.length).toBe(4);
    expect(Array.from(post.querySelectorAll('rt')).map((n) => n.textContent)).toEqual([
      'nǐ',
      'hǎo',
      'shì',
      'jiè'
    ]);

    // Clean text extraction must not leak Pinyin <rt> into translator payload
    expect(extractCleanText(post)).toBe('你好 Threads 世界');

    clearAllAnnotations();
    expect(post.querySelectorAll('ruby').length).toBe(0);
    expect(post.textContent).toBe('你好 Threads 世界');
  });

  it('supports strict quoid/userscripts runtime with only async GM.* (no GM_* globals)', async () => {
    // Enforce strict Safari Userscripts surface: sync GM_* helpers are absent.
    expect(typeof (globalThis as Record<string, unknown>).GM_getValue).toBe('undefined');
    expect(typeof (globalThis as Record<string, unknown>).GM_setValue).toBe('undefined');
    expect(typeof (globalThis as Record<string, unknown>).GM_xmlhttpRequest).toBe('undefined');

    const gmStore = new Map<string, string>();
    vi.stubGlobal('GM', {
      getValue: vi.fn(async (k: string, def = '') => gmStore.get(k) ?? def),
      setValue: vi.fn(async (k: string, v: string) => {
        gmStore.set(k, v);
      }),
      xmlHttpRequest: vi.fn(async () => ({
        status: 200,
        responseText: JSON.stringify([[['Xin chào thế giới', '你好世界']]])
      }))
    });

    await saveConfig({
      pinyinEnabled: true,
      tapTranslateEnabled: true,
      provider: 'gemini',
      geminiApiKey: 'AIzaTestKey',
      geminiModel: 'gemini-2.5-flash',
      targetLang: 'vi'
    });

    const loaded = await loadConfig();
    expect(loaded.provider).toBe('gemini');
    expect(loaded.geminiApiKey).toBe('AIzaTestKey');
    expect(loaded.tapTranslateEnabled).toBe(true);

    // Safari Userscripts GM.xmlHttpRequest resolves via Promise without invoking onload callback
    const res = await httpRequest({
      method: 'GET',
      url: 'https://translate.googleapis.com/translate_a/single?test=1'
    });
    expect(res.status).toBe(200);
    expect(res.text).toContain('Xin chào thế giới');
  });

  it('mounts UI inside Shadow DOM on documentElement and translates tapped post without navigating', async () => {
    vi.stubGlobal('GM', {
      getValue: vi.fn(async () =>
        JSON.stringify({
          pinyinEnabled: true,
          tapTranslateEnabled: true,
          provider: 'google',
          geminiApiKey: '',
          geminiModel: 'gemini-2.5-flash',
          targetLang: 'vi'
        })
      ),
      setValue: vi.fn(async () => {}),
      xmlHttpRequest: vi.fn(async () => ({
        status: 200,
        responseText: JSON.stringify([[['Thời tiết hôm nay thật đẹp', '今天天氣真好']]])
      }))
    });

    document.body.innerHTML = '<article><div dir="auto">今天天氣真好</div></article>';
    await init();
    vi.advanceTimersByTime(400);

    const host = document.getElementById('mbt-us-ui-host');
    expect(host).not.toBeNull();
    expect(host?.parentElement).toBe(document.documentElement);
    expect(host?.shadowRoot?.querySelectorAll('.mbt-us-btn').length).toBe(3);

    // Initial Pinyin applied preserving Traditional character 氣
    const postDiv = document.querySelector('div[dir="auto"]') as HTMLElement;
    expect(postDiv.querySelectorAll('ruby[data-mbt-us-ruby="1"]').length).toBe(6);
    expect(extractCleanText(postDiv)).toBe('今天天氣真好');

    // Tap on post -> prevents navigation and inserts bilingual translation block
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    postDiv.dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(true);

    await vi.advanceTimersByTimeAsync(50);
    const transBox = postDiv.nextElementSibling as HTMLElement | null;
    expect(transBox?.getAttribute('data-mbt-us-trans')).toBe('1');
    expect(transBox?.textContent).toBe('Thời tiết hôm nay thật đẹp');
  });

  it('re-mounts UI host and re-observes replaced body during SPA hydration', async () => {
    vi.stubGlobal('GM', {
      getValue: vi.fn(async () =>
        JSON.stringify({
          pinyinEnabled: true,
          tapTranslateEnabled: false,
          provider: 'google',
          geminiApiKey: '',
          geminiModel: 'gemini-2.5-flash',
          targetLang: 'vi'
        })
      ),
      setValue: vi.fn(async () => {})
    });

    await init();
    vi.advanceTimersByTime(400);

    const initialHost = document.getElementById('mbt-us-ui-host');
    expect(initialHost).not.toBeNull();

    // Simulate React/SPA tearing down the floating host and swapping <body>.
    initialHost?.remove();
    const newBody = document.createElement('body');
    const post = document.createElement('div');
    post.setAttribute('dir', 'auto');
    post.textContent = '新貼文';
    newBody.appendChild(post);
    document.documentElement.replaceChild(newBody, document.body);

    vi.advanceTimersByTime(2100);

    const remountedHost = document.getElementById('mbt-us-ui-host');
    expect(remountedHost).toBe(initialHost);
    expect(remountedHost?.parentElement).toBe(document.documentElement);
    expect(post.querySelectorAll('ruby[data-mbt-us-ruby="1"]').length).toBe(3);
  });
});
