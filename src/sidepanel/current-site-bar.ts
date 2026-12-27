import { defaultSitePermissions } from '../shared/site-permissions';
import {
  isActiveReadingMode,
  type ReadingMode,
  type RuntimeMessage
} from '../shared/types';
import type { WorkspaceStore } from './workspace-store';

export interface CurrentSiteBarController {
  setup(): void;
  render(): void;
  refresh(): Promise<void>;
  onMessage(msg: RuntimeMessage): void;
  dispose(): void;
}

/**
 * Manages the Side Panel Current Site bar (hostname display, optional host permission
 * grant banner, Local Only per-site flag, Reading Mode selector, and Site Blacklist toggle)
 * backed by WorkspaceStore subscriptions.
 */
export function createCurrentSiteBar(store: WorkspaceStore): CurrentSiteBarController {
  const render = (): void => {
    const settings = store.getSettings();
    const activeSiteState = store.getActiveSiteState();
    const hostEl = document.getElementById('current-site-host');
    const blacklistBtn = document.getElementById('btn-site-blacklist') as HTMLButtonElement | null;
    const accessBanner = document.getElementById('site-access-banner');
    const accessLabel = document.getElementById('site-access-label');
    const grantSiteBtn = document.getElementById('btn-grant-site-access') as HTMLButtonElement | null;
    const grantAllBtn = document.getElementById('btn-grant-all-sites') as HTMLButtonElement | null;
    const modeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.site-mode-btn'));
    const isEn = settings.uiLocale === 'en';
    const needsAccess = activeSiteState.supported && activeSiteState.hasSiteAccess === false;

    const siteOnly = document.querySelector<HTMLInputElement>('#local-only-site');
    const label = document.getElementById('local-only-site-label');
    const host = activeSiteState.hostname;
    if (siteOnly && label) {
      siteOnly.disabled = !host || !activeSiteState.supported;
      siteOnly.checked = !!host && !!settings.localOnlySites?.includes(host);
      label.textContent = (isEn ? 'Local Only · ' : 'Chỉ trên thiết bị · ') + (host || '—');
    }
    if (hostEl) {
      hostEl.textContent =
        activeSiteState.supported && activeSiteState.hostname
          ? activeSiteState.hostname
          : store.t('siteUnsupported');
      hostEl.classList.toggle('unsupported', !activeSiteState.supported);
    }

    if (accessBanner) {
      accessBanner.hidden = !needsAccess;
    }
    if (accessLabel && needsAccess) {
      accessLabel.textContent = store.t('siteAccessPrompt');
    }
    if (grantSiteBtn) {
      grantSiteBtn.textContent = store.t('btnGrantThisSite');
    }
    if (grantAllBtn) {
      grantAllBtn.textContent = store.t('btnGrantAllSites');
    }

    if (blacklistBtn) {
      blacklistBtn.disabled = !activeSiteState.supported;
      blacklistBtn.setAttribute('aria-pressed', String(activeSiteState.blacklisted));
      blacklistBtn.textContent = activeSiteState.blacklisted
        ? store.t('btnUnblacklistSite')
        : store.t('btnBlacklistSite');
      blacklistBtn.title = activeSiteState.blacklisted
        ? isEn
          ? 'Remove site from blacklist'
          : 'Bỏ chặn trang web này'
        : isEn
        ? 'Disable web lookup & Reading Mode on this site'
        : 'Tắt tra từ & chế độ đọc trên trang này';
    }

    const disableModes = !activeSiteState.supported || activeSiteState.blacklisted || needsAccess;
    const effectiveMode: ReadingMode =
      !activeSiteState.supported || activeSiteState.blacklisted ? 'off' : activeSiteState.readingMode;
    const modeLabel = document.getElementById('current-reading-mode');
    if (modeLabel) {
      modeLabel.textContent = store.readingModeLabel(effectiveMode);
      modeLabel.classList.toggle('active', effectiveMode !== 'off');
    }
    for (const btn of modeBtns) {
      const mode = btn.dataset.readingMode as ReadingMode | undefined;
      const grouping = btn.id === 'site-character-mode';
      const isActive = grouping
        ? effectiveMode.endsWith('_char')
        : mode === effectiveMode.replace(/_char$/, '');
      btn.hidden = !grouping && isActive;
      btn.disabled = disableModes || (grouping && effectiveMode === 'off');
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
  };

  const refresh = async (): Promise<void> => {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_SITE_STATE' });
      if (res?.ok) {
        const supported = Boolean(res.supported);
        const url = res.url ?? '';
        const hasSiteAccess =
          typeof res.hasSiteAccess === 'boolean'
            ? res.hasSiteAccess
            : supported
            ? await defaultSitePermissions.hasSiteAccess(url)
            : false;
        store.setActiveSiteState({
          hostname: res.hostname ?? null,
          url,
          supported,
          tabId: typeof res.tabId === 'number' ? res.tabId : null,
          hasSiteAccess,
          readingMode: res.readingMode ?? 'off',
          blacklisted: Boolean(res.blacklisted)
        });
      }
    } catch {
      // Ignore when background not ready
    }
  };

  const handlePermissionChange = (): void => {
    void refresh();
  };

  const setup = (): void => {
    document.getElementById('btn-grant-site-access')?.addEventListener('click', async () => {
      const state = store.getActiveSiteState();
      if (!state.supported || !state.url) return;
      const granted = await defaultSitePermissions.requestSiteAccess(
        state.url,
        state.tabId ?? undefined
      );
      if (granted) {
        store.setActiveSiteState({ ...store.getActiveSiteState(), hasSiteAccess: true });
        await refresh();
      }
    });

    document.getElementById('btn-grant-all-sites')?.addEventListener('click', async () => {
      const state = store.getActiveSiteState();
      const granted = await defaultSitePermissions.requestAllSitesAccess(state.tabId ?? undefined);
      if (granted) {
        store.setActiveSiteState({ ...store.getActiveSiteState(), hasSiteAccess: true });
        await refresh();
      }
    });

    const modeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.site-mode-btn'));
    modeBtns.forEach((btn) => {
      btn.addEventListener('click', async () => {
        const activeSiteState = store.getActiveSiteState();
        if (
          !activeSiteState.supported ||
          !activeSiteState.hostname ||
          activeSiteState.blacklisted ||
          activeSiteState.hasSiteAccess === false
        ) {
          return;
        }
        const activeHost = activeSiteState.hostname;
        const current = activeSiteState.readingMode;
        const grouping = btn.id === 'site-character-mode';
        const base = grouping ? current.replace(/_char$/, '') : btn.dataset.readingMode;
        const characters = grouping !== current.endsWith('_char');
        const candidate = characters && base !== 'off' ? `${base}_char` : base;
        const mode = isActiveReadingMode(candidate) ? candidate : 'off';
        const res = await chrome.runtime
          .sendMessage({
            type: 'SET_SITE_READING_MODE',
            hostname: activeHost,
            mode
          })
          .catch(() => null);
        if (res?.ok) {
          const nextMode: ReadingMode = res.readingMode ?? mode;
          store.setActiveSiteState({
            ...store.getActiveSiteState(),
            readingMode: nextMode,
            blacklisted: Boolean(res.blacklisted)
          });
          const settings = store.getSettings();
          const nextModes = { ...(settings.siteReadingModes || {}) };
          if (nextMode === 'off') {
            delete nextModes[activeHost];
          } else {
            nextModes[activeHost] = nextMode;
          }
          store.setSettings({ ...settings, siteReadingModes: nextModes });
          const menu = btn.closest('details');
          if (menu?.open) {
            menu.open = false;
            menu.querySelector('summary')?.focus();
          }
        }
      });
    });

    document.getElementById('btn-site-blacklist')?.addEventListener('click', async () => {
      const activeSiteState = store.getActiveSiteState();
      if (!activeSiteState.supported || !activeSiteState.hostname) return;
      const nextBlacklisted = !activeSiteState.blacklisted;
      const res = await chrome.runtime
        .sendMessage({
          type: 'SET_SITE_BLACKLIST',
          hostname: activeSiteState.hostname,
          blacklisted: nextBlacklisted
        })
        .catch(() => null);
      if (res?.ok) {
        const current = store.getActiveSiteState();
        store.setActiveSiteState({
          ...current,
          blacklisted: Boolean(res.blacklisted),
          readingMode: res.readingMode ?? (nextBlacklisted ? 'off' : current.readingMode)
        });
      }
    });

    if (typeof chrome !== 'undefined' && chrome.permissions) {
      chrome.permissions.onAdded?.addListener(handlePermissionChange);
      chrome.permissions.onRemoved?.addListener(handlePermissionChange);
    }
  };

  const onMessage = (msg: RuntimeMessage): void => {
    if (msg.type === 'SITE_STATE_UPDATED') {
      const current = store.getActiveSiteState();
      if (current.hostname === msg.hostname) {
        store.setActiveSiteState({
          ...current,
          readingMode: msg.readingMode,
          blacklisted: msg.blacklisted
        });
      }
    }
  };

  const unsubSettings = store.subscribeSettings(() => render());
  const unsubSite = store.subscribeActiveSite(() => render());

  return {
    setup,
    render,
    refresh,
    onMessage,
    dispose(): void {
      unsubSettings();
      unsubSite();
      if (typeof chrome !== 'undefined' && chrome.permissions) {
        (chrome.permissions.onAdded as { removeListener?: (cb: () => void) => void } | undefined)?.removeListener?.(handlePermissionChange);
        (chrome.permissions.onRemoved as { removeListener?: (cb: () => void) => void } | undefined)?.removeListener?.(handlePermissionChange);
      }
    }
  };
}
