import type { CaptionSettings } from './content-settings';
import * as OpenCCT2CN from 'opencc-js/t2cn';
import { pinyin } from 'pinyin-pro';
import { HSK_WORDS_BY_LEVEL } from './hsk-data';

export interface AnalyzedToken {
  surface: string;
  simplified: string;
  isChineseWord: boolean;
  pinyin: string;
  charPinyins: string[];
  level: number; // 1..6 (HSK) or 7 (Advanced / Specialized)
  rank: number; // 1..5000 or 6000 for Level 7+
}

export interface TokenVisualStyle {
  showPinyin: boolean;
  showInlineGloss: boolean;
  showLookup: boolean;
  colorType: 'familiar' | 'high' | 'saved';
  isKnown: boolean;
  isSaved: boolean;
}

// Initialize Traditional (Taiwan) -> Simplified converter lazily on first use
let toSimplifiedFn: ((text: string) => string) | null = null;
function getToSimplified(): (text: string) => string {
  if (!toSimplifiedFn) {
    toSimplifiedFn = OpenCCT2CN.Converter({ from: 'tw', to: 'cn' });
  }
  return toSimplifiedFn;
}

// Build O(1) word rank map (1..5000) and character minimum-level fallback map lazily
let wordRankMap: Map<string, { level: number; rank: number }> | null = null;
let charMinMap: Map<string, { level: number; rank: number }> | null = null;

function ensureDifficultyMaps(): {
  wordMap: Map<string, { level: number; rank: number }>;
  charMap: Map<string, { level: number; rank: number }>;
} {
  if (wordRankMap && charMinMap) {
    return { wordMap: wordRankMap, charMap: charMinMap };
  }
  const wMap = new Map<string, { level: number; rank: number }>();
  const cMap = new Map<string, { level: number; rank: number }>();
  let runningRank = 1;
  for (let lvl = 1; lvl <= 6; lvl++) {
    const words = HSK_WORDS_BY_LEVEL[lvl] || [];
    for (const w of words) {
      const rank = runningRank++;
      if (!wMap.has(w)) {
        wMap.set(w, { level: lvl, rank });
      }
      for (const ch of w) {
        if (!cMap.has(ch)) {
          cMap.set(ch, { level: lvl, rank });
        }
      }
    }
  }
  for (const [k, v] of Object.entries(SPOKEN_COMMON_OVERRIDES)) {
    wMap.set(k, v);
  }
  wordRankMap = wMap;
  charMinMap = cMap;
  return { wordMap: wMap, charMap: cMap };
}

// Essential spoken pronouns & particles that every learner treats as core basics
const SPOKEN_COMMON_OVERRIDES: Record<string, { level: number; rank: number }> = {
  我: { level: 1, rank: 1 },
  你: { level: 1, rank: 2 },
  他: { level: 1, rank: 3 },
  她: { level: 1, rank: 4 },
  它: { level: 1, rank: 5 },
  我们: { level: 1, rank: 6 },
  你们: { level: 1, rank: 7 },
  他们: { level: 1, rank: 8 },
  她们: { level: 1, rank: 9 },
  它们: { level: 1, rank: 10 },
  的: { level: 1, rank: 11 },
  是: { level: 1, rank: 12 },
  在: { level: 1, rank: 13 },
  有: { level: 1, rank: 14 },
  不: { level: 1, rank: 15 },
  了: { level: 1, rank: 16 },
  这: { level: 1, rank: 17 },
  那: { level: 1, rank: 18 },
  这个: { level: 1, rank: 35 },
  那个: { level: 1, rank: 36 },
  这些: { level: 1, rank: 60 },
  那些: { level: 1, rank: 61 },
  什么: { level: 1, rank: 25 },
  怎么: { level: 1, rank: 45 },
  没有: { level: 1, rank: 30 },
  就是: { level: 2, rank: 175 },
  其实: { level: 3, rank: 340 },
  可以: { level: 2, rank: 165 },
  不会: { level: 1, rank: 85 },
  不要: { level: 2, rank: 170 },
  不是: { level: 1, rank: 40 },
  已经: { level: 2, rank: 210 },
  这样: { level: 2, rank: 190 },
  那样: { level: 2, rank: 195 },
  一下: { level: 2, rank: 185 },
  一点: { level: 1, rank: 95 },
  大家: { level: 2, rank: 160 }
};

