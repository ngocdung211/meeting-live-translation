import { languageLabel, usesTraditionalChinese } from './i18n';
import { CaptionLookup } from '../shared/caption-lookup';
import { CaptionTokenRenderer } from '../shared/caption-token-renderer';
import {
  buildMarkdownExport,
  buildNotebookLMSource,
  formatClockTime
} from '../shared/exporter';
import {
  computeChronologicalSessionTitles,
  formatLocalDateYYYYMMDD,
  formatLocalTimeHHMM,
  getNotebookExportStatus,
  getPendingNotebookLMPayload,
  saveSettings
} from '../shared/storage';
import {
  getHtmlLangTag,
  HOSTED_AI_UNCONFIGURED,
  isValidNotebookLMUrl,
  type MeetingSession,
  type NotebookExportStatus,
  normalizeNotebookLMUrl,
  type RuntimeMessage,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  type TranscriptSegment
} from '../shared/types';
import { type MicCaptureState, MicGroqController } from './mic-capture';
import type { SidePanelTab, WorkspaceStore } from './workspace-store';

export interface ReadingBlock {
  groupId: string;
  speaker: string;
  timestamp: number;
  sourceText: string;
  translatedText: string;
  segments: TranscriptSegment[];
}

const CJK_TRANS_END_RE = /[\u4e00-\u9fff\u3040-\u30ff\u3000-\u303f\uff00-\uffef]$/;
const CJK_TRANS_START_RE = /^[\u4e00-\u9fff\u3040-\u30ff]/;

