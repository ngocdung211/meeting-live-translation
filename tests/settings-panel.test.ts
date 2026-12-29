// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearTranslationCache } from '../src/shared/translation-cache';
import { DEFAULT_SETTINGS, type RuntimeMessage } from '../src/shared/types';

const loadSidePanelHtml = () =>
  readFileSync(resolve(__dirname, '../src/sidepanel/sidepanel.html'), 'utf8').replace(
    /<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g,
    ''
  );

function setupSettingsHarness(options: {
  initialSettings?: Record<string, unknown>;
  onRuntimeMessage?: (msg: RuntimeMessage) => unknown;
} = {}) {
  const store: Record<string, unknown> = {
    mbt_settings_v1: { ...DEFAULT_SETTINGS, ...(options.initialSettings ?? {}) },
    mbt_gemma4_clean_v10: true,
    mbt_overlay_size_v2: true
  };
  const storageListeners: Array<
    (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
  > = [];

  const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
    const custom = options.onRuntimeMessage?.(msg);
    if (custom !== undefined) return custom;
    switch (msg.type) {
      case 'GET_SESSION_STATE':
        return { ok: true, session: null, archive: [] };
      case 'GET_MEET_STATUS':
        return {
          ok: true,
          hasMeetTab: false,
          inRoom: false,
          captionDetected: false,
          meetingCode: '',
          platform: 'meet'
        };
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
        return { ok: true, count: 0 };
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
      onActivated: { addListener: () => {} },
      onUpdated: { addListener: () => {} }
    },
    runtime: {
      getURL: (p: string) => 'chrome-extension://test/' + p,
      onMessage: { addListener: () => {} },
      sendMessage
    }
  });

  return { store, sendMessage };
}

