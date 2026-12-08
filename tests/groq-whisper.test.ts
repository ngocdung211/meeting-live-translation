import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildGroqWhisperPrompt,
  GROQ_MODELS_URL,
  GROQ_TRANSCRIPTION_URL,
  GROQ_WHISPER_MODEL,
  isLikelyWhisperHallucination,
  mapSourceLangToWhisperCode,
  testGroqApiKey,
  transcribeWithGroqWhisper
} from '../src/shared/groq-whisper';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('Groq Whisper helper & client', () => {
  it('maps extension source languages and builds bounded Traditional Chinese prompt', () => {
    expect(mapSourceLangToWhisperCode('zh-TW')).toBe('zh');
    expect(mapSourceLangToWhisperCode('zh-CN')).toBe('zh');
    expect(mapSourceLangToWhisperCode('auto')).toBeUndefined();
    expect(mapSourceLangToWhisperCode('en')).toBe('en');

    const longContext = '深度學習與硬體加速 '.repeat(25);
    const prompt = buildGroqWhisperPrompt('zh-TW', longContext, '這是上一句結尾內容。');
    expect(prompt).toContain('繁體中文');
    expect(prompt.length).toBeLessThanOrEqual(220);
  });

  it('filters empty, punctuation-only, hallucinated, and low-confidence no-speech outputs', () => {
    expect(isLikelyWhisperHallucination('')).toBe(true);
    expect(isLikelyWhisperHallucination('。。。  ？！')).toBe(true);
    expect(isLikelyWhisperHallucination('謝謝觀看！')).toBe(true);
    expect(isLikelyWhisperHallucination('Thank you for watching.')).toBe(true);
    expect(
      isLikelyWhisperHallucination('這句可能是雜訊', [{ no_speech_prob: 0.92, avg_logprob: -1.35 }])
    ).toBe(true);
    expect(
      isLikelyWhisperHallucination('今天我們討論神經網路。', [{ no_speech_prob: 0.05, avg_logprob: -0.2 }])
    ).toBe(false);
  });

  it('sends expected FormData to Groq Whisper and converts Simplified Chinese to Traditional for zh-TW', async () => {
    let capturedUrl = '';
    let capturedAuth = '';
    let capturedBody: FormData | undefined;

    globalThis.fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization || '');
      capturedBody = init?.body as FormData;
      return new Response(
        JSON.stringify({
          text: '大家好，今天我们来讨论软件工程。',
          segments: [{ no_speech_prob: 0.02, avg_logprob: -0.15 }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm;codecs=opus' });
    const res = await transcribeWithGroqWhisper(blob, {
      apiKey: 'gsk_test_123',
      sourceLang: 'zh-TW',
      meetingContext: '軟體工程課程',
      previousTail: '上一段講到需求分析。'
    });

    expect(capturedUrl).toBe(GROQ_TRANSCRIPTION_URL);
    expect(capturedAuth).toBe('Bearer gsk_test_123');
    const form = capturedBody as unknown as FormData;
    expect(form.get('model')).toBe(GROQ_WHISPER_MODEL);
    expect(form.get('language')).toBe('zh');
    expect(form.get('response_format')).toBe('verbose_json');
    expect(String(form.get('prompt'))).toContain('軟體工程課程');

    expect(res.filtered).toBe(false);
    expect(res.text).toBe('大家好，今天我們來討論軟體工程。');
  });

  it('surfaces clear errors for HTTP 401 and HTTP 429', async () => {
    globalThis.fetch = vi.fn(async () => new Response('Unauthorized', { status: 401 })) as typeof fetch;
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });

    await expect(
      transcribeWithGroqWhisper(blob, { apiKey: 'bad_key', sourceLang: 'zh-TW' })
    ).rejects.toThrow('401');

    globalThis.fetch = vi.fn(
      async () => new Response('Rate limited', { status: 429, headers: { 'Retry-After': '5' } })
    ) as typeof fetch;

    await expect(
      transcribeWithGroqWhisper(blob, { apiKey: 'gsk_ok', sourceLang: 'zh-TW' })
    ).rejects.toThrow('retry after 5s');
  });

  it('validates Groq API key via models endpoint', async () => {
    globalThis.fetch = vi.fn(async (input) => {
      expect(String(input)).toBe(GROQ_MODELS_URL);
      return new Response(JSON.stringify({ data: [{ id: GROQ_WHISPER_MODEL }] }), { status: 200 });
    }) as typeof fetch;

    const okRes = await testGroqApiKey('gsk_valid');
    expect(okRes.ok).toBe(true);
    expect(okRes.message).toContain(GROQ_WHISPER_MODEL);

    globalThis.fetch = vi.fn(async () => new Response('Invalid', { status: 401 })) as typeof fetch;
    const badRes = await testGroqApiKey('gsk_bad');
    expect(badRes.ok).toBe(false);
    expect(badRes.message).toContain('401');
  });
});
