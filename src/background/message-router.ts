import { detectCaptionPlatformFromUrl } from '../shared/caption-platforms';
import { toSimplifiedKey } from '../shared/chinese-nlp';
import { pickCaptionSettings } from '../shared/content-settings';
import { buildMarkdownExport, buildNotebookLMSource } from '../shared/exporter';
import { defaultSitePermissions } from '../shared/site-permissions';
import { buildUnifiedConsentPatch } from '../shared/storage';
import {
  getReadingModeForHost,
  isActiveReadingMode,
  isHostBlacklisted,
  isPageTranslationMode,
  isValidNotebookLMUrl,
  normalizeNotebookLMUrl,
  normalizeSiteHostname,
  pickWebLearningPublicSettings,
  type ExtensionSettings,
  type MeetingSession,
  type NotebookExportStatus,
  type PendingDictionaryDetails,
  type PendingNotebookLMPayload,
  type ReadingMode,
  type RuntimeMessage,
  type UiLocale
} from '../shared/types';
import type {
  checkVocabularySaved,
  importVocabularyItems,
  listVocabularyItems,
  removeVocabularyItem,
  saveVocabularyItem,
  searchVocabularyItems
} from '../shared/vocabulary-db';
import {
  exportVocabularyToCsv,
  exportVocabularyToJson,
  formatVocabularyForNotebookLM,
  parseAndValidateVocabularyImport
} from '../shared/vocabulary-io';
import type {
  annotateReadingTexts,
  localizeDictionaryEntry,
  lookupCaptionDictionary,
  lookupCharacterEntry,
  lookupDictionaryDetails,
  lookupDictionarySpan,
  lookupShortGlosses,
  translateDictionarySenses
} from './caption-dictionary';
import {
  buildContentSettingsUpdate,
  isCaptionPage,
  isExtensionSender,
  isNotebookPage,
  isSidePanelSender
} from './content-settings-guard';
import type {
  explainSegmentWithGemini,
  lookupChineseWordMeaning,
  testGeminiApiKey,
  translateViaGoogleFast
} from './gemini';
import type { LiveSessionEngine } from './live-session-engine';
import type {
  cancelPageTranslationRequest,
  checkLocalTranslatorAvailability,
  clearPageTranslationCache,
  commitLocalPageTranslation,
  coordinatePageTranslation,
  getPageTranslationCacheStats,
  openTranslateInSidePanel
} from './page-translator-coordinator';

const UNHANDLED = Symbol('UNHANDLED');

type DomainDispatcher = (
  message: RuntimeMessage,
  sender: chrome.runtime.MessageSender
) => Promise<unknown> | typeof UNHANDLED;

const IGNORED_MESSAGE_TYPES = new Set<string>([
  'PAGE_TRANSLATION_PROGRESS',
  'PAGE_TRANSLATION_STREAM',
  'PAGE_TRANSLATION_REQUESTED',
  'SETTINGS_FOCUS_REQUESTED',
  'DICTIONARY_DETAILS_REQUESTED',
  'DICTIONARY_DETAILS_OPENED'
]);

