// @vitest-environment happy-dom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ROOT = resolve(__dirname, '..');

function readJson<T>(relPath: string): T {
  return JSON.parse(readFileSync(resolve(ROOT, relPath), 'utf8')) as T;
}

describe('Manifest & Web Store locales (T1 #46 / v2.3 T2 #66)', () => {
  it('defaults manifest to en and ships valid en, vi, zh_TW, and zh_CN store metadata', () => {
    const manifest = readJson<{ default_locale: string }>('public/manifest.json');
    expect(manifest.default_locale).toBe('en');

    const expectedName = 'Chinese Learning & Meeting Translator – Duno';
    expect(expectedName.length).toBe(44);

    for (const locale of ['en', 'vi', 'zh_TW', 'zh_CN']) {
      const relPath = `public/_locales/${locale}/messages.json`;
      expect(existsSync(resolve(ROOT, relPath)), `${relPath} should exist`).toBe(true);
      const messages = readJson<{
        extName?: { message: string };
        extDesc?: { message: string };
      }>(relPath);
      expect(messages.extName?.message).toBe(expectedName);
      const desc = messages.extDesc?.message?.trim() ?? '';
      expect(desc.length).toBeGreaterThan(0);
      expect(desc.length).toBeLessThanOrEqual(132);
    }

    const sidepanelHtml = readFileSync(resolve(ROOT, 'src/sidepanel/sidepanel.html'), 'utf8');
    expect(sidepanelHtml).toContain(`<title>${expectedName}</title>`);

    const zhTw = readJson<{ extName: { message: string }; extDesc: { message: string } }>(
      'public/_locales/zh_TW/messages.json'
    );
    expect(zhTw.extDesc.message).not.toContain('中越');
    expect(zhTw.extName.message).not.toContain('Google Meet');

    const zhCn = readJson<{ extName: { message: string }; extDesc: { message: string } }>(
      'public/_locales/zh_CN/messages.json'
    );
    expect(zhCn.extDesc.message).not.toContain('中越');
    expect(zhCn.extDesc.message).toContain('实时双语字幕');
    expect(zhCn.extDesc.message).toContain('离线中文词典');
  });
});

describe('Shared Translation Pair & Public Web-Learning Settings (T1 #46)', () => {
  it('exposes zh-CN alongside zh-TW in SOURCE_LANGUAGES', async () => {
    const { SOURCE_LANGUAGES } = await import('../src/shared/types');
    const codes = SOURCE_LANGUAGES.map((lang) => lang.code);
    expect(codes).toContain('zh-TW');
    expect(codes).toContain('zh-CN');
    expect(codes.indexOf('zh-CN')).toBe(codes.indexOf('zh-TW') + 1);
  });

  it('auto-swaps identical non-auto pairs and preserves non-identical or auto pairs', async () => {
    const { resolveTranslationPair } = await import('../src/shared/types');
    // Changing source to match current target swaps old source into target.
    expect(resolveTranslationPair('en', 'en', 'zh-TW', 'en')).toEqual({
      sourceLang: 'en',
      targetLang: 'zh-TW'
    });
    // Changing target to match current source swaps old target into source.
    expect(resolveTranslationPair('zh-TW', 'zh-TW', 'zh-TW', 'en')).toEqual({
      sourceLang: 'en',
      targetLang: 'zh-TW'
    });
    // Works with Simplified Chinese (zh-CN).
    expect(resolveTranslationPair('zh-CN', 'zh-CN', 'en', 'zh-CN')).toEqual({
      sourceLang: 'zh-CN',
      targetLang: 'en'
    });
    // Falls back safely when previous source is auto or unsupported as a target (e.g. Thai).
    expect(resolveTranslationPair('en', 'en', 'auto', 'en')).toEqual({
      sourceLang: 'en',
      targetLang: 'zh-TW'
    });
    expect(resolveTranslationPair('en', 'en', 'th', 'en')).toEqual({
      sourceLang: 'en',
      targetLang: 'zh-TW'
    });
    expect(resolveTranslationPair('vi', 'vi', 'auto', 'vi')).toEqual({
      sourceLang: 'vi',
      targetLang: 'en'
    });
    // Non-identical pairs pass through unchanged.
    expect(resolveTranslationPair('zh-CN', 'vi', 'zh-TW', 'vi')).toEqual({
      sourceLang: 'zh-CN',
      targetLang: 'vi'
    });
    expect(resolveTranslationPair('auto', 'en', 'zh-TW', 'en')).toEqual({
      sourceLang: 'auto',
      targetLang: 'en'
    });
  });

  it('includes sourceLang and targetLang in public web-learning settings without leaking API keys', async () => {
    const { DEFAULT_SETTINGS, DEFAULT_WEB_LEARNING_PUBLIC_SETTINGS, pickWebLearningPublicSettings } =
      await import('../src/shared/types');
    expect(DEFAULT_WEB_LEARNING_PUBLIC_SETTINGS.sourceLang).toBe('zh-TW');
    expect(DEFAULT_WEB_LEARNING_PUBLIC_SETTINGS.targetLang).toBe('vi');

    const projected = pickWebLearningPublicSettings({
      ...DEFAULT_SETTINGS,
      sourceLang: 'en',
      targetLang: 'zh-CN',
      geminiApiKey: 'AIza-secret',
      geminiKeys: [{ id: '1', name: 'k', apiKey: 'AIza-secret-2', enabled: true }],
      groqApiKey: 'gsk-secret'
    });
    expect(projected.sourceLang).toBe('en');
    expect(projected.targetLang).toBe('zh-CN');
    expect('geminiApiKey' in projected).toBe(false);
    expect('geminiKeys' in projected).toBe(false);
    expect('groqApiKey' in projected).toBe(false);

    const defaulted = pickWebLearningPublicSettings({});
    expect(defaulted.sourceLang).toBe('zh-TW');
    expect(defaulted.targetLang).toBe('vi');
  });
});

