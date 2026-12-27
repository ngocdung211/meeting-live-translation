import {
  localizeDictionaryEntry,
  lookupCaptionDictionary,
  lookupShortGlosses,
  translateDictionarySenses
} from '../background/caption-dictionary';
import {
  generateMeetingSummaryWithGemini,
  lookupChineseWordMeaning,
  testGeminiApiKey,
  translateViaGemini,
  translateViaGoogleFast
} from '../background/gemini';
import { CaptionLookup, markLookupToken } from '../shared/caption-lookup';
import { analyzeChineseSentence, evaluateTokenVisualStyle } from '../shared/chinese-nlp';
import { buildMarkdownExport, buildNotebookLMSource, formatClockTime } from '../shared/exporter';
import { glossItemKey, InlineGlossClient } from '../shared/inline-gloss';
import { RollingCaptionProcessor } from '../shared/segmenter';
import {
  computeChronologicalSessionTitles,
  generateDefaultSessionTitle,
  getSessionArchive,
  getSettings,
  getStoredSession,
  removeArchivedSession,
  renameStoredSession,
  saveSettings,
  saveStoredSession
} from '../shared/storage';
import {
  ExtensionSettings,
  isValidNotebookLMUrl,
  MeetingSession,
  normalizeNotebookLMUrl,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  TranscriptSegment,
  TranslationEngineMode
} from '../shared/types';

type MobileSttMode = 'webspeech' | 'gemini_audio';

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [alt: number]: { transcript: string };
    };
  };
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

const EMPTY_SET = new Set<string>();
const CLAUSE_PUNCT_RE = /^[，,、；;。？！?!：:]$/;
const STT_MODE_KEY = 'mbt_mobile_stt_mode_v1';
const THEME_KEY = 'mbt_mobile_theme_v1';
const RAW_MIC_KEY = 'mbt_mobile_raw_mic_v1';
const RAW_MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false
  }
};

let settings: ExtensionSettings;
let activeSession: MeetingSession;
let archiveSessions: MeetingSession[] = [];
let selectedSessionId = 'live';
let sttMode: MobileSttMode = 'webspeech';

let isListening = false;
let recognition: SpeechRecognitionLike | null = null;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let mediaStream: MediaStream | null = null;
let rawMicStream: MediaStream | null = null;
let rawMicEnabled = true;
let rawMicConflictFallback = false;
let mediaRecorder: MediaRecorder | null = null;
let audioChunkTimer: ReturnType<typeof setInterval> | null = null;
let wakeLockSentinel: { release: () => Promise<void> } | null = null;

let processor: RollingCaptionProcessor;
let captionLookup: CaptionLookup | null = null;
let accumulatedFinalSpeech = '';
let lastSessionTranscript = '';
let consecutiveSttFailures = 0;
let speechBlockId = `cls-${Date.now()}`;
let autoScroll = true;

const mobileGloss = new InlineGlossClient(async (words, targetLang) =>
  lookupShortGlosses(words, targetLang, async (batch, lang) => {
    const res = await translateViaGoogleFast(batch.join('\n'), lang, false, 'zh-TW');
    return res.translatedText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  })
);

const mobileTransCache = new Map<string, { translatedText: string; pinyin?: string }>();
const interimTranslateTimers = new Map<string, ReturnType<typeof setTimeout>>();

const captionScrollEl = document.getElementById('caption-scroll') as HTMLDivElement;
const emptyStateEl = document.getElementById('empty-state') as HTMLDivElement;
const jumpBtnEl = document.getElementById('btn-jump-bottom') as HTMLButtonElement;
const statusBannerEl = document.getElementById('status-banner') as HTMLDivElement;
const liveDotEl = document.getElementById('live-dot') as HTMLSpanElement;
const listenBtnEl = document.getElementById('btn-listen') as HTMLButtonElement;
const micBtnIconEl = document.getElementById('mic-btn-icon') as HTMLSpanElement;
const micBtnLabelEl = document.getElementById('mic-btn-label') as HTMLSpanElement;
const micSubtextEl = document.getElementById('mic-subtext') as HTMLDivElement;

