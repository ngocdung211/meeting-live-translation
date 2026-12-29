import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LiveSessionEngine,
  type LiveSessionStorageAdapter,
  type LiveSessionTranslatorAdapter
} from '../src/background/live-session-engine';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type MeetingSession,
  type RuntimeMessage,
  type TranscriptSegment
} from '../src/shared/types';
import type { TranslationResult } from '../src/background/gemini';

function createHarness(options: {
  settings?: Partial<ExtensionSettings>;
  storedSession?: MeetingSession | null;
  archive?: MeetingSession[];
  google?: LiveSessionTranslatorAdapter['translateGoogle'];
  gemini?: LiveSessionTranslatorAdapter['translateGemini'];
  summary?: LiveSessionTranslatorAdapter['generateSummary'];
  now?: () => number;
} = {}) {
  let storedSession: MeetingSession | null = options.storedSession
    ? structuredClone(options.storedSession)
    : null;
  let archive: MeetingSession[] = options.archive ? structuredClone(options.archive) : [];
  let settings: ExtensionSettings = {
    ...DEFAULT_SETTINGS,
    captionOnlineConsent: true,
    translationMode: 'hybrid',
    geminiApiKey: 'test-key',
    ...options.settings
  };
  const broadcasts: RuntimeMessage[] = [];
  const savedSessions: MeetingSession[] = [];
  const currentTime = options.now ?? (() => Date.now());

  const storage: LiveSessionStorageAdapter = {
    getStoredSession: vi.fn(async () => (storedSession ? structuredClone(storedSession) : null)),
    saveArchivedSummary: vi.fn(async (id, summary) => {
      const session = archive.find(item => item.id === id);
      if (!session) throw new Error('Session unavailable.');
      session.aiSummary = summary;
      return structuredClone(session);
    }),
    saveStoredSession: vi.fn(async (session) => {
      savedSessions.push(structuredClone(session));
      storedSession = structuredClone(session);
      const idx = archive.findIndex((s) => s.id === session.id);
      if (idx >= 0) archive[idx] = structuredClone(session);
      else if (session.segments.length > 0) archive.unshift(structuredClone(session));
    }),
    getSessionArchive: vi.fn(async () => structuredClone(archive)),
    removeArchivedSession: vi.fn(async (sessionId) => {
      archive = archive.filter((s) => s.id !== sessionId);
      return structuredClone(archive);
    }),
    renameStoredSession: vi.fn(async (sessionId, title) => {
      let active: MeetingSession | null = null;
      if (storedSession && storedSession.id === sessionId) {
        storedSession = { ...storedSession, title };
        active = structuredClone(storedSession);
      }
      archive = archive.map((s) => (s.id === sessionId ? { ...s, title } : s));
      return { active, archive: structuredClone(archive) };
    }),
    generateDefaultSessionTitle: vi.fn((ts, list) => `Session #${list.length + 1} (${ts})`),
    getSettings: vi.fn(async () => structuredClone(settings))
  };

  const translator: LiveSessionTranslatorAdapter = {
    translateGoogle: vi.fn(
      options.google ??
        (async (text) => ({
          translatedText: `G:${text}`,
          engine: 'google_fast' as const
        }))
    ),
    translateGemini: vi.fn(
      options.gemini ??
        (async (text) => ({
          translatedText: `AI:${text}`,
          engine: 'gemini' as const
        }))
    ),
    generateSummary: vi.fn(options.summary ?? (async () => '## Summary'))
  };

  const engine = new LiveSessionEngine({
    storage,
    translator,
    broadcast: async (msg) => {
      broadcasts.push(structuredClone(msg));
    },
    now: currentTime
  });

  const segmentUpdates = (id?: string): TranscriptSegment[] =>
    broadcasts
      .filter(
        (m): m is Extract<RuntimeMessage, { type: 'SEGMENT_TRANSLATED' }> =>
          m.type === 'SEGMENT_TRANSLATED' && (id === undefined || m.segment.id === id)
      )
      .map((m) => m.segment);

  const latestSegment = (id: string) => segmentUpdates(id).at(-1);

  return {
    engine,
    storage,
    translator,
    broadcasts,
    savedSessions,
    segmentUpdates,
    latestSegment,
    setSettings(patch: Partial<ExtensionSettings>) {
      settings = { ...settings, ...patch };
    }
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('LiveSessionEngine', () => {
  it('creates a session lazily, keeps it across non-room URLs, and archives/switches on real room codes', async () => {
    let clock = 1_700_000_000_000;
    const recentRoom: MeetingSession = {
      id: 'recent-1',
      meetingCode: 'xyz-abcd-efg',
      title: 'Recent Room',
      startedAt: clock - 3600_000,
      updatedAt: clock - 1000,
      segments: [
        {
          id: 'old-seg',
          meetingCode: 'xyz-abcd-efg',
          speaker: 'A',
          sourceText: '你好世界',
          translatedText: 'Xin chào',
          isFinal: true,
          status: 'done',
          timestamp: clock - 1000
        }
      ]
    };
    const h = createHarness({ archive: [recentRoom], now: () => clock });

    const first = await h.engine.ensureSession('abc-defg-hij');
    expect(first.meetingCode).toBe('abc-defg-hij');

    await h.engine.upsertSegment({
      id: 's1',
      meetingCode: 'abc-defg-hij',
      speaker: 'Speaker',
      sourceText: '大家早安',
      isFinal: true,
      timestamp: clock
    });

    // Navigating to a non-room path must preserve the active session and its segments.
    const same = await h.engine.ensureSession('landing');
    expect(same.id).toBe(first.id);
    expect(same.segments).toHaveLength(1);

    // Switching to a recently active real room restores it from archive.
    clock += 10_000;
    const restored = await h.engine.ensureSession('xyz-abcd-efg');
    expect(restored.id).toBe('recent-1');
    expect(restored.segments).toHaveLength(1);

    // Switching to a brand-new real room creates a fresh session.
    clock += 10_000;
    const brandNew = await h.engine.ensureSession('teams-meeting-99');
    expect(brandNew.meetingCode).toBe('teams-meeting-99');
    expect(brandNew.segments).toHaveLength(0);
  });

  it('debounces drafts by engine mode and shares an in-flight Google request when finalized', async () => {
    vi.useFakeTimers();
    let resolveGoogle!: (res: TranslationResult) => void;
    const googlePromise = new Promise<TranslationResult>((resolve) => {
      resolveGoogle = resolve;
    });
    const h = createHarness({
      settings: { translationMode: 'google_free' },
      google: () => googlePromise
    });

    // Single-character drafts are skipped.
    await h.engine.upsertSegment({
      id: 'tiny',
      meetingCode: 'abc-defg-hij',
      speaker: 'A',
      sourceText: '你',
      isFinal: false,
      timestamp: Date.now()
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(h.translator.translateGoogle).not.toHaveBeenCalled();

    // Draft triggers after 280ms in google_free mode.
    await h.engine.upsertSegment({
      id: 'overlap',
      meetingCode: 'abc-defg-hij',
      speaker: 'A',
      sourceText: '草稿與最終字幕相同',
      isFinal: false,
      timestamp: Date.now()
    });
    await vi.advanceTimersByTimeAsync(279);
    expect(h.translator.translateGoogle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.translator.translateGoogle).toHaveBeenCalledTimes(1);

    // Finalizing the same text reuses the in-flight Google promise.
    const finalize = h.engine.upsertSegment({
      id: 'overlap',
      meetingCode: 'abc-defg-hij',
      speaker: 'A',
      sourceText: '草稿與最終字幕相同',
      isFinal: true,
      timestamp: Date.now()
    });
    await vi.advanceTimersByTimeAsync(0);
    resolveGoogle({ translatedText: 'Bản dịch dùng chung', engine: 'google_fast' });
    await finalize;

    expect(h.translator.translateGoogle).toHaveBeenCalledTimes(1);
    expect(h.latestSegment('overlap')).toMatchObject({
      status: 'done',
      engine: 'google_fast',
      translatedText: 'Bản dịch dùng chung'
    });
  });

  it('performs Google-to-Gemini hybrid refinement, caches final AI results, and keeps Google on AI failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let failAI = false;
    const h = createHarness({
      gemini: async (text) => {
        if (failAI) throw new Error('quota');
        return { translatedText: `AI:${text}`, engine: 'gemini' };
      }
    });

    await h.engine.upsertSegment({
      id: 'h1',
      meetingCode: 'abc-defg-hij',
      speaker: 'Alice',
      sourceText: '今天討論上線時程',
      isFinal: true,
      timestamp: Date.now()
    });

    const statuses = h.segmentUpdates('h1').map((s) => s.status);
    expect(statuses).toEqual(['pending', 'translating', 'done']);
    expect(h.latestSegment('h1')).toMatchObject({
      status: 'done',
      engine: 'gemini',
      translatedText: 'AI:今天討論上線時程'
    });

    // When AI fails on a new segment, Google result is retained as done.
    failAI = true;
    await h.engine.upsertSegment({
      id: 'h2',
      meetingCode: 'abc-defg-hij',
      speaker: 'Bob',
      sourceText: '測試結果穩定',
      isFinal: true,
      timestamp: Date.now()
    });
    expect(h.latestSegment('h2')).toMatchObject({
      status: 'done',
      engine: 'google_fast',
      translatedText: 'G:測試結果穩定'
    });
  });

  it('ignores stale AI responses after mode switch, bypasses AI cache in google_free, and recovers failed segments', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let googleReady = false;
    let resolveLateAI!: (res: TranslationResult) => void;
    let markLateStarted!: () => void;
    const lateStarted = new Promise<void>((resolve) => {
      markLateStarted = resolve;
    });
    const lateAI = new Promise<TranslationResult>((resolve) => {
      resolveLateAI = resolve;
    });
    let holdAI = false;

    const h = createHarness({
      google: async (text) => {
        if (!googleReady) throw new Error('offline');
        return { translatedText: `G:${text}`, engine: 'google_fast' };
      },
      gemini: async (text) => {
        if (!googleReady) throw new Error('offline');
        if (!holdAI) return { translatedText: `AI:${text}`, engine: 'gemini' };
        markLateStarted();
        return lateAI;
      }
    });

    // Initial failure while offline.
    await h.engine.upsertSegment({
      id: 'failed-1',
      meetingCode: 'abc-defg-hij',
      speaker: 'A',
      sourceText: '離線時失敗的字幕',
      isFinal: true,
      timestamp: Date.now()
    });
    expect(h.latestSegment('failed-1')?.status).toBe('error');

    // Bring providers online and cache an AI result.
    googleReady = true;
    await h.engine.upsertSegment({
      id: 'cached',
      meetingCode: 'abc-defg-hij',
      speaker: 'A',
      sourceText: '已快取的AI句子',
      isFinal: true,
      timestamp: Date.now()
    });
    expect(h.latestSegment('cached')?.engine).toBe('gemini');

    // Start an in-flight AI refinement, then switch to google_free before it resolves.
    holdAI = true;
    const pending = h.engine.upsertSegment({
      id: 'late',
      meetingCode: 'abc-defg-hij',
      speaker: 'A',
      sourceText: '模型回來太慢',
      isFinal: true,
      timestamp: Date.now()
    });
    await lateStarted;

    h.engine.handleTranslationModeChanged('google_free');
    await Promise.resolve();
    await vi.waitFor(() => {
      expect(h.latestSegment('failed-1')).toMatchObject({ status: 'done', engine: 'google_fast' });
      expect(h.latestSegment('late')).toMatchObject({ status: 'done', engine: 'google_fast' });
    });

    // Resolving the stale AI promise must NOT overwrite the google_free result.
    resolveLateAI({ translatedText: 'STALE AI', engine: 'gemini' });
    await pending;
    expect(h.latestSegment('late')).toMatchObject({
      status: 'done',
      engine: 'google_fast',
      translatedText: 'G:模型回來太慢'
    });

    // Re-translating the previously AI-cached text in google_free must not return AI cache.
    await h.engine.upsertSegment({
      id: 'repeat',
      meetingCode: 'abc-defg-hij',
      speaker: 'A',
      sourceText: '已快取的AI句子',
      isFinal: true,
      timestamp: Date.now()
    });
    expect(h.latestSegment('repeat')).toMatchObject({
      status: 'done',
      engine: 'google_fast',
      translatedText: 'G:已快取的AI句子'
    });
  });

  it('preserves live segment references on rename, rejects empty titles, and clears cache/timers on clearSession', async () => {
    vi.useFakeTimers();
    let resolveAI!: (res: TranslationResult) => void;
    let markStarted!: () => void;
    const aiStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const h = createHarness({
      gemini: async () => {
        markStarted();
        return new Promise<TranslationResult>((resolve) => {
          resolveAI = resolve;
        });
      }
    });

    const session = await h.engine.ensureSession('abc-defg-hij');
    const badRename = await h.engine.renameSession(session.id, '   ');
    expect(badRename).toEqual({ ok: false, error: 'Tên phiên họp không được để trống' });

    const inFlight = h.engine.upsertSegment({
      id: 'live-1',
      meetingCode: 'abc-defg-hij',
      speaker: 'A',
      sourceText: '正在翻譯中',
      isFinal: true,
      timestamp: Date.now()
    });
    await aiStarted;

    // Renaming while translation is in flight keeps the live segment object alive.
    const renamed = await h.engine.renameSession(session.id, 'Quarterly Sync');
    expect(renamed.ok).toBe(true);
    if (renamed.ok) expect(renamed.session?.title).toBe('Quarterly Sync');

    resolveAI({ translatedText: 'AI refined after rename', engine: 'gemini' });
    await inFlight;
    expect(h.latestSegment('live-1')).toMatchObject({
      status: 'done',
      engine: 'gemini',
      translatedText: 'AI refined after rename'
    });

    // Queue a pending draft timer, then clear the session; the stale timer must not call Google.
    vi.mocked(h.translator.translateGoogle).mockClear();
    await h.engine.upsertSegment({
      id: 'pending-draft',
      meetingCode: 'abc-defg-hij',
      speaker: 'A',
      sourceText: '這句還沒開始翻譯',
      isFinal: false,
      timestamp: Date.now()
    });
    const cleared = await h.engine.clearSession();
    expect(cleared.segments).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.translator.translateGoogle).not.toHaveBeenCalled();
  });

  it('generates summaries for archived sessions and populates standalone demo captions', async () => {
    const archived: MeetingSession = {
      id: 'arch-1',
      meetingCode: 'old-meet-123',
      title: 'Archived',
      startedAt: 1000,
      updatedAt: 2000,
      segments: [
        {
          id: 'a1',
          meetingCode: 'old-meet-123',
          speaker: 'A',
          sourceText: '舊會議內容',
          translatedText: 'Nội dung cũ',
          isFinal: true,
          status: 'done',
          timestamp: 1500
        }
      ]
    };
    const h = createHarness({ archive: [archived], summary: async () => 'Tóm tắt họp' });

    const { summary, session } = await h.engine.generateSummary({ confirmed: true, sessionId: 'arch-1' });
    expect(summary).toBe('Tóm tắt họp');
    expect(session.aiSummary).toBe('Tóm tắt họp');
    expect(h.broadcasts.some(m => m.type === 'SESSION_UPDATED' && m.session.id === 'arch-1')).toBe(false);
    expect((await h.storage.getStoredSession())?.id).not.toBe('arch-1');
    expect((await h.engine.getArchive())[0].aiSummary).toBe(summary);

    await h.engine.runStandaloneDemo();
    const state = await h.engine.getSessionState();
    expect(state.session.segments).toHaveLength(3);
  });

  it('keeps the new room active when a summary finishes after switching rooms', async () => {
    const h = createHarness({
      summary: async () => {
        await h.engine.ensureSession('xyz-abcd-efg');
        return 'First room summary';
      }
    });
    await h.engine.upsertSegment({
      id: 'first', meetingCode: 'abc-defg-hij', speaker: 'Host',
      sourceText: 'First room', isFinal: true, timestamp: 1000
    });
    const { session } = await h.engine.generateSummary({ confirmed: true });
    expect(session.meetingCode).toBe('abc-defg-hij');
    expect(session.aiSummary).toBe('First room summary');
    expect((await h.storage.getStoredSession())?.meetingCode).toBe('xyz-abcd-efg');
  });

  it('aborts in-flight requests and draft timers on handleLanguageChanged, retries unfinished segments, and preserves done segments', async () => {
    vi.useFakeTimers();
    const signals: Array<AbortSignal | undefined> = [];
    let resolveStale!: (res: TranslationResult) => void;
    let markInFlightStarted!: () => void;
    const inFlightStarted = new Promise<void>((resolve) => {
      markInFlightStarted = resolve;
    });
    let failFirstError = true;

    const h = createHarness({
      settings: { sourceLang: 'en', targetLang: 'vi', translationMode: 'google_free' },
      google: async (text, targetLang, _showPinyin, sourceLang, signal) => {
        signals.push(signal);
        if (text === 'Error segment' && failFirstError) {
          throw new Error('offline');
        }
        if (text === 'In-flight segment' && targetLang === 'vi') {
          markInFlightStarted();
          return new Promise<TranslationResult>((resolve) => {
            resolveStale = resolve;
          });
        }
        return {
          translatedText: `[${sourceLang}->${targetLang}] ${text}`,
          engine: 'google_fast'
        };
      }
    });

    // 1. Finalized segment (must remain untouched after language switch)
    await h.engine.upsertSegment({
      id: 'done-1',
      meetingCode: 'abc-defg-hij',
      speaker: 'Alice',
      sourceText: 'Already finalized',
      isFinal: true,
      timestamp: Date.now()
    });
    expect(h.latestSegment('done-1')).toMatchObject({
      status: 'done',
      translatedText: '[en->vi] Already finalized'
    });

    // 2. Failed segment (must retry with new pair)
    await h.engine.upsertSegment({
      id: 'err-1',
      meetingCode: 'abc-defg-hij',
      speaker: 'Alice',
      sourceText: 'Error segment',
      isFinal: true,
      timestamp: Date.now()
    });
    expect(h.latestSegment('err-1')?.status).toBe('error');

    // 3. Pending draft sitting on debounce timer (must cancel old timer and translate in new pair)
    await h.engine.upsertSegment({
      id: 'draft-1',
      meetingCode: 'abc-defg-hij',
      speaker: 'Alice',
      sourceText: 'Pending draft sentence',
      isFinal: false,
      timestamp: Date.now()
    });

    // 4. In-flight final segment (old signal must abort and stale response must be ignored)
    const inflightPromise = h.engine.upsertSegment({
      id: 'inflight-1',
      meetingCode: 'abc-defg-hij',
      speaker: 'Alice',
      sourceText: 'In-flight segment',
      isFinal: true,
      timestamp: Date.now()
    });
    await inFlightStarted;
    const staleSignal = signals.at(-1);

    // Switch Translation Pair mid-session
    failFirstError = false;
    h.setSettings({ sourceLang: 'en', targetLang: 'zh-TW' });
    vi.mocked(h.translator.translateGoogle).mockClear();
    h.engine.handleLanguageChanged();

    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => {
      expect(h.latestSegment('err-1')).toMatchObject({
        status: 'done',
        translatedText: '[en->zh-TW] Error segment'
      });
      expect(h.latestSegment('draft-1')).toMatchObject({
        status: 'draft',
        translatedText: '[en->zh-TW] Pending draft sentence'
      });
      expect(h.latestSegment('inflight-1')).toMatchObject({
        status: 'done',
        translatedText: '[en->zh-TW] In-flight segment'
      });
    });

    expect(staleSignal?.aborted).toBe(true);

    // Resolving the stale pre-switch response must not overwrite the new zh-TW translation.
    resolveStale({ translatedText: 'STALE VI', engine: 'google_fast' });
    await inflightPromise;
    await vi.advanceTimersByTimeAsync(600);

    // Done segment was never re-translated.
    expect(h.latestSegment('done-1')).toMatchObject({
      status: 'done',
      translatedText: '[en->vi] Already finalized'
    });
    expect(
      vi.mocked(h.translator.translateGoogle).mock.calls.some(([text]) => text === 'Already finalized')
    ).toBe(false);
    expect(h.latestSegment('inflight-1')?.translatedText).toBe('[en->zh-TW] In-flight segment');
  });

  it('localizes rename validation errors and standalone demo speakers, and replaces English auto titles', async () => {
    const hEn = createHarness({
      settings: { uiLocale: 'en', translationMode: 'google_free' },
      storedSession: {
        id: 'meet-session-1',
        meetingCode: 'meet-session',
        title: 'Meeting meet-session',
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        segments: []
      }
    });

    const renamedRoom = await hEn.engine.ensureSession('abc-defg-hij');
    expect(renamedRoom.title).toContain('Session #');

    const badRenameEn = await hEn.engine.renameSession('meet-session-1', '   ');
    expect(badRenameEn).toEqual({ ok: false, error: 'Session title cannot be empty' });

    await hEn.engine.runStandaloneDemo();
    const demoSpeakersEn = hEn.broadcasts
      .filter((m): m is Extract<RuntimeMessage, { type: 'SEGMENT_TRANSLATED' }> => m.type === 'SEGMENT_TRANSLATED')
      .map((m) => m.segment.speaker);
    expect(demoSpeakersEn).toContain('Director Chen (陳總監)');
    expect(demoSpeakersEn).toContain('Engineer Lin (林工程師)');
    expect(demoSpeakersEn).toContain('You');

    const hVi = createHarness({ settings: { uiLocale: 'vi', translationMode: 'google_free' } });
    const badRenameVi = await hVi.engine.renameSession('x', '');
    expect(badRenameVi).toEqual({ ok: false, error: 'Tên phiên họp không được để trống' });

    await hVi.engine.runStandaloneDemo();
    const demoSpeakersVi = hVi.broadcasts
      .filter((m): m is Extract<RuntimeMessage, { type: 'SEGMENT_TRANSLATED' }> => m.type === 'SEGMENT_TRANSLATED')
      .map((m) => m.segment.speaker);
    expect(demoSpeakersVi).toContain('陳總監 (Giám đốc Trần)');
    expect(demoSpeakersVi).toContain('Bạn');
  });

  it('uses hosted AI enhancement without geminiApiKey with caption consent, and falls back to Google on failure', async () => {
    let failGemini = false;
    const { engine, translator, segmentUpdates } = createHarness({
      settings: {
        translationMode: 'hybrid',
        geminiApiKey: '',
        hostedAiBaseUrl: 'https://worker.example.test',
        pageOnlineConsent: true
      },
      gemini: async (text) => {
        if (failGemini) throw new Error('429 Too Many Requests');
        return { translatedText: `HostedAI:${text}`, engine: 'gemini' as const };
      }
    });

    await engine.upsertSegment({
      id: 'seg-hosted-1',
      meetingCode: 'meet-hosted',
      speaker: 'Alice',
      sourceText: 'Hello team',
      isFinal: true,
      timestamp: 1000
    });

    expect(translator.translateGemini).toHaveBeenCalledTimes(1);
    expect(segmentUpdates('seg-hosted-1').at(-1)).toMatchObject({
      translatedText: 'HostedAI:Hello team',
      engine: 'gemini',
      status: 'done'
    });

    failGemini = true;
    await engine.upsertSegment({
      id: 'seg-hosted-2',
      meetingCode: 'meet-hosted',
      speaker: 'Bob',
      sourceText: 'Fallback test',
      isFinal: true,
      timestamp: 2000
    });

    expect(translator.translateGemini).toHaveBeenCalledTimes(2);
    expect(segmentUpdates('seg-hosted-2').at(-1)).toMatchObject({
      translatedText: 'G:Fallback test',
      engine: 'google_fast',
      status: 'done'
    });
  });

  it.each<Partial<ExtensionSettings>>([
    { captionOnlineConsent: undefined, pageOnlineConsent: true },
    { captionOnlineConsent: false },
    { pageTranslationMode: 'local_only' },
    { localOnlySites: ['google.com'] },
    { siteBlacklist: ['meet.google.com'] }
  ])('keeps restricted captions local, including retries, under %o', async settings => {
    const h = createHarness({ settings: { hostedAiBaseUrl: 'https://worker.example.test', ...settings } });
    await h.engine.upsertSegment({
      id: 'restricted', meetingCode: 'abc-defg-hij', sourceHost: 'meet.google.com',
      speaker: 'Host', sourceText: 'Synthetic example', isFinal: true, timestamp: 1000
    });
    expect(h.latestSegment('restricted')).toMatchObject({ status: 'local', translatedText: '' });
    await expect(h.engine.generateSummary({})).rejects.toThrow(/consent/i);
    if (settings.pageTranslationMode || settings.localOnlySites || settings.siteBlacklist) {
      await expect(h.engine.generateSummary({ confirmed: true })).rejects.toThrow(/local/i);
    }
    h.setSettings({ captionOnlineConsent: true, pageTranslationMode: 'auto_local', localOnlySites: [], siteBlacklist: [] });
    await h.engine.retryUntranslatedSegments();
    expect(h.translator.translateGoogle).not.toHaveBeenCalled();
    expect(h.translator.translateGemini).not.toHaveBeenCalled();
    expect(h.translator.generateSummary).not.toHaveBeenCalled();
  });

  it.each([true, false])('never replays a local draft after consent resumes (initial consent %s)', async allowed => {
    const h = createHarness({ settings: { captionOnlineConsent: allowed } });
    const draft = {
      id: 'draft', meetingCode: 'abc-defg-hij', sourceHost: 'meet.google.com',
      speaker: 'Host', sourceText: 'Synthetic draft', isFinal: false, timestamp: 1000
    };
    await h.engine.upsertSegment(draft);
    h.setSettings({ captionOnlineConsent: false });
    h.engine.handlePrivacyChanged();
    h.setSettings({ captionOnlineConsent: true });
    await h.engine.retryUntranslatedSegments();
    await h.engine.upsertSegment({ ...draft, isFinal: true });
    expect(h.translator.translateGoogle).not.toHaveBeenCalled();
    expect(h.translator.translateGemini).not.toHaveBeenCalled();
    expect(h.latestSegment('draft')).toMatchObject({ status: 'local', isFinal: true });
  });

  it('preserves existing session when generateSummary fails and aborts in-flight hosted AI on revocation', async () => {
    let abortedSignal: AbortSignal | undefined;
    let resolveGemini: ((val: TranslationResult) => void) | undefined;

    const h = createHarness({
      settings: {
        translationMode: 'hybrid',
        geminiApiKey: '',
        hostedAiBaseUrl: 'https://worker.example.test',
        pageOnlineConsent: true
      },
      gemini: (_text, _speaker, _ctx, _s, signal) => {
        abortedSignal = signal;
        return new Promise<TranslationResult>((resolve) => {
          resolveGemini = resolve;
        });
      },
      summary: async () => {
        throw new Error('503 Service Unavailable');
      }
    });

    const pending = h.engine.upsertSegment({
      id: 'seg-revoke',
      meetingCode: 'meet-revoke',
      speaker: 'Alice',
      sourceText: 'In flight',
      isFinal: true,
      timestamp: 1000
    });

    await vi.waitFor(() => {
      expect(h.translator.translateGemini).toHaveBeenCalledTimes(1);
    });

    h.engine.handleLanguageChanged();
    expect(abortedSignal?.aborted).toBe(true);
    resolveGemini?.({ translatedText: 'Late', engine: 'gemini' });
    await pending;

    await expect(h.engine.generateSummary({ confirmed: true, meetingCode: 'meet-revoke' })).rejects.toThrow('503 Service Unavailable');
    const state = await h.engine.getSessionState('meet-revoke');
    expect(state.session?.segments.length).toBe(1);
    expect(state.session?.aiSummary).toBeUndefined();
  });
});


