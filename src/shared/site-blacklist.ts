import type { ExtensionSettings } from './types';

function parseUrlSafely(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

/**
 * Extracts a lowercase HTTP(S) hostname from a URL or bare host string.
 * Rejects browser-protected protocols (`chrome:`, `chrome-extension:`, `about:`, `file:`, etc.).
 */
export function normalizeSiteHostname(rawUrlOrHost: string): string | null {
  const trimmed = (rawUrlOrHost || '').trim();
  if (!trimmed) return null;

  if (trimmed.includes('://') || /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:$|[/?#]))/.test(trimmed)) {
    const parsed = parseUrlSafely(trimmed);
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return null;
    }
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    return host || null;
  }

  const hostOnly = trimmed.split('/')[0]?.split('?')[0]?.split('#')[0] ?? '';
  const withoutPort = hostOnly.replace(/:\d+$/, '');
  const normalized = withoutPort.toLowerCase().replace(/\.+$/, '');
  if (!normalized || /\s/.test(normalized)) return null;
  return normalized;
}

/**
 * Normalizes a hostname or URL string into a lowercase hostname for Site Blacklist matching.
 */
export function normalizeBlacklistHostname(raw: string): string {
  return normalizeSiteHostname(raw) ?? '';
}

/**
 * Sanitizes an optional HTTP(S) source URL (stripping credentials and rejecting non-HTTP(S) schemes).
 */
export function sanitizeVocabularySourceUrl(raw?: string): string | undefined {
  const trimmed = (raw || '').trim();
  if (!trimmed) return undefined;
  const parsed = parseUrlSafely(trimmed);
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return undefined;
  }
  parsed.username = '';
  parsed.password = '';
  return parsed.toString();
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
  const target = normalizeSiteHostname(hostname);
  if (!target || !Array.isArray(blacklist) || blacklist.length === 0) return false;

  return blacklist.some((entry) => {
    const normalized = normalizeSiteHostname(entry);
    if (!normalized) return false;
    return target === normalized || target.endsWith(`.${normalized}`);
  });
}

/**
 * Checks whether `host` matches any entry in `settings.siteBlacklist` (exact host or subdomain).
 */
export function isHostBlacklisted(
  settings: Pick<ExtensionSettings, 'siteBlacklist'>,
  host: string | null
): boolean {
  return host ? isHostnameBlacklisted(host, settings.siteBlacklist) : false;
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
