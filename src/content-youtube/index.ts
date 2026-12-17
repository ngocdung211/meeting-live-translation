import { PLAYER_STYLE, playerSettings } from './player';
import { EmittedSegment, RollingCaptionProcessor } from '../shared/segmenter';
import { type CaptionSettings, getSettings, onSettingsChanged, saveSettings } from '../shared/content-settings';
import { RuntimeMessage } from '../shared/types';
import { FloatingSubtitleOverlay } from '../content-meet/floating-overlay';
import {
  applyYouTubeNativeCaptionVisibility,
  detectYouTubeVideoId,
  extractYouTubeCaptionText,
  findYouTubeCaptionContainer,
  getYouTubeCaptionState,
  getYouTubeVideoSpeaker,
  isYouTubeAdPlaying,
  triggerYouTubeCaptionsButton,
  YouTubeCaptionStream
} from './dom-detector';

let currentSettings: CaptionSettings;
let overlay: FloatingSubtitleOverlay | null = null;
const processor = new RollingCaptionProcessor('yt-video');
const captionStream = new YouTubeCaptionStream();

let currentVideoCode = '';
let scanPending = false;
let observedTarget: Node | null = null;
let domObserver: MutationObserver | null = null;
let attachedVideoEl: HTMLVideoElement | null = null;
let lastVideoTime = 0;

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (target.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
    return true;
  }
  return false;
}

// Ignore late translations from previous videos and pre-seek segments.
const activeSegments = new Set<string>();

function syncCue(): void {
  const container = findYouTubeCaptionContainer();
  const cue = currentVideoCode && container && !isYouTubeAdPlaying() &&
    getYouTubeCaptionState() === 'on' ? extractYouTubeCaptionText(container) : '';
  if (!cue && activeSegments.size) {
    // Keep the transcript but invalidate late translations across silent gaps.
    dispatchEmittedSegments(currentVideoCode, processor.flushAll(Date.now()));
    captionStream.reset();
    processor.reset();
    clearCue();
  }
  const visible = overlay?.syncVideoCue(cue);
  applyYouTubeNativeCaptionVisibility(!!visible && currentSettings.youtube?.hideNative !== false);
}

function clearCue(): void {
  activeSegments.clear();
  overlay?.setSegments([]);
  applyYouTubeNativeCaptionVisibility(false);
}

function dispatchEmittedSegments(videoCode: string, segments: EmittedSegment[]): void {
  if (!videoCode) return;
  for (const seg of segments) {
    activeSegments.add(seg.id);
    if (activeSegments.size > 300) activeSegments.delete(activeSegments.values().next().value!);
    const msg: RuntimeMessage = {
      type: 'CAPTION_SEGMENT_UPSERT',
      segment: {
        id: seg.id,
        meetingCode: videoCode,
        speaker: seg.speaker,
        avatarUrl: seg.avatarUrl,
        sourceText: seg.sourceText,
        isFinal: seg.isFinal,
        timestamp: seg.timestamp
      }
    };
    chrome.runtime.sendMessage(msg).catch(() => {});
  }
}

function scheduleCaptionScan(): void {
  if (scanPending) return;
  scanPending = true;
  requestAnimationFrame(() => {
    scanPending = false;
    scanYouTubeCaptionsNow();
  });
}

function ensureObserverTarget(): void {
  if (!domObserver) {
    domObserver = new MutationObserver(() => {
      scheduleCaptionScan();
    });
  }

  const desiredTarget: Node | null =
    findYouTubeCaptionContainer() || document.getElementById('movie_player') || document.body;
  if (!desiredTarget || desiredTarget === observedTarget) return;

  domObserver.disconnect();
  observedTarget = desiredTarget;
  domObserver.observe(desiredTarget, {
    childList: true,
    subtree: true,
    characterData: true
  });
}

function handleVideoTimeUpdate(): void {
  if (attachedVideoEl) {
    lastVideoTime = attachedVideoEl.currentTime;
  }
}

function handleVideoSeeked(): void {
  if (!attachedVideoEl) return;
  const nextTime = attachedVideoEl.currentTime;
  if (Math.abs(nextTime - lastVideoTime) > 1.5 && currentVideoCode) {
    dispatchEmittedSegments(currentVideoCode, processor.flushAll(Date.now()));
  }
  clearCue();
  captionStream.reset();
  processor.reset();
  lastVideoTime = nextTime;
  scheduleCaptionScan();
}

function ensureVideoSeekListener(): void {
  const video = document.querySelector<HTMLVideoElement>('#movie_player video, video.html5-main-video');
  if (video === attachedVideoEl) return;

  if (attachedVideoEl) {
    attachedVideoEl.removeEventListener('timeupdate', handleVideoTimeUpdate);
    attachedVideoEl.removeEventListener('seeked', handleVideoSeeked);
  }

  attachedVideoEl = video;
  if (video) {
    lastVideoTime = video.currentTime;
    video.addEventListener('timeupdate', handleVideoTimeUpdate);
    video.addEventListener('seeked', handleVideoSeeked);
  }
}

function syncVideoContext(): void {
  const nextCode = detectYouTubeVideoId();
  if (nextCode !== currentVideoCode) {
    if (currentVideoCode) {
      dispatchEmittedSegments(currentVideoCode, processor.flushAll(Date.now()));
    }
    currentVideoCode = nextCode;
    captionStream.reset();
    processor.reset();
    processor.setMeetingCode(currentVideoCode || 'yt-video');

    clearCue();
  }

  ensureVideoSeekListener();
  ensureObserverTarget();
}

