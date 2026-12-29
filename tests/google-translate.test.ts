import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildGeminiGenerateUrl,
  buildGeminiRequestBody,
  buildGoogleMirrorUrl,
  buildGoogleTranslateUrl,
  detectGoogleSourceLang,
  extractGeminiCandidateText,
  extractGeminiErrorMessage,
  fetchGoogleMirrorText,
  fetchGoogleWordMeaningPrimary,
  GoogleHttpError,
  parseClients5GoogleResponse,
  parseGoogleTranslateResponse,
  translateWithGeminiHttp,
  translateWithGoogle,
  type HttpTransport
} from '../src/shared/google-translate';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Google Translate shared protocol & transport', () => {
  it('detects source language for zh/ja/auto preferences', () => {
    expect(detectGoogleSourceLang('台灣的半導體產業', 'auto')).toBe('zh-TW');
    expect(detectGoogleSourceLang('こんにちは世界', 'auto')).toBe('auto');
    expect(detectGoogleSourceLang('これは日本語です', 'zh-TW')).toBe('ja');
    expect(detectGoogleSourceLang('今天天氣不錯', 'zh-CN')).toBe('zh-CN');
    expect(detectGoogleSourceLang('Hello world', 'en')).toBe('en');
  });

  it('builds Google primary and mirror URLs and parses text, pinyin, and dictionary details', () => {
    const url = buildGoogleTranslateUrl('學習', 'vi', 'zh-TW', {
      includePinyin: true,
      includeDictionary: true
    });
    const parsedUrl = new URL(url);
    expect(parsedUrl.hostname).toBe('translate.googleapis.com');
    expect(parsedUrl.searchParams.get('client')).toBe('gtx');
    expect(parsedUrl.searchParams.get('sl')).toBe('zh-TW');
    expect(parsedUrl.searchParams.get('tl')).toBe('vi');
    expect(parsedUrl.searchParams.getAll('dt')).toEqual(['t', 'rm', 'bd']);
    expect(parsedUrl.searchParams.get('q')).toBe('學習');

    const mirrorUrl = buildGoogleMirrorUrl('學習', 'vi', 'zh-TW');
    const parsedMirror = new URL(mirrorUrl);
    expect(parsedMirror.hostname).toBe('clients5.google.com');
    expect(parsedMirror.searchParams.get('client')).toBe('dict-chrome-ex');

    expect(
      parseGoogleTranslateResponse(
        [
          [
            ['học ', '學', null, 'xué'],
            ['tập', '習', null, 'xí']
          ],
          [['verb', ['học', 'rèn luyện', 'tìm hiểu']]]
        ],
        { includePinyin: true }
      )
    ).toEqual({
      translatedText: 'học tập',
      pinyin: 'xué xí',
      details: ['verb: học, rèn luyện, tìm hiểu']
    });

    expect(parseClients5GoogleResponse(['Xin chào', ['thế giới']])).toBe('Xin chào thế giới');
    expect(parseClients5GoogleResponse(null)).toBe('');
  });

  it('falls back to clients5.google.com mirror via injectable HTTP transport and reports mirror usage', async () => {
    const calls: string[] = [];
    const transport: HttpTransport = vi.fn(async (opts) => {
      calls.push(new URL(opts.url).hostname);
      if (opts.url.includes('translate.googleapis.com')) {
        return { status: 503, text: 'Unavailable' };
      }
      return { status: 200, text: JSON.stringify(['Xin chào Đài Loan']) };
    });

    const result = await translateWithGoogle('台灣你好', {
      targetLang: 'vi',
      sourceLang: 'zh-TW',
      transport
    });

    expect(result).toEqual({
      translatedText: 'Xin chào Đài Loan',
      usedMirror: true
    });
    expect(calls).toEqual(['translate.googleapis.com', 'clients5.google.com']);
  });

  it.each([401, 403, 429])('does not repeat rejected text after HTTP %i', async status => {
    const transport = vi.fn(async () => ({ status, text: '' }));
    await expect(translateWithGoogle('晴天', { transport })).rejects.toMatchObject({ status });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('stops on an HTML interstitial even when its HTTP status is successful', async () => {
    const transport = vi.fn(async () => ({ status: 200, text: '<html>Consent required</html>' }));
    await expect(translateWithGoogle('晴天', { transport })).rejects.toThrow('Unexpected');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('respects a dated Retry-After from the secondary host across both hosts', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
      const transport = vi.fn()
        .mockResolvedValueOnce({ status: 503, text: '' })
        .mockResolvedValueOnce({ status: 429, text: '', headers: new Headers({
          'Retry-After': 'Tue, 29 Dec 2026 00:01:00 GMT'
        }) });
      await expect(translateWithGoogle('晴天', { transport })).rejects.toMatchObject({ status: 429 });
      vi.advanceTimersByTime(59000);
      await expect(translateWithGoogle('晴天', { transport })).rejects.toMatchObject({ status: 429 });
      expect(transport).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not hit mirror fallback when externally aborted or fallbackToMirror is false', async () => {
    const ac = new AbortController();
    const transport: HttpTransport = vi.fn(async () => {
      ac.abort(new Error('cancelled'));
      throw new DOMException('Aborted', 'AbortError');
    });

    await expect(
      translateWithGoogle('台灣你好', { signal: ac.signal, transport })
    ).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(1);

    const noMirrorTransport: HttpTransport = vi.fn(async () => ({ status: 500, text: 'boom' }));
    await expect(
      translateWithGoogle('台灣你好', { fallbackToMirror: false, transport: noMirrorTransport })
    ).rejects.toThrow(/500/);
    expect(noMirrorTransport).toHaveBeenCalledTimes(1);
  });

  it('throws GoogleHttpError with Retry-After header from fetchGoogleWordMeaningPrimary and blocks the mirror during cooldown', async () => {
    const transport: HttpTransport = vi.fn(async (opts) => {
      if (opts.url.includes('translate.googleapis.com')) {
        return {
          status: 429,
          text: '',
          headers: { get: (name: string) => (name.toLowerCase() === 'retry-after' ? '60' : null) }
        };
      }
      return { status: 200, text: JSON.stringify(['đọc sách']) };
    });

    await expect(
      fetchGoogleWordMeaningPrimary('讀書', { targetLang: 'vi', transport })
    ).rejects.toEqual(expect.objectContaining<Partial<GoogleHttpError>>({
      status: 429,
      retryAfter: '60'
    }));

    await expect(
      fetchGoogleMirrorText('讀書', { targetLang: 'vi', sourceLang: 'zh-TW', transport })
    ).rejects.toMatchObject({ status: 429 });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('default fetch transport supplies AbortSignal and enforces timeoutMs', async () => {
    vi.useFakeTimers();
    let receivedSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      receivedSignal = init?.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        receivedSignal?.addEventListener('abort', () => {
          reject(receivedSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
        });
      });
    }));

    const assertion = expect(
      translateWithGoogle('台灣', { timeoutMs: 50, fallbackToMirror: false })
    ).rejects.toThrow(/timeout/i);
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
    expect(receivedSignal).toBeInstanceOf(AbortSignal);
    expect(receivedSignal?.aborted).toBe(true);
  });
});

