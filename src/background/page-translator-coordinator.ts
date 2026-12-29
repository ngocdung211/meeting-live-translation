import { detectGoogleSourceLang, GoogleHttpError, translateWithGoogle } from '../shared/google-translate';
import { recordTranslation } from '../shared/translation-history';
import {
  formatPageTranslationError,
  formatPageTranslationProviderLabel,
  hashPageTranslationContext,
  PAGE_TRANSLATION_STUDY_MAX_CHARS,
  resolveLocalSourceCandidates,
  resolveLocalTargetCandidates,
  validatePageTranslationText,
  type LocalAvailabilityProbe,
  type PageTranslationProvider,
  type PageTranslationResult,
  type PageTranslationStreamUpdate
} from '../shared/page-translation';
import { isHostnameBlacklisted } from '../shared/site-blacklist';
import { setPendingPageTranslation } from '../shared/storage';
import {
  clearTranslationCache,
  getCachedPageTranslation,
  getTranslationCacheCount,
  setCachedPageTranslation
} from '../shared/translation-cache';
import {
  HOSTED_AI_UNCONFIGURED,
  type ExtensionSettings,
  type PendingPageTranslation,
  type RuntimeMessage
} from '../shared/types';
import { translatePageTextViaGemini } from './gemini';
import { translatePageTextViaHostedAi } from './hosted-ai';
import { openSidePanelWithPending } from './side-panel';

const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
const MAX_CANCELLED_HISTORY = 100;

const activeControllers = new Map<string, AbortController>();
const cancelledRequestIds = new Set<string>();
let creatingOffscreen: Promise<void> | null = null;

function markCancelled(requestId: string): void {
  if (!requestId) return;
  cancelledRequestIds.add(requestId);
  if (cancelledRequestIds.size > MAX_CANCELLED_HISTORY) {
    const oldest = cancelledRequestIds.values().next().value;
    if (oldest !== undefined) cancelledRequestIds.delete(oldest);
  }
}

async function hasExtensionContext(
  contextType: 'SIDE_PANEL' | 'OFFSCREEN_DOCUMENT'
): Promise<boolean> {
  if (typeof chrome.runtime?.getContexts !== 'function') {
    return false;
  }
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [contextType as chrome.runtime.ContextType]
    });
    return contexts.length > 0;
  } catch {
    return false;
  }
}