const HANZI_RE = /[\u4e00-\u9fff]/;
const NUMBER_CN_RE = /^[零一二两三四五六七八九十百千万亿點点第%0-9.]+$/;
const GRAMMAR_SUFFIXES = new Set(['的', '了', '们', '着', '过', '吗', '呢', '吧', '啊']);
const GRAMMAR_PREFIXES = new Set(['不', '没', '很', '太', '最', '更', '真', '好']);

const zhSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('zh-TW', { granularity: 'word' })
    : null;

export function toSimplifiedKey(text: string): string {
  return getToSimplified()(text);
}

/**
 * Estimates vocabulary difficulty `{ level: 1..7, rank: 1..6000 }` for any Chinese word
 * (handles both Traditional & Simplified, grammar inflections like 很大 / 他的, and specialized compounds).
 */
export function lookupWordDifficulty(simplifiedWord: string): { level: number; rank: number } {
  const { wordMap, charMap } = ensureDifficultyMaps();
  const direct = wordMap.get(simplifiedWord);
  if (direct) return direct;

  if (NUMBER_CN_RE.test(simplifiedWord)) {
    return { level: 1, rank: 20 };
  }

  const chars = Array.from(simplifiedWord);
  if (chars.length === 1) {
    return charMap.get(chars[0]) || { level: 7, rank: 6000 };
  }

  // Handle common prefix + word (e.g. 很大, 不好, 最重要)
  if (chars.length >= 2 && GRAMMAR_PREFIXES.has(chars[0])) {
    const rest = chars.slice(1).join('');
    const sub = wordMap.get(rest);
    if (sub) return sub;
  }

  // Handle word + grammar suffix (e.g. 他的, 去了, 朋友们)
  if (chars.length >= 2 && GRAMMAR_SUFFIXES.has(chars[chars.length - 1])) {
    const stem = chars.slice(0, -1).join('');
    const sub = wordMap.get(stem);
    if (sub) return sub;
  }

  // General compound word not explicitly in HSK 1-6 (e.g. 缺氧, 中止症, 眼袋):
  // Specialized compounds are harder than their individual characters alone!
  let maxCharRank = 0;
  let maxCharLevel = 1;
  for (const ch of chars) {
    if (!HANZI_RE.test(ch)) continue;
    const cInfo = charMap.get(ch);
    if (!cInfo) {
      return { level: 7, rank: 6000 };
    }
    if (cInfo.rank > maxCharRank) maxCharRank = cInfo.rank;
    if (cInfo.level > maxCharLevel) maxCharLevel = cInfo.level;
  }

  // Boost compound difficulty slightly so technical 2-char terms (like 血氧 = 血 HSK4 + 氧 HSK6)
  // are accurately treated as High-Level terms rather than elementary vocabulary.
  const boostedLevel = Math.min(7, Math.max(maxCharLevel + 1, 4));
  const boostedRank = Math.min(6000, Math.max(maxCharRank + 650, 900));
  return { level: boostedLevel, rank: boostedRank };
}

const MAX_ANALYZE_CACHE = 512;
const analyzeSentenceCache = new Map<string, AnalyzedToken[]>();

function cloneTokens(tokens: AnalyzedToken[]): AnalyzedToken[] {
  return tokens.map((tok) => ({ ...tok, charPinyins: [...tok.charPinyins] }));
}

/**
 * Segments a Chinese/mixed sentence into word tokens and attaches exact character-level
 * contextual Pinyin + HSK difficulty rank in <1ms completely offline.
 */