export interface BackgroundMessageRouterDeps {
  getExtensionUrl(path: string): string;
  liveSession: Pick<
    LiveSessionEngine,
    | 'upsertSegment'
    | 'retryUntranslatedSegments'
    | 'getSessionState'
    | 'getArchive'
    | 'deleteArchivedSession'
    | 'renameSession'
    | 'clearSession'
    | 'generateSummary'
    | 'ensureSession'
    | 'runStandaloneDemo'
  >;
  tabs: {
    queryMeetingTabs(): Promise<chrome.tabs.Tab[]>;
    queryCaptionTabs(): Promise<chrome.tabs.Tab[]>;
    findPreferredCaptionTab(): Promise<chrome.tabs.Tab | undefined>;
    findActiveTab(): Promise<chrome.tabs.Tab | undefined>;
    sendMessage<T = unknown>(tabId: number, message: RuntimeMessage): Promise<T>;
    createTab(options: { url: string; active: boolean }): Promise<unknown>;
  };
  sidePanel: {
    openForTab(senderTabId?: number): Promise<void>;
    openWithPending<T>(options: {
      senderTabId?: number;
      payload: T;
      persistPending: (payload: T) => Promise<void>;
      message: RuntimeMessage;
    }): Promise<void>;
  };
  dictionary: {
    lookupCaptionDictionary: typeof lookupCaptionDictionary;
    localizeDictionaryEntry: typeof localizeDictionaryEntry;
    lookupCharacterEntry: typeof lookupCharacterEntry;
    lookupDictionarySpan: typeof lookupDictionarySpan;
    translateDictionarySenses: typeof translateDictionarySenses;
    lookupShortGlosses: typeof lookupShortGlosses;
    lookupDictionaryDetails: typeof lookupDictionaryDetails;
    annotateReadingTexts: typeof annotateReadingTexts;
    lookupChineseWordMeaning: typeof lookupChineseWordMeaning;
    translateGoogleFast: typeof translateViaGoogleFast;
  };
  ai: {
    explainSegment: typeof explainSegmentWithGemini;
    testGeminiApiKey?: typeof testGeminiApiKey;
  };
  storage: {
    getSettings(): Promise<ExtensionSettings>;
    saveSettings(patch: Partial<ExtensionSettings>): Promise<unknown>;
    setSiteReadingMode(hostname: string, mode: ReadingMode): Promise<ExtensionSettings>;
    setSiteBlacklist(hostname: string, blacklisted: boolean): Promise<ExtensionSettings>;
    getKnownWords(): Promise<string[]>;
    setKnownWord(word: string, known: boolean): Promise<string[]>;
    setPendingDictionaryDetails(payload: PendingDictionaryDetails): Promise<void>;
    getPendingNotebookLMPayload(): Promise<PendingNotebookLMPayload | null>;
    setPendingNotebookLMPayload(payload: PendingNotebookLMPayload | null): Promise<void>;
    setNotebookExportStatus(status: NotebookExportStatus | null): Promise<void>;
    setPendingSettingsFocus(section: 'page_translation' | 'ai'): Promise<void>;
  };
  siteEvents: {
    notifySiteStateUpdated(
      hostname: string,
      readingMode: ReadingMode,
      blacklisted: boolean
    ): Promise<void>;
    notifyVocabularyUpdated(): Promise<void>;
    notifyNotebookExportStatus(status: NotebookExportStatus): Promise<void>;
  };
  pageTranslation: {
    coordinate: typeof coordinatePageTranslation;
    commitLocal: typeof commitLocalPageTranslation;
    cancel: typeof cancelPageTranslationRequest;
    checkLocalAvailability: typeof checkLocalTranslatorAvailability;
    openInSidePanel: typeof openTranslateInSidePanel;
    getCacheStats: typeof getPageTranslationCacheStats;
    clearCache: typeof clearPageTranslationCache;
    forwardToSender(senderTabId: number | undefined, update: RuntimeMessage): void;
  };
  vocabulary: {
    list: typeof listVocabularyItems;
    search: typeof searchVocabularyItems;
    save: typeof saveVocabularyItem;
    check: typeof checkVocabularySaved;
    remove: typeof removeVocabularyItem;
    importItems: typeof importVocabularyItems;
  };
}

function isPassThroughMessage(message: RuntimeMessage): boolean {
  return (
    message.type.startsWith('OFFSCREEN_') ||
    message.type.startsWith('SIDEPANEL_') ||
    IGNORED_MESSAGE_TYPES.has(message.type)
  );
}

function localizeOfflineEntry(
  dictionary: BackgroundMessageRouterDeps['dictionary'],
  entry: Parameters<typeof localizeDictionaryEntry>[0],
  targetLang: string
) {
  return dictionary.localizeDictionaryEntry(entry, targetLang, async () => {
    throw new Error('Offline lookup');
  });
}

function localizeOnlineEntry(
  dictionary: BackgroundMessageRouterDeps['dictionary'],
  entry: Parameters<typeof localizeDictionaryEntry>[0],
  targetLang: string,
  signal: AbortSignal
) {
  return dictionary.localizeDictionaryEntry(
    entry,
    targetLang,
    async (text, sourceLang) =>
      (await dictionary.translateGoogleFast(text, targetLang, false, sourceLang, signal)).translatedText
  );
}

function createSampleNotebookSession(locale: UiLocale = 'vi'): MeetingSession {
  const now = Date.now();
  const isEn = locale === 'en';
  return {
    id: `sample-${now}`,
    meetingCode: 'test-meeting',
    title: isEn ? 'Sample test meeting' : 'Cuộc họp kiểm thử',
    startedAt: now - 60000,
    updatedAt: now,
    segments: [
      {
        id: 's1',
        meetingCode: 'test-meeting',
        speaker: 'Speaker A',
        sourceText: '大家早安，我們今天主要討論產品上線的時程。',
        translatedText: isEn
          ? 'Good morning everyone, today we are discussing the product launch timeline.'
          : 'Chào buổi sáng mọi người, hôm nay chúng ta thảo luận lịch trình ra mắt sản phẩm.',
        isFinal: true,
        status: 'done',
        timestamp: now - 45000
      },
      {
        id: 's2',
        meetingCode: 'test-meeting',
        speaker: 'Speaker B',
        sourceText: '目前測試結果非常穩定，下週三可以正式部署。',
        translatedText: isEn
          ? 'Testing results are very stable right now, and we can officially deploy next Wednesday.'
          : 'Hiện tại kết quả kiểm thử rất ổn định, thứ Tư tuần sau có thể triển khai chính thức.',
        isFinal: true,
        status: 'done',
        timestamp: now - 20000
      }
    ]
  };
}