function getSpeechLangCode(sourceLang: string): string {
  const map: Record<string, string> = {
    'zh-TW': 'zh-TW',
    'zh-CN': 'zh-CN',
    auto: 'zh-TW',
    en: 'en-US',
    ja: 'ja-JP',
    ko: 'ko-KR',
    vi: 'vi-VN',
    fr: 'fr-FR',
    de: 'de-DE',
    es: 'es-ES',
    th: 'th-TH'
  };
  return map[sourceLang] || 'zh-TW';
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function showStatusBanner(msg: string, autoHideMs = 0): void {
  statusBannerEl.textContent = msg;
  statusBannerEl.classList.remove('hidden');
  if (autoHideMs > 0) {
    setTimeout(() => {
      if (statusBannerEl.textContent === msg) {
        statusBannerEl.classList.add('hidden');
      }
    }, autoHideMs);
  }
}

function hideStatusBanner(): void {
  statusBannerEl.classList.add('hidden');
}

async function requestWakeLock(): Promise<void> {
  try {
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (nav.wakeLock && !wakeLockSentinel) {
      wakeLockSentinel = await nav.wakeLock.request('screen');
    }
  } catch {
    // Wake Lock optional
  }
}

async function releaseWakeLock(): Promise<void> {
  try {
    if (wakeLockSentinel) {
      await wakeLockSentinel.release();
      wakeLockSentinel = null;
    }
  } catch {
    wakeLockSentinel = null;
  }
}

function getViewedSession(): MeetingSession {
  if (selectedSessionId === 'live' || selectedSessionId === activeSession.id) {
    return activeSession;
  }
  return archiveSessions.find((s) => s.id === selectedSessionId) || activeSession;
}

function getResolvedTitle(s: MeetingSession): string {
  const map = computeChronologicalSessionTitles(activeSession, archiveSessions);
  const key = s.id || `${s.meetingCode}-${s.startedAt}`;
  return map.get(key) || s.title;
}

function applyTypographyCss(): void {
  const zhSize = settings.zhFontSize || 20;
  const glossSize = settings.glossFontSize || 11;
  document.documentElement.style.setProperty('--zh-size', `${zhSize}px`);
  document.documentElement.style.setProperty('--py-size', `${Math.max(11, Math.round(zhSize * 0.64))}px`);
  document.documentElement.style.setProperty('--gloss-size', `${glossSize}px`);
  document.documentElement.style.setProperty('--vi-size', `${Math.max(14, Math.round(zhSize * 0.82))}px`);
}

function updateLangPairPill(): void {
  const src = settings.sourceLang || 'zh-TW';
  const tgt = settings.targetLang || 'vi';
  const srcShort = src.startsWith('zh') ? '中文' : src.toUpperCase();
  const tgtShort = tgt.toUpperCase();
  const pill = document.getElementById('lbl-lang-pair');
  if (pill) pill.textContent = `${srcShort} → ${tgtShort}`;
}

function populateSessionSelect(): void {
  const sel = document.getElementById('sel-session') as HTMLSelectElement;
  const map = computeChronologicalSessionTitles(activeSession, archiveSessions);
  sel.innerHTML = '';

  const liveOpt = document.createElement('option');
  liveOpt.value = 'live';
  const liveTitle = map.get(activeSession.id || '') || activeSession.title;
  liveOpt.textContent = `${liveTitle} (${activeSession.segments.length} câu)`;
  sel.appendChild(liveOpt);

  for (const s of archiveSessions) {
    if (s.id === activeSession.id) continue;
    const opt = document.createElement('option');
    opt.value = s.id || s.meetingCode;
    const title = map.get(s.id || '') || s.title;
    opt.textContent = `${title} (${s.segments.length} câu)`;
    sel.appendChild(opt);
  }

  if (Array.from(sel.options).some((o) => o.value === selectedSessionId)) {
    sel.value = selectedSessionId;
  } else {
    selectedSessionId = 'live';
    sel.value = 'live';
  }
}

function shouldRenderChineseRuby(text: string): boolean {
  const src = settings.sourceLang || 'zh-TW';
  if (!src.startsWith('zh') && src !== 'auto') return false;
  return /[\u4e00-\u9fff]/.test(text) && !/[\u3040-\u30ff]/.test(text);
}

function applyMobileResolvedGloss(glossKey: string, gloss: string): void {
  captionScrollEl.querySelectorAll<HTMLElement>('.cap-word[data-gloss-key]').forEach((wEl) => {
    if (wEl.dataset.glossKey !== glossKey) return;
    const glossEl = wEl.querySelector<HTMLElement>('.cap-gloss');
    if (glossEl) glossEl.textContent = gloss;
  });
}

function populateSourceNode(wrap: HTMLElement, text: string): void {
  const previousChild = wrap.firstElementChild as HTMLElement | null;

  if (shouldRenderChineseRuby(text)) {
    const line = document.createElement('div');
    line.className = 'cap-zh-line';
    const targetLang = settings.targetLang || 'vi';
    let lineHasGloss = false;

    const tokens = analyzeChineseSentence(text);
    for (const tok of tokens) {
      if (!tok.isChineseWord) {
        const p = document.createElement('span');
        p.className = CLAUSE_PUNCT_RE.test(tok.surface.trim()) ? 'cap-punct' : 'cap-word';
        p.textContent = tok.surface;
        line.appendChild(p);
        continue;
      }
      const st = evaluateTokenVisualStyle(tok, settings, EMPTY_SET, EMPTY_SET);
      const w = document.createElement('span');
      w.className = `cap-word ${st.colorType === 'high' ? 'tier-high' : ''}`;
      if (st.showPinyin && tok.pinyin) {
        const py = document.createElement('span');
        py.className = 'cap-py';
        py.textContent = tok.pinyin;
        w.appendChild(py);
      }
      markLookupToken(w, tok.surface, tok.pinyin, 'click', true);
      const hz = document.createElement('span');
      hz.className = 'cap-hz';
      hz.textContent = tok.surface;
      w.appendChild(hz);

      if (st.showInlineGloss) {
        lineHasGloss = true;
        w.classList.add('has-word-gloss');
        const gKey = glossItemKey(tok.surface, tok.pinyin);
        w.dataset.glossKey = gKey;
        const glossEl = document.createElement('span');
        glossEl.className = 'cap-gloss';
        const cached = mobileGloss.getCached(tok.surface, tok.pinyin, targetLang);
        if (cached !== undefined) {
          glossEl.textContent = cached;
        } else {
          mobileGloss.request(tok.surface, tok.pinyin, targetLang, (gloss) => {
            applyMobileResolvedGloss(gKey, gloss);
          });
        }
        w.appendChild(glossEl);
      }
      line.appendChild(w);
    }
    if (lineHasGloss) line.classList.add('has-gloss');

    if (previousChild?.classList.contains('cap-zh-line')) {
      // Preserve unchanged prefix token nodes during live STT updates so open tap popups remain intact.
      previousChild.className = line.className;
      const previousTokens = Array.from(previousChild.children) as HTMLElement[];
      const nextTokens = Array.from(line.children) as HTMLElement[];
      let prefix = 0;
      while (prefix < previousTokens.length && prefix < nextTokens.length) {
        const oldToken = previousTokens[prefix];
        const newToken = nextTokens[prefix];
        const oldHz = oldToken.querySelector('.cap-hz');
        const newHz = newToken.querySelector('.cap-hz');
        if (!oldHz && !newHz) {
          if (oldToken.className !== newToken.className || oldToken.textContent !== newToken.textContent) break;
        } else if (
          oldToken.className !== newToken.className ||
          oldHz?.textContent !== newHz?.textContent ||
          oldToken.querySelector('.cap-py')?.textContent !== newToken.querySelector('.cap-py')?.textContent ||
          oldToken.dataset.lookupWord !== newToken.dataset.lookupWord ||
          oldToken.dataset.lookupPinyin !== newToken.dataset.lookupPinyin ||
          oldToken.dataset.glossKey !== newToken.dataset.glossKey
        ) {
          break;
        } else {
          const oldGloss = oldToken.querySelector<HTMLElement>('.cap-gloss');
          const newGloss = newToken.querySelector<HTMLElement>('.cap-gloss');
          if (oldGloss && newGloss && !oldGloss.textContent && newGloss.textContent) {
            oldGloss.textContent = newGloss.textContent;
          }
        }
        prefix += 1;
      }
      previousTokens.slice(prefix).forEach((token) => token.remove());
      previousChild.append(...nextTokens.slice(prefix));
    } else {
      wrap.replaceChildren(line);
    }
  } else {
    const srcEl = document.createElement('div');
    srcEl.className = 'cap-plain-src';
    srcEl.textContent = text;
    wrap.replaceChildren(srcEl);
  }
}

function captureTopAnchor(): { el: HTMLElement; offset: number } | null {
  const top = captionScrollEl.getBoundingClientRect().top;
  const items = captionScrollEl.querySelectorAll<HTMLElement>('.cap-item');
  for (let i = 0; i < items.length; i++) {
    const rect = items[i].getBoundingClientRect();
    if (rect.bottom > top + 4) {
      return { el: items[i], offset: rect.top - top };
    }
  }
  return null;
}

function buildCaptionCard(seg: TranscriptSegment): HTMLElement {
  const card = document.createElement('div');
  card.className = `cap-item ${seg.isFinal ? '' : 'interim'}`;
  card.dataset.segId = seg.id;
  card.dataset.srcSig = seg.sourceText;
  card.dataset.transSig = `${seg.translatedText || ''}||${seg.status}`;

  const meta = document.createElement('div');
  meta.className = 'cap-meta';
  meta.innerHTML = `<span>${formatClockTime(seg.timestamp)}</span><span>${
    seg.engine === 'gemini' ? 'AI' : ''
  }</span>`;

  const srcWrap = document.createElement('div');
  srcWrap.className = 'cap-src-wrap';
  populateSourceNode(srcWrap, seg.sourceText);

  const viEl = document.createElement('div');
  viEl.className = `cap-vi ${seg.translatedText ? '' : 'pending'} ${
    settings.showSentenceTranslation === false ? 'hidden' : ''
  }`;
  viEl.textContent = seg.translatedText || '...';

  card.append(meta, srcWrap, viEl);
  return card;
}

function renderAllCaptions(): void {
  const session = getViewedSession();
  Array.from(captionScrollEl.querySelectorAll('.cap-item')).forEach((el) => el.remove());

  if (session.segments.length === 0) {
    emptyStateEl.classList.remove('hidden');
    jumpBtnEl.classList.add('hidden');
    return;
  }

  emptyStateEl.classList.add('hidden');
  for (const seg of session.segments) {
    captionScrollEl.appendChild(buildCaptionCard(seg));
  }
  if (autoScroll) {
    captionScrollEl.scrollTop = captionScrollEl.scrollHeight;
  }
  jumpBtnEl.classList.toggle('hidden', autoScroll);
}

function patchSingleCaption(seg: TranscriptSegment): void {
  if (selectedSessionId !== 'live' && selectedSessionId !== activeSession.id) return;

  const anchor = !autoScroll ? captureTopAnchor() : null;
  emptyStateEl.classList.add('hidden');

  let existing: HTMLElement | null = null;
  const items = captionScrollEl.querySelectorAll<HTMLElement>('.cap-item');
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].dataset.segId === seg.id) {
      existing = items[i];
      break;
    }
  }

  if (existing) {
    existing.className = `cap-item ${seg.isFinal ? '' : 'interim'}`;
    if (existing.dataset.srcSig !== seg.sourceText) {
      existing.dataset.srcSig = seg.sourceText;
      const srcWrap = existing.querySelector<HTMLElement>('.cap-src-wrap');
      if (srcWrap) populateSourceNode(srcWrap, seg.sourceText);
    }
    const transSig = `${seg.translatedText || ''}||${seg.status}`;
    if (existing.dataset.transSig !== transSig) {
      existing.dataset.transSig = transSig;
      const viEl = existing.querySelector<HTMLElement>('.cap-vi');
      if (viEl) {
        viEl.className = `cap-vi ${seg.translatedText ? '' : 'pending'} ${
          settings.showSentenceTranslation === false ? 'hidden' : ''
        }`;
        viEl.textContent = seg.translatedText || '...';
      }
      const badgeSpan = existing.querySelectorAll('.cap-meta span')[1];
      if (badgeSpan) {
        badgeSpan.textContent = seg.engine === 'gemini' ? 'AI' : '';
      }
    }
  } else {
    captionScrollEl.appendChild(buildCaptionCard(seg));
  }

  if (autoScroll) {
    captionScrollEl.scrollTop = captionScrollEl.scrollHeight;
  } else if (anchor && captionScrollEl.contains(anchor.el)) {
    const top = captionScrollEl.getBoundingClientRect().top;
    const delta = anchor.el.getBoundingClientRect().top - top - anchor.offset;
    if (Math.abs(delta) > 0.5) captionScrollEl.scrollTop += delta;
  }
  jumpBtnEl.classList.toggle('hidden', autoScroll);
}

