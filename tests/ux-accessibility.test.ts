// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { clampBoxPosition, FloatingSubtitleOverlay } from '../src/content-meet/floating-overlay';
import { extractNotebookTitleFromElement } from '../src/content-notebooklm/index';
import {
  computeChronologicalSessionTitles,
  generateDefaultSessionTitle
} from '../src/shared/storage';
import { groupSegmentsForReading } from '../src/sidepanel/index';
import { DEFAULT_SETTINGS, MeetingSession, TranscriptSegment } from '../src/shared/types';

describe('UX, Accessibility, Clamping & Panel Reading Blocks', () => {
  it('clamps 700x175 floating box dragged to bottom-right inside 1000x700 viewport', () => {
    const pos = clampBoxPosition(920, 650, 700, 175, 1000, 700, 8);
    expect(pos.left).toBe(292);
    expect(pos.top).toBe(517);
    expect(pos.left + 700).toBeLessThanOrEqual(1000 - 8);
    expect(pos.top + 175).toBeLessThanOrEqual(700 - 8);
  });

  it('shows keyboard-focusable CC button immediately and visible PiP label + unavailable notice', async () => {
    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    overlay.setInActiveRoom(true);
    overlay.setCaptionContainerDetected(false);

    const shadow = document.getElementById('mbt-overlay-host')?.shadowRoot;
    const ccBtn = shadow?.querySelector<HTMLButtonElement>('.mbt-empty-btn');
    expect(ccBtn?.tagName).toBe('BUTTON');
    expect(ccBtn?.classList.contains('hidden')).toBe(false);

    const stripButtons = Array.from(shadow?.querySelectorAll<HTMLButtonElement>('.mbt-strip-btn') || []);
    expect(stripButtons.some((b) => b.textContent?.includes('Tách cửa sổ'))).toBe(true);

    // PiP unavailable should show notice instead of failing silently
    const opened = await overlay.togglePictureInPicture();
    expect(opened).toBe(false);
    const notice = shadow?.querySelector<HTMLElement>('.mbt-notice');
    expect(notice?.classList.contains('hidden')).toBe(false);
    expect(notice?.textContent).toContain('PiP');
  });

  it('groups consecutive same-speaker segments into longer reading paragraphs in Side Panel', () => {
    const now = Date.now();
    const segs: TranscriptSegment[] = [
      {
        id: 's1',
        meetingCode: 'abc-defg-hij',
        speaker: 'Host',
        sourceText: '謝謝你！吃看看。',
        translatedText: 'Cảm ơn! Ăn thử xem.',
        isFinal: true,
        status: 'done',
        timestamp: now
      },
      {
        id: 's2',
        meetingCode: 'abc-defg-hij',
        speaker: 'Host',
        sourceText: '抖音很頑固，你多做幾次就習慣了啦。',
        translatedText: 'Douyin rất bướng, làm vài lần sẽ quen.',
        isFinal: true,
        status: 'done',
        timestamp: now + 4000
      },
      {
        id: 's3',
        meetingCode: 'abc-defg-hij',
        speaker: 'Guest',
        sourceText: '好的，我明白了。',
        translatedText: 'Được rồi, tôi hiểu rồi.',
        isFinal: true,
        status: 'done',
        timestamp: now + 9000
      }
    ];

    const blocks = groupSegmentsForReading(segs);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].groupId).toBe('s1');
    expect(blocks[0].segments).toHaveLength(2);
    expect(blocks[0].sourceText).toBe('謝謝你！吃看看。抖音很頑固，你多做幾次就習慣了啦。');
    expect(blocks[1].speaker).toBe('Guest');
  });

  it('keeps a growing live segment in its starting reading block even past 240 combined chars', () => {
    const now = Date.now();
    const firstPart = '這是一段已經穩定的前導句子內容，長度不到兩百四十字。';
    const seg1: TranscriptSegment = {
      id: 'g1',
      meetingCode: 'abc-defg-hij',
      speaker: 'Giảng viên',
      sourceText: firstPart,
      translatedText: 'Đây là câu mở đầu đã ổn định.',
      isFinal: true,
      status: 'done',
      timestamp: now
    };
    const seg2Short: TranscriptSegment = {
      id: 'g2',
      meetingCode: 'abc-defg-hij',
      speaker: 'Giảng viên',
      sourceText: '接著開始講',
      translatedText: 'Tiếp theo bắt đầu nói',
      isFinal: false,
      status: 'done',
      timestamp: now + 1000
    };

    const initialBlocks = groupSegmentsForReading([seg1, seg2Short]);
    expect(initialBlocks).toHaveLength(1);
    expect(initialBlocks[0].groupId).toBe('g1');

    // Now seg2 grows very long (> 230 chars, pushing combined block > 240 chars)
    const seg2Long: TranscriptSegment = {
      ...seg2Short,
      sourceText: '接著開始講'.repeat(48),
      isFinal: true
    };
    const seg3Next: TranscriptSegment = {
      id: 'g3',
      meetingCode: 'abc-defg-hij',
      speaker: 'Giảng viên',
      sourceText: '下一句新開始。',
      translatedText: 'Câu mới tiếp theo.',
      isFinal: true,
      status: 'done',
      timestamp: now + 3000
    };

    const grownBlocks = groupSegmentsForReading([seg1, seg2Long, seg3Next]);
    expect(grownBlocks).toHaveLength(2);
    expect(grownBlocks[0].groupId).toBe('g1');
    expect(grownBlocks[0].segments.map((s) => s.id)).toEqual(['g1', 'g2']);
    expect(grownBlocks[1].groupId).toBe('g3');
  });

  it('verifies Side Panel HTML opens on Captions, has proper labels, collapsible Advanced, and no 3.8/summaryModel', () => {
    const html = fs.readFileSync(
      path.resolve(__dirname, '../src/sidepanel/sidepanel.html'),
      'utf8'
    );
    document.body.innerHTML = html;

    const activePanel = document.querySelector('.tab-panel.active');
    expect(activePanel?.id).toBe('tab-transcript');

    // Associated labels for the 4 audited controls
    for (const id of ['sel-source-lang', 'sel-target-lang', 'sel-translation-mode', 'inp-opacity']) {
      expect(document.querySelector(`label[for="${id}"]`)).not.toBeNull();
    }

    // Collapsible advanced section exists and is collapsed by default
    const adv = document.getElementById('advanced-settings') as HTMLDetailsElement | null;
    expect(adv?.tagName).toBe('DETAILS');
    expect(adv?.open).toBe(false);

    // No summaryModel, gemini-3.8, or notebook destination mode selector remaining
    expect(document.getElementById('sel-summary-model')).toBeNull();
    expect(document.getElementById('sel-notebook-mode')).toBeNull();
    expect(document.getElementById('default-nb-guide')).not.toBeNull();
    expect(html).not.toContain('gemini-3.8');

    // Rename session controls exist
    expect(document.getElementById('btn-rename-session')).not.toBeNull();
    expect(document.getElementById('inp-rename-session')).not.toBeNull();

    // Advanced details has flex-shrink: 0 in CSS so it doesn't collapse inside flex column
    const css = fs.readFileSync(
      path.resolve(__dirname, '../src/sidepanel/sidepanel.css'),
      'utf8'
    );
    expect(css).toMatch(/\.advanced-details\s*\{[^}]*flex-shrink:\s*0/);
  });

  it('extracts real Notebook title from parent project card even when <a> is empty overlay', () => {
    document.body.innerHTML = `
      <project-button>
        <a href="https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded"></a>
        <div class="project-button-title">Họp Sprint Q4 - Sản phẩm AI</div>
        <span>12 sources</span>
      </project-button>
    `;
    const link = document.querySelector('a') as HTMLAnchorElement;
    expect(extractNotebookTitleFromElement(link)).toBe('Họp Sprint Q4 - Sản phẩm AI');
  });

  it('generates YYYY-MM-DD HH:mm #N session titles in ascending chronological order (current = highest)', () => {
    const t1 = new Date(2026, 10, 27, 9, 5, 0).getTime(); // 09:05 -> #1
    const t2 = new Date(2026, 10, 27, 14, 30, 0).getTime(); // 14:30 -> custom renamed
    const t3 = new Date(2026, 10, 27, 20, 52, 0).getTime(); // 20:52 (current) -> #3

    const s1: MeetingSession = {
      id: 'a-1',
      meetingCode: 'abc-defg-hij',
      title: 'Cuộc họp abc-defg-hij',
      startedAt: t1,
      updatedAt: t1,
      segments: []
    };
    const s2: MeetingSession = {
      id: 'a-2',
      meetingCode: 'xyz-uvwx-rst',
      title: 'Họp khách hàng Đài Loan',
      startedAt: t2,
      updatedAt: t2,
      segments: []
    };
    const sLive: MeetingSession = {
      id: 'live-3',
      meetingCode: 'zbb-qfmx-ybr',
      title: generateDefaultSessionTitle(t3, [s1, s2]),
      startedAt: t3,
      updatedAt: t3,
      segments: []
    };

    expect(generateDefaultSessionTitle(t1, [])).toBe('2026-11-27 09:05 #1');
    expect(sLive.title).toBe('2026-11-27 20:52 #3');

    const map = computeChronologicalSessionTitles(sLive, [s2, s1]);
    expect(map.get('a-1')).toBe('2026-11-27 09:05 #1');
    expect(map.get('a-2')).toBe('Họp khách hàng Đài Loan');
    expect(map.get('live-3')).toBe('2026-11-27 20:52 #3');
  });

  it('shows Jump-to-Bottom button in live overlay when scrolled up and ignores duplicate upserts', () => {
    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    const seg: TranscriptSegment = {
      id: 'seg-live-1',
      meetingCode: 'abc-defg-hij',
      speaker: 'Host',
      sourceText: '大家早安，我們開始會議。',
      translatedText: 'Chào buổi sáng mọi người, chúng ta bắt đầu họp.',
      isFinal: true,
      status: 'done',
      timestamp: Date.now()
    };
    overlay.upsertSegment(seg);

    const shadow = document.getElementById('mbt-overlay-host')?.shadowRoot;
    const scrollEl = shadow?.querySelector<HTMLDivElement>('.mbt-scroll')!;
    const jumpBtn = shadow?.querySelector<HTMLButtonElement>('.mbt-jump-bottom')!;

    // At bottom by default -> jump button hidden
    expect(jumpBtn.classList.contains('hidden')).toBe(true);

    // Simulate scrolling up in the live subtitle box
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 600, configurable: true });
    Object.defineProperty(scrollEl, 'clientHeight', { value: 160, configurable: true });
    scrollEl.scrollTop = 120;
    scrollEl.dispatchEvent(new Event('scroll'));

    expect(jumpBtn.classList.contains('hidden')).toBe(false);

    // Duplicate identical upsert must not reset scrollTop to bottom!
    overlay.upsertSegment({ ...seg });
    expect(scrollEl.scrollTop).toBe(120);

    // Clicking jump button jumps back to bottom and hides itself
    jumpBtn.click();
    expect(scrollEl.scrollTop).toBe(600);
    expect(jumpBtn.classList.contains('hidden')).toBe(true);
  });

  it('reparents floating overlay into fullscreen presentation container, preserves scroll, and restores on exit', () => {
    const meetShareStage = document.createElement('div');
    meetShareStage.id = 'meet-share-stage';
    document.body.appendChild(meetShareStage);

    let mockFullscreenEl: Element | null = null;
    const origDesc = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => mockFullscreenEl
    });

    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    try {
      overlay.upsertSegment({
        id: 'seg-fs-1',
        meetingCode: 'abc-defg-hij',
        speaker: 'Presenter',
        sourceText: '我們來看下一張投影片。',
        translatedText: 'Chúng ta xem slide tiếp theo.',
        isFinal: true,
        status: 'done',
        timestamp: Date.now()
      });

      const host = document.getElementById('mbt-overlay-host')!;
      const scrollEl = host.shadowRoot!.querySelector<HTMLDivElement>('.mbt-scroll')!;
      Object.defineProperty(scrollEl, 'scrollHeight', { value: 600, configurable: true });
      Object.defineProperty(scrollEl, 'clientHeight', { value: 160, configurable: true });
      scrollEl.scrollTop = 120;
      scrollEl.dispatchEvent(new Event('scroll'));

      // Simulate entering fullscreen on Meet's shared-screen container
      mockFullscreenEl = meetShareStage;
      document.dispatchEvent(new Event('fullscreenchange'));

      expect(host.parentElement).toBe(meetShareStage);
      expect(scrollEl.scrollTop).toBe(120);
      expect(host.hasAttribute('popover')).toBe(false);

      // Simulate exiting fullscreen back to normal Meet layout
      mockFullscreenEl = null;
      document.dispatchEvent(new Event('fullscreenchange'));

      expect(host.parentElement).toBe(document.documentElement);
      expect(scrollEl.scrollTop).toBe(120);
    } finally {
      overlay.dispose();
      meetShareStage.remove();
      if (origDesc) {
        Object.defineProperty(document, 'fullscreenElement', origDesc);
      } else {
        delete (document as unknown as { fullscreenElement?: Element | null }).fullscreenElement;
      }
    }
  });

  it('uses manual Popover Top-Layer fallback when fullscreen element is a non-container video', () => {
    const video1 = document.createElement('video');
    const video2 = document.createElement('video');
    document.body.append(video1, video2);

    let mockFullscreenEl: Element | null = null;
    const origDesc = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => mockFullscreenEl
    });

    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    try {
      const host = document.getElementById('mbt-overlay-host') as HTMLDivElement & {
        showPopover?: () => void;
        hidePopover?: () => void;
      };
      const showPopoverSpy = vi.fn();
      const hidePopoverSpy = vi.fn();
      host.showPopover = showPopoverSpy;
      host.hidePopover = hidePopoverSpy;

      // Enter fullscreen on <video>
      mockFullscreenEl = video1;
      document.dispatchEvent(new Event('fullscreenchange'));

      expect(host.parentElement).toBe(document.documentElement);
      expect(host.getAttribute('popover')).toBe('manual');
      expect(showPopoverSpy).toHaveBeenCalledTimes(1);

      // Switch fullscreen directly to a second <video> -> must re-enter Top Layer on top
      mockFullscreenEl = video2;
      document.dispatchEvent(new Event('fullscreenchange'));

      expect(hidePopoverSpy).toHaveBeenCalledTimes(1);
      expect(showPopoverSpy).toHaveBeenCalledTimes(2);

      // Exit fullscreen -> hidePopover and clean up popover attribute
      mockFullscreenEl = null;
      document.dispatchEvent(new Event('fullscreenchange'));

      expect(hidePopoverSpy).toHaveBeenCalledTimes(2);
      expect(host.hasAttribute('popover')).toBe(false);
    } finally {
      overlay.dispose();
      video1.remove();
      video2.remove();
      if (origDesc) {
        Object.defineProperty(document, 'fullscreenElement', origDesc);
      } else {
        delete (document as unknown as { fullscreenElement?: Element | null }).fullscreenElement;
      }
    }
  });

  it('self-heals overlay attachment if Meet removes host from fullscreen container on re-render', () => {
    const meetShareStage = document.createElement('div');
    document.body.appendChild(meetShareStage);

    let mockFullscreenEl: Element | null = meetShareStage;
    const origDesc = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => mockFullscreenEl
    });

    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    try {
      const host = document.getElementById('mbt-overlay-host')!;
      expect(host.parentElement).toBe(meetShareStage);

      // Simulate Meet re-rendering the stage subtree and dropping #mbt-overlay-host
      host.remove();
      expect(host.isConnected).toBe(false);

      overlay.upsertSegment({
        id: 'seg-fs-recover',
        meetingCode: 'abc-defg-hij',
        speaker: 'Presenter',
        sourceText: '請看這個圖表。',
        translatedText: 'Hãy xem biểu đồ này.',
        isFinal: true,
        status: 'done',
        timestamp: Date.now()
      });

      expect(host.parentElement).toBe(meetShareStage);
      expect(host.isConnected).toBe(true);
    } finally {
      overlay.dispose();
      meetShareStage.remove();
      if (origDesc) {
        Object.defineProperty(document, 'fullscreenElement', origDesc);
      } else {
        delete (document as unknown as { fullscreenElement?: Element | null }).fullscreenElement;
      }
    }
  });

  it('joins adjacent CJK translated sentences without stray ASCII spaces in groupSegmentsForReading', () => {
    const now = Date.now();
    const cjkTargetSegs: TranscriptSegment[] = [
      {
        id: 'c1',
        meetingCode: 'abc-defg-hij',
        speaker: 'Host',
        sourceText: 'Hello everyone.',
        translatedText: '大家好，我們開始會議。',
        isFinal: true,
        status: 'done',
        timestamp: now
      },
      {
        id: 'c2',
        meetingCode: 'abc-defg-hij',
        speaker: 'Host',
        sourceText: 'Let us review Q2.',
        translatedText: '我們來檢視第二季的進度。',
        isFinal: true,
        status: 'done',
        timestamp: now + 2000
      }
    ];
    const [cjkBlock] = groupSegmentsForReading(cjkTargetSegs);
    expect(cjkBlock.sourceText).toBe('Hello everyone. Let us review Q2.');
    expect(cjkBlock.translatedText).toBe('大家好，我們開始會議。我們來檢視第二季的進度。');

    const latinTargetSegs: TranscriptSegment[] = [
      { ...cjkTargetSegs[0], translatedText: 'Hello everyone.' },
      { ...cjkTargetSegs[1], translatedText: 'Let us review Q2.' }
    ];
    const [latinBlock] = groupSegmentsForReading(latinTargetSegs);
    expect(latinBlock.translatedText).toBe('Hello everyone. Let us review Q2.');
  });

  it('sets lang attributes, SC+TC font stacks, and skips artificial clause gaps after CJK punctuation on Chinese target lines', () => {
    const overlay = new FloatingSubtitleOverlay({
      ...DEFAULT_SETTINGS,
      sourceLang: 'en',
      targetLang: 'zh-TW',
      clauseGapPx: 28
    });
    try {
      overlay.upsertSegment({
        id: 'zh-tw-1',
        meetingCode: 'abc-defg-hij',
        speaker: 'Host',
        sourceText: 'Good morning, everyone. Let us begin.',
        translatedText: '大家早安，我們開始；準備好了嗎？太棒了！第一、第二。',
        isFinal: true,
        status: 'done',
        timestamp: Date.now()
      });

      const shadow = document.getElementById('mbt-overlay-host')?.shadowRoot!;
      const cssText = shadow.querySelector('style')?.textContent ?? '';
      expect(cssText).toContain('PingFang SC');
      expect(cssText).toContain('Noto Sans SC');
      expect(cssText).toContain('Microsoft YaHei');
      expect(cssText).toContain(':lang(zh-Hans)');
      expect(cssText).toContain(':lang(zh-Hant)');

      const viEl = shadow.querySelector<HTMLElement>('.mbt-vi')!;
      expect(viEl.getAttribute('lang')).toBe('zh-Hant');
      expect(viEl.querySelectorAll('.mbt-clause-sep')).toHaveLength(0);
      expect(viEl.textContent).toBe('大家早安，我們開始；準備好了嗎？太棒了！第一、第二。');

      overlay.applySettings({
        ...DEFAULT_SETTINGS,
        sourceLang: 'en',
        targetLang: 'zh-CN',
        clauseGapPx: 28
      });
      expect(shadow.querySelector<HTMLElement>('.mbt-vi')?.getAttribute('lang')).toBe('zh-Hans');

      const panelCss = fs.readFileSync(
        path.resolve(__dirname, '../src/sidepanel/sidepanel.css'),
        'utf8'
      );
      expect(panelCss).toContain('PingFang SC');
      expect(panelCss).toContain('Noto Sans SC');
      expect(panelCss).toContain('.translate-output-text:lang(zh-Hans)');
      expect(panelCss).toContain('.translate-output-text:lang(zh-Hant)');
      expect(panelCss).toContain('Microsoft YaHei');
      expect(panelCss).toContain('.seg-vi:lang(zh-Hans)');
      expect(panelCss).toContain('.seg-vi:lang(zh-Hant)');
    } finally {
      overlay.dispose();
    }
  });

  it('updates overlay buttons, tooltips, drag title, fallback speaker, and error text on live uiLocale switch with existing captions', () => {
    const overlay = new FloatingSubtitleOverlay({
      ...DEFAULT_SETTINGS,
      uiLocale: 'vi',
      showSpeakerInOverlay: true,
      overlayLeft: 40,
      overlayTop: 40
    });
    try {
      overlay.setSegments([
        {
          id: 'err-1',
          meetingCode: 'abc-defg-hij',
          speaker: 'Người nói',
          sourceText: '你好世界',
          translatedText: '',
          isFinal: true,
          status: 'error',
          timestamp: Date.now()
        }
      ]);

      const shadow = document.getElementById('mbt-overlay-host')?.shadowRoot!;
      const dragZone = shadow.querySelector<HTMLDivElement>('.mbt-top-strip')!;
      const stripButtons = Array.from(shadow.querySelectorAll<HTMLButtonElement>('.mbt-strip-btn'));
      const resetBtn = stripButtons[0];
      const pipBtn = stripButtons[1];

      expect(pipBtn.textContent).toBe('⧉ Tách cửa sổ');
      expect(resetBtn.textContent).toBe('↺ Đặt lại vị trí');
      expect(dragZone.title).toContain('Kéo');
      expect(shadow.querySelector('.mbt-speaker')?.textContent).toBe('Người nói');
      expect(shadow.querySelector('.mbt-vi')?.textContent).toBe('Chưa dịch được');

      overlay.applySettings({
        ...DEFAULT_SETTINGS,
        uiLocale: 'en',
        showSpeakerInOverlay: true,
        overlayLeft: 40,
        overlayTop: 40
      });

      expect(pipBtn.textContent).toBe('⧉ Pop out');
      expect(pipBtn.title).toContain('Pop out');
      expect(resetBtn.textContent).toBe('↺ Reset position');
      expect(resetBtn.title).toContain('Reset');
      expect(dragZone.title).toContain('Drag');
      expect(shadow.querySelector('.mbt-speaker')?.textContent).toBe('Speaker');
      expect(shadow.querySelector('.mbt-vi')?.textContent).toBe('Translation unavailable');

      overlay.applySettings({
        ...DEFAULT_SETTINGS,
        uiLocale: 'vi',
        showSpeakerInOverlay: true,
        overlayLeft: 40,
        overlayTop: 40
      });

      expect(pipBtn.textContent).toBe('⧉ Tách cửa sổ');
      expect(resetBtn.textContent).toBe('↺ Đặt lại vị trí');
      expect(shadow.querySelector('.mbt-speaker')?.textContent).toBe('Người nói');
      expect(shadow.querySelector('.mbt-vi')?.textContent).toBe('Chưa dịch được');
    } finally {
      overlay.dispose();
    }
  });
});