async function ensureOffscreenDocument(): Promise<boolean> {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== 'function') {
    return false;
  }
  if (await hasExtensionContext('OFFSCREEN_DOCUMENT')) {
    return true;
  }
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: [chrome.offscreen.Reason?.DOM_PARSER ?? ('DOM_PARSER' as chrome.offscreen.Reason)],
        justification:
          'Run Chrome built-in on-device Translator API when the Side Panel is closed.'
      })
      .catch(() => {
        // Ignore "Only a single offscreen document may be created" race errors.
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
  return true;
}

export function cancelPageTranslationRequest(requestId: string): void {
  markCancelled(requestId);
  const controller = activeControllers.get(requestId);
  if (controller) {
    controller.abort();
    activeControllers.delete(requestId);
  }
  hasExtensionContext('OFFSCREEN_DOCUMENT')
    .then((hasOffscreen) => {
      if (hasOffscreen) {
        chrome.runtime
          .sendMessage({ type: 'OFFSCREEN_CANCEL_PAGE_TRANSLATION', requestId })
          .catch(() => {});
      }
    })
    .catch(() => {});
  hasExtensionContext('SIDE_PANEL')
    .then((hasSidePanel) => {
      if (hasSidePanel) {
        chrome.runtime
          .sendMessage({ type: 'SIDEPANEL_CANCEL_PAGE_TRANSLATION', requestId })
          .catch(() => {});
      }
    })
    .catch(() => {});
}

export async function checkLocalTranslatorAvailability(
  sourceLanguage?: string,
  targetLanguage?: string,
  text = ''
): Promise<LocalAvailabilityProbe> {
  const candidates = resolveLocalSourceCandidates(text, sourceLanguage);
  const resolvedTarget = (targetLanguage || '').trim() || 'en';
  const targetCandidates = resolveLocalTargetCandidates(resolvedTarget);
  const fallback: LocalAvailabilityProbe = {
    availability: 'unsupported',
    sourceLanguage: candidates[0] || sourceLanguage || 'auto',
    targetLanguage: targetCandidates[0] || resolvedTarget
  };

  if (await hasExtensionContext('SIDE_PANEL')) {
    const res = (await chrome.runtime
      .sendMessage({
        type: 'SIDEPANEL_CHECK_TRANSLATOR',
        sourceLanguage,
        targetLanguage: resolvedTarget
      })
      .catch(() => null)) as (LocalAvailabilityProbe & { ok?: boolean }) | null;
    if (res?.ok && res.availability) {
      return {
        availability: res.availability,
        sourceLanguage: res.sourceLanguage,
        targetLanguage: res.targetLanguage
      };
    }
  }

  const offscreenReady = await ensureOffscreenDocument();
  if (!offscreenReady) return fallback;

  const res = (await chrome.runtime
    .sendMessage({
      type: 'OFFSCREEN_CHECK_TRANSLATOR',
      sourceLanguage,
      targetLanguage: resolvedTarget
    })
    .catch(() => null)) as (LocalAvailabilityProbe & { ok?: boolean }) | null;

  if (res?.ok && res.availability) {
    return {
      availability: res.availability,
      sourceLanguage: res.sourceLanguage,
      targetLanguage: res.targetLanguage
    };
  }
  return fallback;
}

const orders = {
  ai_first: ['gemini', 'google', 'local_translator'],
  auto_local: ['local_translator', 'gemini', 'google'],
  google_first: ['google', 'gemini'],
  local_only: ['local_translator']
} as const;

type PageRequest = Extract<RuntimeMessage, { type: 'TRANSLATE_PAGE_TEXT' }>;

function resolveStudyAndContext(
  settings: ExtensionSettings,
  charCount: number,
  explain: boolean,
  fromCaptionSurface: boolean
): { includeStudy: boolean; customContext: string; contextHash: string } {
  const includeStudy =
    !explain &&
    settings.pageTranslationIncludeStudy !== false &&
    charCount <= PAGE_TRANSLATION_STUDY_MAX_CHARS;
  const pageContext = (settings.pageTranslationContext || '').trim();
  const meetingContext = fromCaptionSurface ? (settings.meetingContext || '').trim() : '';
  const customContext =
    meetingContext && pageContext
      ? `Meeting context:\n${meetingContext}\n\nPage translation context:\n${pageContext}`
      : meetingContext || pageContext;
  const contextHash = hashPageTranslationContext(customContext);
  return { includeStudy, customContext, contextHash };
}

export async function commitLocalPageTranslation(
  message: Extract<RuntimeMessage, { type: 'COMMIT_LOCAL_PAGE_TRANSLATION' }>,
  settings: ExtensionSettings,
  hostname = ''
): Promise<{ ok: boolean }> {
  if (isHostnameBlacklisted(hostname, settings.siteBlacklist)) return { ok: false };
  const validation = validatePageTranslationText(message.sourceText);
  const translatedText = (message.translatedText || '').trim();
  if (!validation.ok || !translatedText) {
    return { ok: false };
  }

  const localOnly =
    settings.pageTranslationMode === 'local_only' ||
    message.restricted === true ||
    isHostnameBlacklisted(hostname, settings.localOnlySites);
  const { includeStudy, contextHash } = resolveStudyAndContext(
    settings,
    validation.charCount,
    false,
    false
  );

  const sourceLanguage =
    (message.sourceLanguage || '').trim() ||
    resolveLocalSourceCandidates(validation.text, settings.sourceLang)[0];
  const targetLanguage = (message.targetLanguage || settings.targetLang || '').trim() || 'en';

  if (settings.pageTranslationCacheEnabled) {
    await setCachedPageTranslation(
      {
        sourceText: validation.text,
        sourceLanguage,
        targetLanguage,
        provider: 'local_translator',
        translatedText,
        includeStudy,
        contextHash
      },
      { enabled: true }
    ).catch(() => {});
  }

  const manual = message.manual === true;
  const restricted = !manual || localOnly;
  await recordTranslation(
    validation.text,
    translatedText,
    restricted,
    manual,
    sourceLanguage,
    targetLanguage
  ).catch(() => {});
  return { ok: true };
}

export function cancelActiveTranslations(): void {
  for (const id of activeControllers.keys()) cancelPageTranslationRequest(id);
}

export async function coordinatePageTranslation(
  message: Extract<RuntimeMessage, { type: 'TRANSLATE_PAGE_TEXT' }>,
  settings: ExtensionSettings,
  hostname = '',
  progress?: (provider: string) => void,
  manual = false,
  onStream?: (update: PageTranslationStreamUpdate) => void
): Promise<PageTranslationResult> {
  const locale = settings.uiLocale || 'vi';
  const requestId = message.requestId || `pt-${Date.now()}`;

  if (cancelledRequestIds.has(requestId)) {
    return {
      ok: false,
      requestId,
      code: 'CANCELLED',
      error: formatPageTranslationError('CANCELLED', locale)
    };
  }

  const validation = validatePageTranslationText(message.text);
  if (!validation.ok) {
    return {
      ok: false,
      requestId,
      code: validation.code,
      error: formatPageTranslationError(validation.code, locale, {
        charCount: validation.charCount,
        maxChars: validation.maxChars
      }),
      charCount: validation.charCount,
      maxChars: validation.maxChars
    };
  }

  const started = Date.now();
  const text = validation.text;
  const targetLanguage = (message.targetLanguage || settings.targetLang || '').trim() || 'en';
  const sourceLanguage = (message.sourceLanguage || settings.sourceLang || '').trim() || 'auto';
  const sourceCandidates = resolveLocalSourceCandidates(text, sourceLanguage);
  const googleSourceLang = detectGoogleSourceLang(text, sourceLanguage);
  const mode = settings.pageTranslationMode ?? 'ai_first';
  const localOnly = mode === 'local_only' || message.mode === 'local_only' ||
    isHostnameBlacklisted(hostname, settings.localOnlySites);
  const failure = (code: 'CANCELLED' | 'CONSENT_REQUIRED' | 'OFFLINE' | 'REMOTE_ERROR' | 'RATE_LIMITED'): PageTranslationResult =>
    ({ ok: false, requestId, code, error: formatPageTranslationError(code, locale) });
  if (isHostnameBlacklisted(hostname, settings.siteBlacklist)) {
    return { ok: false, requestId, code: 'LOCAL_UNAVAILABLE',
      error: locale === 'en' ? 'Site blocked.' : 'Trang web đã bị chặn.' };
  }

  const isHostedMode = (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) ||
    Boolean(settings.hostedAiBaseUrl?.trim());
  const hasAiConsent = isHostedMode
    ? settings.pageHostedConsent === true
    : settings.pageOnlineConsent === true;
  const explain = message.explain === true;
  if (explain && (localOnly || !hasAiConsent)) {
    return failure('CONSENT_REQUIRED');
  }
  // Legacy explicit one-shot Gemini consent never authorizes automatic fallback.
  const explicit = message.mode === 'remote_fallback';
  if (
    explicit &&
    (localOnly ||
      (isHostedMode ? settings.pageHostedConsent !== true : settings.pageOnlineConsent === false) ||
      !message.allowRemoteFallback)
  ) {
    return failure('CONSENT_REQUIRED');
  }
  const { includeStudy, customContext, contextHash } = resolveStudyAndContext(
    settings,
    validation.charCount,
    explain,
    message.fromCaptionSurface === true
  );
  const effectiveMode = message.mode === 'ai_first' ? 'ai_first' : mode;
  if (
    !explicit &&
    !explain &&
    !localOnly &&
    !hasAiConsent &&
    settings.pageOnlineConsent !== true &&
    (effectiveMode === 'ai_first' || effectiveMode === 'google_first')
  ) {
    return failure('CONSENT_REQUIRED');
  }
  const aiAvailable = !(
    typeof __DEV_BUILD__ === 'boolean' &&
    !__DEV_BUILD__ &&
    HOSTED_AI_UNCONFIGURED
  );
  const providers: readonly PageTranslationProvider[] = explicit || explain ? ['gemini']
    : localOnly || (!hasAiConsent && settings.pageOnlineConsent !== true)
      ? orders.local_only
      : (orders[effectiveMode] ?? orders.local_only).filter(provider =>
          provider === 'local_translator' ||
          (provider === 'google' ? settings.pageOnlineConsent === true : hasAiConsent && aiAvailable));
  const controller = new AbortController();
  const signal = controller.signal;
  activeControllers.set(requestId, controller);
  let last = failure('OFFLINE');
  let localFailure: PageTranslationResult | undefined;
  try {
    for (const provider of providers) {
      if (signal.aborted) return failure('CANCELLED');
      const local = provider === 'local_translator';
      progress?.(formatPageTranslationProviderLabel(provider, locale));
      if (!explain && settings.pageTranslationCacheEnabled && !message.bypassCache) {
        for (const language of local ? sourceCandidates : [sourceLanguage]) {
          const cached = await getCachedPageTranslation({
            sourceText: text, sourceLanguage: language, targetLanguage, provider, includeStudy, contextHash
          }, { enabled: true }).catch(() => null);
          if (signal.aborted) return failure('CANCELLED');
          if (cached) {
            last = {
              ok: true,
              requestId,
              sourceText: text,
              translatedText: cached.translatedText,
              ...(cached.vocab?.length ? { vocab: cached.vocab } : {}),
              ...(cached.nuance ? { nuance: cached.nuance } : {}),
              sourceLanguage: language,
              targetLanguage,
              provider,
              model: cached.model,
              providerLabel: formatPageTranslationProviderLabel(provider, locale, cached.model),
              fromCache: true
            };
            break;
          }
        }
      }
      if (!last.ok) {
        if (!local && globalThis.navigator?.onLine === false) continue;
        if (local) {
          last = await translateLocally(
            { ...message, requestId, text, sourceLanguage, targetLanguage },
            settings
          );
          if (!last.ok) localFailure = last;
        } else if (provider === 'gemini') {
          const isDevBuild = typeof __DEV_BUILD__ === 'boolean' ? __DEV_BUILD__ : true;
          last =
            isHostedMode || !isDevBuild
              ? await translatePageTextViaHostedAi(text, settings, {
                  requestId,
                  sourceLanguage,
                  targetLanguage,
                  signal,
                  explain,
                  includeStudy,
                  customContext,
                  firstTokenTimeoutMs: 5000,
                  totalTimeoutMs: 12000,
                  onStream
                })
              : await translatePageTextViaGemini(text, settings, {
                  requestId,
                  sourceLanguage,
                  targetLanguage,
                  signal,
                  explain,
                  includeStudy,
                  customContext,
                  firstTokenTimeoutMs: 5000,
                  totalTimeoutMs: 12000,
                  onStream
                });
        } else {
          try {
            const googleResult = await translateWithGoogle(text, {
              sourceLang: googleSourceLang,
              targetLang: targetLanguage,
              signal,
              timeoutMs: 5000,
              credentials: 'omit',
              redirect: 'error'
            });
            last = {
              ok: true,
              requestId,
              sourceText: text,
              translatedText: googleResult.translatedText,
              provider,
              sourceLanguage,
              targetLanguage,
              providerLabel: formatPageTranslationProviderLabel(provider, locale)
            };
          } catch (error) {
            last = failure(error instanceof GoogleHttpError && error.status === 429
              ? 'RATE_LIMITED' : 'REMOTE_ERROR');
          }
        }
      }
      if (signal.aborted) return failure('CANCELLED');
      if (!last.ok) {
        if (last.code === 'CANCELLED') return last;
        continue;
      }
      if (!explain && settings.pageTranslationCacheEnabled && !last.fromCache) {
        await setCachedPageTranslation({
          sourceText: text,
          sourceLanguage: last.sourceLanguage,
          targetLanguage,
          provider,
          translatedText: last.translatedText,
          ...(last.vocab?.length ? { vocab: last.vocab } : {}),
          ...(last.nuance ? { nuance: last.nuance } : {}),
          model: last.model,
          includeStudy,
          contextHash
        }, { enabled: true }).catch(() => {});
      }
      if (signal.aborted) return failure('CANCELLED');
      if (!explain) {
        // Keep site restrictions on replay without storing the page URL.
        const restricted = !manual || localOnly;
        const recordedSource = sourceLanguage === 'auto' ? last.sourceLanguage || sourceLanguage : sourceLanguage;
        await recordTranslation(
          text,
          last.translatedText,
          restricted,
          manual,
          recordedSource,
          targetLanguage
        ).catch(() => {});
      }
      if (signal.aborted) return failure('CANCELLED');
      return { ...last, providerLabel: last.providerLabel + ' · ' + (Date.now() - started) + ' ms' };
    }
    if (localFailure && !localFailure.ok) {
      return { ...localFailure, canOfferRemoteFallback: !isHostedMode && !localOnly && settings.pageOnlineConsent === undefined };
    }
    return last;
  } finally {
    activeControllers.delete(requestId);
  }
}

async function translateLocally(message: PageRequest, settings: ExtensionSettings): Promise<PageTranslationResult> {
  const { requestId, targetLanguage, text } = message;
  const locale = settings.uiLocale;
  let localResult: PageTranslationResult | null = null;
  if (await hasExtensionContext('SIDE_PANEL')) {
    const sidePanelReply = (await chrome.runtime
      .sendMessage({
        type: 'SIDEPANEL_LOCAL_TRANSLATE',
        requestId,
        text,
        sourceLanguage: message.sourceLanguage,
        targetLanguage,
        locale
      })
      .catch(() => null)) as PageTranslationResult | null;
    if (sidePanelReply && typeof sidePanelReply.ok === 'boolean') {
      localResult = sidePanelReply;
    }
  }

  if (!localResult) {
    const offscreenReady = await ensureOffscreenDocument();
    if (offscreenReady) {
      const offscreenReply = (await chrome.runtime
        .sendMessage({
          type: 'OFFSCREEN_TRANSLATE_PAGE',
          requestId,
          text,
          sourceLanguage: message.sourceLanguage,
          targetLanguage,
          locale
        })
        .catch(() => null)) as PageTranslationResult | null;
      if (offscreenReply && typeof offscreenReply.ok === 'boolean') {
        localResult = offscreenReply;
      }
    }
  }

  if (cancelledRequestIds.has(requestId)) {
    return {
      ok: false,
      requestId,
      code: 'CANCELLED',
      error: formatPageTranslationError('CANCELLED', locale)
    };
  }

  if (!localResult) {
    return {
      ok: false,
      requestId,
      code: 'LOCAL_UNAVAILABLE',
      error: formatPageTranslationError('LOCAL_UNAVAILABLE', locale),
      availability: 'unsupported',
      sourceLanguage: message.sourceLanguage || resolveLocalSourceCandidates(text, message.sourceLanguage)[0],
      targetLanguage,
      canOfferRemoteFallback: false
    };
  }

  return localResult;
}

export async function openTranslateInSidePanel(
  message: Extract<RuntimeMessage, { type: 'OPEN_TRANSLATE_IN_SIDEPANEL' }>,
  senderTabId?: number
): Promise<void> {
  const payload: PendingPageTranslation = {
    text: (message.text || '').trim(),
    ...(message.sourceLanguage ? { sourceLanguage: message.sourceLanguage } : {}),
    ...(message.targetLanguage ? { targetLanguage: message.targetLanguage } : {}),
    ...(message.promptDownload ? { promptDownload: true } : {}),
    createdAt: Date.now()
  };

  await openSidePanelWithPending({
    senderTabId,
    payload,
    persistPending: setPendingPageTranslation,
    message: { type: 'PAGE_TRANSLATION_REQUESTED', payload }
  });
}

export async function getPageTranslationCacheStats(): Promise<{ ok: true; count: number }> {
  const count = await getTranslationCacheCount();
  return { ok: true, count };
}

export async function clearPageTranslationCache(): Promise<{ ok: true }> {
  await clearTranslationCache();
  return { ok: true };
}
