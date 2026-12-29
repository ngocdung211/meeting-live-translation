import { pickWebLearningPublicSettings, type WebLearningPublicSettings, type ExtensionSettings, type RuntimeMessage } from './types';

const captionFields = [
  'youtube', 'clauseGapPx', 'enableLevelColor', 'glossFontSize', 'hideLookupThreshold',
  'hideNativeCaptions', 'hidePinyinThreshold', 'highLevelColor', 'highLevelThreshold',
  'overlayBgColor', 'overlayHeight', 'overlayLeft', 'overlayOpacity', 'overlayTop',
  'overlayWidth', 'pinyinColor', 'pinyinFontSize', 'pinyinPosition', 'showFloatingBox',
  'showInlineGloss', 'showPinyin', 'showSentenceTranslation', 'showSpeakerInOverlay',
  'sourceLang', 'targetLang', 'uiLocale', 'viColor', 'viFontSize', 'wordGapPx',
  'wordLookupMode', 'wordSpacing', 'zhColor', 'zhFontSize', 'sentencesPerBlock', 'minBlockUnits'
] as const satisfies readonly (keyof ExtensionSettings)[];

export type CaptionSettings = WebLearningPublicSettings & Pick<ExtensionSettings, typeof captionFields[number]>;

export function pickCaptionSettings(settings: ExtensionSettings): CaptionSettings {
  return {
    ...pickWebLearningPublicSettings(settings),
    ...Object.fromEntries(captionFields.map(field => [field, settings[field]]))
  } as CaptionSettings;
}

export async function getSettings(): Promise<CaptionSettings> {
  const response = await chrome.runtime.sendMessage({ type: 'GET_CAPTION_SETTINGS' });
  return response.settings;
}

export function onSettingsChanged(callback: (settings: CaptionSettings) => void): void {
  chrome.runtime.onMessage.addListener((message: RuntimeMessage) => {
    if (message.type === 'CAPTION_SETTINGS_UPDATED') callback(message.settings);
  });
}

export type ContentPatch = Partial<Pick<ExtensionSettings,
  'cardPinyin' | 'cardHanViet' | 'cardCharacters' | 'pageTranslationMode' |
  'showFloatingBox' | 'overlayWidth' | 'overlayHeight' | 'overlayLeft' | 'overlayTop' |
  'savedNotebooks' | 'exportIncludePinyin' | 'exportIncludeTranslation'
>>;

export async function saveSettings(patch: ContentPatch): Promise<void> {
  // Chrome drops undefined properties during serialization. Preserve position resets.
  const fields = Object.entries(patch).map(([key, value]) => [key, value ?? null]);
  await chrome.runtime.sendMessage({ type: 'UPDATE_CONTENT_SETTINGS', patch: Object.fromEntries(fields) });
}
