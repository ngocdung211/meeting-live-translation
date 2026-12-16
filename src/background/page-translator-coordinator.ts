import {
  detectChineseSourceCandidates,
  formatPageTranslationError,
  formatPageTranslationProviderLabel,
  validatePageTranslationText,
  type LocalAvailabilityProbe,
  type PageTranslationResult
} from '../shared/page-translation';
import { setPendingPageTranslation } from '../shared/storage';
import {
  clearTranslationCache,
  getCachedPageTranslation,
  getTranslationCacheCount,
  setCachedPageTranslation
} from '../shared/translation-cache';
import type {
  ExtensionSettings,
  PageTranslationMode,
  PendingPageTranslation,
  RuntimeMessage
} from '../shared/types';
import { translatePageTextViaGemini } from './gemini';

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
}

export async function checkLocalTranslatorAvailability(
  sourceLanguage?: string,
  targetLanguage = 'vi'
): Promise<LocalAvailabilityProbe> {
  const candidates = detectChineseSourceCandidates('', sourceLanguage);
  const fallback: LocalAvailabilityProbe = {
    availability: 'unsupported',
    sourceLanguage: candidates[0] || 'zh-Hant',
    targetLanguage
  };

  if (await hasExtensionContext('SIDE_PANEL')) {
    const res = (await chrome.runtime
      .sendMessage({
        type: 'SIDEPANEL_CHECK_TRANSLATOR',
        sourceLanguage,
        targetLanguage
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
      targetLanguage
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

export async function coordinatePageTranslation(
  message: Extract<RuntimeMessage, { type: 'TRANSLATE_PAGE_TEXT' }>,
  settings: ExtensionSettings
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

  const targetLanguage = message.targetLanguage || 'vi';
  const mode: PageTranslationMode = message.mode || 'auto_local';
  const localOnly = settings.pageTranslationMode === 'local_only';
  const cacheEnabled = Boolean(settings.pageTranslationCacheEnabled);

  if (mode === 'remote_fallback') {
    if (localOnly || message.allowRemoteFallback !== true) {
      return {
        ok: false,
        requestId,
        code: 'CONSENT_REQUIRED',
        error: formatPageTranslationError('CONSENT_REQUIRED', locale),
        canOfferRemoteFallback: !localOnly
      };
    }

    const sourceLanguage = message.sourceLanguage || settings.sourceLang || 'zh-TW';
    if (cacheEnabled && !message.bypassCache) {
      const cached = await getCachedPageTranslation(
        {
          sourceText: validation.text,
          sourceLanguage,
          targetLanguage,
          provider: 'gemini'
        },
        { enabled: true }
      );
      if (cached) {
        return {
          ok: true,
          requestId,
          sourceText: cached.sourceText,
          translatedText: cached.translatedText,
          provider: 'gemini',
          providerLabel: formatPageTranslationProviderLabel('gemini', locale, cached.model),
          sourceLanguage: cached.sourceLanguage,
          targetLanguage: cached.targetLanguage,
          ...(cached.model ? { model: cached.model } : {}),
          fromCache: true
        };
      }
    }

    const controller = new AbortController();
    activeControllers.set(requestId, controller);
    try {
      const remoteResult = await translatePageTextViaGemini(validation.text, settings, {
        requestId,
        sourceLanguage,
        targetLanguage,
        signal: controller.signal
      });
      if (cancelledRequestIds.has(requestId)) {
        return {
          ok: false,
          requestId,
          code: 'CANCELLED',
          error: formatPageTranslationError('CANCELLED', locale)
        };
      }
      if (remoteResult.ok && cacheEnabled) {
        await setCachedPageTranslation(
          {
            sourceText: remoteResult.sourceText,
            translatedText: remoteResult.translatedText,
            sourceLanguage: remoteResult.sourceLanguage,
            targetLanguage: remoteResult.targetLanguage,
            provider: 'gemini',
            ...(remoteResult.model ? { model: remoteResult.model } : {})
          },
          { enabled: true }
        );
      }
      return remoteResult;
    } finally {
      if (activeControllers.get(requestId) === controller) {
        activeControllers.delete(requestId);
      }
    }
  }

  // Local-first path: check opt-in cache for local_translator candidates first
  const sourceCandidates = detectChineseSourceCandidates(validation.text, message.sourceLanguage);
  if (cacheEnabled && !message.bypassCache) {
    for (const candidate of sourceCandidates) {
      const cached = await getCachedPageTranslation(
        {
          sourceText: validation.text,
          sourceLanguage: candidate,
          targetLanguage,
          provider: 'local_translator'
        },
        { enabled: true }
      );
      if (cached) {
        return {
          ok: true,
          requestId,
          sourceText: cached.sourceText,
          translatedText: cached.translatedText,
          provider: 'local_translator',
          providerLabel: formatPageTranslationProviderLabel('local_translator', locale),
          sourceLanguage: cached.sourceLanguage,
          targetLanguage: cached.targetLanguage,
          fromCache: true
        };
      }
    }
  }

  let localResult: PageTranslationResult | null = null;
  if (await hasExtensionContext('SIDE_PANEL')) {
    const sidePanelReply = (await chrome.runtime
      .sendMessage({
        type: 'SIDEPANEL_LOCAL_TRANSLATE',
        requestId,
        text: validation.text,
        sourceLanguage: message.sourceLanguage,
        targetLanguage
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
          text: validation.text,
          sourceLanguage: message.sourceLanguage,
          targetLanguage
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
      sourceLanguage: sourceCandidates[0] || 'zh-Hant',
      targetLanguage,
      canOfferRemoteFallback: !localOnly
    };
  }

  if (!localResult.ok && localOnly) {
    return {
      ...localResult,
      canOfferRemoteFallback: false
    };
  }

  if (localResult.ok && cacheEnabled) {
    await setCachedPageTranslation(
      {
        sourceText: localResult.sourceText,
        translatedText: localResult.translatedText,
        sourceLanguage: localResult.sourceLanguage,
        targetLanguage: localResult.targetLanguage,
        provider: 'local_translator'
      },
      { enabled: true }
    );
  }

  return localResult;
}

export async function openTranslateInSidePanel(
  message: Extract<RuntimeMessage, { type: 'OPEN_TRANSLATE_IN_SIDEPANEL' }>,
  senderTabId?: number
): Promise<void> {
  const openPanelPromise = senderTabId
    ? chrome.sidePanel.open({ tabId: senderTabId }).catch(() => {})
    : chrome.tabs
        .query({ active: true, currentWindow: true })
        .then(([activeTab]) =>
          activeTab?.id ? chrome.sidePanel.open({ tabId: activeTab.id }).catch(() => {}) : undefined
        )
        .catch(() => {});

  const payload: PendingPageTranslation = {
    text: (message.text || '').trim(),
    ...(message.sourceLanguage ? { sourceLanguage: message.sourceLanguage } : {}),
    ...(message.targetLanguage ? { targetLanguage: message.targetLanguage } : {}),
    ...(message.promptDownload ? { promptDownload: true } : {}),
    createdAt: Date.now()
  };

  await setPendingPageTranslation(payload);
  await openPanelPromise;
  await chrome.runtime
    .sendMessage({ type: 'PAGE_TRANSLATION_REQUESTED', payload })
    .catch(() => {});
}

export async function getPageTranslationCacheStats(): Promise<{ ok: true; count: number }> {
  const count = await getTranslationCacheCount();
  return { ok: true, count };
}

export async function clearPageTranslationCache(): Promise<{ ok: true }> {
  await clearTranslationCache();
  return { ok: true };
}