export function analyzeChineseSentence(text: string): AnalyzedToken[] {
  if (!text) return [];

  const cached = analyzeSentenceCache.get(text);
  if (cached) {
    // Refresh LRU recency
    analyzeSentenceCache.delete(text);
    analyzeSentenceCache.set(text, cached);
    return cloneTokens(cached);
  }

  const simplifiedFull = getToSimplified()(text);
  // Obtain contextual polyphone-aware Pinyin per Unicode codepoint of simplifiedFull
  const fullChars = Array.from(text);
  const simpChars = Array.from(simplifiedFull);

  const fullPinyinArr = pinyin(simplifiedFull, {
    type: 'array',
    toneType: 'symbol',
    nonZh: 'consecutive'
  });

  // Note: When `nonZh: 'spaced'` or per-char mapping is needed on mixed Latin+CJK strings,
  // calling `pinyin` without `nonZh: 'consecutive'` guarantees 1-to-1 length with `simpChars`!
  const perCharPinyin =
    fullPinyinArr.length === simpChars.length
      ? fullPinyinArr
      : simpChars.map((ch) => (HANZI_RE.test(ch) ? pinyin(ch, { toneType: 'symbol' }) : ch));

  const rawSegments: string[] = [];
  if (zhSegmenter) {
    for (const seg of zhSegmenter.segment(text)) {
      rawSegments.push(seg.segment);
    }
  } else {
    rawSegments.push(...fullChars);
  }

  const tokens: AnalyzedToken[] = [];
  let charCursor = 0;

  for (const surface of rawSegments) {
    const segChars = Array.from(surface);
    const len = segChars.length;
    const simpSlice = simpChars.slice(charCursor, charCursor + len).join('');
    const pySlice = perCharPinyin.slice(charCursor, charCursor + len);
    charCursor += len;

    const isChineseWord = HANZI_RE.test(surface);
    if (!isChineseWord) {
      tokens.push({
        surface,
        simplified: simpSlice,
        isChineseWord: false,
        pinyin: '',
        charPinyins: [],
        level: 0,
        rank: 0
      });
      continue;
    }

    const diff = lookupWordDifficulty(simpSlice);
    tokens.push({
      surface,
      simplified: simpSlice,
      isChineseWord: true,
      pinyin: pySlice.join(' '),
      charPinyins: pySlice,
      level: diff.level,
      rank: diff.rank
    });
  }

  analyzeSentenceCache.set(text, tokens);
  if (analyzeSentenceCache.size > MAX_ANALYZE_CACHE) {
    const oldestKey = analyzeSentenceCache.keys().next().value;
    if (oldestKey !== undefined) analyzeSentenceCache.delete(oldestKey);
  }

  return cloneTokens(tokens);
}

/**
 * Computes whether a token should show Pinyin and which color tier it belongs to
 * based on user's Level/Rank thresholds + personal Known/Saved word lists.
 */
export function evaluateTokenVisualStyle(
  token: AnalyzedToken,
  settings: CaptionSettings,
  knownWords: Set<string>,
  savedWords: Set<string>
): TokenVisualStyle {
  if (!token.isChineseWord) {
    return {
      showPinyin: false,
      showInlineGloss: false,
      showLookup: false,
      colorType: 'familiar',
      isKnown: true,
      isSaved: false
    };
  }

  const isSaved = savedWords.has(token.simplified);
  const explicitlyKnown = knownWords.has(token.simplified);
  const isFamiliarByThreshold = token.rank <= (settings.hidePinyinThreshold ?? 150);
  const isKnown = explicitlyKnown || isFamiliarByThreshold;

  let showPinyin = false;
  if (settings.showPinyin) {
    if (isSaved) {
      showPinyin = true;
    } else if (explicitlyKnown) {
      showPinyin = false;
    } else {
      showPinyin = token.rank > (settings.hidePinyinThreshold ?? 150);
    }
  }

  // Keep popup lookup available on all Chinese words whenever lookup mode is enabled.
  const showLookup = settings.wordLookupMode !== 'off';

  let showInlineGloss = false;
  if (settings.showInlineGloss !== false) {
    if (isSaved) {
      showInlineGloss = true;
    } else if (explicitlyKnown) {
      showInlineGloss = false;
    } else {
      showInlineGloss = token.rank > (settings.hideLookupThreshold ?? 150);
    }
  }

  let colorType: 'familiar' | 'high' | 'saved' = 'familiar';
  if (isSaved) {
    colorType = 'saved';
  } else if (
    !explicitlyKnown &&
    settings.enableLevelColor &&
    token.rank > (settings.highLevelThreshold ?? 600)
  ) {
    colorType = 'high';
  }

  return {
    showPinyin,
    showInlineGloss,
    showLookup,
    colorType,
    isKnown,
    isSaved
  };
}

export function formatLevelLabel(level: number, rank: number): string {
  if (level <= 0) return '';
  if (level <= 6) return `HSK ${level} (#${rank})`;
  return 'Từ nâng cao / Chuyên ngành (HSK 6+)';
}
