import { getLanguagePromptName } from './types';

export const DEFAULT_GOOGLE_TIMEOUT_MS = 8_000;
export const DEFAULT_GEMINI_TIMEOUT_MS = 20_000;
export const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export interface HttpRequestOptions {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  credentials?: RequestCredentials;
  redirect?: RequestRedirect;
}

export interface HttpResponse {
  status: number;
  text: string;
  headers?: {
    get(name: string): string | null;
  };
}

export type HttpTransport = (options: HttpRequestOptions) => Promise<HttpResponse>;

export class GoogleHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: string | null = null,
    message = `Google Translate HTTP ${status}`
  ) {
    super(message);
    this.name = 'GoogleHttpError';
  }
}

export function createTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)),
    timeoutMs
  );
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  };
}

export const defaultFetchTransport: HttpTransport = async (options) => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_GOOGLE_TIMEOUT_MS;
  const { signal, cleanup } = createTimeoutSignal(timeoutMs, options.signal);
  try {
    const res = await fetch(options.url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      credentials: options.credentials,
      redirect: options.redirect,
      signal
    });
    return {
      status: res.status,
      text: await res.text(),
      headers: res.headers
    };
  } finally {
    cleanup();
  }
};

export function detectGoogleSourceLang(text: string, preferred = 'zh-TW'): string {
  if (preferred && preferred !== 'auto') {
    if (preferred.startsWith('zh')) {
      const hasKana = /[\u3040-\u30ff]/.test(text);
      return hasKana ? 'ja' : preferred;
    }
    return preferred;
  }
  const hasHanzi = /[\u4e00-\u9fff]/.test(text);
  const hasKana = /[\u3040-\u30ff]/.test(text);
  if (hasHanzi && !hasKana) {
    return 'zh-TW';
  }
  return 'auto';
}

export function buildGoogleTranslateUrl(
  text: string,
  targetLang = 'vi',
  sourceLang = 'zh-TW',
  options: { includePinyin?: boolean; includeDictionary?: boolean } = {}
): string {
  const params = [
    'client=gtx',
    `sl=${encodeURIComponent(sourceLang)}`,
    `tl=${encodeURIComponent(targetLang)}`,
    'dt=t'
  ];
  if (options.includePinyin) params.push('dt=rm');
  if (options.includeDictionary) params.push('dt=bd');
  params.push(`q=${encodeURIComponent(text)}`);
  return `https://translate.googleapis.com/translate_a/single?${params.join('&')}`;
}

export function buildGoogleMirrorUrl(
  text: string,
  targetLang = 'vi',
  sourceLang = 'zh-TW'
): string {
  return (
    `https://clients5.google.com/translate_a/t?client=dict-chrome-ex` +
    `&sl=${encodeURIComponent(sourceLang)}` +
    `&tl=${encodeURIComponent(targetLang)}` +
    `&q=${encodeURIComponent(text)}`
  );
}

export interface ParsedGoogleResponse {
  translatedText: string;
  pinyin?: string;
  details: string[];
}

export function parseGoogleTranslateResponse(
  data: unknown,
  options: { includePinyin?: boolean } = {}
): ParsedGoogleResponse {
  const root = data as [unknown, unknown] | null;
  let translatedText = '';
  let pinyin = '';

  if (Array.isArray(root?.[0])) {
    for (const part of root[0]) {
      if (typeof part?.[0] === 'string') {
        translatedText += part[0];
      }
      if (options.includePinyin && typeof part?.[3] === 'string') {
        pinyin += (pinyin ? ' ' : '') + part[3];
      }
    }
  }

  const details: string[] = [];
  if (Array.isArray(root?.[1])) {
    for (const entry of root[1].slice(0, 3)) {
      const pos = typeof entry?.[0] === 'string' ? entry[0] : '';
      const terms = Array.isArray(entry?.[1]) ? entry[1].slice(0, 4).join(', ') : '';
      if (terms) {
        details.push(pos ? `${pos}: ${terms}` : terms);
      }
    }
  }

  return {
    translatedText: translatedText.trim(),
    ...(options.includePinyin && pinyin.trim() ? { pinyin: pinyin.trim() } : {}),
    details
  };
}

export function parseClients5GoogleResponse(data: unknown): string {
  if (!Array.isArray(data)) return '';
  const chunks: string[] = [];
  for (const item of data) {
    if (typeof item === 'string') {
      chunks.push(item);
    } else if (Array.isArray(item) && typeof item[0] === 'string') {
      chunks.push(item[0]);
    }
  }
  return chunks.join(' ').trim();
}

