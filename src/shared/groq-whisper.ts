import * as OpenCCCN2T from 'opencc-js/cn2t';

export const GROQ_TRANSCRIPTION_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
export const GROQ_WHISPER_MODEL = 'whisper-large-v3-turbo';

const DEFAULT_TIMEOUT_MS = 15_000;
const TEST_KEY_TIMEOUT_MS = 10_000;
const MAX_PROMPT_CHARS = 220;

const HALLUCINATION_PHRASES = [
  '謝謝觀看',
  '谢谢观看',
  '感謝觀看',
  '感谢观看',
  '字幕由',
  '請訂閱',
  '请订阅',
  '感謝收看',
  '感谢收看',
  'thank you for watching',
  'thanks for watching',
  'subtitles by'
];

let toTraditionalFn: ((text: string) => string) | null = null;

function convertToTraditional(text: string): string {
  if (!toTraditionalFn) {
    toTraditionalFn = OpenCCCN2T.Converter({ from: 'cn', to: 'twp' });
  }
  return toTraditionalFn(text);
}

/**
 * Maps extension sourceLang codes to ISO-639-1 codes accepted by Groq Whisper.
 */
export function mapSourceLangToWhisperCode(sourceLang: string): string | undefined {
  const clean = (sourceLang || '').trim();
  if (!clean || clean === 'auto') return undefined;
  if (clean === 'zh-TW' || clean === 'zh-CN') return 'zh';
  return clean;
}

/**
 * Builds a concise context prompt (<= 220 chars) guiding script & domain terms.
 */
export function buildGroqWhisperPrompt(
  sourceLang: string,
  meetingContext?: string,
  previousTail?: string
): string {
  const parts: string[] = [];
  if (sourceLang === 'zh-TW') {
    parts.push('以下是繁體中文課堂講解，請使用繁體中文並加上標點符號。');
  } else if (sourceLang === 'zh-CN') {
    parts.push('以下是简体中文课堂讲解，请使用简体中文并加上标点符号。');
  }

  const ctx = (meetingContext || '').trim().replace(/\s+/g, ' ');
  if (ctx) {
    parts.push(ctx);
  }

  const tail = (previousTail || '').trim().replace(/\s+/g, ' ');
  if (tail) {
    parts.push(tail.slice(-80));
  }

  const combined = parts.join(' ').trim();
  if (combined.length <= MAX_PROMPT_CHARS) return combined;
  return combined.slice(0, MAX_PROMPT_CHARS).trim();
}

export interface WhisperVerboseSegment {
  no_speech_prob?: number;
  avg_logprob?: number;
}

/**
 * Filters empty, punctuation-only, or known Whisper silence hallucination outputs.
 */
export function isLikelyWhisperHallucination(
  text: string,
  segments?: WhisperVerboseSegment[]
): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return true;

  // Reject punctuation/whitespace-only outputs
  const stripped = trimmed.replace(/[\s\u3000。？！?!；;，,、：:."“”'‘’（）()【】\[\]\-…—]/g, '');
  if (!stripped) return true;

  const lower = trimmed.toLowerCase();
  if (HALLUCINATION_PHRASES.some((phrase) => lower.includes(phrase.toLowerCase()))) {
    return true;
  }

  if (Array.isArray(segments) && segments.length > 0) {
    const allNoSpeech = segments.every(
      (seg) => (seg.no_speech_prob ?? 0) > 0.8 && (seg.avg_logprob ?? 0) < -1.0
    );
    if (allNoSpeech) return true;
  }

  return false;
}

function resolveAudioFilename(mimeType: string): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('ogg')) return 'chunk.ogg';
  if (lower.includes('mp4') || lower.includes('m4a')) return 'chunk.mp4';
  return 'chunk.webm';
}

function parseRetryAfterSeconds(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.ceil(Number(trimmed));
  }
  return null;
}

export interface GroqTranscribeOptions {
  apiKey: string;
  sourceLang: string;
  meetingContext?: string;
  previousTail?: string;
  timeoutMs?: number;
}

export interface GroqTranscribeResult {
  text: string;
  filtered: boolean;
}

/**
 * Sends an audio chunk to Groq Whisper (`whisper-large-v3-turbo`) and normalizes output.
 */
export async function transcribeWithGroqWhisper(
  audioBlob: Blob,
  options: GroqTranscribeOptions
): Promise<GroqTranscribeResult> {
  const cleanKey = (options.apiKey || '').trim();
  if (!cleanKey) {
    throw new Error('Groq API Key is missing');
  }

  const form = new FormData();
  form.append('file', audioBlob, resolveAudioFilename(audioBlob.type));
  form.append('model', GROQ_WHISPER_MODEL);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');

  const langCode = mapSourceLangToWhisperCode(options.sourceLang);
  if (langCode) {
    form.append('language', langCode);
  }

  const prompt = buildGroqWhisperPrompt(
    options.sourceLang,
    options.meetingContext,
    options.previousTail
  );
  if (prompt) {
    form.append('prompt', prompt);
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);

  let res: Response;
  try {
    res = await fetch(GROQ_TRANSCRIPTION_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanKey}`
      },
      body: form,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    if (res.status === 401) {
      throw new Error('Invalid Groq API Key (HTTP 401)');
    }
    if (res.status === 429) {
      const retryAfterSec = parseRetryAfterSeconds(res.headers.get('Retry-After'));
      throw new Error(
        retryAfterSec !== null
          ? `Groq rate limit exceeded (HTTP 429, retry after ${retryAfterSec}s)`
          : 'Groq rate limit exceeded (HTTP 429)'
      );
    }
    const errText = await res.text().catch(() => '');
    throw new Error(`Groq HTTP ${res.status}${errText ? `: ${errText.slice(0, 160)}` : ''}`);
  }

  const data = (await res.json()) as {
    text?: string;
    segments?: WhisperVerboseSegment[];
  };
  const rawText = (data?.text || '').trim();

  if (isLikelyWhisperHallucination(rawText, data?.segments)) {
    return { text: '', filtered: true };
  }

  const finalText =
    options.sourceLang === 'zh-TW' ? convertToTraditional(rawText).trim() : rawText;

  return { text: finalText, filtered: false };
}

/**
 * Validates a Groq API Key against the models endpoint.
 */
export async function testGroqApiKey(
  apiKey: string,
  timeoutMs = TEST_KEY_TIMEOUT_MS
): Promise<{ ok: boolean; message: string }> {
  const cleanKey = (apiKey || '').trim();
  if (!cleanKey) {
    return { ok: false, message: 'Groq API Key is empty' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);

  try {
    const res = await fetch(GROQ_MODELS_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cleanKey}`
      },
      signal: controller.signal
    });

    if (res.status === 401) {
      return { ok: false, message: 'Invalid Groq API Key (HTTP 401)' };
    }
    if (!res.ok) {
      return { ok: false, message: `Groq HTTP ${res.status}` };
    }

    const data = (await res.json().catch(() => null)) as {
      data?: Array<{ id?: string }>;
    } | null;
    const hasTurbo = Array.isArray(data?.data)
      ? data.data.some((m) => m?.id === GROQ_WHISPER_MODEL)
      : false;

    return {
      ok: true,
      message: hasTurbo
        ? `OK (${GROQ_WHISPER_MODEL})`
        : 'OK (Groq key verified)'
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    };
  } finally {
    clearTimeout(timer);
  }
}
