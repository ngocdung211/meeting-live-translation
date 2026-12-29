import { isCaptionPage } from '../shared/caption-platforms';
import { isPageTranslationMode, isValidNotebookLMUrl, type ExtensionSettings } from '../shared/types';

export { isCaptionPage };

const CARD_DISPLAY_BOOLEAN_KEYS = ['cardPinyin', 'cardHanViet', 'cardCharacters'] as const;
const OVERLAY_NUMERIC_KEYS = ['overlayWidth', 'overlayHeight', 'overlayLeft', 'overlayTop'] as const;
const NOTEBOOK_BOOLEAN_KEYS = ['exportIncludeTranslation', 'exportIncludePinyin'] as const;

export function isNotebookPage(url = ''): boolean {
  return (
    url.startsWith('https://notebooklm.google.com/') ||
    url.startsWith('https://notebook.google.com/')
  );
}

export function isSidePanelSender(url: string | undefined, sidePanelUrl: string): boolean {
  return Boolean(url) && url === sidePanelUrl;
}

export function isExtensionSender(url: string | undefined, extensionBaseUrl: string): boolean {
  return Boolean(url && extensionBaseUrl && url.startsWith(extensionBaseUrl));
}

export async function buildContentSettingsUpdate(
  rawPatch: unknown,
  senderUrl: string | undefined,
  loadCurrentSettings: () => Promise<ExtensionSettings>
): Promise<Partial<ExtensionSettings> | null> {
  if (!rawPatch || typeof rawPatch !== 'object') {
    return null;
  }

  const patch = rawPatch as Record<string, unknown>;
  const update: Partial<ExtensionSettings> = {};

  for (const key of CARD_DISPLAY_BOOLEAN_KEYS) {
    if (typeof patch[key] === 'boolean') {
      update[key] = patch[key];
    }
  }

  if (isPageTranslationMode(patch.pageTranslationMode)) {
    update.pageTranslationMode = patch.pageTranslationMode;
  }

  if (isCaptionPage(senderUrl)) {
    if (typeof patch.showFloatingBox === 'boolean') {
      if (senderUrl?.startsWith('https://www.youtube.com/')) {
        const current = await loadCurrentSettings();
        update.youtube = { ...current.youtube, enabled: patch.showFloatingBox };
      } else {
        update.showFloatingBox = patch.showFloatingBox;
      }
    }
    for (const key of OVERLAY_NUMERIC_KEYS) {
      if (patch[key] === null) {
        update[key] = undefined;
      } else if (Number.isFinite(patch[key])) {
        update[key] = patch[key] as number;
      }
    }
  } else if (isNotebookPage(senderUrl)) {
    for (const key of NOTEBOOK_BOOLEAN_KEYS) {
      if (typeof patch[key] === 'boolean') {
        update[key] = patch[key];
      }
    }
    if (Array.isArray(patch.savedNotebooks)) {
      update.savedNotebooks = patch.savedNotebooks
        .filter(
          (item): item is { id: string; title: string; url: string } =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).id === 'string' &&
            typeof (item as Record<string, unknown>).title === 'string' &&
            typeof (item as Record<string, unknown>).url === 'string' &&
            isValidNotebookLMUrl((item as Record<string, unknown>).url as string)
        )
        .map(({ id, title, url }) => ({ id, title, url }));
    }
  }

  return Object.keys(update).length > 0 ? update : null;
}
