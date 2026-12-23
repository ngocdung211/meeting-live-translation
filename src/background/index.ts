import { pickCaptionSettings } from '../shared/content-settings';
import { toSimplifiedKey } from '../shared/chinese-nlp';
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
import { buildMarkdownExport, buildNotebookLMSource } from '../shared/exporter';
import { normalizeForMatch } from '../shared/segmenter';
import {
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
  parseAndValidateVocabularyImport
} from '../shared/vocabulary-io';
import { isSupportedWebUrl } from '../shared/site-blacklist';
import {
  generateDefaultSessionTitle,
  getSessionArchive,
  getSettings,
  getKnownWords,
  setKnownWord,
  getStoredSession,
  onSettingsChanged,
  onTranslationModeChanged,
  removeArchivedSession,
  renameStoredSession,
  saveStoredSession,
  setPendingDictionaryDetails,
  saveSettings,
  getPendingNotebookLMPayload,
  setPendingNotebookLMPayload,
  setSiteBlacklist,
  setSiteReadingMode
} from '../shared/storage';
import {
  ExtensionSettings,
  getReadingModeForHost,
  isActiveReadingMode,
  isHostBlacklisted,
  isValidNotebookLMUrl,
  MeetingSession,
  normalizeNotebookLMUrl,
  normalizeSiteHostname,
  PendingDictionaryDetails,
  PendingNotebookLMPayload,
  pickWebLearningPublicSettings,
  ReadingMode,
  RuntimeMessage,
  TranscriptSegment,
  TranslationEngineMode
} from '../shared/types';
import {
  explainSegmentWithGemini,
  generateMeetingSummaryWithGemini,
  lookupChineseWordMeaning,
  testGeminiApiKey,
  translateViaGemini,
  translateViaGoogleFast,
  type TranslationResult
} from './gemini';
import {
  cancelActiveTranslations,
  cancelPageTranslationRequest,
  checkLocalTranslatorAvailability,
  clearPageTranslationCache,
  coordinatePageTranslation,
  getPageTranslationCacheStats,
  openTranslateInSidePanel
} from './page-translator-coordinator';
import { openSidePanelForTab, openSidePanelWithPending } from './side-panel';

// Open Side Panel automatically when user clicks the extension icon in Chrome toolbar
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.warn('sidePanel.setPanelBehavior error:', err));

let activeSession: MeetingSession | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

type TranslationJob = { sourceText: string; isFinal: boolean; revision: number };
const finalTranslationCache = new Map<string, TranslationResult>();
const googleRequests = new WeakMap<
  TranscriptSegment, { key: string; result: Promise<TranslationResult> }
>();
const translationJobs = new WeakMap<TranscriptSegment, TranslationJob>();
const liveDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
let requestedMode: TranslationEngineMode | undefined;
let engineRevision = 0;
let recoveringRevision: number | undefined;

const REAL_MEET_CODE_RE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i;
const TEAMS_CODE_RE = /^teams-[a-z0-9._-]{1,48}$/i;
const ZOOM_CODE_RE = /^zoom-[a-z0-9._-]{1,48}$/i;
const YOUTUBE_CODE_RE = /^yt-[a-zA-Z0-9_-]{6,20}$/;
const CAPTION_TAB_URLS = [
  'https://meet.google.com/*',
  'https://teams.microsoft.com/*',
  'https://teams.live.com/*',
  'https://*.zoom.us/wc/*',
  'https://app.zoom.us/wc/*',
  'https://www.youtube.com/*'
];
const MEETING_TAB_URLS = [
  'https://meet.google.com/*',
  'https://teams.microsoft.com/*',
  'https://teams.live.com/*',
  'https://*.zoom.us/wc/*',
  'https://app.zoom.us/wc/*'
];

function normalizeSessionCode(raw?: string): { code: string; isReal: boolean } {
  const trimmed = (raw || '').trim();
  if (
    REAL_MEET_CODE_RE.test(trimmed) ||
    TEAMS_CODE_RE.test(trimmed) ||
    ZOOM_CODE_RE.test(trimmed)
  ) {
    return { code: trimmed.toLowerCase(), isReal: true };
  }
  if (YOUTUBE_CODE_RE.test(trimmed)) {
    // Preserve original casing for case-sensitive YouTube video IDs.
    return { code: trimmed, isReal: true };
  }
  return { code: trimmed.toLowerCase(), isReal: false };
}

