export interface AlignedClausePair {
  sourceClause: string;
  translatedClause: string;
}

/**
 * Splits a single text into clauses at strong sentence terminators (`。？！.!?`)
 * or comma/semicolon pauses (`，、；,;`), keeping punctuation attached to each clause
 * while preserving decimal numbers like `95.5%` or `1,200`.
 */
export function splitIntoClauses(text: string, mode: 'sentence' | 'clause'): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  const out: string[] = [];
  let buf = '';

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    buf += ch;

    const nextCh = cleaned[i + 1] || '';
    const prevCh = i > 0 ? cleaned[i - 1] : '';
    const isDigitBetween = /\d/.test(prevCh) && /\d/.test(nextCh);

    const isCjkSentenceEnd = '。？！'.includes(ch);
    const isLatinSentenceEnd =
      '.!?'.includes(ch) &&
      !isDigitBetween &&
      (i === cleaned.length - 1 || /\s/.test(nextCh));

    const isCjkComma = mode === 'clause' && '，、；：'.includes(ch);
    const isLatinComma =
      mode === 'clause' &&
      ',;:'.includes(ch) &&
      !isDigitBetween &&
      (i === cleaned.length - 1 || /\s/.test(nextCh));

    if (isCjkSentenceEnd || isLatinSentenceEnd || isCjkComma || isLatinComma) {
      // Absorb consecutive closing quotes or duplicate punctuation (e.g. `？！` or `."`)
      while (
        i + 1 < cleaned.length &&
        '。？！.!?”"’\')）'.includes(cleaned[i + 1])
      ) {
        buf += cleaned[++i];
      }
      const trimmed = buf.trim();
      if (trimmed) out.push(trimmed);
      buf = '';
    }
  }

  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * Merges an array of `items` (len >= targetCount) down into `targetCount` proportional groups
 * so mismatched comma counts still align cleanly without losing any words.
 */
function mergeProportionally(items: string[], targetCount: number, sep: string): string[] {
  if (targetCount <= 1) return [items.join(sep)];
  if (items.length <= targetCount) return items;

  const result: string[] = [];
  const n = items.length;
  for (let bucket = 0; bucket < targetCount; bucket++) {
    const start = Math.round((bucket * n) / targetCount);
    const end = Math.round(((bucket + 1) * n) / targetCount);
    const slice = items.slice(start, Math.max(start + 1, end));
    result.push(slice.join(sep));
  }
  return result.filter(Boolean);
}

/**
 * Pairs clauses of `sourceText` and `translatedText` into vertical columns so that
 * after every comma or period, both languages start at the exact same horizontal X coordinate!
 *
 * Uses a 2-level alignment strategy:
 * 1) Aligns strong sentences (`。？！` <-> `.!?`) first so sentences never bleed across periods.
 * 2) Within each sentence pair, aligns comma clauses (`，` <-> `,`) into matched columns.
 */
export function alignBilingualClauses(
  sourceText: string,
  translatedText: string
): AlignedClausePair[] {
  const src = sourceText.trim();
  const trans = translatedText.trim();

  if (!src) return [];
  if (!trans) {
    const srcClauses = splitIntoClauses(src, 'clause');
    return srcClauses.map((c, idx) => ({
      sourceClause: c,
      translatedClause: idx === 0 ? '...' : ''
    }));
  }

  const srcHasCjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(src);
  const transHasCjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(trans);
  const srcSep = srcHasCjk ? '' : ' ';
  const transSep = transHasCjk ? '' : ' ';

  // Level 1: Split by sentence boundaries first
  const srcSentences = splitIntoClauses(src, 'sentence');
  const transSentences = splitIntoClauses(trans, 'sentence');

  const sentenceCount = Math.min(srcSentences.length, transSentences.length);
  if (sentenceCount === 0) {
    return [{ sourceClause: src, translatedClause: trans }];
  }

  const alignedSrcSentences = mergeProportionally(srcSentences, sentenceCount, srcSep);
  const alignedTransSentences = mergeProportionally(transSentences, sentenceCount, transSep);

  // Level 2: Within each aligned sentence pair, align comma/semicolon clauses!
  const finalPairs: AlignedClausePair[] = [];

  for (let s = 0; s < sentenceCount; s++) {
    const sClauses = splitIntoClauses(alignedSrcSentences[s], 'clause');
    const tClauses = splitIntoClauses(alignedTransSentences[s], 'clause');

    const k = Math.min(sClauses.length, tClauses.length);
    if (k <= 1) {
      finalPairs.push({
        sourceClause: alignedSrcSentences[s],
        translatedClause: alignedTransSentences[s]
      });
      continue;
    }

    const mergedS = mergeProportionally(sClauses, k, srcSep);
    const mergedT = mergeProportionally(tClauses, k, transSep);
    const pairLen = Math.min(mergedS.length, mergedT.length);

    for (let i = 0; i < pairLen; i++) {
      finalPairs.push({
        sourceClause: mergedS[i],
        translatedClause: mergedT[i]
      });
    }
  }

  return finalPairs;
}
