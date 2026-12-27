import {
  DEFAULT_GEMINI_TIMEOUT_MS,
  defaultFetchTransport,
  translateWithGeminiHttp,
  translateWithGoogle,
  type HttpRequestOptions,
  type HttpResponse,
  type HttpTransport
} from '../shared/google-translate';
import type { UserScriptConfig } from './storage';

interface GmXhrResponse {
  status: number;
  responseText: string;
}

interface GmXhrDetails {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  data?: string;
  timeout?: number;
  onload?: (res: GmXhrResponse) => void;
  onerror?: (err: unknown) => void;
  ontimeout?: () => void;
}

declare function GM_xmlhttpRequest(details: GmXhrDetails): unknown;
declare const GM:
  | {
      xmlHttpRequest?: (details: GmXhrDetails) => Promise<GmXhrResponse> | unknown;
    }
  | undefined;

const MAX_CACHE_ENTRIES = 300;
const translationCache = new Map<string, string>();

/**
 * Adapts Promise-based GM.xmlHttpRequest (strict iOS Safari Userscripts), callback-based
 * GM_xmlhttpRequest, or standard fetch to the shared HttpTransport contract.
 */
export const httpRequest: HttpTransport = (options: HttpRequestOptions): Promise<HttpResponse> => {
  const gmXhr =
    typeof GM !== 'undefined' && typeof GM?.xmlHttpRequest === 'function'
      ? GM.xmlHttpRequest.bind(GM)
      : typeof GM_xmlhttpRequest === 'function'
        ? GM_xmlhttpRequest
        : null;

  if (!gmXhr) {
    return defaultFetchTransport(options);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const doneResolve = (res: GmXhrResponse) => {
      if (settled) return;
      settled = true;
      resolve({ status: res.status ?? 200, text: res.responseText ?? '' });
    };
    const doneReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err || 'Network error')));
    };

    try {
      const maybePromise = gmXhr({
        method: options.method,
        url: options.url,
        headers: options.headers,
        data: options.body,
        timeout: options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS,
        onload: (res) => doneResolve(res),
        onerror: (err) => doneReject(err || new Error('Network error')),
        ontimeout: () => doneReject(new Error('Request timed out'))
      });

      if (maybePromise && typeof (maybePromise as Promise<GmXhrResponse>).then === 'function') {
        (maybePromise as Promise<GmXhrResponse>).then(
          (res) => {
            if (res && typeof res.responseText === 'string') {
              doneResolve(res);
            }
          },
          (err) => doneReject(err)
        );
      }
    } catch (err) {
      doneReject(err);
    }
  });
};

function getCachedTranslation(key: string): string | undefined {
  const cached = translationCache.get(key);
  if (cached === undefined) return undefined;
  // Refresh recency for true LRU eviction
  translationCache.delete(key);
  translationCache.set(key, cached);
  return cached;
}

function setCachedTranslation(key: string, value: string): void {
  if (translationCache.has(key)) {
    translationCache.delete(key);
  } else if (translationCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = translationCache.keys().next().value;
    if (oldestKey !== undefined) translationCache.delete(oldestKey);
  }
  translationCache.set(key, value);
}

export function clearTranslationCache(): void {
  translationCache.clear();
}

export async function translateText(text: string, cfg: UserScriptConfig): Promise<string> {
  const normalized = text.trim();
  if (!normalized) return '';

  const cacheKey = `${cfg.provider}:${cfg.geminiModel}:${cfg.targetLang}:${normalized}`;
  const cached = getCachedTranslation(cacheKey);
  if (cached !== undefined) return cached;

  let result: string;
  if (cfg.provider === 'gemini') {
    if (!cfg.geminiApiKey.trim()) {
      throw new Error('Chưa nhập Gemini API key (mở ⚙️ để nhập).');
    }
    result = await translateWithGeminiHttp({
      text: normalized,
      apiKey: cfg.geminiApiKey,
      model: cfg.geminiModel,
      targetLang: cfg.targetLang,
      transport: httpRequest
    });
  } else {
    const googleRes = await translateWithGoogle(normalized, {
      targetLang: cfg.targetLang,
      sourceLang: 'auto',
      transport: httpRequest
    });
    result = googleRes.translatedText;
  }

  setCachedTranslation(cacheKey, result);
  return result;
}
