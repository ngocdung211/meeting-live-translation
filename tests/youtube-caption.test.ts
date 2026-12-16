// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FloatingSubtitleOverlay } from '../src/content-meet/floating-overlay';
import {
  applyYouTubeNativeCaptionVisibility,
  detectYouTubeVideoId,
  extractYouTubeCaptionText,
  getYouTubeCaptionState,
  getYouTubeVideoSpeaker,
  isYouTubeAdPlaying,
  triggerYouTubeCaptionsButton,
  YouTubeCaptionStream
} from '../src/content-youtube/dom-detector';
import { RollingCaptionProcessor } from '../src/shared/segmenter';
import { DEFAULT_SETTINGS } from '../src/shared/types';

describe('YouTube DOM & URL detection', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    delete document.documentElement.dataset.mbtHideYtCaptions;
    document.getElementById('mbt-hide-yt-captions-style')?.remove();
  });

  it('detects video IDs across watch, live, shorts, embed routes and rejects non-video or short IDs', () => {
    expect(detectYouTubeVideoId({ pathname: '/watch', search: '?v=dQw4w9WgXcQ&t=42s' })).toBe(
      'yt-dQw4w9WgXcQ'
    );
    expect(detectYouTubeVideoId({ pathname: '/live/AbC_123-xyz', search: '?feature=share' })).toBe(
      'yt-AbC_123-xyz'
    );
    expect(detectYouTubeVideoId({ pathname: '/shorts/sH0rT_9981', search: '' })).toBe(
      'yt-sH0rT_9981'
    );
    expect(detectYouTubeVideoId({ pathname: '/embed/eMbEd-12345', search: '' })).toBe(
      'yt-eMbEd-12345'
    );
    expect(detectYouTubeVideoId({ pathname: '/', search: '' })).toBe('');
    expect(detectYouTubeVideoId({ pathname: '/results', search: '?search_query=chinese' })).toBe('');
    expect(detectYouTubeVideoId({ pathname: '/watch', search: '?v=abc' })).toBe('');
  });

  it('extracts visual lines and segments cleanly while ignoring zero-width artifacts', () => {
    const container = document.createElement('div');
    container.className = 'ytp-caption-window-container';
    container.innerHTML = `
      <div class="caption-window">
        <span class="captions-text">
          <span class="caption-visual-line">
            <span class="ytp-caption-segment">\u200bHello\u00a0</span>
            <span class="ytp-caption-segment">world   today</span>
          </span>
          <span class="caption-visual-line">
            <span class="ytp-caption-segment">how are you?</span>
          </span>
        </span>
      </div>
    `;
    expect(extractYouTubeCaptionText(container)).toBe('Hello world today\nhow are you?');

    const flatContainer = document.createElement('div');
    flatContainer.innerHTML = `<span class="ytp-caption-segment">大家好\u200b今天</span>`;
    expect(extractYouTubeCaptionText(flatContainer)).toBe('大家好今天');
  });

  it('reads caption button state, toggles captions, detects ads, extracts channel speaker, and toggles native hiding', () => {
    document.body.innerHTML = `
      <div id="movie_player" class="html5-video-player">
        <div class="ytp-caption-window-container"></div>
        <button class="ytp-subtitles-button" aria-pressed="false"></button>
      </div>
      <div id="owner"><div id="channel-name"><a>Taiwan AI Lab</a></div></div>
    `;

    expect(getYouTubeVideoSpeaker(document)).toBe('Taiwan AI Lab');
    expect(isYouTubeAdPlaying(document)).toBe(false);
    expect(getYouTubeCaptionState(document)).toBe('off');

    const btn = document.querySelector<HTMLButtonElement>('.ytp-subtitles-button')!;
    const clickSpy = vi.fn(() => {
      btn.setAttribute('aria-pressed', 'true');
    });
    btn.addEventListener('click', clickSpy);

    expect(triggerYouTubeCaptionsButton(document)).toBe(true);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(getYouTubeCaptionState(document)).toBe('on');

    btn.style.display = 'none';
    expect(getYouTubeCaptionState(document)).toBe('unavailable');
    expect(triggerYouTubeCaptionsButton(document)).toBe(false);

    document.getElementById('movie_player')!.classList.add('ad-showing');
    expect(isYouTubeAdPlaying(document)).toBe(true);

    applyYouTubeNativeCaptionVisibility(true, document);
    expect(document.documentElement.dataset.mbtHideYtCaptions).toBe('1');
    const styleText = document.getElementById('mbt-hide-yt-captions-style')?.textContent || '';
    expect(styleText).toContain('opacity: 0.001 !important');
    expect(styleText).not.toContain('display: none');

    applyYouTubeNativeCaptionVisibility(false, document);
    expect(document.documentElement.dataset.mbtHideYtCaptions).toBeUndefined();
  });
});

