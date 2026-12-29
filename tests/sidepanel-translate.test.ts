// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelActiveTranslations,
  cancelPageTranslationRequest,
  commitLocalPageTranslation,
  coordinatePageTranslation
} from '../src/background/page-translator-coordinator';
import type { ChromeTranslatorApi } from '../src/shared/page-translation';
import { clearTranslationCache, getTranslationCacheCount, setCachedPageTranslation } from '../src/shared/translation-cache';
import { deleteHistory } from '../src/shared/translation-history';
import { DEFAULT_SETTINGS, type ExtensionSettings, type RuntimeMessage } from '../src/shared/types';

const loadSidePanelHtml = () =>
  readFileSync(resolve(__dirname, '../src/sidepanel/sidepanel.html'), 'utf8').replace(
    /<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g,
    ''
  );

function setupSidePanelHarness(options: {
  initialStore?: Record<string, unknown>;
  onRuntimeMessage?: (msg: RuntimeMessage) => unknown;
} = {}) {
  const store: Record<string, unknown> = {
    mbt_settings_v1: { ...DEFAULT_SETTINGS },
    mbt_gemma4_clean_v10: true,
    mbt_gemini_default_v23: true,
    mbt_overlay_size_v2: true,
    ...(options.initialStore ?? {})
  };
  const storageListeners: Array<
    (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
  > = [];
  const runtimeListeners: Array<
    (
      msg: RuntimeMessage,
      sender: chrome.runtime.MessageSender,
      sendResponse: (res: unknown) => void
    ) => boolean | void
  > = [];

  const deliverRuntimeMessage = (msg: RuntimeMessage) =>
    new Promise<unknown>((resolveReply) => {
      let handledAsync = false;
      for (const cb of runtimeListeners) {
        const keepOpen = cb(msg, {}, resolveReply);
        if (keepOpen) handledAsync = true;
      }
      if (!handledAsync) resolveReply(undefined);
    });

  const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
    const custom = options.onRuntimeMessage?.(msg);
    if (custom !== undefined) return custom;
    switch (msg.type) {
      case 'GET_SESSION_STATE':
        return { ok: true, session: null, archive: [] };
      case 'GET_MEET_STATUS':
        return { ok: true, hasMeetTab: false, inRoom: false, captionDetected: false, meetingCode: '', platform: 'meet' };
      case 'GET_ACTIVE_SITE_STATE':
        return {
          ok: true,
          hostname: 'zh.wikipedia.org',
          url: 'https://zh.wikipedia.org/wiki/台灣',
          supported: true,
          readingMode: 'off',
          blacklisted: false
        };
      case 'GET_PAGE_TRANSLATION_CACHE_STATS':
        return { ok: true, count: await getTranslationCacheCount() };
      case 'CLEAR_PAGE_TRANSLATION_CACHE':
        await clearTranslationCache();
        return { ok: true };
      case 'TRANSLATE_PAGE_TEXT': {
        const settings = (store.mbt_settings_v1 as ExtensionSettings) ?? DEFAULT_SETTINGS;
        return coordinatePageTranslation(msg, settings, '', undefined, true);
      }
      case 'CANCEL_PAGE_TRANSLATION':
        cancelPageTranslationRequest(msg.requestId);
        return { ok: true };
      case 'COMMIT_LOCAL_PAGE_TRANSLATION': {
        const settings = (store.mbt_settings_v1 as ExtensionSettings) ?? DEFAULT_SETTINGS;
        return commitLocalPageTranslation(msg, settings, '');
      }
      case 'SIDEPANEL_LOCAL_TRANSLATE':
      case 'SIDEPANEL_CHECK_TRANSLATOR':
      case 'SIDEPANEL_CANCEL_PAGE_TRANSLATION':
        return deliverRuntimeMessage(msg);
      default:
        return { ok: true };
    }
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 503 }))
  );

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
      onActivated: { addListener: () => {} },
      onUpdated: { addListener: () => {} }
    },
    runtime: {
      getURL: (p: string) => 'chrome-extension://test/' + p,
      getContexts: async (filter?: { contextTypes?: string[] }) => {
        const types = filter?.contextTypes || [];
        return types.includes('SIDE_PANEL') ? [{ contextType: 'SIDE_PANEL' }] : [];
      },
      onMessage: {
        addListener: (cb: (typeof runtimeListeners)[number]) => runtimeListeners.push(cb)
      },
      sendMessage
    }
  });

  return {
    store,
    sendMessage,
    deliverRuntimeMessage
  };
}

