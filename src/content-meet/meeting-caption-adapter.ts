import {
  type CaptionSettings,
  getSettings,
  onSettingsChanged,
  saveSettings
} from '../shared/content-settings';
import { EmittedSegment, RawSpeakerRead, RollingCaptionProcessor } from '../shared/segmenter';
import { RuntimeMessage } from '../shared/types';
import { FloatingSubtitleOverlay } from './floating-overlay';

export type MeetingPlatform = 'meet' | 'teams' | 'zoom';

export interface MeetingCaptionAdapter {
  platform: MeetingPlatform;
  defaultMeetingCode: string;
  detectMeetingCode: () => string;
  findCaptionContainer: (customRoot?: Element | null) => HTMLElement | null;
  extractSpeakerBlocks: (container: HTMLElement) => RawSpeakerRead[];
  applyNativeCaptionVisibility: (container: HTMLElement | null, hide: boolean) => void;
  shouldReceiveSegment: (meetingCode?: string) => boolean;
  triggerCaptionsButton?: () => boolean;
  onDomMutation?: (records: MutationRecord[]) => void;
  onHeartbeat?: () => void;
}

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

function shouldHideNativeCaptions(s: CaptionSettings): boolean {
  // Never leave native captions hidden when the user hides the floating subtitle box.
  return Boolean(s.hideNativeCaptions && s.showFloatingBox);
}

/**
 * Shared bootstrap connecting a platform DOM caption detector to the reusable
 * RollingCaptionProcessor, FloatingSubtitleOverlay, PiP, word lookup, and shortcuts.
 */
