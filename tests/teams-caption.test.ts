// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyTeamsNativeCaptionVisibility,
  detectTeamsMeetingCode,
  extractTeamsSpeakerBlocks,
  findTeamsCaptionContainer
} from '../src/content-teams/dom-detector';
import { isExcludedWebTarget } from '../src/content-web/exclusions';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('Microsoft Teams Web caption detector', () => {
  it('generates teams-prefixed meeting codes from thread URLs, query params, and fallback', () => {
    expect(
      detectTeamsMeetingCode(
        'https://teams.microsoft.com/l/meetup-join/19%3ameeting_AbCdEf12345%40thread.v2/0'
      )
    ).toBe('teams-abcdef12345');
    expect(
      detectTeamsMeetingCode('https://teams.live.com/meet/987654321?p=abc')
    ).toBe('teams-987654321');
    expect(
      detectTeamsMeetingCode('https://teams.microsoft.com/v2/?meetingId=Sprint-Sync_01')
    ).toBe('teams-sprint-sync_01');
    expect(detectTeamsMeetingCode('https://teams.microsoft.com/v2/')).toBe('teams-room');
  });

  it('finds caption containers across primary data-tid and ARIA fallbacks', () => {
    document.body.innerHTML = `
      <div data-tid="closed-captions-renderer">
        <div data-tid="closed-caption-renderer-wrapper">
          <span data-tid="author">Alice Chen</span>
          <span data-tid="closed-caption-text">我們討論這個專案的潛力。</span>
        </div>
      </div>
    `;
    const primary = findTeamsCaptionContainer();
    expect(primary?.getAttribute('data-tid')).toBe('closed-captions-renderer');
    expect(isExcludedWebTarget(primary?.querySelector('[data-tid="closed-caption-text"]') ?? null)).toBe(true);

    document.body.innerHTML = `
      <section role="region" aria-label="Live captions">
        <div class="fui-ChatMessageCompact">
          <span class="ui-chat__message__author">Bob Lin</span>
          <div class="ui-chat__message__content">今天先確認進度。</div>
        </div>
      </section>
    `;
    const fallback = findTeamsCaptionContainer();
    expect(fallback?.getAttribute('role')).toBe('region');
    const blocks = extractTeamsSpeakerBlocks(fallback!);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].speaker).toBe('Bob Lin');
    expect(blocks[0].fullText).toBe('今天先確認進度。');
  });

  it('extracts multi-speaker blocks and toggles native visibility safely', () => {
    document.body.innerHTML = `
      <div data-tid="closed-caption-v2-window-wrapper">
        <div data-tid="closed-caption-v2-item">
          <span data-tid="closed-caption-author">Dr. Wang</span>
          <span data-tid="caption-text">這個數值看起來很穩定。</span>
        </div>
        <div data-tid="closed-caption-v2-item">
          <span class="speaker-name">May</span>
          <span class="caption-text-line">好的，謝謝醫生。</span>
        </div>
      </div>
    `;
    const container = findTeamsCaptionContainer()!;
    const blocks = extractTeamsSpeakerBlocks(container);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ speaker: 'Dr. Wang', fullText: '這個數值看起來很穩定。' });
    expect(blocks[1]).toMatchObject({ speaker: 'May', fullText: '好的，謝謝醫生。' });

    applyTeamsNativeCaptionVisibility(container, true);
    expect(container.dataset.mbtHidden).toBe('1');
    expect(container.dataset.mbtCaptionSurface).toBe('true');
    expect(container.style.opacity).toBe('0.01');

    applyTeamsNativeCaptionVisibility(container, false);
    expect(container.dataset.mbtHidden).toBeUndefined();
    expect(container.style.opacity).toBe('');
  });
});