function createLiveSessionDispatcher(deps: BackgroundMessageRouterDeps): DomainDispatcher {
  return (message, sender) => {
    switch (message.type) {
      case 'CAPTION_SEGMENT_UPSERT':
        return deps.liveSession.upsertSegment({
          ...message.segment,
          sourceHost: normalizeSiteHostname(sender.tab?.url || sender.url || '') ?? undefined
        }).then(() => ({ ok: true }));

      case 'RETRY_TRANSLATION':
        return deps.liveSession.retryUntranslatedSegments().then(() => ({ ok: true }));

      case 'GET_SESSION_STATE':
        return deps.liveSession.getSessionState(message.meetingCode).then((state) => ({
          ok: true,
          ...state
        }));

      case 'GET_SESSION_ARCHIVE':
        return deps.liveSession.getArchive().then((archive) => ({ ok: true, archive }));

      case 'DELETE_ARCHIVED_SESSION':
        return deps.liveSession
          .deleteArchivedSession(message.sessionId)
          .then((archive) => ({ ok: true, archive }));

      case 'RENAME_SESSION':
        return deps.liveSession.renameSession(message.sessionId, message.title);

      case 'CLEAR_SESSION':
        return deps.liveSession
          .clearSession(message.meetingCode)
          .then((session) => ({ ok: true, session }));

      case 'OPEN_SIDE_PANEL':
        return deps.sidePanel.openForTab(sender.tab?.id).then(() => ({ ok: true }));

      case 'GENERATE_SUMMARY':
        if (!isSidePanelSender(sender.url, deps.getExtensionUrl('sidepanel.html'))) {
          return Promise.resolve({ ok: false });
        }
        return deps.liveSession
          .generateSummary({
            meetingCode: message.meetingCode,
            sessionId: message.sessionId,
            confirmed: message.confirmed
          })
          .then((result) => ({ ok: true, ...result }));

      case 'EXPLAIN_SEGMENT':
        return (async () => {
          const settings = await deps.storage.getSettings();
          if (!isSidePanelSender(sender.url, deps.getExtensionUrl('sidepanel.html'))) {
            return { ok: false, error: 'Open Duno to explain a caption.' };
          }
          if (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) {
            const hosts = message.sourceHosts ?? [];
            if ((settings.siteBlacklist.length || settings.localOnlySites?.length) &&
                (!hosts.length || hosts.some(host => !host || isHostBlacklisted(settings, host) ||
                  isHostBlacklisted({ siteBlacklist: settings.localOnlySites ?? [] }, host)))) {
              return { ok: false, error: 'Local Only' };
            }
            const result = await deps.pageTranslation.coordinate({
              type: 'TRANSLATE_PAGE_TEXT', requestId: crypto.randomUUID(),
              text: message.sourceText, explain: true, fromCaptionSurface: true
            }, settings, hosts[0]);
            return result.ok ? { ok: true, explanation: result.translatedText } : result;
          }
          const explanation = await deps.ai.explainSegment(
            message.sourceText,
            message.contextText,
            settings
          );
          return { ok: true, explanation };
        })();

      case 'INJECT_DEMO_CAPTIONS':
        return (async () => {
          const meetingTabs = await deps.tabs.queryMeetingTabs();
          const targetTab = meetingTabs.find((t) => t.active && t.id) || meetingTabs.find((t) => t.id);
          if (targetTab?.id) {
            await deps.tabs
              .sendMessage(targetTab.id, { type: 'INJECT_DEMO_CAPTIONS' })
              .catch(async () => {
                await deps.liveSession.runStandaloneDemo();
              });
            return { ok: true, mode: 'meet_tab' };
          }
          await deps.liveSession.runStandaloneDemo();
          return { ok: true, mode: 'standalone' };
        })();

      case 'TOGGLE_MEET_CC':
        return (async () => {
          const activeTab = await deps.tabs.findPreferredCaptionTab();
          if (!activeTab?.id) {
            return { ok: false, hasMeetTab: false };
          }
          const r = await deps.tabs
            .sendMessage<{ ok?: boolean } | null>(activeTab.id, { type: 'TOGGLE_MEET_CC' })
            .catch(() => null);
          return { ok: Boolean(r?.ok), hasMeetTab: true };
        })();

      case 'GET_MEET_STATUS':
        return (async () => {
          const activeTab = await deps.tabs.findPreferredCaptionTab();
          if (!activeTab?.id) {
            return {
              ok: true,
              hasMeetTab: false,
              inRoom: false,
              captionDetected: false,
              meetingCode: '',
              platform: 'meet'
            };
          }
          const r = await deps.tabs
            .sendMessage<{
              platform?: string;
              inRoom?: boolean;
              captionDetected?: boolean;
              meetingCode?: string;
            } | null>(activeTab.id, { type: 'GET_MEET_STATUS' })
            .catch(() => null);
          const platform = r?.platform || detectCaptionPlatformFromUrl(activeTab.url);
          return {
            ok: true,
            hasMeetTab: true,
            inRoom: Boolean(r?.inRoom),
            captionDetected: Boolean(r?.captionDetected),
            meetingCode: r?.meetingCode || '',
            platform
          };
        })();

      case 'RESET_OVERLAY_POSITION':
        return (async () => {
          const tabs = await deps.tabs.queryCaptionTabs();
          for (const tab of tabs) {
            if (tab.id) {
              deps.tabs.sendMessage(tab.id, { type: 'RESET_OVERLAY_POSITION' }).catch(() => {});
            }
          }
          return { ok: true };
        })();

      default:
        return UNHANDLED;
    }
  };
}

