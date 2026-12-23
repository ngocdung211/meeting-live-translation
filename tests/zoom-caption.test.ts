// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyZoomNativeCaptionVisibility,
  detectZoomMeetingCode,
  extractZoomSpeakerBlocks,
  findZoomCaptionContainer
} from '../src/content-zoom/dom-detector';
import { isExcludedWebTarget } from '../src/content-web/exclusions';

afterEach(() => {
  document.body.replaceChildren();
});

describe('Zoom Web Client caption detector', () => {
  it('generates zoom-prefixed meeting codes from /wc/<id>, query params, and fallback', () => {
    expect(
      detectZoomMeetingCode('https://app.zoom.us/wc/1234567890/join')
    ).toBe('zoom-1234567890');
    expect(
      detectZoomMeetingCode('https://us05web.zoom.us/wc/join/987654321?pwd=abc')
    ).toBe('zoom-room');
    expect(
      detectZoomMeetingCode('https://app.zoom.us/wc/join?meetingNumber=555666777')
    ).toBe('zoom-555666777');
    expect(detectZoomMeetingCode('https://app.zoom.us/wc/home')).toBe('zoom-room');
  });

  it('finds caption containers and excludes them from web learning', () => {
    document.body.innerHTML = `
      <div class="live-transcription-subtitle__box">
        <span class="live-transcription-subtitle__speaker">Dr. Lin</span>
        <span class="live-transcription-subtitle__text">我們今天討論睡眠品質與血氧濃度。</span>
      </div>
    `;
    const container = findZoomCaptionContainer();
    expect(container).not.toBeNull();
    expect(isExcludedWebTarget(container?.querySelector('.live-transcription-subtitle__text') ?? null)).toBe(true);

    const blocks = extractZoomSpeakerBlocks(container!);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      speaker: 'Dr. Lin',
      fullText: '我們今天討論睡眠品質與血氧濃度。'
    });
  });

  it('supports inline speaker prefix parsing and fallback item selectors', () => {
    document.body.innerHTML = `
      <div id="live-transcription-subtitle">
        <div class="live-transcription-subtitle__item">Alex: 這個方案很有潛力。</div>
        <div class="live-transcription-subtitle__item">Mei: 好，我們下週追蹤。</div>
      </div>
    `;
    const container = findZoomCaptionContainer()!;
    const blocks = extractZoomSpeakerBlocks(container);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ speaker: 'Alex', fullText: '這個方案很有潛力。' });
    expect(blocks[1]).toMatchObject({ speaker: 'Mei', fullText: '好，我們下週追蹤。' });

    applyZoomNativeCaptionVisibility(container, true);
    expect(container.dataset.mbtHidden).toBe('1');
    expect(container.style.opacity).toBe('0.01');
    applyZoomNativeCaptionVisibility(container, false);
    expect(container.dataset.mbtHidden).toBeUndefined();
    expect(container.style.opacity).toBe('');
  });
});