async function upsertAndTranslate(
  id: string,
  sourceText: string,
  isFinal: boolean,
  preTranslated?: string
): Promise<void> {
  const cleanSrc = sourceText.trim();
  if (!cleanSrc) return;

  let seg = activeSession.segments.find((s) => s.id === id);
  const prevSrc = seg?.sourceText || '';

  if (!seg) {
    seg = {
      id,
      meetingCode: activeSession.meetingCode,
      speaker: 'Giảng viên',
      sourceText: cleanSrc,
      translatedText: preTranslated || '',
      isFinal,
      status: preTranslated ? 'done' : 'pending',
      timestamp: Date.now()
    };
    activeSession.segments.push(seg);
  } else {
    if (
      prevSrc === cleanSrc &&
      seg.isFinal === isFinal &&
      (!preTranslated || seg.translatedText === preTranslated)
    ) {
      return;
    }
    seg.sourceText = cleanSrc;
    if (isFinal) seg.isFinal = true;
    if (preTranslated) seg.translatedText = preTranslated;
  }

  activeSession.updatedAt = Date.now();
  patchSingleCaption(seg);
  populateSessionSelect();

  if (preTranslated) {
    seg.status = 'done';
    seg.engine = 'gemini';
    await saveStoredSession(activeSession);
    patchSingleCaption(seg);
    return;
  }

  const targetLang = settings.targetLang || 'vi';
  const cacheKey = `${targetLang}|${cleanSrc}`;

  const runTranslateWork = async () => {
    const cached = mobileTransCache.get(cacheKey);
    if (cached) {
      seg!.translatedText = cached.translatedText;
      if (cached.pinyin) seg!.pinyin = cached.pinyin;
      seg!.engine = 'google_fast';
      seg!.status = isFinal ? 'translating' : 'draft';
      patchSingleCaption(seg!);
    } else {
      // Step 1: Always show instant Google Translate draft FIRST (with mirror fallback)
      try {
        const fast = await translateViaGoogleFast(
          cleanSrc,
          targetLang,
          settings.showPinyin,
          settings.sourceLang || 'zh-TW'
        );
        seg!.translatedText = fast.translatedText;
        if (fast.pinyin) seg!.pinyin = fast.pinyin;
        seg!.engine = 'google_fast';
        seg!.status = isFinal ? 'translating' : 'draft';
        mobileTransCache.set(cacheKey, {
          translatedText: fast.translatedText,
          pinyin: fast.pinyin
        });
        if (mobileTransCache.size > 400) {
          const firstKey = mobileTransCache.keys().next().value;
          if (firstKey) mobileTransCache.delete(firstKey);
        }
        hideStatusBanner();
        patchSingleCaption(seg!);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!seg!.translatedText) {
          showStatusBanner(`⚠️ Lỗi dịch tạm thời: ${msg}`, 5000);
        }
      }
    }

    // Step 2: If finalized and AI mode + API key configured, refine with Gemma 4 31B -> Gemini 3.1 Flash Lite
    const useAi =
      isFinal &&
      settings.translationMode !== 'google_free' &&
      Boolean(settings.geminiApiKey?.trim());

    if (useAi) {
      const idx = activeSession.segments.findIndex((s) => s.id === seg!.id);
      const ctx = idx > 0 ? activeSession.segments.slice(Math.max(0, idx - 3), idx) : [];
      try {
        const refined = await translateViaGemini(cleanSrc, seg!.speaker, ctx, settings);
        seg!.translatedText = refined.translatedText;
        if (refined.pinyin) seg!.pinyin = refined.pinyin;
        seg!.engine = 'gemini';
        hideStatusBanner();
      } catch (aiErr) {
        if (!seg!.translatedText) {
          const msg = aiErr instanceof Error ? aiErr.message : String(aiErr);
          showStatusBanner(`⚠️ Lỗi dịch AI: ${msg}`, 5000);
        }
      }
    }

    if (isFinal) {
      seg!.status = seg!.translatedText ? 'done' : 'error';
      await saveStoredSession(activeSession);
      archiveSessions = await getSessionArchive();
      patchSingleCaption(seg!);
    }
  };

  if (isFinal) {
    const pendingTimer = interimTranslateTimers.get(id);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      interimTranslateTimers.delete(id);
    }
    await runTranslateWork();
  } else {
    // Debounce interim speech recognition updates (450ms) so Google Translate isn't flooded with 429s
    const existingTimer = interimTranslateTimers.get(id);
    if (existingTimer) clearTimeout(existingTimer);
    interimTranslateTimers.set(
      id,
      setTimeout(() => {
        interimTranslateTimers.delete(id);
        runTranslateWork().catch(() => {});
      }, 450)
    );
  }
}

