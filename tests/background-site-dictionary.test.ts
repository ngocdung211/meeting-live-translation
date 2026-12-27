import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  getReadingModeForHost,
  isHostBlacklisted,
  normalizeSiteHostname
} from '../src/shared/types';
import { getSettings, setSiteBlacklist, setSiteReadingMode } from '../src/shared/storage';

function stubChromeStorage(initial: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { mbt_gemma4_clean_v10: true, ...initial };
  const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void> = [];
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
          for (const cb of listeners) cb(changes, 'local');
        },
        remove: async (key: string) => {
          delete store[key];
        }
      },
      onChanged: { addListener: (cb: (typeof listeners)[number]) => listeners.push(cb) }
    }
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('Site hostname normalization, Reading Mode & Site Blacklist storage', () => {
  it('normalizes HTTP(S) URLs and bare hostnames while rejecting browser-protected URLs', () => {
    expect(normalizeSiteHostname('https://ZH.Wikipedia.org/wiki/台灣')).toBe('zh.wikipedia.org');
    expect(normalizeSiteHostname('http://news.pts.org.tw:8080/article/1')).toBe('news.pts.org.tw');
    expect(normalizeSiteHostname('Example.COM.')).toBe('example.com');
    expect(normalizeSiteHostname('chrome://extensions')).toBeNull();
    expect(normalizeSiteHostname('chrome-extension://abcdef/sidepanel.html')).toBeNull();
    expect(normalizeSiteHostname('about:blank')).toBeNull();
    expect(normalizeSiteHostname('file:///Users/test/doc.html')).toBeNull();
    expect(normalizeSiteHostname('')).toBeNull();
  });

  it('matches both exact hostnames and subdomains in isHostBlacklisted and getReadingModeForHost', () => {
    const settings = {
      siteBlacklist: ['wikipedia.org', 'https://news.pts.org.tw:8080/article/1'],
      siteReadingModes: { 'zh.wikipedia.org': 'pinyin' as const }
    };
    expect(isHostBlacklisted(settings, 'wikipedia.org')).toBe(true);
    expect(isHostBlacklisted(settings, 'zh.wikipedia.org')).toBe(true);
    expect(isHostBlacklisted(settings, 'news.pts.org.tw')).toBe(true);
    expect(isHostBlacklisted(settings, 'evil-wikipedia.org')).toBe(false);
    expect(getReadingModeForHost(settings, 'zh.wikipedia.org')).toBe('off');
  });

  it('persists per-site Reading Mode and Site Blacklist and disables Reading Mode when blacklisted', async () => {
    stubChromeStorage();

    await setSiteReadingMode('https://zh.wikipedia.org/wiki/Test', 'pinyin');
    let settings = await getSettings();
    expect(getReadingModeForHost(settings, 'zh.wikipedia.org')).toBe('pinyin');
    expect(isHostBlacklisted(settings, 'zh.wikipedia.org')).toBe(false);

    await setSiteReadingMode('zh.wikipedia.org', 'han_viet');
    settings = await getSettings();
    expect(getReadingModeForHost(settings, 'zh.wikipedia.org')).toBe('han_viet');

    await setSiteBlacklist('zh.wikipedia.org', true);
    settings = await getSettings();
    expect(isHostBlacklisted(settings, 'zh.wikipedia.org')).toBe(true);
    expect(getReadingModeForHost(settings, 'zh.wikipedia.org')).toBe('off');

    await setSiteBlacklist('zh.wikipedia.org', false);
    settings = await getSettings();
    expect(isHostBlacklisted(settings, 'zh.wikipedia.org')).toBe(false);
    expect(getReadingModeForHost(settings, 'zh.wikipedia.org')).toBe('han_viet');

    await setSiteReadingMode('zh.wikipedia.org', 'off');
    settings = await getSettings();
    expect(getReadingModeForHost(settings, 'zh.wikipedia.org')).toBe('off');
    expect(settings.siteReadingModes['zh.wikipedia.org']).toBeUndefined();
  });
});

