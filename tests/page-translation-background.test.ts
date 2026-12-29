import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearTranslationCache, getTranslationCacheCount } from '../src/shared/translation-cache';
import { DEFAULT_SETTINGS, type RuntimeMessage } from '../src/shared/types';
import type { ChromeTranslatorApi } from '../src/shared/page-translation';

interface BackgroundHarnessOptions {
  initialSettings?: Record<string, unknown>;
  sidePanelOpen?: boolean;
  offscreenTranslator?: ChromeTranslatorApi;
  sidePanelLocalHandler?: (msg: RuntimeMessage) => unknown;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

async function createBackgroundHarness(opts: BackgroundHarnessOptions = {}) {
  vi.resetModules();
  const store: Record<string, unknown> = {
    mbt_settings_v1: { ...DEFAULT_SETTINGS, ...(opts.initialSettings ?? {}) },
    mbt_gemma4_clean_v10: true,
    mbt_gemini_default_v23: true,
    mbt_overlay_size_v2: true
  };

  let bgListener!: (
    message: RuntimeMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (res: unknown) => void
  ) => boolean | void;
  let offscreenListener:
    | ((
        message: RuntimeMessage,
        sender: chrome.runtime.MessageSender,
        sendResponse: (res: unknown) => void
      ) => boolean | void)
    | undefined;
  let offscreenOpen = false;

  const createDocument = vi.fn(async () => {
    offscreenOpen = true;
    vi.stubGlobal('Translator', opts.offscreenTranslator);
    const mod = await import('../src/offscreen/offscreen');
    offscreenListener = mod.handleOffscreenMessage;
  });

  const sidePanelOpenFn = vi.fn(async () => {});
  const sendRuntimeMessage = vi.fn(async (msg: RuntimeMessage) => {
    if (msg.type.startsWith('OFFSCREEN_') && offscreenListener) {
      return await new Promise((resolve) => {
        const keepOpen = offscreenListener!(msg, {}, resolve);
        if (!keepOpen) resolve(undefined);
      });
    }
    if (msg.type === 'SIDEPANEL_LOCAL_TRANSLATE' && opts.sidePanelLocalHandler) {
      return opts.sidePanelLocalHandler(msg);
    }
    return undefined;
  });

  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          Object.fromEntries([keys].flat().map((k) => [k, structuredClone(store[k])])),
        set: async (fields: Record<string, unknown>) => {
          Object.assign(store, structuredClone(fields));
        },
        remove: async (key: string) => {
          delete store[key];
        }
      },
      onChanged: { addListener: () => {} }
    },
    sidePanel: {
      setPanelBehavior: async () => {},
      open: sidePanelOpenFn
    },
    offscreen: {
      Reason: { DOM_PARSER: 'DOM_PARSER' },
      createDocument,
      closeDocument: vi.fn(async () => {
        offscreenOpen = false;
      })
    },
    tabs: {
      query: vi.fn(async () => [{ id: 7, url: 'https://zh.wikipedia.org/wiki/台灣', active: true }]),
      sendMessage: vi.fn(async () => {})
    },
    runtime: {
      getURL: (p: string) => `chrome-extension://test/${p}`,
      getContexts: vi.fn(async (filter: { contextTypes?: string[] }) => {
        const types = filter.contextTypes || [];
        const list: Array<{ contextType: string }> = [];
        if (types.includes('SIDE_PANEL') && opts.sidePanelOpen) {
          list.push({ contextType: 'SIDE_PANEL' });
        }
        if (types.includes('OFFSCREEN_DOCUMENT') && offscreenOpen) {
          list.push({ contextType: 'OFFSCREEN_DOCUMENT' });
        }
        return list;
      }),
      onMessage: {
        addListener: (fn: typeof bgListener) => {
          if (!bgListener) {
            bgListener = fn;
          }
        }
      },
      sendMessage: sendRuntimeMessage
    }
  });

  if (opts.fetchImpl) {
    vi.stubGlobal('fetch', opts.fetchImpl);
  }

  await import('../src/background/index');

  const sendToBg = <T = unknown>(
    message: RuntimeMessage,
    sender: chrome.runtime.MessageSender = { tab: { id: 7 } as chrome.tabs.Tab }
  ): Promise<T> =>
    new Promise((resolve) => {
      bgListener(message, sender, (res) => resolve(res as T));
    });

  return {
    sendToBg,
    createDocument,
    sidePanelOpenFn,
    sendRuntimeMessage,
    tabsSendMessage: chrome.tabs.sendMessage as ReturnType<typeof vi.fn>,
    store
  };
}

