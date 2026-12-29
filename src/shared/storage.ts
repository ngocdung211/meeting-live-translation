import {
  DEFAULT_SETTINGS,
  ExtensionSettings,
  MeetingSession,
  normalizeSiteHostname,
  normalizeReadingAppearance,
  NotebookExportStatus,
  PendingDictionaryDetails,
  PendingNotebookLMPayload,
  PendingPageTranslation,
  PendingSettingsFocusSection,
  ReadingMode,
  SavedVocabItem,
  TranslationEngineMode
} from './types';

const SHARED_READING_KEY = 'mbt_shared_readings_v21';
const SETTINGS_KEY = 'mbt_settings_v1';
const TRANSLATION_MODE_KEY = 'mbt_translation_mode_v1';
const OVERLAY_SIZE_MIGRATION_KEY = 'mbt_overlay_size_v2';
const GEMMA_FALLBACK_MIGRATION_KEY = 'mbt_gemma4_clean_v10';
const GEMINI_DEFAULT_MIGRATION_KEY = 'mbt_gemini_default_v23';
const ACTIVE_SESSION_KEY = 'mbt_active_session_v1';
const SESSION_ARCHIVE_KEY = 'mbt_session_archive_v1';
const NOTEBOOKLM_PAYLOAD_KEY = 'mbt_notebooklm_payload_v1';
const NOTEBOOKLM_STATUS_KEY = 'mbt_notebooklm_status_v1';
const DICTIONARY_DETAILS_KEY = 'mbt_pending_dict_details_v1';
const PAGE_TRANSLATION_PENDING_KEY = 'mbt_pending_page_translation_v1';
const SETTINGS_FOCUS_PENDING_KEY = 'mbt_pending_settings_focus_v1';
const KNOWN_WORDS_KEY = 'mbt_known_words_v1';
const SAVED_VOCAB_KEY = 'mbt_saved_vocab_v1';
const MAX_ARCHIVED_SESSIONS = 20;

function hasChromeStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);
}

function getWebLocalStorage(): Storage | null {
  try {
    const ls = typeof window !== 'undefined' ? window.localStorage : globalThis.localStorage;
    if (ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function') {
      return ls;
    }
  } catch {
    // Ignore when localStorage is restricted or unconfigured
  }
  return null;
}

async function kvGet(keys: string | string[]): Promise<Record<string, unknown>> {
  if (hasChromeStorage()) {
    return (await chrome.storage.local.get(keys)) as Record<string, unknown>;
  }
  const keyList = Array.isArray(keys) ? keys : [keys];
  const out: Record<string, unknown> = {};
  const ls = getWebLocalStorage();
  if (!ls) return out;
  for (const k of keyList) {
    try {
      const raw = ls.getItem(k);
      if (raw !== null) out[k] = JSON.parse(raw);
    } catch {
      // Ignore malformed localStorage entries
    }
  }
  return out;
}

async function kvSet(items: Record<string, unknown>): Promise<void> {
  if (hasChromeStorage()) {
    await chrome.storage.local.set(items);
    return;
  }
  const ls = getWebLocalStorage();
  if (!ls) return;
  for (const [k, v] of Object.entries(items)) {
    try {
      if (v === undefined) {
        ls.removeItem(k);
      } else {
        ls.setItem(k, JSON.stringify(v));
      }
    } catch {
      // Ignore localStorage quota errors
    }
  }
}

async function kvRemove(key: string): Promise<void> {
  if (hasChromeStorage()) {
    await chrome.storage.local.remove(key);
    return;
  }
  const ls = getWebLocalStorage();
  if (ls) {
    ls.removeItem(key);
  }
}

