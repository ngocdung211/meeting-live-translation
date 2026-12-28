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

export interface WorkerEnv {
  GEMINI_API_KEY?: string;
  GEMINI_API_KEYS?: string;
}

export interface WorkerRequestOptions {
  fetchImpl?: typeof fetch;
}

export interface HostedTranslateRequest {
  operation: 'page_translate';
  model: string;
  text: string;
  sourceLanguage?: string;
  targetLanguage: string;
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

function selectServerKey(env: WorkerEnv): string | null {
  const pool: string[] = [];
  if (env.GEMINI_API_KEYS) {
    for (const part of env.GEMINI_API_KEYS.split(',')) {
      const trimmed = part.trim();
      if (trimmed) pool.push(trimmed);
    }
  }
  if (env.GEMINI_API_KEY?.trim()) {
    pool.push(env.GEMINI_API_KEY.trim());
  }
  if (pool.length === 0) return null;
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx] ?? null;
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

  if (payload.operation !== 'page_translate') {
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

  const apiKey = selectServerKey(env);
  if (!apiKey) {
    return jsonResponse({ ok: false, code: 'SERVICE_UNAVAILABLE', error: 'Service not configured' }, 503);
  }

  const targetName = getLanguagePromptName(payload.targetLanguage);
  const sourceName = payload.sourceLanguage ? getLanguagePromptName(payload.sourceLanguage) : 'auto-detected';
  const isExplain = payload.explain === true;
  const trimmedContext = typeof payload.customContext === 'string' ? payload.customContext.trim().slice(0, 500) : '';
  const prompt = isExplain
    ? [
        `Explain the meaning, grammar, idioms, and nuance of the following ${sourceName} sentence in ${targetName}.`,
        'Be concise and helpful for a language learner.',
        `Sentence:\n${payload.text}`
      ].join('\n')
    : [
        `Translate the following ${sourceName} passage into ${targetName}.`,
        'Return valid JSON with key "translation" (string).',
        payload.includeStudy
          ? 'Optionally include "vocab" (array of {term, reading, meaning}) and "nuance" (string).'
          : '',
        trimmedContext ? `Context:\n${trimmedContext}` : '',
        `Text:\n${payload.text}`
      ]
        .filter(Boolean)
        .join('\n');

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const upstreamRes = await fetchImpl(buildGeminiGenerateUrl(payload.model), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        ...buildGeminiRequestBody({ userPrompt: prompt, jsonMimeType: !isExplain }),
        generationConfig: { maxOutputTokens }
      }),
      signal: request.signal
    });

    if (upstreamRes.status === 429) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Upstream rate limited' }, 429);
    }
    if (!upstreamRes.ok) {
      return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Upstream AI unavailable' }, 502);
    }

    const raw = await upstreamRes.json();
    const rawText = extractGeminiCandidateText(raw);
    if (!rawText) {
      return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Empty upstream response' }, 502);
    }
    if (isExplain) {
      return jsonResponse(
        {
          ok: true,
          translatedText: rawText.trim(),
          model: payload.model
        },
        200
      );
    }
    const parsed = parseStructuredAiPageTranslation(rawText);
    let translatedText = parsed?.translatedText?.trim() || '';
    if (rawText.trim().startsWith('{')) {
      try {
        const obj = JSON.parse(rawText) as { translation?: string; translatedText?: string };
        const extracted = (obj.translatedText || obj.translation || '').trim();
        if (extracted) translatedText = extracted;
      } catch {
        // Keep parsed fallback
      }
    }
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
    if (request.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return jsonResponse({ ok: false, code: 'CANCELLED', error: 'Request cancelled' }, 499);
    }
    return jsonResponse({ ok: false, code: 'UPSTREAM_ERROR', error: 'Upstream request failed' }, 502);
  }
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  }
};
