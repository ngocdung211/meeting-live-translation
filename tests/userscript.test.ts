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
  toPinyinArray,
  translateText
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

  it('reuses shared Google Translate parser with clients5 mirror fallback over GM.xmlHttpRequest', async () => {
    const requestedUrls: string[] = [];
    const xmlHttpRequest = vi.fn(async (details: { url: string }) => {
      requestedUrls.push(details.url);
      if (details.url.includes('translate.googleapis.com')) {
        return { status: 503, responseText: 'Service Unavailable' };
      }
      if (details.url.includes('clients5.google.com')) {
        return { status: 200, responseText: JSON.stringify([['Xin chào từ mirror', 'zh-TW']]) };
      }
      return { status: 500, responseText: '' };
    });

    vi.stubGlobal('GM', { xmlHttpRequest });

    const cfg = {
      pinyinEnabled: true,
      tapTranslateEnabled: false,
      provider: 'google' as const,
      geminiApiKey: '',
      geminiModel: 'gemini-2.5-flash',
      targetLang: 'vi'
    };

    const first = await translateText('你好世界', cfg);
    expect(first).toBe('Xin chào từ mirror');
    expect(requestedUrls.some((u) => u.includes('translate.googleapis.com'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('clients5.google.com'))).toBe(true);

    // Subsequent call hits LRU cache without issuing more network requests
    const cached = await translateText('你好世界', cfg);
    expect(cached).toBe('Xin chào từ mirror');
    expect(xmlHttpRequest).toHaveBeenCalledTimes(2);
  });

  it('reuses shared Gemini HTTP protocol over GM.xmlHttpRequest with x-goog-api-key header', async () => {
    const xmlHttpRequest = vi.fn(async () => ({
      status: 200,
      responseText: JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'internal reasoning' },
                { text: 'Bản dịch tự nhiên từ Gemini' }
              ]
            }
          }
        ]
      })
    }));

    vi.stubGlobal('GM', { xmlHttpRequest });

    const cfg = {
      pinyinEnabled: true,
      tapTranslateEnabled: false,
      provider: 'gemini' as const,
      geminiApiKey: 'AIzaSharedTestKey',
      geminiModel: 'gemini-2.5-flash',
      targetLang: 'vi'
    };

    const translated = await translateText('這篇貼文很有趣', cfg);
    expect(translated).toBe('Bản dịch tự nhiên từ Gemini');
    expect(xmlHttpRequest).toHaveBeenCalledTimes(1);

    const callDetails = (xmlHttpRequest.mock.calls[0] as unknown as [{ url: string; headers?: Record<string, string>; method: string }])[0];
    expect(callDetails.method).toBe('POST');
    expect(callDetails.url).toContain('generativelanguage.googleapis.com');
    expect(callDetails.url).not.toContain('AIzaSharedTestKey');
    expect(callDetails.headers?.['x-goog-api-key']).toBe('AIzaSharedTestKey');
  });

  it('rejects empty Gemini API key before issuing a network request', async () => {
    const xmlHttpRequest = vi.fn();
    vi.stubGlobal('GM', { xmlHttpRequest });

    await expect(
      translateText('你好', {
        pinyinEnabled: true,
        tapTranslateEnabled: false,
        provider: 'gemini',
        geminiApiKey: '   ',
        geminiModel: 'gemini-2.5-flash',
        targetLang: 'vi'
      })
    ).rejects.toThrow('Chưa nhập Gemini API key');
    expect(xmlHttpRequest).not.toHaveBeenCalled();
  });

  it('shows selection translation pill and card with stripped Pinyin text', async () => {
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
      setValue: vi.fn(async () => {}),
      xmlHttpRequest: vi.fn(async () => ({
        status: 200,
        responseText: JSON.stringify([[['Rất vui được gặp bạn', '很高興認識你']]])
      }))
    });

    document.body.innerHTML = '<article><div dir="auto">很高興認識你</div></article>';
    await init();
    vi.advanceTimersByTime(400);

    const postDiv = document.querySelector('div[dir="auto"]') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(postDiv);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);

    document.dispatchEvent(new Event('selectionchange'));

    const shadow = document.getElementById('mbt-us-ui-host')?.shadowRoot;
    const selBtn = shadow?.querySelector('.mbt-us-sel-btn') as HTMLButtonElement;
    expect(selBtn.style.display).toBe('block');

    selBtn.click();
    await vi.advanceTimersByTimeAsync(50);

    const card = shadow?.querySelector('.mbt-us-card') as HTMLElement;
    expect(card.style.display).toBe('block');
    expect(card.querySelector('.mbt-us-orig')?.textContent).toBe('很高興認識你');
    expect(card.querySelector('.mbt-us-res')?.textContent).toBe('Rất vui được gặp bạn');
  });

  it('sanitizes clipboard copy for annotated Chinese text while preserving block/line breaks and respecting toggle off', async () => {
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

    const sentence = '妳必須接受你很可愛很漂亮這件事';
    document.body.innerHTML = `<article><p id="single">${sentence}</p></article>`;
    await init();
    vi.advanceTimersByTime(400);

    const dispatchCopy = (target: EventTarget) => {
      const data: Record<string, string> = {};
      const event = new Event('copy', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', {
        configurable: true,
        value: {
          setData: (type: string, value: string) => {
            data[type] = value;
          }
        }
      });
      target.dispatchEvent(event);
      return { event, data };
    };

    const selectContents = (node: Node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    };

    const p = document.getElementById('single')!;
    const rubies = p.querySelectorAll('ruby[data-mbt-us-ruby="1"]');
    expect(rubies.length).toBe(Array.from(sentence).length);
    const spuriousNl = document.createTextNode('\n');
    rubies[0].after(spuriousNl);
    const rp = document.createElement('rp');
    rp.textContent = ')';
    rubies[0].appendChild(rp);

    selectContents(p);
    const singleCopy = dispatchCopy(p);
    expect(singleCopy.event.defaultPrevented).toBe(true);
    expect(singleCopy.data['text/plain']).toBe(sentence);

    // Multi-paragraph block/line break preservation (<br>, <p>, <div>)
    const multi = document.createElement('div');
    const p1 = document.createElement('p');
    p1.append('第一行', document.createElement('br'), '第二行');
    const p2 = document.createElement('p');
    p2.textContent = '第三行';
    const d3 = document.createElement('div');
    d3.textContent = '第四行';
    multi.append(p1, document.createTextNode('\n'), p2, d3);
    document.body.appendChild(multi);
    annotateSubtree(multi);
    selectContents(multi);
    const multiCopy = dispatchCopy(multi);
    expect(multiCopy.event.defaultPrevented).toBe(true);
    expect(multiCopy.data['text/plain']).toBe('第一行\n第二行\n第三行\n第四行');

    // Unannotated selection stays untouched.
    const plain = document.createElement('span');
    plain.textContent = 'Plain English';
    document.body.appendChild(plain);
    selectContents(plain);
    expect(dispatchCopy(plain).event.defaultPrevented).toBe(false);

    // Toggling Pinyin off disables copy interception.
    const pinyinBtn = document
      .getElementById('mbt-us-ui-host')!
      .shadowRoot!.querySelector('.mbt-us-btn') as HTMLButtonElement;
    pinyinBtn.click();
    const rawRuby = document.createElement('p');
    const ruby = document.createElement('ruby');
    ruby.setAttribute('data-mbt-us-ruby', '1');
    ruby.textContent = '妳';
    rawRuby.appendChild(ruby);
    document.body.appendChild(rawRuby);
    selectContents(rawRuby);
    expect(dispatchCopy(rawRuby).event.defaultPrevented).toBe(false);
  });
});
