import {
  formatPageTranslationError,
  parseStructuredAiPageTranslation,
  formatPageTranslationProviderLabel,
  type PageTranslationResult,
  type PageTranslationStreamUpdate
} from '../shared/page-translation';
import { ExtensionSettings, GEMINI_MODELS } from '../shared/types';
import type { HostedTranslateRequest, HostedTranslateResponse } from '../worker/index';

const HOSTED_AI_TIMEOUT_MS = 12_000;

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

  const model = 'gemini-3.1-flash-lite';

  const controller = new AbortController();
  const timeoutMs = options.totalTimeoutMs ?? HOSTED_AI_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const first = options.explain ? undefined : setTimeout(() => controller.abort(), options.firstTokenTimeoutMs ?? 5000);
  if (options.signal?.aborted) controller.abort();
  const onParentAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const trimmedContext = options.customContext?.trim();
    const body: HostedTranslateRequest = {
      operation: 'page_translate',
      stream: !options.explain,
      model,
      text,
      sourceLanguage: options.sourceLanguage,
      targetLanguage: options.targetLanguage,
      ...(options.includeStudy && !options.explain ? { includeStudy: true } : {}),
      ...(options.explain ? { explain: true } : {}),
      ...(trimmedContext && !options.explain ? { customContext: trimmedContext } : {})
    };

    const response = await fetch(`${baseUrl}/v1/ai/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error'
    });

    if (!response.ok) {
      return {
        ok: false,
        requestId: options.requestId,
        code: 'REMOTE_ERROR',
        error: formatPageTranslationError('REMOTE_ERROR', settings.uiLocale)
      };
    }

    let data: HostedTranslateResponse;
    if (response.body && response.headers.get('content-type')?.includes('application/x-ndjson')) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const actualModel = response.headers.get('X-Duno-Model') || model;
      let raw = '', pending = '';
      data = {ok:false};
      const stop = () => { void reader.cancel().catch(() => {}); };
      controller.signal.addEventListener('abort', stop, {once:true});
      try {
        while (!controller.signal.aborted) {
          const {done,value} = await reader.read();
          if (done || controller.signal.aborted) break;
          const lines = (pending + decoder.decode(value, {stream:true})).split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            raw += JSON.parse(line);
            if ('[TRANSLATION]'.startsWith(raw.trim().toUpperCase())) continue;
            const parsed = parseStructuredAiPageTranslation(raw);
            if (!parsed.translatedText) continue;
            clearTimeout(first);
            data = {ok:true, model:actualModel, ...parsed};
            options.onStream?.({...parsed, providerLabel:formatPageTranslationProviderLabel('gemini',settings.uiLocale,actualModel)});
          }
        }
      } catch (error) {
        if (!data.ok) throw error;
      } finally {
        controller.signal.removeEventListener('abort', stop);
        reader.releaseLock();
      }
      if (options.signal?.aborted) throw new Error('Cancelled');
    } else {
      data = await response.json() as HostedTranslateResponse;
    }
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
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError' && options.signal?.aborted)) {
      return {
        ok: false,
        requestId: options.requestId,
        code: 'CANCELLED',
        error: formatPageTranslationError('CANCELLED', settings.uiLocale)
      };
    }
    return {
      ok: false,
      requestId: options.requestId,
      code: 'REMOTE_ERROR',
      error: formatPageTranslationError('REMOTE_ERROR', settings.uiLocale)
    };
  } finally {
    clearTimeout(first);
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
  const model = settings.liveModel || GEMINI_MODELS[0];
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
    const response = await fetch(`${baseUrl}/v1/ai/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error'
    });
    if (!response.ok) {
      throw new Error(`Hosted AI caption translation failed (${response.status})`);
    }
    const data = (await response.json()) as HostedTranslateResponse;
    if (!data.ok || !data.translatedText?.trim()) {
      throw new Error(data.error || 'Hosted AI caption translation returned empty result');
    }
    return { translatedText: data.translatedText.trim(), engine: 'gemini' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export async function generateSummaryViaHostedAi(
  segments: Array<{ speaker?: string; sourceText: string; translatedText?: string }>,
  settings: Pick<ExtensionSettings, 'hostedAiBaseUrl' | 'targetLang' | 'liveModel'>
): Promise<string> {
  const baseUrl = settings.hostedAiBaseUrl?.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('Hosted AI service URL is not configured.');
  }
  const transcript = segments
    .map((s) => `${s.speaker ? `${s.speaker}: ` : ''}${s.sourceText}${s.translatedText ? ` (${s.translatedText})` : ''}`)
    .join('\n')
    .slice(0, 4800);
  if (!transcript.trim()) {
    throw new Error('No transcript segments available to summarize.');
  }
  const model = settings.liveModel || GEMINI_MODELS[0];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HOSTED_AI_TIMEOUT_MS);

  try {
    const body: HostedTranslateRequest = {
      operation: 'meeting_summary',
      model,
      text: transcript,
      targetLanguage: settings.targetLang
    };
    const response = await fetch(`${baseUrl}/v1/ai/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error'
    });
    if (!response.ok) {
      throw new Error(`Hosted AI summary failed (${response.status})`);
    }
    const data = (await response.json()) as HostedTranslateResponse;
    if (!data.ok || !data.translatedText?.trim()) {
      throw new Error(data.error || 'Hosted AI summary returned empty result');
    }
    return data.translatedText.trim();
  } finally {
    clearTimeout(timer);
  }
}

