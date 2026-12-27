// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_WEB_ORIGINS,
  createSitePermissionsController,
  toOriginPattern,
  WEB_LEARNING_SCRIPT_ID,
  type SitePermissionsAdapter
} from '../src/shared/site-permissions';
import { createCurrentSiteBar } from '../src/sidepanel/current-site-bar';
import { createWorkspaceStore } from '../src/sidepanel/workspace-store';

function createFakeAdapter(initialOrigins: string[] = []): {
  adapter: SitePermissionsAdapter;
  granted: Set<string>;
  registered: Map<string, string[]>;
  injectedTabs: number[];
} {
  const granted = new Set<string>(initialOrigins);
  const registered = new Map<string, string[]>();
  const injectedTabs: number[] = [];

  const covers = (pattern: string): boolean => {
    if (granted.has('<all_urls>') || granted.has(pattern)) return true;
    if (pattern.startsWith('http://') && granted.has('http://*/*')) return true;
    if (pattern.startsWith('https://') && granted.has('https://*/*')) return true;
    return false;
  };

  const adapter: SitePermissionsAdapter = {
    contains: vi.fn(async (origins: string[]) => origins.every((o: string) => covers(o))),
    request: vi.fn(async (origins) => {
      for (const o of origins) granted.add(o);
      return true;
    }),
    remove: vi.fn(async (origins) => {
      let removed = false;
      for (const o of origins) {
        if (granted.delete(o)) removed = true;
      }
      return removed;
    }),
    getAll: vi.fn(async () => Array.from(granted)),
    getRegisteredMatches: vi.fn(async (id) => registered.get(id) ?? null),
    registerScript: vi.fn(async (id, matches) => {
      registered.set(id, [...matches]);
    }),
    updateScript: vi.fn(async (id, matches) => {
      registered.set(id, [...matches]);
    }),
    unregisterScript: vi.fn(async (id) => {
      registered.delete(id);
    }),
    injectTab: vi.fn(async (tabId) => {
      injectedTabs.push(tabId);
    })
  };

  return { adapter, granted, registered, injectedTabs };
}

describe('site-permissions (optional_host_permissions + scripting)', () => {
  it('converts supported http/https URLs and hostnames into origin match patterns and rejects protected pages', () => {
    expect(toOriginPattern('https://www.threads.com/@user/post/1')).toBe('https://www.threads.com/*');
    expect(toOriginPattern('http://127.0.0.1:4173/fixture.html')).toBe('http://127.0.0.1:4173/*');
    expect(toOriginPattern('zhihu.com')).toBe('https://zhihu.com/*');
    expect(toOriginPattern('chrome://extensions')).toBeNull();
    expect(toOriginPattern('chrome-extension://abcdef/sidepanel.html')).toBeNull();
    expect(toOriginPattern('https://chromewebstore.google.com/detail/foo')).toBeNull();
    expect(toOriginPattern('')).toBeNull();
  });

  it('requests per-site access, registers persistent content script, injects active tab, and unregisters on revoke', async () => {
    const fake = createFakeAdapter(['https://meet.google.com/*']);
    const controller = createSitePermissionsController(fake.adapter);

    expect(await controller.hasSiteAccess('https://www.threads.com/')).toBe(false);
    expect(await controller.listGrantedSites()).toEqual({ allSites: false, origins: [] });

    const granted = await controller.requestSiteAccess('https://www.threads.com/@demo', 42);
    expect(granted).toBe(true);
    expect(await controller.hasSiteAccess('https://www.threads.com/')).toBe(true);
    expect(fake.registered.get(WEB_LEARNING_SCRIPT_ID)).toEqual(['https://www.threads.com/*']);
    expect(fake.injectedTabs).toEqual([42]);

    // Static manifest origins stay excluded from user-granted list
    expect(await controller.listGrantedSites()).toEqual({
      allSites: false,
      origins: ['https://www.threads.com/*']
    });

    await controller.revokeSiteAccess('https://www.threads.com/*');
    expect(await controller.hasSiteAccess('https://www.threads.com/')).toBe(false);
    expect(fake.registered.has(WEB_LEARNING_SCRIPT_ID)).toBe(false);
  });

  it('grants and revokes all HTTP(S) websites cleanly', async () => {
    const fake = createFakeAdapter(['https://meet.google.com/*', 'https://www.youtube.com/*']);
    const controller = createSitePermissionsController(fake.adapter);

    expect(await controller.hasAllSitesAccess()).toBe(false);
    await controller.requestAllSitesAccess(9);
    expect(await controller.hasAllSitesAccess()).toBe(true);
    expect(await controller.hasSiteAccess('https://example.org/article')).toBe(true);
    expect(fake.registered.get(WEB_LEARNING_SCRIPT_ID)).toEqual([...ALL_WEB_ORIGINS]);
    expect(fake.injectedTabs).toEqual([9]);
    expect(await controller.listGrantedSites()).toEqual({ allSites: true, origins: [] });

    await controller.revokeAllSitesAccess();
    expect(await controller.hasAllSitesAccess()).toBe(false);
    expect(fake.registered.has(WEB_LEARNING_SCRIPT_ID)).toBe(false);
  });
});

describe('CurrentSiteBar site access banner', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <header class="site-bar">
        <span id="current-site-host">—</span>
        <button id="btn-site-blacklist" type="button"></button>
        <div id="site-access-banner" hidden>
          <span id="site-access-label"></span>
          <button id="btn-grant-site-access" type="button"></button>
          <button id="btn-grant-all-sites" type="button"></button>
        </div>
        <strong id="current-reading-mode"></strong>
        <button type="button" class="site-mode-btn" data-reading-mode="pinyin"></button>
      </header>
    `;
  });

  it('shows grant banner and disables Reading Mode when site access is not granted, then hides after grant', () => {
    const store = createWorkspaceStore({
      activeSiteState: {
        hostname: 'threads.com',
        url: 'https://threads.com/',
        supported: true,
        tabId: 12,
        hasSiteAccess: false,
        readingMode: 'off',
        blacklisted: false
      }
    });
    const bar = createCurrentSiteBar(store);
    bar.render();

    const banner = document.getElementById('site-access-banner')!;
    const modeBtn = document.querySelector<HTMLButtonElement>('.site-mode-btn')!;
    expect(banner.hidden).toBe(false);
    expect(modeBtn.disabled).toBe(true);

    store.setActiveSiteState({ ...store.getActiveSiteState(), hasSiteAccess: true });
    expect(banner.hidden).toBe(true);
    expect(modeBtn.disabled).toBe(false);
    bar.dispose();
  });
});
