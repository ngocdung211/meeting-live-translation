import { describe, expect, it } from 'vitest';
import {
  analyzeChineseSentence,
  evaluateTokenVisualStyle
} from '../src/shared/chinese-nlp';
import { DEFAULT_SETTINGS } from '../src/shared/types';

describe('chinese-nlp', () => {
  it('segments Traditional Chinese sentences, resolves polyphones, and aligns Pinyin 1-to-1 per character', () => {
    const tokens = analyzeChineseSentence('它有呼吸中止症，我們覺得現在壓力很大。');
    const words = tokens.filter((t) => t.isChineseWord);
    expect(words.length).toBeGreaterThanOrEqual(7);

    // Every Chinese word must have 1-to-1 character Pinyin alignment
    for (const w of words) {
      expect(w.charPinyins).toHaveLength(Array.from(w.surface).length);
    }

    // Check polyphone "覺得" -> "jué de" (not jiào dé)
    const juede = words.find((w) => w.surface === '覺得');
    expect(juede).toBeDefined();
    expect(juede?.charPinyins).toEqual(['jué', 'de']);

    // Check elementary words vs high-level medical words
    const ta = words.find((w) => w.surface === '它')!;
    const huxi = words.find((w) => w.surface === '呼吸')!;
    const hendà = words.find((w) => w.surface === '很大');

    expect(ta.rank).toBeLessThanOrEqual(150);
    expect(huxi.rank).toBeGreaterThan(600);
    if (hendà) {
      expect(hendà.rank).toBeLessThanOrEqual(150);
    }
  });

  it('applies customizable hidePinyinThreshold, highLevelThreshold, Known words, and Saved words', () => {
    const tokens = analyzeChineseSentence('它有呼吸中止症');
    const ta = tokens.find((t) => t.surface === '它')!;
    const huxi = tokens.find((t) => t.surface === '呼吸')!;

    const settings = {
      ...DEFAULT_SETTINGS,
      showPinyin: true,
      hidePinyinThreshold: 150,
      enableLevelColor: true,
      highLevelThreshold: 600
    };

    // Familiar word (rank <= 150): Pinyin hidden, familiar default color (#ffffff)
    const taStyle = evaluateTokenVisualStyle(ta, settings, new Set(), new Set());
    expect(taStyle.showPinyin).toBe(false);
    expect(taStyle.colorType).toBe('familiar');

    // High-level word (rank > 600): Pinyin shown, high-level color (#fbbf24)
    const huxiStyle = evaluateTokenVisualStyle(huxi, settings, new Set(), new Set());
    expect(huxiStyle.showPinyin).toBe(true);
    expect(huxiStyle.colorType).toBe('high');

    // If user marks "呼吸" as Known -> hides Pinyin & reverts to familiar white color!
    const huxiKnown = evaluateTokenVisualStyle(
      huxi,
      settings,
      new Set([huxi.simplified]),
      new Set()
    );
    expect(huxiKnown.showPinyin).toBe(false);
    expect(huxiKnown.colorType).toBe('familiar');

    // If user Stars/Saves a word -> always shows Pinyin & uses saved color!
    const taSaved = evaluateTokenVisualStyle(ta, settings, new Set(), new Set([ta.simplified]));
    expect(taSaved.showPinyin).toBe(true);
    expect(taSaved.colorType).toBe('saved');
  });
});