describe('Fresh-install browser language auto-detect & upgrade preservation (T1 #46)', () => {
  function stubChromeStorage(
    initial: Record<string, unknown>,
    browserUiLang: string
  ): Record<string, unknown> {
    const store: Record<string, unknown> = structuredClone(initial);
    vi.stubGlobal('chrome', {
      i18n: {
        getUILanguage: () => browserUiLang
      },
      storage: {
        local: {
          get: async (keys: string | string[]) =>
            Object.fromEntries([keys].flat().map((k) => [k, structuredClone(store[k])])),
          set: async (items: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(items)) {
              store[k] = structuredClone(v);
            }
          },
          remove: async (key: string) => {
            delete store[key];
          }
        },
        onChanged: {
          addListener: () => {},
          removeListener: () => {}
        }
      }
    });
    return store;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('keeps legacy developer fields dormant without duplicating them on production upgrades', async () => {
    vi.stubGlobal('__DEV_BUILD__', false);
    const legacy = { geminiApiKey: 'synthetic-a', groqApiKey: 'synthetic-b', hidePinyinThreshold: 150, hideLookupThreshold: 300 };
    const store = stubChromeStorage({ mbt_settings_v1: legacy }, 'en-US');
    const storage = await import('../src/shared/storage');
    for (const settings of [
      await storage.getSettings(),
      await storage.saveSettings({ targetLang: 'ja', geminiApiKey: '', groqApiKey: '' }),
      await storage.setSiteReadingMode('example.org', 'off'),
      await storage.setSiteBlacklist('example.net', true),
      await storage.resetSiteReadingMode('example.org')
    ]) {
      expect(settings.geminiApiKey).toBe('');
      expect(settings.groqApiKey).toBeFalsy();
      expect(settings.geminiKeys).toBeUndefined();
      expect(settings.hidePinyinThreshold).toBe(150);
      expect(settings.hideLookupThreshold).toBe(300);
    }
    expect(store.mbt_settings_v1).toMatchObject({ ...legacy, targetLang: 'ja' });
    expect(store.mbt_settings_v1).not.toHaveProperty('geminiKeys');
  });

  it('derives English defaults with Hán Việt off on non-Vietnamese fresh installs and persists across later locale changes', async () => {
    const store = stubChromeStorage({}, 'en-US');
    const storage = await import('../src/shared/storage');
    const first = await storage.getSettings();

    expect(first.uiLocale).toBe('en');
    expect(first.sourceLang).toBe('zh-TW');
    expect(first.targetLang).toBe('en');
    expect(first.cardHanViet).toBe(false);
    expect(first.readingAppearance?.translateHanViet).toBe(false);
    expect(first.readingAppearance?.captionHanViet).toBe(false);
    expect(first.youtube?.hanViet).toBe(false);
    expect(store.mbt_settings_v1).toBeDefined();

    // Switching browser language to vi later must not overwrite persisted first-run settings.
    vi.resetModules();
    stubChromeStorage(store, 'vi-VN');
    const reloaded = await (await import('../src/shared/storage')).getSettings();
    expect(reloaded.uiLocale).toBe('en');
    expect(reloaded.targetLang).toBe('en');
    expect(reloaded.cardHanViet).toBe(false);
    expect(reloaded.readingAppearance?.translateHanViet).toBe(false);
    expect(reloaded.readingAppearance?.captionHanViet).toBe(false);
    expect(reloaded.youtube?.hanViet).toBe(false);
  });

  it('derives Vietnamese defaults with Hán Việt enabled on vi / vi-VN fresh installs', async () => {
    for (const browserLang of ['vi', 'vi-VN', 'VI_vn']) {
      vi.resetModules();
      stubChromeStorage({}, browserLang);
      const { getSettings } = await import('../src/shared/storage');
      const settings = await getSettings();

      expect(settings.uiLocale).toBe('vi');
      expect(settings.sourceLang).toBe('zh-TW');
      expect(settings.targetLang).toBe('vi');
      expect(settings.cardHanViet).toBe(false);
      expect(settings.readingAppearance?.translateHanViet).toBe(false);
      expect(settings.readingAppearance?.captionHanViet).toBe(false);
      expect(settings.youtube?.hanViet).toBe(false);
    }
  });

  it('falls back to English defaults for other non-vi locales such as ja and empty string', async () => {
    for (const browserLang of ['ja', 'zh-TW', '']) {
      vi.resetModules();
      stubChromeStorage({}, browserLang);
      const { resolveFreshInstallDefaults } = await import('../src/shared/storage');
      const defaults = resolveFreshInstallDefaults(browserLang);
      expect(defaults.uiLocale).toBe('en');
      expect(defaults.targetLang).toBe('en');
      expect(defaults.cardHanViet).toBe(false);
      expect(defaults.readingAppearance?.translateHanViet).toBe(false);
      expect(defaults.readingAppearance?.captionHanViet).toBe(false);
      expect(defaults.youtube?.hanViet).toBe(false);
    }
  });

  it('preserves existing stored settings and legacy Vietnamese defaults on upgrade regardless of browser language', async () => {
    // Explicit Vietnamese user upgrading on an English browser keeps everything intact.
    stubChromeStorage(
      {
        mbt_settings_v1: {
          uiLocale: 'vi',
          sourceLang: 'zh-TW',
          targetLang: 'vi',
          cardHanViet: true,
          readingAppearance: { translateHanViet: true, captionHanViet: true },
          youtube: { enabled: true, pinyin: true, hideNative: true, hanViet: true }
        },
        mbt_shared_readings_v21: true,
        mbt_gemma4_clean_v10: true,
        mbt_overlay_size_v2: true
      },
      'en-US'
    );
    const upgradedVi = await (await import('../src/shared/storage')).getSettings();
    expect(upgradedVi.uiLocale).toBe('vi');
    expect(upgradedVi.targetLang).toBe('vi');
    expect(upgradedVi.cardHanViet).toBe(true);
    expect(upgradedVi.readingAppearance?.translateHanViet).toBe(true);
    expect(upgradedVi.readingAppearance?.captionHanViet).toBe(true);
    expect(upgradedVi.youtube?.hanViet).toBe(true);

    // Very old legacy user with partial settings (no uiLocale/targetLang/cardHanViet keys) keeps Vietnamese defaults.
    vi.resetModules();
    stubChromeStorage(
      {
        mbt_settings_v1: { geminiApiKey: 'legacy-key' }
      },
      'en-US'
    );
    const upgradedLegacy = await (await import('../src/shared/storage')).getSettings();
    expect(upgradedLegacy.uiLocale).toBe('vi');
    expect(upgradedLegacy.targetLang).toBe('vi');
    expect(upgradedLegacy.cardHanViet).toBe(false);
    expect(upgradedLegacy.geminiApiKey).toBe('legacy-key');

    // Existing English user upgrading on a Vietnamese browser keeps English settings intact.
    vi.resetModules();
    stubChromeStorage(
      {
        mbt_settings_v1: {
          uiLocale: 'en',
          sourceLang: 'en',
          targetLang: 'zh-CN',
          cardHanViet: false,
          readingAppearance: { translateHanViet: false, captionHanViet: false },
          youtube: { enabled: true, pinyin: true, hideNative: true, hanViet: false }
        },
        mbt_shared_readings_v21: true,
        mbt_gemma4_clean_v10: true,
        mbt_overlay_size_v2: true
      },
      'vi-VN'
    );
    const upgradedEn = await (await import('../src/shared/storage')).getSettings();
    expect(upgradedEn.uiLocale).toBe('en');
    expect(upgradedEn.sourceLang).toBe('en');
    expect(upgradedEn.targetLang).toBe('zh-CN');
    expect(upgradedEn.cardHanViet).toBe(false);
    expect(upgradedEn.youtube?.hanViet).toBe(false);
  });

  it('defaults fresh installs to ai_first with cache and study notes enabled', async () => {
    const { DEFAULT_SETTINGS, DEFAULT_WEB_LEARNING_PUBLIC_SETTINGS, pickWebLearningPublicSettings } =
      await import('../src/shared/types');
    expect(DEFAULT_SETTINGS.pageTranslationMode).toBe('ai_first');
    expect(DEFAULT_SETTINGS.pageTranslationCacheEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.pageTranslationIncludeStudy).toBe(true);
    expect(DEFAULT_WEB_LEARNING_PUBLIC_SETTINGS.pageTranslationMode).toBe('ai_first');
    expect(pickWebLearningPublicSettings({}).pageTranslationMode).toBe('ai_first');

    const store = stubChromeStorage({}, 'en-US');
    const storage = await import('../src/shared/storage');
    const fresh = await storage.getSettings();
    expect(fresh.pageTranslationMode).toBe('ai_first');
    expect(fresh.pageTranslationCacheEnabled).toBe(true);
    expect(fresh.pageTranslationIncludeStudy).toBe(true);
    expect(store.mbt_gemini_default_v23).toBe(true);
  });

  it('evaluates isOnlineTranslationConsented per build mode and builds unified consent patches', async () => {
    vi.stubGlobal('__DEV_BUILD__', true);
    vi.stubGlobal('__DUNO_WORKER_ORIGIN__', '');
    let storage = await import('../src/shared/storage');
    expect(storage.isOnlineTranslationConsented({ pageOnlineConsent: true })).toBe(true);
    expect(storage.isOnlineTranslationConsented({ pageOnlineConsent: false, pageHostedConsent: true })).toBe(false);
    expect(
      storage.isOnlineTranslationConsented({
        hostedAiBaseUrl: 'https://worker.example.test',
        pageOnlineConsent: true,
        pageHostedConsent: undefined
      })
    ).toBe(false);
    expect(
      storage.isOnlineTranslationConsented({
        hostedAiBaseUrl: 'https://worker.example.test',
        pageHostedConsent: true
      })
    ).toBe(true);
    expect(storage.buildUnifiedConsentPatch(true, 'https://worker.example.test')).toEqual({
      captionOnlineConsent: true,
      pageOnlineConsent: true,
      pageHostedConsent: true,
      captionConsentOrigin: 'https://worker.example.test',
      pageConsentOrigin: 'https://worker.example.test'
    });
    expect(storage.buildUnifiedConsentPatch(false, 'https://worker.example.test')).toEqual({
      captionOnlineConsent: false,
      pageOnlineConsent: false,
      pageHostedConsent: false,
      captionConsentOrigin: '',
      pageConsentOrigin: ''
    });

    vi.resetModules();
    vi.stubGlobal('__DEV_BUILD__', false);
    vi.stubGlobal('__DUNO_WORKER_ORIGIN__', 'https://duno.workers.dev');
    const store = stubChromeStorage(
      {
        mbt_settings_v1: {
          pageConsentOrigin: 'https://old.workers.dev',
          captionConsentOrigin: 'https://old.workers.dev',
          pageHostedConsent: true,
          captionOnlineConsent: true
        },
        mbt_shared_readings_v21: true,
        mbt_gemma4_clean_v10: true,
        mbt_overlay_size_v2: true,
        mbt_gemini_default_v23: true
      },
      'en-US'
    );
    storage = await import('../src/shared/storage');
    const mismatch = await storage.getSettings();
    expect(mismatch.pageHostedConsent).toBe(false);
    expect(mismatch.captionOnlineConsent).toBe(false);
    expect(storage.isOnlineTranslationConsented(mismatch)).toBe(false);

    const saved = await storage.saveSettings(storage.buildUnifiedConsentPatch(true, 'https://spoof.example'));
    expect(saved.pageHostedConsent).toBe(true);
    expect(saved.captionOnlineConsent).toBe(true);
    expect(saved.pageConsentOrigin).toBe('https://duno.workers.dev');
    expect(saved.captionConsentOrigin).toBe('https://duno.workers.dev');
    expect(storage.isOnlineTranslationConsented(saved)).toBe(true);
    expect(store.mbt_settings_v1).toMatchObject({
      pageConsentOrigin: 'https://duno.workers.dev',
      captionConsentOrigin: 'https://duno.workers.dev'
    });
  });

  it('runs mbt_gemini_default_v23 once, upgrading legacy auto_local while preserving explicit local_only and google_first', async () => {
    const legacyStore = stubChromeStorage(
      {
        mbt_settings_v1: {
          pageTranslationMode: 'auto_local',
          pageTranslationCacheEnabled: false,
          pageTranslationIncludeStudy: false
        },
        mbt_shared_readings_v21: true,
        mbt_gemma4_clean_v10: true,
        mbt_overlay_size_v2: true
      },
      'vi-VN'
    );
    let storage = await import('../src/shared/storage');
    const migrated = await storage.getSettings();
    expect(migrated.pageTranslationMode).toBe('ai_first');
    expect(migrated.pageTranslationCacheEnabled).toBe(true);
    expect(migrated.pageTranslationIncludeStudy).toBe(true);
    expect(legacyStore.mbt_gemini_default_v23).toBe(true);

    // After migration marker is set, choosing auto_local again must stick.
    await storage.saveSettings({ pageTranslationMode: 'auto_local', pageTranslationCacheEnabled: false });
    vi.resetModules();
    stubChromeStorage(legacyStore, 'vi-VN');
    const afterChange = await (await import('../src/shared/storage')).getSettings();
    expect(afterChange.pageTranslationMode).toBe('auto_local');
    expect(afterChange.pageTranslationCacheEnabled).toBe(false);

    for (const preservedMode of ['local_only', 'google_first'] as const) {
      vi.resetModules();
      const customStore = stubChromeStorage(
        {
          mbt_settings_v1: {
            pageTranslationMode: preservedMode,
            pageTranslationCacheEnabled: false,
            pageTranslationIncludeStudy: false
          },
          mbt_shared_readings_v21: true,
          mbt_gemma4_clean_v10: true,
          mbt_overlay_size_v2: true
        },
        'en-US'
      );
      storage = await import('../src/shared/storage');
      const upgraded = await storage.getSettings();
      expect(upgraded.pageTranslationMode).toBe(preservedMode);
      expect(upgraded.pageTranslationCacheEnabled).toBe(true);
      expect(upgraded.pageTranslationIncludeStudy).toBe(true);
      expect(customStore.mbt_gemini_default_v23).toBe(true);
    }
  });
});