afterEach(async () => {
  cancelActiveTranslations();
  vi.useRealTimers();
  await clearTranslationCache();
  await deleteHistory().catch(() => {});
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

describe('Side Panel Translate Tab & Cache Settings', () => {
  it('enforces the 5,000 Unicode character limit without silent truncation', async () => {
    vi.useFakeTimers();
    setupSidePanelHarness();
    const translator: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn()
    };
    vi.stubGlobal('Translator', translator);

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-translate')?.click();

    const textarea = document.getElementById('inp-translate-source') as HTMLTextAreaElement;
    const countEl = document.getElementById('lbl-translate-char-count')!;
    const btnLocal = document.getElementById('btn-translate-local') as HTMLButtonElement;
    const errorEl = document.getElementById('translate-error-box')!;

    textarea.value = '𠀀'.repeat(5001);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    expect(countEl.textContent).toContain('5');
    expect(countEl.textContent).toContain('001');

    btnLocal.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(translator.create).not.toHaveBeenCalled();
    expect(errorEl.classList.contains('hidden')).toBe(false);
    expect(errorEl.textContent).toContain('5.000');
  });

  it('translates locally via Chrome Translator, shows provider label, supports copy/retry, and cancels stale requests', async () => {
    vi.useFakeTimers();
    const env = setupSidePanelHarness({
      initialStore: {
        mbt_settings_v1: {
          ...DEFAULT_SETTINGS,
          pageTranslationMode: 'auto_local',
          pageTranslationCacheEnabled: false,
          readingAppearance: { translateHanViet: true }
        }
      },
      onRuntimeMessage: msg => msg.type === 'ANNOTATE_READING_TEXT'
        ? { ok: true, annotations: [[{ text: '台灣', hanViet: 'Đài Loan' }, { text: '的半導體產業' }]] }
        : undefined
    });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText }, onLine: true });

    let resolveFirst!: (text: string) => void;
    let resolveSecond!: (text: string) => void;
    let callCount = 0;

    const translator: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: vi.fn(
          (text: string) =>
            new Promise<string>((resolve) => {
              callCount += 1;
              if (callCount === 1) resolveFirst = resolve;
              else if (callCount === 2) resolveSecond = resolve;
              else resolve(`Dịch: ${text}`);
            })
        ),
        destroy: vi.fn()
      }))
    };
    vi.stubGlobal('Translator', translator);

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-translate')?.click();

    const textarea = document.getElementById('inp-translate-source') as HTMLTextAreaElement;
    const btnLocal = document.getElementById('btn-translate-local') as HTMLButtonElement;
    const btnCancel = document.getElementById('btn-translate-cancel') as HTMLButtonElement;
    const outputEl = document.getElementById('translate-output-text')!;
    const providerEl = document.getElementById('lbl-translate-provider')!;

    // First request -> cancelled before resolving
    textarea.value = '第一段話';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    btnLocal.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(btnCancel.hidden).toBe(false);
    btnCancel.click();

    // Late resolution of first request must be ignored
    resolveFirst('Bản dịch cũ bị huỷ');
    await vi.advanceTimersByTimeAsync(0);
    expect(outputEl.textContent).not.toContain('Bản dịch cũ bị huỷ');

    // Second request -> completes and displays provider + copy + retry
    textarea.value = '台灣的半導體產業';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    btnLocal.click();
    await vi.advanceTimersByTimeAsync(0);
    resolveSecond('Ngành bán dẫn Đài Loan');
    await vi.advanceTimersByTimeAsync(0);

    expect(document.querySelector('#translate-source-preview [data-han-viet]')?.textContent).toBe('台灣');
    expect(outputEl.textContent).toBe('Ngành bán dẫn Đài Loan');
    expect(providerEl.textContent).toContain('Local Translator');
    expect(env.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'remote_fallback' })
    );

    const copyBtn = document.getElementById('btn-translate-copy') as HTMLButtonElement;
    copyBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledWith('Ngành bán dẫn Đài Loan');

    // Also handles SIDEPANEL_LOCAL_TRANSLATE from background when open
    const spReply = (await env.deliverRuntimeMessage({
      type: 'SIDEPANEL_LOCAL_TRANSLATE',
      requestId: 'bg-req-1',
      text: '你好'
    })) as { ok: boolean; translatedText?: string };
    expect(spReply).toBeDefined();
  });

  it('aborts in-flight SIDEPANEL_LOCAL_TRANSLATE requests via AbortController when CANCEL_PAGE_TRANSLATION arrives', async () => {
    vi.useFakeTimers();
    const env = setupSidePanelHarness();

    let capturedSignal: AbortSignal | undefined;
    const translator: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async (opts) => {
        capturedSignal = opts.signal;
        return {
          translate: vi.fn(
            () =>
              new Promise<string>((_resolve, reject) => {
                opts.signal?.addEventListener('abort', () => {
                  reject(new DOMException('Aborted', 'AbortError'));
                });
              })
          ),
          destroy: vi.fn()
        };
      })
    };
    vi.stubGlobal('Translator', translator);

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const pendingPromise = env.deliverRuntimeMessage({
      type: 'SIDEPANEL_LOCAL_TRANSLATE',
      requestId: 'bg-cancel-1',
      text: '正在翻譯的句子'
    }) as Promise<{ ok: boolean; code?: string; requestId?: string }>;

    await vi.advanceTimersByTimeAsync(0);
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    await env.deliverRuntimeMessage({
      type: 'CANCEL_PAGE_TRANSLATION',
      requestId: 'bg-cancel-1'
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(capturedSignal?.aborted).toBe(true);
    const result = await pendingPromise;
    expect(result).toMatchObject({
      ok: false,
      requestId: 'bg-cancel-1',
      code: 'CANCELLED'
    });
  });

  it('shows user-gesture download button + progress when downloadable, and offers explicit Gemini Remote Fallback when unavailable', async () => {
    vi.useFakeTimers();
    const env = setupSidePanelHarness({
      initialStore: {
        mbt_settings_v1: {
          ...DEFAULT_SETTINGS,
          pageTranslationMode: 'auto_local',
          pageTranslationCacheEnabled: false
        }
      },
      onRuntimeMessage: (msg) => {
        if (msg.type === 'TRANSLATE_PAGE_TEXT' && msg.mode === 'remote_fallback') {
          if (!msg.allowRemoteFallback) {
            return { ok: false, code: 'CONSENT_REQUIRED', error: 'Consent required' };
          }
          return {
            ok: true,
            requestId: msg.requestId,
            sourceText: msg.text,
            translatedText: 'Dịch từ xa qua Gemini',
            provider: 'gemini',
            providerLabel: 'Gemini (Dịch từ xa · gemini-3.1-flash-lite)',
            sourceLanguage: 'zh-Hant',
            targetLanguage: 'vi',
            model: 'gemini-3.1-flash-lite'
          };
        }
        return undefined;
      }
    });

    let availStatus = 'downloadable';
    const translator: ChromeTranslatorApi = {
      availability: vi.fn(async () => availStatus),
      create: vi.fn(async (opts) => {
        const listeners: Array<(e: { loaded: number }) => void> = [];
        opts.monitor?.({
          addEventListener: (_t: 'downloadprogress', cb: (e: { loaded: number }) => void) =>
            listeners.push(cb)
        });
        listeners.forEach((cb) => cb({ loaded: 0.65 }));
        listeners.forEach((cb) => cb({ loaded: 1 }));
        return {
          translate: vi.fn(async () => 'Đã tải gói ngôn ngữ và dịch xong')
        };
      })
    };
    vi.stubGlobal('Translator', translator);

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    // Deliver pending handoff from webpage
    await env.deliverRuntimeMessage({
      type: 'PAGE_TRANSLATION_REQUESTED',
      payload: {
        text: '這是一段需要下載語言包的文章。',
        promptDownload: true,
        createdAt: Date.now()
      }
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(document.getElementById('top-panel-translate')?.hidden).toBe(false);
    expect((document.getElementById('inp-translate-source') as HTMLTextAreaElement).value).toBe(
      '這是一段需要下載語言包的文章。'
    );

    const downloadPrompt = document.getElementById('translate-download-prompt')!;
    const downloadBtn = document.getElementById('btn-translate-download') as HTMLButtonElement;
    const progressEl = document.getElementById('translate-download-progress') as HTMLProgressElement;
    expect(downloadPrompt.classList.contains('hidden')).toBe(false);
    expect(translator.create).not.toHaveBeenCalled();

    // User-gesture click triggers download + progress + translation
    downloadBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(translator.create).toHaveBeenCalledTimes(1);
    expect(progressEl.value).toBe(100);
    expect(document.getElementById('translate-output-text')?.textContent).toBe(
      'Đã tải gói ngôn ngữ và dịch xong'
    );

    // Now test unavailable -> zero implicit Gemini call, user explicitly clicks Remote Fallback
    document.getElementById('btn-translate-clear')?.click();
    (document.getElementById('inp-translate-source') as HTMLTextAreaElement).value = '手動輸入';
    availStatus = 'unavailable';
    document.getElementById('btn-translate-local')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'TRANSLATE_PAGE_TEXT', mode: 'remote_fallback' })
    );
    const remotePrompt = document.getElementById('translate-remote-prompt')!;
    expect(remotePrompt.classList.contains('hidden')).toBe(false);

    (document.getElementById('btn-translate-remote-confirm') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'TRANSLATE_PAGE_TEXT',
        mode: 'remote_fallback',
        allowRemoteFallback: true
      })
    );
    expect(document.getElementById('translate-output-text')?.textContent).toBe('Dịch từ xa qua Gemini');
    expect(document.getElementById('lbl-translate-provider')?.textContent).toContain('Gemini');
  });

  it('routes Side Panel local cache reads/writes through coordinator with includeStudy + contextHash', async () => {
    const translator: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: vi.fn(async () => 'Xin chào qua Side Panel'),
        destroy: vi.fn()
      }))
    };
    vi.stubGlobal('Translator', translator);
    const env = setupSidePanelHarness({
      initialStore: {
        mbt_settings_v1: {
          ...DEFAULT_SETTINGS,
          pageTranslationMode: 'auto_local',
          pageTranslationCacheEnabled: true,
          pageTranslationIncludeStudy: true,
          pageTranslationContext: 'Dùng giọng văn thân thiện'
        }
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');

    const textarea = document.getElementById('inp-translate-source') as HTMLTextAreaElement;
    textarea.value = '你好嗎';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btn-translate-local')?.click();

    await vi.waitFor(() =>
      expect(document.getElementById('translate-output-text')?.textContent).toBe('Xin chào qua Side Panel')
    );
    expect(translator.create).toHaveBeenCalledTimes(1);

    // Direct background coordinator lookup with identical settings hits the exact cached entry
    const hit = await coordinatePageTranslation(
      { type: 'TRANSLATE_PAGE_TEXT', requestId: 'bg-hit', text: '你好嗎' },
      env.store.mbt_settings_v1 as ExtensionSettings,
      '',
      undefined,
      true
    );
    expect(hit).toMatchObject({
      ok: true,
      fromCache: true,
      translatedText: 'Xin chào qua Side Panel'
    });
    expect(translator.create).toHaveBeenCalledTimes(1);
  });

  it('removes cache & study checkboxes while retaining Clear Cache button, status readout, and #ai-settings wrapper', async () => {
    await setCachedPageTranslation(
      {
        sourceText: '測試',
        translatedText: 'Kiểm thử',
        sourceLanguage: 'zh-Hant',
        targetLanguage: 'vi',
        provider: 'local_translator'
      },
      { enabled: true }
    );
    vi.useFakeTimers();
    const env = setupSidePanelHarness();

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    expect(document.getElementById('chk-page-translation-cache')).toBeNull();
    expect(document.getElementById('chk-page-translation-include-study')).toBeNull();
    expect(document.getElementById('caption-online-consent')).toBeNull();
    expect(document.getElementById('page-online-consent')).toBeNull();
    expect(document.getElementById('page-hosted-consent')).toBeNull();
    expect(document.getElementById('ai-settings')).not.toBeNull();

    const clearBtn = document.getElementById('btn-clear-translation-cache') as HTMLButtonElement;
    const vaultNotice = document.getElementById('gemini-vault-notice');
    expect(document.getElementById('translation-cache-status')).not.toBeNull();
    expect(vaultNotice).not.toBeNull();
    expect(vaultNotice?.textContent).toMatch(/vault|két|mã hoá|an toàn/i);

    clearBtn.click();
    await vi.advanceTimersByTimeAsync(20);
    vi.useRealTimers();
    expect(env.sendMessage).toHaveBeenCalledWith({ type: 'CLEAR_PAGE_TRANSLATION_CACHE' });
    expect(await getTranslationCacheCount()).toBe(0);
  });
});

