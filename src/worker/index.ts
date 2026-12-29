import {
  buildGeminiGenerateUrl,
  buildGeminiRequestBody,
  extractGeminiCandidateText
} from '../shared/google-translate';
import {
  parseStructuredAiPageTranslation,
  validatePageTranslationText,
  type PageTranslationVocabItem
} from '../shared/page-translation';
import { GEMINI_MODELS, getLanguagePromptName } from '../shared/types';

export interface QuotaStore {
  tryConsumeBudget(key: string, limit: number): Promise<boolean> | boolean;
  tryConsumeRateLimit(key: string, limit: number, windowMs: number): Promise<boolean> | boolean;
}

export class InMemoryQuotaStore implements QuotaStore {
  private readonly budgets = new Map<string, number>();
  private readonly rateLimits = new Map<string, { count: number; resetAt: number }>();

  tryConsumeBudget(key: string, limit: number): boolean {
    if (limit <= 0) return false;
    const current = this.budgets.get(key) ?? 0;
    if (current >= limit) return false;
    this.budgets.set(key, current + 1);
    return true;
  }

  tryConsumeRateLimit(key: string, limit: number, windowMs: number, now: number = Date.now()): boolean {
    if (limit <= 0) return false;
    const entry = this.rateLimits.get(key);
    if (!entry || now >= entry.resetAt) {
      this.rateLimits.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (entry.count >= limit) return false;
    entry.count += 1;
    return true;
  }
}

export interface WorkerMetric {
  event: 'ai_request';
  status: number;
  code?: string;
  attemptCount: number;
  model: string;
}

export interface WorkerEnv {
  GEMINI_API_KEY?: string;
  GEMINI_API_KEYS?: string;
  SHARED_BUDGET_LIMIT?: string;
  PER_IP_RATE_LIMIT?: string;
  PER_INSTALL_RATE_LIMIT?: string;
  QUOTA_STORE?: QuotaStore;
}

export interface WorkerRequestOptions {
  fetchImpl?: typeof fetch;
  randomFn?: () => number;
  quotaStore?: QuotaStore;
  nowFn?: () => number;
  requestTimeoutMs?: number;
  onMetric?: (metric: WorkerMetric) => void;
}

export type HostedAiOperation = 'page_translate' | 'live_caption' | 'meeting_summary';

export interface HostedTranslateRequest {
  operation: HostedAiOperation;
  model: string;
  text: string;
  sourceLanguage?: string;
  targetLanguage: string;
  stream?: boolean;
  includeStudy?: boolean;
  explain?: boolean;
  customContext?: string;
  maxOutputTokens?: number;
}

export interface HostedTranslateResponse {
  ok: boolean;
  translatedText?: string;
  model?: string;
  vocab?: PageTranslationVocabItem[];
  nuance?: string;
  code?: string;
  error?: string;
}

const MAX_OUTPUT_TOKENS_LIMIT = 2048;
const DEFAULT_OUTPUT_TOKENS = 1024;

function jsonResponse(body: HostedTranslateResponse, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    }
  });
}

function getServerKeyPool(env: WorkerEnv): string[] {
  const seen = new Set<string>();
  const pool: string[] = [];
  if (env.GEMINI_API_KEYS) {
    for (const part of env.GEMINI_API_KEYS.split(',')) {
      const trimmed = part.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        pool.push(trimmed);
      }
    }
  }
  const single = env.GEMINI_API_KEY?.trim();
  if (single && !seen.has(single)) {
    seen.add(single);
    pool.push(single);
  }
  return pool;
}

function pickRandomKey(
  pool: string[],
  randomFn: () => number = Math.random,
  excludeKey?: string
): string | null {
  const eligible = excludeKey ? pool.filter((k) => k !== excludeKey) : pool;
  if (eligible.length === 0) return null;
  const idx = Math.min(eligible.length - 1, Math.max(0, Math.floor(randomFn() * eligible.length)));
  return eligible[idx] ?? null;
}

function isRetryableStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 500 || status === 502 || status === 503 || status === 504;
}

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  options: WorkerRequestOptions = {}
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== '/v1/ai/translate') {
    return jsonResponse({ ok: false, code: 'NOT_FOUND', error: 'Not found' }, 404);
  }
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed' }, 405);
  }

  let payload: Partial<HostedTranslateRequest>;
  try {
    payload = (await request.json()) as Partial<HostedTranslateRequest>;
  } catch {
    return jsonResponse({ ok: false, code: 'BAD_REQUEST', error: 'Invalid JSON body' }, 400);
  }

  const supportedOperations: HostedAiOperation[] = ['page_translate', 'live_caption', 'meeting_summary'];
  if (!payload || typeof payload.operation !== 'string' || !supportedOperations.includes(payload.operation as HostedAiOperation)) {
    return jsonResponse({ ok: false, code: 'UNSUPPORTED_OPERATION', error: 'Unsupported operation' }, 400);
  }
  if (typeof payload.model !== 'string' || !GEMINI_MODELS.includes(payload.model)) {
    return jsonResponse({ ok: false, code: 'UNSUPPORTED_MODEL', error: 'Unsupported model' }, 400);
  }
  if (typeof payload.text !== 'string') {
    return jsonResponse({ ok: false, code: 'INVALID_INPUT', error: 'Missing text' }, 400);
  }
  const validation = validatePageTranslationText(payload.text);
  if (!validation.ok) {
    return jsonResponse({ ok: false, code: validation.code, error: 'Invalid text input' }, 400);
  }
  if (typeof payload.targetLanguage !== 'string' || !payload.targetLanguage.trim()) {
    return jsonResponse({ ok: false, code: 'INVALID_TARGET', error: 'Missing targetLanguage' }, 400);
  }

  const maxOutputTokens =
    typeof payload.maxOutputTokens === 'number' && Number.isFinite(payload.maxOutputTokens)
      ? Math.min(Math.max(64, Math.floor(payload.maxOutputTokens)), MAX_OUTPUT_TOKENS_LIMIT)
      : DEFAULT_OUTPUT_TOKENS;

  const nowFn = options.nowFn ?? Date.now;
  const deadlineMs = nowFn() + (options.requestTimeoutMs ?? 11_500);
  const quotaStore = options.quotaStore ?? env.QUOTA_STORE;

  const parseLimit = (raw: string | undefined, fallback: number): number => {
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  };

  if (quotaStore) {
    const ip =
      request.headers.get('CF-Connecting-IP')?.trim() ||
      request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
      'unknown';
    const ipLimit = parseLimit(env.PER_IP_RATE_LIMIT, 30);
    if (!(await quotaStore.tryConsumeRateLimit(`ip:${ip}`, ipLimit, 60_000))) {
      options.onMetric?.({ event: 'ai_request', status: 429, code: 'RATE_LIMITED', attemptCount: 0, model: payload.model });
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Rate limit exceeded' }, 429);
    }

    const installId = request.headers.get('X-Duno-Install-Id')?.trim();
    if (installId) {
      const installLimit = parseLimit(env.PER_INSTALL_RATE_LIMIT, 30);
      if (!(await quotaStore.tryConsumeRateLimit(`install:${installId}`, installLimit, 60_000))) {
        options.onMetric?.({ event: 'ai_request', status: 429, code: 'RATE_LIMITED', attemptCount: 0, model: payload.model });
        return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Rate limit exceeded' }, 429);
      }
    }
  }

  const sharedBudgetLimit = parseLimit(env.SHARED_BUDGET_LIMIT, 1000);
  const keyPool = getServerKeyPool(env);
  const firstKey = pickRandomKey(keyPool, options.randomFn);
  if (!firstKey) {
    options.onMetric?.({ event: 'ai_request', status: 503, code: 'SERVICE_UNAVAILABLE', attemptCount: 0, model: payload.model });
    return jsonResponse({ ok: false, code: 'SERVICE_UNAVAILABLE', error: 'Service not configured' }, 503);
  }

  const targetName = getLanguagePromptName(payload.targetLanguage);
  const sourceName = payload.sourceLanguage ? getLanguagePromptName(payload.sourceLanguage) : 'auto-detected';
  const isExplain = payload.explain === true;
  const stream = payload.stream === true && payload.operation === 'page_translate' && !isExplain;
  const trimmedContext = typeof payload.customContext === 'string' ? payload.customContext.trim().slice(0, 500) : '';
  const plainTranslation = !isExplain && !payload.includeStudy && payload.operation !== 'meeting_summary';
  const prompt = isExplain
    ? [
        `Explain the meaning, grammar, idioms, and nuance of the following ${sourceName} sentence in ${targetName}.`,
        'Be concise and helpful for a language learner.',
        `Sentence:\n${payload.text}`
      ].join('\n')
    : [
        `Translate the following ${sourceName} passage into ${targetName}.`,
        stream && payload.includeStudy
          ? 'Use exact markers on separate lines in order: [TRANSLATION] then natural translation, [VOCAB] then 2–3 lines formatted word (pinyin): meaning, [NUANCE] then implied meaning if present. No markdown. Use the target language for all notes.'
          : plainTranslation ? 'Return only the translation, without formatting.' : 'Return valid JSON with key "translation" (string).',
        !stream && payload.includeStudy
          ? 'Optionally include "vocab" (array of {term, reading, meaning}) and "nuance" (string).'
          : '',
        trimmedContext ? `Context:\n${trimmedContext}` : '',
        `Text:\n${payload.text}`
      ]
        .filter(Boolean)
        .join('\n');

  const fetchImpl = options.fetchImpl ?? fetch;
  let activeModel = payload.model;
  const requestBody = () => JSON.stringify({
    ...buildGeminiRequestBody({ userPrompt: prompt, jsonMimeType: !isExplain }),
    generationConfig: { maxOutputTokens, temperature: 0.2,
      ...(activeModel === 'gemini-3.1-flash-lite' ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } } : {}),
      ...(!stream && !plainTranslation && !isExplain && activeModel.startsWith('gemini-') ? { responseMimeType: 'application/json' } : {})
    }
  });

  let currentKey: string | null = firstKey;
  let attemptCount = 0;
  for (let attempt = 0; attempt < 2 && currentKey; attempt++) {
    if (request.signal.aborted || (attempt > 0 && nowFn() >= deadlineMs)) {
      break;
    }
    if (quotaStore && !(await quotaStore.tryConsumeBudget('global', sharedBudgetLimit))) {
      options.onMetric?.({ event: 'ai_request', status: 429, code: 'BUDGET_EXCEEDED', attemptCount, model: payload.model });
      return jsonResponse({ ok: false, code: 'BUDGET_EXCEEDED', error: 'Shared service budget exceeded' }, 429);
    }
    const remaining = deadlineMs - nowFn();
    if (remaining <= 0 || request.signal.aborted) break;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    request.signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, attempt === 0 && keyPool.length > 1
      ? Math.min(7000, remaining) : remaining);
    attemptCount++;
    try {
      const upstreamRes = await fetchImpl(buildGeminiGenerateUrl(activeModel, { stream }), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': currentKey
        },
        body: requestBody(),
        signal: controller.signal
      });

      if (upstreamRes.status === 429) {
        options.onMetric?.({ event: 'ai_request', status: 429, code: 'RATE_LIMITED', attemptCount, model: payload.model });
        return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Upstream rate limited' }, 429);
      }

      if (!upstreamRes.ok) {
        const invalidKey = upstreamRes.status === 400 &&
          (await upstreamRes.json().catch(() => null))?.error?.details?.some?.(
            (detail: { reason?: string }) => detail.reason === 'API_KEY_INVALID'
          );
        if (attempt === 0 && (invalidKey || isRetryableStatus(upstreamRes.status)) && nowFn() < deadlineMs && !request.signal.aborted) {
          const nextKey = pickRandomKey(keyPool, options.randomFn, currentKey);
          if (stream && upstreamRes.status >= 500 && activeModel === 'gemini-3.1-flash-lite') {
            activeModel = 'gemma-4-31b-it';
            currentKey = nextKey ?? currentKey;
            continue;
          }
          if (nextKey) {
            currentKey = nextKey;
            continue;
          }
        }
        options.onMetric?.({ event: 'ai_request', status: 502, code: 'UPSTREAM_ERROR', attemptCount, model: payload.model });
        return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Upstream AI unavailable' }, 502);
      }

      if (stream && upstreamRes.body && upstreamRes.headers.get('content-type')?.includes('text/event-stream')) {
        return streamText(upstreamRes.body, activeModel);
      }
      const raw = await upstreamRes.json();
      const rawText = extractGeminiCandidateText(raw);
      if (!rawText) {
        options.onMetric?.({ event: 'ai_request', status: 502, code: 'UPSTREAM_ERROR', attemptCount, model: payload.model });
        return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Empty upstream response' }, 502);
      }
      const parsed = parseStructuredAiPageTranslation(rawText);
      let translatedText = parsed?.translatedText?.trim() || '';
      if (translatedText.startsWith('{')) {
        try {
          const obj = JSON.parse(translatedText) as { translation?: string; translatedText?: string; vocab?: Array<{term:string;reading:string;meaning:string}>; nuance?: string };
          const extracted = (obj.translatedText || obj.translation || '').trim();
          if (extracted) translatedText = extracted;
          if (payload.includeStudy && Array.isArray(obj.vocab)) {
            parsed.vocab = obj.vocab.filter(v => v && typeof v.term === 'string' &&
              typeof v.reading === 'string' && typeof v.meaning === 'string').slice(0, 3)
              .map(v => ({word:v.term, pinyin:v.reading, meaning:v.meaning}));
          }
          if (payload.includeStudy && typeof obj.nuance === 'string') parsed.nuance = obj.nuance;
        } catch {
          // Keep parsed fallback
        }
      }
      options.onMetric?.({ event: 'ai_request', status: 200, attemptCount, model: payload.model });
      return jsonResponse(
        {
          ok: true,
          translatedText,
          model: payload.model,
          ...(parsed?.vocab?.length ? { vocab: parsed.vocab } : {}),
          ...(parsed?.nuance ? { nuance: parsed.nuance } : {})
        },
        200
      );
    } catch (err) {
      if (request.signal.aborted || (!controller.signal.aborted && err instanceof Error && err.name === 'AbortError')) {
        options.onMetric?.({ event: 'ai_request', status: 499, code: 'CANCELLED', attemptCount, model: payload.model });
        return jsonResponse({ ok: false, code: 'CANCELLED', error: 'Request cancelled' }, 499);
      }
      if (attempt === 0 && nowFn() < deadlineMs) {
        const nextKey = pickRandomKey(keyPool, options.randomFn, currentKey);
        if (nextKey) {
          currentKey = nextKey;
          continue;
        }
      }
      options.onMetric?.({ event: 'ai_request', status: 502, code: 'UPSTREAM_ERROR', attemptCount, model: payload.model });
      return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Upstream request failed' }, 502);
    } finally {
      clearTimeout(timer);
      request.signal.removeEventListener('abort', cancel);
    }
  }

  options.onMetric?.({ event: 'ai_request', status: 502, code: 'UPSTREAM_ERROR', attemptCount, model: payload.model });
  return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Upstream AI unavailable' }, 502);
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  }
};

// Forward only generated text, never upstream error details or thought parts.
function streamText(body: ReadableStream<Uint8Array>, model: string): Response {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = '';
  function emit(line: string, sink: TransformStreamDefaultController<Uint8Array>) {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const delta = extractGeminiCandidateText(JSON.parse(data));
    if (delta) sink.enqueue(encoder.encode(JSON.stringify(delta) + '\n'));
  }
  const output = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, sink) {
      const lines = (pending + decoder.decode(chunk, {stream:true})).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) emit(line, sink);
    },
    flush(sink) { emit(pending + decoder.decode(), sink); }
  }));
  return new Response(output, { headers: {
    'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store, no-transform',
    'X-Duno-Model': model
  }});
}
