import { isSupportedWebUrl } from '../shared/site-blacklist';
import { getSettings, onSettingsChanged } from '../shared/storage';
import {
  DEFAULT_SETTINGS,
  normalizeSiteHostname,
  type ExtensionSettings,
  type RuntimeMessage
} from '../shared/types';
import { WebLearningController } from './controller';

let currentSettings: ExtensionSettings = DEFAULT_SETTINGS;
let controller: WebLearningController | null = null;
let unsubscribeSettings: (() => void) | null = null;
let runtimeMessageListener: ((message: RuntimeMessage) => void) | null = null;

function applySiteStateUpdate(message: RuntimeMessage): void {
  if (message?.type !== 'SITE_STATE_UPDATED') return;
  const currentHost = normalizeSiteHostname(window.location.href);
  if (!currentHost || currentHost !== message.hostname) return;

  const nextBlacklist = message.blacklisted
    ? Array.from(new Set([...(currentSettings.siteBlacklist || []), currentHost]))
    : (currentSettings.siteBlacklist || []).filter(
        (entry) => normalizeSiteHostname(entry) !== currentHost
      );

  const nextModes = { ...(currentSettings.siteReadingModes || {}) };
  if (!message.blacklisted) {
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

export async function initWebLearning(): Promise<WebLearningController | null> {
  if (!isSupportedWebUrl(window.location.href)) return null;
  currentSettings = await getSettings();
  controller?.destroy();
  controller = new WebLearningController({
    getSettings: () => currentSettings
  });

  unsubscribeSettings?.();
  unsubscribeSettings = onSettingsChanged((nextSettings) => {
    currentSettings = nextSettings;
    controller?.updateSettings(nextSettings);
  });

  if (runtimeMessageListener && typeof chrome !== 'undefined' && chrome.runtime?.onMessage?.removeListener) {
    chrome.runtime.onMessage.removeListener(runtimeMessageListener);
  }
  runtimeMessageListener = (message: RuntimeMessage) => {
    applySiteStateUpdate(message);
  };
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener(runtimeMessageListener);
  }

  return controller;
}

export function destroyWebLearning(): void {
  unsubscribeSettings?.();
  unsubscribeSettings = null;
  if (runtimeMessageListener && typeof chrome !== 'undefined' && chrome.runtime?.onMessage?.removeListener) {
    chrome.runtime.onMessage.removeListener(runtimeMessageListener);
  }
  runtimeMessageListener = null;
  controller?.destroy();
  controller = null;
}

if (typeof chrome !== 'undefined' && Boolean(chrome.storage?.local)) {
  initWebLearning().catch((err) => {
    console.error('[Meeting Live Translation] Web learning init error:', err);
  });
}
