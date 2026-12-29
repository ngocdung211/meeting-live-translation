import {
  CAPTION_TAB_URLS,
  MEETING_TAB_URLS
} from '../shared/caption-platforms';
import { pickCaptionSettings } from '../shared/content-settings';
import { isSupportedWebUrl } from '../shared/site-blacklist';
import { defaultSitePermissions } from '../shared/site-permissions';
import {
  generateDefaultSessionTitle,
  getKnownWords,
  getPendingNotebookLMPayload,
  getSessionArchive,
  getSettings,
  getStoredSession,
  onSettingsChanged,
  onTranslationModeChanged,
  removeArchivedSession,
  renameStoredSession,
  saveSettings,
  saveStoredSession,
  saveArchivedSummary,
  setKnownWord,
  setNotebookExportStatus,
  setPendingDictionaryDetails,
  setPendingNotebookLMPayload,
  setPendingSettingsFocus,
  setSiteBlacklist,
  setSiteReadingMode
} from '../shared/storage';
import {
  ExtensionSettings,
  normalizeSiteHostname,
  pickWebLearningPublicSettings,
  ReadingMode,
  RuntimeMessage
} from '../shared/types';
import {
  checkVocabularySaved,
  importVocabularyItems,
  listVocabularyItems,
  removeVocabularyItem,
  saveVocabularyItem,
  searchVocabularyItems
} from '../shared/vocabulary-db';
import {
  annotateReadingTexts,
  localizeDictionaryEntry,
  lookupCaptionDictionary,
  lookupCharacterEntry,
  lookupDictionaryDetails,
  lookupDictionarySpan,
  lookupShortGlosses,
  translateDictionarySenses
} from './caption-dictionary';
import { isCaptionPage, isNotebookPage } from './content-settings-guard';
import {
  explainSegmentWithGemini,
  generateMeetingSummaryWithGemini,
  lookupChineseWordMeaning,
  testGeminiApiKey,
  translateViaGemini,
  translateViaGoogleFast
} from './gemini';
import { LiveSessionEngine } from './live-session-engine';
import { generateSummaryViaHostedAi, translateCaptionViaHostedAi } from './hosted-ai';
import { cancelOnlineLookups, createBackgroundMessageHandler } from './message-router';
import {
  cancelActiveTranslations,
  cancelPageTranslationRequest,
  checkLocalTranslatorAvailability,
  clearPageTranslationCache,
  commitLocalPageTranslation,
  coordinatePageTranslation,
  getPageTranslationCacheStats,
  openTranslateInSidePanel
} from './page-translator-coordinator';
import { openSidePanelForTab, openSidePanelWithPending } from './side-panel';

// Open Side Panel automatically when user clicks the extension icon in Chrome toolbar.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.warn('sidePanel.setPanelBehavior error:', err));

async function queryCaptionTabs(): Promise<chrome.tabs.Tab[]> {
  return chrome.tabs.query({ url: [...CAPTION_TAB_URLS] });
}

async function queryMeetingTabs(): Promise<chrome.tabs.Tab[]> {
  return chrome.tabs.query({ url: [...MEETING_TAB_URLS] });
}

async function findPreferredCaptionTab(): Promise<chrome.tabs.Tab | undefined> {
  const currentWindowActive = await chrome.tabs.query({
    active: true,
    currentWindow: true,
    url: [...CAPTION_TAB_URLS]
  });
  if (currentWindowActive[0]?.id) {
    return currentWindowActive[0];
  }
  const tabs = await queryCaptionTabs();
  return tabs.find((t) => t.active && t.id) || tabs.find((t) => t.id);
}

async function findActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  const currentWindowTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return (
    currentWindowTabs[0] ??
    (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]
  );
}

async function broadcastMessage(msg: RuntimeMessage): Promise<void> {
  chrome.runtime.sendMessage(msg).catch(() => {});

  try {
    const tabs = await queryCaptionTabs();
    for (const tab of tabs) {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
      }
    }
  } catch {
    // Ignore tab query errors.
  }
}

