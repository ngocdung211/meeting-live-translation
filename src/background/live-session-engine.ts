import { normalizeSessionCode } from '../shared/caption-platforms';
import { normalizeForMatch } from '../shared/segmenter';
import type {
  ExtensionSettings,
  MeetingSession,
  RuntimeMessage,
  TranscriptSegment,
  TranslationEngineMode
} from '../shared/types';
import type { TranslationResult } from './gemini';

export interface LiveSessionStorageAdapter {
  getStoredSession(): Promise<MeetingSession | null>;
  saveStoredSession(session: MeetingSession): Promise<void>;
  getSessionArchive(): Promise<MeetingSession[]>;
  removeArchivedSession(sessionId: string): Promise<MeetingSession[]>;
  renameStoredSession(
    sessionId: string | undefined,
    title: string
  ): Promise<{ active: MeetingSession | null; archive: MeetingSession[] }>;
  generateDefaultSessionTitle(timestamp: number, archive: MeetingSession[]): string;
  getSettings(): Promise<ExtensionSettings>;
}

export interface LiveSessionTranslatorAdapter {
  translateGoogle(
    text: string,
    targetLang: string,
    showPinyin: boolean,
    sourceLang: string,
    signal?: AbortSignal
  ): Promise<TranslationResult>;
  translateGemini(
    text: string,
    speaker: string,
    context: Array<{ speaker: string; sourceText: string; translatedText: string }>,
    settings: ExtensionSettings,
    signal?: AbortSignal
  ): Promise<TranslationResult>;
  generateSummary(
    segments: TranscriptSegment[],
    meetingCode: string,
    settings: ExtensionSettings
  ): Promise<string>;
}

export interface LiveSessionEngineDeps {
  storage: LiveSessionStorageAdapter;
  translator: LiveSessionTranslatorAdapter;
  broadcast(message: RuntimeMessage): Promise<void>;
  persistDebounceMs?: number;
  now?: () => number;
}

type TranslationJob = { sourceText: string; isFinal: boolean; revision: number };

const RECENT_SESSION_WINDOW_MS = 6 * 3600 * 1000;
const MAX_SEGMENTS = 3000;
const MAX_FINAL_CACHE = 1000;
const DEFAULT_PERSIST_DEBOUNCE_MS = 400;
const GOOGLE_DRAFT_DEBOUNCE_MS = 280;
const HYBRID_DRAFT_DEBOUNCE_MS = 520;

const STANDALONE_DEMO_SAMPLES = [
  {
    speaker: '陳總監 (Giám đốc Trần)',
    text: '大家早安，我們今天主要討論第二季產品上線的時程跟醫療睡眠監測模組的測試結果。'
  },
  {
    speaker: '林工程師 (Kỹ sư Lâm)',
    text: '目前血氧跟呼吸中止症的偵測演算法準確率已經達到百分之九十六，不過在低電量模式下還有一點延遲。'
  },
  {
    speaker: 'Bạn',
    text: '那我們下週三之前先把韌體更新版本部署到測試環境，請QA團隊再跑一輪完整的壓力測試。'
  }
] as const;

export class LiveSessionEngine {
  private activeSession: MeetingSession | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly finalTranslationCache = new Map<string, TranslationResult>();
  private readonly googleRequests = new WeakMap<
    TranscriptSegment,
    { key: string; signal: AbortSignal; result: Promise<TranslationResult> }
  >();
  private readonly translationJobs = new WeakMap<TranscriptSegment, TranslationJob>();
  private readonly liveDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private requestAbortController = new AbortController();
  private requestedMode: TranslationEngineMode | undefined;
  private engineRevision = 0;
  private recoveringRevision: number | undefined;
  private readonly now: () => number;
  private readonly persistDebounceMs: number;

  constructor(private readonly deps: LiveSessionEngineDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.persistDebounceMs = deps.persistDebounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS;
  }

