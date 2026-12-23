import { bootstrapMeetingCaptions } from '../content-meet/meeting-caption-adapter';
import {
  applyZoomNativeCaptionVisibility,
  detectZoomMeetingCode,
  extractZoomSpeakerBlocks,
  findZoomCaptionContainer
} from './dom-detector';

bootstrapMeetingCaptions({
  platform: 'zoom',
  meetingCodePrefix: 'zoom-',
  defaultMeetingCode: 'zoom-room',
  detectMeetingCode: detectZoomMeetingCode,
  findCaptionContainer: findZoomCaptionContainer,
  extractSpeakerBlocks: extractZoomSpeakerBlocks,
  applyNativeCaptionVisibility: applyZoomNativeCaptionVisibility,
  shouldReceiveSegment: (code = '') => code.startsWith('zoom-')
}).catch((err) => console.error('Zoom Live Translation init error:', err));