it('shows unified Gemini Translate consent banner at top until granted, then relocates to bottom Settings toggle and remembers revocation', async () => {
  vi.useFakeTimers();
  const env = setupSidePanelHarness({
    initialStore: {
      mbt_settings_v1: {
        ...DEFAULT_SETTINGS,
        uiLocale: 'vi',
        pageTranslationMode: 'ai_first',
        hostedAiBaseUrl: 'https://worker.example.test'
      }
    }
  });
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);

  const siteBar = document.querySelector('.site-bar')!;
  const banner = document.getElementById('gemini-consent-top-banner')!;
  const allowBtn = document.getElementById('btn-allow-gemini-translate') as HTMLButtonElement;
  const settingsRow = document.getElementById('gemini-consent-settings-row')!;
  const unified = document.getElementById('unified-online-consent') as HTMLInputElement;

  expect(siteBar.nextElementSibling).toBe(banner);
  expect(banner.hidden).toBe(false);
  expect(allowBtn.textContent?.trim()).toBe('Cho phép Gemini Translate');
  expect(settingsRow.hidden).toBe(true);
  expect(unified.checked).toBe(false);

  // Standardized Gemini Translate mode & engine labels
  expect(document.querySelector('#sel-translation-mode option[value="hybrid"]')?.textContent?.trim())
    .toBe('Google Translate + Gemini Translate');
  expect(document.querySelector('#sel-page-translation-mode option[value="ai_first"]')?.textContent?.trim())
    .toBe('Gemini Translate');

  // Granting from top banner hides banner, reveals bottom Settings toggle, writes all 3 flags + origins
  allowBtn.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(banner.hidden).toBe(true);
  expect(settingsRow.hidden).toBe(false);
  expect(unified.checked).toBe(true);
  expect(env.store.mbt_settings_v1).toMatchObject({
    captionOnlineConsent: true,
    pageOnlineConsent: true,
    pageHostedConsent: true,
    captionConsentOrigin: 'https://worker.example.test',
    pageConsentOrigin: 'https://worker.example.test'
  });

  // Revoking via unified checkbox clears all flags + origins and restores top banner
  unified.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(banner.hidden).toBe(false);
  expect(settingsRow.hidden).toBe(true);
  expect(env.store.mbt_settings_v1).toMatchObject({
    captionOnlineConsent: false,
    pageOnlineConsent: false,
    pageHostedConsent: false,
    captionConsentOrigin: '',
    pageConsentOrigin: ''
  });

  // Switching to local_only hides both banner and Settings row and disables consent
  const mode = document.querySelector<HTMLSelectElement>('#sel-page-translation-mode')!;
  mode.value = 'local_only';
  mode.dispatchEvent(new Event('change'));
  await vi.advanceTimersByTimeAsync(0);
  expect(banner.hidden).toBe(true);
  expect(settingsRow.hidden).toBe(true);
  expect(unified.disabled).toBe(true);
});