// --- STT Engine 1: Web Speech API (Free, Instant, Auto-Restart for iOS Safari) ---
function joinSpeechParts(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  const hasCjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(a + b);
  return hasCjk ? `${a}${b}` : `${a} ${b}`;
}

function emitSpeechToProcessor(fullText: string): void {
  if (!fullText.trim()) return;
  const emitted = processor.processBlock(
    {
      blockKey: speechBlockId,
      speaker: 'Giảng viên',
      fullText
    },
    Date.now()
  );
  for (const seg of emitted) {
    upsertAndTranslate(seg.id, seg.sourceText, seg.isFinal).catch(() => {});
  }
}

function flushPendingSpeechIdle(): void {
  const flushed = processor.flushIdle(Date.now() + 5000, 100);
  for (const seg of flushed) {
    upsertAndTranslate(seg.id, seg.sourceText, true).catch(() => {});
  }
}

function setMicDebugText(msg: string): void {
  const el = document.getElementById('mic-settings-debug');
  if (el) el.textContent = msg;
}

function formatTrackSettings(track?: MediaStreamTrack): string {
  const s = track?.getSettings?.();
  if (!s) return 'track.getSettings() không khả dụng';
  console.log('[Mobile Mic track.getSettings]', s);
  const sAny = s as MediaTrackSettings & {
    echoCancellation?: boolean;
    noiseSuppression?: boolean;
    autoGainControl?: boolean;
  };
  const rate = s.sampleRate ? `${s.sampleRate}Hz` : 'n/a';
  return `Mic: EC=${String(sAny.echoCancellation)}, NS=${String(sAny.noiseSuppression)}, AGC=${String(
    sAny.autoGainControl
  )}, ${rate}`;
}

function releaseRawMicStream(): void {
  if (rawMicStream) {
    rawMicStream.getTracks().forEach((t) => t.stop());
    rawMicStream = null;
  }
}

async function acquireRawMicStream(): Promise<MediaStream | null> {
  if (!navigator.mediaDevices?.getUserMedia) {
    setMicDebugText('getUserMedia không khả dụng trên trình duyệt này.');
    return null;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia(RAW_MIC_CONSTRAINTS);
    const info = formatTrackSettings(stream.getAudioTracks()[0]);
    setMicDebugText(info);
    showStatusBanner(info, 4500);
    return stream;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setMicDebugText(`getUserMedia lỗi: ${msg}`);
    return null;
  }
}

function startWebSpeech(): void {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    showStatusBanner(
      'Trình duyệt này chưa hỗ trợ nhận diện giọng nói trực tiếp. Hãy mở bằng Safari (iPhone) hoặc Chrome, hoặc đổi sang chế độ "AI nghe âm thanh" trong Cài đặt.'
    );
    stopListening();
    return;
  }

  const rec = new Ctor();
  rec.lang = getSpeechLangCode(settings.sourceLang || 'zh-TW');
  rec.continuous = true;
  rec.interimResults = true;

  rec.onresult = (ev: SpeechRecognitionEventLike) => {
    hideStatusBanner();
    consecutiveSttFailures = 0;

    let sessionFinal = '';
    let sessionInterim = '';
    for (let i = 0; i < ev.results.length; i++) {
      const r = ev.results[i];
      const txt = (r[0]?.transcript || '').trim();
      if (!txt) continue;
      if (r.isFinal) {
        sessionFinal = joinSpeechParts(sessionFinal, txt);
      } else {
        sessionInterim = joinSpeechParts(sessionInterim, txt);
      }
    }

    const sessionCombined = joinSpeechParts(sessionFinal, sessionInterim);
    lastSessionTranscript = sessionCombined;
    const combined = joinSpeechParts(accumulatedFinalSpeech, sessionCombined);
    if (!combined) return;
    emitSpeechToProcessor(combined);
  };

  rec.onerror = (ev) => {
    if (
      (ev.error === 'audio-capture' || ev.error === 'aborted' || ev.error === 'service-not-allowed') &&
      rawMicStream &&
      !rawMicConflictFallback
    ) {
      // iOS can reject concurrent getUserMedia + SpeechRecognition; release raw mic and retry plain Web Speech.
      releaseRawMicStream();
      rawMicConflictFallback = true;
      const msg = `⚠️ iOS xung đột mic song song (${ev.error}) — đã tự chuyển về Web Speech thường`;
      setMicDebugText(msg);
      showStatusBanner(msg, 5000);
      return;
    }

    if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
      showStatusBanner(
        'Bạn chưa cấp quyền Micro. Hãy vào Cài đặt Safari/Chrome bật quyền Microphone rồi bấm Bắt đầu nghe lại.'
      );
      stopListening();
    } else if (ev.error === 'audio-capture') {
      showStatusBanner('Micro đang bận hoặc không khả dụng. Hãy kiểm tra lại thiết bị.');
      stopListening();
    } else if (ev.error === 'network') {
      consecutiveSttFailures += 1;
      showStatusBanner('Mạng chập chờn, đang tự kết nối lại...', 3000);
    }
    // Ignore transient 'no-speech' and 'aborted' so onend can restart seamlessly.
  };

  rec.onend = () => {
    recognition = null;
    if (!isListening) {
      if (lastSessionTranscript) {
        accumulatedFinalSpeech = joinSpeechParts(accumulatedFinalSpeech, lastSessionTranscript);
        lastSessionTranscript = '';
        emitSpeechToProcessor(accumulatedFinalSpeech);
      }
      flushPendingSpeechIdle();
      return;
    }

    if (lastSessionTranscript) {
      // Safari cuts continuous recognition mid-speech: preserve interim text and restart rapidly.
      accumulatedFinalSpeech = joinSpeechParts(accumulatedFinalSpeech, lastSessionTranscript);
      lastSessionTranscript = '';
      emitSpeechToProcessor(accumulatedFinalSpeech);
      if (accumulatedFinalSpeech.length > 1200) {
        flushPendingSpeechIdle();
        accumulatedFinalSpeech = '';
        speechBlockId = `cls-${Date.now()}`;
      }
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        if (isListening && sttMode === 'webspeech') {
          startWebSpeech();
        }
      }, 60);
      return;
    }

    flushPendingSpeechIdle();
    accumulatedFinalSpeech = '';
    speechBlockId = `cls-${Date.now()}`;
    consecutiveSttFailures += 1;
    const backoffMs = Math.min(1000, 150 * Math.pow(2, Math.min(3, consecutiveSttFailures - 1)));

    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      if (isListening && sttMode === 'webspeech') {
        startWebSpeech();
      }
    }, backoffMs);
  };

  recognition = rec;
  try {
    rec.start();
  } catch {
    showStatusBanner('Không thể khởi động Micro. Hãy thử bấm lại.', 3500);
    stopListening();
  }
}