async function ensureSession(meetingCode?: string): Promise<MeetingSession> {
  if (!activeSession) {
    const restored = await getStoredSession();
    activeSession ??= restored;
  }

  const { code: cleanCode, isReal: isRealRoomCode } = normalizeSessionCode(meetingCode);

  if (!activeSession) {
    const initialCode = isRealRoomCode ? cleanCode : 'meet-session';
    const archive = await getSessionArchive();
    if (activeSession) return ensureSession(meetingCode);
    const now = Date.now();
    activeSession = {
      id: `${initialCode}-${now}`,
      meetingCode: initialCode,
      title: generateDefaultSessionTitle(now, archive),
      startedAt: now,
      updatedAt: now,
      segments: []
    };
    await saveStoredSession(activeSession);
    return activeSession;
  }

  // Only switch session when entering a real Meet room code (`xxx-xxxx-xxx`) or YouTube video (`yt-<id>`).
  // Navigating to `/landing` or `/` must NEVER wipe an existing session's captions!
  if (isRealRoomCode && activeSession.meetingCode !== cleanCode) {
    if (activeSession.meetingCode === 'meet-session' || activeSession.segments.length === 0) {
      activeSession.meetingCode = cleanCode;
      if (!activeSession.title || activeSession.title.startsWith('Cuộc họp ')) {
        const archive = await getSessionArchive();
        activeSession.title = generateDefaultSessionTitle(activeSession.startedAt, archive);
      }
      await saveStoredSession(activeSession);
    } else {
      // Save finished session to archive first, or restore if cleanCode was already in archive recently
      await saveStoredSession(activeSession);
      const archive = await getSessionArchive();
      const existingRecent = archive.find(
        (s) => s.meetingCode === cleanCode && Date.now() - s.updatedAt < 6 * 3600 * 1000
      );
      const now = Date.now();
      activeSession = existingRecent || {
        id: `${cleanCode}-${now}`,
        meetingCode: cleanCode,
        title: generateDefaultSessionTitle(now, archive),
        startedAt: now,
        updatedAt: now,
        segments: []
      };
      await saveStoredSession(activeSession);
    }
  }

  return activeSession;
}

function schedulePersistSession(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (activeSession) {
      saveStoredSession(activeSession).catch(() => {});
    }
  }, 400);
}

async function queryCaptionTabs(): Promise<chrome.tabs.Tab[]> {
  return chrome.tabs.query({ url: CAPTION_TAB_URLS });
}

async function findPreferredCaptionTab(): Promise<chrome.tabs.Tab | undefined> {
  const currentWindowActive = await chrome.tabs.query({
    active: true,
    currentWindow: true,
    url: CAPTION_TAB_URLS
  });
  if (currentWindowActive[0]?.id) {
    return currentWindowActive[0];
  }
  const tabs = await queryCaptionTabs();
  return tabs.find((t) => t.active && t.id) || tabs.find((t) => t.id);
}

async function broadcastMessage(msg: RuntimeMessage): Promise<void> {
  // Send to extension views (SidePanel)
  chrome.runtime.sendMessage(msg).catch(() => {});

  // Send to open Google Meet and YouTube tabs
  try {
    const tabs = await queryCaptionTabs();
    for (const tab of tabs) {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
      }
    }
  } catch {
    // Ignore tab query errors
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
    // Ignore tab query errors
  }
}

function isCaptionPage(url = ''): boolean {
  return (
    /^https:\/\/(meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|www\.youtube\.com)\//.test(url) ||
    /^https:\/\/([a-z0-9-]+\.)*zoom\.us\/wc\//.test(url)
  );
}

function isNotebookPage(url = ''): boolean {
  return url.startsWith('https://notebooklm.google.com/') || url.startsWith('https://notebook.google.com/');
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
        chrome.tabs.sendMessage(tab.id, {
          type: 'CAPTION_SETTINGS_UPDATED',
          settings: pickCaptionSettings(settings)
        }).catch(() => {});
      }
      if (isSupportedWebUrl(tab.url)) {
        chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
      }
    }
  } catch {
    // Ignore tab query errors
  }
}

async function handleSegmentUpsert(
  incoming: Omit<TranscriptSegment, 'translatedText' | 'pinyin' | 'status' | 'engine'>
): Promise<void> {
  const session = await ensureSession(incoming.meetingCode);
  let seg = session.segments.find((entry) => entry.id === incoming.id);
  const sameSource = seg?.sourceText === incoming.sourceText;

  if (!seg) {
    seg = { ...incoming, translatedText: '', status: 'pending' };
    session.segments.push(seg);
    if (session.segments.length > 3000) {
      session.segments.splice(0, session.segments.length - 3000);
    }
  } else {
    const alreadyFinal = seg.isFinal && sameSource && seg.status === 'done';
    seg.sourceText = incoming.sourceText;
    seg.speaker = incoming.speaker || seg.speaker;
    seg.avatarUrl = incoming.avatarUrl || seg.avatarUrl;
    seg.isFinal ||= incoming.isFinal;
    if (alreadyFinal || (!seg.isFinal && sameSource && seg.translatedText)) return;
    if (!sameSource) seg.status = 'pending';
  }

  session.updatedAt = Date.now();
  schedulePersistSession();
  await broadcastMessage({ type: 'SEGMENT_TRANSLATED', segment: { ...seg } });
  const settings = await getSettings();
  if (activeSession !== session || seg.sourceText !== incoming.sourceText) return;
  const effectiveSettings = { ...settings, translationMode: requestedMode ?? settings.translationMode };
  cancelDraftTimer(seg.id);
  if (seg.isFinal) {
    await translateSegment(seg, session, effectiveSettings);
  } else {
    const draft = seg;
    const delay = effectiveSettings.translationMode === 'google_free' ? 280 : 520;
    liveDebounceTimers.set(draft.id, setTimeout(() => {
      liveDebounceTimers.delete(draft.id);
      translateSegment(draft, session, effectiveSettings).catch(console.warn);
    }, delay));
  }
}