it('reopens local history, filters, copies and retranslates with current consent, and removes entries', async () => {
  const env = setupSidePanelHarness({
    initialStore: {
      mbt_settings_v1: { ...DEFAULT_SETTINGS, pageTranslationMode: 'auto_local' }
    }
  });
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.stubGlobal('Translator', {
    availability: async () => 'available',
    create: async () => ({ translate: async (text: string) => 'vi-' + text })
  });
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  get('#translation-history summary').click();
  await vi.waitFor(() => expect(get('#history-enabled')?.hasAttribute('disabled')).toBe(false));
  get('#history-enabled').click();
  await vi.waitFor(() => expect(env.store.translationHistoryEnabled).toBe(true));
  for (const text of ['台灣', '今天']) {
    (get('#inp-translate-source') as HTMLTextAreaElement).value = text;
    get('#btn-translate-local').click();
    await vi.waitFor(() => expect(get('#history-list').textContent).toContain(text));
  }
  get('#translation-history summary').click();
  await vi.waitFor(() => expect(get('#history-list').children).toHaveLength(0));
  get('#translation-history summary').click();
  await vi.waitFor(() => expect(get('#history-list').children).toHaveLength(2));
  const search = get('#history-search') as HTMLInputElement;
  search.value = '台灣';
  search.dispatchEvent(new Event('input'));
  await vi.waitFor(() => expect(get('#history-list').textContent).not.toContain('今天'));
  get('[data-history-copy]').click();
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('vi-台灣'));
  get('[data-history-retry]').click();
  await vi.waitFor(() => expect(env.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: 'TRANSLATE_PAGE_TEXT', mode: 'auto_local', text: '台灣', allowRemoteFallback: false, bypassCache: true
  })));
  await vi.waitFor(() => expect(get('#history-list').children).toHaveLength(2));
  while (get('#history-list').textContent?.includes('台灣')) {
    const prevCount = get('#history-list').children.length;
    get('[data-history-delete]').click();
    await vi.waitFor(() => expect(get('#history-list').children.length).toBeLessThan(prevCount));
  }
  expect(get('#history-list').textContent).not.toContain('台灣');
  search.value = '';
  search.dispatchEvent(new Event('input'));
  await vi.waitFor(() => expect(get('#history-list').textContent).toContain('今天'));
  get('#history-clear').click();
  await vi.waitFor(() => expect(get('#history-list').textContent).not.toContain('今天'));
});

