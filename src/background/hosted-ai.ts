import {
  PAGE_TRANSLATION_MAX_CHARS,
  formatPageTranslationError,
  parseStructuredAiPageTranslation,
  formatPageTranslationProviderLabel,
  type PageTranslationResult,
  type PageTranslationStreamUpdate
} from '../shared/page-translation';
import { ExtensionSettings, GEMINI_MODELS } from '../shared/types';
import type { HostedTranslateRequest, HostedTranslateResponse } from '../worker/index';

const HOSTED_AI_TIMEOUT_MS = 12_000;

let installation: Promise<string> | undefined;

async function loadInstallId(): Promise<string> {
  const storage = globalThis.chrome?.storage?.local;
  const id = (await storage?.get('hostedInstallId'))?.hostedInstallId;
  if (typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)) return id;
  const fresh = crypto.randomUUID();
  await storage?.set({ hostedInstallId: fresh });
  return fresh;
}

// Create the marker lazily, only when making an authorized hosted request.
async function hostedHeaders(): Promise<Record<string, string>> {
  installation ??= loadInstallId().catch(() => {
    installation = undefined;
    throw new Error('Could not initialize translation.');
  });
  return { 'Content-Type': 'application/json', 'X-Duno-Install-Id': await installation };
}

export async function translatePageTextViaHostedAi(
  text: string,
  settings: Pick<ExtensionSettings, 'hostedAiBaseUrl' | 'uiLocale'>,
  options: {
    requestId: string;
    sourceLanguage: string;
    targetLanguage: string;
    signal?: AbortSignal;
    includeStudy?: boolean;
    explain?: boolean;
    customContext?: string;
    firstTokenTimeoutMs?: number;
    totalTimeoutMs?: number;
    onStream?: (update: PageTranslationStreamUpdate) => void;
  }
): Promise<PageTranslationResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      requestId: options.requestId,
      code: 'OFFLINE',
      error: formatPageTranslationError('OFFLINE', settings.uiLocale)
    };
  }
  const baseUrl = settings.hostedAiBaseUrl?.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return {
      ok: false,
      requestId: options.requestId,
      code: 'REMOTE_ERROR',
      error: formatPageTranslationError('REMOTE_ERROR', settings.uiLocale)
    };
  }

  const model = GEMINI_MODELS[0];

  const controller = new AbortController();
  const timeoutMs = options.totalTimeoutMs ?? HOSTED_AI_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const responseTimer = setTimeout(() => controller.abort(), options.firstTokenTimeoutMs ?? 5000);
  const onParentAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    options.signal?.throwIfAborted();
    const trimmedContext = options.customContext?.trim();
    const body: HostedTranslateRequest = {
      operation: 'page_translate',
      model,
      text,
      sourceLanguage: options.sourceLanguage,
      targetLanguage: options.targetLanguage,
      ...(options.includeStudy && !options.explain ? { includeStudy: true } : {}),
      ...(options.explain ? { explain: true } : { stream: true }),
      ...(trimmedContext && !options.explain ? { customContext: trimmedContext } : {})
    };

    const headers = await hostedHeaders();
    controller.signal.throwIfAborted();
    const response = await fetch(`${baseUrl}/v1/ai/translate`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error'
    });

    if (!response.ok) {
      const code = response.status === 429 ? 'RATE_LIMITED' : response.status === 504 ? 'TIMEOUT' : 'REMOTE_ERROR';
      return {
        ok: false,
        requestId: options.requestId,
        code,
        error: formatPageTranslationError(code, settings.uiLocale)
      };
    }

    let data: HostedTranslateResponse;
    if (response.body && response.headers.get('content-type')?.includes('application/x-ndjson')) {
      // Retain the first-text deadline even after headers; total timeout covers the entire stream.
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let raw = '', pending = '', received = 0;
      const actualModel = response.headers.get('X-Duno-Model') || model;
      data = { ok: false };
      const stop = () => { void reader.cancel().catch(() => {}); };
      controller.signal.addEventListener('abort', stop, { once: true });
      const consume = (line: string) => {
        controller.signal.throwIfAborted();
        if (!line.trim()) return;
        const delta: unknown = JSON.parse(line);
        if (typeof delta !== 'string') throw new Error('Invalid hosted stream frame');
        raw += delta;
        const prefix = raw.trim().toUpperCase();
        if (!prefix || '[TRANSLATION]'.startsWith(prefix)) return;
        const parsed = parseStructuredAiPageTranslation(raw);
        if (!parsed.translatedText.trim()) return;
        clearTimeout(responseTimer);
        data = { ok: true, model: actualModel, ...parsed };
        options.onStream?.({
          ...parsed,
          providerLabel: formatPageTranslationProviderLabel('gemini', settings.uiLocale, actualModel)
        });
      };
      try {
        controller.signal.throwIfAborted();
        while (true) {
          const {done, value} = await reader.read();
          controller.signal.throwIfAborted();
          if (done) break;
          received += value.byteLength;
          if (received > 262_144) throw new Error('Hosted stream exceeded size limit');
          const lines = (pending + decoder.decode(value, { stream: true })).split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) consume(line);
        }
        pending += decoder.decode();
        if (pending.trim()) consume(pending);
      } finally {
        controller.signal.removeEventListener('abort', stop);
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } else {
      // Older Workers may return one JSON response: retain their existing header/body deadlines.
      clearTimeout(responseTimer);
      data = await response.json() as HostedTranslateResponse;
    }
    controller.signal.throwIfAborted();
    if (!data.ok || !data.translatedText?.trim()) {
      return {
        ok: false,
        requestId: options.requestId,
        code: 'REMOTE_ERROR',
        error: formatPageTranslationError('REMOTE_ERROR', settings.uiLocale)
      };
    }

    const resolvedModel = data.model || model;
    const translatedText = data.translatedText.trim();
    const providerLabel = formatPageTranslationProviderLabel('gemini', settings.uiLocale, resolvedModel);
    options.onStream?.({
      translatedText,
      providerLabel,
      ...(data.vocab?.length ? { vocab: data.vocab } : {}),
      ...(data.nuance ? { nuance: data.nuance } : {})
    });
    return {
      ok: true,
      requestId: options.requestId,
      sourceText: text,
      translatedText,
      ...(data.vocab?.length ? { vocab: data.vocab } : {}),
      ...(data.nuance ? { nuance: data.nuance } : {}),
      sourceLanguage: options.sourceLanguage,
      targetLanguage: options.targetLanguage,
      provider: 'gemini',
      model: resolvedModel,
      providerLabel
    };
  } catch {
    const code = options.signal?.aborted ? 'CANCELLED' : controller.signal.aborted ? 'TIMEOUT' : 'REMOTE_ERROR';
    return {
      ok: false,
      requestId: options.requestId,
      code,
      error: formatPageTranslationError(code, settings.uiLocale)
    };
  } finally {
    clearTimeout(responseTimer);
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
  }
}

