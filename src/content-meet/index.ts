import {
  applyNativeCaptionVisibility,
  detectMeetingCode,
  extractSpeakerBlocks,
  findCaptionContainer,
  findMeetStayButton,
  MEET_DIALOG_SELECTOR,
  triggerMeetCaptionsButton
} from './dom-detector';
import { bootstrapMeetingCaptions } from './meeting-caption-adapter';

let lastStayButton: HTMLButtonElement | null = null;

function confirmInactiveCall(): void {
  const stay = detectMeetingCode() ? findMeetStayButton() : null;
  if (stay && stay !== lastStayButton) stay.click();
  lastStayButton = stay;
}

bootstrapMeetingCaptions({
  platform: 'meet',
  meetingCodePrefix: '',
  defaultMeetingCode: 'meet-room',
  detectMeetingCode,
  findCaptionContainer,
  extractSpeakerBlocks,
  applyNativeCaptionVisibility,
  triggerCaptionsButton: triggerMeetCaptionsButton,
  shouldReceiveSegment: (code = '') =>
    !code.startsWith('yt-') && !code.startsWith('teams-') && !code.startsWith('zoom-'),
  onDomMutation: (records) => {
    // Handle a new dialog immediately; timers/rAF can be throttled in a hidden tab.
    if (
      records.some((record) => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        return (
          target?.closest(MEET_DIALOG_SELECTOR) ||
          [...record.addedNodes, ...record.removedNodes].some(
            (node) =>
              node instanceof Element &&
              (node.matches(MEET_DIALOG_SELECTOR) || node.querySelector(MEET_DIALOG_SELECTOR))
          )
        );
      })
    ) {
      confirmInactiveCall();
    }
  },
  onHeartbeat: () => {
    confirmInactiveCall();
  }
}).catch((err) => console.error('Meeting Live Translation init error:', err));
