import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  translatePageTextViaHostedAi,
  translateCaptionViaHostedAi
} from '../src/background/hosted-ai';
import { DEFAULT_SETTINGS } from '../src/shared/types';

const settings = {
  ...DEFAULT_SETTINGS,
  hostedAiBaseUrl: 'https://worker.example.test',
  liveModel: 'gemma-4-31b-it'
};
const options = {
  requestId: 'test',
  sourceLanguage: 'en',
  targetLanguage: 'vi',
  firstTokenTimeoutMs: 5000
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Hosted client transport', () => {
  it('never sends pre-cancelled content', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ ok: true, translatedText: 'OK' }));
    vi.stubGlobal('fetch', fetchImpl);
    const signal = AbortSignal.abort();
    expect(
      await translatePageTextViaHostedAi('Hello', settings, { ...options, signal })
    ).toMatchObject({ code: 'CANCELLED' });
    await expect(translateCaptionViaHostedAi('Hello', settings, signal)).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([429, 504])('maps HTTP %i for caller recovery', async (status) => {
    vi.stubGlobal('fetch', async () => new Response(null, { status }));
    expect(await translatePageTextViaHostedAi('Hello', settings, options)).toMatchObject({
      code: status === 429 ? 'RATE_LIMITED' : 'TIMEOUT'
    });
  });

  it.each([5000, 12000])('enforces the %i ms response deadline', async (ms) => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const pending = new Promise((_resolve, reject) =>
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      );
      if (ms === 5000) return pending;
      return { ok: true, json: () => pending };
    });
    const response = translatePageTextViaHostedAi('Hello', settings, options);
    const settled = vi.fn();
    void response.then(settled);
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ code: 'TIMEOUT' }));
  });

  it('uses the same random installation marker for authorized page and caption requests, always with Lite', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ ok: true, translatedText: 'OK' })
    );
    vi.stubGlobal('fetch', fetchImpl);
    await translatePageTextViaHostedAi('Hello', settings, options);
    await translateCaptionViaHostedAi('Hello', settings);
    const ids = fetchImpl.mock.calls.map(([, init]) =>
      new Headers(init.headers).get('X-Duno-Install-Id')
    );
    expect(ids[0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(ids[1]).toEqual(ids[0]);
    for (const [, init] of fetchImpl.mock.calls)
      expect(JSON.parse(String(init.body)).model).toBe('gemini-3.1-flash-lite');
  });
});
