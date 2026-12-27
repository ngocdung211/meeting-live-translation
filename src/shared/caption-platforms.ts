export type CaptionPlatform = 'meet' | 'teams' | 'zoom' | 'youtube';

const REAL_MEET_CODE_RE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i;
const TEAMS_CODE_RE = /^teams-[a-z0-9._-]{1,48}$/i;
const ZOOM_CODE_RE = /^zoom-[a-z0-9._-]{1,48}$/i;
const YOUTUBE_CODE_RE = /^yt-[a-zA-Z0-9_-]{6,20}$/;

const MEET_PAGE_RE = /^https:\/\/meet\.google\.com\//;
const TEAMS_PAGE_RE = /^https:\/\/teams\.(microsoft|live)\.com\//;
const ZOOM_PAGE_RE = /^https:\/\/([a-z0-9-]+\.)*zoom\.us\/wc\//;
const YOUTUBE_PAGE_RE = /^https:\/\/www\.youtube\.com\//;

export const MEETING_TAB_URLS = [
  'https://meet.google.com/*',
  'https://teams.microsoft.com/*',
  'https://teams.live.com/*',
  'https://*.zoom.us/wc/*',
  'https://app.zoom.us/wc/*'
] as const;

export const CAPTION_TAB_URLS = [
  ...MEETING_TAB_URLS,
  'https://www.youtube.com/*'
] as const;

export const CAPTION_PLATFORM_CONTENT_SCRIPTS = [
  'content-meet.js',
  'content-teams.js',
  'content-zoom.js',
  'content-youtube.js'
] as const;

export function isCaptionPage(url = ''): boolean {
  return (
    MEET_PAGE_RE.test(url) ||
    TEAMS_PAGE_RE.test(url) ||
    ZOOM_PAGE_RE.test(url) ||
    YOUTUBE_PAGE_RE.test(url)
  );
}

export function detectCaptionPlatformFromUrl(url = ''): CaptionPlatform {
  if (YOUTUBE_PAGE_RE.test(url)) return 'youtube';
  if (TEAMS_PAGE_RE.test(url)) return 'teams';
  if (ZOOM_PAGE_RE.test(url)) return 'zoom';
  return 'meet';
}

export function normalizeSessionCode(raw?: string): { code: string; isReal: boolean } {
  const trimmed = (raw || '').trim();
  if (
    REAL_MEET_CODE_RE.test(trimmed) ||
    TEAMS_CODE_RE.test(trimmed) ||
    ZOOM_CODE_RE.test(trimmed)
  ) {
    return { code: trimmed.toLowerCase(), isReal: true };
  }
  if (YOUTUBE_CODE_RE.test(trimmed)) {
    // Preserve original casing for case-sensitive YouTube video IDs.
    return { code: trimmed, isReal: true };
  }
  return { code: trimmed.toLowerCase(), isReal: false };
}