function parseJsonSafe(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export interface GoogleMirrorOptions {
  targetLang?: string;
  sourceLang?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  redirect?: RequestRedirect;
  transport?: HttpTransport;
}

// The two Google hosts share a budget. Never resend a rejected request to the other host.
const retryAt = new WeakMap<HttpTransport, number>();

const GOOGLE_RETRY_KEY = 'mbt_google_retry_at';
let restoreDeadline: Promise<void> | undefined;

function sessionStorageFor(transport: HttpTransport) {
  return transport === defaultFetchTransport && typeof chrome !== 'undefined'
    ? chrome.storage?.session : undefined;
}

export function canRetryGoogleRequest(error: unknown): boolean {
  return error instanceof GoogleHttpError
    ? error.status >= 500 && !error.retryAfter
    : !(error instanceof DOMException && error.name === 'AbortError');
}

async function fetchGoogleJson(
  url: string,
  options: GoogleMirrorOptions,
  errorPrefix: string
): Promise<unknown> {
  const transport = options.transport ?? defaultFetchTransport;
  // Chrome suspends idle extension workers. Restore only the deadline, once per worker.
  const session = sessionStorageFor(transport);
  if (session) {
    restoreDeadline ??= session.get(GOOGLE_RETRY_KEY).then(values => {
      const deadline = values[GOOGLE_RETRY_KEY];
      if (Number.isFinite(deadline) && deadline > Date.now()) retryAt.set(transport, deadline);
    }).catch(() => {});
    await restoreDeadline;
  }
  options.signal?.throwIfAborted();
  const remaining = (retryAt.get(transport) ?? 0) - Date.now();
  if (remaining > 0) throw new GoogleHttpError(429, String(Math.ceil(remaining / 1000)));
  const res = await transport({
    method: 'GET',
    url,
    timeoutMs: options.timeoutMs ?? DEFAULT_GOOGLE_TIMEOUT_MS,
    signal: options.signal,
    credentials: options.credentials ?? 'omit',
    redirect: options.redirect ?? 'error'
  });
  options.signal?.throwIfAborted();
  // An HTML interstitial can require consent or a human check. Do not try another host.
  if (res.status === 200 && res.text.trimStart().startsWith('<')) {
    throw new GoogleHttpError(200, null, 'Unexpected Google Translate response');
  }
  if (res.status < 200 || res.status >= 300) {
    const retryAfter = res.headers?.get('Retry-After') ?? null;
    if (res.status === 429 || retryAfter) {
      const now = Date.now();
      const until = retryAfter && /^\d+$/.test(retryAfter)
        ? now + Number(retryAfter) * 1000
        : Date.parse(retryAfter ?? '');
      const deadline = Math.max(retryAt.get(transport) ?? 0, now + 30_000, until || 0);
      retryAt.set(transport, deadline);
      // Retain in-memory backoff even when browser session storage is unavailable.
      if (session) await session.set({ [GOOGLE_RETRY_KEY]: deadline }).catch(() => {});
    }
    throw new GoogleHttpError(
      res.status,
      retryAfter,
      errorPrefix ? `${errorPrefix} HTTP ${res.status}` : undefined
    );
  }
  return parseJsonSafe(res.text);
}

export async function fetchGoogleMirrorText(
  text: string,
  options: GoogleMirrorOptions = {}
): Promise<string> {
  const targetLang = options.targetLang ?? 'vi';
  const sourceLang = options.sourceLang ?? 'zh-TW';
  const url = buildGoogleMirrorUrl(text, targetLang, sourceLang);
  const json = await fetchGoogleJson(url, options, 'Google Translate mirror');
  const translated = parseClients5GoogleResponse(json);
  if (!translated) {
    throw new Error('Google Translate returned no translation');
  }
  return translated;
}

export async function fetchGoogleWordMeaningPrimary(
  word: string,
  options: GoogleMirrorOptions = {}
): Promise<{ meaning: string; details: string[] }> {
  const targetLang = options.targetLang ?? 'vi';
  const sourceLang = options.sourceLang ?? 'zh-TW';
  const url = buildGoogleTranslateUrl(word, targetLang, sourceLang, { includeDictionary: true });
  const json = await fetchGoogleJson(url, options, 'Lookup');
  const parsed = parseGoogleTranslateResponse(json);
  if (!parsed.translatedText || parsed.translatedText === word) {
    throw new Error('Word meaning unavailable');
  }
  return { meaning: parsed.translatedText, details: parsed.details };
}

export interface GoogleTranslateOptions extends GoogleMirrorOptions {
  includePinyin?: boolean;
  fallbackToMirror?: boolean;
}

export interface GoogleTranslateResult {
  translatedText: string;
  pinyin?: string;
  usedMirror: boolean;
}

export async function translateWithGoogle(
  text: string,
  options: GoogleTranslateOptions = {}
): Promise<GoogleTranslateResult> {
  const targetLang = options.targetLang ?? 'vi';
  const sourceLang = detectGoogleSourceLang(text, options.sourceLang ?? 'zh-TW');
  const timeoutMs = options.timeoutMs ?? DEFAULT_GOOGLE_TIMEOUT_MS;
  const gtxUrl = buildGoogleTranslateUrl(text, targetLang, sourceLang, {
    includePinyin: options.includePinyin
  });

  let primaryError: Error | null = null;

  try {
    const json = await fetchGoogleJson(gtxUrl, { ...options, timeoutMs }, '');
    const parsed = parseGoogleTranslateResponse(json, {
      includePinyin: options.includePinyin
    });
    if (parsed.translatedText) {
      return {
        translatedText: parsed.translatedText,
        ...(parsed.pinyin ? { pinyin: parsed.pinyin } : {}),
        usedMirror: false
      };
    }
    primaryError = new Error('Google Translate returned no translation');
  } catch (err) {
    primaryError = err instanceof Error ? err : new Error(String(err));
  }

  if (options.signal?.aborted || options.fallbackToMirror === false || !canRetryGoogleRequest(primaryError)) {
    throw primaryError;
  }

  try {
    const translatedText = await fetchGoogleMirrorText(text, {
      targetLang,
      sourceLang,
      timeoutMs,
      signal: options.signal,
      credentials: options.credentials,
      redirect: options.redirect,
      transport: options.transport
    });
    return { translatedText, usedMirror: true };
  } catch (mirrorError) {
    if (!canRetryGoogleRequest(mirrorError)) throw mirrorError;
    throw primaryError || mirrorError;
  }
}

// ---------------------------------------------------------------------------
// Shared Gemini request/response protocol helpers (reused by extension & T6)
// ---------------------------------------------------------------------------

export function buildGeminiGenerateUrl(
  model: string,
  options: { stream?: boolean; apiKeyInQuery?: boolean; apiKey?: string } = {}
): string {
  const endpoint = options.stream ? ':streamGenerateContent?alt=sse' : ':generateContent';
  const base = `${GEMINI_API_BASE_URL}/${encodeURIComponent(model.trim())}${endpoint}`;
  if (options.apiKeyInQuery && options.apiKey) {
    const sep = options.stream ? '&' : '?';
    return `${base}${sep}key=${encodeURIComponent(options.apiKey.trim())}`;
  }
  return base;
}

export interface GeminiRequestBodyOptions {
  userPrompt: string;
  systemInstruction?: string;
  temperature?: number;
  jsonMimeType?: boolean;
  thinkingBudgetZero?: boolean;
  inlineSystemInstruction?: boolean;
  includeRole?: boolean;
}

export function buildGeminiRequestBody(
  options: GeminiRequestBodyOptions
): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = {
    temperature: options.temperature ?? 0.2
  };
  if (options.jsonMimeType) {
    generationConfig.responseMimeType = 'application/json';
  }
  if (options.thinkingBudgetZero) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const inlineSystem = Boolean(options.inlineSystemInstruction && options.systemInstruction);
  const promptText = inlineSystem
    ? `${options.systemInstruction}\n\n---\n\n${options.userPrompt}`
    : options.userPrompt;

  const contentEntry: Record<string, unknown> = { parts: [{ text: promptText }] };
  if (options.includeRole !== false) {
    contentEntry.role = 'user';
  }

  const body: Record<string, unknown> = {
    contents: [contentEntry],
    generationConfig
  };

  if (options.systemInstruction && !inlineSystem) {
    body.systemInstruction = { parts: [{ text: options.systemInstruction }] };
  }

  return body;
}

