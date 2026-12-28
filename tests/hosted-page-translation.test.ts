import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelPageTranslationRequest,
  coordinatePageTranslation
} from '../src/background/page-translator-coordinator';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../src/shared/types';
import { handleWorkerRequest } from '../src/worker/index';

function makeSettings(overrides: Partial<ExtensionSettings> = {}): ExtensionSettings {
  return {
    ...DEFAULT_SETTINGS,
    geminiApiKey: '',
    geminiKeys: [],
    pageTranslationMode: 'ai_first',
    pageTranslationCacheEnabled: false,
    hostedAiBaseUrl: 'https://worker.example.test',
    pageHostedConsent: true,
    ...overrides
  };
}

describe('Hosted Side Panel page translation integration', () => {
  const originalFetch = globalThis.fetch;
  const originalChrome = globalThis.chrome;

  beforeEach(() => {
    vi.restoreAllMocks();
    globalThis.chrome = {} as typeof chrome;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.chrome = originalChrome;
  });

  it('translates a passage through the hosted Worker and fake Gemini upstream without a personal key', async () => {
    const upstreamFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ translatedText: 'Xin chào từ Duno' }) }]
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://worker.example.test')) {
        return handleWorkerRequest(
          new Request(url, init),
          { GEMINI_API_KEY: 'server-only-secret' },
          { fetchImpl: upstreamFetch as unknown as typeof fetch }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const result = await coordinatePageTranslation(
      {
        type: 'TRANSLATE_PAGE_TEXT',
        requestId: 'hosted-ok-1',
        text: 'Hello from Duno',
        sourceLanguage: 'en',
        targetLanguage: 'vi',
        mode: 'ai_first'
      },
      makeSettings()
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.translatedText).toBe('Xin chào từ Duno');
      expect(result.provider).toBe('gemini');
    }
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('does not inherit old pageOnlineConsent and blocks hosted calls when pageHostedConsent is not true or localOnly is active', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const legacyConsentResult = await coordinatePageTranslation(
      {
        type: 'TRANSLATE_PAGE_TEXT',
        requestId: 'hosted-legacy-consent',
        text: 'Hello world',
        sourceLanguage: 'en',
        targetLanguage: 'vi',
        mode: 'ai_first'
      },
      makeSettings({
        pageOnlineConsent: true,
        pageHostedConsent: undefined
      })
    );
    expect(legacyConsentResult.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    const localOnlyResult = await coordinatePageTranslation(
      {
        type: 'TRANSLATE_PAGE_TEXT',
        requestId: 'hosted-local-only',
        text: 'Hello world',
        sourceLanguage: 'en',
        targetLanguage: 'vi',
        mode: 'local_only'
      },
      makeSettings({
        pageTranslationMode: 'local_only',
        pageHostedConsent: true
      })
    );
    expect(localOnlyResult.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to authorized ordinary translation when hosted service is unavailable', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://worker.example.test')) {
        return handleWorkerRequest(
          new Request(url, init),
          { GEMINI_API_KEY: 'server-only-secret' },
          {
            fetchImpl: (async () => new Response('rate limited', { status: 429 })) as unknown as typeof fetch
          }
        );
      }
      if (url.includes('translate.googleapis.com')) {
        return new Response(JSON.stringify([[['Xin chào dự phòng', 'Hello fallback', null, null, 1]]]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const result = await coordinatePageTranslation(
      {
        type: 'TRANSLATE_PAGE_TEXT',
        requestId: 'hosted-fallback-1',
        text: 'Hello fallback',
        sourceLanguage: 'en',
        targetLanguage: 'vi',
        mode: 'ai_first'
      },
      makeSettings()
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.translatedText).toBe('Xin chào dự phòng');
      expect(result.provider).toBe('google');
    }
  });

  it('cancels an in-flight hosted translation request', async () => {
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }) as unknown as typeof fetch;

    const promise = coordinatePageTranslation(
      {
        type: 'TRANSLATE_PAGE_TEXT',
        requestId: 'hosted-cancel-1',
        text: 'Cancel me',
        sourceLanguage: 'en',
        targetLanguage: 'vi',
        mode: 'ai_first'
      },
      makeSettings()
    );

    cancelPageTranslationRequest('hosted-cancel-1');
    const result = await promise;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('CANCELLED');
    }
  });
});