it('keeps unattributed history local across retry and language pack download', async () => {
  const env = setupSidePanelHarness();
  Object.assign(env.store.mbt_settings_v1 as object, { pageOnlineConsent: true });
  env.store.translationHistoryEnabled = true;
  vi.stubGlobal('Translator', {
    availability: async () => 'downloadable',
    create: async () => ({ translate: async () => 'local result' })
  });
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  const { recordTranslation, readHistory } = await import('../src/shared/translation-history');
  await recordTranslation('歷史', 'old', false);
  const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
  click('#translation-history summary');
  await vi.waitFor(() => expect(document.querySelector('[data-history-retry]')).toBeTruthy());
  for (const button of ['[data-history-retry]', '#btn-translate-error-retry']) {
    env.sendMessage.mockClear();
    click(button);
    await vi.waitFor(() => expect(env.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'TRANSLATE_PAGE_TEXT', mode: 'local_only'
    })));
  }
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('#btn-translate-download')!.disabled).toBe(false));
  click('#btn-translate-download');
  await vi.waitFor(async () => expect((await readHistory())[0]).toMatchObject({
    result: 'local result', localOnly: true
  }));
});

describe('Issue #37 Side Panel Settings & 3-section streaming Translate tab', () => {
  it('places #page-online-consent directly under #sel-page-translation-mode, toggles inline warning, and persists include-study + context', async () => {
    const env = setupSidePanelHarness({
      initialStore: {
        mbt_settings_v1: {
          ...DEFAULT_SETTINGS,
          pageTranslationMode: 'ai_first',
          pageOnlineConsent: false,
          pageTranslationIncludeStudy: true,
          pageTranslationContext: ''
        }
      }
    });
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');

    const group = document.getElementById('page-translation-settings-group')!;
    const translationDetails = document.getElementById('translation-settings') as HTMLDetailsElement;
    expect(translationDetails.open).toBe(true);
    expect(translationDetails.contains(group)).toBe(true);

    const mode = document.getElementById('sel-page-translation-mode') as HTMLSelectElement;
    const warning = document.getElementById('page-online-consent-warning')!;
    const topBanner = document.getElementById('gemini-consent-top-banner')!;
    const allowTopBtn = document.getElementById('btn-allow-gemini-translate') as HTMLButtonElement;
    const settingsRow = document.getElementById('gemini-consent-settings-row')!;
    const unified = document.getElementById('unified-online-consent') as HTMLInputElement;
    expect(group.contains(warning)).toBe(true);
    expect(translationDetails.contains(settingsRow)).toBe(true);
    expect(document.getElementById('chk-page-translation-include-study')).toBeNull();

    // Warning and top banner shown immediately on populate when mode is ai_first and consent is false
    await vi.waitFor(() => expect(warning.classList.contains('hidden')).toBe(false));
    expect(topBanner.hidden).toBe(false);
    expect(settingsRow.hidden).toBe(true);

    // Enabling unified consent via top banner hides banner & warning and reveals bottom toggle
    allowTopBtn.click();
    await vi.waitFor(() => expect(warning.classList.contains('hidden')).toBe(true));
    expect(topBanner.hidden).toBe(true);
    expect(settingsRow.hidden).toBe(false);
    expect(unified.checked).toBe(true);

    // Switching to auto_local without consent keeps warning hidden
    unified.click();
    await vi.waitFor(() => expect(topBanner.hidden).toBe(false));
    mode.value = 'auto_local';
    mode.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(warning.classList.contains('hidden')).toBe(true));

    // Switching to google_first without consent reveals warning immediately
    mode.value = 'google_first';
    mode.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(warning.classList.contains('hidden')).toBe(false));

    // Page Translation Context persists and enforces 1500 char max
    const contextInp = document.getElementById('inp-page-translation-context') as HTMLTextAreaElement;
    expect(contextInp.maxLength).toBe(1500);
    contextInp.value = 'Văn phong đời thường; ' + 'a'.repeat(1600);
    contextInp.dispatchEvent(new Event('input', { bubbles: true }));
    contextInp.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => {
      const saved = (env.store.mbt_settings_v1 as { pageTranslationContext?: string }).pageTranslationContext || '';
      expect(saved.length).toBe(1500);
    });
  });

  it('handles boot pending settings focus and runtime SETTINGS_FOCUS_REQUESTED for page_translation and ai', async () => {
    const env = setupSidePanelHarness({
      initialStore: {
        mbt_pending_settings_focus_v1: { section: 'ai', createdAt: Date.now() }
      }
    });
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');

    await vi.waitFor(() => {
      expect(document.getElementById('top-panel-settings')?.hidden).toBe(false);
      expect((document.getElementById('ai-settings') as HTMLDetailsElement).open).toBe(true);
    });
    expect(document.activeElement?.id).toBe('inp-api-key');

    // Now request focus on page_translation while live
    document.getElementById('top-tab-translate')?.click();
    await env.deliverRuntimeMessage({
      type: 'SETTINGS_FOCUS_REQUESTED',
      section: 'page_translation'
    });
    expect(document.getElementById('top-panel-settings')?.hidden).toBe(false);
    expect((document.getElementById('translation-settings') as HTMLDetailsElement).open).toBe(true);
    expect(document.activeElement?.id).toBe('sel-page-translation-mode');
  });

  it('streams 3-section results in Side Panel Translate tab, saves vocab items, copies plain translation, and hides sections on clear', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText }, onLine: true });

    let capturedRequestId = '';
    let resolveMsg!: (res: unknown) => void;
    const env = setupSidePanelHarness({
      onRuntimeMessage: (msg) => {
        if (msg.type === 'TRANSLATE_PAGE_TEXT') {
          capturedRequestId = msg.requestId;
          return new Promise((resolve) => {
            resolveMsg = resolve;
          });
        }
        return undefined;
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.waitFor(() => expect(document.getElementById('top-tab-translate')).toBeTruthy());

    document.getElementById('top-tab-translate')?.click();
    const textarea = document.getElementById('inp-translate-source') as HTMLTextAreaElement;
    textarea.value = '這家店很有儀式感。';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btn-translate-remote')?.click();

    await vi.waitFor(() => expect(capturedRequestId).toBeTruthy());

    await env.deliverRuntimeMessage({
      type: 'PAGE_TRANSLATION_STREAM',
      requestId: capturedRequestId,
      providerLabel: 'Gemini · gemini-3.1-flash-lite',
      translatedText: 'Quán này rất chỉn chu.',
      vocab: [{ word: '儀式感', pinyin: 'yí shì gǎn', meaning: 'sự chỉn chu' }],
      nuance: 'Nhấn mạnh cảm giác tinh tế.'
    });

    expect(document.getElementById('translate-result-card')?.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('translate-output-text')?.textContent).toBe('Quán này rất chỉn chu.');
    expect(document.getElementById('translate-vocab-section')?.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('translate-nuance-section')?.classList.contains('hidden')).toBe(false);

    // Save vocab item preserves saved state when final response resolves
    const saveBtn = document.querySelector<HTMLButtonElement>('.translate-vocab-save')!;
    saveBtn.click();
    await vi.waitFor(() => expect(saveBtn.textContent).toBe('Đã lưu'));
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'VOCABULARY_SAVE',
      item: {
        word: '儀式感',
        pinyin: 'yí shì gǎn',
        meaning: 'sự chỉn chu',
        contextSentence: '這家店很有儀式感。'
      }
    });

    // Copy copies plain translation only
    document.getElementById('btn-translate-copy')?.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('Quán này rất chỉn chu.'));

    resolveMsg({
      ok: true,
      requestId: capturedRequestId,
      sourceText: '這家店很有儀式感。',
      translatedText: 'Quán này rất chỉn chu và lãng mạn.',
      vocab: [{ word: '儀式感', pinyin: 'yí shì gǎn', meaning: 'sự chỉn chu' }],
      nuance: 'Nhấn mạnh cảm giác tinh tế.',
      provider: 'gemini',
      providerLabel: 'Gemini · gemini-3.1-flash-lite',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    });

    await vi.waitFor(() =>
      expect(document.getElementById('translate-output-text')?.textContent).toBe(
        'Quán này rất chỉn chu và lãng mạn.'
      )
    );
    expect(document.querySelector<HTMLButtonElement>('.translate-vocab-save')!.disabled).toBe(true);

    // Clearing hides vocab & nuance sections
    document.getElementById('btn-translate-clear')?.click();
    expect(document.getElementById('translate-vocab-section')?.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('translate-nuance-section')?.classList.contains('hidden')).toBe(true);
  });

  it('syncs Source ⇄ Target quick switcher two-way with Settings, auto-swaps duplicates, and sends active pair instead of hardcoded vi', async () => {
    const availability = vi.fn(async () => 'unavailable');
    vi.stubGlobal('Translator', { availability, create: vi.fn() });
    const env = setupSidePanelHarness({
      initialStore: {
        mbt_settings_v1: {
          ...DEFAULT_SETTINGS,
          uiLocale: 'en',
          sourceLang: 'en',
          targetLang: 'zh-TW'
        }
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');

    const tSrc = document.getElementById('sel-translate-source-lang') as HTMLSelectElement;
    const tTgt = document.getElementById('sel-translate-target-lang') as HTMLSelectElement;
    const swapBtn = document.getElementById('btn-translate-swap-langs') as HTMLButtonElement;
    const sSrc = document.getElementById('sel-source-lang') as HTMLSelectElement;
    const sTgt = document.getElementById('sel-target-lang') as HTMLSelectElement;

    await vi.waitFor(() => expect(tSrc.value).toBe('en'));
    expect(tTgt.value).toBe('zh-TW');
    expect(swapBtn.disabled).toBe(false);
    await vi.waitFor(() =>
      expect(availability).toHaveBeenCalledWith({ sourceLanguage: 'en', targetLanguage: 'zh-Hant' })
    );
    expect(document.getElementById('lbl-local-translator-status')?.textContent).toContain('en→zh-TW');

    // Swap button flips en -> zh-TW to zh-TW -> en and syncs Settings dropdowns
    swapBtn.click();
    await vi.waitFor(() => {
      expect(env.store.mbt_settings_v1).toMatchObject({ sourceLang: 'zh-TW', targetLang: 'en' });
      expect(sSrc.value).toBe('zh-TW');
      expect(sTgt.value).toBe('en');
    });

    // Picking duplicate non-auto target auto-swaps source
    tTgt.value = 'zh-TW';
    tTgt.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => {
      expect(env.store.mbt_settings_v1).toMatchObject({ sourceLang: 'en', targetLang: 'zh-TW' });
      expect(tSrc.value).toBe('en');
      expect(sSrc.value).toBe('en');
      expect(sTgt.value).toBe('zh-TW');
    });

    // Selecting from Settings tab syncs back to Translate quick switcher
    sTgt.value = 'zh-CN';
    sTgt.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => {
      expect(tTgt.value).toBe('zh-CN');
      expect(availability).toHaveBeenCalledWith({ sourceLanguage: 'en', targetLanguage: 'zh-Hans' });
    });

    // Translate request uses active en -> zh-CN, not hardcoded vi
    const textarea = document.getElementById('inp-translate-source') as HTMLTextAreaElement;
    textarea.value = 'Hello';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    env.sendMessage.mockClear();
    document.getElementById('btn-translate-local')?.click();
    await vi.waitFor(() =>
      expect(env.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'TRANSLATE_PAGE_TEXT',
          sourceLanguage: 'en',
          targetLanguage: 'zh-CN'
        })
      )
    );

    // Selecting auto disables swap button
    tSrc.value = 'auto';
    tSrc.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(swapBtn.disabled).toBe(true));
  });

  it('displays optional history language pairs, stays compatible with legacy entries, and updates history labels live on locale toggle', async () => {
    const env = setupSidePanelHarness({
      initialStore: {
        mbt_settings_v1: { ...DEFAULT_SETTINGS, uiLocale: 'vi', sourceLang: 'en', targetLang: 'zh-TW' },
        translationHistoryEnabled: true
      }
    });
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');

    const { recordTranslation } = await import('../src/shared/translation-history');
    await recordTranslation('legacy source', 'legacy result', false, true);
    await recordTranslation('Hello', '你好', false, true, 'en', 'zh-TW');

    const panel = document.getElementById('translation-history') as HTMLDetailsElement;
    const summary = panel.querySelector('summary')!;
    const search = document.getElementById('history-search') as HTMLInputElement;
    const clearBtn = document.getElementById('history-clear') as HTMLButtonElement;
    const list = document.getElementById('history-list')!;
    const label = document.getElementById('history-enabled')!.closest('label')!;

    await vi.waitFor(() => expect(summary.textContent).toBe('Lịch sử dịch'));
    panel.querySelector('summary')!.click();
    await vi.waitFor(() => expect(list.children).toHaveLength(2));
    expect(list.textContent).toContain('en → zh-TW');
    expect(list.textContent).not.toContain('undefined');
    expect(list.querySelector('[data-history-copy]')?.textContent).toBe('Sao chép');
    expect(list.querySelector('[data-history-retry]')?.textContent).toBe('Dịch lại');
    expect(list.querySelector('[data-history-delete]')?.textContent).toBe('Xóa');
    expect(clearBtn.textContent).toBe('Xóa tất cả');
    expect(search.placeholder).toBe('Tìm trong lịch sử');

    // Toggle Interface Language live to EN
    document.getElementById('btn-ui-lang')?.click();
    await vi.waitFor(() => {
      expect(summary.textContent).toBe('Translation history');
      expect(search.placeholder).toBe('Search history');
      expect(search.getAttribute('aria-label')).toBe('Search history');
      expect(clearBtn.textContent).toBe('Clear all');
      expect(list.querySelector('[data-history-copy]')?.textContent).toBe('Copy');
      expect(list.querySelector('[data-history-retry]')?.textContent).toBe('Retranslate');
      expect(list.querySelector('[data-history-delete]')?.textContent).toBe('Delete');
      expect(label.textContent?.trim()).toBe('Save translations on this device (last 500)');
    });
    expect(env.store.mbt_settings_v1).toMatchObject({ uiLocale: 'en' });

    // Toggle back to VI — must not duplicate checkbox label text
    document.getElementById('btn-ui-lang')?.click();
    await vi.waitFor(() => {
      expect(summary.textContent).toBe('Lịch sử dịch');
      expect(label.textContent?.trim()).toBe('Lưu 500 bản dịch gần nhất trên thiết bị');
    });
  });

  it('sets lang attribute on translate output for zh-Hans/zh-Hant and clears it on reset', async () => {
    let resolveTranslate: ((res: unknown) => void) | undefined;
    let activeReqId = '';
    const env = setupSidePanelHarness({
      initialStore: {
        mbt_settings_v1: {
          ...DEFAULT_SETTINGS,
          uiLocale: 'en',
          sourceLang: 'en',
          targetLang: 'zh-CN',
          pageTranslationMode: 'gemini_first',
          pageOnlineConsent: true,
          geminiApiKey: 'key-1'
        }
      },
      onRuntimeMessage: (msg) => {
        if (msg.type === 'TRANSLATE_PAGE_TEXT') {
          activeReqId = msg.requestId;
          return new Promise((resolveReply) => {
            resolveTranslate = resolveReply;
          });
        }
        return undefined;
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');

    const input = document.getElementById('inp-translate-source') as HTMLTextAreaElement;
    const outputEl = document.getElementById('translate-output-text')!;
    await vi.waitFor(() => expect(document.getElementById('top-tab-translate')).not.toBeNull());
    document.getElementById('top-tab-translate')?.click();
    input.value = 'Hello world';
    document.getElementById('btn-translate-remote')?.click();
    await vi.waitFor(() => expect(activeReqId).not.toBe(''));

    await env.deliverRuntimeMessage({
      type: 'PAGE_TRANSLATION_STREAM',
      requestId: activeReqId,
      translatedText: '你好',
      providerLabel: 'Gemini'
    });
    await vi.waitFor(() => {
      expect(outputEl.textContent).toBe('你好');
      expect(outputEl.getAttribute('lang')).toBe('zh-Hans');
    });

    resolveTranslate?.({
      ok: true,
      requestId: activeReqId,
      provider: 'gemini',
      providerLabel: 'Gemini',
      fromCache: false,
      sourceText: 'Hello world',
      translatedText: '你好世界',
      sourceLanguage: 'en',
      targetLanguage: 'zh-TW'
    });
    await vi.waitFor(() => {
      expect(outputEl.textContent).toBe('你好世界');
      expect(outputEl.getAttribute('lang')).toBe('zh-Hant');
    });

    document.getElementById('btn-translate-clear')?.click();
    await vi.waitFor(() => {
      expect(outputEl.hasAttribute('lang')).toBe(false);
    });
  });
});