describe('Gemini shared protocol helpers & transport', () => {
  it('builds URLs and bodies, filters thought parts, and parses API error messages', () => {
    expect(buildGeminiGenerateUrl('gemini-3.1-flash-lite')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent'
    );
    expect(buildGeminiGenerateUrl('gemini-3.1-flash-lite', { stream: true })).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:streamGenerateContent?alt=sse'
    );

    const body = buildGeminiRequestBody({
      systemInstruction: 'Translate carefully',
      userPrompt: '你好',
      temperature: 0.2,
      jsonMimeType: true,
      thinkingBudgetZero: true
    });
    expect(body).toEqual({
      systemInstruction: { parts: [{ text: 'Translate carefully' }] },
      contents: [{ role: 'user', parts: [{ text: '你好' }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
        thinkingConfig: { thinkingBudget: 0 }
      }
    });

    const inlineBody = buildGeminiRequestBody({
      systemInstruction: 'Sys',
      userPrompt: 'User',
      inlineSystemInstruction: true
    });
    expect(inlineBody.systemInstruction).toBeUndefined();
    expect((inlineBody.contents as Array<{ parts: Array<{ text: string }> }>)[0].parts[0].text).toBe(
      'Sys\n\n---\n\nUser'
    );

    expect(
      extractGeminiCandidateText({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'hidden' },
                { text: 'Xin ' },
                { text: 'chào' }
              ]
            }
          }
        ]
      })
    ).toBe('Xin chào');

    expect(
      extractGeminiErrorMessage(JSON.stringify({ error: { message: 'Quota exceeded' } }), 429)
    ).toBe('Quota exceeded');
    expect(extractGeminiErrorMessage('not json', 503)).toBe('HTTP 503');
  });

  it('translates via Gemini behind an injectable HTTP transport using x-goog-api-key header', async () => {
    const transport: HttpTransport = vi.fn(async (opts) => {
      expect(opts.method).toBe('POST');
      expect(opts.url).not.toContain('secret-key');
      expect(opts.headers?.['x-goog-api-key']).toBe('secret-key');
      return {
        status: 200,
        text: JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'reasoning' },
                  { text: 'Xin chào thế giới' }
                ]
              }
            }
          ]
        })
      };
    });

    const translated = await translateWithGeminiHttp({
      text: '你好世界',
      apiKey: 'secret-key',
      model: 'gemini-3.1-flash-lite',
      targetLang: 'vi',
      transport
    });
    expect(translated).toBe('Xin chào thế giới');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('sends full target language prompt names instead of raw codes in translateWithGeminiHttp', async () => {
    const prompts: string[] = [];
    const transport: HttpTransport = vi.fn(async (opts) => {
      const body = JSON.parse(opts.body || '{}') as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      prompts.push(body.contents?.[0]?.parts?.[0]?.text ?? '');
      return {
        status: 200,
        text: JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Translated' }] } }]
        })
      };
    });

    await translateWithGeminiHttp({
      text: 'Hello',
      apiKey: 'secret-key',
      model: 'gemini-2.5-flash',
      targetLang: 'zh-TW',
      transport
    });
    await translateWithGeminiHttp({
      text: 'Hello',
      apiKey: 'secret-key',
      model: 'gemini-2.5-flash',
      targetLang: 'zh-CN',
      transport
    });

    expect(prompts[0]).toContain('Traditional Chinese');
    expect(prompts[0]).not.toContain('into natural zh-TW');
    expect(prompts[1]).toContain('Simplified Chinese');
    expect(prompts[1]).not.toContain('into natural zh-CN');
  });
});