export async function safeCopyText(text: string): Promise<boolean> {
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

/**
 * Groups consecutive segments from the same speaker into longer, comfortable reading paragraphs
 * inside the Side Panel (while keeping floating Meet overlay concise for fast live scanning).
 */
export function groupSegmentsForReading(segments: TranscriptSegment[]): ReadingBlock[] {
  const blocks: ReadingBlock[] = [];
  const MAX_GAP_MS = 60_000;
  const MAX_CHARS = 240;
  const MAX_SEGS_PER_BLOCK = 4;

  for (const seg of segments) {
    const prev = blocks[blocks.length - 1];
    const canMerge =
      prev &&
      prev.speaker === seg.speaker &&
      seg.timestamp - prev.segments[prev.segments.length - 1].timestamp <= MAX_GAP_MS &&
      prev.segments.length < MAX_SEGS_PER_BLOCK &&
      prev.sourceText.length < MAX_CHARS;

    if (canMerge) {
      const srcHasCjk = /[\u4e00-\u9fff\u3040-\u30ff]/.test(prev.sourceText);
      const srcJoiner = srcHasCjk ? '' : ' ';
      prev.sourceText = `${prev.sourceText}${srcJoiner}${seg.sourceText}`.trim();
      const nextTrans = seg.translatedText?.trim() || '';
      if (nextTrans) {
        const prevTrans = prev.translatedText.trim();
        if (!prevTrans) {
          prev.translatedText = nextTrans;
        } else {
          const transJoiner =
            CJK_TRANS_END_RE.test(prevTrans) || CJK_TRANS_START_RE.test(nextTrans) ? '' : ' ';
          prev.translatedText = `${prevTrans}${transJoiner}${nextTrans}`;
        }
      }
      prev.segments.push(seg);
    } else {
      blocks.push({
        groupId: seg.id,
        speaker: seg.speaker,
        timestamp: seg.timestamp,
        sourceText: seg.sourceText,
        translatedText: seg.translatedText || '',
        segments: [seg]
      });
    }
  }

  return blocks;
}

function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface LiveCaptionsTabController extends SidePanelTab {
  setup(): void;
  loadSessionState(): Promise<void>;
  refreshMeetStatus(): Promise<void>;
  closeLookup(): void;
  renderAll(): void;
  updateExportButtonsState(): void;
  populateSessionSelectors(): void;
  updateLiveStatusBar(): void;
  refreshReadings(): Promise<void>;
}

export interface LiveCaptionsTabOptions {
  onNeedGroqKey: () => void;
}

/**
 * Stateful Side Panel Live Session controller owning transcript rendering via
 * CaptionTokenRenderer, CaptionLookup lifecycle, Mic capture, session archive/rename/clear,
 * and NotebookLM / file export actions.
 */
export function createLiveCaptionsTab(
  store: WorkspaceStore,
  options: LiveCaptionsTabOptions
): LiveCaptionsTabController {
  const listEl = document.getElementById('transcript-list') as HTMLDivElement;
  const badgeCountEl = document.getElementById('badge-count') as HTMLSpanElement;
  const jumpBtnEl = document.getElementById('btn-jump-bottom') as HTMLButtonElement;
  const summaryBoxEl = document.getElementById('summary-output') as HTMLDivElement;
  const exportStatusEl = document.getElementById('export-status') as HTMLDivElement;
  const exportEmptyHintEl = document.getElementById('export-empty-hint') as HTMLDivElement;

  const captionTokenRenderer = new CaptionTokenRenderer({ prefix: 'seg' });
  const captionLookup = new CaptionLookup(listEl, document.body, () => store.getSettings());
  const explanations = new Map<string, string>();

  let activeLiveSession: MeetingSession | null = null;
  let summaryPending = false;
  let archivedSessions: MeetingSession[] = [];
  let selectedTranscriptSessionId = 'live';
  let searchQuery = '';
  let autoScroll = true;
  let meetTabStatus: {
    hasMeetTab: boolean;
    inRoom: boolean;
    captionDetected: boolean;
    meetingCode: string;
    platform: 'meet' | 'teams' | 'zoom' | 'youtube';
  } = {
    hasMeetTab: false,
    inRoom: false,
    captionDetected: false,
    meetingCode: '',
    platform: 'meet'
  };
  let micCaptureState: MicCaptureState = 'idle';
  let micCaptureError = '';
  let micSeq = 0;
  let micController: MicGroqController | null = null;
  let meetStatusTimer: ReturnType<typeof setInterval> | null = null;
  const NOTEBOOK_STATUS_MAX_AGE_MS = 5 * 60 * 1000;
  let sawLiveNotebookStatus = false;
  let lastNotebookExportContent = '';
  let lastNotebookExportSession: MeetingSession | null = null;

  const getViewedSession = (selectorValue = selectedTranscriptSessionId): MeetingSession | null => {
    if (selectorValue === 'live' || !selectorValue) {
      return activeLiveSession;
    }
    if (activeLiveSession?.id === selectorValue) {
      return activeLiveSession;
    }
    return archivedSessions.find((s) => s.id === selectorValue) || activeLiveSession;
  };

  const resolveSessionTitleMap = (): Map<string, string> =>
    computeChronologicalSessionTitles(activeLiveSession, archivedSessions);

  const getSessionDisplayTitle = (s: MeetingSession, titleMap?: Map<string, string>): string => {
    const map = titleMap || resolveSessionTitleMap();
    const key = s.id || `${s.meetingCode}-${s.startedAt}`;
    return (
      map.get(key) ||
      s.title?.trim() ||
      `${formatLocalDateYYYYMMDD(s.startedAt)} ${formatLocalTimeHHMM(s.startedAt)} #1`
    );
  };

  const updateMicControls = (): void => {
    const micBtn = document.getElementById('btn-mic-listen') as HTMLButtonElement | null;
    const emptyMicBtn = document.getElementById('btn-empty-mic-listen') as HTMLButtonElement | null;
    const levelBar = document.getElementById('mic-level-bar');
    const active = micCaptureState === 'listening' || micCaptureState === 'transcribing';

    if (micBtn) {
      micBtn.textContent = active ? store.t('btnMicStop') : store.t('btnMicStart');
      micBtn.classList.toggle('mic-active', active);
    }
    if (emptyMicBtn) {
      emptyMicBtn.textContent = active ? store.t('btnMicStop') : store.t('btnMicStart');
    }
    levelBar?.classList.toggle('hidden', !active);
  };

  const updateLiveStatusBar = (): void => {
    const pairEl = document.getElementById('lbl-lang-pair');
    const statusEl = document.getElementById('lbl-live-status');
    const startBtn = document.getElementById('btn-start-meet-cc') as HTMLButtonElement | null;
    const settings = store.getSettings();

    const isEn = settings.uiLocale === 'en';
    const srcObj = SOURCE_LANGUAGES.find((l) => l.code === settings.sourceLang);
    const tgtObj = TARGET_LANGUAGES.find((l) => l.code === settings.targetLang);
    const srcLabel = srcObj ? languageLabel(srcObj, settings.uiLocale) : settings.sourceLang;
    const tgtLabel = tgtObj ? languageLabel(tgtObj, settings.uiLocale) : settings.targetLang;
    if (pairEl) {
      pairEl.textContent = `${srcLabel} → ${tgtLabel}`;
    }

    const segments = activeLiveSession?.segments || [];
    const latest = segments.at(-1);
    const retryBtn = document.getElementById('btn-retry-translation');
    retryBtn?.classList.toggle('hidden', !segments.some((seg) => seg.status === 'error'));
    if (statusEl) {
      if (micCaptureState === 'error' && micCaptureError) {
        statusEl.textContent = `${store.t('statusMicError')}${micCaptureError}`;
      } else if (micCaptureState === 'transcribing') {
        statusEl.textContent = store.t('statusMicTranscribing');
      } else if (micCaptureState === 'listening') {
        statusEl.textContent = store.t('statusMicListening');
      } else if (latest?.status === 'error') {
        statusEl.textContent = store.t('statusTranslationError');
      } else if (
        settings.translationMode !== 'google_free' &&
        latest?.status === 'done' &&
        latest.engine === 'google_fast'
      ) {
        statusEl.textContent = store.t('statusGoogleFallback');
      } else if (meetTabStatus.captionDetected || segments.length) {
        statusEl.textContent = store.t('statusLive');
      } else if (meetTabStatus.inRoom) {
        statusEl.textContent =
          meetTabStatus.platform === 'youtube'
            ? isEn
              ? 'YouTube captions (CC) are off'
              : 'Chưa bật phụ đề (CC) trên YouTube'
            : store.t('statusMeetCcOff');
      } else if (!meetTabStatus.hasMeetTab) {
        statusEl.textContent = store.t('statusNoMeet');
      } else {
        statusEl.textContent = store.t('statusWaiting');
      }
    }

    if (startBtn) {
      if (meetTabStatus.hasMeetTab) {
        startBtn.textContent =
          meetTabStatus.platform === 'youtube'
            ? isEn
              ? 'Turn on YouTube CC'
              : 'Bật phụ đề YouTube'
            : store.t('btnToggleMeetCC');
      } else {
        startBtn.textContent = store.t('btnStartDemo');
      }
    }
    updateMicControls();
  };

  const refreshMeetStatus = async (): Promise<void> => {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_MEET_STATUS' });
      if (res?.ok) {
        meetTabStatus = {
          hasMeetTab: Boolean(res.hasMeetTab),
          inRoom: Boolean(res.inRoom),
          captionDetected: Boolean(res.captionDetected),
          meetingCode: res.meetingCode || '',
          platform:
            res.platform === 'youtube' || res.platform === 'teams' || res.platform === 'zoom'
              ? res.platform
              : 'meet'
        };
        updateLiveStatusBar();
      }
    } catch {
      // Ignore when background not ready
    }
  };

  const updateHeaderMeta = (): void => {
    const count = activeLiveSession?.segments.length || 0;
    badgeCountEl.textContent = String(count);
  };

  const updateExportButtonsState = (): void => {
    const expSessionSel = document.getElementById('sel-export-session') as HTMLSelectElement | null;
    const targetSession = getViewedSession(expSessionSel?.value || 'live');
    const hasSegments = Boolean(targetSession && targetSession.segments.length > 0);

    const sendBtn = document.getElementById('btn-send-notebooklm') as HTMLButtonElement | null;
    const dlBtn = document.getElementById('btn-download-md') as HTMLButtonElement | null;
    const copyBtn = document.getElementById('btn-copy-all') as HTMLButtonElement | null;
    const sumBtn = document.getElementById('btn-generate-summary') as HTMLButtonElement | null;
    const clearBtn = document.getElementById('btn-clear') as HTMLButtonElement | null;

    if (sendBtn) sendBtn.disabled = !hasSegments;
    if (dlBtn) dlBtn.disabled = !hasSegments;
    if (copyBtn) copyBtn.disabled = !hasSegments;
    if (sumBtn) {
      sumBtn.disabled = summaryPending || !hasSegments || HOSTED_AI_UNCONFIGURED;
      if (HOSTED_AI_UNCONFIGURED) sumBtn.textContent = store.t('summaryUnavailable');
    }

    const viewedTranscript = getViewedSession(selectedTranscriptSessionId);
    if (clearBtn) {
      clearBtn.disabled = !viewedTranscript || viewedTranscript.segments.length === 0;
    }

    exportEmptyHintEl?.classList.toggle('hidden', hasSegments);
  };

  const populateSessionSelectors = (): void => {
    const histSel = document.getElementById('sel-session-history') as HTMLSelectElement;
    const expSel = document.getElementById('sel-export-session') as HTMLSelectElement;
    const prevHistVal = histSel.value || 'live';
    const prevExpVal = expSel.value || 'live';
    const isEn = store.getLocale() === 'en';
    const titleMap = resolveSessionTitleMap();

    const buildOpts = (sel: HTMLSelectElement, keepVal: string) => {
      sel.innerHTML = '';
      const liveCount = activeLiveSession?.segments.length || 0;
      const now = Date.now();
      const liveTitle = activeLiveSession
        ? getSessionDisplayTitle(activeLiveSession, titleMap)
        : `${formatLocalDateYYYYMMDD(now)} ${formatLocalTimeHHMM(now)} #1`;
      const liveOpt = document.createElement('option');
      liveOpt.value = 'live';
      liveOpt.textContent = isEn
        ? `${liveTitle} (${liveCount} lines)`
        : `${liveTitle} (${liveCount} câu)`;
      sel.appendChild(liveOpt);

      for (const s of archivedSessions) {
        if (activeLiveSession && s.id === activeLiveSession.id) continue;
        const opt = document.createElement('option');
        opt.value = s.id || s.meetingCode;
        const title = getSessionDisplayTitle(s, titleMap);
        opt.textContent = isEn
          ? `${title} (${s.segments.length} lines)`
          : `${title} (${s.segments.length} câu)`;
        sel.appendChild(opt);
      }

      if (Array.from(sel.options).some((o) => o.value === keepVal)) {
        sel.value = keepVal;
      }
    };

    buildOpts(histSel, prevHistVal);
    buildOpts(expSel, prevExpVal);
    updateExportButtonsState();
  };

  const updateBlockTranslation = (translationEl: HTMLElement, block: ReadingBlock): void => {
    const settings = store.getSettings();
    const hasError = !block.translatedText && block.segments.some((seg) => seg.status === 'error');
    const langTag = block.translatedText
      ? getHtmlLangTag(settings.targetLang)
      : hasError
        ? store.getLocale()
        : '';
    if (langTag) {
      translationEl.setAttribute('lang', langTag);
    } else {
      translationEl.removeAttribute('lang');
    }
    translationEl.classList.toggle('hidden', settings.showSentenceTranslation === false);
    translationEl.textContent =
      block.translatedText || (hasError ? store.t('translationUnavailable') :
        block.segments.every(segment => segment.status === 'local')
          ? usesTraditionalChinese(store.getLocale()) ? '僅顯示原文字幕 · 設定'
            : (store.getLocale() === 'en' ? 'Original captions only · Settings' : 'Chỉ hiện phụ đề gốc · Cài đặt')
          : '...');
  };

  const renderBlockBodyContent = (bodyEl: HTMLElement, block: ReadingBlock): void => {
    captionTokenRenderer.render(bodyEl, block.sourceText, store.getSettings(), (doc, text) => {
      const srcEl = doc.createElement('div');
      srcEl.style.fontSize = '14px';
      srcEl.style.color = '#334155';
      srcEl.style.lineHeight = '1.5';
      srcEl.textContent = text;
      return srcEl;
    });

    let translation = bodyEl.querySelector<HTMLElement>('.seg-vi');
    if (!translation) {
      translation = document.createElement('div');
      translation.className = 'seg-vi';
      bodyEl.appendChild(translation);
    }
    updateBlockTranslation(translation, block);
  };

  const getBlockContentSig = (block: ReadingBlock): string =>
    `${store.getSettings().targetLang || ''}||${block.sourceText}||${block.translatedText}||${block.segments.some((seg) => seg.status === 'error')}`;

  const patchReadingBlockCard = (card: HTMLElement, block: ReadingBlock): void => {
    const sig = getBlockContentSig(block);
    if (card.dataset.contentSig !== sig) {
      const bodyEl = card.querySelector<HTMLElement>('.seg-body');
      if (bodyEl && card.dataset.copySource !== block.sourceText) {
        renderBlockBodyContent(bodyEl, block);
      } else {
        // Keep dictionary anchors and keyboard focus when only the translation changes.
        const translationEl = bodyEl?.querySelector<HTMLElement>('.seg-vi');
        if (translationEl) updateBlockTranslation(translationEl, block);
      }
      card.dataset.contentSig = sig;
      card.dataset.copySource = block.sourceText;
      card.dataset.copyTrans = block.translatedText;
    }

    const exp = explanations.get(block.groupId);
    let expEl = card.querySelector<HTMLElement>('.seg-explain');
    if (exp) {
      if (!expEl) {
        expEl = document.createElement('div');
        expEl.className = 'seg-explain';
        card.appendChild(expEl);
      }
      expEl.textContent = exp;
    } else if (expEl) {
      expEl.remove();
    }
  };

  const buildReadingBlockCard = (
    block: ReadingBlock,
    idx: number,
    allVisible: ReadingBlock[]
  ): HTMLElement => {
    const card = document.createElement('div');
    card.className = 'seg-card';
    card.dataset.groupId = block.groupId;
    card.dataset.contentSig = getBlockContentSig(block);
    card.dataset.copySource = block.sourceText;
    card.dataset.copyTrans = block.translatedText;

    const top = document.createElement('div');
    top.className = 'seg-top';

    const leftMeta = document.createElement('span');
    const timeStr = formatClockTime(block.timestamp);
    leftMeta.innerHTML = `<span class="seg-speaker">${escapeHtml(block.speaker)}</span> • ${timeStr}`;

    const actions = document.createElement('div');
    actions.className = 'seg-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'mini-btn';
    copyBtn.textContent = store.t('btnCopy');
    copyBtn.addEventListener('click', async () => {
      const src = card.dataset.copySource || block.sourceText;
      const tr = card.dataset.copyTrans || block.translatedText;
      const ok = await safeCopyText(`${src}\n${tr}`);
      if (ok) {
        copyBtn.textContent = store.t('btnCopied');
        setTimeout(() => {
          copyBtn.textContent = store.t('btnCopy');
        }, 1200);
      } else {
        copyBtn.textContent = store.t('btnCopyFail');
      }
    });

    const explainBtn = document.createElement('button');
    explainBtn.type = 'button';
    explainBtn.className = 'mini-btn';
    explainBtn.hidden = HOSTED_AI_UNCONFIGURED;
    explainBtn.textContent = store.t('btnExplain');
    explainBtn.addEventListener('click', async () => {
      explainBtn.disabled = true;
      explainBtn.textContent = '...';
      const ctx = allVisible
        .slice(Math.max(0, idx - 2), idx + 1)
        .map((s) => `${s.speaker}: ${s.sourceText}`)
        .join('\n');
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'EXPLAIN_SEGMENT',
          sourceHosts: block.segments.map(segment => segment.sourceHost),
          segmentId: block.groupId,
          sourceText: card.dataset.copySource || block.sourceText,
          contextText: ctx
        });
        if (!res?.ok) throw new Error(res?.error || 'Error');
        explanations.set(block.groupId, res.explanation);
        patchReadingBlockCard(card, block);
      } catch (err) {
        explanations.set(
          block.groupId,
          `${store.getLocale() === 'en' ? 'Error' : 'Lỗi'}: ${err instanceof Error ? err.message : String(err)}`
        );
        patchReadingBlockCard(card, block);
      } finally {
        explainBtn.disabled = false;
        explainBtn.textContent = store.t('btnExplain');
      }
    });

    actions.append(copyBtn, explainBtn);
    top.append(leftMeta, actions);
    card.appendChild(top);

    const bodyEl = document.createElement('div');
    bodyEl.className = 'seg-body';
    renderBlockBodyContent(bodyEl, block);
    card.appendChild(bodyEl);

    const exp = explanations.get(block.groupId);
    if (exp) {
      const expEl = document.createElement('div');
      expEl.className = 'seg-explain';
      expEl.textContent = exp;
      card.appendChild(expEl);
    }

    return card;
  };

  /**
   * Incrementally reconciles reading blocks in `#transcript-list` keyed by `data-group-id`
   * so live updates preserve existing DOM cards and keyboard focus.
   */
  const renderTranscript = (forceRebuild = false): void => {
    const viewed = getViewedSession();
    const segments = viewed?.segments || [];
    const blocks = groupSegmentsForReading(segments);
    const filtered = searchQuery
      ? blocks.filter(
          (b) =>
            b.sourceText.toLowerCase().includes(searchQuery) ||
            b.translatedText.toLowerCase().includes(searchQuery) ||
            b.speaker.toLowerCase().includes(searchQuery)
        )
      : blocks;

    const emptyStateEl = document.getElementById('transcript-empty-state') as HTMLDivElement | null;
    const emptyTextEl = document.getElementById('transcript-empty-text') as HTMLParagraphElement | null;

    if (filtered.length === 0) {
      Array.from(listEl.querySelectorAll('.seg-card')).forEach((el) => el.remove());
      if (emptyStateEl) {
        emptyStateEl.classList.remove('hidden');
        if (emptyTextEl) {
          emptyTextEl.textContent = searchQuery
            ? store.t('emptySearch')
            : store.t('emptyTranscript');
        }
      }
      return;
    }

    emptyStateEl?.classList.add('hidden');

    if (forceRebuild) {
      Array.from(listEl.querySelectorAll('.seg-card')).forEach((el) => el.remove());
    }

    const existingById = new Map<string, HTMLElement>();
    listEl.querySelectorAll<HTMLElement>('.seg-card[data-group-id]').forEach((el) => {
      const id = el.dataset.groupId;
      if (id) existingById.set(id, el);
    });

    const keepIds = new Set(filtered.map((b) => b.groupId));
    for (const [id, el] of existingById.entries()) {
      if (!keepIds.has(id)) {
        el.remove();
        existingById.delete(id);
      }
    }

    filtered.forEach((block, idx) => {
      const existing = existingById.get(block.groupId);
      if (existing) {
        patchReadingBlockCard(existing, block);
      } else {
        const card = buildReadingBlockCard(block, idx, filtered);
        listEl.appendChild(card);
      }
    });

    if (autoScroll && !searchQuery && selectedTranscriptSessionId === 'live') {
      listEl.scrollTop = listEl.scrollHeight;
    }
  };

  const renderAll = (): void => {
    updateHeaderMeta();
    updateLiveStatusBar();
    updateExportButtonsState();
    renderTranscript(true);
    renderExportSummary();
  };

  const renderExportSummary = (): void => {
    const selector = document.querySelector<HTMLSelectElement>('#sel-export-session');
    const viewed = getViewedSession(selector?.value || 'live');
    if (viewed?.aiSummary) {
      summaryBoxEl.classList.remove('hidden');
      summaryBoxEl.textContent = viewed.aiSummary;
    } else {
      summaryBoxEl.classList.add('hidden');
    }
  };

  const getExportOpts = () => {
    const expPinyinChk = document.getElementById('chk-export-pinyin') as HTMLInputElement | null;
    const expTransChk = document.getElementById('chk-export-translation') as HTMLInputElement | null;
    const settings = store.getSettings();
    return {
      includePinyin: expPinyinChk ? expPinyinChk.checked : Boolean(settings.exportIncludePinyin),
      includeTranslation: expTransChk ? expTransChk.checked : settings.exportIncludeTranslation !== false,
      locale: store.getLocale()
    };
  };

  const withResolvedTitle = (session: MeetingSession): MeetingSession => ({
    ...session,
    title: getSessionDisplayTitle(session)
  });

  const retryCopyLabel = (): string => {
    const locale = store.getLocale();
    return usesTraditionalChinese(locale)
      ? '重新複製'
      : locale === 'en'
        ? 'Retry Copy'
        : 'Sao chép lại';
  };

  const showExportStatus = (msg: string, isWarn = false): void => {
    exportStatusEl.textContent = msg;
    exportStatusEl.className = `status-note ${isWarn ? 'warn' : ''}`.trim();
  };

  const renderExportStatusNote = (
    msg: string,
    variant: 'success' | 'progress' | 'fallback' | 'error',
    actions?: { label: string; onClick: () => void }[]
  ): void => {
    exportStatusEl.innerHTML = '';
    const variantClass =
      variant === 'progress'
        ? 'progress'
        : variant === 'fallback'
          ? 'warn'
          : variant === 'error'
            ? 'warn error'
            : '';
    exportStatusEl.className = `status-note ${variantClass}`.trim();
    const textDiv = document.createElement('div');
    textDiv.textContent = msg;
    exportStatusEl.appendChild(textDiv);

    if (actions && actions.length > 0) {
      const actRow = document.createElement('div');
      actRow.className = 'status-actions';
      for (const act of actions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sample-link-btn';
        btn.textContent = act.label;
        btn.addEventListener('click', act.onClick);
        actRow.appendChild(btn);
      }
      exportStatusEl.appendChild(actRow);
    }
  };

  const showExportStatusWithActions = (
    msg: string,
    isWarn: boolean,
    actions?: { label: string; onClick: () => void }[]
  ): void => {
    renderExportStatusNote(msg, isWarn ? 'fallback' : 'success', actions);
  };

  const downloadSessionTxt = (targetSession: MeetingSession): void => {
    const resolved = withResolvedTitle(targetSession);
    const txt = buildMarkdownExport(resolved, [], getExportOpts());
    const datePart = new Date(resolved.startedAt).toISOString().slice(0, 10);
    downloadTextFile(`meet-${resolved.meetingCode}-${datePart}.txt`, txt);
    showExportStatus(
      store.getLocale() === 'en' ? 'Downloaded .txt file.' : 'Đã tải xuống file văn bản (.txt).'
    );
  };

  const buildNotebookRecoveryActions = () => [
    {
      label: retryCopyLabel(),
      onClick: () => {
        void (async () => {
          const isEn = store.getLocale() === 'en';
          const expSessionSel = document.getElementById('sel-export-session') as HTMLSelectElement | null;
          const viewed = getViewedSession(expSessionSel?.value || 'live');
          let content = lastNotebookExportContent;
          if (!content && viewed && viewed.segments.length > 0) {
            content = buildNotebookLMSource(withResolvedTitle(viewed), [], getExportOpts()).content;
          }
          if (!content) {
            const pending = await getPendingNotebookLMPayload().catch(() => null);
            if (pending && pending.kind !== 'vocabulary' && pending.content) {
              content = pending.content;
            }
          }
          if (!content) return;
          const ok = await safeCopyText(content);
          if (ok) {
            showExportStatus(
              isEn ? 'Copied to clipboard!' : 'Đã sao chép thành công vào bộ nhớ!'
            );
          }
        })();
      }
    },
    {
      label: store.t('btnDownloadTxt'),
      onClick: () => {
        void (async () => {
          const expSessionSel = document.getElementById('sel-export-session') as HTMLSelectElement | null;
          const targetSession =
            lastNotebookExportSession && lastNotebookExportSession.segments.length > 0
              ? lastNotebookExportSession
              : getViewedSession(expSessionSel?.value || 'live');
          if (targetSession && targetSession.segments.length > 0) {
            downloadSessionTxt(targetSession);
            return;
          }
          const pending = await getPendingNotebookLMPayload().catch(() => null);
          if (pending && pending.kind !== 'vocabulary' && pending.content) {
            downloadTextFile(`meet-${pending.meetingCode || 'transcript'}.txt`, pending.content);
            showExportStatus(
              store.getLocale() === 'en'
                ? 'Downloaded .txt file.'
                : 'Đã tải xuống file văn bản (.txt).'
            );
          }
        })();
      }
    }
  ];

  const renderNotebookExportStatus = (status: NotebookExportStatus): void => {
    if (status.kind !== 'captions') return;
    if (status.state === 'fallback' || status.state === 'error') {
      renderExportStatusNote(status.message, status.state, buildNotebookRecoveryActions());
      return;
    }
    renderExportStatusNote(status.message, status.state);
  };

  const triggerToggleMeetOrDemo = async (): Promise<void> => {
    if (meetTabStatus.hasMeetTab) {
      const res = await chrome.runtime.sendMessage({ type: 'TOGGLE_MEET_CC' }).catch(() => null);
      if (!res?.ok) {
        await chrome.runtime.sendMessage({ type: 'INJECT_DEMO_CAPTIONS' }).catch(() => {});
      } else {
        setTimeout(() => void refreshMeetStatus(), 800);
      }
    } else {
      await chrome.runtime.sendMessage({ type: 'INJECT_DEMO_CAPTIONS' }).catch(() => {});
    }
  };

  const setupTranscriptActions = (): void => {
    const histSel = document.getElementById('sel-session-history') as HTMLSelectElement;
    const renameRow = document.getElementById('session-rename-row') as HTMLDivElement | null;
    const renameInp = document.getElementById('inp-rename-session') as HTMLInputElement | null;

    const closeRenameRow = () => {
      renameRow?.classList.add('hidden');
    };

    const commitRename = async () => {
      const newTitle = (renameInp?.value || '').trim();
      const viewed = getViewedSession();
      if (!newTitle || !viewed) {
        closeRenameRow();
        return;
      }
      const targetId =
        selectedTranscriptSessionId === 'live'
          ? viewed.id || 'live'
          : viewed.id || selectedTranscriptSessionId;
      const res = await chrome.runtime
        .sendMessage({ type: 'RENAME_SESSION', sessionId: targetId, title: newTitle })
        .catch(() => null);
      if (res?.ok) {
        if (res.session) activeLiveSession = res.session;
        if (Array.isArray(res.archive)) archivedSessions = res.archive;
        populateSessionSelectors();
      }
      closeRenameRow();
    };

    document.getElementById('btn-rename-session')?.addEventListener('click', () => {
      const viewed = getViewedSession();
      if (!viewed || !renameRow || !renameInp) return;
      renameInp.value = getSessionDisplayTitle(viewed);
      renameRow.classList.remove('hidden');
      renameInp.focus();
      renameInp.select();
    });

    document.getElementById('btn-rename-save')?.addEventListener('click', () => {
      void commitRename();
    });
    document.getElementById('btn-rename-cancel')?.addEventListener('click', closeRenameRow);
    renameInp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void commitRename();
      } else if (e.key === 'Escape') {
        closeRenameRow();
      }
    });

    histSel.addEventListener('change', () => {
      closeRenameRow();
      selectedTranscriptSessionId = histSel.value;
      renderTranscript(true);
      updateExportButtonsState();
    });

    const searchInp = document.getElementById('search-input') as HTMLInputElement;
    searchInp.addEventListener('input', () => {
      searchQuery = searchInp.value.trim().toLowerCase();
      renderTranscript(true);
    });

    const retryButton = document.getElementById('btn-retry-translation') as HTMLButtonElement;
    retryButton.addEventListener('click', async () => {
      retryButton.disabled = true;
      try {
        await chrome.runtime.sendMessage({ type: 'RETRY_TRANSLATION' });
      } catch (error) {
        console.warn('Retry translation failed:', error);
      } finally {
        retryButton.disabled = false;
      }
    });

    document.getElementById('btn-start-meet-cc')?.addEventListener('click', () => {
      void triggerToggleMeetOrDemo();
    });

    const toggleMicListening = async () => {
      if (micController?.isRunning()) {
        micController.stop();
        return;
      }
      const groqKey = (store.getSettings().groqApiKey || '').trim();
      if (!groqKey) {
        options.onNeedGroqKey();
        return;
      }
      await micController?.start();
    };

    document.getElementById('btn-mic-listen')?.addEventListener('click', () => {
      void toggleMicListening();
    });

    document.getElementById('btn-empty-mic-listen')?.addEventListener('click', () => {
      void toggleMicListening();
    });

    document.getElementById('btn-empty-toggle-cc')?.addEventListener('click', () => {
      void triggerToggleMeetOrDemo();
    });

    document.getElementById('btn-try-sample')?.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'INJECT_DEMO_CAPTIONS' }).catch(() => {});
    });

    document.getElementById('btn-clear')?.addEventListener('click', async () => {
      const viewed = getViewedSession();
      if (!viewed) return;

      const isEn = store.getLocale() === 'en';
      if (selectedTranscriptSessionId !== 'live' && viewed.id) {
        if (
          !confirm(
            isEn ? 'Delete this archived session?' : 'Xoá phiên họp đã lưu này khỏi lịch sử?'
          )
        ) {
          return;
        }
        const res = await chrome.runtime.sendMessage({
          type: 'DELETE_ARCHIVED_SESSION',
          sessionId: viewed.id
        });
        if (Array.isArray(res?.archive)) archivedSessions = res.archive;
        selectedTranscriptSessionId = 'live';
        populateSessionSelectors();
        renderAll();
        return;
      }

      if (viewed.segments.length === 0) return;
      if (!confirm(isEn ? 'Clear captions in current session?' : 'Xoá phụ đề của phiên hiện tại?')) {
        return;
      }
      explanations.clear();
      const res = await chrome.runtime.sendMessage({ type: 'CLEAR_SESSION' });
      if (res?.ok) {
        activeLiveSession = res.session;
        populateSessionSelectors();
        renderAll();
      }
    });

    listEl.addEventListener('scroll', () => {
      const distanceToBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
      autoScroll = distanceToBottom < 65;
      jumpBtnEl.classList.toggle('hidden', autoScroll);
    });

    jumpBtnEl.addEventListener('click', () => {
      autoScroll = true;
      listEl.scrollTop = listEl.scrollHeight;
      jumpBtnEl.classList.add('hidden');
    });
  };

  const setupExportActions = (): void => {
    const sendNblmBtn = document.getElementById('btn-send-notebooklm') as HTMLButtonElement;
    const alsoDlChk = document.getElementById('chk-also-download-md') as HTMLInputElement;
    const expTransChk = document.getElementById('chk-export-translation') as HTMLInputElement;
    const expPinyinChk = document.getElementById('chk-export-pinyin') as HTMLInputElement;
    const expSessionSel = document.getElementById('sel-export-session') as HTMLSelectElement;
    const savedSel = document.getElementById('sel-saved-notebooks') as HTMLSelectElement;
    const urlInp = document.getElementById('inp-default-notebook-url') as HTMLInputElement;

    expSessionSel.addEventListener('change', () => {
      updateExportButtonsState();
      renderExportSummary();
    });

    document.getElementById('btn-export-try-sample')?.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'INJECT_DEMO_CAPTIONS' }).catch(() => {});
    });

    expTransChk.addEventListener('change', () => {
      saveSettings({ exportIncludeTranslation: expTransChk.checked }).catch(() => {});
    });
    expPinyinChk.addEventListener('change', () => {
      saveSettings({ exportIncludePinyin: expPinyinChk.checked }).catch(() => {});
    });

    const defaultNbGuideEl = document.getElementById('default-nb-guide') as HTMLDivElement;

    const updateDefaultNbGuideVisibility = () => {
      const hasLink = isValidNotebookLMUrl(urlInp.value);
      defaultNbGuideEl?.classList.toggle('hidden', hasLink);
    };

    savedSel.addEventListener('change', async () => {
      if (savedSel.value) {
        urlInp.value = savedSel.value;
        updateDefaultNbGuideVisibility();
        await saveSettings({ defaultNotebookUrl: savedSel.value });
      }
    });

    urlInp.addEventListener('input', updateDefaultNbGuideVisibility);
    urlInp.addEventListener('change', async () => {
      updateDefaultNbGuideVisibility();
      await saveSettings({ defaultNotebookUrl: urlInp.value.trim() });
    });

    const executeNotebookLMSend = async (useSampleIfEmpty = false) => {
      const isEn = store.getLocale() === 'en';
      const rawTargetSession = getViewedSession(expSessionSel.value);
      const targetSession = rawTargetSession ? withResolvedTitle(rawTargetSession) : null;
      const typedUrl = normalizeNotebookLMUrl(urlInp.value);
      const hasValidTypedUrl = isValidNotebookLMUrl(typedUrl);

      if (!hasValidTypedUrl) {
        updateDefaultNbGuideVisibility();
        urlInp.focus();
        showExportStatus(
          isEn
            ? 'Please set your Default Notebook URL first using the 2 steps above.'
            : 'Bạn chưa gắn link Notebook mặc định! Hãy làm theo 2 bước hướng dẫn màu xanh ở trên để dán link Notebook.',
          true
        );
        return;
      }

      if ((!targetSession || targetSession.segments.length === 0) && !useSampleIfEmpty) {
        updateExportButtonsState();
        return;
      }

      sawLiveNotebookStatus = true;
      sendNblmBtn.disabled = true;
      const exportOptions = getExportOpts();
      let copiedToClipboard = false;
      let lastContent = '';
      try {
        if (targetSession && targetSession.segments.length > 0) {
          const localPreview = buildNotebookLMSource(targetSession, [], exportOptions);
          lastContent = localPreview.content;
          lastNotebookExportContent = lastContent;
          lastNotebookExportSession = targetSession;
          copiedToClipboard = await safeCopyText(localPreview.content);
        }

        await saveSettings({
          notebookTargetMode: 'saved_notebook',
          defaultNotebookUrl: typedUrl
        });

        const res = await chrome.runtime.sendMessage({
          type: 'PREPARE_NOTEBOOKLM',
          sessionId: targetSession?.id,
          meetingCode: targetSession?.meetingCode,
          sessionSnapshot:
            targetSession && targetSession.segments.length > 0 ? targetSession : undefined,
          exportOptions,
          targetMode: 'saved_notebook',
          targetNotebookUrl: typedUrl,
          useSampleIfEmpty
        });
        if (!res?.ok) {
          throw new Error(
            res?.error ||
              (isEn ? 'Failed to prepare NotebookLM payload' : 'Không thể chuẩn bị dữ liệu NotebookLM')
          );
        }

        lastContent = res.content || lastContent;
        lastNotebookExportContent = lastContent;
        if (targetSession) lastNotebookExportSession = targetSession;
        if (!copiedToClipboard && res.content) {
          copiedToClipboard = await safeCopyText(res.content);
        }
        if (alsoDlChk.checked && res.mdContent) {
          downloadTextFile(res.fileName || 'meet-transcript.txt', res.mdContent);
        }

        if (copiedToClipboard) {
          showExportStatus(
            isEn
              ? 'Copied to clipboard & opened NotebookLM for auto-upload (press Cmd+V / Ctrl+V if auto-upload fails).'
              : 'Đã sao chép vào bộ nhớ & mở trang Notebook mới để tự động tải lên (nếu tải tự động lỗi, nhấn Cmd+V / Ctrl+V để dán).'
          );
        } else {
          showExportStatusWithActions(
            isEn
              ? 'Opened NotebookLM, but automatic clipboard copy failed. Retry copy or download .txt instead.'
              : 'Đã mở NotebookLM, nhưng không thể tự sao chép vào bộ nhớ (Clipboard). Bạn có thể thử lại hoặc tải file .txt.',
            true,
            [
              {
                label: store.t('btnRetry'),
                onClick: async () => {
                  const ok = await safeCopyText(lastContent);
                  if (ok) {
                    showExportStatus(
                      isEn ? 'Copied to clipboard!' : 'Đã sao chép thành công vào bộ nhớ!'
                    );
                  }
                }
              },
              ...(targetSession
                ? [
                    {
                      label: store.t('btnDownloadTxt'),
                      onClick: () => downloadSessionTxt(targetSession)
                    }
                  ]
                : [])
            ]
          );
        }
      } catch (err) {
        if (targetSession && targetSession.segments.length > 0 && !copiedToClipboard) {
          const fallbackDoc = buildNotebookLMSource(targetSession, [], exportOptions);
          lastContent = fallbackDoc.content;
          copiedToClipboard = await safeCopyText(fallbackDoc.content);
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        if (copiedToClipboard) {
          showExportStatus(
            isEn
              ? `Copied transcript to clipboard. Please open NotebookLM and paste (${errMsg}).`
              : `Đã sao chép toàn bộ nội dung vào bộ nhớ (Clipboard). Vui lòng mở Notebook và nhấn Cmd+V / Ctrl+V để dán! (${errMsg})`,
            true
          );
        } else {
          showExportStatusWithActions(
            isEn
              ? `Failed to send and could not copy to clipboard (${errMsg}). Please retry or download .txt.`
              : `Gửi thất bại và không thể sao chép vào bộ nhớ (${errMsg}). Hãy bấm Thử lại hoặc Tải file .txt.`,
            true,
            [
              {
                label: store.t('btnRetry'),
                onClick: () => void executeNotebookLMSend(useSampleIfEmpty)
              },
              ...(targetSession
                ? [
                    {
                      label: store.t('btnDownloadTxt'),
                      onClick: () => downloadSessionTxt(targetSession)
                    }
                  ]
                : [])
            ]
          );
        }
      } finally {
        updateExportButtonsState();
      }
    };

    sendNblmBtn.addEventListener('click', () => {
      void executeNotebookLMSend(false);
    });

    document.getElementById('btn-download-md')?.addEventListener('click', () => {
      const targetSession = getViewedSession(expSessionSel.value);
      if (!targetSession || targetSession.segments.length === 0) return;
      downloadSessionTxt(targetSession);
    });

    const performCopyAll = async () => {
      const isEn = store.getLocale() === 'en';
      const targetSession = getViewedSession(expSessionSel.value);
      if (!targetSession || targetSession.segments.length === 0) return;
      const text = buildMarkdownExport(targetSession, [], getExportOpts());
      const ok = await safeCopyText(text);
      if (ok) {
        showExportStatus(
          isEn
            ? 'Copied full transcript to clipboard.'
            : 'Đã sao chép toàn bộ phụ đề vào Clipboard.'
        );
      } else {
        showExportStatusWithActions(
          isEn
            ? 'Could not copy to clipboard. Please retry or download .txt.'
            : 'Không thể sao chép vào Clipboard. Hãy bấm Thử lại hoặc Tải file .txt.',
          true,
          [
            { label: store.t('btnRetry'), onClick: () => void performCopyAll() },
            {
              label: store.t('btnDownloadTxt'),
              onClick: () => downloadSessionTxt(targetSession)
            }
          ]
        );
      }
    };

    document.getElementById('btn-copy-all')?.addEventListener('click', () => {
      void performCopyAll();
    });

    const summaryBtn = document.getElementById('btn-generate-summary') as HTMLButtonElement;
    summaryBtn.addEventListener('click', async () => {
      const isEn = store.getLocale() === 'en';
      const targetSession = getViewedSession(expSessionSel.value);
      if (!targetSession?.id || targetSession.segments.length === 0) return;
      const zh = usesTraditionalChinese(store.getLocale());
      if (store.getSettings().pageTranslationMode === 'local_only') {
        summaryBoxEl.classList.remove('hidden');
        summaryBoxEl.textContent = store.t('summaryLocalOnly');
        return;
      }
      if (!window.confirm(store.t('summaryPrompt'))) return;
      summaryPending = true;
      summaryBtn.disabled = true;
      const origLabel = summaryBtn.textContent;
      summaryBtn.textContent = zh ? store.t('summaryWorking') : isEn ? 'Analyzing meeting...' : 'Đang phân tích cuộc họp...';
      summaryBoxEl.classList.remove('hidden');
      summaryBoxEl.textContent = zh ? store.t('summaryWorking') : isEn ? 'Generating summary...' : 'Đang tổng hợp biên bản...';

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'GENERATE_SUMMARY', confirmed: true,
          sessionId: targetSession.id,
          meetingCode: targetSession.meetingCode
        });
        if (!res?.ok) {
          throw new Error(
            res?.error || (isEn ? 'Could not generate summary' : 'Không thể tạo tóm tắt')
          );
        }
        const saved = getViewedSession(targetSession.id);
        if (saved && saved.id === targetSession.id) saved.aiSummary = res.summary;
        renderExportSummary();
      } catch (err) {
        if (getViewedSession(expSessionSel.value)?.id !== targetSession.id) return;
        summaryBoxEl.classList.remove('hidden');
        summaryBoxEl.textContent = err instanceof Error && err.message === 'Local Only'
          ? store.t('summaryLocalOnly')
          : zh ? store.t('summaryUnavailable') : `${isEn ? 'Error' : 'Lỗi'}: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        summaryPending = false;
        summaryBtn.textContent = origLabel;
        updateExportButtonsState();
      }
    });
  };

  return {
    id: 'live',
    setup(): void {
      if (typeof __DEV_BUILD__ !== 'boolean' || __DEV_BUILD__) {
        micController = new MicGroqController({
          getSettings: () => store.getSettings(),
          onStateChange: (state, detail) => {
            micCaptureState = state;
            micCaptureError = state === 'error' ? detail || '' : '';
            updateLiveStatusBar();
          },
          onLevel: (level) => {
            const fill = document.getElementById('mic-level-fill');
            if (fill) fill.style.width = `${Math.round(level * 100)}%`;
          },
          onTranscript: (text) => {
            const isEn = store.getLocale() === 'en';
            micSeq += 1;
            chrome.runtime
              .sendMessage({
                type: 'CAPTION_SEGMENT_UPSERT',
                segment: {
                  id: `mic-${Date.now()}-${micSeq}`,
                  meetingCode: 'mic-session',
                  speaker: isEn ? 'Speaker' : 'Giảng viên',
                  sourceText: text,
                  isFinal: true,
                  timestamp: Date.now()
                }
              })
              .catch(() => {});
          },
          onPermissionNeeded: () => {
            chrome.tabs
              .create({ url: chrome.runtime.getURL('mic-permission.html'), active: true })
              .catch(() => {});
          }
        });
        window.addEventListener('pagehide', () => micController?.stop());
      }
      setupTranscriptActions();
      setupExportActions();
      void getNotebookExportStatus()
        .then((status) => {
          if (sawLiveNotebookStatus || !status || status.kind !== 'captions') return;
          if (Date.now() - status.timestamp >= NOTEBOOK_STATUS_MAX_AGE_MS) return;
          renderNotebookExportStatus(status);
        })
        .catch(() => {});
      meetStatusTimer = setInterval(() => void refreshMeetStatus(), 5000);
    },
    async loadSessionState(): Promise<void> {
      const res = await chrome.runtime.sendMessage({ type: 'GET_SESSION_STATE' });
      if (res?.ok) {
        activeLiveSession = res.session || null;
        archivedSessions = Array.isArray(res.archive) ? res.archive : [];
        populateSessionSelectors();
        renderAll();
      }
    },
    refreshMeetStatus,
    closeLookup(): void {
      captionLookup.close();
    },
    renderAll,
    updateExportButtonsState,
    populateSessionSelectors,
    updateLiveStatusBar,
    refreshReadings(): Promise<void> {
      return captionTokenRenderer.refreshReadings(store.getSettings().readingAppearance, () =>
        renderTranscript(true)
      );
    },
    onDeactivate(): void {
      captionLookup.close();
    },
    onLocaleChanged(): void {
      populateSessionSelectors();
      updateLiveStatusBar();
    },
    onSettingsChanged(next): void {
      captionLookup.close();
      updateLiveStatusBar();
      // Refresh known readings and render the transcript once per settings change
      // instead of firing an immediate render plus a redundant async redraw.
      const needsKnownLookup = Boolean(
        next.readingAppearance?.filterPinyin ||
          next.readingAppearance?.filterHanViet ||
          next.readingAppearance?.highlightOpacity
      );
      if (needsKnownLookup) {
        void captionTokenRenderer.refreshReadings(next.readingAppearance, () => {}).finally(() => {
          renderTranscript(true);
        });
      } else {
        void captionTokenRenderer.refreshReadings(next.readingAppearance, () => {});
        renderTranscript(true);
      }
    },
    onMessage(msg: RuntimeMessage): boolean {
      if (msg.type === 'SEGMENT_TRANSLATED') {
        if (!activeLiveSession) {
          activeLiveSession = {
            id: `${msg.segment.meetingCode}-${Date.now()}`,
            meetingCode: msg.segment.meetingCode,
            title:
              store.getLocale() === 'en'
                ? `Meeting ${msg.segment.meetingCode}`
                : `Cuộc họp ${msg.segment.meetingCode}`,
            startedAt: Date.now(),
            updatedAt: Date.now(),
            segments: [msg.segment]
          };
        } else {
          const idx = activeLiveSession.segments.findIndex((s) => s.id === msg.segment.id);
          if (idx >= 0) {
            activeLiveSession.segments[idx] = msg.segment;
          } else {
            activeLiveSession.segments.push(msg.segment);
          }
        }
        populateSessionSelectors();
        if (selectedTranscriptSessionId === 'live') {
          renderTranscript(false);
        }
        updateHeaderMeta();
        updateLiveStatusBar();
        updateExportButtonsState();
      } else if (msg.type === 'SESSION_UPDATED') {
        activeLiveSession = msg.session;
        chrome.runtime
          .sendMessage({ type: 'GET_SESSION_ARCHIVE' })
          .then((r) => {
            if (Array.isArray(r?.archive)) archivedSessions = r.archive;
            populateSessionSelectors();
            renderAll();
          })
          .catch(() => renderAll());
      } else if (msg.type === 'NOTEBOOK_EXPORT_STATUS') {
        if (msg.status.kind === 'captions') {
          sawLiveNotebookStatus = true;
          renderNotebookExportStatus(msg.status);
        }
      }
      return false;
    },
    dispose(): void {
      if (meetStatusTimer) {
        clearInterval(meetStatusTimer);
        meetStatusTimer = null;
      }
      micController?.stop();
    }
  };
}