describe('YouTubeCaptionStream & RollingCaptionProcessor integration', () => {
  it('stitches auto-generated English 2-line roll-up captions without duplication and soft-breaks long unpunctuated streams', () => {
    const stream = new YouTubeCaptionStream();
    const proc = new RollingCaptionProcessor('yt-enVideo01', { minSentences: 2, minUnits: 12 });
    const finalized: string[] = [];

    const frames = [
      'welcome back everyone today we',
      'welcome back everyone today we are exploring',
      'today we are exploring\nhow large language models work in practice',
      'how large language models work in practice\nand why attention layers scale with context length'
    ];

    let now = 1000;
    for (const frame of frames) {
      const update = stream.ingest(frame, { minUnits: 12 });
      if (!update) continue;
      if (update.breakBefore) {
        finalized.push(...proc.flushAll(now).map((s) => s.sourceText));
      }
      const emitted = proc.processBlock(
        { blockKey: update.blockKey, speaker: 'TechTalk', fullText: update.fullText },
        now
      );
      finalized.push(...emitted.filter((s) => s.isFinal).map((s) => s.sourceText));
      now += 800;
    }
    finalized.push(...proc.flushAll(now + 5000).map((s) => s.sourceText));

    expect(finalized.length).toBeGreaterThanOrEqual(2);
    const combined = finalized.join(' ');
    expect(combined).toContain('welcome back everyone today we are exploring');
    expect(combined).toContain('context length');
    // Overlapping window phrase "today we are exploring" must appear only once!
    expect(combined.match(/today we are exploring/g)?.length).toBe(1);
  });

  it('stitches auto-generated Chinese roll-up captions and handles minor ASR tail revisions', () => {
    const stream = new YouTubeCaptionStream();
    const proc = new RollingCaptionProcessor('yt-zhVideo01', { minSentences: 2, minUnits: 12 });

    let u = stream.ingest('今天我們來看看這個系統', { minUnits: 12 });
    expect(u?.fullText).toBe('今天我們來看看這個系統');

    // Minor ASR tail revision before rolling forward
    u = stream.ingest('今天我們來看看這個新統', { minUnits: 12 });
    expect(u?.fullText).toBe('今天我們來看看這個新統');
    expect(u?.breakBefore).toBe(false);

    // Next roll-up overlaps suffix
    u = stream.ingest('來看看這個新統的實際表現非常穩定。接下來進入測試階段', { minUnits: 12 });
    expect(u?.fullText).toBe('今天我們來看看這個新統的實際表現非常穩定。接下來進入測試階段');

    const emitted = proc.processBlock(
      { blockKey: u!.blockKey, speaker: '講者', fullText: u!.fullText },
      2000
    );
    expect(emitted.some((s) => s.sourceText.includes('今天我們來看看這個新統'))).toBe(true);
  });

  it('groups very short manual cues with a space separator, breaks normal cues cleanly, and resets on seek', () => {
    const stream = new YouTubeCaptionStream();
    const proc = new RollingCaptionProcessor('yt-cueVideo1', { minSentences: 2, minUnits: 12 });

    // Very short cue (< 12 units, no strong punctuation)
    let u1 = stream.ingest('大家好', { minUnits: 12 });
    expect(u1?.breakBefore).toBe(false);
    proc.processBlock({ blockKey: u1!.blockKey, speaker: 'Host', fullText: u1!.fullText }, 1000);

    // Next short cue joins with space separator instead of fusing CJK tokens directly
    let u2 = stream.ingest('今天我們主要介紹產品架構與後續規劃。', { minUnits: 12 });
    expect(u2?.breakBefore).toBe(false);
    expect(u2?.fullText).toBe('大家好 今天我們主要介紹產品架構與後續規劃。');
    proc.processBlock({ blockKey: u2!.blockKey, speaker: 'Host', fullText: u2!.fullText }, 2000);

    // Distinct cue after strong-punctuated buffer breaks cleanly into new block
    let u3 = stream.ingest('現在先看第一張簡報的數據統計。', { minUnits: 12 });
    expect(u3?.breakBefore).toBe(true);
    const flushed = proc.flushAll(3000);
    expect(flushed).toHaveLength(1);
    expect(flushed[0].sourceText).toBe('大家好 今天我們主要介紹產品架構與後續規劃。');

    proc.processBlock({ blockKey: u3!.blockKey, speaker: 'Host', fullText: u3!.fullText }, 3100);

    // Seek reset separates pre-seek and post-seek cues
    const preSeekFlushed = proc.flushAll(4000);
    expect(preSeekFlushed.map((s) => s.sourceText)).toContain('現在先看第一張簡報的數據統計。');
    stream.reset();
    proc.reset();

    const postSeek = stream.ingest('跳轉之後的新章節內容。', { minUnits: 12 });
    expect(postSeek?.fullText).toBe('跳轉之後的新章節內容。');
    expect(postSeek?.breakBefore).toBe(false);
  });
});