// --- STT Engine 2: Rolling Audio Chunks -> Gemini Audio (Best for far-away teacher) ---
async function transcribeAudioBlobWithGemini(blob: Blob): Promise<void> {
  if (!settings.geminiApiKey?.trim() || blob.size < 2500) return;

  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || '');
      resolve(res.split(',')[1] || '');
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  if (!base64) return;

  const mimeType = blob.type.split(';')[0] || 'audio/mp4';
  const targetLang = settings.targetLang || 'vi';
  const ctxHint = settings.meetingContext?.trim()
    ? ` Course/topic context: ${settings.meetingContext.trim()}.`
    : '';

  const modelId = 'gemini-3.1-flash-lite';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${encodeURIComponent(
    settings.geminiApiKey.trim()
  )}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            {
              text:
                `Listen to this classroom lecture clip. If there is only silence or noise, return {"source":"","translation":""}. ` +
                `Otherwise transcribe accurately in ${settings.sourceLang || 'zh-TW'} and translate naturally into ${targetLang}.${ctxHint} ` +
                `Return ONLY JSON: {"source":"...","translation":"..."}`
            },
            { inlineData: { mimeType, data: base64 } }
          ]
        }
      ],
      generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
    })
  });
  if (!res.ok) {
    showStatusBanner(`⚠️ Gemini Audio lỗi HTTP ${res.status}`, 4000);
    return;
  }

  const data = await res.json().catch(() => null);
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  try {
    const match = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : raw) as {
      source?: string;
      translation?: string;
    };
    if (parsed.source?.trim()) {
      await upsertAndTranslate(
        `aud-${Date.now()}`,
        parsed.source.trim(),
        true,
        parsed.translation?.trim() || undefined
      );
    }
  } catch {
    // Ignore silence/unparseable response
  }
}

async function startGeminiAudioListening(): Promise<void> {
  if (!settings.geminiApiKey?.trim()) {
    showStatusBanner('Chế độ "AI nghe âm thanh" cần nhập Google AI Studio API Key trong tab Cài đặt.');
    stopListening();
    return;
  }

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia(
      rawMicEnabled ? RAW_MIC_CONSTRAINTS : { audio: true }
    );
    setMicDebugText(formatTrackSettings(mediaStream.getAudioTracks()[0]));
  } catch {
    if (rawMicEnabled) {
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        setMicDebugText(formatTrackSettings(mediaStream.getAudioTracks()[0]));
      } catch {
        showStatusBanner('Không có quyền truy cập Microphone. Hãy cấp quyền Micro rồi thử lại.');
        stopListening();
        return;
      }
    } else {
      showStatusBanner('Không có quyền truy cập Microphone. Hãy cấp quyền Micro rồi thử lại.');
      stopListening();
      return;
    }
  }

  const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : MediaRecorder.isTypeSupported('audio/mp4')
    ? 'audio/mp4'
    : '';

  const startCycle = () => {
    if (!isListening || !mediaStream) return;
    const chunks: Blob[] = [];
    const rec = preferredMime
      ? new MediaRecorder(mediaStream, { mimeType: preferredMime })
      : new MediaRecorder(mediaStream);

    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      if (chunks.length > 0) {
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/mp4' });
        transcribeAudioBlobWithGemini(blob).catch(() => {});
      }
    };

    mediaRecorder = rec;
    rec.start();
  };

  startCycle();
  audioChunkTimer = setInterval(() => {
    if (mediaRecorder && mediaRecorder.state === 'recording') {
      mediaRecorder.stop();
    }
    if (isListening) startCycle();
  }, 6000);
}

function updateListenUI(): void {
  liveDotEl.classList.toggle('recording', isListening);
  listenBtnEl.classList.toggle('recording', isListening);
  micBtnIconEl.textContent = isListening ? '⏹' : '🎙';
  micBtnLabelEl.textContent = isListening ? 'Dừng nghe' : 'Bắt đầu nghe';
  micSubtextEl.textContent =
    sttMode === 'gemini_audio'
      ? isListening
        ? 'Đang thu âm & dịch từng nhịp 6 giây bằng Gemini Audio...'
        : 'Chế độ: AI nghe âm thanh (Chuẩn giọng xa)'
      : isListening
      ? 'Đang nghe giảng trực tiếp (Màn hình luôn sáng)...'
      : 'Chế độ: Nhận diện trực tiếp (Miễn phí)';
}

async function startListening(): Promise<void> {
  if (isListening) return;
  selectedSessionId = 'live';
  populateSessionSelect();
  renderAllCaptions();

  isListening = true;
  accumulatedFinalSpeech = '';
  lastSessionTranscript = '';
  consecutiveSttFailures = 0;
  rawMicConflictFallback = false;
  speechBlockId = `cls-${Date.now()}`;
  hideStatusBanner();
  updateListenUI();
  await requestWakeLock();

  if (sttMode === 'gemini_audio') {
    await startGeminiAudioListening();
  } else {
    if (rawMicEnabled) {
      rawMicStream = await acquireRawMicStream();
      if (!isListening || sttMode !== 'webspeech') {
        releaseRawMicStream();
        return;
      }
    }
    startWebSpeech();
  }
}

function stopListening(): void {
  isListening = false;
  releaseRawMicStream();
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (recognition) {
    try {
      recognition.stop();
    } catch {
      // Ignore
    }
    recognition = null;
  }
  if (audioChunkTimer) {
    clearInterval(audioChunkTimer);
    audioChunkTimer = null;
  }
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    try {
      mediaRecorder.stop();
    } catch {
      // Ignore
    }
  }
  mediaRecorder = null;
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  if (lastSessionTranscript) {
    accumulatedFinalSpeech = joinSpeechParts(accumulatedFinalSpeech, lastSessionTranscript);
    lastSessionTranscript = '';
    emitSpeechToProcessor(accumulatedFinalSpeech);
  }
  flushPendingSpeechIdle();
  accumulatedFinalSpeech = '';
  consecutiveSttFailures = 0;
  releaseWakeLock().catch(() => {});
  updateListenUI();
}

async function safeCopy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }
}

