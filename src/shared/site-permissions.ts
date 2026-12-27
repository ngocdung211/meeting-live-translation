import { isSupportedWebUrl } from './site-blacklist';

export const ALL_WEB_ORIGINS = ['http://*/*', 'https://*/*'] as const;
export const WEB_LEARNING_SCRIPT_ID = 'mbt-web-learning';

const BUILT_IN_HOST_PATTERNS = new Set([
  'meet.google.com',
  'teams.microsoft.com',
  'teams.live.com',
  '*.zoom.us',
  'app.zoom.us',
  'www.youtube.com',
  'notebook.google.com',
  'notebooklm.google.com',
  'generativelanguage.googleapis.com',
  'translate.googleapis.com',
  'clients5.google.com',
  'api.groq.com'
]);

export interface GrantedSitesSummary {
  allSites: boolean;
  origins: string[];
}

export interface SitePermissionsAdapter {
  contains(origins: string[]): Promise<boolean>;
  request(origins: string[]): Promise<boolean>;
  remove(origins: string[]): Promise<boolean>;
  getAll(): Promise<string[]>;
  getRegisteredMatches(scriptId: string): Promise<string[] | null>;
  registerScript(scriptId: string, matches: string[]): Promise<void>;
  updateScript(scriptId: string, matches: string[]): Promise<void>;
  unregisterScript(scriptId: string): Promise<void>;
  injectTab(tabId: number): Promise<void>;
}

export interface SitePermissionsController {
  hasSiteAccess(url: string): Promise<boolean>;
  hasAllSitesAccess(): Promise<boolean>;
  listGrantedSites(): Promise<GrantedSitesSummary>;
  syncWebLearningContentScript(): Promise<void>;
  injectIntoTab(tabId?: number): Promise<void>;
  requestSiteAccess(url: string, tabId?: number): Promise<boolean>;
  requestAllSitesAccess(tabId?: number): Promise<boolean>;
  revokeSiteAccess(originPattern: string): Promise<boolean>;
  revokeAllSitesAccess(): Promise<boolean>;
}

/**
 * Converts an http(s) URL or bare hostname into a Chrome origin match pattern (`scheme://host[:port]/*`).
 * Returns null for unsupported schemes (`chrome:`, `about:`, `chrome-extension:`, Chrome Web Store, etc.).
 */
export function toOriginPattern(urlOrHost: string): string | null {
  const raw = (urlOrHost || '').trim();
  if (!raw) return null;

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  if (!isSupportedWebUrl(candidate)) return null;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return `${parsed.origin}/*`;
  } catch {
    return null;
  }
}

export function isBuiltInCaptionOrServiceOrigin(pattern: string): boolean {
  const trimmed = (pattern || '').trim();
  if (!trimmed) return true;
  if (trimmed === '<all_urls>' || trimmed === 'http://*/*' || trimmed === 'https://*/*') {
    return false;
  }
  try {
    const hostMatch = trimmed.match(/^https?:\/\/([^/:]+)/i);
    if (!hostMatch) return false;
    const host = hostMatch[1].toLowerCase();
    return BUILT_IN_HOST_PATTERNS.has(host);
  } catch {
    return false;
  }
}

function isWildcardAllPattern(pattern: string): boolean {
  return pattern === '<all_urls>' || pattern === '*://*/*';
}

function hasFullWebAccess(origins: string[]): boolean {
  const set = new Set(origins);
  if (set.has('<all_urls>') || set.has('*://*/*')) return true;
  return set.has('http://*/*') && set.has('https://*/*');
}

function formatDisplayOrigin(pattern: string): string {
  return pattern.replace(/\/\*$/, '');
}

export function formatOriginHost(pattern: string): string {
  return formatDisplayOrigin(pattern).replace(/^https?:\/\//i, '');
}

function createChromeAdapter(): SitePermissionsAdapter | null {
  if (typeof chrome === 'undefined' || !chrome.permissions) {
    return null;
  }
  return {
    contains: async (origins) => {
      try {
        return await chrome.permissions.contains({ origins });
      } catch {
        return false;
      }
    },
    request: async (origins) => {
      try {
        return await chrome.permissions.request({ origins });
      } catch {
        return false;
      }
    },
    remove: async (origins) => {
      try {
        return await chrome.permissions.remove({ origins });
      } catch {
        return false;
      }
    },
    getAll: async () => {
      try {
        const all = await chrome.permissions.getAll();
        return Array.isArray(all?.origins) ? all.origins : [];
      } catch {
        return [];
      }
    },
    getRegisteredMatches: async (scriptId) => {
      if (!chrome.scripting?.getRegisteredContentScripts) return null;
      try {
        const list = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
        const found = list.find((item) => item.id === scriptId);
        return found ? (found.matches ?? []) : null;
      } catch {
        return null;
      }
    },
    registerScript: async (scriptId, matches) => {
      if (!chrome.scripting?.registerContentScripts) return;
      await chrome.scripting.registerContentScripts([
        {
          id: scriptId,
          matches,
          js: ['content-web.js'],
          runAt: 'document_idle',
          persistAcrossSessions: true
        }
      ]);
    },
    updateScript: async (scriptId, matches) => {
      if (!chrome.scripting?.updateContentScripts) return;
      await chrome.scripting.updateContentScripts([
        {
          id: scriptId,
          matches,
          js: ['content-web.js'],
          runAt: 'document_idle',
          persistAcrossSessions: true
        }
      ]);
    },
    unregisterScript: async (scriptId) => {
      if (!chrome.scripting?.unregisterContentScripts) return;
      try {
        await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
      } catch {
        // Already unregistered
      }
    },
    injectTab: async (tabId) => {
      if (!chrome.scripting?.executeScript) return;
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['content-web.js']
        });
      } catch {
        // Ignore protected or closed tabs
      }
    }
  };
}

