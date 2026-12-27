import { isSupportedWebUrl } from '../shared/site-blacklist';
import {
  DEFAULT_WEB_LEARNING_PUBLIC_SETTINGS,
  normalizeSiteHostname,
  pickWebLearningPublicSettings,
  type RuntimeMessage,
  type WebLearningPublicSettings
} from '../shared/types';
import { WebLearningController } from './controller';

let currentSettings: WebLearningPublicSettings = pickWebLearningPublicSettings(
  DEFAULT_WEB_LEARNING_PUBLIC_SETTINGS
);
let controller: WebLearningController | null = null;
let runtimeMessageListener: ((message: RuntimeMessage) => void) | null = null;

export function getWebLearningSettings(): WebLearningPublicSettings {
  return {
    ...currentSettings,
    siteReadingModes: { ...currentSettings.siteReadingModes },
    siteBlacklist: [...currentSettings.siteBlacklist]
  };
}

function applySiteStateUpdate(message: RuntimeMessage): void {
  if (message?.type !== 'SITE_STATE_UPDATED') return;
  const currentHost = normalizeSiteHostname(window.location.href);
  if (!currentHost) return;
  const matchesExact = currentHost === message.hostname;
  const matchesSubdomain = currentHost.endsWith(`.${message.hostname}`);
  if (!matchesExact && !matchesSubdomain) return;

  const targetHost = message.hostname;
  const nextBlacklist = message.blacklisted
    ? Array.from(new Set([...currentSettings.siteBlacklist, targetHost]))
    : currentSettings.siteBlacklist.filter((entry) => normalizeSiteHostname(entry) !== targetHost);

  const nextModes = { ...currentSettings.siteReadingModes };
  if (matchesExact && !message.blacklisted) {
    if (message.readingMode === 'off') {
      delete nextModes[currentHost];
    } else {
      nextModes[currentHost] = message.readingMode;
    }
  }

  currentSettings = {
    ...currentSettings,
    siteBlacklist: nextBlacklist,
    siteReadingModes: nextModes
  };
  controller?.updateSettings(currentSettings);
}

function applyPublicSettingsUpdate(message: RuntimeMessage): void {
  if (message?.type !== 'WEB_LEARNING_SETTINGS_UPDATED') return;
  currentSettings = pickWebLearningPublicSettings(message.settings);
  controller?.updateSettings(currentSettings);
}

async function fetchPublicSettings(): Promise<WebLearningPublicSettings> {
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function') {
    const res = await chrome.runtime
      .sendMessage({ type: 'GET_WEB_LEARNING_SETTINGS' })
      .catch(() => null);
    if (res?.ok && res.settings) {
      return pickWebLearningPublicSettings(res.settings);
    }
  }
  return pickWebLearningPublicSettings(DEFAULT_WEB_LEARNING_PUBLIC_SETTINGS);
}

const GLOBAL_DESTROY_KEY = '__MBT_WEB_LEARNING_DESTROY__';

type WindowWithWebLearningGuard = Window & {
  [GLOBAL_DESTROY_KEY]?: () => void;
};

export async function initWebLearning(): Promise<WebLearningController | null> {
  if (!isSupportedWebUrl(window.location.href)) return null;
  const win = window as WindowWithWebLearningGuard;
  // Clean up any prior instance when content-web.js is re-injected dynamically via chrome.scripting.executeScript.
  if (typeof win[GLOBAL_DESTROY_KEY] === 'function') {
    win[GLOBAL_DESTROY_KEY]();
  }
  currentSettings = await fetchPublicSettings();
  controller?.destroy();
  controller = new WebLearningController({
    getSettings: () => currentSettings
  });

  if (
    runtimeMessageListener &&
    typeof chrome !== 'undefined' &&
    chrome.runtime?.onMessage?.removeListener
  ) {
    chrome.runtime.onMessage.removeListener(runtimeMessageListener);
  }
  runtimeMessageListener = (message: RuntimeMessage) => {
    applyPublicSettingsUpdate(message);
    applySiteStateUpdate(message);
  };
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener(runtimeMessageListener);
  }

  win[GLOBAL_DESTROY_KEY] = destroyWebLearning;
  return controller;
}

export function destroyWebLearning(): void {
  if (
    runtimeMessageListener &&
    typeof chrome !== 'undefined' &&
    chrome.runtime?.onMessage?.removeListener
  ) {
    chrome.runtime.onMessage.removeListener(runtimeMessageListener);
  }
  runtimeMessageListener = null;
  controller?.destroy();
  controller = null;
  const win = window as WindowWithWebLearningGuard;
  if (win[GLOBAL_DESTROY_KEY] === destroyWebLearning) {
    delete win[GLOBAL_DESTROY_KEY];
  }
}

if (typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function') {
  initWebLearning().catch((err) => {
    console.error('[Meeting Live Translation] Web learning init error:', err);
  });
}