function downloadTxt(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function initApp(): Promise<void> {
  settings = await getSettings();
  archiveSessions = await getSessionArchive();
  const storedActive = await getStoredSession();

  if (storedActive) {
    activeSession = storedActive;
  } else {
    const now = Date.now();
    activeSession = {
      id: `class-${now}`,
      meetingCode: 'classroom',
      title: generateDefaultSessionTitle(now, archiveSessions),
      startedAt: now,
      updatedAt: now,
      segments: []
    };
    await saveStoredSession(activeSession);
  }

  sttMode = (localStorage.getItem(STT_MODE_KEY) as MobileSttMode) || 'webspeech';
  rawMicEnabled = localStorage.getItem(RAW_MIC_KEY) !== '0';
  const savedTheme = localStorage.getItem(THEME_KEY) || 'dark';
  document.body.classList.toggle('theme-light', savedTheme === 'light');
  (document.getElementById('btn-theme-toggle') as HTMLButtonElement).textContent =
    savedTheme === 'light' ? '🌙' : '☀️';

  processor = new RollingCaptionProcessor(activeSession.meetingCode, {
    minSentences: settings.sentencesPerBlock ?? 2,
    minUnits: settings.minBlockUnits ?? 12
  });

  captionLookup = new CaptionLookup(
    captionScrollEl,
    document.body,
    () => ({ ...settings, wordLookupMode: 'click' }),
    async (word, candidates) => {
      const targetLang = settings.targetLang || 'vi';
      const entry = await lookupCaptionDictionary(word, candidates).catch(() => undefined);
      if (entry) {
        return localizeDictionaryEntry(
          entry,
          targetLang,
          async (text, sourceLang) =>
            (await translateViaGoogleFast(text, targetLang, false, sourceLang)).translatedText
        );
      }
      return lookupChineseWordMeaning(word, targetLang);
    },
    (word, pinyin) =>
      translateDictionarySenses(word, pinyin, async (text) =>
        (await translateViaGoogleFast(text, settings.targetLang || 'vi', false, 'en')).translatedText
      )
  );

  // Show iOS Add-to-Home-Screen tip if opened in regular mobile Safari
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as unknown as { standalone?: boolean }).standalone);
  const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (isIos && !isStandalone && !localStorage.getItem('mbt_dismiss_ios_tip')) {
    document.getElementById('ios-install-banner')?.classList.remove('hidden');
  }
  document.getElementById('btn-dismiss-install')?.addEventListener('click', () => {
    localStorage.setItem('mbt_dismiss_ios_tip', '1');
    document.getElementById('ios-install-banner')?.classList.add('hidden');
  });

  applyTypographyCss();
  updateLangPairPill();
  populateSettingsUI();
  populateSessionSelect();
  renderAllCaptions();
  updateListenUI();
  setupEventListeners();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isListening) {
      requestWakeLock().catch(() => {});
    }
  });
}

function populateSettingsUI(): void {
  const srcSel = document.getElementById('sel-src-lang') as HTMLSelectElement;
  const tgtSel = document.getElementById('sel-tgt-lang') as HTMLSelectElement;

  srcSel.innerHTML = '';
  for (const l of SOURCE_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = l.code;
    opt.textContent = l.labelVi;
    srcSel.appendChild(opt);
  }
  srcSel.value = settings.sourceLang || 'zh-TW';

  tgtSel.innerHTML = '';
  for (const l of TARGET_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = l.code;
    opt.textContent = l.labelVi;
    tgtSel.appendChild(opt);
  }
  tgtSel.value = settings.targetLang || 'vi';

  (document.getElementById('sel-stt-mode') as HTMLSelectElement).value = sttMode;
  const chkRawMic = document.getElementById('chk-raw-mic') as HTMLInputElement | null;
  if (chkRawMic) chkRawMic.checked = rawMicEnabled;
  (document.getElementById('sel-trans-mode') as HTMLSelectElement).value =
    settings.translationMode === 'gemini_only' ? 'hybrid' : settings.translationMode;
  (document.getElementById('inp-api-key') as HTMLInputElement).value = settings.geminiApiKey || '';

  const needsKey = settings.translationMode !== 'google_free' || sttMode === 'gemini_audio';
  document.getElementById('ai-key-box')?.classList.toggle('hidden', !needsKey);

  (document.getElementById('chk-pinyin') as HTMLInputElement).checked = settings.showPinyin;
  (document.getElementById('sel-hsk-hide') as HTMLSelectElement).value = String(
    settings.hidePinyinThreshold ?? 150
  );
  const chkSentenceTrans = document.getElementById('chk-show-sentence-trans') as HTMLInputElement | null;
  if (chkSentenceTrans) chkSentenceTrans.checked = settings.showSentenceTranslation !== false;
  const chkInlineGloss = document.getElementById('chk-show-inline-gloss') as HTMLInputElement | null;
  if (chkInlineGloss) chkInlineGloss.checked = settings.showInlineGloss !== false;
  const selGlossHide = document.getElementById('sel-hsk-gloss-hide') as HTMLSelectElement | null;
  if (selGlossHide) selGlossHide.value = String(settings.hideLookupThreshold ?? 150);
  document
    .getElementById('row-hsk-gloss-hide')
    ?.classList.toggle('hidden', settings.showInlineGloss === false);
  const glossSize = settings.glossFontSize || 11;
  const rngGlossSize = document.getElementById('rng-gloss-font-size') as HTMLInputElement | null;
  if (rngGlossSize) rngGlossSize.value = String(glossSize);
  const lblGlossSize = document.getElementById('lbl-gloss-font-size') as HTMLSpanElement | null;
  if (lblGlossSize) lblGlossSize.textContent = String(glossSize);
  document
    .getElementById('row-gloss-font-size')
    ?.classList.toggle('hidden', settings.showInlineGloss === false);
  (document.getElementById('chk-high-color') as HTMLInputElement).checked =
    settings.enableLevelColor !== false;

  const fontSize = settings.zhFontSize || 20;
  (document.getElementById('rng-font-size') as HTMLInputElement).value = String(fontSize);
  (document.getElementById('lbl-font-size') as HTMLSpanElement).textContent = String(fontSize);

  (document.getElementById('sel-live-model') as HTMLSelectElement).value =
    settings.liveModel || 'gemma-4-31b-it';
  (document.getElementById('sel-fallback-model') as HTMLSelectElement).value =
    settings.fallbackLiveModel || 'gemini-3.1-flash-lite';
  (document.getElementById('inp-context') as HTMLInputElement).value =
    settings.meetingContext || '';
  (document.getElementById('sel-sent-block') as HTMLSelectElement).value = String(
    settings.sentencesPerBlock ?? 2
  );

  const nbUrlInp = document.getElementById('inp-nb-url') as HTMLInputElement;
  nbUrlInp.value = settings.defaultNotebookUrl || '';
  document
    .getElementById('nb-guide')
    ?.classList.toggle('hidden', isValidNotebookLMUrl(nbUrlInp.value));

  (document.getElementById('chk-exp-trans') as HTMLInputElement).checked =
    settings.exportIncludeTranslation !== false;
  (document.getElementById('chk-exp-pinyin') as HTMLInputElement).checked = Boolean(
    settings.exportIncludePinyin
  );
}