let lookupController = new AbortController();

export function cancelOnlineLookups(): void {
  lookupController.abort();
  lookupController = new AbortController();
}

// Chrome can report different hosts for a frame and the top-level tab.
// A block on either takes precedence over Local Only, then ordinary access.
function policyHost(settings: ExtensionSettings, tab: string | null, frame: string | null): string | null {
  if (!tab || !frame || tab === frame) return tab || frame;
  if (isHostBlacklisted(settings, tab)) return tab;
  if (isHostBlacklisted(settings, frame)) return frame;
  return isHostBlacklisted({ siteBlacklist: settings.localOnlySites ?? [] }, frame) ? frame : tab;
}

function canTranslateLookup(settings: ExtensionSettings, sender: chrome.runtime.MessageSender): boolean {
  if (settings.pageOnlineConsent !== true || settings.pageTranslationMode === 'local_only') return false;
  const host = policyHost(settings, normalizeSiteHostname(sender.tab?.url || ''),
    normalizeSiteHostname(sender.url || ''));
  if (!host) return !settings.localOnlySites?.length && !settings.siteBlacklist?.length;
  return !isHostBlacklisted(settings, host) &&
    !isHostBlacklisted({ siteBlacklist: settings.localOnlySites ?? [] }, host);
}

function createDictionaryAndSiteDispatcher(deps: BackgroundMessageRouterDeps): DomainDispatcher {
  return (message, sender) => {
    // Capture before awaiting storage or dictionary assets so an old permission
    // cannot start a new request after the user revokes it.
    const signal = lookupController.signal;
    switch (message.type) {
      case 'OPEN_DICTIONARY_DETAILS':
        return Promise.resolve({ ok: false });

      case 'LOOKUP_WORD':
        return (async () => {
          const settings = await deps.storage.getSettings();
          const targetLang = message.targetLang || settings.targetLang || 'en';
          const uiLocale = settings.uiLocale || 'vi';
          const dictionaryEntry = await deps.dictionary
            .lookupCaptionDictionary(message.word, message.candidates, uiLocale)
            .catch(() => undefined);
          if (dictionaryEntry) {
            if (message.offlineOnly || !canTranslateLookup(settings, sender)) {
              const offlineEntry = targetLang.startsWith('vi')
                ? dictionaryEntry
                : await localizeOfflineEntry(deps.dictionary, dictionaryEntry, targetLang);
              return { ok: true, ...offlineEntry };
            }
            const localized = await localizeOnlineEntry(
              deps.dictionary,
              dictionaryEntry,
              targetLang,
              signal
            );
            return { ok: true, ...localized };
          }
          if (message.offlineOnly || !canTranslateLookup(settings, sender)) {
            const character = await deps.dictionary
              .lookupCharacterEntry(message.word)
              .catch(() => undefined);
            return character ? { ok: true, character } : { ok: false, error: 'Not found' };
          }
          const res = await deps.dictionary.lookupChineseWordMeaning(message.word, targetLang, signal);
          return { ok: true, ...res };
        })();

      case 'LOOKUP_SPAN':
        return (async () => {
          const settings = await deps.storage.getSettings();
          const match = await deps.dictionary
            .lookupDictionarySpan(message.text, message.anchorOffset, settings.uiLocale || 'vi')
            .catch(() => undefined);
          return match ? { ok: true, match } : { ok: false, error: 'Not found' };
        })();

      case 'LOOKUP_CHARACTER':
        return (async () => {
          const character = await deps.dictionary
            .lookupCharacterEntry(message.char)
            .catch(() => undefined);
          return character
            ? { ok: true, character }
            : { ok: false, error: 'Character unavailable' };
        })();

      case 'TRANSLATE_DICTIONARY_SENSES':
        return (async () => {
          const settings = await deps.storage.getSettings();
          const targetLang = message.targetLang || settings.targetLang || 'en';
          if (!canTranslateLookup(settings, sender)) return { ok: false, error: 'Local Only' };
          const senses = await deps.dictionary.translateDictionarySenses(
            message.word,
            message.pinyin,
            async (text) =>
              (await deps.dictionary.translateGoogleFast(text, targetLang, false, 'en', signal))
                .translatedText
          );
          return { ok: true, senses };
        })();

      case 'LOOKUP_WORD_GLOSSES':
        return (async () => {
          const settings = await deps.storage.getSettings();
          const targetLang = message.targetLang || settings.targetLang || 'en';
          const words = Array.isArray(message.words)
            ? message.words
                .filter((entry) => typeof entry?.word === 'string' && entry.word.trim().length > 0)
                .slice(0, 24)
            : [];
          const glosses = await deps.dictionary.lookupShortGlosses(
            words,
            targetLang,
            async (batchWords, lang) => {
              if (!canTranslateLookup(settings, sender)) return [];
              const res = await deps.dictionary.translateGoogleFast(
                batchWords.join('\n'),
                lang,
                false,
                'zh-TW',
                signal
              );
              return res.translatedText
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean);
            }
          );
          return { ok: true, glosses };
        })();

      case 'LOOKUP_DICTIONARY_DETAILS':
        return Promise.resolve({ ok: false });

      case 'ANNOTATE_READING_TEXT':
        return (async () => {
          const texts = Array.isArray(message.texts)
            ? message.texts.filter((item): item is string => typeof item === 'string').slice(0, 128)
            : [];
          const mode = isActiveReadingMode(message.mode) ? message.mode : 'pinyin';
          const annotations = await deps.dictionary.annotateReadingTexts(texts, mode);
          return { ok: true, annotations };
        })();

      case 'GET_ACTIVE_SITE_STATE':
        return (async () => {
          const activeTab = await deps.tabs.findActiveTab();
          const url = activeTab?.url || '';
          const hostname = normalizeSiteHostname(url);
          const supported = Boolean(hostname);
          const settings = await deps.storage.getSettings();
          const hasSiteAccess = supported
            ? await defaultSitePermissions.hasSiteAccess(url)
            : false;
          return {
            ok: true,
            hostname,
            url,
            supported,
            tabId: activeTab?.id ?? null,
            hasSiteAccess,
            readingMode: getReadingModeForHost(settings, hostname),
            blacklisted: isHostBlacklisted(settings, hostname)
          };
        })();

      case 'SET_SITE_READING_MODE':
        return (async () => {
          const hostname = normalizeSiteHostname(message.hostname);
          if (!hostname) return { ok: false, error: 'Unsupported site' };
          const nextSettings = await deps.storage.setSiteReadingMode(hostname, message.mode);
          const readingMode = getReadingModeForHost(nextSettings, hostname);
          const blacklisted = isHostBlacklisted(nextSettings, hostname);
          await deps.siteEvents.notifySiteStateUpdated(hostname, readingMode, blacklisted);
          return { ok: true, hostname, readingMode, blacklisted };
        })();

      case 'SET_SITE_BLACKLIST':
        return (async () => {
          const hostname = normalizeSiteHostname(message.hostname);
          if (!hostname) return { ok: false, error: 'Unsupported site' };
          const nextSettings = await deps.storage.setSiteBlacklist(
            hostname,
            Boolean(message.blacklisted)
          );
          const readingMode = getReadingModeForHost(nextSettings, hostname);
          const blacklisted = isHostBlacklisted(nextSettings, hostname);
          await deps.siteEvents.notifySiteStateUpdated(hostname, readingMode, blacklisted);
          return { ok: true, hostname, readingMode, blacklisted };
        })();

      default:
        return UNHANDLED;
    }
  };
}