afterEach(async () => {
  vi.useRealTimers();
  await clearTranslationCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('records only opted-in translations, retaining the newest 500 without URLs or cache dependence', async () => {
  const network = vi.fn();
  const env = await createBackgroundHarness({
    fetchImpl: network,
    initialSettings: { pageTranslationCacheEnabled: false, pageTranslationMode: 'auto_local', pageOnlineConsent: true },
    sidePanelOpen: true,
    sidePanelLocalHandler: () => ({ ok: true, translatedText: 'Đài Loan', providerLabel: 'Local' })
  });
  const translate = (i: number) => env.sendToBg({
    type: 'TRANSLATE_PAGE_TEXT', requestId: String(i), text: '台灣' + i
  });
  const { readHistory } = await import('../src/shared/translation-history');
  await translate(0);
  expect(await readHistory()).toEqual([]);
  env.store.translationHistoryEnabled = true;
  for (let i = 1; i <= 501; i++) await translate(i);
  env.store.translationHistoryEnabled = false;
  await translate(502);
  const entries = await readHistory();
  expect(entries).toHaveLength(500);
  expect(entries[0].localOnly).toBe(true);
  expect(entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: '台灣2', result: 'Đài Loan', time: expect.any(Number) })
  ]));
  expect(entries[0].source).toBe('台灣501');
  expect(JSON.stringify(entries)).not.toContain('wikipedia');
  expect(await getTranslationCacheCount()).toBe(0);
  Object.assign(env.store.mbt_settings_v1 as object, { pageOnlineConsent: false, pageTranslationMode: 'google_first' });
  await env.sendToBg({ type: 'TRANSLATE_PAGE_TEXT', requestId: 'retry', text: entries[0].source,
    mode: 'auto_local', allowRemoteFallback: false, bypassCache: true });
  expect(network).not.toHaveBeenCalled();
}, 15_000);

