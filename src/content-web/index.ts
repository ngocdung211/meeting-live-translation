import { isSupportedWebUrl } from '../shared/site-blacklist';
import { getSettings, onSettingsChanged } from '../shared/storage';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../shared/types';
import { WebLearningController } from './controller';

let currentSettings: ExtensionSettings = DEFAULT_SETTINGS;
let controller: WebLearningController | null = null;
let unsubscribeSettings: (() => void) | null = null;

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
  return controller;
}

export function destroyWebLearning(): void {
  unsubscribeSettings?.();
  unsubscribeSettings = null;
  controller?.destroy();
  controller = null;
}

if (typeof chrome !== 'undefined' && Boolean(chrome.storage?.local)) {
  initWebLearning().catch((err) => {
    console.error('[Meeting Live Translation] Web learning init error:', err);
  });
}
