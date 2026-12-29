import { durableQuotaStore, type QuotaNamespace } from './quota';
export { SharedQuota } from './quota';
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
import { GEMINI_MODELS, SOURCE_LANGUAGES, TARGET_LANGUAGES, getLanguagePromptName } from '../shared/types';

export interface QuotaStore {
  tryConsumeBudget(key: string, limit: number): Promise<boolean> | boolean;
  tryConsumeRateLimit(key: string, limit: number, windowMs: number, now?: number): Promise<boolean> | boolean;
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
  upstreamStatus?: number;
  model: string;
}

export interface WorkerEnv {
  GEMINI_API_KEY?: string;
  GEMINI_API_KEYS?: string;
  SHARED_BUDGET_LIMIT?: string;
  PER_IP_RATE_LIMIT?: string;
  PER_INSTALL_RATE_LIMIT?: string;
  DAILY_QUOTA_LIMIT?: string;
  MINUTE_QUOTA_LIMIT?: string;
  IP_MINUTE_LIMIT?: string;
  INSTALL_MINUTE_LIMIT?: string;
  SHARED_QUOTA?: QuotaNamespace;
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
  includeStudy?: boolean;
  stream?: boolean;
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

const quotaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });

async function counterId(kind: string, value: string, now: number): Promise<string> {
  // Only pseudonymous counters reach durable storage.
  const bytes = new TextEncoder().encode(`${quotaDate.format(now)}:${kind}:${value}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return kind + ':' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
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
    const reader = request.body?.getReader();
    if (!reader) return jsonResponse({ ok: false, code: 'BAD_REQUEST' }, 400);
    const decoder = new TextDecoder();
    let size = 0;
    let json = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32_768) {
        await reader.cancel();
        return jsonResponse({ ok: false, code: 'BODY_TOO_LARGE' }, 413);
      }
      json += decoder.decode(value, { stream: true });
    }
    payload = JSON.parse(json + decoder.decode());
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
  // Older clients can still send a saved choice. Never invoke the legacy model.
  payload.model = GEMINI_MODELS[0];
  if (typeof payload.text !== 'string') {
    return jsonResponse({ ok: false, code: 'INVALID_INPUT', error: 'Missing text' }, 400);
  }
  const validation = validatePageTranslationText(payload.text);
  if (!validation.ok) {
    return jsonResponse({ ok: false, code: validation.code, error: 'Invalid text input' }, 400);
  }
  if (payload.sourceLanguage !== undefined && !SOURCE_LANGUAGES.some(lang => lang.code === payload.sourceLanguage)) {
    return jsonResponse({ ok: false, code: 'INVALID_SOURCE' }, 400);
  }
  if (!payload.targetLanguage || !TARGET_LANGUAGES.some(lang => lang.code === payload.targetLanguage)) {
    return jsonResponse({ ok: false, code: 'INVALID_TARGET', error: 'Missing targetLanguage' }, 400);
  }

  const maxOutputTokens =
    typeof payload.maxOutputTokens === 'number' && Number.isFinite(payload.maxOutputTokens)
      ? Math.min(Math.max(64, Math.floor(payload.maxOutputTokens)), MAX_OUTPUT_TOKENS_LIMIT)
      : DEFAULT_OUTPUT_TOKENS;

  const nowFn = options.nowFn ?? Date.now;
  const deadlineMs = nowFn() + (options.requestTimeoutMs ?? 15_000);
  const quotaStore = options.quotaStore;

  const parseLimit = (raw: string | undefined, fallback: number): number => {
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  };

  if (quotaStore) {
    const ip =
      request.headers.get('CF-Connecting-IP')?.trim() ||
      'unknown';
    const ipLimit = parseLimit(env.IP_MINUTE_LIMIT ?? env.PER_IP_RATE_LIMIT, 10);
    if (!(await quotaStore.tryConsumeRateLimit(await counterId('ip', ip, nowFn()), ipLimit, 60_000, nowFn()))) {
      options.onMetric?.({ event: 'ai_request', status: 429, code: 'RATE_LIMITED', attemptCount: 0, model: payload.model });
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Rate limit exceeded' }, 429);
    }

    const installId = request.headers.get('X-Duno-Install-Id')?.trim();
    if (installId) {
      const installLimit = parseLimit(env.INSTALL_MINUTE_LIMIT ?? env.PER_INSTALL_RATE_LIMIT, 10);
      if (!(await quotaStore.tryConsumeRateLimit(await counterId('install', installId, nowFn()), installLimit, 60_000, nowFn()))) {
        options.onMetric?.({ event: 'ai_request', status: 429, code: 'RATE_LIMITED', attemptCount: 0, model: payload.model });
        return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Rate limit exceeded' }, 429);
      }
    }
  }

  const sharedBudgetLimit = parseLimit(env.DAILY_QUOTA_LIMIT ?? env.SHARED_BUDGET_LIMIT, 1000);
  const keyPool = getServerKeyPool(env);
  const firstKey = pickRandomKey(keyPool, options.randomFn);
  if (!firstKey) {
    options.onMetric?.({ event: 'ai_request', status: 503, code: 'SERVICE_UNAVAILABLE', attemptCount: 0, model: payload.model });
    return jsonResponse({ ok: false, code: 'SERVICE_UNAVAILABLE', error: 'Service not configured' }, 503);
  }

  const targetName = getLanguagePromptName(payload.targetLanguage);
  const sourceName = payload.sourceLanguage ? getLanguagePromptName(payload.sourceLanguage) : 'auto-detected';
  const isExplain = payload.operation === 'page_translate' && payload.explain === true;
  const stream = payload.operation === 'page_translate' && payload.stream === true && !isExplain;
  const trimmedContext = typeof payload.customContext === 'string' ? payload.customContext.trim().slice(0, 500) : '';
  const prompt = isExplain
    ? [
        `Explain the meaning, grammar, idioms, and nuance of the following ${sourceName} sentence in ${targetName}.`,
        'Be concise and helpful for a language learner.',
        `Sentence:\n${payload.text}`
      ].join('\n')
    : [
        payload.operation === 'meeting_summary'
          ? `Summarize this meeting in ${targetName}, including decisions and action items supported by the transcript.`
          : `Translate the following ${sourceName} passage into ${targetName}.`,
        stream
          ? payload.includeStudy
            ? 'Use exact markers on separate lines in order: [TRANSLATION] then natural translation, [VOCAB] then 2–3 lines formatted word (pinyin): meaning, [NUANCE] then implied meaning if present. No markdown. Use the target language for all notes.'
            : 'Return only the translation, without formatting.'
          : 'Return valid JSON with key "translation" (string).',
        !stream && payload.includeStudy
          ? 'Optionally include "vocab" (array of {term, reading, meaning}) and "nuance" (string).'
          : '',
        trimmedContext ? `Context:\n${trimmedContext}` : '',
        `Text:\n${payload.text}`
      ]
        .filter(Boolean)
        .join('\n');

  const fetchImpl = options.fetchImpl ?? fetch;
  const body = buildGeminiRequestBody({ userPrompt: prompt, jsonMimeType: !isExplain && !stream });
  const requestBody = JSON.stringify({
    ...body,
    generationConfig: { ...body.generationConfig as object, maxOutputTokens,
      ...(payload.model === 'gemini-3.1-flash-lite' ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } } : {}) }
  });

  let currentKey: string | null = firstKey;
  let attemptCount = 0;
  for (let attempt = 0; attempt < 2 && currentKey; attempt++) {
    if (attempt > 0 && nowFn() >= deadlineMs) {
      break;
    }
    if (quotaStore && !(await quotaStore.tryConsumeRateLimit('global', parseLimit(env.MINUTE_QUOTA_LIMIT, 15), 60_000, nowFn()))) {
      options.onMetric?.({ event: 'ai_request', status: 429, code: 'RATE_LIMITED', attemptCount, model: payload.model });
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Rate limit exceeded' }, 429);
    }
    if (quotaStore && !(await quotaStore.tryConsumeBudget('global:' + quotaDate.format(nowFn()), sharedBudgetLimit))) {
      options.onMetric?.({ event: 'ai_request', status: 429, code: 'BUDGET_EXCEEDED', attemptCount, model: payload.model });
      return jsonResponse({ ok: false, code: 'BUDGET_EXCEEDED', error: 'Shared service budget exceeded' }, 429);
    }
    if (request.signal?.aborted) return jsonResponse({ ok: false, code: 'CANCELLED' }, 499);
    attemptCount++;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    request.signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, Math.max(0, deadlineMs - nowFn()));
    let handedOff = false;
    const cleanup = () => { clearTimeout(timer); request.signal?.removeEventListener('abort', cancel); };
    try {
      const upstreamRes = await fetchImpl(buildGeminiGenerateUrl(payload.model, { stream }), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': currentKey
        },
        body: requestBody,
        redirect: 'manual',
        signal: controller.signal
      });

      if (upstreamRes.status === 429) {
        options.onMetric?.({ event: 'ai_request', status: 429, code: 'RATE_LIMITED', attemptCount, model: payload.model });
        return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Upstream rate limited' }, 429);
      }

      if (!upstreamRes.ok) {
        let retryable = isRetryableStatus(upstreamRes.status);
        if (upstreamRes.status === 400) {
          const detail = await upstreamRes.json().catch(() => null) as { error?: { details?: { reason?: string }[] } } | null;
          const reasons = detail?.error?.details;
          retryable = Array.isArray(reasons) && reasons.some(item => item?.reason === 'API_KEY_INVALID');
        }
        if (attempt === 0 && retryable && nowFn() < deadlineMs) {
          const nextKey = pickRandomKey(keyPool, options.randomFn, currentKey);
          if (nextKey) {
            currentKey = nextKey;
            continue;
          }
        }
        options.onMetric?.({ event: 'ai_request', status: 502, upstreamStatus: upstreamRes.status, code: 'UPSTREAM_ERROR', attemptCount, model: payload.model });
        return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Upstream AI unavailable' }, 502);
      }

      if (stream && upstreamRes.body && upstreamRes.headers.get('content-type')?.includes('text/event-stream')) {
        const model = payload.model;
        const response = forwardGeneratedText(upstreamRes.body, model, controller.signal, cleanup, (status) => {
          options.onMetric?.({ event: 'ai_request', status, attemptCount, model });
        });
        handedOff = true;
        return response;
      }
      const raw = await upstreamRes.json();
      const rawText = extractGeminiCandidateText(raw);
      if (!rawText) {
        options.onMetric?.({ event: 'ai_request', status: 502, code: 'UPSTREAM_ERROR', attemptCount, model: payload.model });
        return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Empty upstream response' }, 502);
      }
      const parsed = parseStructuredAiPageTranslation(rawText);
      if (parsed.translatedText.startsWith('{')) {
        const obj = JSON.parse(parsed.translatedText);
        const text = obj.translatedText ?? obj.translation;
        parsed.translatedText = typeof text === 'string' ? text.trim() : '';
        if (Array.isArray(obj.vocab)) {
          for (const item of obj.vocab.slice(0, 30)) {
            const word = item?.term ?? item?.word;
            const pinyin = item?.reading ?? item?.pinyin ?? '';
            if (typeof word === 'string' && typeof pinyin === 'string' && typeof item?.meaning === 'string') {
              parsed.vocab.push({ word, pinyin, meaning: item.meaning });
            }
          }
        }
        if (typeof obj.nuance === 'string') parsed.nuance = obj.nuance.trim();
      }
      if (!parsed.translatedText) return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR' }, 502);
      options.onMetric?.({ event: 'ai_request', status: 200, attemptCount, model: payload.model });
      return jsonResponse(
        {
          ok: true,
          translatedText: parsed.translatedText,
          model: payload.model,
          ...(parsed?.vocab?.length ? { vocab: parsed.vocab } : {}),
          ...(parsed?.nuance ? { nuance: parsed.nuance } : {})
        },
        200
      );
    } catch (err) {
      if (controller.signal.aborted && !request.signal?.aborted) {
        options.onMetric?.({ event: 'ai_request', status: 504, code: 'TIMEOUT', attemptCount, model: payload.model });
        return jsonResponse({ ok: false, code: 'TIMEOUT' }, 504);
      }
      if (request.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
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
      if (!handedOff) cleanup();
    }
  }

  options.onMetric?.({ event: 'ai_request', status: 502, code: 'UPSTREAM_ERROR', attemptCount, model: payload.model });
  return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Upstream AI unavailable' }, 502);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const unavailable = () => jsonResponse({ ok: false, code: 'SERVICE_UNAVAILABLE' }, 503);
    if (!env.SHARED_QUOTA) return unavailable();
    try {
      return await handleWorkerRequest(request, env, { quotaStore: durableQuotaStore(env.SHARED_QUOTA) });
    } catch {
      return unavailable();
    }
  }
};

// Convert upstream SSE to bounded NDJSON strings; never forward raw provider error payloads or thoughts.
// The request deadline and parent abort listener remain alive until the body completes or is cancelled.
function forwardGeneratedText(
  body: ReadableStream<Uint8Array>, model: string, signal: AbortSignal,
  cleanup: () => void, metric: (status: number) => void
): Response {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = '', received = 0, outputBytes = 0, finished = false;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const finish = (status: number) => {
    if (finished) return;
    finished = true;
    signal.removeEventListener('abort', abort);
    cleanup();
    metric(status);
  };
  const emit = (line: string, sink: ReadableStreamDefaultController<Uint8Array>) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const payload: unknown = JSON.parse(data);
    if (payload && typeof payload === 'object' && 'error' in payload) throw new Error('Upstream stream error');
    const delta = extractGeminiCandidateText(payload);
    if (!delta) return;
    const bytes = encoder.encode(JSON.stringify(delta) + '\n');
    outputBytes += bytes.byteLength;
    if (outputBytes > 262_144) throw new Error('Stream too large');
    sink.enqueue(bytes);
  };
  const output = new ReadableStream<Uint8Array>({
    async pull(sink) {
      try {
        const before = outputBytes;
        // A chunk may contain only a fragment of an SSE line. Keep reading
        // until at least one complete generated frame can satisfy this pull.
        while (outputBytes === before) {
          signal.throwIfAborted();
          const {done, value} = await reader.read();
          signal.throwIfAborted();
          if (done) {
            emit(pending + decoder.decode(), sink);
            if (!outputBytes) throw new Error('Empty stream');
            finish(200);
            sink.close();
            reader.releaseLock();
            return;
          }
          received += value.byteLength;
          if (received > 1_048_576) throw new Error('Upstream stream too large');
          const lines = (pending + decoder.decode(value, {stream: true})).split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) emit(line, sink);
        }
      } catch {
        finish(signal.aborted ? 499 : 502);
        sink.error(new Error('Hosted stream interrupted'));
        void reader.cancel().catch(() => {});
      }
    },
    async cancel() {
      finish(499);
      await reader.cancel().catch(() => {});
    }
  });
  return new Response(output, {headers: {
    'Content-Type': 'application/x-ndjson',
    'Cache-Control': 'no-store, no-transform', 'X-Duno-Model': model
  }});
}
