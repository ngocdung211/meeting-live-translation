import { bootstrapMeetingCaptions } from '../content-meet/meeting-caption-adapter';
import {
  applyTeamsNativeCaptionVisibility,
  detectTeamsMeetingCode,
  extractTeamsSpeakerBlocks,
  findTeamsCaptionContainer
} from './dom-detector';

bootstrapMeetingCaptions({
  platform: 'teams',
  meetingCodePrefix: 'teams-',
  defaultMeetingCode: 'teams-room',
  detectMeetingCode: detectTeamsMeetingCode,
  findCaptionContainer: findTeamsCaptionContainer,
  extractSpeakerBlocks: extractTeamsSpeakerBlocks,
  applyNativeCaptionVisibility: applyTeamsNativeCaptionVisibility,
  shouldReceiveSegment: (code = '') => code.startsWith('teams-')
}).catch((err) => console.error('Teams Live Translation init error:', err));
