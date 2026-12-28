import { describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../src/worker/index';

describe('Duno hosted AI Worker boundary', () => {
  it('translates a valid page_translate request using server-only secret and fake Gemini upstream', async () => {
    const upstreamFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('x-goog-api-key')).toBe('server-secret-key-1');
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ translation: 'Xin chào thế giới' }) }]
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const req = new Request('https://worker.example.test/v1/ai/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation: 'page_translate',
        model: 'gemini-3.1-flash-lite',
        text: 'Hello world',
        sourceLanguage: 'en',
        targetLanguage: 'vi'
      })
    });

    const res = await handleWorkerRequest(
      req,
      { GEMINI_API_KEY: 'server-secret-key-1' },
      { fetchImpl: upstreamFetch as unknown as typeof fetch }
    );
    expect(res.status).toBe(200);
    const data = await res.json() as { ok: boolean; translatedText?: string; model?: string };
    expect(data.ok).toBe(true);
    expect(data.translatedText).toBe('Xin chào thế giới');
    expect(data.model).toBe('gemini-3.1-flash-lite');
    expect(JSON.stringify(data)).not.toContain('server-secret-key-1');
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects unsupported operations, disallowed models, and oversized input without calling upstream', async () => {
    const upstreamFetch = vi.fn();
    const env = { GEMINI_API_KEY: 'server-secret-key-1' };

    const badOp = new Request('https://worker.example.test/v1/ai/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation: 'raw_proxy',
        model: 'gemini-3.1-flash-lite',
        text: 'Hello',
        targetLanguage: 'vi'
      })
    });
    const resOp = await handleWorkerRequest(badOp, env, { fetchImpl: upstreamFetch as unknown as typeof fetch });
    expect(resOp.status).toBe(400);

    const badModel = new Request('https://worker.example.test/v1/ai/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation: 'page_translate',
        model: 'gpt-4o',
        text: 'Hello',
        targetLanguage: 'vi'
      })
    });
    const resModel = await handleWorkerRequest(badModel, env, { fetchImpl: upstreamFetch as unknown as typeof fetch });
    expect(resModel.status).toBe(400);

    const tooLong = new Request('https://worker.example.test/v1/ai/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation: 'page_translate',
        model: 'gemini-2.5-flash-lite',
        text: 'a'.repeat(5001),
        targetLanguage: 'vi'
      })
    });
    const resLong = await handleWorkerRequest(tooLong, env, { fetchImpl: upstreamFetch as unknown as typeof fetch });
    expect(resLong.status).toBe(400);

    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it('handles live_caption and meeting_summary operations', async () => {
    const upstreamFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Bản dịch tự nhiên' }] } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const env = { GEMINI_API_KEYS: 'fake-key-1' };

    const captionReq = new Request('https://worker.example.test/v1/ai/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation: 'live_caption',
        model: 'gemma-4-31b-it',
        text: 'Let us sync tomorrow.',
        sourceLanguage: 'en',
        targetLanguage: 'vi'
      })
    });
    const captionRes = await handleWorkerRequest(captionReq, env, {
      fetchImpl: upstreamFetch as unknown as typeof fetch
    });
    expect(captionRes.status).toBe(200);
    const captionJson = (await captionRes.json()) as { ok: boolean; translatedText?: string };
    expect(captionJson.ok).toBe(true);
    expect(captionJson.translatedText).toBe('Bản dịch tự nhiên');

    const summaryReq = new Request('https://worker.example.test/v1/ai/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation: 'meeting_summary',
        model: 'gemma-4-31b-it',
        text: 'Alice: Let us sync tomorrow.\nBob: Sounds good.',
        targetLanguage: 'vi'
      })
    });
    const summaryRes = await handleWorkerRequest(summaryReq, env, {
      fetchImpl: upstreamFetch as unknown as typeof fetch
    });
    expect(summaryRes.status).toBe(200);
    const summaryJson = (await summaryRes.json()) as { ok: boolean; translatedText?: string };
    expect(summaryJson.ok).toBe(true);
    expect(summaryJson.translatedText).toBe('Bản dịch tự nhiên');
  });
});