describe('FloatingSubtitleOverlay YouTube integration', () => {
  it('shows YouTube CC prompt and prevents click/dblclick bubbling inside fullscreen #movie_player', () => {
    const moviePlayer = document.createElement('div');
    moviePlayer.id = 'movie_player';
    document.body.appendChild(moviePlayer);

    const playerClickSpy = vi.fn();
    const playerDblClickSpy = vi.fn();
    moviePlayer.addEventListener('click', playerClickSpy);
    moviePlayer.addEventListener('dblclick', playerDblClickSpy);

    let mockFullscreenEl: Element | null = moviePlayer;
    const origDesc = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => mockFullscreenEl
    });

    const toggleSpy = vi.fn();
    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS, {
      platformName: 'YouTube',
      onToggleMeetCC: toggleSpy
    });

    try {
      overlay.setInActiveRoom(true);
      overlay.setCaptionContainerDetected(false);

      const host = document.getElementById('mbt-overlay-host')!;
      expect(host.parentElement).toBe(moviePlayer);

      const emptyBtn = host.shadowRoot!.querySelector<HTMLButtonElement>('.mbt-empty-btn')!;
      expect(emptyBtn.textContent).toContain('YouTube');
      emptyBtn.click();
      expect(toggleSpy).toHaveBeenCalledTimes(1);

      const box = host.shadowRoot!.querySelector<HTMLElement>('.mbt-box')!;
      box.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      box.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));

      expect(playerClickSpy).not.toHaveBeenCalled();
      expect(playerDblClickSpy).not.toHaveBeenCalled();
    } finally {
      overlay.dispose();
      moviePlayer.remove();
      if (origDesc) {
        Object.defineProperty(document, 'fullscreenElement', origDesc);
      } else {
        delete (document as unknown as { fullscreenElement?: Element | null }).fullscreenElement;
      }
    }
  });
});
