// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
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
});
