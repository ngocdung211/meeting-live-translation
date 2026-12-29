import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeMessage, TranscriptSegment, TranslationEngineMode } from '../src/shared/types';

const SETTINGS_KEY = 'mbt_settings_v1';
const meetingCode = 'abc-defg-hij';
const quota = () => Response.json(
  { error: { status: 'RESOURCE_EXHAUSTED', message: 'test quota' } },
  { status: 429, headers: { 'Retry-After': '120' } }
);
const googleResult = () => Response.json([[['Bản dịch Google.']]]);
const aiResult = () => Response.json({
  candidates: [{ content: { parts: [{ text: '{"translation":"Bản dịch AI."}' }] } }]
});

async function startWorker(provider: (route: string) => Response | Promise<Response>) {
  vi.resetModules();
  vi.useFakeTimers();
  const calls: string[] = [];
  const updates: TranscriptSegment[] = [];
  const storageListeners: Array<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void> = [];
  const storage: Record<string, unknown> = {
    [SETTINGS_KEY]: { captionOnlineConsent: true, translationMode: 'hybrid', geminiApiKey: 'test-key' },
    mbt_gemma4_clean_v10: true
  };
  let listener: (message: RuntimeMessage, sender: object, reply: (result: unknown) => void) => void;
  const write = async (fields: Record<string, unknown>) => {
    const changes: Record<string, chrome.storage.StorageChange> = {};
    for (const [key, value] of Object.entries(fields)) {
      changes[key] = { oldValue: storage[key], newValue: structuredClone(value) };
      storage[key] = structuredClone(value);
    }
    for (const fn of storageListeners) fn(changes, 'local');
  };
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string | string[]) => Object.fromEntries(
          [keys].flat().map(key => [key, structuredClone(storage[key])])
        ),
        set: write
      },
      onChanged: { addListener: (fn: typeof storageListeners[number]) => storageListeners.push(fn) }
    },
    sidePanel: { setPanelBehavior: async () => {} },
    tabs: { query: async () => [] },
    runtime: {
      onMessage: { addListener: (fn: typeof listener) => { listener = fn; } },
      sendMessage: async (message: RuntimeMessage) => {
        if (message.type === 'SEGMENT_TRANSLATED') updates.push(structuredClone(message.segment));
      }
    }
  });
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input);
    const route = url.hostname === 'translate.googleapis.com'
      ? 'google'
      : decodeURIComponent(url.pathname.split('/').at(-1) || '').split(':')[0];
    calls.push(route);
    return provider(route);
  }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await import('../src/background/index');
  const send = (message: RuntimeMessage) => new Promise(resolve => listener(message, {}, resolve));
  const submit = (id: string, sourceText: string, isFinal = true) => send({
    type: 'CAPTION_SEGMENT_UPSERT',
    segment: { id, sourceText, meetingCode, timestamp: Date.now(), speaker: 'Test', isFinal }
  });
  const latest = (id: string) => updates.filter(segment => segment.id === id).at(-1);
  const changeMode = async (mode: TranslationEngineMode) => {
    const { setTranslationMode } = await import('../src/shared/storage');
    await setTranslationMode(mode);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { calls, updates, submit, latest, changeMode, send };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Live translation recovery', () => {
  it('keeps the Google result and respects the default model’s Retry-After when it is cooling down', async () => {
    const worker = await startWorker(route => route === 'google' ? googleResult() : quota());
    await worker.submit('first', '第一句字幕。');
    expect(worker.latest('first')).toMatchObject({ status: 'done', engine: 'google_fast' });
    expect(worker.calls).toEqual(['google', 'gemini-3.1-flash-lite']);
    worker.calls.length = 0;
    await vi.advanceTimersByTimeAsync(46_000);
    await worker.submit('second', '第二句字幕。');
    expect(worker.latest('second')).toMatchObject({ status: 'done', engine: 'google_fast' });
    expect(worker.calls).toEqual(['google']);
    worker.calls.length = 0;
    await vi.advanceTimersByTimeAsync(75_000);
    await worker.submit('third', '第三句字幕。');
    expect(worker.calls).toEqual(['google', 'gemini-3.1-flash-lite']);
  });

  it('recovers earlier failed captions after changing the engine and never retries Google immediately in the same job', async () => {
    let googleAvailable = false;
    const worker = await startWorker(route => route === 'google' && googleAvailable ? googleResult() : quota());
    await worker.submit('a', '稍後可以重試這句。');
    expect(worker.latest('a')).toMatchObject({ status: 'error', translatedText: '' });
    expect(worker.calls.filter(call => call === 'google')).toHaveLength(1);
    googleAvailable = true;
    await vi.advanceTimersByTimeAsync(120_000);
    worker.calls.length = 0;
    await worker.changeMode('google_free');
    expect(worker.latest('a')).toMatchObject({ status: 'done', engine: 'google_fast' });
    expect(worker.calls).toEqual(['google']);
  });

  it('ignores an AI response from before the switch and never reads the AI cache in Google-only mode', async () => {
    let finishLate!: (response: Response) => void;
    let markLateStarted!: () => void;
    let holdAI = false;
    const lateStarted = new Promise<void>(resolve => { markLateStarted = resolve; });
    const lateResponse = new Promise<Response>(resolve => { finishLate = resolve; });
    const worker = await startWorker(route => {
      if (route === 'google') return googleResult();
      if (!holdAI) return aiResult();
      markLateStarted();
      return lateResponse;
    });
    const repeat = '這段曾用模型翻譯過。';
    await worker.submit('cached-ai', repeat);
    expect(worker.latest('cached-ai')?.engine).toBe('gemini');
    holdAI = true;
    const outstanding = worker.submit('late', '這句模型回來太晚。');
    await lateStarted;
    await worker.changeMode('google_free');
    finishLate(aiResult());
    await outstanding;
    expect(worker.latest('late')).toMatchObject({ status: 'done', engine: 'google_fast', translatedText: 'Bản dịch Google.' });
    worker.calls.length = 0;
    await worker.submit('repeat', repeat);
    expect(worker.calls).toEqual(['google']);
    expect(worker.latest('repeat')?.translatedText).toBe('Bản dịch Google.');
  });

  it('reuses a Google draft for the same final text and reports an empty provider response as an error', async () => {
    let empty = false;
    const worker = await startWorker(() => empty ? Response.json([]) : googleResult());
    await worker.changeMode('google_free');
    await worker.submit('draft', '這句先顯示草稿。', false);
    await vi.advanceTimersByTimeAsync(520);
    expect(worker.latest('draft')?.status).toBe('draft');
    await worker.submit('draft', '這句先顯示草稿。');
    expect(worker.latest('draft')?.status).toBe('done');
    expect(worker.calls).toEqual(['google']);
    empty = true;
    await worker.submit('empty', '這句沒有有效翻譯。');
    expect(worker.latest('empty')).toMatchObject({ status: 'error', translatedText: '' });
  });

  it('shares an in-flight Google request when the same draft becomes final', async () => {
    let complete!: (value: Response) => void;
    const delayedResult = new Promise<Response>(resolve => { complete = resolve; });
    const worker = await startWorker(() => delayedResult);
    await worker.changeMode('google_free');
    await worker.submit('overlap', '草稿和最終字幕是一樣的。', false);
    await vi.advanceTimersByTimeAsync(280);
    expect(worker.calls).toEqual(['google']);
    const final = worker.submit('overlap', '草稿和最終字幕是一樣的。');
    await vi.advanceTimersByTimeAsync(0);
    complete(googleResult());
    await final;
    expect(worker.latest('overlap')?.status).toBe('done');
    expect(worker.calls).toEqual(['google']);
  });

  it('can retry a failed translation without changing the selected engine', async () => {
    let available = false;
    const worker = await startWorker(() => available ? googleResult() : quota());
    await worker.changeMode('google_free');
    await worker.submit('retry', '網絡恢復之後再試。');
    expect(worker.latest('retry')?.status).toBe('error');
    available = true;
    await vi.advanceTimersByTimeAsync(119_999);
    await worker.send({ type: 'RETRY_TRANSLATION' });
    expect(worker.calls).toEqual(['google']);
    expect(worker.latest('retry')?.status).toBe('error');
    await vi.advanceTimersByTimeAsync(1);
    await worker.send({ type: 'RETRY_TRANSLATION' });
    expect(worker.calls).toEqual(['google', 'google']);
    expect(worker.latest('retry')).toMatchObject({ status: 'done', engine: 'google_fast' });
  });

  it('keeps translating over 200 unique captions while the default AI model is quota-limited', async () => {
    const worker = await startWorker(route => route === 'google' ? googleResult() : quota());
    for (let index = 0; index < 215; index += 1) {
      await worker.submit(String(index), `字幕編號 ${index}。`);
      expect(worker.latest(String(index))).toMatchObject({ status: 'done', engine: 'google_fast' });
    }
    expect(worker.calls.filter(route => route === 'google')).toHaveLength(215);
    expect(worker.calls.filter(route => route !== 'google')).toHaveLength(1);
  });

  it('uses new AI context for an identical caption spoken in a different passage', async () => {
    const worker = await startWorker(route => route === 'google' ? googleResult() : aiResult());
    await worker.submit('context-1', 'We were fishing by the lake.');
    await worker.submit('first-bass', 'It was a bass.');
    await worker.submit('context-2', 'We were talking about musical instruments.');
    worker.calls.length = 0;
    await worker.submit('second-bass', 'It was a bass.');
    expect(worker.calls).toContain('gemini-3.1-flash-lite');
  });

  it('triggers live language switch on sourceLang/targetLang storage updates and aborts stale requests', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    const SETTINGS_KEY_LOCAL = 'mbt_settings_v1';
    const updates: TranscriptSegment[] = [];
    const fetchEvents: Array<{ url: URL; signal?: AbortSignal | null }> = [];
    const storageListeners: Array<
      (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
    > = [];
    const storage: Record<string, unknown> = {
      [SETTINGS_KEY_LOCAL]: {
        captionOnlineConsent: true,
        translationMode: 'google_free',
        sourceLang: 'en',
        targetLang: 'vi',
        geminiApiKey: ''
      },
      mbt_gemma4_clean_v10: true
    };
    let listener: (message: RuntimeMessage, sender: object, reply: (result: unknown) => void) => void;
    const write = async (fields: Record<string, unknown>) => {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [key, value] of Object.entries(fields)) {
        changes[key] = { oldValue: structuredClone(storage[key]), newValue: structuredClone(value) };
        storage[key] = structuredClone(value);
      }
      for (const fn of storageListeners) fn(changes, 'local');
    };
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async (keys: string | string[]) =>
            Object.fromEntries([keys].flat().map((key) => [key, structuredClone(storage[key])])),
          set: write
        },
        onChanged: {
          addListener: (fn: (typeof storageListeners)[number]) => storageListeners.push(fn)
        }
      },
      sidePanel: { setPanelBehavior: async () => {} },
      tabs: { query: async () => [] },
      runtime: {
        onMessage: {
          addListener: (fn: typeof listener) => {
            listener = fn;
          }
        },
        sendMessage: async (message: RuntimeMessage) => {
          if (message.type === 'SEGMENT_TRANSLATED') updates.push(structuredClone(message.segment));
        }
      }
    });

    let resolveViInFlight!: (res: Response) => void;
    let markViStarted!: () => void;
    const viStarted = new Promise<void>((resolve) => {
      markViStarted = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init?: RequestInit) => {
        const url = new URL(input);
        fetchEvents.push({ url, signal: init?.signal });
        if (url.searchParams.get('tl') === 'vi' && url.searchParams.get('q') === 'Wait here.') {
          markViStarted();
          return new Promise<Response>((resolve) => {
            resolveViInFlight = resolve;
          });
        }
        return Promise.resolve(
          Response.json([[[`[${url.searchParams.get('tl')}] ${url.searchParams.get('q')}`]]])
        );
      })
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await import('../src/background/index');
    const send = (message: RuntimeMessage) =>
      new Promise((resolve) => listener(message, {}, resolve));
    const latest = (id: string) => updates.filter((s) => s.id === id).at(-1);

    await send({
      type: 'CAPTION_SEGMENT_UPSERT',
      segment: {
        id: 'done-seg',
        sourceText: 'Finished line.',
        meetingCode,
        timestamp: Date.now(),
        speaker: 'Host',
        isFinal: true
      }
    });
    expect(latest('done-seg')).toMatchObject({ status: 'done', translatedText: '[vi] Finished line.' });

    const inflight = send({
      type: 'CAPTION_SEGMENT_UPSERT',
      segment: {
        id: 'inflight-seg',
        sourceText: 'Wait here.',
        meetingCode,
        timestamp: Date.now(),
        speaker: 'Host',
        isFinal: true
      }
    });
    await viStarted;
    const viSignal = fetchEvents.at(-1)?.signal;

    await write({
      [SETTINGS_KEY_LOCAL]: {
        ...(storage[SETTINGS_KEY_LOCAL] as Record<string, unknown>),
        targetLang: 'zh-TW'
      }
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => {
      expect(latest('inflight-seg')).toMatchObject({
        status: 'done',
        translatedText: '[zh-TW] Wait here.'
      });
    });

    expect(viSignal?.aborted).toBe(true);
    resolveViInFlight(Response.json([[['[vi] STALE']]]));
    await inflight;

    expect(latest('done-seg')?.translatedText).toBe('[vi] Finished line.');
    expect(latest('inflight-seg')?.translatedText).toBe('[zh-TW] Wait here.');
  });

});
