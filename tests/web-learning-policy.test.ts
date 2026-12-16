// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  isHostnameBlacklisted,
  isSupportedWebUrl,
  normalizeBlacklistHostname,
  shouldEnableWebLearning
} from '../src/shared/site-blacklist';
import { DEFAULT_SETTINGS } from '../src/shared/types';

describe('Web Learning site policy & Site Blacklist', () => {
  it('defaults Web Learning toggles to enabled with an empty Site Blacklist', () => {
    expect(DEFAULT_SETTINGS.webLearningEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.webHoverLookupEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.webSelectionLookupEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.siteBlacklist).toEqual([]);
  });

  it('allows ordinary HTTP/HTTPS pages and skips browser-protected pages', () => {
    expect(isSupportedWebUrl('https://zh.wikipedia.org/wiki/台灣')).toBe(true);
    expect(isSupportedWebUrl('http://localhost:8080/article.html')).toBe(true);
    expect(isSupportedWebUrl('https://www.youtube.com/watch?v=abc123def')).toBe(true);
    expect(isSupportedWebUrl('https://meet.google.com/abc-defg-hij')).toBe(true);

    expect(isSupportedWebUrl('chrome://settings')).toBe(false);
    expect(isSupportedWebUrl('chrome-extension://abcdef/sidepanel.html')).toBe(false);
    expect(isSupportedWebUrl('edge://settings')).toBe(false);
    expect(isSupportedWebUrl('about:blank')).toBe(false);
    expect(isSupportedWebUrl('file:///Users/admin/test.html')).toBe(false);
    expect(isSupportedWebUrl('https://chromewebstore.google.com/detail/xyz')).toBe(false);
    expect(isSupportedWebUrl('https://chrome.google.com/webstore/detail/xyz')).toBe(false);
  });

  it('normalizes hostnames and matches exact or subdomain entries without false suffixes', () => {
    expect(normalizeBlacklistHostname('HTTPS://ZH.WIKIPEDIA.ORG:443/wiki/Test')).toBe('zh.wikipedia.org');
    expect(normalizeBlacklistHostname('  example.com.  ')).toBe('example.com');
    expect(normalizeBlacklistHostname('chrome://extensions')).toBe('');
    expect(normalizeBlacklistHostname('')).toBe('');

    const list = ['example.com', 'https://news.ycombinator.com/item?id=1'];
    expect(isHostnameBlacklisted('example.com', list)).toBe(true);
    expect(isHostnameBlacklisted('sub.example.com', list)).toBe(true);
    expect(isHostnameBlacklisted('news.ycombinator.com', list)).toBe(true);
    expect(isHostnameBlacklisted('ycombinator.com', list)).toBe(false);
    expect(isHostnameBlacklisted('evil-example.com', list)).toBe(false);
    expect(isHostnameBlacklisted('zh.wikipedia.org', list)).toBe(false);
  });

  it('gates Web Learning on supported URLs, master toggle, and Site Blacklist', () => {
    expect(shouldEnableWebLearning(DEFAULT_SETTINGS, 'https://zh.wikipedia.org/wiki/台灣')).toBe(true);

    expect(
      shouldEnableWebLearning(
        { ...DEFAULT_SETTINGS, webLearningEnabled: false },
        'https://zh.wikipedia.org/wiki/台灣'
      )
    ).toBe(false);

    expect(
      shouldEnableWebLearning(
        { ...DEFAULT_SETTINGS, siteBlacklist: ['wikipedia.org'] },
        'https://zh.wikipedia.org/wiki/台灣'
      )
    ).toBe(false);

    expect(shouldEnableWebLearning(DEFAULT_SETTINGS, 'chrome://extensions')).toBe(false);
  });
});