function scanYouTubeCaptionsNow(): void {
  if (!currentVideoCode) {
    applyYouTubeNativeCaptionVisibility(false);
    return;
  }

  syncCue();
  const ccState = getYouTubeCaptionState();
  if (ccState === 'unavailable') {
    const isEn = currentSettings.uiLocale === 'en';
    overlay?.setCaptionContainerDetected(
      false,
      isEn
        ? 'This YouTube video has no captions (CC) available.'
        : 'Video này không có phụ đề (CC) trên YouTube.'
    );
    return;
  }
  if (ccState === 'off') {
    overlay?.setCaptionContainerDetected(false);
    return;
  }

  overlay?.setCaptionContainerDetected(true);

  if (isYouTubeAdPlaying()) return;

  const container = findYouTubeCaptionContainer();
  if (!container) return;

  const rawText = extractYouTubeCaptionText(container);
  const update = captionStream.ingest(rawText, {
    minUnits: currentSettings.minBlockUnits ?? 12
  });
  if (!update) return;

  const now = Date.now();
  if (update.breakBefore) {
    dispatchEmittedSegments(currentVideoCode, processor.flushAll(now));
  }

  const emitted = processor.processBlock(
    {
      blockKey: update.blockKey,
      speaker: getYouTubeVideoSpeaker(),
      fullText: update.fullText
    },
    now
  );
  dispatchEmittedSegments(currentVideoCode, emitted);
}

async function initYouTubeExtension(): Promise<void> {
  currentSettings = await getSettings();
  processor.setConfig({
    minSentences: currentSettings.sentencesPerBlock ?? 2,
    minUnits: currentSettings.minBlockUnits ?? 12
  });

  overlay = new FloatingSubtitleOverlay(playerSettings(currentSettings), {
    playerStyle: PLAYER_STYLE,
    platformName: 'YouTube',
    onToggleMeetCC: () => {
      triggerYouTubeCaptionsButton();
    }
  });
  overlay.setInActiveRoom(false);

  onSettingsChanged((nextSettings) => {
    currentSettings = nextSettings;
    processor.setConfig({
      minSentences: nextSettings.sentencesPerBlock ?? 2,
      minUnits: nextSettings.minBlockUnits ?? 12
    });
    overlay?.applySettings(playerSettings(nextSettings));
    syncCue();
  });

  chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
    if (msg.type === 'SEGMENT_TRANSLATED') {
      if (currentVideoCode && msg.segment.meetingCode === currentVideoCode && activeSegments.has(msg.segment.id)) {
        overlay?.upsertSegment(msg.segment);
        syncCue();
      }
    } else if (msg.type === 'SESSION_UPDATED') {
      if (currentVideoCode && msg.session.meetingCode === currentVideoCode) {
        overlay?.setSegments(msg.session.segments.filter(segment => activeSegments.has(segment.id)));
        syncCue();
      }
    } else if (msg.type === 'TOGGLE_MEET_CC') {
      const ok = triggerYouTubeCaptionsButton();
      sendResponse({ ok });
    } else if (msg.type === 'GET_MEET_STATUS') {
      sendResponse({
        ok: true,
        inRoom: Boolean(currentVideoCode),
        captionDetected: Boolean(currentVideoCode && getYouTubeCaptionState() === 'on'),
        meetingCode: currentVideoCode,
        platform: 'youtube'
      });
    } else if (msg.type === 'RESET_OVERLAY_POSITION') {
      // Only meeting overlays have draggable positions.
      sendResponse({ ok: true });
    }
  });

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (isEditableKeyboardTarget(e.target)) return;

    const isAltOnly = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const isCtrlShiftOnly = e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
    if (!isAltOnly && !isCtrlShiftOnly) return;

    if (e.code === 'KeyS') {
      e.preventDefault();
      const nextShow = currentSettings.youtube?.enabled === false;
      currentSettings = { ...currentSettings, youtube: { ...currentSettings.youtube, enabled: nextShow } };
      overlay?.applySettings(playerSettings(currentSettings));
      syncCue();
      saveSettings({ showFloatingBox: nextShow }).catch(() => {});
    } else if (e.code === 'KeyW') {
      if (!overlay?.isPictureInPictureSupported()) {
        overlay?.togglePictureInPicture().catch(() => {});
        return;
      }
      e.preventDefault();
      overlay?.togglePictureInPicture().catch(() => {});
    }
  });

  window.addEventListener('yt-navigate-finish', () => {
    syncVideoContext();
    scanYouTubeCaptionsNow();
  });
  window.addEventListener('popstate', () => {
    syncVideoContext();
    scanYouTubeCaptionsNow();
  });

  syncVideoContext();
  scanYouTubeCaptionsNow();

  setInterval(() => {
    syncVideoContext();
    if (currentVideoCode) {
      scanYouTubeCaptionsNow();
      const idleFinalized = processor.flushIdle(Date.now(), 2200, 3800);
      dispatchEmittedSegments(currentVideoCode, idleFinalized);
    } else {
      applyYouTubeNativeCaptionVisibility(false);
    }
  }, 700);
}

initYouTubeExtension().catch((err) => {
  console.error('[Meeting Live Translation] YouTube content script init error:', err);
});