async function notifySiteStateUpdated(
  hostname: string,
  readingMode: ReadingMode,
  blacklisted: boolean
): Promise<void> {
  const msg: RuntimeMessage = {
    type: 'SITE_STATE_UPDATED',
    hostname,
    readingMode,
    blacklisted
  };
  chrome.runtime.sendMessage(msg).catch(() => {});
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      const tabHost = normalizeSiteHostname(tab.url);
      if (tabHost && (tabHost === hostname || tabHost.endsWith(`.${hostname}`))) {
        chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
      }
    }
  } catch {
    // Ignore tab query errors.
  }
}

async function notifyWebLearningSettingsUpdated(settings: ExtensionSettings): Promise<void> {
  const msg: RuntimeMessage = {
    type: 'WEB_LEARNING_SETTINGS_UPDATED',
    settings: pickWebLearningPublicSettings(settings)
  };
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      if (isCaptionPage(tab.url)) {
        chrome.tabs
          .sendMessage(tab.id, {
            type: 'CAPTION_SETTINGS_UPDATED',
            settings: pickCaptionSettings(settings)
          })
          .catch(() => {});
      }
      if (isSupportedWebUrl(tab.url)) {
        chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
      }
    }
  } catch {
    // Ignore tab query errors.
  }
}

const liveSession = new LiveSessionEngine({
  storage: {
    getStoredSession,
    saveStoredSession,
    saveArchivedSummary,
    getSessionArchive,
    removeArchivedSession,
    renameStoredSession,
    generateDefaultSessionTitle,
    getSettings
  },
  translator: {
    translateGoogle: translateViaGoogleFast,
    translateGemini: (text, speaker, context, settings, signal) => {
      const isDevBuild = typeof __DEV_BUILD__ === 'boolean' ? __DEV_BUILD__ : true;
      return settings.hostedAiBaseUrl?.trim() || !isDevBuild
        ? translateCaptionViaHostedAi(text, settings, signal)
        : translateViaGemini(text, speaker, context, settings, signal);
    },
    generateSummary: (segments, meetingCode, settings, signal) => {
      const isDevBuild = typeof __DEV_BUILD__ === 'boolean' ? __DEV_BUILD__ : true;
      return settings.hostedAiBaseUrl?.trim() || !isDevBuild
        ? generateSummaryViaHostedAi(segments, settings, signal)
        : generateMeetingSummaryWithGemini(segments, meetingCode, settings);
    }
  },
  broadcast: broadcastMessage
});

onTranslationModeChanged((mode) => {
  liveSession.handleTranslationModeChanged(mode);
});

void chrome.storage?.local?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });

chrome.storage?.onChanged?.addListener((changes, area) => {
  const change = changes.mbt_settings_v1;
  if (area === 'local' && change) {
    const langChanged = ['sourceLang', 'targetLang'].some(
      (key) => JSON.stringify(change.oldValue?.[key]) !== JSON.stringify(change.newValue?.[key])
    );
    const pagePolicyChanged = [
      'pageOnlineConsent',
      'pageHostedConsent',
      'pageConsentOrigin',
      'localOnlySites',
      'siteBlacklist',
      'pageTranslationMode'
    ].some(
      (key) => JSON.stringify(change.oldValue?.[key]) !== JSON.stringify(change.newValue?.[key])
    );
    if (langChanged || pagePolicyChanged) {
      cancelActiveTranslations();
      cancelOnlineLookups();
    }
    const captionPolicyChanged = ['captionOnlineConsent', 'captionConsentOrigin', 'localOnlySites', 'siteBlacklist'].some(
      (key) => JSON.stringify(change.oldValue?.[key]) !== JSON.stringify(change.newValue?.[key])
    ) || (change.oldValue?.pageTranslationMode === 'local_only') !==
      (change.newValue?.pageTranslationMode === 'local_only');
    if (captionPolicyChanged) {
      liveSession.handlePrivacyChanged();
    } else if (langChanged) {
      liveSession.handleLanguageChanged();
    }
  }
  if (area !== 'local' || !changes.mbt_notebooklm_payload_v1?.newValue) return;
  void chrome.tabs.query({}).then((tabs) => {
    for (const tab of tabs) {
      if (tab.id && isNotebookPage(tab.url)) {
        chrome.tabs.sendMessage(tab.id, { type: 'NOTEBOOK_PAYLOAD_UPDATED' }).catch(() => {});
      }
    }
  });
});

