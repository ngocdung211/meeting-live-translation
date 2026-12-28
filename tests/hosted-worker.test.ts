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

  it('selects configured keys uniformly at random using controlled randomness', async () => {
    const usedKeys: string[] = [];
    const upstreamFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const key = new Headers(init?.headers).get('x-goog-api-key') || '';
      usedKeys.push(key);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ translation: 'OK' }) }] } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const makeReq = () =>
      new Request('https://worker.example.test/v1/ai/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'page_translate',
          model: 'gemini-3.1-flash-lite',
          text: 'Hello',
          targetLanguage: 'vi'
        })
      });

    const env = { GEMINI_API_KEYS: 'key-a, key-b, key-c' };
    await handleWorkerRequest(makeReq(), env, {
      fetchImpl: upstreamFetch as unknown as typeof fetch,
      randomFn: () => 0.0
    });
    await handleWorkerRequest(makeReq(), env, {
      fetchImpl: upstreamFetch as unknown as typeof fetch,
      randomFn: () => 0.99
    });

    expect(usedKeys).toEqual(['key-a', 'key-c']);
  });

  it('retries once with a different key on invalid key (401/403) or retryable server error (503), and returns bounded failure if second attempt fails', async () => {
    const usedKeys: string[] = [];
    const upstreamFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const key = new Headers(init?.headers).get('x-goog-api-key') || '';
      usedKeys.push(key);
      if (usedKeys.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 403 });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ translation: 'Thành công' }) }] } }]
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
        text: 'Hello',
        targetLanguage: 'vi'
      })
    });

    const res = await handleWorkerRequest(
      req,
      { GEMINI_API_KEYS: 'bad-key, good-key' },
      { fetchImpl: upstreamFetch as unknown as typeof fetch, randomFn: () => 0.0 }
    );
    expect(res.status).toBe(200);
    const data = await res.json() as { ok: boolean; translatedText?: string };
    expect(data.ok).toBe(true);
    expect(data.translatedText).toBe('Thành công');
    expect(usedKeys).toEqual(['bad-key', 'good-key']);
    expect(upstreamFetch).toHaveBeenCalledTimes(2);

    // Second attempt also fails -> bounded 502, max 2 calls
    const alwaysFailFetch = vi.fn(async () => new Response('upstream down', { status: 503 }));
    const res2 = await handleWorkerRequest(
      new Request('https://worker.example.test/v1/ai/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'page_translate',
          model: 'gemini-3.1-flash-lite',
          text: 'Hello',
          targetLanguage: 'vi'
        })
      }),
      { GEMINI_API_KEYS: 'key-1, key-2, key-3' },
      { fetchImpl: alwaysFailFetch as unknown as typeof fetch, randomFn: () => 0.0 }
    );
    expect(res2.status).toBe(502);
    expect(alwaysFailFetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry on 429 or when only a single key is configured', async () => {
    const fetch429 = vi.fn(async () => new Response('rate limited', { status: 429 }));
    const res429 = await handleWorkerRequest(
      new Request('https://worker.example.test/v1/ai/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'page_translate',
          model: 'gemini-3.1-flash-lite',
          text: 'Hello',
          targetLanguage: 'vi'
        })
      }),
      { GEMINI_API_KEYS: 'key-1, key-2' },
      { fetchImpl: fetch429 as unknown as typeof fetch }
    );
    expect(res429.status).toBe(429);
    expect(fetch429).toHaveBeenCalledTimes(1);

    const fetchSingle = vi.fn(async () => new Response('bad key', { status: 403 }));
    const resSingle = await handleWorkerRequest(
      new Request('https://worker.example.test/v1/ai/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'page_translate',
          model: 'gemini-3.1-flash-lite',
          text: 'Hello',
          targetLanguage: 'vi'
        })
      }),
      { GEMINI_API_KEY: 'only-key' },
      { fetchImpl: fetchSingle as unknown as typeof fetch }
    );
    expect(resSingle.status).toBe(502);
    expect(fetchSingle).toHaveBeenCalledTimes(1);
  });

  it('enforces shared budget across concurrent requests and counts both retry attempts', async () => {
    const { InMemoryQuotaStore } = await import('../src/worker/index');
    const quotaStore = new InMemoryQuotaStore();
    let calls = 0;
    const upstreamFetch = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Response('err', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ translation: 'OK' }) }] } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const env = { GEMINI_API_KEYS: 'k1, k2', SHARED_BUDGET_LIMIT: '3' };
    const makeReq = () =>
      new Request('https://worker.example.test/v1/ai/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'page_translate',
          model: 'gemini-3.1-flash-lite',
          text: 'Hello',
          targetLanguage: 'vi'
        })
      });

    // First request uses 2 budget units (1st attempt 503 + 2nd attempt 200)
    const r1 = await handleWorkerRequest(makeReq(), env, {
      fetchImpl: upstreamFetch as unknown as typeof fetch,
      quotaStore,
      randomFn: () => 0.0
    });
    expect(r1.status).toBe(200);

    // Concurrent requests: only 1 budget unit remains, so at most 1 succeeds and the other is rejected
    const [r2, r3] = await Promise.all([
      handleWorkerRequest(makeReq(), env, {
        fetchImpl: upstreamFetch as unknown as typeof fetch,
        quotaStore
      }),
      handleWorkerRequest(makeReq(), env, {
        fetchImpl: upstreamFetch as unknown as typeof fetch,
        quotaStore
      })
    ]);
    const statuses = [r2.status, r3.status].sort();
    expect(statuses).toEqual([200, 429]);
    expect(upstreamFetch).toHaveBeenCalledTimes(3);
  });

  it('enforces per-IP and per-installation rate limits without trusting them as auth', async () => {
    const { InMemoryQuotaStore } = await import('../src/worker/index');
    const quotaStore = new InMemoryQuotaStore();
    const upstreamFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ translation: 'OK' }) }] } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const env = { GEMINI_API_KEY: 'k1', PER_IP_RATE_LIMIT: '1', PER_INSTALL_RATE_LIMIT: '1' };
    const req1 = new Request('https://worker.example.test/v1/ai/translate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.10',
        'X-Duno-Install-Id': 'install-1'
      },
      body: JSON.stringify({
        operation: 'page_translate',
        model: 'gemini-3.1-flash-lite',
        text: 'Hello',
        targetLanguage: 'vi'
      })
    });
    const req2 = new Request('https://worker.example.test/v1/ai/translate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.10',
        'X-Duno-Install-Id': 'install-2'
      },
      body: JSON.stringify({
        operation: 'page_translate',
        model: 'gemini-3.1-flash-lite',
        text: 'Hello',
        targetLanguage: 'vi'
      })
    });

    expect((await handleWorkerRequest(req1, env, { fetchImpl: upstreamFetch as unknown as typeof fetch, quotaStore })).status).toBe(200);
    expect((await handleWorkerRequest(req2, env, { fetchImpl: upstreamFetch as unknown as typeof fetch, quotaStore })).status).toBe(429);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('does not retry when original deadline is exhausted and emits sanitized metrics only', async () => {
    let now = 1000;
    const metrics: unknown[] = [];
    const upstreamFetch = vi.fn(async () => {
      now += 20_000; // exceed default deadline
      return new Response('err', { status: 503 });
    });

    const res = await handleWorkerRequest(
      new Request('https://worker.example.test/v1/ai/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'page_translate',
          model: 'gemini-3.1-flash-lite',
          text: 'Sensitive passage',
          targetLanguage: 'vi'
        })
      }),
      { GEMINI_API_KEYS: 'secret-k1, secret-k2' },
      {
        fetchImpl: upstreamFetch as unknown as typeof fetch,
        nowFn: () => now,
        requestTimeoutMs: 5000,
        onMetric: (m) => metrics.push(m)
      }
    );

    expect(res.status).toBe(502);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
    const serialized = JSON.stringify(metrics);
    expect(serialized).not.toContain('secret-k1');
    expect(serialized).not.toContain('Sensitive passage');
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