function createPageTranslationDispatcher(deps: BackgroundMessageRouterDeps): DomainDispatcher {
  return (message, sender) => {
    const sidePanelUrl = deps.getExtensionUrl('sidepanel.html');

    switch (message.type) {
      case 'TRANSLATE_PAGE_TEXT':
        return (async () => {
          const frame = normalizeSiteHostname(sender.url || '');
          let tab = normalizeSiteHostname(sender.tab?.url || '');
          if (!tab && !frame) tab = normalizeSiteHostname((await deps.tabs.findActiveTab())?.url || '');
          const settings = await deps.storage.getSettings();
          const site = policyHost(settings, tab, frame);
          const forward = (update: RuntimeMessage) =>
            deps.pageTranslation.forwardToSender(sender.tab?.id, update);
          return deps.pageTranslation.coordinate(
            message,
            settings,
            site ?? '',
            (provider) => {
              forward({ type: 'PAGE_TRANSLATION_PROGRESS', requestId: message.requestId, provider });
            },
            isSidePanelSender(sender.url, sidePanelUrl),
            (streamUpdate) => {
              forward({
                type: 'PAGE_TRANSLATION_STREAM',
                requestId: message.requestId,
                ...streamUpdate
              });
            }
          );
        })();

      case 'COMMIT_LOCAL_PAGE_TRANSLATION':
        return (async () => {
          if (!isSidePanelSender(sender.url, sidePanelUrl)) {
            return { ok: false };
          }
          const site =
            normalizeSiteHostname(sender.tab?.url || '') ||
            normalizeSiteHostname((await deps.tabs.findActiveTab())?.url || '');
          const settings = await deps.storage.getSettings();
          return deps.pageTranslation.commitLocal(message, settings, site ?? '');
        })();

      case 'CANCEL_PAGE_TRANSLATION':
        deps.pageTranslation.cancel(message.requestId);
        return Promise.resolve({ ok: true });

      case 'CHECK_LOCAL_TRANSLATOR':
        return (async () => {
          const settings = await deps.storage.getSettings();
          const sourceLanguage = message.sourceLanguage || settings.sourceLang;
          const targetLanguage = message.targetLanguage || settings.targetLang;
          const probe = await deps.pageTranslation.checkLocalAvailability(
            sourceLanguage,
            targetLanguage
          );
          return { ok: true, ...probe };
        })();

      case 'OPEN_TRANSLATE_IN_SIDEPANEL':
        return deps.pageTranslation
          .openInSidePanel(message, sender.tab?.id)
          .then(() => ({ ok: true }));

      case 'GET_PAGE_TRANSLATION_CACHE_STATS':
        return deps.pageTranslation.getCacheStats();

      case 'CLEAR_PAGE_TRANSLATION_CACHE':
        return deps.pageTranslation.clearCache();

      default:
        return UNHANDLED;
    }
  };
}