export async function bootstrapMeetingCaptions(adapter: MeetingCaptionAdapter): Promise<void> {
  let currentSettings: CaptionSettings = await getSettings();
  let overlay: FloatingSubtitleOverlay | null = null;
  let activeCaptionContainer: HTMLElement | null = null;
  let scanPending = false;

  const initialCode = adapter.detectMeetingCode();
  const processor = new RollingCaptionProcessor(initialCode || adapter.defaultMeetingCode, {
    minSentences: currentSettings.sentencesPerBlock ?? 2,
    minUnits: currentSettings.minBlockUnits ?? 12,
    locale: currentSettings.uiLocale
  });

  const dispatchEmittedSegments = (meetingCode: string, segments: EmittedSegment[]): void => {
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
  };

  const scanCaptionsNow = (): void => {
    const container = adapter.findCaptionContainer();
    activeCaptionContainer = container;

    if (!container) {
      adapter.applyNativeCaptionVisibility(null, false);
      overlay?.setCaptionContainerDetected(false);
      return;
    }

    overlay?.setCaptionContainerDetected(true);
    adapter.applyNativeCaptionVisibility(container, shouldHideNativeCaptions(currentSettings));

    const blocks = adapter.extractSpeakerBlocks(container);
    if (blocks.length === 0) return;

    const meetingCode = adapter.detectMeetingCode() || adapter.defaultMeetingCode;
    const now = Date.now();
    for (const block of blocks) {
      const emitted = processor.processBlock(block, now);
      dispatchEmittedSegments(meetingCode, emitted);
    }
  };

  const runLiveSimulatedDemo = (): void => {
    const meetingCode = adapter.detectMeetingCode() || adapter.defaultMeetingCode;
    const isEn = currentSettings.uiLocale === 'en';
    overlay?.setCaptionContainerDetected(
      true,
      isEn
        ? '▶ Running live caption simulation...'
        : '▶ Đang chạy mô phỏng phụ đề trực tiếp...'
    );

    const streamChunks = [
      '它有呼吸中止症',
      '它有呼吸中止症。他就會比較缺氧',
      '它有呼吸中止症。他就會比較缺氧，那就氧化，其實它就是影響到很多睡眠問題。',
      '它有呼吸中止症。他就會比較缺氧，那就氧化，其實它就是影響到很多睡眠問題。血氧其實也可以把它看作是跟睡眠充不充足的一個觀念。',
      '它有呼吸中止症。他就會比較缺氧，那就氧化，其實它就是影響到很多睡眠問題。血氧其實也可以把它看作是跟睡眠充不充足的一個觀念。而且我覺得現代人面對很多精神相關的壓力，我們下週再把完整評估報告整理給大家。'
    ];

    const demoBlockKey = `demo-${Date.now()}`;
    const demoSpeaker = isEn ? 'You (Chinese Demo)' : 'Bạn (Demo Tiếng Trung)';
    streamChunks.forEach((fullText, idx) => {
      setTimeout(() => {
        const emitted = processor.processBlock(
          {
            blockKey: demoBlockKey,
            speaker: demoSpeaker,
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
  };

  overlay = new FloatingSubtitleOverlay(currentSettings, {
    onToggleMeetCC: () => {
      adapter.triggerCaptionsButton?.();
    }
  });

  if (initialCode) {
    chrome.runtime
      .sendMessage({ type: 'GET_SESSION_STATE', meetingCode: initialCode })
      .then((res) => {
        if (res?.ok && res.session?.segments && overlay) {
          overlay.setSegments(res.session.segments);
        }
      })
      .catch(() => {});
  }

  onSettingsChanged((nextSettings) => {
    currentSettings = nextSettings;
    processor.setConfig({
      minSentences: nextSettings.sentencesPerBlock ?? 2,
      minUnits: nextSettings.minBlockUnits ?? 12,
      locale: nextSettings.uiLocale
    });
    overlay?.applySettings(nextSettings);
    adapter.applyNativeCaptionVisibility(
      activeCaptionContainer,
      shouldHideNativeCaptions(nextSettings)
    );
  });

  chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
    if (msg.type === 'SEGMENT_TRANSLATED') {
      if (adapter.shouldReceiveSegment(msg.segment.meetingCode)) {
        overlay?.upsertSegment(msg.segment);
      }
    } else if (msg.type === 'SESSION_UPDATED') {
      if (adapter.shouldReceiveSegment(msg.session.meetingCode)) {
        overlay?.setSegments(msg.session.segments);
      }
    } else if (msg.type === 'INJECT_DEMO_CAPTIONS') {
      runLiveSimulatedDemo();
      sendResponse({ ok: true });
    } else if (msg.type === 'TOGGLE_MEET_CC') {
      const ok = adapter.triggerCaptionsButton ? adapter.triggerCaptionsButton() : false;
      sendResponse({ ok });
    } else if (msg.type === 'GET_MEET_STATUS') {
      const code = adapter.detectMeetingCode();
      sendResponse({
        ok: true,
        inRoom: Boolean(code) || activeCaptionContainer !== null,
        captionDetected: activeCaptionContainer !== null,
        meetingCode: code,
        platform: adapter.platform
      });
    } else if (msg.type === 'RESET_OVERLAY_POSITION') {
      overlay?.resetPosition();
      sendResponse({ ok: true });
    }
  });

  const domObserver = new MutationObserver((records) => {
    adapter.onDomMutation?.(records);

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
      adapter.applyNativeCaptionVisibility(
        activeCaptionContainer,
        shouldHideNativeCaptions(currentSettings)
      );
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

  // Run an initial scan right after mounting in case captions are already present.
  scanCaptionsNow();

  // Periodic heartbeat (700ms) to flush idle sentences when a speaker pauses & re-check URL/container.
  setInterval(() => {
    const code = adapter.detectMeetingCode();
    const isRoom = Boolean(code) || activeCaptionContainer !== null;
    overlay?.setInActiveRoom(isRoom);
    adapter.onHeartbeat?.();
    if (code) {
      processor.setMeetingCode(code);
      scanCaptionsNow();
      const idleFinalized = processor.flushIdle(Date.now(), 2600, 4500);
      dispatchEmittedSegments(code, idleFinalized);
    } else {
      adapter.applyNativeCaptionVisibility(null, false);
    }
  }, 700);
}
