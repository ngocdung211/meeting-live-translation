import { describe, expect, it } from 'vitest';
import { stripMeetUiNoise } from '../src/content-meet/dom-detector';
import { RollingCaptionProcessor, splitIntoSentences } from '../src/shared/segmenter';

const SCREENSHOT_PARAGRAPH =
  '它有呼吸中止症。他就會比較缺氧缺氧，那就氧化，其實它就是眼袋的影響到很多很。多一個問題啊。就是。反應遲鈍，但是看起來。其實它會跟睡眠的情形。所以不單純把它當作是。血氧它其實呢，也可以把他看的是跟睡眠充不充足的一個觀念，而且現在我覺得我們現在的人坐在壓力。我有時候你一直去想這個壓力到哪裡就是明明好像物質生活過的挺不錯，但是其實真的去評估，我覺得近年來了。可以聽到身邊的一些精神相關的一些壓力引起的這種。問非常多運從。';

describe('stripMeetUiNoise', () => {
  it('removes arrow_downward and Chuyển xuống dưới cùng UI strings cleanly', () => {
    const raw =
      'arrow_downwardChuyển xuống dưới cùng 它有呼吸中止症。 arrow_downwardChuyển xuống dưới cùng';
    expect(stripMeetUiNoise(raw)).toBe('它有呼吸中止症。');
  });
});

describe('splitIntoSentences (Smart 2+ Sentence Grouping)', () => {
  it('groups short consecutive sentences into comfortable 2+ sentence chunks before breaking', () => {
    const shortSeries = '好的。沒問題。我們今天主要討論產品上線的時程跟測試結果。下一階段我們再評估。';
    const { sentences } = splitIntoSentences(shortSeries);

    // "好的。" (2 chars) + "沒問題。" (3 chars) are too short alone -> grouped together with the 3rd sentence!
    expect(sentences[0]).toContain('好的。沒問題。我們今天主要討論產品上線的時程跟測試結果。');
    expect(sentences).toHaveLength(2);
  });

  it('splits real Taiwanese Mandarin Meet paragraph into balanced multi-sentence blocks', () => {
    const { sentences, endsWithStrongPunct } = splitIntoSentences(SCREENSHOT_PARAGRAPH);
    expect(endsWithStrongPunct).toBe(true);
    expect(sentences.length).toBeGreaterThanOrEqual(4);
    expect(sentences.length).toBeLessThanOrEqual(8);

    // Tiny fragment "就是。" should never stand alone
    expect(sentences.some((s) => s === '就是。')).toBe(false);
  });

  it('preserves decimal numbers like 95.5% without false breaks', () => {
    const { sentences } = splitIntoSentences(
      '目前血氧飽和度在 95.5% 到 100% 之間。下一階段我們再做完整的壓力測試與臨床評估。'
    );
    expect(sentences).toHaveLength(1);
    expect(sentences[0]).toContain('95.5%');
  });
});

describe('RollingCaptionProcessor', () => {
  it('waits until 2 sentences of sufficient length before committing, and avoids premature flush on short breath pauses', () => {
    const proc = new RollingCaptionProcessor('spk-fjkx-tis');

    // 1. Short first sentence
    let out = proc.processBlock(
      { blockKey: 'b1', speaker: 'Bạn', fullText: '它有呼吸中止症。' },
      1000
    );
    expect(out).toHaveLength(1);
    expect(out[0].isFinal).toBe(false);

    // Short breath pause (2.0s) should NOT flush a short 7-char sentence prematurely!
    expect(proc.flushIdle(3000, 2600, 4500)).toHaveLength(0);

    // 2. Second sentence arrives (now 2 sentences & >= 22 chars), followed by start of 3rd sentence -> commits first 2-sentence block!
    out = proc.processBlock(
      {
        blockKey: 'b1',
        speaker: 'Bạn',
        fullText: '它有呼吸中止症。他就會比較缺氧，其實跟睡眠很有關係。我們下週再評估'
      },
      3500
    );

    const finals = out.filter((s) => s.isFinal);
    const lives = out.filter((s) => !s.isFinal);
    expect(finals).toHaveLength(1);
    expect(finals[0].sourceText).toBe('它有呼吸中止症。他就會比較缺氧，其實跟睡眠很有關係。');
    expect(lives).toHaveLength(1);
    expect(lives[0].sourceText).toBe('我們下週再評估');

    // 3. Long silence (>4.5s) flushes the final trailing remark cleanly
    const flushed = proc.flushIdle(9000, 2600, 4500);
    expect(flushed).toHaveLength(1);
    expect(flushed[0].isFinal).toBe(true);
    expect(flushed[0].sourceText).toBe('我們下週再評估');
  });

  it('never splits an unfinished long sentence or ejects a growing 2nd sentence from its box', () => {
    const longUnfinished =
      '我們今天要討論的重點包含整個深度學習模型在低功耗晶片上的推論延遲，以及記憶體頻寬的瓶頸問題，還有量化之後的準確率變化';
    const { sentences } = splitIntoSentences(longUnfinished);
    expect(sentences).toHaveLength(1);
    expect(sentences[0]).toBe(longUnfinished);

    const proc = new RollingCaptionProcessor('mic-session', { minSentences: 2, minUnits: 12 });
    const s1 = '先看第一點。';
    const s2Short = '這個模型的參數量';
    const s2Long =
      '這個模型的參數量非常龐大，如果在邊緣裝置上直接部署未經過剪枝與量化的權重，記憶體跟延遲都會超出限制，所以必須做蒸餾。';

    // Step 1: 1st sentence + start of 2nd sentence share the same live box
    let out = proc.processBlock({ blockKey: 'b1', speaker: 'Giảng viên', fullText: `${s1}${s2Short}` }, 1000);
    expect(out).toHaveLength(1);
    expect(out[0].isFinal).toBe(false);
    const box1Id = out[0].id;
    expect(out[0].sourceText).toBe(`${s1}${s2Short}`);

    // Step 2: 2nd sentence grows very long -> stays in the SAME box (same id, never ejected)
    out = proc.processBlock({ blockKey: 'b1', speaker: 'Giảng viên', fullText: `${s1}${s2Long}` }, 2000);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe(box1Id);
    expect(out[0].isFinal).toBe(false);
    expect(out[0].sourceText).toBe(`${s1}${s2Long}`);

    // Step 3: Only when a NEW 3rd sentence begins does Box 1 commit and Box 2 start
    out = proc.processBlock(
      { blockKey: 'b1', speaker: 'Giảng viên', fullText: `${s1}${s2Long}我們看下一個實驗` },
      3000
    );
    const finals = out.filter((s) => s.isFinal);
    const lives = out.filter((s) => !s.isFinal);
    expect(finals).toHaveLength(1);
    expect(finals[0].id).toBe(box1Id);
    expect(finals[0].sourceText).toBe(`${s1}${s2Long}`);
    expect(lives).toHaveLength(1);
    expect(lives[0].id).not.toBe(box1Id);
    expect(lives[0].sourceText).toBe('我們看下一個實驗');
  });
});