  async ensureSession(meetingCode?: string): Promise<MeetingSession> {
    if (!this.activeSession) {
      const restored = await this.deps.storage.getStoredSession();
      this.activeSession ??= restored;
    }

    const { code: cleanCode, isReal: isRealRoomCode } = normalizeSessionCode(meetingCode);

    if (!this.activeSession) {
      const initialCode = isRealRoomCode ? cleanCode : 'meet-session';
      const archive = await this.deps.storage.getSessionArchive();
      if (this.activeSession) return this.ensureSession(meetingCode);
      const now = this.now();
      this.activeSession = {
        id: `${initialCode}-${now}`,
        meetingCode: initialCode,
        title: this.deps.storage.generateDefaultSessionTitle(now, archive),
        startedAt: now,
        updatedAt: now,
        segments: []
      };
      await this.deps.storage.saveStoredSession(this.activeSession);
      return this.activeSession;
    }

    // Only switch session when entering a real room code (`xxx-xxxx-xxx`, `teams-*`, `zoom-*`, `yt-*`).
    // Navigating to `/landing` or `/` must never wipe an existing session's captions.
    if (isRealRoomCode && this.activeSession.meetingCode !== cleanCode) {
      if (this.activeSession.meetingCode === 'meet-session' || this.activeSession.segments.length === 0) {
        this.activeSession.meetingCode = cleanCode;
        if (!this.activeSession.title || this.activeSession.title.startsWith('Cuộc họp ')) {
          const archive = await this.deps.storage.getSessionArchive();
          this.activeSession.title = this.deps.storage.generateDefaultSessionTitle(
            this.activeSession.startedAt,
            archive
          );
        }
        await this.deps.storage.saveStoredSession(this.activeSession);
      } else {
        await this.deps.storage.saveStoredSession(this.activeSession);
        const archive = await this.deps.storage.getSessionArchive();
        const now = this.now();
        const existingRecent = archive.find(
          (s) => s.meetingCode === cleanCode && now - s.updatedAt < RECENT_SESSION_WINDOW_MS
        );
        this.activeSession = existingRecent || {
          id: `${cleanCode}-${now}`,
          meetingCode: cleanCode,
          title: this.deps.storage.generateDefaultSessionTitle(now, archive),
          startedAt: now,
          updatedAt: now,
          segments: []
        };
        await this.deps.storage.saveStoredSession(this.activeSession);
      }
    }

    return this.activeSession;
  }

  async getSessionState(meetingCode?: string): Promise<{ session: MeetingSession; archive: MeetingSession[] }> {
    const session = await this.ensureSession(meetingCode);
    const archive = await this.deps.storage.getSessionArchive();
    return { session, archive };
  }

  getArchive(): Promise<MeetingSession[]> {
    return this.deps.storage.getSessionArchive();
  }

  deleteArchivedSession(sessionId: string): Promise<MeetingSession[]> {
    return this.deps.storage.removeArchivedSession(sessionId);
  }

  async renameSession(
    sessionId: string | undefined,
    title: string
  ): Promise<
    | { ok: true; session: MeetingSession | null; archive: MeetingSession[] }
    | { ok: false; error: string }
  > {
    const newTitle = (title || '').trim();
    if (!newTitle) {
      return { ok: false, error: 'Tên phiên họp không được để trống' };
    }
    const { active, archive } = await this.deps.storage.renameStoredSession(sessionId, newTitle);
    if (active) {
      if (this.activeSession && this.activeSession.id === active.id) {
        // Preserve the live segment objects that unfinished translation jobs reference.
        this.activeSession.title = active.title;
        await this.deps.storage.saveStoredSession(this.activeSession);
      } else {
        this.activeSession = active;
      }
      await this.deps.broadcast({ type: 'SESSION_UPDATED', session: this.activeSession });
    }
    return { ok: true, session: this.activeSession, archive };
  }

  async clearSession(meetingCode?: string): Promise<MeetingSession> {
    const code = meetingCode || this.activeSession?.meetingCode || 'meet-session';
    const archive = await this.deps.storage.getSessionArchive();
    const now = this.now();
    this.activeSession = {
      id: `${code}-${now}`,
      meetingCode: code,
      title: this.deps.storage.generateDefaultSessionTitle(now, archive),
      startedAt: now,
      updatedAt: now,
      segments: []
    };
    this.cancelAllDraftTimers();
    this.finalTranslationCache.clear();
    await this.deps.storage.saveStoredSession(this.activeSession);
    await this.deps.broadcast({ type: 'SESSION_UPDATED', session: this.activeSession });
    return this.activeSession;
  }

  async generateSummary(params: {
    meetingCode?: string;
    sessionId?: string;
  }): Promise<{ summary: string; session: MeetingSession }> {
    let targetSession = await this.ensureSession(params.meetingCode);
    if (params.sessionId && targetSession.id !== params.sessionId) {
      const archive = await this.deps.storage.getSessionArchive();
      const found = archive.find((s) => s.id === params.sessionId);
      if (found) targetSession = found;
    }
    const settings = await this.deps.storage.getSettings();
    const summary = await this.deps.translator.generateSummary(
      targetSession.segments,
      targetSession.meetingCode,
      settings
    );
    targetSession.aiSummary = summary;
    targetSession.updatedAt = this.now();
    await this.deps.storage.saveStoredSession(targetSession);
    await this.deps.broadcast({ type: 'SESSION_UPDATED', session: targetSession });
    return { summary, session: targetSession };
  }