export function detectBrowserUiLanguage(): string {
  if (typeof chrome !== 'undefined' && typeof chrome.i18n?.getUILanguage === 'function') {
    try {
      const uiLang = chrome.i18n.getUILanguage();
      if (uiLang) return uiLang;
    } catch {
      // Fall through to navigator.language
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
    return navigator.language;
  }
  return '';
}

/**
 * Builds first-run defaults from the browser UI language:
 * `vi*` starts in Vietnamese and all other locales start in English. Hán Việt stays off
 * for new users in every locale and can be enabled in reading preferences.
 */
export function resolveFreshInstallDefaults(browserLang?: string): ExtensionSettings {
  const lang = (browserLang ?? detectBrowserUiLanguage()).trim().toLowerCase();
  const isVietnamese = /^vi(?:[-_]|$)/.test(lang);
  return {
    ...DEFAULT_SETTINGS,
    ...(typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__ && { translationMode: 'hybrid' as const }),
    uiLocale: isVietnamese ? 'vi' : 'en',
    sourceLang: 'zh-TW',
    targetLang: isVietnamese ? 'vi' : 'en',
    cardHanViet: false,
    readingAppearance: normalizeReadingAppearance({
      ...DEFAULT_SETTINGS.readingAppearance,
      translateHanViet: false,
      captionHanViet: false,
      filterPinyin: DEFAULT_SETTINGS.hidePinyinThreshold > 0,
      rankLimit: DEFAULT_SETTINGS.hidePinyinThreshold,
      highlightRank: DEFAULT_SETTINGS.enableLevelColor
        ? DEFAULT_SETTINGS.highLevelThreshold
        : Number.MAX_SAFE_INTEGER,
      highlightColor: DEFAULT_SETTINGS.highLevelColor
    }),
    youtube: {
      enabled: DEFAULT_SETTINGS.showFloatingBox,
      pinyin: DEFAULT_SETTINGS.showPinyin,
      hideNative: DEFAULT_SETTINGS.hideNativeCaptions,
      hanViet: false
    }
  };
}

const productionBuild = typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__;

const workerOrigin = typeof __DUNO_WORKER_ORIGIN__ === 'string' ? __DUNO_WORKER_ORIGIN__ : '';

export function isOnlineTranslationConsented(
  settings: Pick<ExtensionSettings, 'pageHostedConsent' | 'pageOnlineConsent' | 'hostedAiBaseUrl'>
): boolean {
  const hosted = productionBuild || Boolean(settings.hostedAiBaseUrl?.trim());
  return hosted ? settings.pageHostedConsent === true : settings.pageOnlineConsent === true;
}

export function buildUnifiedConsentPatch(
  enabled: boolean,
  origin?: string
): Partial<ExtensionSettings> {
  const consentOrigin = enabled ? (origin ?? workerOrigin) : '';
  return {
    captionOnlineConsent: enabled,
    pageOnlineConsent: enabled,
    pageHostedConsent: enabled,
    captionConsentOrigin: consentOrigin,
    pageConsentOrigin: consentOrigin
  };
}

export async function getSettings(): Promise<ExtensionSettings> {
  return runtimeSettings(await readStoredSettings());
}

function runtimeSettings(stored: ExtensionSettings): ExtensionSettings {
  // Retain original upgrade data at rest without handing credentials to public features.
  const settings = { ...stored };
  if (productionBuild) {
    settings.geminiApiKey = '';
    delete settings.geminiKeys;
    delete settings.groqApiKey;
    // A previous release may have used another provider or Google Translate alone.
    if (workerOrigin && stored.pageConsentOrigin !== workerOrigin) settings.pageHostedConsent = false;
    if (workerOrigin && stored.captionConsentOrigin !== workerOrigin) settings.captionOnlineConsent = false;
  }
  // Never revive a previous build's destination when the release has no endpoint.
  if (typeof __DUNO_WORKER_ORIGIN__ === 'string') {
    if (__DUNO_WORKER_ORIGIN__) settings.hostedAiBaseUrl = __DUNO_WORKER_ORIGIN__;
    else if (!__DEV_BUILD__) delete settings.hostedAiBaseUrl;
  }
  return settings;
}

async function readStoredSettings(): Promise<ExtensionSettings> {
  const data = await kvGet([
    SHARED_READING_KEY,
    SETTINGS_KEY,
    GEMMA_FALLBACK_MIGRATION_KEY,
    GEMINI_DEFAULT_MIGRATION_KEY,
    TRANSLATION_MODE_KEY,
    OVERLAY_SIZE_MIGRATION_KEY
  ]);
  const hasPersistedSettings =
    data[SETTINGS_KEY] != null && typeof data[SETTINGS_KEY] === 'object';
  const hasUpgradeMarkers = Boolean(
    data[SHARED_READING_KEY] ||
      data[GEMMA_FALLBACK_MIGRATION_KEY] ||
      data[GEMINI_DEFAULT_MIGRATION_KEY] ||
      data[TRANSLATION_MODE_KEY] ||
      data[OVERLAY_SIZE_MIGRATION_KEY]
  );
  if (!hasPersistedSettings && !hasUpgradeMarkers) {
    const fresh = resolveFreshInstallDefaults();
    await kvSet({
      ...(hasChromeStorage() ? { [SHARED_READING_KEY]: true } : {}),
      [SETTINGS_KEY]: fresh,
      [GEMMA_FALLBACK_MIGRATION_KEY]: true,
      [GEMINI_DEFAULT_MIGRATION_KEY]: true,
      [OVERLAY_SIZE_MIGRATION_KEY]: true
    });
    return fresh;
  }

  const storedRaw = (data[SETTINGS_KEY] || {}) as Partial<ExtensionSettings>;
  const stored = { ...storedRaw, availableModels: DEFAULT_SETTINGS.availableModels };
  // Keep a stable opaque ID if multiple extension contexts upgrade at once.
  const migrateKey = !productionBuild && hasChromeStorage() && !stored.geminiKeys && stored.geminiApiKey?.trim();
  if (migrateKey) {
    stored.geminiKeys = [{ id: 'legacy', name: 'Key 1', apiKey: migrateKey, enabled: true }];
  }
  // v2.0 scaled each caption reading relative to the Pinyin font in pixels.
  // Convert once to a percentage of the source font, including custom scales.
  const migrateReading = hasChromeStorage() && !data[SHARED_READING_KEY];
  if (migrateReading) {
    const live = { ...DEFAULT_SETTINGS, ...stored };
    const old = live.readingAppearance;
    const ratio = live.pinyinFontSize / live.zhFontSize;
    // The opt-in HSK filter took precedence over the older caption rank slider.
    if ((old?.filterPinyin || old?.filterHanViet) && old.hsk !== undefined) {
      stored.hidePinyinThreshold = [0, 150, 300, 600, 1200, 2500, 5000][old.hsk] ?? live.hidePinyinThreshold;
    }
    stored.readingAppearance = normalizeReadingAppearance({
      ...old,
      pinyinSize: ratio * (old?.captionPinyinSize ?? 100),
      hanVietSize: ratio * (old?.captionHanVietSize ?? 100),
      filterPinyin: old?.filterPinyin || live.hidePinyinThreshold > 0,
      pinyinColor: live.pinyinColor,
      highlightColor: live.highLevelColor
    });
    stored.youtube = { enabled: live.showFloatingBox, pinyin: live.showPinyin,
      hideNative: live.hideNativeCaptions,
      hanViet: old?.captionHanViet ?? false, ...stored.youtube };
  }
  const explicitMode = data[TRANSLATION_MODE_KEY] as TranslationEngineMode | undefined;
  if (explicitMode) stored.translationMode = explicitMode;
  // The old default was saved with the settings even if the box was never resized.
  const oldDefaultHeight = !data[OVERLAY_SIZE_MIGRATION_KEY] &&
    stored.overlayHeight === 175 && stored.overlayWidth === undefined;
  if (oldDefaultHeight) stored.overlayHeight = DEFAULT_SETTINGS.overlayHeight;

  // v2.3 switches default Page Translation Mode to Gemini Translate and enables cache + study notes,
  // while strictly preserving explicit local_only or google_first choices.
  const migrateGeminiDefault = !data[GEMINI_DEFAULT_MIGRATION_KEY];
  if (migrateGeminiDefault) {
    stored.pageTranslationCacheEnabled = true;
    stored.pageTranslationIncludeStudy = true;
    if (!stored.pageTranslationMode || stored.pageTranslationMode === 'auto_local') {
      stored.pageTranslationMode = 'ai_first';
    }
  }

  if (stored.readingAppearance) {
    const live = { ...DEFAULT_SETTINGS, ...stored };
    stored.readingAppearance = normalizeReadingAppearance({
      ...stored.readingAppearance,
      rankLimit: live.hidePinyinThreshold,
      highlightRank: live.enableLevelColor ? live.highLevelThreshold : Number.MAX_SAFE_INTEGER,
      pinyinColor: live.pinyinColor,
      highlightColor: live.highLevelColor
    });
  }
  const marker = {
    ...(migrateReading ? { [SHARED_READING_KEY]: true } : {}),
    ...(migrateGeminiDefault ? { [GEMINI_DEFAULT_MIGRATION_KEY]: true } : {})
  };
  if (!data[GEMMA_FALLBACK_MIGRATION_KEY]) {
    const next: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      ...stored,
      liveModel: stored.liveModel || DEFAULT_SETTINGS.liveModel,
      fallbackLiveModel: stored.fallbackLiveModel || 'gemini-3.1-flash-lite',
      sentencesPerBlock: stored.sentencesPerBlock ?? 2,
      minBlockUnits: stored.minBlockUnits ?? 12
    };
    await kvSet({
      ...marker,
      [SETTINGS_KEY]: next,
      [GEMMA_FALLBACK_MIGRATION_KEY]: true,
      [GEMINI_DEFAULT_MIGRATION_KEY]: true,
      [OVERLAY_SIZE_MIGRATION_KEY]: true
    });
    return next;
  }

  if (migrateReading || migrateKey || migrateGeminiDefault || !data[OVERLAY_SIZE_MIGRATION_KEY]) {
    await kvSet({
      [OVERLAY_SIZE_MIGRATION_KEY]: true,
      ...marker,
      ...(migrateReading || migrateKey || migrateGeminiDefault || oldDefaultHeight
        ? { [SETTINGS_KEY]: stored }
        : {})
    });
  }
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    siteReadingModes:
      stored.siteReadingModes && typeof stored.siteReadingModes === 'object'
        ? stored.siteReadingModes
        : {},
    siteBlacklist: Array.isArray(stored.siteBlacklist) ? stored.siteBlacklist : []
  };
}

