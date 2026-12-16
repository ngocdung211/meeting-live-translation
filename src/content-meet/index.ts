import { EmittedSegment, RollingCaptionProcessor } from '../shared/segmenter';
import { getSettings, onSettingsChanged } from '../shared/storage';
import { ExtensionSettings, RuntimeMessage } from '../shared/types';
import {
  applyNativeCaptionVisibility,
  detectMeetingCode,
  extractSpeakerBlocks,
  findCaptionContainer,
  findMeetStayButton,
  MEET_DIALOG_SELECTOR,
  triggerMeetCaptionsButton
} from './dom-detector';
import { FloatingSubtitleOverlay } from './floating-overlay';

let currentSettings: ExtensionSettings;
let overlay: FloatingSubtitleOverlay | null = null;
let processor: RollingCaptionProcessor;
let customPickedRoot: HTMLElement | null = null;
let activeCaptionContainer: HTMLElement | null = null;
let scanPending = false;
let lastStayButton: HTMLButtonElement | null = null;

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

function shouldHideMeetNativeCaptions(s: ExtensionSettings): boolean {
  // Never leave Meet native captions hidden when the user hides the floating subtitle box!
  return Boolean(s.hideNativeCaptions && s.showFloatingBox);
}

function confirmInactiveCall(): void {
  const stay = detectMeetingCode() ? findMeetStayButton() : null;
  if (stay && stay !== lastStayButton) stay.click();
  lastStayButton = stay;
}

async function initMeetExtension(): Promise<void> {
  currentSettings = await getSettings();
  const meetingCode = detectMeetingCode();
  processor = new RollingCaptionProcessor(meetingCode, {
    minSentences: currentSettings.sentencesPerBlock ?? 2,
    minUnits: currentSettings.minBlockUnits ?? 12
  });

  overlay = new FloatingSubtitleOverlay(currentSettings, {
    onToggleMeetCC: () => {
      triggerMeetCaptionsButton();
    }
  });

  // Restore any existing segments from current session if page reloaded mid-meeting
  chrome.runtime
    .sendMessage({ type: 'GET_SESSION_STATE', meetingCode })
    .then((res) => {
      if (res?.ok && res.session?.segments && overlay) {
        overlay.setSegments(res.session.segments);
      }
    })
    .catch(() => {});

  // Subscribe to settings changes (live updates font size, Pinyin, native CC hide, etc.)
  onSettingsChanged((nextSettings) => {
    currentSettings = nextSettings;
    processor.setConfig({
      minSentences: nextSettings.sentencesPerBlock ?? 2,
      minUnits: nextSettings.minBlockUnits ?? 12
    });
    overlay?.applySettings(nextSettings);
    applyNativeCaptionVisibility(activeCaptionContainer, shouldHideMeetNativeCaptions(nextSettings));
  });

  // Listen to translated segments & demo requests from Background / SidePanel
  chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
    if (msg.type === 'SEGMENT_TRANSLATED') {
      if (!msg.segment.meetingCode?.startsWith('yt-')) {
        overlay?.upsertSegment(msg.segment);
      }
    } else if (msg.type === 'SESSION_UPDATED') {
      if (!msg.session.meetingCode?.startsWith('yt-')) {
        overlay?.setSegments(msg.session.segments);
      }
    } else if (msg.type === 'INJECT_DEMO_CAPTIONS') {
      runLiveSimulatedDemo();
      sendResponse({ ok: true });
    } else if (msg.type === 'TOGGLE_MEET_CC') {
      const ok = triggerMeetCaptionsButton();
      sendResponse({ ok });
    } else if (msg.type === 'GET_MEET_STATUS') {
      const code = detectMeetingCode();
      sendResponse({
        ok: true,
        inRoom: Boolean(code) || activeCaptionContainer !== null,
        captionDetected: activeCaptionContainer !== null,
        meetingCode: code,
        platform: 'meet'
      });
    } else if (msg.type === 'RESET_OVERLAY_POSITION') {
      overlay?.resetPosition();
      sendResponse({ ok: true });
    }
  });

  // Observe DOM mutations efficiently using requestAnimationFrame batching
  const domObserver = new MutationObserver((records) => {
    // Handle a new dialog immediately. Animation frames and timers can be throttled in a hidden tab.
    if (records.some((record) => {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      return target?.closest(MEET_DIALOG_SELECTOR) ||
        [...record.addedNodes, ...record.removedNodes].some((node) =>
          node instanceof Element &&
          (node.matches(MEET_DIALOG_SELECTOR) || node.querySelector(MEET_DIALOG_SELECTOR))
        );
    })) confirmInactiveCall();

    if (scanPending) return;
    scanPending = true;
    requestAnimationFrame(() => {
      scanPending = false;
      scanCaptionsNow();
    });
  });

  domObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['hidden', 'aria-hidden', 'open']
  });

  // Keyboard shortcuts (Windows/Linux + MacBook compatible):
  // - Toggle floating box: Alt+S (Option+S) OR Ctrl+Shift+S
  // - Pop out PiP window:  Alt+W (Option+W) OR Ctrl+Shift+W
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (isEditableKeyboardTarget(e.target)) return;

    const isAltOnly = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const isCtrlShiftOnly = e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
    if (!isAltOnly && !isCtrlShiftOnly) return;

    if (e.code === 'KeyS') {
      e.preventDefault();
      const nextShow = !currentSettings.showFloatingBox;
      currentSettings = { ...currentSettings, showFloatingBox: nextShow };
      overlay?.applySettings(currentSettings);
      applyNativeCaptionVisibility(
        activeCaptionContainer,
        shouldHideMeetNativeCaptions(currentSettings)
      );
      import('../shared/storage').then(({ saveSettings }) => {
        saveSettings({ showFloatingBox: nextShow }).catch(() => {});
      });
    } else if (e.code === 'KeyW') {
      if (!overlay?.isPictureInPictureSupported()) {
        // Do not hijack browser key when PiP is unavailable, and notify user clearly
        overlay?.togglePictureInPicture().catch(() => {});
        return;
      }
      e.preventDefault();
      overlay?.togglePictureInPicture().catch(() => {});
    }
  });

  // Periodic heartbeat (700ms) to flush idle sentences when a speaker pauses & re-check URL/container
  setInterval(() => {
    const code = detectMeetingCode();
    const isRoom = Boolean(code) || activeCaptionContainer !== null;
    overlay?.setInActiveRoom(isRoom);
    confirmInactiveCall();
    if (code) {
      processor.setMeetingCode(code);
      scanCaptionsNow();
      const idleFinalized = processor.flushIdle(Date.now(), 2600, 4500);
      dispatchEmittedSegments(code, idleFinalized);
    } else {
      applyNativeCaptionVisibility(null, false);
    }
  }, 700);
}

