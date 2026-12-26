import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CAPTION_PLATFORM_CONTENT_SCRIPTS,
  CAPTION_TAB_URLS,
  detectCaptionPlatformFromUrl,
  isCaptionPage,
  MEETING_TAB_URLS,
  normalizeSessionCode
} from '../src/shared/caption-platforms';

interface ManifestContentScript {
  matches: string[];
  js: string[];
}

interface ManifestShape {
  host_permissions: string[];
  content_scripts: ManifestContentScript[];
}

function sampleUrlForMatchPattern(pattern: string): string {
  return pattern.replace('*.zoom.us', 'us05web.zoom.us').replace(/\*$/, 'sample');
}

describe('caption-platforms manifest contract', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../public/manifest.json'), 'utf8')
  ) as ManifestShape;

  it('keeps CAPTION_TAB_URLS, host_permissions, and isCaptionPage in sync with manifest.json', () => {
    const captionScripts = manifest.content_scripts.filter((entry) =>
      entry.js.some((file) =>
        (CAPTION_PLATFORM_CONTENT_SCRIPTS as readonly string[]).includes(file)
      )
    );
    expect(captionScripts).toHaveLength(CAPTION_PLATFORM_CONTENT_SCRIPTS.length);

    for (const script of captionScripts) {
      for (const pattern of script.matches) {
        expect(CAPTION_TAB_URLS, `CAPTION_TAB_URLS missing ${pattern}`).toContain(pattern);
        expect(manifest.host_permissions, `host_permissions missing ${pattern}`).toContain(pattern);
        expect(isCaptionPage(sampleUrlForMatchPattern(pattern)), `isCaptionPage rejected ${pattern}`).toBe(true);

        if (!script.js.includes('content-youtube.js')) {
          expect(MEETING_TAB_URLS, `MEETING_TAB_URLS missing ${pattern}`).toContain(pattern);
        }
      }
    }

    // Multi-label Zoom subdomains must match the manifest wildcard.
    expect(isCaptionPage('https://a.b.zoom.us/wc/123456/join')).toBe(true);
    expect(isCaptionPage('https://example.com/')).toBe(false);
    expect(isCaptionPage('https://zoom.us/pricing')).toBe(false);
  });

  it('detects the expected platform from URLs', () => {
    expect(detectCaptionPlatformFromUrl('https://meet.google.com/abc-defg-hij')).toBe('meet');
    expect(detectCaptionPlatformFromUrl('https://teams.microsoft.com/v2/')).toBe('teams');
    expect(detectCaptionPlatformFromUrl('https://teams.live.com/meet/123')).toBe('teams');
    expect(detectCaptionPlatformFromUrl('https://app.zoom.us/wc/9988/join')).toBe('zoom');
    expect(detectCaptionPlatformFromUrl('https://a.b.zoom.us/wc/9988/join')).toBe('zoom');
    expect(detectCaptionPlatformFromUrl('https://www.youtube.com/watch?v=ABC123')).toBe('youtube');
  });

  it('normalizes real meeting/video codes and rejects generic placeholders', () => {
    expect(normalizeSessionCode('ABC-defg-HIJ')).toEqual({ code: 'abc-defg-hij', isReal: true });
    expect(normalizeSessionCode('teams-Room_01')).toEqual({ code: 'teams-room_01', isReal: true });
    expect(normalizeSessionCode('zoom-1234567890')).toEqual({ code: 'zoom-1234567890', isReal: true });
    expect(normalizeSessionCode('yt-AbCdEf123')).toEqual({ code: 'yt-AbCdEf123', isReal: true });

    expect(normalizeSessionCode('')).toEqual({ code: '', isReal: false });
    expect(normalizeSessionCode('meet-session')).toEqual({ code: 'meet-session', isReal: false });
    expect(normalizeSessionCode('landing')).toEqual({ code: 'landing', isReal: false });
  });
});