describe('Background Current Site handlers', () => {
  async function startBackgroundWorker(
    tabs: Array<{ id: number; url: string; active?: boolean }>,
    initialStore: Record<string, unknown> = {}
  ) {
    vi.resetModules();
    const store: Record<string, unknown> = { mbt_gemma4_clean_v10: true, ...initialStore };
    const tabMessages: Array<{ tabId: number; message: unknown }> = [];
    const runtimeMessages: unknown[] = [];
    const storageChangeListeners: Array<
      (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
    > = [];
    let onMessage!: (message: unknown, sender: object, reply: (res: unknown) => void) => void;

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          setAccessLevel: vi.fn(async () => {}),
          get: async (keys: string | string[]) =>
            Object.fromEntries([keys].flat().map((k) => [k, structuredClone(store[k])])),
          set: async (fields: Record<string, unknown>) => {
            Object.assign(store, structuredClone(fields));
          },
          remove: async (key: string) => {
            delete store[key];
          }
        },
        onChanged: {
          addListener: (cb: (typeof storageChangeListeners)[number]) => storageChangeListeners.push(cb)
        }
      },
      sidePanel: {
        setPanelBehavior: async () => {},
        open: vi.fn(async () => {})
      },
      tabs: {
        query: vi.fn(async (queryInfo: { active?: boolean }) =>
          queryInfo.active ? tabs.filter((t) => t.active) : tabs
        ),
        sendMessage: vi.fn(async (tabId: number, message: unknown) => {
          tabMessages.push({ tabId, message });
        })
      },
      runtime: {
        getURL: (p: string) => 'chrome-extension://test/' + p,
        onMessage: {
          addListener: (fn: typeof onMessage) => {
            onMessage = fn;
          }
        },
        sendMessage: vi.fn(async (message: unknown) => {
          runtimeMessages.push(message);
        })
      }
    });

    await import('../src/background/index');
    const send = (message: unknown, sender: object = {}) =>
      new Promise<Record<string, unknown>>((resolve) =>
        onMessage(message, sender, (res) => resolve(res as Record<string, unknown>))
      );
    return { send, store, tabMessages, runtimeMessages, storageChangeListeners };
  }

  it('isolates credentials across content startup and live updates', async () => {
    const tabs = ['meet.google.com', 'www.youtube.com', 'notebooklm.google.com', 'example.org']
      .map((host, id) => ({ id: id + 1, url: 'https://' + host + '/' }));
    const settings = { geminiApiKey: 'SECRET', groqApiKey: 'SECRET', futureKey: 'SECRET', overlayHeight: 300 };
    const worker = await startBackgroundWorker(tabs, { mbt_settings_v1: settings });
    expect(chrome.storage.local.setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' });
    for (const tab of tabs.slice(0, 2)) {
      const response = await worker.send({ type: 'GET_CAPTION_SETTINGS' }, tab);
      expect(response.settings).toMatchObject({ overlayHeight: 300 });
      expect(JSON.stringify(response)).not.toContain('SECRET');
    }
    const notebook = await worker.send({ type: 'GET_NOTEBOOK_STATE' }, tabs[2]);
    expect(notebook.ok).toBe(true);
    expect(JSON.stringify(notebook)).not.toContain('SECRET');
    worker.storageChangeListeners.forEach(cb => cb({ mbt_settings_v1: { newValue: settings } }, 'local'));
    await vi.waitFor(() => expect(worker.tabMessages.filter(t =>
      (t.message as any).type === 'CAPTION_SETTINGS_UPDATED')).toHaveLength(2));
    expect(JSON.stringify([worker.tabMessages, worker.runtimeMessages])).not.toContain('SECRET');
  });

  it('limits overlay and notebook writes by sender and field', async () => {
    const worker = await startBackgroundWorker([], { mbt_settings_v1: { geminiApiKey: 'SECRET' } });
    const overlay = { type: 'UPDATE_CONTENT_SETTINGS', patch: { overlayWidth: 450, geminiApiKey: 'bad' } };
    expect((await worker.send(overlay, { url: 'https://example.org/' })).ok).toBe(false);
    expect((await worker.send(overlay, { url: 'https://meet.google.com/' })).ok).toBe(true);
    const notebook = { type: 'UPDATE_CONTENT_SETTINGS', patch: {
      exportIncludeTranslation: false, overlayWidth: 10,
      savedNotebooks: [{ id: 'abc', title: 'Course', url: 'https://notebooklm.google.com/notebook/abc' }]
    } };
    expect((await worker.send(notebook, { url: 'https://notebooklm.google.com/' })).ok).toBe(true);
    expect(worker.store.mbt_settings_v1).toMatchObject({
      overlayWidth: 450, geminiApiKey: 'SECRET', exportIncludeTranslation: false,
      savedNotebooks: notebook.patch.savedNotebooks
    });
  });

  it('serves sanitized WebLearningPublicSettings via GET_WEB_LEARNING_SETTINGS and broadcasts updates without API keys', async () => {
    const tabs = [
      { id: 10, url: 'https://zh.wikipedia.org/wiki/台灣', active: true },
      { id: 11, url: 'chrome://extensions', active: false }
    ];
    const worker = await startBackgroundWorker(tabs, {
      mbt_settings_v1: {
        uiLocale: 'en',
        geminiApiKey: 'AIzaSecretTopSecret',
        groqApiKey: 'gsk_SecretTopSecret',
        webLearningEnabled: true,
        webHoverLookupEnabled: false,
        siteBlacklist: ['example.com']
      }
    });

    const res = await worker.send({ type: 'GET_WEB_LEARNING_SETTINGS' });
    expect(res.ok).toBe(true);
    expect(res.settings).toMatchObject({
      uiLocale: 'en',
      webLearningEnabled: true,
      webHoverLookupEnabled: false,
      siteBlacklist: ['example.com']
    });
    expect(res.settings).not.toHaveProperty('geminiApiKey');
    expect(res.settings).not.toHaveProperty('groqApiKey');
    expect(JSON.stringify(res)).not.toContain('AIzaSecretTopSecret');
    expect(JSON.stringify(res)).not.toContain('gsk_SecretTopSecret');

    worker.tabMessages.length = 0;
    const updatedSettings = {
      ...(worker.store.mbt_settings_v1 as Record<string, unknown>),
      webHoverLookupEnabled: true,
      geminiApiKey: 'AIzaUpdatedSecret',
      groqApiKey: 'gsk_UpdatedSecret'
    };
    worker.store.mbt_settings_v1 = updatedSettings;
    worker.storageChangeListeners.forEach((cb) =>
      cb({ mbt_settings_v1: { newValue: updatedSettings } }, 'local')
    );
    await new Promise((r) => setTimeout(r, 0));

    expect(worker.tabMessages).toEqual([
      {
        tabId: 10,
        message: {
          type: 'WEB_LEARNING_SETTINGS_UPDATED',
          settings: expect.objectContaining({
            uiLocale: 'en',
            webHoverLookupEnabled: true
          })
        }
      }
    ]);
    expect(JSON.stringify(worker.tabMessages)).not.toContain('AIzaUpdatedSecret');
    expect(JSON.stringify(worker.tabMessages)).not.toContain('gsk_UpdatedSecret');
  });

  it('reports active tab site state and broadcasts Reading Mode and Blacklist updates', async () => {
    const tabs = [
      { id: 10, url: 'https://zh.wikipedia.org/wiki/台灣', active: true },
      { id: 11, url: 'https://zh.wikipedia.org/wiki/台北', active: false },
      { id: 12, url: 'https://example.com/', active: false }
    ];
    const worker = await startBackgroundWorker(tabs);

    expect(await worker.send({ type: 'GET_ACTIVE_SITE_STATE' })).toEqual({
      ok: true,
      hostname: 'zh.wikipedia.org',
      url: 'https://zh.wikipedia.org/wiki/台灣',
      supported: true,
      tabId: 10,
      hasSiteAccess: true,
      readingMode: 'off',
      blacklisted: false
    });

    expect(
      await worker.send({ type: 'SET_SITE_READING_MODE', hostname: 'zh.wikipedia.org', mode: 'pinyin' })
    ).toEqual({
      ok: true,
      hostname: 'zh.wikipedia.org',
      readingMode: 'pinyin',
      blacklisted: false
    });

    expect(worker.tabMessages).toEqual([
      {
        tabId: 10,
        message: {
          type: 'SITE_STATE_UPDATED',
          hostname: 'zh.wikipedia.org',
          readingMode: 'pinyin',
          blacklisted: false
        }
      },
      {
        tabId: 11,
        message: {
          type: 'SITE_STATE_UPDATED',
          hostname: 'zh.wikipedia.org',
          readingMode: 'pinyin',
          blacklisted: false
        }
      }
    ]);

    worker.tabMessages.length = 0;
    expect(
      await worker.send({ type: 'SET_SITE_BLACKLIST', hostname: 'zh.wikipedia.org', blacklisted: true })
    ).toEqual({
      ok: true,
      hostname: 'zh.wikipedia.org',
      readingMode: 'off',
      blacklisted: true
    });

    expect(worker.tabMessages).toEqual([
      {
        tabId: 10,
        message: {
          type: 'SITE_STATE_UPDATED',
          hostname: 'zh.wikipedia.org',
          readingMode: 'off',
          blacklisted: true
        }
      },
      {
        tabId: 11,
        message: {
          type: 'SITE_STATE_UPDATED',
          hostname: 'zh.wikipedia.org',
          readingMode: 'off',
          blacklisted: true
        }
      }
    ]);

    // Unsupported chrome:// active tab
    tabs[0] = { id: 10, url: 'chrome://extensions', active: true };
    expect(await worker.send({ type: 'GET_ACTIVE_SITE_STATE' })).toEqual({
      ok: true,
      hostname: null,
      url: 'chrome://extensions',
      supported: false,
      tabId: 10,
      hasSiteAccess: false,
      readingMode: 'off',
      blacklisted: false
    });
  });

  it('resolves LOOKUP_DICTIONARY_DETAILS offline with zero network calls and handles OPEN_DICTIONARY_DETAILS', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('dictionary/entries.json.gz')) {
        return new Response(readFileSync('public/dictionary/entries.json.gz'));
      }
      throw new Error(`Unexpected network call to ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const tabs = [{ id: 22, url: 'https://news.pts.org.tw/article/1', active: true }];
    const worker = await startBackgroundWorker(tabs);

    // 1. Compound word lookup (both scripts, Hán Việt, CharacterEntry[] breakdown, COW synonyms)
    const qianli = await worker.send({ type: 'LOOKUP_DICTIONARY_DETAILS', query: '  潜力  ' });
    expect(qianli.ok).toBe(true);
    expect(qianli.entry).toMatchObject({
      word: '潜力',
      traditional: '潛力',
      simplified: '潜力',
      synonyms: expect.arrayContaining([
        expect.objectContaining({ source: 'cow' })
      ])
    });
    expect((qianli.characters as Array<{ character: string }>).map((c) => c.character)).toEqual([
      '潜',
      '力'
    ]);

    // 1b. Attested Tatoeba + editorial examples resolve offline with zero network calls
    const xuexi = await worker.send({ type: 'LOOKUP_DICTIONARY_DETAILS', query: '學習' });
    expect(xuexi.ok).toBe(true);
    expect(xuexi.entry).toMatchObject({
      examples: expect.arrayContaining([
        expect.objectContaining({ source: 'tatoeba', pinyin: expect.any(String) }),
        expect.objectContaining({ source: 'editorial', pinyin: expect.any(String) })
      ]),
      synonyms: expect.arrayContaining([
        expect.objectContaining({ source: 'cow' })
      ])
    });

    // 2. CC-CEDICT-only word must NOT trigger machine translation automatically (zero network calls)
    const erxian = await worker.send({ type: 'LOOKUP_DICTIONARY_DETAILS', query: '二線' });
    expect(erxian.ok).toBe(true);
    expect((erxian.entry as { readings: Array<{ source: string }> }).readings[0].source).toBe('cedict');
    expect(fetchMock).toHaveBeenCalledTimes(1); // Only the local entries.json.gz load!

    // 3. Single rare Unihan character not in word entries still returns CharacterEntry
    const rare = await worker.send({ type: 'LOOKUP_DICTIONARY_DETAILS', query: '㑸' });
    expect(rare.ok).toBe(true);
    expect(rare.entry).toBeUndefined();
    expect(rare.characters).toMatchObject([
      {
        character: '㑸',
        strokeCount: 12,
        knownFields: { readings: true, hanViet: false, radical: true, strokeCount: true }
      }
    ]);

    // 4. Multi-char phrase not in word list returns constituent characters and sub-word suggestions
    const phrase = await worker.send({ type: 'LOOKUP_DICTIONARY_DETAILS', query: '台灣銀行' });
    expect(phrase.ok).toBe(true);
    expect((phrase.characters as Array<{ character: string }>).map((c) => c.character)).toEqual([
      '台',
      '灣',
      '銀',
      '行'
    ]);
    expect(phrase.suggestions).toEqual(expect.arrayContaining(['銀行']));

    // 5. OPEN_DICTIONARY_DETAILS opens Side Panel, persists pending details, and broadcasts live message
    const openRes = await worker.send(
      { type: 'OPEN_DICTIONARY_DETAILS', word: '潛力', entry: qianli.entry, pinyin: 'qián lì' },
      { tab: { id: 22 } }
    );
    expect(openRes).toEqual({ ok: true });
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: 22 });
    expect(worker.store.mbt_pending_dict_details_v1).toMatchObject({
      word: '潛力',
      pinyin: 'qián lì'
    });
    expect(worker.runtimeMessages).toContainEqual(
      expect.objectContaining({
        type: 'DICTIONARY_DETAILS_REQUESTED',
        details: expect.objectContaining({
          word: '潛力',
          pinyin: 'qián lì'
        })
      })
    );
  });
});
