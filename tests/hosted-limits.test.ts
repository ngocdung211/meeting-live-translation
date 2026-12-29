import { describe, expect, it, vi } from 'vitest';
import worker, { handleWorkerRequest, InMemoryQuotaStore } from '../src/worker';

const env = { GEMINI_API_KEYS: 'first,second' };
const request = (ip = '192.0.2.1', install = 'install-1', body: unknown = {}) =>
  new Request('https://worker.example.test/v1/ai/translate', {
    method: 'POST',
    headers: {
      'CF-Connecting-IP': ip,
      'X-Duno-Install-Id': install,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(
      body === null
        ? body
        : {
            operation: 'page_translate',
            model: 'gemini-3.1-flash-lite',
            targetLanguage: 'vi',
            text: 'Test.',
            ...(body as object)
          }
    )
  });
const candidate = (text = '{"translation":"OK"}') =>
  Response.json({ candidates: [{ content: { parts: [{ text }] } }] });

describe('Worker quota and request boundary', () => {
  it('fails closed without a production quota binding', async () => {
    const upstream = vi.fn(async () => candidate());
    vi.stubGlobal('fetch', upstream);
    try {
      expect((await worker.fetch(request(), env)).status).toBe(503);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('applies shared minute limits across different clients, including the reset instant', async () => {
    let now = Date.UTC(2026, 11, 28, 7);
    const quotaStore = new InMemoryQuotaStore();
    const fetchImpl = vi.fn(async () => candidate());
    const send = async (id: number) =>
      (
        await handleWorkerRequest(
          request('192.0.2.' + id, 'install-' + id),
          { ...env, MINUTE_QUOTA_LIMIT: '3' },
          { quotaStore, nowFn: () => now, fetchImpl }
        )
      ).status;
    const statuses = await Promise.all(Array.from({ length: 12 }, (_, i) => send(i)));
    expect(statuses.filter((status) => status === 200)).toHaveLength(3);
    expect(statuses.filter((status) => status === 429)).toHaveLength(9);
    now += 59_999;
    expect(await send(13)).toBe(429);
    now++;
    expect(await send(13)).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it.each(['2026-12-29T08:00:00Z', '2026-07-01T07:00:00Z'])(
    'resets at Pacific midnight %s',
    async (midnight) => {
      let now = Date.parse(midnight) - 1;
      const quotaStore = new InMemoryQuotaStore();
      const send = async () =>
        (
          await handleWorkerRequest(
            request(),
            { ...env, DAILY_QUOTA_LIMIT: '1' },
            { quotaStore, nowFn: () => now, fetchImpl: async () => candidate() }
          )
        ).status;
      expect(await send()).toBe(200);
      expect(await send()).toBe(429);
      now++;
      expect(await send()).toBe(200);
    }
  );

  it('limits the same installation across IPs and a single IP across installations', async () => {
    const quotaStore = new InMemoryQuotaStore();
    const send = async (ip: string, id: string) =>
      (
        await handleWorkerRequest(
          request(ip, id),
          { ...env, IP_MINUTE_LIMIT: '1', INSTALL_MINUTE_LIMIT: '1' },
          { quotaStore, fetchImpl: async () => candidate() }
        )
      ).status;
    expect(await send('192.0.2.1', 'install-1')).toBe(200);
    expect(await send('192.0.2.1', 'install-2')).toBe(429);
    expect(await send('192.0.2.2', 'install-1')).toBe(429);
  });
});

describe('Hosted Gemini transport', () => {
  it.each([
    ['invalid', () => candidate('{"translation":"unfinished')],
    ['invalid', () => candidate('{}')],
    ['empty', () => candidate('   ')],
    ['stopped', () => Response.json({ promptFeedback: { blockReason: 'fixture' } })],
    ['truncated', () => Response.json({
      candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'unfinished' }] } }]
    })]
  ] as const)('returns a sanitized %s failure without repeating a completed generation', async (failure, reply) => {
    const fetchImpl = vi.fn(async () => reply());
    const metrics: unknown[] = [];
    const result = await handleWorkerRequest(request(), env, {
      fetchImpl, onMetric: metric => metrics.push(metric)
    });
    expect(result.status).toBe(502);
    expect(result.headers.get('X-Duno-Failure')).toBe(failure);
    expect(await result.json()).toEqual({ ok: false, code: 'UPSTREAM_ERROR', error: 'Upstream AI unavailable' });
    expect(metrics).toEqual([{
      event: 'ai_request', status: 502, code: 'UPSTREAM_ERROR', attemptCount: 1,
      failure, upstreamStatus: 200, model: 'gemini-3.1-flash-lite'
    }]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('normalizes old model choices, preserves the JSON instruction and forwards validated study fields', async () => {
    let url = '';
    let body;
    const result = await handleWorkerRequest(
      request(undefined, undefined, { model: 'gemma-4-31b-it', includeStudy: true }),
      env,
      {
        fetchImpl: async (target, init) => {
          url = String(target);
          body = JSON.parse(String(init?.body));
          return candidate(
            JSON.stringify({
              translation: 'OK',
              vocab: [{ term: '好', reading: 'hǎo', meaning: 'good' }, null],
              nuance: 'Friendly'
            })
          );
        }
      }
    );
    expect(url).toContain('gemini-3.1-flash-lite');
    expect(body).toMatchObject({
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 1024 }
    });
    expect(await result.json()).toMatchObject({
      translatedText: 'OK',
      vocab: [{ word: '好', pinyin: 'hǎo', meaning: 'good' }],
      nuance: 'Friendly'
    });
  });

  it('asks for a summary with decisions instead of a transcript translation', async () => {
    let body = '';
    const res = await handleWorkerRequest(
      request(undefined, undefined, { operation: 'meeting_summary' }),
      env,
      {
        fetchImpl: async (_url, init) => {
          body = String(init?.body);
          return candidate();
        }
      }
    );
    expect(res.status).toBe(200);
    expect(body).toMatch(/summarize.*decisions/i);
  });

  it('retries an explicitly invalid key once, without retrying generic bad inputs', async () => {
    for (const reason of ['API_KEY_INVALID', 'INVALID_ARGUMENT']) {
      const fetchImpl = vi.fn(async () =>
        Response.json({ error: { details: [{ reason }] } }, { status: 400 })
      );
      const result = await handleWorkerRequest(request(), env, { fetchImpl });
      expect(result.status).toBe(502);
      expect(fetchImpl).toHaveBeenCalledTimes(reason === 'API_KEY_INVALID' ? 2 : 1);
    }
  });

  it('selects from the server-only key pool and retries an invalid key with a different key', async () => {
    const observedKeys: string[] = [];
    const fetchImpl = vi.fn(async (_target: RequestInfo | URL, init?: RequestInit) => {
      observedKeys.push(new Headers(init?.headers).get('x-goog-api-key') ?? '');
      return observedKeys.length === 1
        ? Response.json({ error: { details: [{ reason: 'API_KEY_INVALID' }] } }, { status: 400 })
        : candidate();
    });
    const result = await handleWorkerRequest(request(), env, {
      fetchImpl,
      randomFn: () => 0
    });
    expect(result.status).toBe(200);
    expect(observedKeys).toEqual(['first', 'second']);

    const selected: string[] = [];
    const selectedResult = await handleWorkerRequest(request(), env, {
      fetchImpl: async (_target, init) => {
        selected.push(new Headers(init?.headers).get('x-goog-api-key') ?? '');
        return candidate();
      },
      randomFn: () => 0.99
    });
    expect(selectedResult.status).toBe(200);
    expect(selected).toEqual(['second']);
  });

  it('aborts hung upstream fetches by the deadline', async () => {
    const result = await handleWorkerRequest(request(), env, {
      requestTimeoutMs: 10,
      fetchImpl: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        })
    });
    expect(result.status).toBe(504);
  }, 500);

  it('rejects malformed and oversized bodies before using upstream', async () => {
    const fetchImpl = vi.fn(async () => candidate());
    for (const body of [
      null,
      { sourceLanguage: {} },
      { targetLanguage: 'invalid' },
      { extra: 'a'.repeat(40_000) }
    ]) {
      const res = await handleWorkerRequest(request(undefined, undefined, body), env, {
        fetchImpl
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