  async upsertSegment(
    incoming: Omit<TranscriptSegment, 'translatedText' | 'pinyin' | 'status' | 'engine'>
  ): Promise<void> {
    const session = await this.ensureSession(incoming.meetingCode);
    let seg = session.segments.find((entry) => entry.id === incoming.id);
    const sameSource = seg?.sourceText === incoming.sourceText;

    if (!seg) {
      seg = { ...incoming, translatedText: '', status: 'pending' };
      session.segments.push(seg);
      if (session.segments.length > MAX_SEGMENTS) {
        session.segments.splice(0, session.segments.length - MAX_SEGMENTS);
      }
    } else {
      const alreadyFinal = seg.isFinal && sameSource && seg.status === 'done';
      seg.sourceText = incoming.sourceText;
      seg.speaker = incoming.speaker || seg.speaker;
      seg.avatarUrl = incoming.avatarUrl || seg.avatarUrl;
      seg.isFinal ||= incoming.isFinal;
      if (alreadyFinal || (!seg.isFinal && sameSource && seg.translatedText)) return;
      if (!sameSource) seg.status = 'pending';
    }

    session.updatedAt = this.now();
    this.schedulePersistSession();
    await this.deps.broadcast({ type: 'SEGMENT_TRANSLATED', segment: { ...seg } });

    const revisionAtEntry = this.engineRevision;
    const settings = await this.deps.storage.getSettings();
    if (
      this.activeSession !== session ||
      seg.sourceText !== incoming.sourceText ||
      this.engineRevision !== revisionAtEntry
    ) {
      return;
    }

    const effectiveSettings = this.getEffectiveSettings(settings);
    this.cancelDraftTimer(seg.id);
    if (seg.isFinal) {
      await this.translateSegment(seg, session, effectiveSettings);
    } else {
      const draft = seg;
      const delay =
        effectiveSettings.translationMode === 'google_free'
          ? GOOGLE_DRAFT_DEBOUNCE_MS
          : HYBRID_DRAFT_DEBOUNCE_MS;
      this.liveDebounceTimers.set(
        draft.id,
        setTimeout(() => {
          this.liveDebounceTimers.delete(draft.id);
          this.translateSegment(draft, session, effectiveSettings).catch(console.warn);
        }, delay)
      );
    }
  }

  async retryUntranslatedSegments(revision = this.engineRevision): Promise<void> {
    if (this.recoveringRevision === revision) return;
    this.recoveringRevision = revision;
    try {
      const restored = this.activeSession ? null : await this.deps.storage.getStoredSession();
      const session = this.activeSession ?? restored;
      if (!session || revision !== this.engineRevision) return;
      this.activeSession ??= session;
      const settings = await this.deps.storage.getSettings();
      const effectiveSettings = this.getEffectiveSettings(settings);
      // Recover in transcript order, one request at a time, without replaying completed captions.
      const unfinished = session.segments.filter((seg) => seg.status !== 'done' || !seg.translatedText);
      for (const seg of unfinished) {
        if (revision !== this.engineRevision || this.activeSession !== session) return;
        if (seg.status === 'done' && seg.translatedText) continue;
        this.cancelDraftTimer(seg.id);
        await this.translateSegment(seg, session, effectiveSettings);
      }
    } finally {
      if (this.recoveringRevision === revision) this.recoveringRevision = undefined;
    }
  }

  handleTranslationModeChanged(mode: TranslationEngineMode): void {
    this.requestedMode = mode;
    this.engineRevision += 1;
    this.cancelAllDraftTimers();
    this.retryUntranslatedSegments().catch(console.warn);
  }

  handleLanguageChanged(): void {
    this.engineRevision += 1;
    this.abortInFlightRequests();
    this.cancelAllDraftTimers();
    this.retryUntranslatedSegments().catch(console.warn);
  }

  async runStandaloneDemo(): Promise<void> {
    const session = await this.ensureSession('demo-room');
    const baseId = this.now();
    for (let i = 0; i < STANDALONE_DEMO_SAMPLES.length; i++) {
      await this.upsertSegment({
        id: `demo-${baseId}-${i}`,
        meetingCode: session.meetingCode,
        speaker: STANDALONE_DEMO_SAMPLES[i].speaker,
        sourceText: STANDALONE_DEMO_SAMPLES[i].text,
        isFinal: true,
        timestamp: this.now()
      });
    }
  }

  private getEffectiveSettings(settings: ExtensionSettings): ExtensionSettings {
    return { ...settings, translationMode: this.requestedMode ?? settings.translationMode };
  }

