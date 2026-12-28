// @vitest-environment happy-dom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UI_STRINGS } from '../src/sidepanel/i18n';

const ROOT = resolve(__dirname, '..');

function readJson<T>(relPath: string): T {
  return JSON.parse(readFileSync(resolve(ROOT, relPath), 'utf8')) as T;
}

describe('Manifest & Web Store locales (T1 #46)', () => {
  it('defaults manifest to en and ships valid en, vi, zh_TW, and zh_CN store metadata', () => {
    const manifest = readJson<{ default_locale: string }>('public/manifest.json');
    expect(manifest.default_locale).toBe('en');

    for (const locale of ['en', 'vi', 'zh_TW', 'zh_CN']) {
      const relPath = `public/_locales/${locale}/messages.json`;
      expect(existsSync(resolve(ROOT, relPath)), `${relPath} should exist`).toBe(true);
      const messages = readJson<{
        extName?: { message: string };
        extDesc?: { message: string };
      }>(relPath);
      expect(messages.extName?.message?.trim().length).toBeGreaterThan(0);
      const desc = messages.extDesc?.message?.trim() ?? '';
      expect(desc.length).toBeGreaterThan(0);
      expect(desc.length).toBeLessThanOrEqual(132);
    }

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
      expect(settings.cardHanViet).toBe(true);
      expect(settings.readingAppearance?.translateHanViet).toBe(true);
      expect(settings.readingAppearance?.captionHanViet).toBe(true);
      expect(settings.youtube?.hanViet).toBe(true);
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
    expect(upgradedLegacy.cardHanViet).toBe(true);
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
});

describe('Side Panel UI_STRINGS & HTML data-i18n* parity', () => {
  it('keeps identical non-empty keys in vi/en and covers all data-i18n* attributes in sidepanel.html', () => {
    const viKeys = Object.keys(UI_STRINGS.vi).sort();
    const enKeys = Object.keys(UI_STRINGS.en).sort();
    expect(enKeys).toEqual(viKeys);

    const viMap = UI_STRINGS.vi as Record<string, string>;
    const enMap = UI_STRINGS.en as Record<string, string>;
    for (const key of viKeys) {
      expect(viMap[key].trim().length, `empty vi string for "${key}"`).toBeGreaterThan(0);
      expect(enMap[key].trim().length, `empty en string for "${key}"`).toBeGreaterThan(0);
    }

    const html = readFileSync(resolve(ROOT, 'src/sidepanel/sidepanel.html'), 'utf8');
    const htmlKeys = [
      ...new Set([...html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)].map((m) => m[1]))
    ];
    expect(htmlKeys.length).toBeGreaterThan(0);
    const missingVi = htmlKeys.filter((k) => !(k in viMap));
    const missingEn = htmlKeys.filter((k) => !(k in enMap));
    expect(missingVi, 'HTML data-i18n* keys missing from vi').toEqual([]);
    expect(missingEn, 'HTML data-i18n* keys missing from en').toEqual([]);
  });
});