describe('Background Page Translation routing, Offscreen & Live Caption isolation', () => {
  it('declares offscreen permission in manifest.json', () => {
    const manifest = JSON.parse(readFileSync(join(process.cwd(), 'public/manifest.json'), 'utf8')) as {
      permissions: string[];
    };
    expect(manifest.permissions).toContain('offscreen');
  });

  it('routes Local Translator to offscreen when Side Panel is closed and reuses offscreen document', async () => {
    const fetchSpy = vi.fn();
    const offscreenTranslator: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: vi.fn(async (text: string) => `Dịch cục bộ: ${text}`)
      }))
    };

    const harness = await createBackgroundHarness({
      initialSettings: { pageTranslationMode: 'auto_local' },
      sidePanelOpen: false,
      offscreenTranslator,
      fetchImpl: fetchSpy
    });

    const res1 = await harness.sendToBg<{
      ok: boolean;
      provider?: string;
      translatedText?: string;
    }>({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'r-1',
      text: '台灣的半導體產業'
    });

    expect(res1.ok).toBe(true);
    expect(res1.provider).toBe('local_translator');
    expect(res1.translatedText).toBe('Dịch cục bộ: 台灣的半導體產業');
    expect(harness.createDocument).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Second request reuses existing offscreen document instead of recreating it
    const res2 = await harness.sendToBg<{ ok: boolean }>({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'r-2',
      text: '第二段'
    });
    expect(res2.ok).toBe(true);
    expect(harness.createDocument).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('routes Local Translator to open Side Panel without creating offscreen document', async () => {
    const sidePanelLocalHandler = vi.fn(() => ({
      ok: true,
      requestId: 'r-sp',
      sourceText: '你好世界',
      translatedText: 'Xin chào thế giới',
      provider: 'local_translator',
      providerLabel: 'Local Translator (Trên thiết bị)',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    }));

    const harness = await createBackgroundHarness({
      initialSettings: { pageTranslationMode: 'auto_local' },
      sidePanelOpen: true,
      sidePanelLocalHandler
    });

    const res = await harness.sendToBg<{ ok: boolean; translatedText?: string }>({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'r-sp',
      text: '你好世界'
    });

    expect(res.ok).toBe(true);
    expect(res.translatedText).toBe('Xin chào thế giới');
    expect(harness.createDocument).not.toHaveBeenCalled();
    expect(sidePanelLocalHandler).toHaveBeenCalledTimes(1);

    await harness.sendToBg({ type: 'CANCEL_PAGE_TRANSLATION', requestId: 'r-sp-cancel' });
    await Promise.resolve();
    expect(harness.sendRuntimeMessage).toHaveBeenCalledWith({
      type: 'SIDEPANEL_CANCEL_PAGE_TRANSLATION',
      requestId: 'r-sp-cancel'
    });
  });

  it('never silently sends text to Gemini when Local Translator is downloadable or unavailable, and requires explicit consent', async () => {
    const fetchSpy = vi.fn();
    const offscreenTranslator: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'downloadable'),
      create: vi.fn()
    };

    const harness = await createBackgroundHarness({
      initialSettings: { pageTranslationMode: 'auto_local', geminiApiKey: 'AIzaSecretKeyShouldNotRun' },
      sidePanelOpen: false,
      offscreenTranslator,
      fetchImpl: fetchSpy
    });

    // 1. Explicit auto_local returns LOCAL_DOWNLOADABLE without calling Gemini
    const resLocal = await harness.sendToBg<{
      ok: boolean;
      code?: string;
      canDownloadLocal?: boolean;
      canOfferRemoteFallback?: boolean;
    }>({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'r-dl',
      text: '請下載語言包'
    });

    expect(resLocal).toMatchObject({
      ok: false,
      code: 'LOCAL_DOWNLOADABLE',
      canDownloadLocal: true,
      canOfferRemoteFallback: true
    });
    expect(offscreenTranslator.create).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. mode: 'remote_fallback' WITHOUT allowRemoteFallback: true -> CONSENT_REQUIRED, zero fetch
    const noConsent = await harness.sendToBg<{ ok: boolean; code?: string }>({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'r-noconsent',
      text: '請下載語言包',
      mode: 'remote_fallback',
      allowRemoteFallback: false
    });
    expect(noConsent).toMatchObject({ ok: false, code: 'CONSENT_REQUIRED' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('executes explicit Gemini Remote Fallback in background worker, strips API key, and respects opt-in bounded cache', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Dịch qua Gemini' }] } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    // Cache OFF by default -> zero IndexedDB entries written
    const harnessOff = await createBackgroundHarness({
      initialSettings: {
        geminiApiKey: 'AIzaSecretKey999',
        liveModel: 'gemini-3.1-flash-lite',
        pageTranslationCacheEnabled: false
      },
      fetchImpl: fetchSpy
    });

    const r1 = await harnessOff.sendToBg<{
      ok: boolean;
      provider?: string;
      translatedText?: string;
      fromCache?: boolean;
    }>({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'r-gem-1',
      text: '人工智能技術',
      mode: 'remote_fallback',
      allowRemoteFallback: true
    });
    expect(r1).toMatchObject({
      ok: true,
      provider: 'gemini',
      translatedText: 'Dịch qua Gemini'
    });
    expect(r1.fromCache).toBeFalsy();
    expect(JSON.stringify(r1)).not.toContain('AIzaSecretKey999');
    expect(await getTranslationCacheCount()).toBe(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Cache ON -> second identical call served from IndexedDB without network call, and clearable
    const harnessOn = await createBackgroundHarness({
      initialSettings: {
        geminiApiKey: 'AIzaSecretKey999',
        liveModel: 'gemini-3.1-flash-lite',
        pageTranslationCacheEnabled: true
      },
      fetchImpl: fetchSpy
    });

    await harnessOn.sendToBg({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'r-gem-2',
      text: '人工智能技術',
      mode: 'remote_fallback',
      allowRemoteFallback: true
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(await getTranslationCacheCount()).toBe(1);

    const cachedHit = await harnessOn.sendToBg<{ ok: boolean; fromCache?: boolean; translatedText?: string }>({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'r-gem-3',
      text: '人工智能技術',
      mode: 'remote_fallback',
      allowRemoteFallback: true
    });
    expect(cachedHit.ok).toBe(true);
    expect(cachedHit.fromCache).toBe(true);
    expect(cachedHit.translatedText).toBe('Dịch qua Gemini');
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const stats = await harnessOn.sendToBg<{ ok: boolean; count: number }>({
      type: 'GET_PAGE_TRANSLATION_CACHE_STATS'
    });
    expect(stats).toEqual({ ok: true, count: 1 });

    await harnessOn.sendToBg({ type: 'CLEAR_PAGE_TRANSLATION_CACHE' });
    expect(await getTranslationCacheCount()).toBe(0);
  });

  it('keeps Meet/YouTube live caption translation unaffected on Google Translate + Gemini pipeline', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('translate.googleapis.com')) {
        return new Response(JSON.stringify([[['Xin chào mọi người', '大家好']]]), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const harness = await createBackgroundHarness({
      initialSettings: { translationMode: 'google_free', captionOnlineConsent: true },
      fetchImpl: fetchSpy
    });

    const res = await harness.sendToBg<{ ok: boolean }>({
      type: 'CAPTION_SEGMENT_UPSERT',
      segment: {
        id: 'cap-1',
        meetingCode: 'abc-defg-hij',
        speaker: 'Host',
        sourceText: '大家好',
        isFinal: true,
        timestamp: Date.now()
      }
    });

    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('translate.googleapis.com');
    expect(harness.createDocument).not.toHaveBeenCalled();
  });
});

it.each([
  ['ai_first', ['AI', 'Google', 'Local']],
  ['auto_local', ['Local', 'AI', 'Google']],
  ['google_first', ['Google', 'AI']],
  ['local_only', ['Local']]
] as const)('honors %s through provider failures', async (mode, expected) => {
  const calls: string[] = [];
  const recordCall = (url: RequestInfo | URL) => {
    const label = /translate\.googleapis\.com|clients5\.google\.com/.test(String(url)) ? 'Google' : 'AI';
    if (calls.at(-1) !== label) calls.push(label);
  };
  const harness = await createBackgroundHarness({
    initialSettings: { pageTranslationMode: mode, pageOnlineConsent: true, geminiApiKey: 'fake' },
    sidePanelOpen: true,
    sidePanelLocalHandler: () => {
      calls.push('Local');
      return { ok: false, code: 'LOCAL_UNAVAILABLE' };
    },
    fetchImpl: async url => {
      recordCall(url);
      return new Response('', { status: 400 });
    }
  });
  await harness.sendToBg({ type: 'TRANSLATE_PAGE_TEXT', requestId: 'route', text: '台灣' });
  expect(calls).toEqual(expected);
});

it('lets Option+Shift ai_first prioritize AI -> Google -> Local unless consent is missing or site is local-only', async () => {
  const calls: string[] = [];
  const recordCall = (url: RequestInfo | URL) => {
    const label = /translate\.googleapis\.com|clients5\.google\.com/.test(String(url)) ? 'Google' : 'AI';
    if (calls.at(-1) !== label) calls.push(label);
  };
  const harness = await createBackgroundHarness({
    initialSettings: { pageTranslationMode: 'auto_local', pageOnlineConsent: true, geminiApiKey: 'fake' },
    sidePanelOpen: true,
    sidePanelLocalHandler: () => {
      calls.push('Local');
      return { ok: false, code: 'LOCAL_UNAVAILABLE' };
    },
    fetchImpl: async url => {
      recordCall(url);
      return new Response('', { status: 400 });
    }
  });
  await harness.sendToBg({ type: 'TRANSLATE_PAGE_TEXT', requestId: 'alt-shift', text: '台灣', mode: 'ai_first' });
  expect(calls).toEqual(['AI', 'Google', 'Local']);

  for (const restriction of [
    { pageOnlineConsent: false, expected: [] },
    { pageTranslationMode: 'local_only', expected: ['Local'] },
    { localOnlySites: ['wikipedia.org'], expected: ['Local'] }
  ]) {
    calls.length = 0;
    const { expected, ...patch } = restriction;
    const restricted = await createBackgroundHarness({
      initialSettings: { pageTranslationMode: 'auto_local', pageOnlineConsent: true, geminiApiKey: 'fake', ...patch },
      sidePanelOpen: true,
      sidePanelLocalHandler: () => {
        calls.push('Local');
        return { ok: false, code: 'LOCAL_UNAVAILABLE' };
      },
      fetchImpl: async url => {
        recordCall(url);
        return new Response('', { status: 400 });
      }
    });
    const res = await restricted.sendToBg<{ ok: boolean; code?: string }>(
      { type: 'TRANSLATE_PAGE_TEXT', requestId: 'alt-shift-blocked', text: '台灣', mode: 'ai_first' },
      { url: 'https://zh.wikipedia.org/wiki/台灣' }
    );
    expect(calls).toEqual(expected);
    if (expected.length === 0) {
      expect(res).toMatchObject({ ok: false, code: 'CONSENT_REQUIRED' });
    }
  }
});

it('falls back to clients5.google.com mirror for Google stage in Page Translation', async () => {
  const hosts: string[] = [];
  const harness = await createBackgroundHarness({
    initialSettings: { pageTranslationMode: 'google_first', pageOnlineConsent: true },
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      hosts.push(url.hostname);
      if (url.hostname === 'translate.googleapis.com') {
        return new Response('', { status: 503 });
      }
      return Response.json(['Xin chào qua mirror']);
    }
  });

  const res = await harness.sendToBg<{ ok: boolean; provider?: string; translatedText?: string }>({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'google-mirror',
    text: '你好'
  });
  expect(res).toMatchObject({
    ok: true,
    provider: 'google',
    translatedText: 'Xin chào qua mirror'
  });
  expect(hosts).toEqual(['translate.googleapis.com', 'clients5.google.com']);
});

it('commits local download translations through coordinator with matching includeStudy + contextHash cache keys and rejects non-SidePanel origins', async () => {
  const harness = await createBackgroundHarness({
    initialSettings: {
      pageTranslationMode: 'auto_local',
      pageTranslationCacheEnabled: true,
      pageTranslationIncludeStudy: true,
      pageTranslationContext: 'Giọng văn tự nhiên',
      localOnlySites: []
    },
    sidePanelOpen: true,
    sidePanelLocalHandler: vi.fn(() => {
      throw new Error('Should hit coordinator cache from COMMIT_LOCAL_PAGE_TRANSLATION');
    })
  });
  harness.store.translationHistoryEnabled = true;

  const rejected = await harness.sendToBg<{ ok: boolean }>(
    {
      type: 'COMMIT_LOCAL_PAGE_TRANSLATION',
      sourceText: '你好世界',
      translatedText: 'Không hợp lệ',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi',
      manual: true
    },
    { url: 'https://evil.example/page', tab: { id: 7 } as chrome.tabs.Tab }
  );
  expect(rejected).toEqual({ ok: false });
  expect(await getTranslationCacheCount()).toBe(0);

  const committed = await harness.sendToBg<{ ok: boolean }>(
    {
      type: 'COMMIT_LOCAL_PAGE_TRANSLATION',
      sourceText: '你好世界',
      translatedText: 'Xin chào thế giới',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi',
      restricted: false,
      manual: true
    },
    { url: 'chrome-extension://test/sidepanel.html' }
  );
  expect(committed).toEqual({ ok: true });
  expect(await getTranslationCacheCount()).toBe(1);

  const { readHistory } = await import('../src/shared/translation-history');
  expect((await readHistory())[0]).toMatchObject({
    source: '你好世界',
    result: 'Xin chào thế giới',
    localOnly: false,
    manual: true
  });

  const hit = await harness.sendToBg<{ ok: boolean; fromCache?: boolean; translatedText?: string }>(
    {
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'hit-after-commit',
      text: '你好世界'
    },
    { url: 'chrome-extension://test/sidepanel.html' }
  );
  expect(hit).toMatchObject({
    ok: true,
    fromCache: true,
    translatedText: 'Xin chào thế giới'
  });
});

it.each([{localOnlySites: ['wikipedia.org']}, {siteBlacklist: ['wikipedia.org']}, {pageOnlineConsent: false}])(
  'blocks online requests from either surface under %j', async restriction => {
    const fetchImpl = vi.fn();
    const harness = await createBackgroundHarness({
      initialSettings: { pageTranslationMode: 'google_first', pageOnlineConsent: true,
        geminiApiKey: 'fake', ...restriction }, fetchImpl
    });
    for (const sender of [{url: 'https://zh.wikipedia.org/'}, {url: 'chrome-extension://test/sidepanel.html'}]) {
      await harness.sendToBg({ type: 'TRANSLATE_PAGE_TEXT', requestId: 'explain', text: '你好',
        explain: true }, sender);
      await harness.sendToBg({ type: 'TRANSLATE_PAGE_TEXT', requestId: 'site', text: '你好' }, sender);
      await harness.sendToBg({ type: 'TRANSLATE_PAGE_TEXT', requestId: 'force', text: '你好',
        mode: 'remote_fallback', allowRemoteFallback: true }, sender);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

it.each(['cancel', 'deadline'])('ends the entire AI stage on %s even with an unresponsive provider', async action => {
  const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
    if (String(url).includes('translate.googleapis.com')) return Response.json([[['Xin chào']]]);
    return new Promise<Response>(() => {});
  });
  const harness = await createBackgroundHarness({
    initialSettings: {
      pageTranslationMode: 'ai_first',
      pageOnlineConsent: true,
      pageTranslationCacheEnabled: false,
      geminiApiKey: 'fake'
    },
    fetchImpl
  });
  vi.useFakeTimers();
  const result = harness.sendToBg({type: 'TRANSLATE_PAGE_TEXT', requestId: 'deadline', text: '你好'});
  await vi.advanceTimersByTimeAsync(4999);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  if (action === 'cancel') await harness.sendToBg({type: 'CANCEL_PAGE_TRANSLATION', requestId: 'deadline'});
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchImpl).toHaveBeenCalledTimes(action === 'cancel' ? 1 : 2);
  expect(await result).toMatchObject(action === 'cancel' ? {code: 'CANCELLED'} :
    {provider: 'google', providerLabel: 'Google Translate · 5000 ms'});
});

it.each(['ai_first', 'google_first'])('avoids all network requests offline under %s', async mode => {
  vi.stubGlobal('navigator', {onLine: false});
  const fetchImpl = vi.fn();
  const harness = await createBackgroundHarness({
    initialSettings: { pageTranslationMode: mode, pageOnlineConsent: true, geminiApiKey: 'fake' },
    sidePanelOpen: true, sidePanelLocalHandler: () => ({
      ok: true, provider: 'local_translator', providerLabel: 'Local Translator', translatedText: 'Xin chào'
    }), fetchImpl
  });
  expect(await harness.sendToBg({type: 'TRANSLATE_PAGE_TEXT', requestId: 'offline', text: '你好'}))
    .toMatchObject(mode === 'ai_first' ? {provider: 'local_translator'} : {code: 'OFFLINE'});
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('explains sarcasm only on request and keeps translation cache separate', async () => {
  const text = '你是用雞腿換來的駕照嗎？';
  const prompts: string[] = [];
  const harness = await createBackgroundHarness({
    initialSettings: { pageTranslationMode: 'ai_first', pageOnlineConsent: true,
      geminiApiKey: 'fake', pageTranslationCacheEnabled: true },
    fetchImpl: async (_, init) => {
      prompts.push(String(init?.body));
      return Response.json({ candidates: [{ content: { parts: [{ text: prompts.length === 1
        ? 'Bạn đổi đùi gà lấy bằng lái à?' : 'Đổi đùi gà lấy bằng là cách mỉa mai kỹ năng lái xe.' }] } }] });
    }
  });
  const req = { type: 'TRANSLATE_PAGE_TEXT', text } as const;
  await harness.sendToBg({ ...req, requestId: 'first' });
  const result = await harness.sendToBg({ ...req, requestId: 'study', explain: true });
  expect(result).toMatchObject({ translatedText: expect.stringContaining('mỉa mai') });
  expect(prompts[0]).not.toContain('slang');
  expect(prompts[1]).toContain('slang');
  expect(prompts[1]).toContain(text);
  expect(await harness.sendToBg({ ...req, requestId: 'again' })).toMatchObject({
    translatedText: expect.stringContaining('Bạn đổi')
  });
});

it('forwards PAGE_TRANSLATION_STREAM, caches structured study notes, keeps history plain, and respects includeStudy + context merging', async () => {
  const encoder = new TextEncoder();
  const capturedBodies: string[] = [];
  const harness = await createBackgroundHarness({
    initialSettings: {
      pageTranslationMode: 'ai_first',
      pageOnlineConsent: true,
      pageTranslationCacheEnabled: true,
      pageTranslationIncludeStudy: true,
      pageTranslationContext: 'Dịch tự nhiên theo văn nói',
      meetingContext: 'Cuộc họp kỹ thuật chip bán dẫn',
      geminiApiKey: 'fake',
      liveModel: 'gemini-3.1-flash-lite'
    },
    fetchImpl: async (_url, init) => {
      capturedBodies.push(String(init?.body || ''));
      const sse = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: '[TRANSLATION]\nCon chip này rất ổn.\n[VOCAB]\n- 晶片 (jīngpiàn): con chip\n[NUANCE]\nÝ khen hiệu năng.' }] } }]
          })}\n\n`));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        }
      });
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
  });
  harness.store.translationHistoryEnabled = true;

  // 1. Short text from webpage tab -> includes study notes, forwards PAGE_TRANSLATION_STREAM to tab 7, excludes meetingContext
  const resTab = await harness.sendToBg<{
    ok: boolean;
    translatedText?: string;
    vocab?: Array<{ word: string; pinyin: string; meaning: string }>;
    nuance?: string;
    fromCache?: boolean;
  }>({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'stream-tab',
    text: '這個晶片很穩定。'
  }, { tab: { id: 7, url: 'https://zh.wikipedia.org/wiki/台灣' } as chrome.tabs.Tab });

  expect(resTab).toMatchObject({
    ok: true,
    translatedText: 'Con chip này rất ổn.',
    vocab: [{ word: '晶片', pinyin: 'jīngpiàn', meaning: 'con chip' }],
    nuance: 'Ý khen hiệu năng.'
  });
  expect(capturedBodies[0]).toContain('[TRANSLATION]');
  expect(capturedBodies[0]).toContain('Dịch tự nhiên theo văn nói');
  expect(capturedBodies[0]).not.toContain('Cuộc họp kỹ thuật chip bán dẫn');
  expect(harness.tabsSendMessage).toHaveBeenCalledWith(7, expect.objectContaining({
    type: 'PAGE_TRANSLATION_STREAM',
    requestId: 'stream-tab',
    translatedText: 'Con chip này rất ổn.',
    vocab: [{ word: '晶片', pinyin: 'jīngpiàn', meaning: 'con chip' }],
    nuance: 'Ý khen hiệu năng.'
  }));

  // History stores ONLY plain translatedText
  const { readHistory } = await import('../src/shared/translation-history');
  const history = await readHistory();
  expect(history[0].result).toBe('Con chip này rất ổn.');

  // 2. Same text again from webpage -> cache hit restores vocab & nuance without new network call
  const hitTab = await harness.sendToBg<{
    ok: boolean;
    fromCache?: boolean;
    vocab?: Array<{ word: string }>;
    nuance?: string;
  }>({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'stream-tab-hit',
    text: '這個晶片很穩定。'
  }, { tab: { id: 7, url: 'https://zh.wikipedia.org/wiki/台灣' } as chrome.tabs.Tab });
  expect(hitTab).toMatchObject({
    ok: true,
    fromCache: true,
    vocab: [{ word: '晶片', pinyin: 'jīngpiàn', meaning: 'con chip' }],
    nuance: 'Ý khen hiệu năng.'
  });
  expect(capturedBodies).toHaveLength(1);

  // 3. Same text from caption surface -> merges meetingContext + changes cache key (misses previous cache)
  await harness.sendToBg({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'stream-cap',
    text: '這個晶片很穩定。',
    fromCaptionSurface: true
  }, { tab: { id: 7, url: 'https://meet.google.com/abc-defg-hij' } as chrome.tabs.Tab });
  expect(capturedBodies).toHaveLength(2);
  expect(capturedBodies[1]).toContain('Cuộc họp kỹ thuật chip bán dẫn');
  expect(capturedBodies[1]).toContain('Dịch tự nhiên theo văn nói');

  // 4. Long text (>300 chars) -> disables includeStudy automatically
  await harness.sendToBg({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'stream-long',
    text: '台'.repeat(301)
  }, { tab: { id: 7, url: 'https://zh.wikipedia.org/wiki/台灣' } as chrome.tabs.Tab });
  expect(capturedBodies[2]).not.toContain('[VOCAB]');
});

it('handles OPEN_SETTINGS_IN_SIDEPANEL with section validation, pending focus persistence, and broadcast', async () => {
  const harness = await createBackgroundHarness();

  const invalid = await harness.sendToBg<{ ok: boolean }>({
    type: 'OPEN_SETTINGS_IN_SIDEPANEL',
    section: 'invalid' as 'page_translation'
  });
  expect(invalid.ok).toBe(false);
  expect(harness.sidePanelOpenFn).not.toHaveBeenCalled();

  const ok = await harness.sendToBg<{ ok: boolean }>({
    type: 'OPEN_SETTINGS_IN_SIDEPANEL',
    section: 'page_translation'
  }, { tab: { id: 7 } as chrome.tabs.Tab });
  expect(ok.ok).toBe(true);
  expect(harness.sidePanelOpenFn).toHaveBeenCalledWith({ tabId: 7 });
  expect(harness.sendRuntimeMessage).toHaveBeenCalledWith({
    type: 'SETTINGS_FOCUS_REQUESTED',
    section: 'page_translation'
  });
  const { consumePendingSettingsFocus } = await import('../src/shared/storage');
  expect(await consumePendingSettingsFocus()).toBe('page_translation');
  expect(await consumePendingSettingsFocus()).toBeNull();
});

it('honors active Translation Pair across Google, Local offscreen, Gemini, cache keys, locale errors, and Translation History', async () => {
  const googleUrls: string[] = [];
  const offscreenAvailability = vi.fn(async ({ sourceLanguage, targetLanguage }: { sourceLanguage: string; targetLanguage: string }) =>
    sourceLanguage === 'en' && targetLanguage === 'zh-Hans' ? 'available' : 'unavailable'
  );
  const harness = await createBackgroundHarness({
    initialSettings: {
      uiLocale: 'en',
      sourceLang: 'en',
      targetLang: 'zh-TW',
      pageTranslationMode: 'google_first',
      pageOnlineConsent: true,
      pageTranslationCacheEnabled: true,
      geminiApiKey: 'fake',
      liveModel: 'gemini-3.1-flash-lite'
    },
    sidePanelOpen: false,
    offscreenTranslator: {
      availability: offscreenAvailability,
      create: vi.fn(async () => ({
        translate: vi.fn(async () => '软件质量')
      }))
    },
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes('translate.googleapis.com')) {
        googleUrls.push(url);
        const parsed = new URL(url);
        return Response.json([[[`translated:${parsed.searchParams.get('tl')}`]]]);
      }
      return Response.json({
        candidates: [{ content: { parts: [{ text: 'Hello from Gemini' }] } }]
      });
    }
  });
  harness.store.translationHistoryEnabled = true;

  // 1. Google Translate uses active en -> zh-TW (no hardcoded sl=zh-TW or tl=vi)
  const twRes = await harness.sendToBg<{ ok: boolean; translatedText?: string; sourceLanguage?: string; targetLanguage?: string }>({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'mp-google-tw',
    text: 'Software quality'
  });
  expect(twRes).toMatchObject({
    ok: true,
    translatedText: 'translated:zh-TW',
    sourceLanguage: 'en',
    targetLanguage: 'zh-TW'
  });
  expect(googleUrls[0]).toContain('sl=en');
  expect(googleUrls[0]).toContain('tl=zh-TW');

  // 2. Switching target to zh-CN misses the zh-TW cache
  Object.assign(harness.store.mbt_settings_v1 as object, { targetLang: 'zh-CN' });
  const cnRes = await harness.sendToBg<{ ok: boolean; translatedText?: string; fromCache?: boolean }>({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'mp-google-cn',
    text: 'Software quality'
  });
  expect(cnRes).toMatchObject({
    ok: true,
    translatedText: 'translated:zh-CN'
  });
  expect(cnRes.fromCache).toBeFalsy();
  expect(googleUrls[1]).toContain('sl=en');
  expect(googleUrls[1]).toContain('tl=zh-CN');

  // 3. Local offscreen translates en -> zh-CN and caches by requested zh-CN
  Object.assign(harness.store.mbt_settings_v1 as object, { pageTranslationMode: 'local_only' });
  const localCn = await harness.sendToBg<{ ok: boolean; provider?: string; translatedText?: string }>({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'mp-local-cn',
    text: 'Code quality'
  });
  expect(localCn).toMatchObject({
    ok: true,
    provider: 'local_translator',
    translatedText: '软件质量'
  });
  expect(offscreenAvailability).toHaveBeenCalledWith({ sourceLanguage: 'en', targetLanguage: 'zh-Hans' });
  expect(harness.sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: 'OFFSCREEN_TRANSLATE_PAGE',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    locale: 'en'
  }));
  const localCnHit = await harness.sendToBg<{ ok: boolean; fromCache?: boolean }>({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'mp-local-cn-hit',
    text: 'Code quality'
  });
  expect(localCnHit).toMatchObject({ ok: true, fromCache: true });

  // 4. Local offscreen failure formats error in active uiLocale ('en')
  Object.assign(harness.store.mbt_settings_v1 as object, { sourceLang: 'en', targetLang: 'zh-TW' });
  const localErr = await harness.sendToBg<{ ok: boolean; error?: string }>({
    type: 'TRANSLATE_PAGE_TEXT',
    requestId: 'mp-local-err-en',
    text: 'Unavailable pair'
  });
  expect(localErr.ok).toBe(false);
  expect(localErr.error).toContain('unavailable');

  // 5. History stores optional sourceLanguage & targetLanguage
  const { readHistory } = await import('../src/shared/translation-history');
  const entries = await readHistory();
  expect(entries[0]).toMatchObject({
    source: 'Code quality',
    result: '软件质量',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN'
  });
  expect(entries.find((e) => e.result === 'translated:zh-TW')).toMatchObject({
    sourceLanguage: 'en',
    targetLanguage: 'zh-TW'
  });
});

it.each([
  {},
  { pageOnlineConsent: false },
  { pageOnlineConsent: true, pageTranslationMode: 'local_only' },
  { pageOnlineConsent: true, localOnlySites: ['example.org'] }
])('keeps dictionary misses offline under %j', async initialSettings => {
  const network = vi.fn(async (_url: RequestInfo | URL) => new Response('', { status: 503 }));
  const harness = await createBackgroundHarness({ initialSettings, fetchImpl: network });
  await harness.sendToBg({ type: 'LOOKUP_WORD', word: '測試生詞甲乙丙' },
    { url: 'https://example.org/lesson' });
  expect(network.mock.calls.filter(([url]) => /^https?:/.test(String(url)))).toHaveLength(0);
});

it.each(['localOnlySites', 'siteBlacklist'])('honors %s on both the sending frame and its top-level tab', async key => {
  const network = vi.fn(async (_url: RequestInfo | URL) => Response.json([[['Sample']]]));
  const harness = await createBackgroundHarness({
    initialSettings: { [key]: ['restricted.example'], pageOnlineConsent: true, pageTranslationMode: 'google_first' },
    fetchImpl: network
  });
  const restricted = 'https://sub.restricted.example/lesson';
  const other = 'https://public.example/';
  for (const [url, tabUrl] of [[restricted, other], [other, restricted]]) {
    const sender = { url, tab: { id: 7, url: tabUrl } as chrome.tabs.Tab };
    await harness.sendToBg({ type: 'TRANSLATE_PAGE_TEXT', requestId: 'frame', text: '晴天。' }, sender);
    await harness.sendToBg({ type: 'LOOKUP_WORD', word: '測試生詞甲乙丙' }, sender);
  }
  expect(network.mock.calls.filter(([url]) => /^https?:/.test(String(url)))).toHaveLength(0);
});

it('does not commit a completed local download to cache or history on a blocked site', async () => {
  const harness = await createBackgroundHarness({
    initialSettings: { siteBlacklist: ['wikipedia.org'], pageTranslationCacheEnabled: true }
  });
  harness.store.translationHistoryEnabled = true;
  const { readHistory } = await import('../src/shared/translation-history');
  const before = await readHistory();
  const result = await harness.sendToBg({
    type: 'COMMIT_LOCAL_PAGE_TRANSLATION', manual: true,
    sourceText: '晴天。', translatedText: 'Sunny.', sourceLanguage: 'zh-Hant', targetLanguage: 'en'
  }, { url: 'chrome-extension://test/sidepanel.html' });
  expect(result).toEqual({ ok: false });
  expect(await getTranslationCacheCount()).toBe(0);
  expect(await readHistory()).toEqual(before);
});

it.each(['ai_first', 'google_first'] as const)(
  'returns CONSENT_REQUIRED instead of falling back to local_translator when %s is unconsented',
  async (mode) => {
    const sidePanelLocalHandler = vi.fn(() => ({
      ok: true,
      provider: 'local_translator',
      translatedText: 'Should not run'
    }));
    const fetchImpl = vi.fn();
    const harness = await createBackgroundHarness({
      initialSettings: {
        pageTranslationMode: mode,
        pageOnlineConsent: undefined,
        pageHostedConsent: undefined
      },
      sidePanelOpen: true,
      sidePanelLocalHandler,
      fetchImpl
    });

    const res = await harness.sendToBg<{ ok: boolean; code?: string; canDownloadLocal?: boolean }>({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: `consent-req-${mode}`,
      text: '你好世界'
    });
    expect(res).toMatchObject({ ok: false, code: 'CONSENT_REQUIRED' });
    expect(res.canDownloadLocal).toBeFalsy();
    expect(sidePanelLocalHandler).not.toHaveBeenCalled();
    expect(harness.createDocument).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  }
);

it('still uses local_translator when unconsented in explicit auto_local or local_only mode', async () => {
  for (const mode of ['auto_local', 'local_only'] as const) {
    const sidePanelLocalHandler = vi.fn(() => ({
      ok: false,
      requestId: `local-${mode}`,
      code: 'LOCAL_DOWNLOADABLE',
      availability: 'downloadable',
      canDownloadLocal: true,
      error: 'Download pack'
    }));
    const harness = await createBackgroundHarness({
      initialSettings: {
        pageTranslationMode: mode,
        pageOnlineConsent: undefined,
        pageHostedConsent: undefined
      },
      sidePanelOpen: true,
      sidePanelLocalHandler
    });

    const res = await harness.sendToBg<{ ok: boolean; code?: string; canDownloadLocal?: boolean }>({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: `local-${mode}`,
      text: '你好世界'
    });
    expect(res).toMatchObject({ ok: false, code: 'LOCAL_DOWNLOADABLE', canDownloadLocal: true });
    expect(sidePanelLocalHandler).toHaveBeenCalledTimes(1);
  }
});