  private schedulePersistSession(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      if (this.activeSession) {
        this.deps.storage.saveStoredSession(this.activeSession).catch(() => {});
      }
    }, this.persistDebounceMs);
  }

  private cancelDraftTimer(id: string): void {
    const timer = this.liveDebounceTimers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.liveDebounceTimers.delete(id);
  }

  private cancelAllDraftTimers(): void {
    for (const id of Array.from(this.liveDebounceTimers.keys())) {
      this.cancelDraftTimer(id);
    }
  }

  private abortInFlightRequests(): void {
    this.requestAbortController.abort();
    this.requestAbortController = new AbortController();
  }

  private async translateSegment(
    seg: TranscriptSegment,
    session: MeetingSession,
    settings: ExtensionSettings
  ): Promise<void> {
    if (this.activeSession !== session) return;
    const job: TranslationJob = {
      sourceText: seg.sourceText,
      isFinal: seg.isFinal,
      revision: this.engineRevision
    };
    const previous = this.translationJobs.get(seg);
    if (
      previous?.sourceText === job.sourceText &&
      previous.isFinal === job.isFinal &&
      previous.revision === job.revision
    ) {
      return;
    }
    if (!job.isFinal && normalizeForMatch(job.sourceText).length < 2) return;

    const requestSignal = this.requestAbortController.signal;
    this.translationJobs.set(seg, job);
    const current = () =>
      this.activeSession === session &&
      this.translationJobs.get(seg) === job &&
      this.engineRevision === job.revision &&
      seg.sourceText === job.sourceText &&
      seg.isFinal === job.isFinal;

    const publish = async (
      result: TranslationResult | undefined,
      status: TranscriptSegment['status']
    ) => {
      seg.translatedText = result?.translatedText ?? '';
      seg.pinyin = result?.pinyin;
      seg.engine = result?.engine;
      seg.status = status;
      this.schedulePersistSession();
      await this.deps.broadcast({ type: 'SEGMENT_TRANSLATED', segment: { ...seg } });
    };

    const useAI =
      job.isFinal &&
      settings.translationMode !== 'google_free' &&
      Boolean(settings.geminiApiKey.trim());
    const googleKey = JSON.stringify([
      job.sourceText,
      settings.sourceLang,
      settings.targetLang,
      settings.showPinyin
    ]);
    const segmentIndex = useAI ? session.segments.indexOf(seg) : 0;
    const context = session.segments
      .slice(Math.max(0, segmentIndex - 3), Math.max(0, segmentIndex))
      .map(({ speaker, sourceText, translatedText }) => ({ speaker, sourceText, translatedText }));
    const aiConfig = useAI
      ? [settings.liveModel, settings.fallbackLiveModel, settings.meetingContext, seg.speaker, context]
      : null;
    const cacheKey = JSON.stringify([googleKey, settings.translationMode, aiConfig]);

    try {
      const cached = job.isFinal ? this.finalTranslationCache.get(cacheKey) : undefined;
      if (cached) {
        await publish(cached, 'done');
        return;
      }

      // Reuse the same non-aborted Google request when a still-translating draft becomes final.
      let google = this.googleRequests.get(seg);
      if (google?.key !== googleKey || google.signal.aborted) {
        google = {
          key: googleKey,
          signal: requestSignal,
          result: this.deps.translator.translateGoogle(
            job.sourceText,
            settings.targetLang,
            settings.showPinyin,
            settings.sourceLang,
            requestSignal
          )
        };
        this.googleRequests.set(seg, google);
      }
      let result: TranslationResult | undefined;
      try {
        result = await google.result;
      } catch (error) {
        if (this.googleRequests.get(seg) === google) this.googleRequests.delete(seg);
        if (current()) console.warn('Google Translate failed:', error);
      }
      if (!current()) return;

      if (useAI) {
        if (result) await publish(result, 'translating');
        if (!current()) return;
        try {
          result = await this.deps.translator.translateGemini(
            job.sourceText,
            seg.speaker,
            context,
            settings,
            requestSignal
          );
        } catch (error) {
          // Retain the existing Google translation if AI is unavailable.
          if (current()) console.warn('AI translation unavailable:', error);
        }
        if (!current()) return;
      }

      if (result && job.isFinal && (!useAI || result.engine === 'gemini')) {
        this.finalTranslationCache.set(cacheKey, result);
        if (this.finalTranslationCache.size > MAX_FINAL_CACHE) {
          const oldest = this.finalTranslationCache.keys().next().value;
          if (oldest !== undefined) this.finalTranslationCache.delete(oldest);
        }
      }
      await publish(result, result ? (job.isFinal ? 'done' : 'draft') : 'error');
    } finally {
      if (this.translationJobs.get(seg) === job) this.translationJobs.delete(seg);
    }
  }
}
