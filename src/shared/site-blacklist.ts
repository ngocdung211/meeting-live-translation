import type { ExtensionSettings } from './types';

function parseUrlSafely(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

/**
 * Normalizes a hostname or URL string into a lowercase hostname for Site Blacklist matching.
 */
export function normalizeBlacklistHostname(raw: string): string {
  const trimmed = (raw || '').trim().toLowerCase();
  if (!trimmed) return '';

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const parsed = parseUrlSafely(trimmed);
    return parsed ? parsed.hostname.replace(/\.+$/, '') : '';
  }

  const hostOnly = trimmed.split('/')[0]?.split('?')[0]?.split('#')[0] ?? '';
  const withoutPort = hostOnly.replace(/:\d+$/, '');
  return withoutPort.replace(/\.+$/, '');
}

/**
 * Returns true only for ordinary HTTP/HTTPS pages, excluding browser-protected pages
 * (chrome://, about:, file://, extension pages) and Chrome Web Store pages.
 */
export function isSupportedWebUrl(rawUrl: string): boolean {
  const parsed = parseUrlSafely(rawUrl);
  if (!parsed) return false;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const host = parsed.hostname.toLowerCase();
  if (host === 'chromewebstore.google.com') return false;
  if (host === 'chrome.google.com' && parsed.pathname.startsWith('/webstore')) return false;

  return true;
}

/**
 * Checks whether `hostname` matches an entry in the Site Blacklist (exact host or subdomain).
 */
export function isHostnameBlacklisted(hostname: string, blacklist?: string[]): boolean {
  const target = normalizeBlacklistHostname(hostname);
  if (!target || !Array.isArray(blacklist) || blacklist.length === 0) return false;

  return blacklist.some((entry) => {
    const normalized = normalizeBlacklistHostname(entry);
    if (!normalized) return false;
    return target === normalized || target.endsWith(`.${normalized}`);
  });
}

/**
 * Evaluates whether Web Learning interactions should attach to the given page URL.
 */
export function shouldEnableWebLearning(
  settings: Pick<ExtensionSettings, 'webLearningEnabled' | 'siteBlacklist'>,
  pageUrl: string
): boolean {
  if (!isSupportedWebUrl(pageUrl)) return false;
  if (settings.webLearningEnabled === false) return false;
  const parsed = parseUrlSafely(pageUrl);
  if (!parsed) return false;
  return !isHostnameBlacklisted(parsed.hostname, settings.siteBlacklist);
}
