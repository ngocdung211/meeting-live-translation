import {
  type ActiveSiteState,
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type ReadingMode,
  type RuntimeMessage,
  type UiLocale
} from '../shared/types';
import { readingModeLabel as formatReadingModeLabel, t as translateKey } from './i18n';

export type TopTabId = 'live' | 'dictionary' | 'translate' | 'vocabulary' | 'settings';

export interface SidePanelTab {
  readonly id: TopTabId;
  onActivate?(): void;
  onDeactivate?(): void;
  onSettingsChanged?(settings: ExtensionSettings, prevSettings: ExtensionSettings): void;
  onLocaleChanged?(locale: UiLocale): void;
  onMessage?(msg: RuntimeMessage, sendResponse: (response?: unknown) => void): boolean | void;
  dispose?(): void;
}

export type SettingsListener = (next: ExtensionSettings, prev: ExtensionSettings) => void;
export type ActiveSiteListener = (next: ActiveSiteState, prev: ActiveSiteState) => void;
export type ActiveTabListener = (next: TopTabId, prev: TopTabId) => void;

export interface WorkspaceStoreInit {
  settings?: ExtensionSettings;
  activeSiteState?: ActiveSiteState;
  activeTab?: TopTabId;
}

export interface WorkspaceStore {
  getSettings(): ExtensionSettings;
  setSettings(next: ExtensionSettings): void;
  subscribeSettings(listener: SettingsListener): () => void;

  getActiveSiteState(): ActiveSiteState;
  setActiveSiteState(next: ActiveSiteState): void;
  subscribeActiveSite(listener: ActiveSiteListener): () => void;

  getActiveTab(): TopTabId;
  setActiveTab(tab: TopTabId): void;
  subscribeActiveTab(listener: ActiveTabListener): () => void;

  getLocale(): UiLocale;
  t(key: string): string;
  readingModeLabel(mode: ReadingMode): string;
}

const DEFAULT_ACTIVE_SITE_STATE: ActiveSiteState = {
  hostname: null,
  url: '',
  supported: false,
  readingMode: 'off',
  blacklisted: false,
  tabId: null,
  hasSiteAccess: true
};

export function createWorkspaceStore(initial: WorkspaceStoreInit = {}): WorkspaceStore {
  let settings: ExtensionSettings = initial.settings ?? { ...DEFAULT_SETTINGS };
  let activeSiteState: ActiveSiteState = initial.activeSiteState ?? {
    ...DEFAULT_ACTIVE_SITE_STATE
  };
  let activeTab: TopTabId = initial.activeTab ?? 'live';

  const settingsListeners = new Set<SettingsListener>();
  const activeSiteListeners = new Set<ActiveSiteListener>();
  const activeTabListeners = new Set<ActiveTabListener>();

  const getLocale = (): UiLocale => settings.uiLocale || 'vi';

  return {
    getSettings: () => settings,
    setSettings(next: ExtensionSettings): void {
      const prev = settings;
      settings = next;
      for (const listener of Array.from(settingsListeners)) {
        listener(next, prev);
      }
    },
    subscribeSettings(listener: SettingsListener): () => void {
      settingsListeners.add(listener);
      return () => {
        settingsListeners.delete(listener);
      };
    },

    getActiveSiteState: () => activeSiteState,
    setActiveSiteState(next: ActiveSiteState): void {
      const prev = activeSiteState;
      activeSiteState = next;
      for (const listener of Array.from(activeSiteListeners)) {
        listener(next, prev);
      }
    },
    subscribeActiveSite(listener: ActiveSiteListener): () => void {
      activeSiteListeners.add(listener);
      return () => {
        activeSiteListeners.delete(listener);
      };
    },

    getActiveTab: () => activeTab,
    setActiveTab(tab: TopTabId): void {
      if (tab === activeTab) return;
      const prev = activeTab;
      activeTab = tab;
      for (const listener of Array.from(activeTabListeners)) {
        listener(tab, prev);
      }
    },
    subscribeActiveTab(listener: ActiveTabListener): () => void {
      activeTabListeners.add(listener);
      return () => {
        activeTabListeners.delete(listener);
      };
    },

    getLocale,
    t: (key: string) => translateKey(key, getLocale()),
    readingModeLabel: (mode: ReadingMode) => formatReadingModeLabel(mode, getLocale())
  };
}