export function extractGeminiCandidateText(
  payload: unknown,
  options: { excludeThoughts?: boolean } = {}
): string {
  const parts = (
    payload as {
      candidates?: Array<{
        content?: { parts?: Array<{ thought?: boolean; text?: string }> };
      }>;
    } | null
  )?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  const excludeThoughts = options.excludeThoughts !== false;
  return parts
    .filter((part) => (!excludeThoughts || !part.thought) && typeof part.text === 'string')
    .map((part) => part.text!)
    .join('');
}

export function extractGeminiErrorMessage(rawBody: string, status: number): string {
  const parsed = parseJsonSafe(rawBody) as { error?: { message?: string } } | null;
  if (parsed?.error?.message) {
    return parsed.error.message;
  }
  return `HTTP ${status}`;
}

export interface GeminiHttpTranslateOptions {
  text: string;
  apiKey: string;
  model: string;
  targetLang?: string;
  prompt?: string;
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  transport?: HttpTransport;
}

export async function translateWithGeminiHttp(
  options: GeminiHttpTranslateOptions
): Promise<string> {
  const cleanKey = options.apiKey.trim();
  if (!cleanKey) {
    throw new Error('Missing Gemini API key');
  }
  const cleanModel = (options.model || 'gemini-2.5-flash').trim();
  const langLabel = getLanguagePromptName(options.targetLang || 'vi');
  const prompt =
    options.prompt ??
    `Translate the following social media post (Chinese) into natural ${langLabel}. ` +
      `Output ONLY the translation, no explanation or markdown.\n\n${options.text}`;

  const transport = options.transport ?? defaultFetchTransport;
  const res = await transport({
    method: 'POST',
    url: buildGeminiGenerateUrl(cleanModel),
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': cleanKey
    },
    body: JSON.stringify(
      buildGeminiRequestBody({
        userPrompt: prompt,
        temperature: options.temperature ?? 0.2
      })
    ),
    timeoutMs: options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS,
    signal: options.signal
  });

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Gemini error: ${extractGeminiErrorMessage(res.text, res.status)}`);
  }

  const translated = extractGeminiCandidateText(parseJsonSafe(res.text)).trim();
  if (!translated) {
    throw new Error('Gemini returned no text');
  }
  return translated;
}