function cancelDraftTimer(id: string): void {
  const timer = liveDebounceTimers.get(id);
  if (timer !== undefined) clearTimeout(timer);
  liveDebounceTimers.delete(id);
}

async function translateSegment(
  seg: TranscriptSegment,
  session: MeetingSession,
  settings: ExtensionSettings
): Promise<void> {
  if (activeSession !== session) return;
  const job = { sourceText: seg.sourceText, isFinal: seg.isFinal, revision: engineRevision };
  const previous = translationJobs.get(seg);
  if (previous?.sourceText === job.sourceText && previous.isFinal === job.isFinal &&
      previous.revision === job.revision) return;
  if (!job.isFinal && normalizeForMatch(job.sourceText).length < 2) return;

  translationJobs.set(seg, job);
  const current = () => activeSession === session &&
    translationJobs.get(seg) === job && engineRevision === job.revision &&
    seg.sourceText === job.sourceText && seg.isFinal === job.isFinal;
  const publish = async (result: TranslationResult | undefined, status: TranscriptSegment['status']) => {
    seg.translatedText = result?.translatedText ?? '';
    seg.pinyin = result?.pinyin;
    seg.engine = result?.engine;
    seg.status = status;
    schedulePersistSession();
    await broadcastMessage({ type: 'SEGMENT_TRANSLATED', segment: { ...seg } });
  };

  const useAI = job.isFinal && settings.translationMode !== 'google_free' &&
    Boolean(settings.geminiApiKey.trim());
  const googleKey = JSON.stringify([
    job.sourceText, settings.sourceLang, settings.targetLang, settings.showPinyin
  ]);
  const segmentIndex = useAI ? session.segments.indexOf(seg) : 0;
  const context = session.segments.slice(Math.max(0, segmentIndex - 3), Math.max(0, segmentIndex))
    .map(({ speaker, sourceText, translatedText }) => ({ speaker, sourceText, translatedText }));
  const aiConfig = useAI
    ? [settings.liveModel, settings.fallbackLiveModel, settings.meetingContext, seg.speaker, context]
    : null;
  const cacheKey = JSON.stringify([googleKey, settings.translationMode, aiConfig]);

  try {
    const cached = job.isFinal ? finalTranslationCache.get(cacheKey) : undefined;
    if (cached) {
      await publish(cached, 'done');
      return;
    }

    // Reuse the same Google request when a still-translating draft becomes final.
    let google = googleRequests.get(seg);
    if (google?.key !== googleKey) {
      google = {
        key: googleKey,
        result: translateViaGoogleFast(
          job.sourceText, settings.targetLang, settings.showPinyin, settings.sourceLang
        )
      };
      googleRequests.set(seg, google);
    }
    let result: TranslationResult | undefined;
    try {
      result = await google.result;
    } catch (error) {
      if (googleRequests.get(seg) === google) googleRequests.delete(seg);
      if (current()) console.warn('Google Translate failed:', error);
    }
    if (!current()) return;

    if (useAI) {
      if (result) await publish(result, 'translating');
      if (!current()) return;
      try {
        result = await translateViaGemini(job.sourceText, seg.speaker, context, settings);
      } catch (error) {
        // Retain the existing Google translation if AI is unavailable.
        console.warn('AI translation unavailable:', error);
      }
      if (!current()) return;
    }

    if (result && job.isFinal && (!useAI || result.engine === 'gemini')) {
      finalTranslationCache.set(cacheKey, result);
      if (finalTranslationCache.size > 1000) {
        const oldest = finalTranslationCache.keys().next().value;
        if (oldest !== undefined) finalTranslationCache.delete(oldest);
      }
    }
    await publish(result, result ? (job.isFinal ? 'done' : 'draft') : 'error');
  } finally {
    if (translationJobs.get(seg) === job) translationJobs.delete(seg);
  }
}

async function retryUntranslatedSegments(revision = engineRevision): Promise<void> {
  if (recoveringRevision === revision) return;
  recoveringRevision = revision;
  try {
    const restored = activeSession ? null : await getStoredSession();
    const session = activeSession ?? restored;
    if (!session || revision !== engineRevision) return;
    activeSession ??= session;
    const settings = await getSettings();
    const effectiveSettings = { ...settings, translationMode: requestedMode ?? settings.translationMode };
    // Recover in transcript order, one request at a time, without replaying completed captions.
    const unfinished = session.segments.filter((seg) => seg.status !== 'done' || !seg.translatedText);
    for (const seg of unfinished) {
      if (revision !== engineRevision || activeSession !== session) return;
      if (seg.status === 'done' && seg.translatedText) continue;
      cancelDraftTimer(seg.id);
      await translateSegment(seg, session, effectiveSettings);
    }
  } finally {
    if (recoveringRevision === revision) recoveringRevision = undefined;
  }
}

onTranslationModeChanged((mode) => {
  requestedMode = mode;
  engineRevision += 1;
  for (const id of liveDebounceTimers.keys()) cancelDraftTimer(id);
  retryUntranslatedSegments().catch(console.warn);
});

void chrome.storage?.local?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });

chrome.storage?.onChanged?.addListener((changes, area) => {
  const change = changes.mbt_settings_v1;
  if (area === 'local' && change && ['pageOnlineConsent', 'localOnlySites', 'siteBlacklist', 'pageTranslationMode']
    .some(key => JSON.stringify(change.oldValue?.[key]) !== JSON.stringify(change.newValue?.[key]))) {
    cancelActiveTranslations();
  }
  if (area !== 'local' || !changes.mbt_notebooklm_payload_v1?.newValue) return;
  void chrome.tabs.query({}).then(tabs => {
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

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (
    message.type.startsWith('OFFSCREEN_') ||
    message.type.startsWith('SIDEPANEL_') ||
    message.type === 'PAGE_TRANSLATION_PROGRESS' ||
    message.type === 'PAGE_TRANSLATION_REQUESTED' ||
    message.type === 'DICTIONARY_DETAILS_REQUESTED'
  ) {
    return false;
  }

  (async () => {
    switch (message.type) {
      case 'CAPTION_SEGMENT_UPSERT': {
        await handleSegmentUpsert(message.segment);
        sendResponse({ ok: true });
        break;
      }

      case 'RETRY_TRANSLATION': {
        await retryUntranslatedSegments();
        sendResponse({ ok: true });
        break;
      }

      case 'GET_SESSION_STATE': {
        const session = await ensureSession(message.meetingCode);
        const archive = await getSessionArchive();
        sendResponse({ ok: true, session, archive });
        break;
      }

      case 'GET_SESSION_ARCHIVE': {
        const archive = await getSessionArchive();
        sendResponse({ ok: true, archive });
        break;
      }

      case 'DELETE_ARCHIVED_SESSION': {
        const archive = await removeArchivedSession(message.sessionId);
        sendResponse({ ok: true, archive });
        break;
      }

      case 'RENAME_SESSION': {
        const newTitle = (message.title || '').trim();
        if (!newTitle) {
          sendResponse({ ok: false, error: 'Tên phiên họp không được để trống' });
          break;
        }
        const { active, archive } = await renameStoredSession(message.sessionId, newTitle);
        if (active) {
          if (activeSession && activeSession.id === active.id) {
            // Preserve the live segment objects that unfinished translation jobs reference.
            activeSession.title = active.title;
            await saveStoredSession(activeSession);
          } else {
            activeSession = active;
          }
          await broadcastMessage({ type: 'SESSION_UPDATED', session: activeSession });
        }
        sendResponse({ ok: true, session: activeSession, archive });
        break;
      }

      case 'CLEAR_SESSION': {
        const code = message.meetingCode || activeSession?.meetingCode || 'meet-session';
        const archive = await getSessionArchive();
        const now = Date.now();
        activeSession = {
          id: `${code}-${now}`,
          meetingCode: code,
          title: generateDefaultSessionTitle(now, archive),
          startedAt: now,
          updatedAt: now,
          segments: []
        };
        finalTranslationCache.clear();
        await saveStoredSession(activeSession);
        await broadcastMessage({ type: 'SESSION_UPDATED', session: activeSession });
        sendResponse({ ok: true, session: activeSession });
        break;
      }

      case 'OPEN_SIDE_PANEL': {
        await openSidePanelForTab(sender.tab?.id);
        sendResponse({ ok: true });
        break;
      }

      case 'OPEN_DICTIONARY_DETAILS': {
        const details: PendingDictionaryDetails = {
          word: (message.word || '').trim(),
          ...(message.entry ? { entry: message.entry } : {}),
          ...(message.pinyin ? { pinyin: message.pinyin } : {}),
          ...(message.contextSentence ? { contextSentence: message.contextSentence } : {}),
          createdAt: Date.now()
        };
        await openSidePanelWithPending({
          senderTabId: sender.tab?.id,
          payload: details,
          persistPending: setPendingDictionaryDetails,
          message: { type: 'DICTIONARY_DETAILS_REQUESTED', details }
        });
        sendResponse({ ok: true });
        break;
      }

      case 'GENERATE_SUMMARY': {
        let targetSession = await ensureSession(message.meetingCode);
        if (message.sessionId && targetSession.id !== message.sessionId) {
          const archive = await getSessionArchive();
          const found = archive.find((s) => s.id === message.sessionId);
          if (found) targetSession = found;
        }
        const settings = await getSettings();
        const summary = await generateMeetingSummaryWithGemini(
          targetSession.segments,
          targetSession.meetingCode,
          settings
        );
        targetSession.aiSummary = summary;
        targetSession.updatedAt = Date.now();
        await saveStoredSession(targetSession);
        await broadcastMessage({ type: 'SESSION_UPDATED', session: targetSession });
        sendResponse({ ok: true, summary, session: targetSession });
        break;
      }

      case 'EXPLAIN_SEGMENT': {
        const settings = await getSettings();
        const explanation = await explainSegmentWithGemini(
          message.sourceText,
          message.contextText,
          settings
        );
        sendResponse({ ok: true, explanation });
        break;
      }

      case 'LOOKUP_WORD': {
        const settings = await getSettings();
        const targetLang = message.targetLang || settings.targetLang || 'vi';
        const dictionaryEntry = await lookupCaptionDictionary(message.word, message.candidates).catch(() => undefined);
        if (dictionaryEntry) {
          if (message.offlineOnly) {
            sendResponse({ ok: true, ...dictionaryEntry });
            break;
          }
          const localized = await localizeDictionaryEntry(
            dictionaryEntry,
            targetLang,
            async (text, sourceLang) =>
              (await translateViaGoogleFast(text, targetLang, false, sourceLang)).translatedText
          );
          sendResponse({ ok: true, ...localized });
          break;
        }
        if (message.offlineOnly) {
          const character = await lookupCharacterEntry(message.word).catch(() => undefined);
          if (character) {
            sendResponse({ ok: true, character });
          } else {
            sendResponse({ ok: false, error: 'Not found' });
          }
          break;
        }
        const res = await lookupChineseWordMeaning(message.word, targetLang);
        sendResponse({ ok: true, ...res });
        break;
      }

      case 'LOOKUP_SPAN': {
        const match = await lookupDictionarySpan(message.text, message.anchorOffset).catch(() => undefined);
        if (match) {
          sendResponse({ ok: true, match });
        } else {
          sendResponse({ ok: false, error: 'Not found' });
        }
        break;
      }

      case 'LOOKUP_CHARACTER': {
        const character = await lookupCharacterEntry(message.char).catch(() => undefined);
        if (character) {
          sendResponse({ ok: true, character });
        } else {
          sendResponse({ ok: false, error: 'Character unavailable' });
        }
        break;
      }

      case 'TRANSLATE_DICTIONARY_SENSES': {
        const senses = await translateDictionarySenses(message.word, message.pinyin, async (text) =>
          (await translateViaGoogleFast(text, 'vi', false, 'en')).translatedText
        );
        sendResponse({ ok: true, senses });
        break;
      }

      case 'LOOKUP_WORD_GLOSSES': {
        const settings = await getSettings();
        const targetLang = message.targetLang || settings.targetLang || 'vi';
        const words = Array.isArray(message.words)
          ? message.words
              .filter((entry) => typeof entry?.word === 'string' && entry.word.trim().length > 0)
              .slice(0, 24)
          : [];
        const glosses = await lookupShortGlosses(words, targetLang, async (batchWords, lang) => {
          const res = await translateViaGoogleFast(batchWords.join('\n'), lang, false, 'zh-TW');
          return res.translatedText
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
        });
        sendResponse({ ok: true, glosses });
        break;
      }

      case 'TEST_GEMINI_KEY': {
        if (!sender.url?.startsWith(chrome.runtime.getURL(''))) {
          return sendResponse({ ok: false });
        }
        const key = (await getSettings()).geminiKeys?.find(
          item => item.id === message.keyId && item.enabled
        );
        if (!key) return sendResponse({ ok: false, error: 'Enable a saved key.', latencyMs: 0 });
        const started = Date.now();
        try {
          sendResponse(await testGeminiApiKey(key.apiKey, message.model));
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'Check connectivity.',
            latencyMs: Date.now() - started
          });
        }
        break;
      }

      case 'PREPARE_NOTEBOOKLM': {
        // 1. Prefer the exact session snapshot visible in Side Panel so captions are NEVER lost!
        let sessionToExport: MeetingSession | null =
          message.sessionSnapshot && message.sessionSnapshot.segments?.length > 0
            ? message.sessionSnapshot
            : null;

        if (!sessionToExport) {
          const archive = await getSessionArchive();
          if (message.sessionId) {
            sessionToExport = archive.find((s) => s.id === message.sessionId) || null;
          }
          if (!sessionToExport && message.meetingCode) {
            sessionToExport = archive.find((s) => s.meetingCode === message.meetingCode) || null;
          }
          if (!sessionToExport) {
            const current = await ensureSession(message.meetingCode);
            if (current.segments.length > 0) {
              sessionToExport = current;
            } else if (archive.length > 0 && archive[0].segments.length > 0) {
              sessionToExport = archive[0];
            }
          }
        }

        if (!sessionToExport || sessionToExport.segments.length === 0) {
          if (message.useSampleIfEmpty) {
            const now = Date.now();
            sessionToExport = {
              id: `sample-${now}`,
              meetingCode: 'test-meeting',
              title: 'Cuộc họp kiểm thử',
              startedAt: now - 60000,
              updatedAt: now,
              segments: [
                {
                  id: 's1',
                  meetingCode: 'test-meeting',
                  speaker: 'Speaker A',
                  sourceText: '大家早安，我們今天主要討論產品上線的時程。',
                  translatedText:
                    'Chào buổi sáng mọi người, hôm nay chúng ta thảo luận lịch trình ra mắt sản phẩm.',
                  isFinal: true,
                  status: 'done',
                  timestamp: now - 45000
                },
                {
                  id: 's2',
                  meetingCode: 'test-meeting',
                  speaker: 'Speaker B',
                  sourceText: '目前測試結果非常穩定，下週三可以正式部署。',
                  translatedText:
                    'Hiện tại kết quả kiểm thử rất ổn định, thứ Tư tuần sau có thể triển khai chính thức.',
                  isFinal: true,
                  status: 'done',
                  timestamp: now - 20000
                }
              ]
            };
          } else {
            throw new Error('EMPTY_SESSION');
          }
        }

        const settings = await getSettings();
        const rawTargetUrl = normalizeNotebookLMUrl(
          message.targetNotebookUrl ?? settings.defaultNotebookUrl ?? ''
        );
        if (!isValidNotebookLMUrl(rawTargetUrl)) {
          throw new Error('MISSING_DEFAULT_NOTEBOOK');
        }

        const exportOptions = message.exportOptions ?? {
          includePinyin: settings.exportIncludePinyin ?? false,
          includeTranslation: settings.exportIncludeTranslation ?? true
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
        await setPendingNotebookLMPayload(payload);

        // Open the configured Default Notebook directly in a foreground tab
        await chrome.tabs.create({ url: rawTargetUrl, active: true });

        sendResponse({
          ok: true,
          title,
          content,
          mdContent,
          fileName: `meet-${sessionToExport.meetingCode}-${new Date(sessionToExport.startedAt)
            .toISOString()
            .slice(0, 10)}.txt`
        });
        break;
      }

      case 'INJECT_DEMO_CAPTIONS': {
        const meetingTabs = await chrome.tabs.query({ url: MEETING_TAB_URLS });
        const targetTab = meetingTabs.find((t) => t.active && t.id) || meetingTabs.find((t) => t.id);
        if (targetTab?.id) {
          await chrome.tabs.sendMessage(targetTab.id, { type: 'INJECT_DEMO_CAPTIONS' }).catch(async () => {
            await runStandaloneDemo();
          });
          sendResponse({ ok: true, mode: 'meet_tab' });
        } else {
          // Run demo directly inside session store so user can test Side Panel even before opening Meet!
          await runStandaloneDemo();
          sendResponse({ ok: true, mode: 'standalone' });
        }
        break;
      }

      case 'TOGGLE_MEET_CC': {
        const activeTab = await findPreferredCaptionTab();
        if (activeTab?.id) {
          const r = await chrome.tabs
            .sendMessage(activeTab.id, { type: 'TOGGLE_MEET_CC' })
            .catch(() => null);
          sendResponse({ ok: Boolean(r?.ok), hasMeetTab: true });
        } else {
          sendResponse({ ok: false, hasMeetTab: false });
        }
        break;
      }

      case 'GET_MEET_STATUS': {
        const activeTab = await findPreferredCaptionTab();
        if (activeTab?.id) {
          const r = await chrome.tabs
            .sendMessage(activeTab.id, { type: 'GET_MEET_STATUS' })
            .catch(() => null);
          const platform =
            r?.platform ||
            (activeTab.url?.includes('youtube.com')
              ? 'youtube'
              : activeTab.url?.includes('teams.microsoft.com') || activeTab.url?.includes('teams.live.com')
              ? 'teams'
              : activeTab.url?.includes('zoom.us/wc/')
              ? 'zoom'
              : 'meet');
          sendResponse({
            ok: true,
            hasMeetTab: true,
            inRoom: Boolean(r?.inRoom),
            captionDetected: Boolean(r?.captionDetected),
            meetingCode: r?.meetingCode || '',
            platform
          });
        } else {
          sendResponse({
            ok: true,
            hasMeetTab: false,
            inRoom: false,
            captionDetected: false,
            meetingCode: '',
            platform: 'meet'
          });
        }
        break;
      }

      case 'RESET_OVERLAY_POSITION': {
        const tabs = await queryCaptionTabs();
        for (const tab of tabs) {
          if (tab.id) {
            chrome.tabs.sendMessage(tab.id, { type: 'RESET_OVERLAY_POSITION' }).catch(() => {});
          }
        }
        sendResponse({ ok: true });
        break;
      }

      case 'LOOKUP_DICTIONARY_DETAILS': {
        const result = await lookupDictionaryDetails(message.query);
        sendResponse({ ok: true, ...result });
        break;
      }

      case 'ANNOTATE_READING_TEXT': {
        const texts = Array.isArray(message.texts)
          ? message.texts.filter((item): item is string => typeof item === 'string').slice(0, 128)
          : [];
        const mode = isActiveReadingMode(message.mode) ? message.mode : 'pinyin';
        const annotations = await annotateReadingTexts(texts, mode);
        sendResponse({ ok: true, annotations });
        break;
      }

      case 'UPDATE_CONTENT_SETTINGS': {
        const patch = message.patch;
        const update: Partial<ExtensionSettings> = {};
        for (const key of ['cardPinyin', 'cardHanViet', 'cardCharacters'] as const) {
          if (typeof patch[key] === 'boolean') update[key] = patch[key];
        }
        if (isCaptionPage(sender.url)) {
          if (typeof patch.showFloatingBox === 'boolean') {
            if (sender.url?.startsWith('https://www.youtube.com/')) {
              update.youtube = { ...(await getSettings()).youtube, enabled: patch.showFloatingBox };
            } else update.showFloatingBox = patch.showFloatingBox;
          }
          for (const key of ['overlayWidth', 'overlayHeight', 'overlayLeft', 'overlayTop'] as const) {
            if (patch[key] === null) update[key] = undefined;
            else if (Number.isFinite(patch[key])) update[key] = patch[key];
          }
        } else if (isNotebookPage(sender.url)) {
          for (const key of ['exportIncludeTranslation', 'exportIncludePinyin'] as const) {
            if (typeof patch[key] === 'boolean') update[key] = patch[key];
          }
          if (Array.isArray(patch.savedNotebooks)) {
            update.savedNotebooks = patch.savedNotebooks
              .filter(item => typeof item.id === 'string' && typeof item.title === 'string'
                && typeof item.url === 'string' && isValidNotebookLMUrl(item.url))
              .map(({ id, title, url }) => ({ id, title, url }));
          }
        }
        if (!Object.keys(update).length) return sendResponse({ ok: false });
        await saveSettings(update);
        sendResponse({ ok: true });
        break;
      }

      case 'CLEAR_NOTEBOOK_PAYLOAD':
        if (!isNotebookPage(sender.url)) return sendResponse({ ok: false });
        await setPendingNotebookLMPayload(null);
        sendResponse({ ok: true });
        break;

      case 'GET_CAPTION_SETTINGS':
        if (!isCaptionPage(sender.url)) return sendResponse({ ok: false });
        sendResponse({ ok: true, settings: pickCaptionSettings(await getSettings()) });
        break;

      case 'GET_NOTEBOOK_STATE': {
        if (!isNotebookPage(sender.url)) return sendResponse({ ok: false });
        const { savedNotebooks = [] } = await getSettings();
        sendResponse({
          ok: true,
          savedNotebooks: savedNotebooks.map(({ id, title, url }) => ({ id, title, url })),
          payload: await getPendingNotebookLMPayload()
        });
        break;
      }

      case 'GET_WEB_LEARNING_SETTINGS': {
        const settings = await getSettings();
        sendResponse({ ok: true, settings: pickWebLearningPublicSettings(settings) });
        break;
      }

      case 'GET_ACTIVE_SITE_STATE': {
        const currentWindowTabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const activeTab =
          currentWindowTabs[0] ??
          (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
        const url = activeTab?.url || '';
        const hostname = normalizeSiteHostname(url);
        const settings = await getSettings();
        sendResponse({
          ok: true,
          hostname,
          url,
          supported: Boolean(hostname),
          readingMode: getReadingModeForHost(settings, hostname),
          blacklisted: isHostBlacklisted(settings, hostname)
        });
        break;
      }

      case 'SET_SITE_READING_MODE': {
        const hostname = normalizeSiteHostname(message.hostname);
        if (!hostname) {
          sendResponse({ ok: false, error: 'Unsupported site' });
          break;
        }
        const nextSettings = await setSiteReadingMode(hostname, message.mode);
        const readingMode = getReadingModeForHost(nextSettings, hostname);
        const blacklisted = isHostBlacklisted(nextSettings, hostname);
        await notifySiteStateUpdated(hostname, readingMode, blacklisted);
        sendResponse({ ok: true, hostname, readingMode, blacklisted });
        break;
      }

      case 'SET_SITE_BLACKLIST': {
        const hostname = normalizeSiteHostname(message.hostname);
        if (!hostname) {
          sendResponse({ ok: false, error: 'Unsupported site' });
          break;
        }
        const nextSettings = await setSiteBlacklist(hostname, Boolean(message.blacklisted));
        const readingMode = getReadingModeForHost(nextSettings, hostname);
        const blacklisted = isHostBlacklisted(nextSettings, hostname);
        await notifySiteStateUpdated(hostname, readingMode, blacklisted);
        sendResponse({ ok: true, hostname, readingMode, blacklisted });
        break;
      }

      case 'TRANSLATE_PAGE_TEXT': {
        const site = normalizeSiteHostname(sender.tab?.url || sender.url || '') ||
          normalizeSiteHostname((await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url || '');
        const settings = await getSettings();
        const result = await coordinatePageTranslation(message, settings, site ?? '', provider => {
          const update = { type: 'PAGE_TRANSLATION_PROGRESS', requestId: message.requestId, provider };
          const sent = sender.tab?.id ? chrome.tabs.sendMessage(sender.tab.id, update)
            : chrome.runtime.sendMessage(update);
          sent.catch(() => {});
        }, sender.url === chrome.runtime.getURL('sidepanel.html'));
        sendResponse(result);
        break;
      }

      case 'CANCEL_PAGE_TRANSLATION': {
        cancelPageTranslationRequest(message.requestId);
        sendResponse({ ok: true });
        break;
      }

      case 'CHECK_LOCAL_TRANSLATOR': {
        const probe = await checkLocalTranslatorAvailability(
          message.sourceLanguage,
          message.targetLanguage || 'vi'
        );
        sendResponse({ ok: true, ...probe });
        break;
      }

      case 'OPEN_TRANSLATE_IN_SIDEPANEL': {
        await openTranslateInSidePanel(message, sender.tab?.id);
        sendResponse({ ok: true });
        break;
      }

      case 'GET_PAGE_TRANSLATION_CACHE_STATS': {
        sendResponse(await getPageTranslationCacheStats());
        break;
      }

      case 'CLEAR_PAGE_TRANSLATION_CACHE': {
        sendResponse(await clearPageTranslationCache());
        break;
      }

      case 'KNOWN_WORDS_LIST':
        sendResponse({ ok: true, words: await getKnownWords() });
        break;

      case 'KNOWN_WORD_SET': {
        if (typeof message.word !== 'string' || !message.word.trim() || typeof message.known !== 'boolean') {
          sendResponse({ ok: false });
          break;
        }
        const words = await setKnownWord(toSimplifiedKey(message.word.trim()), message.known);
        sendResponse({ ok: true, words });
        break;
      }

      case 'VOCABULARY_LIST': {
        const items = message.query?.trim()
          ? await searchVocabularyItems(message.query)
          : await listVocabularyItems();
        sendResponse({ ok: true, items });
        break;
      }

      case 'VOCABULARY_SAVE': {
        const settings = await getSettings();
        const captureSourceUrl = Boolean(settings.vocabCaptureSourceUrl);
        const res = await saveVocabularyItem(message.item, { captureSourceUrl });
        if (!res.duplicate) {
          chrome.runtime.sendMessage({ type: 'VOCABULARY_UPDATED' }).catch(() => {});
        }
        sendResponse({
          ok: true,
          saved: true,
          duplicate: res.duplicate,
          item: res.item
        });
        break;
      }

      case 'VOCABULARY_CHECK': {
        const res = await checkVocabularySaved({
          word: message.word,
          traditional: message.traditional,
          simplified: message.simplified,
          pinyin: message.pinyin,
          meaning: message.meaning
        });
        sendResponse({ ok: true, saved: res.saved, ...(res.item ? { item: res.item } : {}) });
        break;
      }

      case 'VOCABULARY_REMOVE': {
        const removed = await removeVocabularyItem({
          id: message.id,
          dedupKey: message.dedupKey,
          word: message.word,
          traditional: message.traditional,
          simplified: message.simplified,
          pinyin: message.pinyin,
          meaning: message.meaning
        });
        if (removed) {
          chrome.runtime.sendMessage({ type: 'VOCABULARY_UPDATED' }).catch(() => {});
        }
        sendResponse({ ok: true, removed });
        break;
      }

      case 'VOCABULARY_EXPORT': {
        const items = await listVocabularyItems();
        const format = message.format === 'csv' ? 'csv' : 'json';
        const now = new Date();
        const dateTag = now.toISOString().slice(0, 10);
        const content =
          format === 'csv' ? exportVocabularyToCsv(items) : exportVocabularyToJson(items, now);
        sendResponse({
          ok: true,
          format,
          content,
          filename: `vocabulary-${dateTag}.${format}`,
          itemCount: items.length
        });
        break;
      }

      case 'VOCABULARY_IMPORT': {
        const format = message.format === 'csv' ? 'csv' : 'json';
        const existing = await listVocabularyItems();
        const preview = parseAndValidateVocabularyImport(message.content, format, existing);
        if (preview.validItems.length === 0 && preview.errorCount > 0) {
          sendResponse({
            ok: false,
            error: preview.errors[0]?.message || 'Malformed vocabulary import',
            addedCount: 0,
            duplicateCount: preview.duplicateCount,
            errorCount: preview.errorCount,
            errors: preview.errors
          });
          break;
        }
        const imported = await importVocabularyItems(preview.validItems);
        const totalDuplicates = preview.duplicateCount + imported.duplicateCount;
        if (imported.added.length > 0) {
          chrome.runtime.sendMessage({ type: 'VOCABULARY_UPDATED' }).catch(() => {});
        }
        sendResponse({
          ok: true,
          addedCount: imported.added.length,
          duplicateCount: totalDuplicates,
          errorCount: preview.errorCount,
          errors: preview.errors,
          items: imported.added
        });
        break;
      }

      default:
        sendResponse({ ok: false, error: 'Unknown message type' });
    }
  })().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    sendResponse({ ok: false, error: msg });
  });

  return true; // keep message channel open for async response
});

async function runStandaloneDemo(): Promise<void> {
  const demoSamples = [
    {
      speaker: '陳總監 (Giám đốc Trần)',
      text: '大家早安，我們今天主要討論第二季產品上線的時程跟醫療睡眠監測模組的測試結果。'
    },
    {
      speaker: '林工程師 (Kỹ sư Lâm)',
      text: '目前血氧跟呼吸中止症的偵測演算法準確率已經達到百分之九十六，不過在低電量模式下還有一點延遲。'
    },
    {
      speaker: 'Bạn',
      text: '那我們下週三之前先把韌體更新版本部署到測試環境，請QA團隊再跑一輪完整的壓力測試。'
    }
  ];

  const session = await ensureSession('demo-room');
  const baseId = Date.now();
  for (let i = 0; i < demoSamples.length; i++) {
    await handleSegmentUpsert({
      id: `demo-${baseId}-${i}`,
      meetingCode: session.meetingCode,
      speaker: demoSamples[i].speaker,
      sourceText: demoSamples[i].text,
      isFinal: true,
      timestamp: Date.now()
    });
  }
}