let lastSettingsWrite: Promise<unknown> = Promise.resolve();

export function saveSettings(partial: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const nextWrite = lastSettingsWrite.then(async () => {
    const current = await readStoredSettings();
    const changes = { ...partial };
    if (productionBuild) {
      delete changes.geminiApiKey;
      delete changes.geminiKeys;
      delete changes.groqApiKey;
      delete changes.hostedAiBaseUrl;
      delete changes.pageConsentOrigin;
      delete changes.captionConsentOrigin;
      if (changes.pageHostedConsent !== undefined) {
        changes.pageConsentOrigin = changes.pageHostedConsent ? workerOrigin : '';
      }
      if (changes.captionOnlineConsent !== undefined) {
        changes.captionConsentOrigin = changes.captionOnlineConsent ? workerOrigin : '';
      }
    }
    const next = { ...current, ...changes };
    if (changes.geminiKeys) {
      next.geminiApiKey = changes.geminiKeys.find(key => key.enabled)?.apiKey ?? '';
    }
    await kvSet({ [SETTINGS_KEY]: next });
    return runtimeSettings(next);
  });
  lastSettingsWrite = nextWrite.catch(() => {});
  return nextWrite;
}

export function setSiteReadingMode(hostOrUrl: string, mode: ReadingMode): Promise<ExtensionSettings> {
  const host = normalizeSiteHostname(hostOrUrl);
  if (!host) return getSettings();
  const nextWrite = lastSettingsWrite.then(async () => {
    const current = await readStoredSettings();
    const nextModes = { ...(current.siteReadingModes || {}) };
    nextModes[host] = mode;
    const next = { ...current, siteReadingModes: nextModes };
    await kvSet({ [SETTINGS_KEY]: next });
    return runtimeSettings(next);
  });
  lastSettingsWrite = nextWrite.catch(() => {});
  return nextWrite;
}