function createVocabularyDispatcher(deps: BackgroundMessageRouterDeps): DomainDispatcher {
  return (message) => {
    switch (message.type) {
      case 'KNOWN_WORDS_LIST':
        return deps.storage.getKnownWords().then((words) => ({ ok: true, words }));

      case 'KNOWN_WORD_SET':
        return (async () => {
          if (
            typeof message.word !== 'string' ||
            !message.word.trim() ||
            typeof message.known !== 'boolean'
          ) {
            return { ok: false };
          }
          const words = await deps.storage.setKnownWord(
            toSimplifiedKey(message.word.trim()),
            message.known
          );
          return { ok: true, words };
        })();

      case 'VOCABULARY_LIST':
        return (async () => {
          const items = message.query?.trim()
            ? await deps.vocabulary.search(message.query)
            : await deps.vocabulary.list();
          return { ok: true, items };
        })();

      case 'VOCABULARY_SAVE':
        return (async () => {
          const settings = await deps.storage.getSettings();
          const captureSourceUrl = Boolean(settings.vocabCaptureSourceUrl);
          const res = await deps.vocabulary.save(message.item, { captureSourceUrl });
          if (!res.duplicate) {
            await deps.siteEvents.notifyVocabularyUpdated();
          }
          return {
            ok: true,
            saved: true,
            duplicate: res.duplicate,
            item: res.item
          };
        })();

      case 'VOCABULARY_CHECK':
        return deps.vocabulary
          .check({
            word: message.word,
            traditional: message.traditional,
            simplified: message.simplified,
            pinyin: message.pinyin,
            meaning: message.meaning
          })
          .then((res) => ({
            ok: true,
            saved: res.saved,
            ...(res.item ? { item: res.item } : {})
          }));

      case 'VOCABULARY_REMOVE':
        return (async () => {
          const removed = await deps.vocabulary.remove({
            id: message.id,
            dedupKey: message.dedupKey,
            word: message.word,
            traditional: message.traditional,
            simplified: message.simplified,
            pinyin: message.pinyin,
            meaning: message.meaning
          });
          if (removed) {
            await deps.siteEvents.notifyVocabularyUpdated();
          }
          return { ok: true, removed };
        })();

      case 'VOCABULARY_EXPORT':
        return (async () => {
          const items = await deps.vocabulary.list();
          const format = message.format === 'csv' ? 'csv' : 'json';
          const now = new Date();
          const dateTag = now.toISOString().slice(0, 10);
          const content =
            format === 'csv' ? exportVocabularyToCsv(items) : exportVocabularyToJson(items, now);
          return {
            ok: true,
            format,
            content,
            filename: `vocabulary-${dateTag}.${format}`,
            itemCount: items.length
          };
        })();

      case 'VOCABULARY_IMPORT':
        return (async () => {
          const format = message.format === 'csv' ? 'csv' : 'json';
          const existing = await deps.vocabulary.list();
          const preview = parseAndValidateVocabularyImport(message.content, format, existing);
          if (preview.validItems.length === 0 && preview.errorCount > 0) {
            return {
              ok: false,
              error: preview.errors[0]?.message || 'Malformed vocabulary import',
              addedCount: 0,
              duplicateCount: preview.duplicateCount,
              errorCount: preview.errorCount,
              errors: preview.errors
            };
          }
          const imported = await deps.vocabulary.importItems(preview.validItems);
          const totalDuplicates = preview.duplicateCount + imported.duplicateCount;
          if (imported.added.length > 0) {
            await deps.siteEvents.notifyVocabularyUpdated();
          }
          return {
            ok: true,
            addedCount: imported.added.length,
            duplicateCount: totalDuplicates,
            errorCount: preview.errorCount,
            errors: preview.errors,
            items: imported.added
          };
        })();

      default:
        return UNHANDLED;
    }
  };
}