onSettingsChanged((nextSettings) => {
  notifyWebLearningSettingsUpdated(nextSettings).catch(() => {});
});

void defaultSitePermissions.syncWebLearningContentScript();
chrome.runtime.onInstalled?.addListener((details) => {
  void defaultSitePermissions.syncWebLearningContentScript();
  if (details?.reason === 'install') {
    void chrome.tabs?.create?.({ url: chrome.runtime.getURL('guide.html'), active: true })?.catch?.(() => {});
  }
});
chrome.permissions?.onAdded?.addListener(() => {
  void defaultSitePermissions.syncWebLearningContentScript();
});
chrome.permissions?.onRemoved?.addListener(() => {
  void defaultSitePermissions.syncWebLearningContentScript();
});

chrome.runtime.onMessage.addListener(
  createBackgroundMessageHandler({
    getExtensionUrl: (path) => chrome.runtime.getURL(path),
    liveSession,
    tabs: {
      queryMeetingTabs,
      queryCaptionTabs,
      findPreferredCaptionTab,
      findActiveTab,
      sendMessage: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
      createTab: (options) => chrome.tabs.create(options)
    },
    sidePanel: {
      openForTab: openSidePanelForTab,
      openWithPending: openSidePanelWithPending
    },
    dictionary: {
      lookupCaptionDictionary,
      localizeDictionaryEntry,
      lookupCharacterEntry,
      lookupDictionarySpan,
      translateDictionarySenses,
      lookupShortGlosses,
      lookupDictionaryDetails,
      annotateReadingTexts,
      lookupChineseWordMeaning,
      translateGoogleFast: translateViaGoogleFast
    },
    ai: {
      explainSegment:
        (typeof __DEV_BUILD__ === 'boolean' ? __DEV_BUILD__ : true)
          ? explainSegmentWithGemini
          : async () => {
              throw new Error('Direct Gemini explain is disabled in production builds.');
            },
      ...(typeof __DEV_BUILD__ !== 'boolean' || __DEV_BUILD__ ? { testGeminiApiKey } : {})
    },
    storage: {
      getSettings,
      saveSettings,
      setSiteReadingMode,
      setSiteBlacklist,
      getKnownWords,
      setKnownWord,
      setPendingDictionaryDetails,
      getPendingNotebookLMPayload,
      setPendingNotebookLMPayload,
      setNotebookExportStatus,
      setPendingSettingsFocus
    },
    siteEvents: {
      notifySiteStateUpdated,
      notifyVocabularyUpdated: async () => {
        chrome.runtime.sendMessage({ type: 'VOCABULARY_UPDATED' }).catch(() => {});
      },
      notifyNotebookExportStatus: async (status) => {
        chrome.runtime.sendMessage({ type: 'NOTEBOOK_EXPORT_STATUS', status }).catch(() => {});
      }
    },
    pageTranslation: {
      coordinate: coordinatePageTranslation,
      commitLocal: commitLocalPageTranslation,
      cancel: cancelPageTranslationRequest,
      checkLocalAvailability: checkLocalTranslatorAvailability,
      openInSidePanel: openTranslateInSidePanel,
      getCacheStats: getPageTranslationCacheStats,
      clearCache: clearPageTranslationCache,
      forwardToSender: (senderTabId, update) => {
        const sent = senderTabId
          ? chrome.tabs.sendMessage(senderTabId, update)
          : chrome.runtime.sendMessage(update);
        sent.catch(() => {});
      }
    },
    vocabulary: {
      list: listVocabularyItems,
      search: searchVocabularyItems,
      save: saveVocabularyItem,
      check: checkVocabularySaved,
      remove: removeVocabularyItem,
      importItems: importVocabularyItems
    }
  })
);