export function resetSiteReadingMode(hostOrUrl: string): Promise<ExtensionSettings> {
  const host = normalizeSiteHostname(hostOrUrl);
  if (!host) return getSettings();
  const nextWrite = lastSettingsWrite.then(async () => {
    const current = await readStoredSettings();
    const nextModes = { ...(current.siteReadingModes || {}) };
    delete nextModes[host];
    const next = { ...current, siteReadingModes: nextModes };
    await kvSet({ [SETTINGS_KEY]: next });
    return runtimeSettings(next);
  });
  lastSettingsWrite = nextWrite.catch(() => {});
  return nextWrite;
}

export function setSiteBlacklist(hostOrUrl: string, blacklisted: boolean): Promise<ExtensionSettings> {
  const host = normalizeSiteHostname(hostOrUrl);
  if (!host) return getSettings();
  const nextWrite = lastSettingsWrite.then(async () => {
    const current = await readStoredSettings();
    const existing = (current.siteBlacklist || [])
      .map((entry) => normalizeSiteHostname(entry))
      .filter((entry): entry is string => Boolean(entry));
    const set = new Set(existing);
    if (blacklisted) {
      set.add(host);
    } else {
      set.delete(host);
    }
    const next = { ...current, siteBlacklist: [...set] };
    await kvSet({ [SETTINGS_KEY]: next });
    return runtimeSettings(next);
  });
  lastSettingsWrite = nextWrite.catch(() => {});
  return nextWrite;
}

