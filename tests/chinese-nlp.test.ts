import { describe, expect, it } from 'vitest';
import {
  analyzeChineseSentence,
  evaluateTokenVisualStyle,
  formatLevelLabel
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
      showInlineGloss: true,
      hidePinyinThreshold: 150,
      hideLookupThreshold: 150,
      enableLevelColor: true,
      highLevelThreshold: 600
    };

    // Familiar word (rank <= 150): Pinyin & inline gloss hidden, popup lookup remains enabled, familiar default color (#ffffff)
    const taStyle = evaluateTokenVisualStyle(ta, settings, new Set(), new Set());
    expect(taStyle.showPinyin).toBe(false);
    expect(taStyle.showInlineGloss).toBe(false);
    expect(taStyle.showLookup).toBe(true);
    expect(taStyle.colorType).toBe('familiar');

    // High-level word (rank > 600): Pinyin, inline gloss & popup lookup shown, high-level color (#fbbf24)
    const huxiStyle = evaluateTokenVisualStyle(huxi, settings, new Set(), new Set());
    expect(huxiStyle.showPinyin).toBe(true);
    expect(huxiStyle.showInlineGloss).toBe(true);
    expect(huxiStyle.showLookup).toBe(true);
    expect(huxiStyle.colorType).toBe('high');

    // Setting hideLookupThreshold independently (0) enables inline gloss on familiar words while keeping Pinyin hidden
    const taGlossAll = evaluateTokenVisualStyle(
      ta,
      { ...settings, hideLookupThreshold: 0 },
      new Set(),
      new Set()
    );
    expect(taGlossAll.showPinyin).toBe(false);
    expect(taGlossAll.showInlineGloss).toBe(true);
    expect(taGlossAll.showLookup).toBe(true);

    // Turning showInlineGloss off hides inline gloss even on high-level words while keeping popup lookup enabled
    const huxiNoGloss = evaluateTokenVisualStyle(
      huxi,
      { ...settings, showInlineGloss: false },
      new Set(),
      new Set()
    );
    expect(huxiNoGloss.showInlineGloss).toBe(false);
    expect(huxiNoGloss.showLookup).toBe(true);

    // Turning wordLookupMode off disables popup lookup without hiding inline glosses
    const huxiLookupOff = evaluateTokenVisualStyle(
      huxi,
      { ...settings, wordLookupMode: 'off' },
      new Set(),
      new Set()
    );
    expect(huxiLookupOff.showLookup).toBe(false);
    expect(huxiLookupOff.showInlineGloss).toBe(true);

    // If user marks "呼吸" as Known -> hides Pinyin & inline gloss, reverts to familiar white color!
    const huxiKnown = evaluateTokenVisualStyle(
      huxi,
      settings,
      new Set([huxi.simplified]),
      new Set()
    );
    expect(huxiKnown.showPinyin).toBe(false);
    expect(huxiKnown.showInlineGloss).toBe(false);
    expect(huxiKnown.colorType).toBe('familiar');

    // If user Stars/Saves a word -> always shows Pinyin & inline gloss, uses saved color!
    const taSaved = evaluateTokenVisualStyle(ta, settings, new Set(), new Set([ta.simplified]));
    expect(taSaved.showPinyin).toBe(true);
    expect(taSaved.showInlineGloss).toBe(true);
    expect(taSaved.colorType).toBe('saved');
  });

  it('caches analyzeChineseSentence results in a bounded LRU cache without leaking mutations', () => {
    const first = analyzeChineseSentence('它有呼吸中止症，所以比較缺氧。');
    const second = analyzeChineseSentence('它有呼吸中止症，所以比較缺氧。');
    expect(second).toEqual(first);
    // Cached output is isolated from caller mutations (or immutable).
    const snapshot = structuredClone(first);
    first.push({
      surface: 'MUTATED',
      simplified: 'MUTATED',
      isChineseWord: false,
      pinyin: '',
      charPinyins: [],
      level: 0,
      rank: 0
    });
    expect(analyzeChineseSentence('它有呼吸中止症，所以比較缺氧。')).toEqual(snapshot);

    // Fill beyond LRU bound (512) and ensure subsequent lookups still succeed accurately.
    for (let i = 0; i < 600; i++) {
      const tokens = analyzeChineseSentence(`測試第${i}個句子`);
      expect(tokens.map((t) => t.surface).join('')).toBe(`測試第${i}個句子`);
    }
    expect(analyzeChineseSentence('它有呼吸中止症，所以比較缺氧。')).toEqual(snapshot);
  });

  it('localizes the HSK 6+ tier label in English and Vietnamese', () => {
    expect(formatLevelLabel(7, 6000, 'en')).toBe('Advanced / Specialized (HSK 6+)');
    expect(formatLevelLabel(7, 6000, 'vi')).toBe('Từ nâng cao / Chuyên ngành (HSK 6+)');
    expect(formatLevelLabel(7, 6000)).toBe('Từ nâng cao / Chuyên ngành (HSK 6+)');
    expect(formatLevelLabel(3, 420, 'en')).toBe('HSK 3 (#420)');
    expect(formatLevelLabel(0, 0, 'en')).toBe('');
  });
});