function createContentSettingsAndNotebookDispatcher(
  deps: BackgroundMessageRouterDeps
): DomainDispatcher {
  return (message, sender) => {
    if ((typeof __DEV_BUILD__ !== 'boolean' || __DEV_BUILD__) && message.type === 'TEST_GEMINI_KEY') {
      return (async () => {
        if (!deps.ai.testGeminiApiKey || !isExtensionSender(sender.url, deps.getExtensionUrl(''))) {
          return { ok: false };
        }
        const key = (await deps.storage.getSettings()).geminiKeys?.find(
          (item) => item.id === message.keyId && item.enabled
        );
        if (!key) {
          return { ok: false, error: 'Enable a saved key.', latencyMs: 0 };
        }
        const started = Date.now();
        try {
          return await deps.ai.testGeminiApiKey(key.apiKey, message.model);
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : 'Check connectivity.',
            latencyMs: Date.now() - started
          };
        }
      })();
    }

    switch (message.type) {
      case 'PREPARE_NOTEBOOKLM':
        return (async () => {
          // Prefer the exact session snapshot visible in Side Panel so captions are never lost.
          let sessionToExport: MeetingSession | null =
            message.sessionSnapshot && message.sessionSnapshot.segments?.length > 0
              ? message.sessionSnapshot
              : null;

          if (!sessionToExport) {
            const archive = await deps.liveSession.getArchive();
            if (message.sessionId) {
              sessionToExport = archive.find((s) => s.id === message.sessionId) || null;
            }
            if (!sessionToExport && message.meetingCode) {
              sessionToExport = archive.find((s) => s.meetingCode === message.meetingCode) || null;
            }
            if (!sessionToExport) {
              const current = await deps.liveSession.ensureSession(message.meetingCode);
              if (current.segments.length > 0) {
                sessionToExport = current;
              } else if (archive.length > 0 && archive[0].segments.length > 0) {
                sessionToExport = archive[0];
              }
            }
          }

          const settings = await deps.storage.getSettings();
          if (!sessionToExport || sessionToExport.segments.length === 0) {
            if (message.useSampleIfEmpty) {
              sessionToExport = createSampleNotebookSession(settings.uiLocale);
            } else {
              throw new Error('EMPTY_SESSION');
            }
          }

          const rawTargetUrl = normalizeNotebookLMUrl(
            message.targetNotebookUrl ?? settings.defaultNotebookUrl ?? ''
          );
          if (!isValidNotebookLMUrl(rawTargetUrl)) {
            throw new Error('MISSING_DEFAULT_NOTEBOOK');
          }

          const exportOptions = {
            includePinyin:
              message.exportOptions?.includePinyin ?? settings.exportIncludePinyin ?? false,
            includeTranslation:
              message.exportOptions?.includeTranslation ?? settings.exportIncludeTranslation ?? true,
            locale: message.exportOptions?.locale ?? settings.uiLocale ?? 'vi'
          };

          const { title, content } = buildNotebookLMSource(sessionToExport, [], exportOptions);
          const mdContent = buildMarkdownExport(sessionToExport, [], exportOptions);
          const payload: PendingNotebookLMPayload = {
            id: `nblm-${Date.now()}`,
            title,
            meetingCode: sessionToExport.meetingCode,
            content,
            sessionSnapshot: sessionToExport,
            exportOptions,
            segmentCount: sessionToExport.segments.length,
            targetMode: 'saved_notebook',
            targetNotebookUrl: rawTargetUrl,
            autoTriggered: false,
            createdAt: Date.now()
          };
          await deps.storage.setPendingNotebookLMPayload(payload);
          await deps.tabs.createTab({ url: rawTargetUrl, active: true });

          return {
            ok: true,
            title,
            content,
            mdContent,
            fileName: `meet-${sessionToExport.meetingCode}-${new Date(sessionToExport.startedAt)
              .toISOString()
              .slice(0, 10)}.txt`
          };
        })();

      case 'PREPARE_VOCAB_NOTEBOOKLM':
        return (async () => {
          if (!isExtensionSender(sender.url, deps.getExtensionUrl(''))) {
            return { ok: false };
          }
          const snapshotItems =
            Array.isArray(message.items) && message.items.length > 0 ? message.items : null;
          const items = snapshotItems ?? (await deps.vocabulary.list());
          if (!items || items.length === 0) {
            throw new Error('EMPTY_VOCABULARY');
          }

          const settings = await deps.storage.getSettings();
          const rawTargetUrl = normalizeNotebookLMUrl(
            message.targetNotebookUrl ?? settings.vocabNotebookUrl ?? ''
          );
          if (!isValidNotebookLMUrl(rawTargetUrl)) {
            throw new Error('MISSING_VOCAB_NOTEBOOK');
          }

          const locale: UiLocale = settings.uiLocale ?? 'vi';
          const { title, content } = formatVocabularyForNotebookLM(items, locale);
          const payload: PendingNotebookLMPayload = {
            id: `nblm-vocab-${Date.now()}`,
            kind: 'vocabulary',
            title,
            meetingCode: 'vocabulary',
            content,
            exportOptions: { locale },
            segmentCount: items.length,
            targetMode: 'saved_notebook',
            targetNotebookUrl: rawTargetUrl,
            autoTriggered: false,
            createdAt: Date.now()
          };
          await deps.storage.setPendingNotebookLMPayload(payload);
          await deps.tabs.createTab({ url: rawTargetUrl, active: true });

          return {
            ok: true,
            title,
            content,
            itemCount: items.length
          };
        })();

      case 'UPDATE_CONTENT_SETTINGS':
        return (async () => {
          const update = await buildContentSettingsUpdate(
            message.patch,
            sender.url,
            deps.storage.getSettings
          );
          if (!update) return { ok: false };
          await deps.storage.saveSettings(update);
          return { ok: true };
        })();

      case 'CLEAR_NOTEBOOK_PAYLOAD':
        return (async () => {
          if (!isNotebookPage(sender.url)) return { ok: false };
          await deps.storage.setPendingNotebookLMPayload(null);
          return { ok: true };
        })();

      case 'NOTEBOOK_EXPORT_STATUS':
        return (async () => {
          if (!isNotebookPage(sender.url)) return { ok: false };
          const raw = message.status;
          if (
            !raw ||
            typeof raw !== 'object' ||
            typeof raw.payloadId !== 'string' ||
            !raw.payloadId.trim() ||
            (raw.kind !== 'captions' && raw.kind !== 'vocabulary') ||
            (raw.state !== 'progress' &&
              raw.state !== 'success' &&
              raw.state !== 'fallback' &&
              raw.state !== 'error') ||
            typeof raw.message !== 'string' ||
            typeof raw.timestamp !== 'number' ||
            !Number.isFinite(raw.timestamp)
          ) {
            return { ok: false, error: 'Invalid status' };
          }
          const status: NotebookExportStatus = {
            payloadId: raw.payloadId,
            kind: raw.kind,
            state: raw.state,
            message: raw.message,
            timestamp: raw.timestamp
          };
          await deps.storage.setNotebookExportStatus(status);
          await deps.siteEvents.notifyNotebookExportStatus(status);
          return { ok: true };
        })();

      case 'GET_CAPTION_SETTINGS':
        return (async () => {
          if (!isCaptionPage(sender.url)) return { ok: false };
          return { ok: true, settings: pickCaptionSettings(await deps.storage.getSettings()) };
        })();

      case 'GET_NOTEBOOK_STATE':
        return (async () => {
          if (!isNotebookPage(sender.url)) return { ok: false };
          const { savedNotebooks = [], uiLocale = 'vi' } = await deps.storage.getSettings();
          return {
            ok: true,
            uiLocale,
            savedNotebooks: savedNotebooks.map(({ id, title, url }) => ({ id, title, url })),
            payload: await deps.storage.getPendingNotebookLMPayload()
          };
        })();

      case 'GET_WEB_LEARNING_SETTINGS':
        return deps.storage.getSettings().then((settings) => ({
          ok: true,
          settings: pickWebLearningPublicSettings(settings)
        }));

      case 'GRANT_ONLINE_TRANSLATION_CONSENT':
        return (async () => {
          if (
            typeof chrome !== 'undefined' &&
            chrome.runtime?.id &&
            sender.id &&
            sender.id !== chrome.runtime.id
          ) {
            return { ok: false, error: 'Unauthorized sender' };
          }
          const senderUrl = sender.url ?? '';
          const allowedSender =
            isExtensionSender(senderUrl, deps.getExtensionUrl('')) ||
            /^https?:\/\//i.test(senderUrl);
          if (!allowedSender) {
            return { ok: false, error: 'Unauthorized sender' };
          }
          const current = await deps.storage.getSettings();
          const origin = current.hostedAiBaseUrl?.trim() || undefined;
          const consentPatch = buildUnifiedConsentPatch(true, origin);
          const patch: Partial<ExtensionSettings> = isPageTranslationMode(message.pageTranslationMode)
            ? { ...consentPatch, pageTranslationMode: message.pageTranslationMode }
            : consentPatch;
          const saved = await deps.storage.saveSettings(patch);
          const updated =
            saved && typeof saved === 'object'
              ? (saved as ExtensionSettings)
              : await deps.storage.getSettings();
          return { ok: true, settings: pickWebLearningPublicSettings(updated) };
        })();

      case 'OPEN_SETTINGS_IN_SIDEPANEL':
        return (async () => {
          if (message.section !== 'page_translation' && message.section !== 'ai') {
            return { ok: false, error: 'Invalid settings section' };
          }
          await deps.sidePanel.openWithPending({
            senderTabId: sender.tab?.id,
            payload: message.section,
            persistPending: deps.storage.setPendingSettingsFocus,
            message: { type: 'SETTINGS_FOCUS_REQUESTED', section: message.section }
          });
          return { ok: true };
        })();

      default:
        return UNHANDLED;
    }
  };
}

export function createBackgroundMessageHandler(deps: BackgroundMessageRouterDeps) {
  const dispatchers: DomainDispatcher[] = [
    createLiveSessionDispatcher(deps),
    createDictionaryAndSiteDispatcher(deps),
    createPageTranslationDispatcher(deps),
    createVocabularyDispatcher(deps),
    createContentSettingsAndNotebookDispatcher(deps)
  ];

  return (
    message: RuntimeMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void
  ): boolean => {
    if (!message || typeof message.type !== 'string' || isPassThroughMessage(message)) {
      return false;
    }

    let pending: Promise<unknown> | null = null;
    for (const dispatch of dispatchers) {
      const result = dispatch(message, sender);
      if (result !== UNHANDLED) {
        pending = result;
        break;
      }
    }

    if (!pending) {
      sendResponse({ ok: false, error: 'Unknown message type' });
      return true;
    }

    pending
      .then((response) => sendResponse(response))
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        sendResponse({ ok: false, error: msg });
      });

    return true;
  };
}