export async function translateCaptionViaHostedAi(
  text: string,
  settings: Pick<ExtensionSettings, 'hostedAiBaseUrl' | 'sourceLang' | 'targetLang' | 'liveModel'>,
  signal?: AbortSignal
): Promise<{ translatedText: string; engine: 'gemini' }> {
  const baseUrl = settings.hostedAiBaseUrl?.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('Hosted AI service URL is not configured.');
  }
  signal?.throwIfAborted();
  const model = GEMINI_MODELS[0];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HOSTED_AI_TIMEOUT_MS);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const body: HostedTranslateRequest = {
      operation: 'live_caption',
      model,
      text,
      sourceLanguage: settings.sourceLang,
      targetLanguage: settings.targetLang
    };
    const headers = await hostedHeaders();
    controller.signal.throwIfAborted();
    const response = await fetch(`${baseUrl}/v1/ai/translate`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error'
    });
    if (!response.ok) {
      throw new Error(`Hosted AI caption translation failed (${response.status})`);
    }
    const data = (await response.json()) as HostedTranslateResponse;
    controller.signal.throwIfAborted();
    if (!data.ok || !data.translatedText?.trim()) {
      throw new Error('Hosted AI caption translation returned empty result');
    }
    return { translatedText: data.translatedText.trim(), engine: 'gemini' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export async function generateSummaryViaHostedAi(
  segments: Array<{ sourceText: string }>,
  settings: Pick<ExtensionSettings, 'hostedAiBaseUrl' | 'targetLang'>,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted();
  const baseUrl = settings.hostedAiBaseUrl?.trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error('Summary service unavailable.');

  // Send only the original captions. Bound long meetings to a single request,
  // sampling across the session so closing decisions can still be represented.
  const source = segments.map(s => s.sourceText).join('\n').trim();
  if (!source) throw new Error('No captions available.');
  const chars = Array.from(source);
  const partial = chars.length > PAGE_TRANSLATION_MAX_CHARS;
  let transcript = source;
  if (partial) {
    const count = 5;
    const separator = '\n[…]\n';
    const size = Math.floor((PAGE_TRANSLATION_MAX_CHARS - separator.length * (count - 1)) / count);
    transcript = Array.from({ length: count }, (_, index) => {
      const start = Math.floor(index * (chars.length - size) / (count - 1));
      return chars.slice(start, start + size).join('');
    }).join(separator);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HOSTED_AI_TIMEOUT_MS);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  try {
    const body: HostedTranslateRequest = {
      operation: 'meeting_summary',
      model: GEMINI_MODELS[0],
      text: transcript,
      targetLanguage: settings.targetLang
    };
    const headers = await hostedHeaders();
    controller.signal.throwIfAborted();
    const response = await fetch(`${baseUrl}/v1/ai/translate`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error'
    });
    if (!response.ok) throw new Error('Summary unavailable.');
    const data = (await response.json()) as HostedTranslateResponse;
    controller.signal.throwIfAborted();
    if (!data.ok || !data.translatedText?.trim()) throw new Error('Summary unavailable.');
    const summary = data.translatedText.trim();
    if (!partial) return summary;
    const note = settings.targetLang === 'vi'
      ? 'Tóm tắt từ các đoạn trích. Một số chi tiết có thể bị bỏ sót.'
      : settings.targetLang.startsWith('zh')
        ? '本摘要僅根據部分摘錄整理，可能遺漏細節。'
        : 'Based on excerpts. Some details may be missing.';
    return `${note}\n\n${summary}`;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}