function scanCaptionsNow(): void {
  const container = findCaptionContainer(customPickedRoot);
  activeCaptionContainer = container;

  if (!container) {
    applyNativeCaptionVisibility(null, false);
    overlay?.setCaptionContainerDetected(false);
    return;
  }

  overlay?.setCaptionContainerDetected(true);
  applyNativeCaptionVisibility(container, shouldHideMeetNativeCaptions(currentSettings));

  const blocks = extractSpeakerBlocks(container);
  if (blocks.length === 0) return;

  const meetingCode = detectMeetingCode() || 'meet-room';
  const now = Date.now();
  for (const block of blocks) {
    const emitted = processor.processBlock(block, now);
    dispatchEmittedSegments(meetingCode, emitted);
  }
}

function dispatchEmittedSegments(meetingCode: string, segments: EmittedSegment[]): void {
  for (const seg of segments) {
    const msg: RuntimeMessage = {
      type: 'CAPTION_SEGMENT_UPSERT',
      segment: {
        id: seg.id,
        meetingCode,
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

/**
 * Fallback 1-click picker in case Google Meet completely changes ARIA attributes in a future update.
 */
function enableManualElementPicker(): void {
  overlay?.setCaptionContainerDetected(
    false,
    '👆 Hãy click chuột vào dòng chữ phụ đề tiếng Trung trên màn hình Meet (ESC để huỷ)...'
  );

  const onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target || target.closest('#mbt-overlay-host')) return;
    e.preventDefault();
    e.stopPropagation();

    // Climb up slightly to grab the region/list wrapper containing speaker blocks
    let candidate: HTMLElement | null = target;
    while (
      candidate &&
      candidate.parentElement &&
      candidate.parentElement !== document.body &&
      !candidate.getAttribute('role') &&
      candidate.getBoundingClientRect().height < 260
    ) {
      candidate = candidate.parentElement;
    }

    customPickedRoot = candidate || target;
    cleanup();
    overlay?.setCaptionContainerDetected(true, '✅ Đã gắn vùng phụ đề thủ công thành công!');
    scanCaptionsNow();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      cleanup();
      overlay?.setCaptionContainerDetected(false);
    }
  };

  const cleanup = () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
  };

  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
}

/**
 * Streams realistic Taiwanese Mandarin meeting sentences incrementally (simulating live speech)
 * including sentences from the user's actual screenshot so they can verify live behavior immediately!
 */
function runLiveSimulatedDemo(): void {
  const meetingCode = detectMeetingCode();
  overlay?.setCaptionContainerDetected(true, '▶ Đang chạy mô phỏng phụ đề trực tiếp...');

  const streamChunks = [
    '它有呼吸中止症',
    '它有呼吸中止症。他就會比較缺氧',
    '它有呼吸中止症。他就會比較缺氧，那就氧化，其實它就是影響到很多睡眠問題。',
    '它有呼吸中止症。他就會比較缺氧，那就氧化，其實它就是影響到很多睡眠問題。血氧其實也可以把它看作是跟睡眠充不充足的一個觀念。',
    '它有呼吸中止症。他就會比較缺氧，那就氧化，其實它就是影響到很多睡眠問題。血氧其實也可以把它看作是跟睡眠充不充足的一個觀念。而且我覺得現代人面對很多精神相關的壓力，我們下週再把完整評估報告整理給大家。'
  ];

  const demoBlockKey = `demo-${Date.now()}`;
  streamChunks.forEach((fullText, idx) => {
    setTimeout(() => {
      const emitted = processor.processBlock(
        {
          blockKey: demoBlockKey,
          speaker: 'Bạn (Demo Tiếng Trung)',
          fullText
        },
        Date.now()
      );
      dispatchEmittedSegments(meetingCode, emitted);

      if (idx === streamChunks.length - 1) {
        setTimeout(() => {
          const flushed = processor.flushIdle(Date.now() + 2000, 500);
          dispatchEmittedSegments(meetingCode, flushed);
        }, 900);
      }
    }, idx * 1100);
  });
}

initMeetExtension().catch((err) => console.error('Meeting Live Translation init error:', err));