function setupEventListeners(): void {
  const navBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.nav-btn'));
  const views = Array.from(document.querySelectorAll<HTMLElement>('.view'));
  navBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.view;
      if (target !== 'live') captionLookup?.close();
      navBtns.forEach((b) => b.classList.toggle('active', b === btn));
      views.forEach((v) => v.classList.toggle('active', v.id === `view-${target}`));
    });
  });

  document.getElementById('btn-theme-toggle')?.addEventListener('click', (e) => {
    const isLight = document.body.classList.toggle('theme-light');
    localStorage.setItem(THEME_KEY, isLight ? 'light' : 'dark');
    (e.currentTarget as HTMLButtonElement).textContent = isLight ? '🌙' : '☀️';
  });

  captionScrollEl.addEventListener('scroll', () => {
    const dist =
      captionScrollEl.scrollHeight - captionScrollEl.scrollTop - captionScrollEl.clientHeight;
    autoScroll = dist < 36;
    jumpBtnEl.classList.toggle('hidden', autoScroll || getViewedSession().segments.length === 0);
  });

  jumpBtnEl.addEventListener('click', () => {
    autoScroll = true;
    captionScrollEl.scrollTo({ top: captionScrollEl.scrollHeight, behavior: 'smooth' });
    jumpBtnEl.classList.add('hidden');
  });

  listenBtnEl.addEventListener('click', () => {
    if (isListening) {
      stopListening();
    } else {
      startListening().catch(() => {});
    }
  });

  document.getElementById('btn-demo')?.addEventListener('click', async () => {
    selectedSessionId = 'live';
    const samples = [
      '今天這堂課我們要討論人工智慧在醫療影像診斷上的實際應用。',
      '大家請看投影片第三頁，這裡比較了兩種神經網路模型的準確率跟延遲時間。'
    ];
    for (let i = 0; i < samples.length; i++) {
      await upsertAndTranslate(`demo-${Date.now()}-${i}`, samples[i], true);
    }
  });

  const selSession = document.getElementById('sel-session') as HTMLSelectElement;
  const renameBar = document.getElementById('rename-bar') as HTMLDivElement;
  const inpRename = document.getElementById('inp-rename') as HTMLInputElement;

  selSession.addEventListener('change', () => {
    captionLookup?.close();
    renameBar.classList.add('hidden');
    selectedSessionId = selSession.value;
    autoScroll = true;
    renderAllCaptions();
  });

  document.getElementById('btn-rename-session')?.addEventListener('click', () => {
    const cur = getViewedSession();
    inpRename.value = getResolvedTitle(cur);
    renameBar.classList.remove('hidden');
    inpRename.focus();
    inpRename.select();
  });

  const commitRename = async () => {
    const nextTitle = inpRename.value.trim();
    const cur = getViewedSession();
    if (nextTitle && cur) {
      const { active, archive } = await renameStoredSession(cur.id || 'live', nextTitle);
      if (active) activeSession = active;
      archiveSessions = archive;
      populateSessionSelect();
    }
    renameBar.classList.add('hidden');
  };

  document.getElementById('btn-rename-save')?.addEventListener('click', () => {
    commitRename().catch(() => {});
  });
  document.getElementById('btn-rename-cancel')?.addEventListener('click', () => {
    renameBar.classList.add('hidden');
  });

  document.getElementById('btn-new-session')?.addEventListener('click', async () => {
    if (activeSession.segments.length > 0) {
      await saveStoredSession(activeSession);
      archiveSessions = await getSessionArchive();
    }
    const now = Date.now();
    activeSession = {
      id: `class-${now}`,
      meetingCode: 'classroom',
      title: generateDefaultSessionTitle(now, archiveSessions),
      startedAt: now,
      updatedAt: now,
      segments: []
    };
    await saveStoredSession(activeSession);
    selectedSessionId = 'live';
    populateSessionSelect();
    renderAllCaptions();
  });

  document.getElementById('btn-delete-session')?.addEventListener('click', async () => {
    const cur = getViewedSession();
    if (!confirm(`Xoá buổi học "${getResolvedTitle(cur)}"?`)) return;
    if (cur.id === activeSession.id) {
      activeSession.segments = [];
      await saveStoredSession(activeSession);
    } else if (cur.id) {
      archiveSessions = await removeArchivedSession(cur.id);
      selectedSessionId = 'live';
    }
    populateSessionSelect();
    renderAllCaptions();
  });

  const saveAllSettings = async () => {
    const nextStt = (document.getElementById('sel-stt-mode') as HTMLSelectElement)
      .value as MobileSttMode;
    sttMode = nextStt;
    localStorage.setItem(STT_MODE_KEY, sttMode);

    const chkRawMic = document.getElementById('chk-raw-mic') as HTMLInputElement | null;
    if (chkRawMic) {
      rawMicEnabled = chkRawMic.checked;
      localStorage.setItem(RAW_MIC_KEY, rawMicEnabled ? '1' : '0');
      if (!rawMicEnabled) releaseRawMicStream();
    }

    const transMode = (document.getElementById('sel-trans-mode') as HTMLSelectElement)
      .value as TranslationEngineMode;
    const needsKey = transMode !== 'google_free' || sttMode === 'gemini_audio';
    document.getElementById('ai-key-box')?.classList.toggle('hidden', !needsKey);

    const fontSize = Number((document.getElementById('rng-font-size') as HTMLInputElement).value || 20);
    (document.getElementById('lbl-font-size') as HTMLSpanElement).textContent = String(fontSize);

    const glossFontSize = Number(
      (document.getElementById('rng-gloss-font-size') as HTMLInputElement | null)?.value || 11
    );
    const lblGlossSize = document.getElementById('lbl-gloss-font-size') as HTMLSpanElement | null;
    if (lblGlossSize) lblGlossSize.textContent = String(glossFontSize);

    const showSentenceTranslation =
      (document.getElementById('chk-show-sentence-trans') as HTMLInputElement | null)?.checked ?? true;
    const showInlineGloss =
      (document.getElementById('chk-show-inline-gloss') as HTMLInputElement | null)?.checked ?? true;
    const hideLookupThreshold = Number(
      (document.getElementById('sel-hsk-gloss-hide') as HTMLSelectElement | null)?.value ??
        settings.hideLookupThreshold ??
        150
    );
    document
      .getElementById('row-hsk-gloss-hide')
      ?.classList.toggle('hidden', !showInlineGloss);
    document
      .getElementById('row-gloss-font-size')
      ?.classList.toggle('hidden', !showInlineGloss);
    captionLookup?.close();

    settings = await saveSettings({
      sourceLang: (document.getElementById('sel-src-lang') as HTMLSelectElement).value,
      targetLang: (document.getElementById('sel-tgt-lang') as HTMLSelectElement).value,
      translationMode: transMode,
      geminiApiKey: (document.getElementById('inp-api-key') as HTMLInputElement).value.trim(),
      showPinyin: (document.getElementById('chk-pinyin') as HTMLInputElement).checked,
      hidePinyinThreshold: Number(
        (document.getElementById('sel-hsk-hide') as HTMLSelectElement).value || 0
      ),
      showSentenceTranslation,
      showInlineGloss,
      hideLookupThreshold,
      enableLevelColor: (document.getElementById('chk-high-color') as HTMLInputElement).checked,
      zhFontSize: fontSize,
      glossFontSize,
      liveModel: (document.getElementById('sel-live-model') as HTMLSelectElement).value,
      fallbackLiveModel: (document.getElementById('sel-fallback-model') as HTMLSelectElement).value,
      meetingContext: (document.getElementById('inp-context') as HTMLInputElement).value.trim(),
      sentencesPerBlock: Number(
        (document.getElementById('sel-sent-block') as HTMLSelectElement).value || 2
      ),
      defaultNotebookUrl: (document.getElementById('inp-nb-url') as HTMLInputElement).value.trim(),
      exportIncludeTranslation: (document.getElementById('chk-exp-trans') as HTMLInputElement).checked,
      exportIncludePinyin: (document.getElementById('chk-exp-pinyin') as HTMLInputElement).checked
    });

    processor.setConfig({
      minSentences: settings.sentencesPerBlock ?? 2,
      minUnits: settings.minBlockUnits ?? 12
    });
    document
      .getElementById('nb-guide')
      ?.classList.toggle('hidden', isValidNotebookLMUrl(settings.defaultNotebookUrl || ''));
    applyTypographyCss();
    updateLangPairPill();
    updateListenUI();
    renderAllCaptions();
  };

  [
    'sel-src-lang',
    'sel-tgt-lang',
    'sel-stt-mode',
    'chk-raw-mic',
    'sel-trans-mode',
    'inp-api-key',
    'chk-pinyin',
    'sel-hsk-hide',
    'chk-show-sentence-trans',
    'chk-show-inline-gloss',
    'sel-hsk-gloss-hide',
    'rng-gloss-font-size',
    'chk-high-color',
    'rng-font-size',
    'sel-live-model',
    'sel-fallback-model',
    'inp-context',
    'sel-sent-block',
    'inp-nb-url',
    'chk-exp-trans',
    'chk-exp-pinyin'
  ].forEach((id) => {
    const el = document.getElementById(id);
    el?.addEventListener('change', () => saveAllSettings().catch(() => {}));
    if (el instanceof HTMLInputElement && el.type === 'range') {
      el.addEventListener('input', () => saveAllSettings().catch(() => {}));
    }
  });

  document.getElementById('btn-test-key')?.addEventListener('click', async () => {
    const key = (document.getElementById('inp-api-key') as HTMLInputElement).value.trim();
    const out = document.getElementById('key-status') as HTMLDivElement;
    if (!key) {
      out.textContent = 'Vui lòng nhập API Key trước.';
      return;
    }
    out.textContent = 'Đang kiểm tra...';
    try {
      const res = await testGeminiApiKey(key, settings.liveModel || 'gemma-4-31b-it');
      out.textContent = `✅ Kết nối thành công [${res.usedModel}] (${res.latencyMs}ms)`;
    } catch (err) {
      out.textContent = `❌ Lỗi: ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  const exportFb = document.getElementById('export-feedback') as HTMLDivElement;
  const getExportOpts = () => ({
    includeTranslation: (document.getElementById('chk-exp-trans') as HTMLInputElement).checked,
    includePinyin: (document.getElementById('chk-exp-pinyin') as HTMLInputElement).checked
  });

  document.getElementById('btn-open-nb')?.addEventListener('click', async () => {
    const cur = getViewedSession();
    if (cur.segments.length === 0) {
      exportFb.textContent = 'Chưa có nội dung bài giảng nào để xuất.';
      return;
    }
    const url = normalizeNotebookLMUrl(
      (document.getElementById('inp-nb-url') as HTMLInputElement).value
    );
    const doc = buildNotebookLMSource({ ...cur, title: getResolvedTitle(cur) }, [], getExportOpts());
    const copied = await safeCopy(doc.content);
    const dest = isValidNotebookLMUrl(url) ? url : 'https://notebook.google.com/';
    window.open(dest, '_blank', 'noopener');
    exportFb.textContent = copied
      ? '✅ Đã sao chép toàn bộ bài giảng & mở NotebookLM — chỉ cần chọn "+ Thêm nguồn → Văn bản đã sao chép" rồi Dán!'
      : '⚠️ Đã mở NotebookLM nhưng không thể tự copy. Hãy bấm "Tải file .txt" để tải lên.';
  });

  document.getElementById('btn-copy-txt')?.addEventListener('click', async () => {
    const cur = getViewedSession();
    if (cur.segments.length === 0) {
      exportFb.textContent = 'Chưa có nội dung để copy.';
      return;
    }
    const txt = buildMarkdownExport({ ...cur, title: getResolvedTitle(cur) }, [], getExportOpts());
    const ok = await safeCopy(txt);
    exportFb.textContent = ok
      ? '✅ Đã sao chép toàn bộ bài giảng vào Clipboard.'
      : '❌ Không thể sao chép — hãy bấm "Tải file .txt".';
  });

  document.getElementById('btn-dl-txt')?.addEventListener('click', () => {
    const cur = getViewedSession();
    if (cur.segments.length === 0) {
      exportFb.textContent = 'Chưa có nội dung để tải.';
      return;
    }
    const resolvedTitle = getResolvedTitle(cur);
    const txt = buildMarkdownExport({ ...cur, title: resolvedTitle }, [], getExportOpts());
    const safeName = resolvedTitle.replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF_-]+/g, '-');
    downloadTxt(`${safeName}.txt`, txt);
    exportFb.textContent = '✅ Đã tải xuống file .txt.';
  });

  document.getElementById('btn-ai-summary')?.addEventListener('click', async () => {
    const cur = getViewedSession();
    const sumBox = document.getElementById('summary-box') as HTMLDivElement;
    if (cur.segments.length === 0) {
      exportFb.textContent = 'Chưa có bài giảng để tóm tắt.';
      return;
    }
    sumBox.classList.remove('hidden');
    sumBox.textContent = '⏳ Đang tổng hợp biên bản bài giảng...';
    try {
      const summary = await generateMeetingSummaryWithGemini(
        cur.segments,
        getResolvedTitle(cur),
        settings
      );
      cur.aiSummary = summary;
      await saveStoredSession(cur);
      sumBox.textContent = summary;
    } catch (err) {
      sumBox.textContent = `❌ ${err instanceof Error ? err.message : String(err)}`;
    }
  });
}

initApp().catch((err) => console.error('Mobile PWA init error:', err));