afterEach(async () => {
  vi.useRealTimers();
  await clearTranslationCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

describe('Settings UI Wiring (Ticket #10)', () => {
  it('exposes independent toggles for Web Learning/Reading Mode, Hover Lookup, Selection Lookup, and opt-in sourceUrl capture', async () => {
    vi.useFakeTimers();
    const env = setupSettingsHarness();

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const chkWebLearning = document.getElementById('chk-web-learning-enabled') as HTMLInputElement;
    const chkHover = document.getElementById('chk-web-hover-lookup') as HTMLInputElement;
    const chkSelection = document.getElementById('chk-web-selection-lookup') as HTMLInputElement;
    const chkSettingsUrl = document.getElementById('chk-settings-vocab-capture-url') as HTMLInputElement;
    const chkVocabUrl = document.getElementById('chk-vocab-capture-url') as HTMLInputElement;

    expect(chkWebLearning.checked).toBe(true);
    expect(chkHover.checked).toBe(true);
    expect(chkSelection.checked).toBe(true);
    expect(chkSettingsUrl.checked).toBe(false);

    // Disable Hover Lookup independently -> Selection Lookup and Web Learning remain enabled
    chkHover.checked = false;
    chkHover.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(env.store.mbt_settings_v1).toMatchObject({
      webLearningEnabled: true,
      webHoverLookupEnabled: false,
      webSelectionLookupEnabled: true
    });

    // Disable Selection Lookup independently
    chkSelection.checked = false;
    chkSelection.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(env.store.mbt_settings_v1).toMatchObject({
      webLearningEnabled: true,
      webHoverLookupEnabled: false,
      webSelectionLookupEnabled: false
    });

    // Disable Web Learning / Reading Mode master toggle independently
    chkWebLearning.checked = false;
    chkWebLearning.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(env.store.mbt_settings_v1).toMatchObject({
      webLearningEnabled: false,
      webHoverLookupEnabled: false,
      webSelectionLookupEnabled: false
    });

    // Toggle opt-in sourceUrl capture in Settings -> syncs to Vocabulary tab checkbox
    chkSettingsUrl.checked = true;
    chkSettingsUrl.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(env.store.mbt_settings_v1).toMatchObject({ vocabCaptureSourceUrl: true });
    expect(chkVocabUrl.checked).toBe(true);
  });

  it('wires speech language (zh-TW/zh-CN), voice selector with voiceschanged updates, and speech rate', async () => {
    vi.useFakeTimers();
    const voiceListeners: Array<() => void> = [];
    let voices: Array<{ lang: string; voiceURI: string; name: string; default?: boolean }> = [];
    vi.stubGlobal('speechSynthesis', {
      getVoices: () => voices.map(v => ({ localService: true, ...v })),
      addEventListener: (type: string, cb: () => void) => {
        if (type === 'voiceschanged') voiceListeners.push(cb);
      },
      removeEventListener: () => {}
    });

    const env = setupSettingsHarness({
      initialSettings: {
        speechLang: 'zh-TW',
        speechVoiceURI: '',
        speechRate: 1.0
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const langSel = document.getElementById('sel-speech-lang') as HTMLSelectElement;
    const voiceSel = document.getElementById('sel-speech-voice') as HTMLSelectElement;
    const rateRng = document.getElementById('rng-speech-rate') as HTMLInputElement;
    const rateLbl = document.getElementById('lbl-speech-rate') as HTMLElement;
    const voiceHint = document.getElementById('speech-voice-hint') as HTMLElement;

    expect(langSel.value).toBe('zh-TW');
    expect(voiceSel.value).toBe('');
    expect(rateRng.value).toBe('1');
    expect(rateLbl.textContent).toBe('1.0x');
    expect(voiceHint.classList.contains('hidden')).toBe(false);

    // Simulate async browser voice loading via voiceschanged
    voices = [
      { lang: 'en-US', voiceURI: 'en-us', name: 'English US' },
      { lang: 'zh-TW', voiceURI: 'tw-meijia', name: 'Meijia (zh-TW)', default: true },
      { lang: 'zh-CN', voiceURI: 'cn-tingting', name: 'Tingting (zh-CN)' }
    ];
    voiceListeners.forEach((cb) => cb());

    const optionValues = Array.from(voiceSel.options).map((o) => o.value);
    expect(optionValues).toEqual(['', 'tw-meijia', 'cn-tingting']);
    expect(voiceHint.classList.contains('hidden')).toBe(true);

    // Change language, voice, and rate -> persisted to chrome.storage.local
    langSel.value = 'zh-CN';
    langSel.dispatchEvent(new Event('change', { bubbles: true }));
    voiceSel.value = 'cn-tingting';
    voiceSel.dispatchEvent(new Event('change', { bubbles: true }));
    rateRng.value = '1.25';
    rateRng.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(rateLbl.textContent).toBe('1.25x');
    expect(env.store.mbt_settings_v1).toMatchObject({
      speechLang: 'zh-CN',
      speechVoiceURI: 'cn-tingting',
      speechRate: 1.25
    });
  });

  it('exposes Page Translation mode (auto_local/local_only), keeps Gemini key & model configurable, and blocks Remote Fallback in local_only mode', async () => {
    vi.useFakeTimers();
    const env = setupSettingsHarness({
      initialSettings: {
        translationMode: 'google_free',
        pageTranslationMode: 'auto_local'
      },
      onRuntimeMessage: (msg) => {
        if (msg.type === 'GET_PAGE_TRANSLATION_CACHE_STATS') {
          return { ok: true, count: 3 };
        }
        return undefined;
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.querySelector<HTMLButtonElement>('#top-tab-settings')?.click();
    await vi.advanceTimersByTimeAsync(0);

    // Gemini key & model controls are accessible in Settings even when live caption mode is google_free
    const geminiGroup = document.getElementById('gemini-config-group')!;
    const advancedAiGroup = document.getElementById('advanced-ai-group')!;
    const pageModeSel = document.getElementById('sel-page-translation-mode') as HTMLSelectElement;
    const apiKeyInp = document.getElementById('inp-api-key') as HTMLInputElement;
    const liveModelSel = document.getElementById('sel-live-model') as HTMLSelectElement;
    const cacheStatusEl = document.getElementById('translation-cache-status')!;

    expect(geminiGroup.classList.contains('hidden')).toBe(false);
    expect(advancedAiGroup.classList.contains('hidden')).toBe(false);
    expect(pageModeSel.value).toBe('ai_first');
    expect(cacheStatusEl.textContent).toContain('3');

    apiKeyInp.value = 'AIzaTestKey123';
    document.getElementById('btn-save-key')!.click();
    liveModelSel.value = 'gemini-3.1-flash-lite';
    liveModelSel.dispatchEvent(new Event('change', { bubbles: true }));
    pageModeSel.value = 'local_only';
    pageModeSel.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(env.store.mbt_settings_v1).toMatchObject({
      geminiApiKey: 'AIzaTestKey123',
      liveModel: 'gemini-3.1-flash-lite',
      pageTranslationMode: 'local_only'
    });

    // In local_only mode, Translate tab hides the Remote Fallback button
    const remoteBtn = document.getElementById('btn-translate-remote') as HTMLButtonElement;
    expect(remoteBtn.hidden).toBe(true);
  });

  it('provides full Site Blacklist management (list, add normalized host, reject invalid URLs, remove, and sync with Current Site bar)', async () => {
    vi.useFakeTimers();
    const env = setupSettingsHarness({
      initialSettings: {
        siteBlacklist: ['example.com']
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const listEl = document.getElementById('site-blacklist-list')!;
    const inp = document.getElementById('inp-blacklist-host') as HTMLInputElement;
    const addBtn = document.getElementById('btn-add-blacklist') as HTMLButtonElement;
    const statusEl = document.getElementById('blacklist-status')!;
    const currentSiteBlacklistBtn = document.getElementById('btn-site-blacklist') as HTMLButtonElement;

    // Initial blacklisted site renders in list
    expect(listEl.textContent).toContain('example.com');
    expect(currentSiteBlacklistBtn.getAttribute('aria-pressed')).toBe('false');

    // Reject browser-protected URLs
    inp.value = 'chrome://extensions';
    addBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(statusEl.classList.contains('hidden')).toBe(false);
    expect((env.store.mbt_settings_v1 as { siteBlacklist?: string[] }).siteBlacklist).toEqual([
      'example.com'
    ]);

    // Add active site via full URL -> normalizes to hostname and updates Current Site bar
    inp.value = 'https://zh.wikipedia.org/wiki/台灣';
    addBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(inp.value).toBe('');
    expect((env.store.mbt_settings_v1 as { siteBlacklist?: string[] }).siteBlacklist).toEqual([
      'example.com',
      'zh.wikipedia.org'
    ]);
    expect(listEl.textContent).toContain('zh.wikipedia.org');
    expect(currentSiteBlacklistBtn.getAttribute('aria-pressed')).toBe('true');

    // Remove zh.wikipedia.org from Settings -> updates store and Current Site bar
    const removeWikiBtn = Array.from(
      listEl.querySelectorAll<HTMLButtonElement>('.blacklist-remove-btn')
    ).find((b) => b.dataset.host === 'zh.wikipedia.org');
    expect(removeWikiBtn).toBeDefined();
    removeWikiBtn!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect((env.store.mbt_settings_v1 as { siteBlacklist?: string[] }).siteBlacklist).toEqual([
      'example.com'
    ]);
    expect(currentSiteBlacklistBtn.getAttribute('aria-pressed')).toBe('false');

    // Remove remaining entry -> shows empty state
    const removeExBtn = listEl.querySelector<HTMLButtonElement>('.blacklist-remove-btn')!;
    removeExBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect((env.store.mbt_settings_v1 as { siteBlacklist?: string[] }).siteBlacklist).toEqual([]);
    expect(listEl.querySelectorAll('.blacklist-remove-btn')).toHaveLength(0);
  });

  it('provides per-site Reading Mode defaults management in Settings (view, update, reset/remove, and sync with Current Site bar)', async () => {
    vi.useFakeTimers();
    const env = setupSettingsHarness({
      initialSettings: {
        siteReadingModes: {
          'zh.wikipedia.org': 'pinyin',
          'news.pts.org.tw': 'han_viet'
        }
      },
      onRuntimeMessage: (msg) => {
        if (msg.type === 'GET_ACTIVE_SITE_STATE') {
          return {
            ok: true,
            hostname: 'zh.wikipedia.org',
            url: 'https://zh.wikipedia.org/wiki/台灣',
            supported: true,
            readingMode: 'pinyin',
            blacklisted: false
          };
        }
        if (msg.type === 'SET_SITE_READING_MODE') {
          return {
            ok: true,
            hostname: msg.hostname,
            readingMode: msg.mode,
            blacklisted: false
          };
        }
        return undefined;
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const listEl = document.getElementById('site-reading-modes-list')!;
    const resetAllBtn = document.getElementById('btn-reset-all-reading-modes') as HTMLButtonElement;
    const wikiModeBtnPinyin = document.querySelector<HTMLButtonElement>('.site-mode-btn[data-reading-mode="pinyin"]')!;
    const wikiModeBtnHanViet = document.querySelector<HTMLButtonElement>('.site-mode-btn[data-reading-mode="han_viet"]')!;

    // Initial saved entries render in Settings list
    expect(listEl.textContent).toContain('zh.wikipedia.org');
    expect(listEl.textContent).toContain('news.pts.org.tw');
    expect(resetAllBtn.classList.contains('hidden')).toBe(false);
    expect(wikiModeBtnPinyin.getAttribute('aria-pressed')).toBe('true');

    // Update zh.wikipedia.org mode from pinyin -> han_viet in Settings -> persists and syncs Current Site bar
    const wikiSelect = Array.from(
      listEl.querySelectorAll<HTMLSelectElement>('.site-reading-select')
    ).find((sel) => sel.dataset.host === 'zh.wikipedia.org')!;
    expect(wikiSelect.value).toBe('pinyin');
    wikiSelect.value = 'han_viet';
    wikiSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect((env.store.mbt_settings_v1 as { siteReadingModes?: Record<string, string> }).siteReadingModes).toEqual({
      'zh.wikipedia.org': 'han_viet',
      'news.pts.org.tw': 'han_viet'
    });
    expect(wikiModeBtnHanViet.getAttribute('aria-pressed')).toBe('true');
    expect(wikiModeBtnPinyin.getAttribute('aria-pressed')).toBe('false');

    // Reset zh.wikipedia.org entry -> removes it from siteReadingModes and resets Current Site bar to Off
    const wikiResetBtn = Array.from(
      listEl.querySelectorAll<HTMLButtonElement>('.site-reading-reset-btn')
    ).find((btn) => btn.dataset.host === 'zh.wikipedia.org')!;
    wikiResetBtn.click();
    await vi.advanceTimersByTimeAsync(0);

    expect((env.store.mbt_settings_v1 as { siteReadingModes?: Record<string, string> }).siteReadingModes).toEqual({
      'news.pts.org.tw': 'han_viet'
    });
    expect(listEl.textContent).not.toContain('zh.wikipedia.org');
    expect(wikiModeBtnPinyin.getAttribute('aria-pressed')).toBe('true');

    // Changing Reading Mode in Current Site bar syncs into Settings list
    wikiModeBtnPinyin.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(listEl.textContent).toContain('zh.wikipedia.org');

    // Reset all removes all remaining entries
    resetAllBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect((env.store.mbt_settings_v1 as { siteReadingModes?: Record<string, string> }).siteReadingModes).toEqual({});
    expect(listEl.querySelectorAll('.site-reading-item')).toHaveLength(0);
    expect(resetAllBtn.classList.contains('hidden')).toBe(true);
    expect(wikiModeBtnPinyin.getAttribute('aria-pressed')).toBe('true');
  });
});

it('inherits live caption ratios once and shares edits without changing visibility', async () => {
  const env = setupSettingsHarness({ initialSettings: {
    zhFontSize: 20, pinyinFontSize: 12, pinyinColor: '#7298ff', hidePinyinThreshold: 300,
    readingAppearance: { captionPinyinSize: 125, pinyinSize: 90, captionHanViet: true }
  } });
  const { getSettings, saveSettings } = await import('../src/shared/storage');
  const first = await getSettings();
  expect(first.readingAppearance).toMatchObject({
    pinyinSize: 75, hanVietSize: 60, pinyinColor: '#7298ff', rankLimit: 300
  });
  await saveSettings({ readingAppearance: { ...first.readingAppearance, pinyinSize: 80 } });
  expect((await getSettings()).readingAppearance).toMatchObject({ pinyinSize: 80, captionHanViet: true });
  expect(env.store.mbt_settings_v1).toMatchObject({ hidePinyinThreshold: 300 });
});

it('preserves a Hán Việt-only HSK limit and visible native CC on upgrade', async () => {
  setupSettingsHarness({ initialSettings: {
    hideNativeCaptions: false, hidePinyinThreshold: 150,
    readingAppearance: { hsk: 4, filterHanViet: true, filterPinyin: false }
  } });
  const { getSettings } = await import('../src/shared/storage');
  expect(await getSettings()).toMatchObject({
    youtube: { hideNative: false },
    readingAppearance: { rankLimit: 1200, filterHanViet: true }
  });
});

it('exposes shared reading presets and independent view switches', async () => {
  vi.useFakeTimers();
  const env = setupSettingsHarness({
    initialSettings: { readingAppearance: { pinyinSize: 84, hanVietSize: 95 } }
  });
  env.store.mbt_shared_readings_v21 = true;
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelectorAll('#tab-settings > details[open]')).toHaveLength(3);
  expect(document.querySelectorAll('#shared-settings .font-levels')).toHaveLength(2);
  const preview = document.querySelectorAll<HTMLElement>('#appearance-preview span');
  expect(preview[0].style.fontSize).toBe('84%');
  expect(preview[1].style.fontSize).toBe('95%');
  document.querySelectorAll<HTMLButtonElement>('#font-levels-hanViet button')[2].click();
  await vi.advanceTimersByTimeAsync(0);
  document.querySelector<HTMLButtonElement>('[data-view="panel"]')!.click();
  document.getElementById('view-hv')!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(env.store.mbt_settings_v1).toMatchObject({
    readingAppearance: { translateHanViet: true, captionHanViet: false, pinyinSize: 84, hanVietSize: 85 }
  });
});
it('migrates a masked key once and keeps it saved after a failed test', async () => {
  vi.useFakeTimers();
  const env = setupSettingsHarness({
    initialSettings: { geminiApiKey: 'sentinel', groqApiKey: 'groq-secret', uiLocale: 'en' },
    onRuntimeMessage: msg => msg.type === 'TEST_GEMINI_KEY'
      ? { ok: false, error: 'HTTP 503', latencyMs: 25 } : undefined
  });
  const open = async () => {
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);
  };
  await open();
  expect(document.querySelector<HTMLInputElement>('#inp-api-key')!.value).toBe('');
  expect(document.querySelector<HTMLInputElement>('#inp-groq-api-key')!.value).toBe('');
  document.querySelector<HTMLButtonElement>('#key-list button')!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector('#key-list')!.textContent).toMatch(/Saved.*503/);
  expect(JSON.stringify(env.sendMessage.mock.calls)).not.toContain('sentinel');
  vi.resetModules();
  await open();
  expect(document.querySelectorAll('#key-list > div')).toHaveLength(1);
  expect(document.querySelector('#key-list')!.textContent).toContain('Saved');
  expect(document.body.innerHTML).not.toContain('sentinel');
});

it('rejects unsupported models before testing and never discovers replacements', async () => {
  const { testGeminiApiKey } = await import('../src/background/gemini');
  const request = vi.fn(async () => new Response('sentinel', { status: 503 }));
  vi.stubGlobal('fetch', request);
  await expect(testGeminiApiKey('sentinel', 'other')).rejects.toThrow(/Unsupported/);
  expect(request).not.toHaveBeenCalled();
  await expect(testGeminiApiKey('sentinel')).rejects.toThrow(/503.*retry/i);
  expect(request).toHaveBeenCalledTimes(1);
});

it('persists named key order and tests only enabled credentials on Test All', async () => {
  vi.useFakeTimers();
  const env = setupSettingsHarness({ initialSettings: { geminiApiKey: 'first', uiLocale: 'en' } });
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);
  const click = async (label: string) => {
    const buttons = document.querySelectorAll<HTMLButtonElement>('#key-list button');
    Array.from(buttons).find(btn => btn.textContent === label && !btn.disabled)!.click();
    await vi.advanceTimersByTimeAsync(0);
  };
  document.querySelector<HTMLInputElement>('#inp-api-key')!.value = 'second';
  document.getElementById('btn-save-key')!.click();
  await vi.advanceTimersByTimeAsync(0);
  await click('↑');
  const name = document.querySelector<HTMLInputElement>('#key-list input')!;
  name.value = 'Work';
  name.dispatchEvent(new Event('change'));
  await vi.advanceTimersByTimeAsync(0);
  await click('Disable');
  expect(env.store.mbt_settings_v1).toMatchObject({
    geminiApiKey: 'first',
    geminiKeys: [{ name: 'Work', enabled: false, apiKey: 'second' }, { apiKey: 'first' }]
  });
  document.getElementById('btn-test-key')!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(env.sendMessage.mock.calls.filter(([msg]) => msg.type === 'TEST_GEMINI_KEY'))
    .toEqual([[expect.objectContaining({ keyId: 'legacy' })]]);
  await click('Remove');
  await click('Remove');
  expect(env.store.mbt_settings_v1).toMatchObject({ geminiApiKey: '', geminiKeys: [] });
});

it('finds keyboard preferences by unaccented Vietnamese and restores collapsed groups', async () => {
  vi.useFakeTimers();
  setupSettingsHarness();
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);
  const search = document.querySelector<HTMLInputElement>('#settings-search')!;
  const group = document.querySelector<HTMLDetailsElement>('#sentence-shortcut')!.closest('details')!;
  group.open = false;
  search.value = 'phim tat';
  search.dispatchEvent(new Event('input'));
  expect(group.open).toBe(true);
  expect(document.querySelectorAll('#tab-settings > details:not([hidden])')).toHaveLength(1);
  search.value = '';
  search.dispatchEvent(new Event('input'));
  expect(group.open).toBe(false);
});

it('resets card dimensions without resetting reading filters, credentials or privacy', async () => {
  vi.useFakeTimers();
  const protectedSettings = {
    groqApiKey: 'private', readingAppearance: { hsk: 4 }, pageTranslationMode: 'local_only'
  };
  const env = setupSettingsHarness({ initialSettings: { ...protectedSettings, cardWidth: 600 } });
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);
  document.getElementById('reset-card')!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(env.store.mbt_settings_v1).toMatchObject({ ...protectedSettings, cardWidth: 390 });
});

const upgradeCases = [
  { name: 'missing fields', stored: {}, rank: 0, py: true, hv: false },
  { name: 'defaults', stored: DEFAULT_SETTINGS, rank: 0, py: true, hv: false },
  ...[false, true].flatMap(py => [false, true].map(hv => ({
    name: `Pinyin ${py}, Hán Việt ${hv}`,
    stored: { showPinyin: py, hidePinyinThreshold: 0, zhFontSize: 24, pinyinFontSize: 12,
      readingAppearance: { captionHanViet: hv, filterPinyin: py, filterHanViet: hv, hsk: 3 } },
    rank: py || hv ? 600 : 0, py, hv
  })))
];

it.each(upgradeCases)('upgrades $name once across restarts', async ({stored, rank, py, hv}) => {
  const { store } = setupSettingsHarness();
  store.mbt_settings_v1 = structuredClone(stored);
  const storage = await import('../src/shared/storage');
  const first = await storage.getSettings();
  expect(first).toMatchObject({ youtube: { pinyin: py, hanViet: hv }, readingAppearance: { rankLimit: rank } });
  await storage.saveSettings({ readingAppearance: { ...first.readingAppearance, pinyinSize: 83 } });
  vi.resetModules();
  const restarted = await import('../src/shared/storage');
  expect((await restarted.getSettings()).readingAppearance).toMatchObject({ pinyinSize: 83, rankLimit: rank });
});

it('offers zh-CN alongside zh-TW in source selector and auto-swaps identical non-auto pairs across Settings and Live Captions', async () => {
  vi.useFakeTimers();
  const env = setupSettingsHarness({
    initialSettings: {
      uiLocale: 'en',
      sourceLang: 'zh-TW',
      targetLang: 'en'
    }
  });
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);

  const srcSel = document.getElementById('sel-source-lang') as HTMLSelectElement;
  const tgtSel = document.getElementById('sel-target-lang') as HTMLSelectElement;
  const langPairPill = document.getElementById('lbl-lang-pair')!;

  const sourceCodes = Array.from(srcSel.options).map((opt) => opt.value);
  expect(sourceCodes).toContain('zh-TW');
  expect(sourceCodes).toContain('zh-CN');

  // Selecting zh-CN updates Settings and Live Captions status pill.
  srcSel.value = 'zh-CN';
  srcSel.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(env.store.mbt_settings_v1).toMatchObject({ sourceLang: 'zh-CN', targetLang: 'en' });
  expect(langPairPill.textContent).toContain('Simplified Chinese');
  expect(langPairPill.textContent).toContain('English');

  // Selecting source equal to target (en === en) auto-swaps to en -> zh-CN.
  srcSel.value = 'en';
  srcSel.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(srcSel.value).toBe('en');
  expect(tgtSel.value).toBe('zh-CN');
  expect(env.store.mbt_settings_v1).toMatchObject({ sourceLang: 'en', targetLang: 'zh-CN' });
  expect(langPairPill.textContent).toBe('English → Simplified Chinese');

  // Selecting target equal to source (en === en) auto-swaps to zh-CN -> en.
  tgtSel.value = 'en';
  tgtSel.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(srcSel.value).toBe('zh-CN');
  expect(tgtSel.value).toBe('en');
  expect(env.store.mbt_settings_v1).toMatchObject({ sourceLang: 'zh-CN', targetLang: 'en' });
  expect(langPairPill.textContent).toBe('Simplified Chinese (简体) → English');
});

it('starts a non-vi fresh install in English with Hán Việt off across all views while keeping toggles accessible', async () => {
  vi.useFakeTimers();
  const env = setupSettingsHarness();
  delete env.store.mbt_settings_v1;
  delete env.store.mbt_gemma4_clean_v10;
  delete env.store.mbt_overlay_size_v2;
  Object.assign(chrome, { i18n: { getUILanguage: () => 'en-US' } });

  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);

  expect(document.getElementById('top-tab-translate')?.textContent?.trim()).toBe('Translate');
  expect((document.getElementById('sel-target-lang') as HTMLSelectElement).value).toBe('en');

  const hvToggle = document.getElementById('view-hv') as HTMLInputElement;
  for (const view of ['card', 'panel', 'meet', 'youtube']) {
    document.querySelector<HTMLButtonElement>(`.reading-tabs button[data-view="${view}"]`)!.click();
    expect(hvToggle.checked, `${view} Hán Việt should default off`).toBe(false);
    expect(hvToggle.disabled, `${view} Hán Việt toggle should remain accessible`).toBe(false);
  }

  // User can still opt back into Hán Việt on card view.
  document.querySelector<HTMLButtonElement>('.reading-tabs button[data-view="card"]')!.click();
  hvToggle.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(env.store.mbt_settings_v1).toMatchObject({ cardHanViet: true });
});

it('renders Traditional Chinese preview for zh-TW, avoids Vietnamese gloss leak on non-vi targets, and sets lang on Side Panel captions', async () => {
  vi.useFakeTimers();
  setupSettingsHarness({
    initialSettings: {
      uiLocale: 'en',
      sourceLang: 'en',
      targetLang: 'zh-TW',
      showInlineGloss: true,
      showSentenceTranslation: true,
      hidePinyinThreshold: 0,
      clauseGapPx: 28
    },
    onRuntimeMessage: (msg) => {
      if (msg.type === 'GET_SESSION_STATE') {
        return {
          ok: true,
          session: {
            id: 's-1',
            meetingCode: 'meet-1',
            title: 'Sync',
            startedAt: 1000,
            updatedAt: 2000,
            segments: [
              {
                id: 'seg-1',
                meetingCode: 'meet-1',
                speaker: 'Host',
                sourceText: 'Hello team.',
                translatedText: '大家好，我們開始。',
                isFinal: true,
                status: 'done',
                timestamp: 1500
              }
            ]
          },
          archive: []
        };
      }
      return undefined;
    }
  });

  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);

  const previewTarget = document.querySelector<HTMLElement>('#live-preview-box .pv-vi')!;
  expect(previewTarget.textContent).toBe('它有睡眠呼吸中止症，因此會比較缺氧。');
  expect(previewTarget.getAttribute('lang')).toBe('zh-Hant');
  expect(previewTarget.querySelectorAll('.pv-clause-sep')).toHaveLength(0);

  const segVi = document.querySelector<HTMLElement>('.seg-vi')!;
  expect(segVi.getAttribute('lang')).toBe('zh-Hant');

  // Switch to zh-TW -> ja and ensure preview Inline Gloss never leaks Vietnamese.
  const srcSel = document.getElementById('sel-source-lang') as HTMLSelectElement;
  const tgtSel = document.getElementById('sel-target-lang') as HTMLSelectElement;
  srcSel.value = 'zh-TW';
  srcSel.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(0);
  tgtSel.value = 'ja';
  tgtSel.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(0);

  const glossTexts = Array.from(document.querySelectorAll<HTMLElement>('#live-preview-box .pv-gloss')).map(
    (el) => el.textContent ?? ''
  );
  expect(glossTexts.length).toBeGreaterThan(0);
  expect(glossTexts.join(' ')).not.toMatch(/hô hấp|ngưng thở|khá là|thiếu oxy/);
  expect(document.querySelector<HTMLElement>('#live-preview-box .pv-vi')?.getAttribute('lang')).toBe(
    'ja'
  );
});

it('localizes API Key Pool controls/badges, appearance preview, static HTML aria/title attrs, and neutral copy across live uiLocale toggles', async () => {
  vi.useFakeTimers();
  let listener!: (msg: RuntimeMessage) => void;
  const env = setupSettingsHarness({
    initialSettings: {
      uiLocale: 'en',
      sourceLang: 'en',
      targetLang: 'zh-TW',
      groqApiKey: 'gsk-secret',
      geminiKeys: [
        { id: 'k1', name: 'Primary', apiKey: 'AIza-1', enabled: true },
        { id: 'k2', name: 'Backup', apiKey: 'AIza-2', enabled: false }
      ]
    }
  });
  (chrome.runtime.onMessage as { addListener: (cb: (msg: RuntimeMessage) => void) => void }).addListener = (cb) => {
    listener = cb;
  };

  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);

  // English initial state
  expect(document.getElementById('btn-save-key')?.textContent).toBe('Add key');
  expect(document.getElementById('btn-test-key')?.textContent).toBe('Test All');
  expect(document.getElementById('remove-groq')?.textContent).toBe('Remove Groq key');
  expect(document.querySelector<HTMLInputElement>('#inp-groq-api-key')?.placeholder).toBe('Saved ••••');
  expect(document.querySelector('#key-list')?.textContent).toContain('Untested');
  expect(document.querySelector('#key-list')?.textContent).toContain('Standby');
  expect(document.querySelector('#key-list')?.textContent).toContain('Disabled');
  expect(document.querySelector('#key-list')?.textContent).toContain('Disable');
  expect(document.querySelector('#key-list')?.textContent).toContain('Enable');
  expect(document.querySelector('#key-list')?.textContent).toContain('Remove');
  expect(document.querySelector<HTMLInputElement>('#key-list input')?.getAttribute('aria-label')).toBe('Key name');

  // Static HTML aria-label / title attributes
  expect(document.querySelector('header.site-bar')?.getAttribute('aria-label')).toBe('Current site');
  expect(document.querySelector('nav.top-tabs')?.getAttribute('aria-label')).toBe('Workspace');
  expect(document.getElementById('btn-ui-lang')?.title).toContain('Interface Language');
  expect(document.getElementById('btn-rename-session')?.title).toBe('Rename session');
  expect(document.getElementById('vocab-import-preview')?.getAttribute('aria-label')).toBe('Import preview');

  // Language-neutral / target-aware copy
  expect(document.querySelector('[data-i18n="lblTranslateOutput"]')?.textContent).not.toMatch(/Vietnamese/i);
  expect(document.querySelector('[data-i18n="lblTranslateSource"]')?.textContent).not.toMatch(/Chinese/i);
  expect(document.querySelector('[data-i18n="translateDownloadDesc"]')?.textContent).not.toMatch(/Vietnamese/i);
  expect(document.querySelector('[data-i18n="cardVietnameseSize"]')?.textContent).not.toMatch(/Vietnamese/i);
  expect(document.querySelector('[data-i18n="secDisplay"]')?.textContent).not.toMatch(/GOOGLE MEET/i);

  // Appearance preview target span matches zh-TW instead of hardcoded Vietnamese
  const previewSpansEn = document.querySelectorAll<HTMLElement>('#appearance-preview span');
  expect(previewSpansEn[2].textContent).toBe('學習');
  expect(previewSpansEn[2].getAttribute('lang')).toBe('zh-Hant');

  // Cycle en -> zh-TW -> vi via button
  document.getElementById('btn-ui-lang')!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(env.store.mbt_settings_v1).toMatchObject({ uiLocale: 'zh-TW' });
  document.getElementById('btn-ui-lang')!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(env.store.mbt_settings_v1).toMatchObject({ uiLocale: 'vi' });

  expect(document.getElementById('btn-save-key')?.textContent).toBe('Thêm key');
  expect(document.getElementById('btn-test-key')?.textContent).toBe('Test tất cả');
  expect(document.getElementById('remove-groq')?.textContent).toBe('Xoá Groq key');
  expect(document.querySelector<HTMLInputElement>('#inp-groq-api-key')?.placeholder).toBe('Đã lưu ••••');
  expect(document.querySelector('#key-list')?.textContent).toContain('Chưa test');
  expect(document.querySelector('#key-list')?.textContent).toContain('Chờ');
  expect(document.querySelector('#key-list')?.textContent).toContain('Đã tắt');
  expect(document.querySelector('#key-list')?.textContent).toContain('Tắt');
  expect(document.querySelector('#key-list')?.textContent).toContain('Bật');
  expect(document.querySelector('#key-list')?.textContent).toContain('Xoá');
  expect(document.querySelector<HTMLInputElement>('#key-list input')?.getAttribute('aria-label')).toBe('Tên key');

  // Activity badge updates in Vietnamese
  listener?.({ type: 'AI_KEY_STATUS', keyId: 'k1', model: 'gemma-4-31b-it', status: 429, until: Date.now() + 60_000 });
  expect(document.querySelector('#key-list [data-key-id="k1"]')?.textContent).toContain('hết hạn mức');

  // Static HTML aria-label / title attributes in Vietnamese
  expect(document.querySelector('header.site-bar')?.getAttribute('aria-label')).toBe('Trang web hiện tại');
  expect(document.querySelector('nav.top-tabs')?.getAttribute('aria-label')).toBe('Không gian làm việc');
  expect(document.getElementById('btn-rename-session')?.title).toBe('Đổi tên phiên họp');
  expect(document.getElementById('vocab-import-preview')?.getAttribute('aria-label')).toBe('Xem trước nhập dữ liệu');
  expect(document.getElementById('btn-translate-swap-langs')?.getAttribute('aria-label')).toBe('Hoán đổi ngôn ngữ');

  // Appearance preview target span updates for targetLang: vi & en
  const tgtSel = document.getElementById('sel-target-lang') as HTMLSelectElement;
  tgtSel.value = 'vi';
  tgtSel.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelectorAll<HTMLElement>('#appearance-preview span')[2].textContent).toBe('Việc học');
  expect(document.querySelectorAll<HTMLElement>('#appearance-preview span')[2].getAttribute('lang')).toBe('vi');

  expect(document.querySelector('[data-i18n="lblTranslateOutput"]')?.textContent).not.toMatch(/tiếng Việt/i);
  expect(document.querySelector('[data-i18n="cardVietnameseSize"]')?.textContent).not.toMatch(/Tiếng Việt/i);
  expect(document.querySelector('[data-i18n="secDisplay"]')?.textContent).not.toMatch(/GOOGLE MEET/i);

  // Check custom preset option localized
  expect(document.querySelector('#sel-hide-pinyin-preset option[value="custom"]')?.textContent).toBe('Tuỳ chỉnh');
});

