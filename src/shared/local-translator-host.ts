import {
  detectChineseSourceCandidates,
  formatPageTranslationError,
  getChromeTranslatorApi,
  probeLocalTranslatorAvailability,
  translateWithLocalTranslator,
  type ChromeTranslatorApi,
  type LocalAvailabilityProbe,
  type PageTranslationResult
} from './page-translation';
import type { UiLocale } from './types';

export const DEFAULT_MAX_CANCELLED_HISTORY = 100;

export interface LocalTranslatorHostOptions {
  getApi?: () => ChromeTranslatorApi | undefined;
  maxCancelledHistory?: number;
}

export interface LocalHostTranslateParams {
  requestId: string;
  text: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  allowDownload?: boolean;
  locale?: UiLocale;
  onDownloadProgress?: (loaded: number, total?: number) => void;
}

export interface LocalTranslatorHost {
  probe(sourceLanguage?: string, targetLanguage?: string): Promise<LocalAvailabilityProbe>;
  translate(params: LocalHostTranslateParams): Promise<PageTranslationResult>;
  cancel(requestId: string): void;
  isCancelled(requestId: string): boolean;
}

/**
 * Owns Chrome on-device Local Translator execution lifecycle: per-request
 * AbortController tracking, bounded cancellation history, availability probing,
 * and safe error normalization.
 */
export function createLocalTranslatorHost(
  options: LocalTranslatorHostOptions = {}
): LocalTranslatorHost {
  const getApi = options.getApi ?? (() => getChromeTranslatorApi());
  const maxCancelledHistory = Math.max(1, options.maxCancelledHistory ?? DEFAULT_MAX_CANCELLED_HISTORY);
  const activeRequests = new Map<string, AbortController>();
  const cancelledRequestIds = new Set<string>();

  const safeGetApi = (): ChromeTranslatorApi | undefined => {
    try {
      return getApi();
    } catch {
      return undefined;
    }
  };

  const isCancelled = (requestId: string): boolean => cancelledRequestIds.has(requestId);

  const cancel = (requestId: string): void => {
    if (!requestId) return;
    cancelledRequestIds.add(requestId);
    if (cancelledRequestIds.size > maxCancelledHistory) {
      const oldest = cancelledRequestIds.values().next().value;
      if (oldest !== undefined) cancelledRequestIds.delete(oldest);
    }
    const controller = activeRequests.get(requestId);
    if (controller) {
      controller.abort();
      activeRequests.delete(requestId);
    }
  };

  const probe = async (
    sourceLanguage?: string,
    targetLanguage = 'vi'
  ): Promise<LocalAvailabilityProbe> => {
    const candidates = detectChineseSourceCandidates('', sourceLanguage);
    try {
      return await probeLocalTranslatorAvailability(safeGetApi(), candidates, targetLanguage);
    } catch {
      return {
        availability: 'unsupported',
        sourceLanguage: candidates[0] || 'zh-Hant',
        targetLanguage
      };
    }
  };

  const translate = async (params: LocalHostTranslateParams): Promise<PageTranslationResult> => {
    const locale = params.locale ?? 'vi';
    const targetLanguage = params.targetLanguage || 'vi';
    if (isCancelled(params.requestId)) {
      return {
        ok: false,
        requestId: params.requestId,
        code: 'CANCELLED',
        error: formatPageTranslationError('CANCELLED', locale)
      };
    }

    const controller = new AbortController();
    activeRequests.set(params.requestId, controller);
    const candidates = detectChineseSourceCandidates(params.text, params.sourceLanguage);

    try {
      return await translateWithLocalTranslator(safeGetApi(), {
        requestId: params.requestId,
        text: params.text,
        sourceCandidates: candidates,
        targetLanguage,
        allowDownload: Boolean(params.allowDownload),
        locale,
        signal: controller.signal,
        onDownloadProgress: params.onDownloadProgress
      });
    } catch {
      return {
        ok: false,
        requestId: params.requestId,
        code: 'LOCAL_UNAVAILABLE',
        error: formatPageTranslationError('LOCAL_UNAVAILABLE', locale),
        canOfferRemoteFallback: true
      };
    } finally {
      if (activeRequests.get(params.requestId) === controller) {
        activeRequests.delete(params.requestId);
      }
    }
  };

  return {
    probe,
    translate,
    cancel,
    isCancelled
  };
}