// The engine has its own key so a concurrent color, vocabulary or Notebook update cannot overwrite it.
export async function setTranslationMode(mode: TranslationEngineMode): Promise<void> {
  await kvSet({ [TRANSLATION_MODE_KEY]: mode });
}

export function onTranslationModeChanged(callback: (mode: TranslationEngineMode) => void): void {
  if (!hasChromeStorage()) return;
  chrome.storage.onChanged.addListener((changes, area) => {
    const mode = changes[TRANSLATION_MODE_KEY]?.newValue as TranslationEngineMode | undefined;
    if (area === 'local' && mode) callback(mode);
  });
}

export function onSettingsChanged(cb: (settings: ExtensionSettings) => void): () => void {
  if (!hasChromeStorage()) {
    return () => {};
  }
  let revision = 0;
  const listener = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string
  ) => {
    if (areaName !== 'local' ||
        (!changes[SETTINGS_KEY] && !changes[TRANSLATION_MODE_KEY] && !changes[KNOWN_WORDS_KEY])) return;
    const requested = ++revision;
    getSettings().then((settings) => {
      if (requested === revision) cb(settings);
    }).catch(console.warn);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export async function getStoredSession(): Promise<MeetingSession | null> {
  const data = await kvGet(ACTIVE_SESSION_KEY);
  return (data[ACTIVE_SESSION_KEY] as MeetingSession) || null;
}

export async function saveStoredSession(session: MeetingSession): Promise<void> {
  if (!session.id) {
    session.id = `${session.meetingCode}-${session.startedAt}`;
  }
  await kvSet({ [ACTIVE_SESSION_KEY]: session });

  // Also keep non-empty sessions synced inside the multi-session archive (up to 20 recent meetings)
  if (session.segments.length > 0) {
    const archive = await getSessionArchive();
    const idx = archive.findIndex((s) => s.id === session.id);
    if (idx >= 0) {
      archive[idx] = session;
    } else {
      archive.unshift(session);
    }
    archive.sort((a, b) => (b.updatedAt || b.startedAt) - (a.updatedAt || a.startedAt));
    await kvSet({
      [SESSION_ARCHIVE_KEY]: archive.slice(0, MAX_ARCHIVED_SESSIONS)
    });
  }
}

export async function getSessionArchive(): Promise<MeetingSession[]> {
  const data = await kvGet(SESSION_ARCHIVE_KEY);
  return Array.isArray(data[SESSION_ARCHIVE_KEY])
    ? (data[SESSION_ARCHIVE_KEY] as MeetingSession[])
    : [];
}

export function formatLocalDateYYYYMMDD(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatLocalTimeHHMM(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

const AUTO_GENERATED_SESSION_TITLE_RE =
  /^(?:Cuộc họp\s+.*|Meeting\s+.*|\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?\s*#\d+)$/i;

export function isAutoGeneratedSessionTitle(title?: string): boolean {
  const trimmed = (title || '').trim();
  return !trimmed || AUTO_GENERATED_SESSION_TITLE_RE.test(trimmed);
}

export function generateDefaultSessionTitle(
  startedAt: number,
  existingSessions: MeetingSession[]
): string {
  const dateStr = formatLocalDateYYYYMMDD(startedAt);
  const timeStr = formatLocalTimeHHMM(startedAt);
  let maxSeq = 0;
  let sameDayCount = 0;

  for (const s of existingSessions) {
    if (formatLocalDateYYYYMMDD(s.startedAt) === dateStr) {
      sameDayCount++;
    }
    const m = (s.title || '').match(
      new RegExp(`^${dateStr}(?:\\s+\\d{2}:\\d{2})?\\s*#(\\d+)`)
    );
    if (m?.[1]) {
      maxSeq = Math.max(maxSeq, Number(m[1]));
    }
  }

  const nextNum = Math.max(maxSeq, sameDayCount) + 1;
  return `${dateStr} ${timeStr} #${nextNum}`;
}

/**
 * Computes chronological display titles (`YYYY-MM-DD HH:mm #1` -> `#2` -> `#K` where newest = highest #K)
 * across all sessions of each day while strictly preserving any custom title set by the user!
 */
export function computeChronologicalSessionTitles(
  active: MeetingSession | null,
  archive: MeetingSession[]
): Map<string, string> {
  const uniqueByKey = new Map<string, MeetingSession>();
  for (const s of archive) {
    const key = s.id || `${s.meetingCode}-${s.startedAt}`;
    uniqueByKey.set(key, s);
  }
  if (active) {
    const activeKey = active.id || `${active.meetingCode}-${active.startedAt}`;
    uniqueByKey.set(activeKey, active);
  }

  // Group by local YYYY-MM-DD and sort ascending by startedAt (oldest #1 -> newest #K)
  const byDate = new Map<string, { key: string; session: MeetingSession }[]>();
  for (const [key, session] of uniqueByKey.entries()) {
    const dateStr = formatLocalDateYYYYMMDD(session.startedAt);
    const arr = byDate.get(dateStr) || [];
    arr.push({ key, session });
    byDate.set(dateStr, arr);
  }

  const out = new Map<string, string>();
  for (const [dateStr, items] of byDate.entries()) {
    items.sort((a, b) => a.session.startedAt - b.session.startedAt);
    items.forEach(({ key, session }, idx) => {
      const seq = idx + 1;
      if (!isAutoGeneratedSessionTitle(session.title)) {
        out.set(key, session.title.trim());
      } else {
        out.set(key, `${dateStr} ${formatLocalTimeHHMM(session.startedAt)} #${seq}`);
      }
    });
  }

  return out;
}

export async function saveArchivedSummary(sessionId: string, summary: string): Promise<MeetingSession> {
  // Re-read after the network round trip to preserve renames and respect deletion.
  const archive = await getSessionArchive();
  const session = archive.find(entry => entry.id === sessionId);
  if (!session) throw new Error('Session unavailable.');
  session.aiSummary = summary;
  await kvSet({ [SESSION_ARCHIVE_KEY]: archive });
  return session;
}

export async function removeArchivedSession(sessionId: string): Promise<MeetingSession[]> {
  const archive = await getSessionArchive();
  const filtered = archive.filter((s) => s.id !== sessionId);
  await kvSet({ [SESSION_ARCHIVE_KEY]: filtered });
  return filtered;
}

export async function renameStoredSession(
  sessionId: string,
  newTitle: string
): Promise<{ active: MeetingSession | null; archive: MeetingSession[] }> {
  const cleanTitle = newTitle.trim();
  const active = await getStoredSession();
  const archive = await getSessionArchive();

  if (active && (active.id === sessionId || sessionId === 'live')) {
    active.title = cleanTitle;
    await kvSet({ [ACTIVE_SESSION_KEY]: active });
  }

  let archiveChanged = false;
  for (const item of archive) {
    if (item.id === sessionId || (active && sessionId === 'live' && item.id === active.id)) {
      item.title = cleanTitle;
      archiveChanged = true;
    }
  }
  if (archiveChanged) {
    await kvSet({ [SESSION_ARCHIVE_KEY]: archive });
  }

  return { active, archive };
}

export async function getKnownWords(): Promise<string[]> {
  const data = await kvGet(KNOWN_WORDS_KEY);
  return Array.isArray(data[KNOWN_WORDS_KEY]) ? (data[KNOWN_WORDS_KEY] as string[]) : [];
}

export async function getSavedVocab(): Promise<SavedVocabItem[]> {
  const data = await kvGet(SAVED_VOCAB_KEY);
  return Array.isArray(data[SAVED_VOCAB_KEY]) ? (data[SAVED_VOCAB_KEY] as SavedVocabItem[]) : [];
}

export async function setPendingNotebookLMPayload(
  payload: PendingNotebookLMPayload | null
): Promise<void> {
  if (!payload) {
    await kvRemove(NOTEBOOKLM_PAYLOAD_KEY);
    return;
  }
  await kvSet({ [NOTEBOOKLM_PAYLOAD_KEY]: payload });
}

export async function getPendingNotebookLMPayload(): Promise<PendingNotebookLMPayload | null> {
  const data = await kvGet(NOTEBOOKLM_PAYLOAD_KEY);
  const payload = data[NOTEBOOKLM_PAYLOAD_KEY] as PendingNotebookLMPayload | undefined;
  if (!payload) return null;
  if (Date.now() - payload.createdAt > 15 * 60 * 1000) {
    await kvRemove(NOTEBOOKLM_PAYLOAD_KEY);
    return null;
  }
  return payload;
}

export async function setNotebookExportStatus(
  status: NotebookExportStatus | null
): Promise<void> {
  if (!status) {
    await kvRemove(NOTEBOOKLM_STATUS_KEY);
    return;
  }
  await kvSet({ [NOTEBOOKLM_STATUS_KEY]: status });
}

export async function getNotebookExportStatus(): Promise<NotebookExportStatus | null> {
  const data = await kvGet(NOTEBOOKLM_STATUS_KEY);
  const status = data[NOTEBOOKLM_STATUS_KEY] as NotebookExportStatus | undefined;
  return status || null;
}

export async function setPendingDictionaryDetails(
  details: PendingDictionaryDetails | null
): Promise<void> {
  if (!details) {
    await kvRemove(DICTIONARY_DETAILS_KEY);
    return;
  }
  await kvSet({ [DICTIONARY_DETAILS_KEY]: details });
}

export async function getPendingDictionaryDetails(): Promise<PendingDictionaryDetails | null> {
  const data = await kvGet(DICTIONARY_DETAILS_KEY);
  const details = data[DICTIONARY_DETAILS_KEY] as PendingDictionaryDetails | undefined;
  if (!details) return null;
  if (Date.now() - details.createdAt > 15 * 60 * 1000) {
    await kvRemove(DICTIONARY_DETAILS_KEY);
    return null;
  }
  return details;
}

export async function consumePendingDictionaryDetails(): Promise<PendingDictionaryDetails | null> {
  const details = await getPendingDictionaryDetails();
  if (!details) return null;
  await kvRemove(DICTIONARY_DETAILS_KEY);
  return details;
}

export async function setPendingPageTranslation(
  pending: PendingPageTranslation | null
): Promise<void> {
  if (!pending) {
    await kvRemove(PAGE_TRANSLATION_PENDING_KEY);
    return;
  }
  await kvSet({ [PAGE_TRANSLATION_PENDING_KEY]: pending });
}

export async function getPendingPageTranslation(): Promise<PendingPageTranslation | null> {
  const data = await kvGet(PAGE_TRANSLATION_PENDING_KEY);
  const pending = data[PAGE_TRANSLATION_PENDING_KEY] as PendingPageTranslation | undefined;
  if (!pending) return null;
  if (Date.now() - pending.createdAt > 15 * 60 * 1000) {
    await kvRemove(PAGE_TRANSLATION_PENDING_KEY);
    return null;
  }
  return pending;
}

export async function consumePendingPageTranslation(): Promise<PendingPageTranslation | null> {
  const pending = await getPendingPageTranslation();
  if (!pending) return null;
  await kvRemove(PAGE_TRANSLATION_PENDING_KEY);
  return pending;
}

export async function setPendingSettingsFocus(
  section: PendingSettingsFocusSection | null
): Promise<void> {
  if (!section) {
    await kvRemove(SETTINGS_FOCUS_PENDING_KEY);
    return;
  }
  await kvSet({
    [SETTINGS_FOCUS_PENDING_KEY]: { section, createdAt: Date.now() }
  });
}

export async function consumePendingSettingsFocus(): Promise<PendingSettingsFocusSection | null> {
  const data = await kvGet(SETTINGS_FOCUS_PENDING_KEY);
  const pending = data[SETTINGS_FOCUS_PENDING_KEY] as
    | { section?: unknown; createdAt?: number }
    | undefined;
  if (!pending) return null;
  await kvRemove(SETTINGS_FOCUS_PENDING_KEY);
  if (typeof pending.createdAt === 'number' && Date.now() - pending.createdAt > 15 * 60 * 1000) {
    return null;
  }
  if (pending.section === 'page_translation' || pending.section === 'ai') {
    return pending.section;
  }
  return null;
}

let lastKnownWrite: Promise<unknown> = Promise.resolve();

export function setKnownWord(key: string, known: boolean): Promise<string[]> {
  // Serialize edits from simultaneous tabs to avoid dropping another word.
  const update = lastKnownWrite.then(async () => {
    const words = new Set(await getKnownWords());
    if (known) words.add(key);
    else words.delete(key);
    const next = [...words];
    await kvSet({ [KNOWN_WORDS_KEY]: next });
    return next;
  });
  lastKnownWrite = update.catch(() => {});
  return update;
}