export function createSitePermissionsController(
  providedAdapter?: SitePermissionsAdapter
): SitePermissionsController {
  const getAdapter = (): SitePermissionsAdapter | null =>
    providedAdapter ?? createChromeAdapter();

  const listGrantedSites = async (): Promise<GrantedSitesSummary> => {
    const adapter = getAdapter();
    if (!adapter) {
      return { allSites: true, origins: [] };
    }
    const rawOrigins = await adapter.getAll();
    const allSites = hasFullWebAccess(rawOrigins);
    const customOrigins = Array.from(
      new Set(
        rawOrigins.filter(
          (origin) =>
            !isWildcardAllPattern(origin) &&
            origin !== 'http://*/*' &&
            origin !== 'https://*/*' &&
            !isBuiltInCaptionOrServiceOrigin(origin) &&
            /^https?:\/\//i.test(origin)
        )
      )
    ).sort((a, b) => a.localeCompare(b));

    return { allSites, origins: customOrigins };
  };

  const hasAllSitesAccess = async (): Promise<boolean> => {
    const adapter = getAdapter();
    if (!adapter) return true;
    if (await adapter.contains([...ALL_WEB_ORIGINS])) return true;
    const summary = await listGrantedSites();
    return summary.allSites;
  };

  const hasSiteAccess = async (url: string): Promise<boolean> => {
    const pattern = toOriginPattern(url);
    if (!pattern) return false;
    const adapter = getAdapter();
    if (!adapter) return true;
    if (await adapter.contains([pattern])) return true;
    return hasAllSitesAccess();
  };

  const syncWebLearningContentScript = async (): Promise<void> => {
    const adapter = getAdapter();
    if (!adapter) return;
    const rawOrigins = await adapter.getAll();
    const allSites = hasFullWebAccess(rawOrigins);

    let desiredMatches: string[];
    if (allSites) {
      desiredMatches = [...ALL_WEB_ORIGINS];
    } else {
      const wildcardSubsets = rawOrigins.filter(
        (origin) => origin === 'http://*/*' || origin === 'https://*/*'
      );
      const custom = rawOrigins.filter(
        (origin) =>
          !isWildcardAllPattern(origin) &&
          origin !== 'http://*/*' &&
          origin !== 'https://*/*' &&
          !isBuiltInCaptionOrServiceOrigin(origin) &&
          /^https?:\/\//i.test(origin)
      );
      desiredMatches = Array.from(new Set([...wildcardSubsets, ...custom])).sort();
    }

    const existing = await adapter.getRegisteredMatches(WEB_LEARNING_SCRIPT_ID);
    if (desiredMatches.length === 0) {
      if (existing !== null) {
        await adapter.unregisterScript(WEB_LEARNING_SCRIPT_ID);
      }
      return;
    }

    if (existing === null) {
      try {
        await adapter.registerScript(WEB_LEARNING_SCRIPT_ID, desiredMatches);
      } catch {
        // Fallback if another context registered simultaneously
        await adapter.updateScript(WEB_LEARNING_SCRIPT_ID, desiredMatches).catch(() => {});
      }
      return;
    }

    const sameMatches =
      existing.length === desiredMatches.length &&
      [...existing].sort().every((val, idx) => val === desiredMatches[idx]);
    if (!sameMatches) {
      await adapter.updateScript(WEB_LEARNING_SCRIPT_ID, desiredMatches);
    }
  };

  const injectIntoTab = async (tabId?: number): Promise<void> => {
    if (typeof tabId !== 'number' || tabId < 0) return;
    const adapter = getAdapter();
    if (!adapter) return;
    await adapter.injectTab(tabId);
  };

  const requestSiteAccess = async (url: string, tabId?: number): Promise<boolean> => {
    const pattern = toOriginPattern(url);
    if (!pattern) return false;
    const adapter = getAdapter();
    if (!adapter) return true;
    const granted = await adapter.request([pattern]);
    if (granted) {
      await syncWebLearningContentScript();
      await injectIntoTab(tabId);
    }
    return granted;
  };

  const requestAllSitesAccess = async (tabId?: number): Promise<boolean> => {
    const adapter = getAdapter();
    if (!adapter) return true;
    const granted = await adapter.request([...ALL_WEB_ORIGINS]);
    if (granted) {
      await syncWebLearningContentScript();
      await injectIntoTab(tabId);
    }
    return granted;
  };

  const revokeSiteAccess = async (originPattern: string): Promise<boolean> => {
    const adapter = getAdapter();
    if (!adapter) return false;
    const removed = await adapter.remove([originPattern]);
    await syncWebLearningContentScript();
    return removed;
  };

  const revokeAllSitesAccess = async (): Promise<boolean> => {
    const adapter = getAdapter();
    if (!adapter) return false;
    const removed = await adapter.remove([...ALL_WEB_ORIGINS]);
    await syncWebLearningContentScript();
    return removed;
  };

  return {
    hasSiteAccess,
    hasAllSitesAccess,
    listGrantedSites,
    syncWebLearningContentScript,
    injectIntoTab,
    requestSiteAccess,
    requestAllSitesAccess,
    revokeSiteAccess,
    revokeAllSitesAccess
  };
}

export const defaultSitePermissions = createSitePermissionsController();
