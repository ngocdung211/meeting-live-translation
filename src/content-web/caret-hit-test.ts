import { snapshotRect, type RectSnapshot } from '../shared/dictionary-popup';
import { isAbbreviationAt } from '../shared/segmenter';
import { isExcludedWebTarget } from './exclusions';
import { READING_WRAP_ATTR } from './reading-mode';

export const HAN_CHAR_RE = /\p{Script=Han}/u;
const NON_WHITESPACE_RE = /\S/;
const CLOSING_PUNCT_RE = /["'”’)\]]/;

export const INTERACTIVE_CONTROL_SELECTOR =
  'button, [role="button"], [role="menuitem"], [role="tab"], [role="toolbar"], [role="navigation"], nav, footer, header';

const BLOCK_TAG_RE =
  /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|CAPTION|DD|DETAILS|DIALOG|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H1|H2|H3|H4|H5|H6|HEADER|HGROUP|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL|YT-FORMATTED-STRING)$/;

const WINDOW_RADIUS_UTF16 = 40;
const POINTER_HIT_TOLERANCE_PX = 12;

export interface CaretHitResult {
  text: string;
  anchorOffset: number;
  contextSentence: string;
  sentence: string;
  textNode: Text;
  charOffset: number;
  anchorRect: RectSnapshot;
  createSpanRange: (start: number, end: number) => Range | null;
}

interface TextSegment {
  node: Text;
  winStart: number;
  winEnd: number;
  nodeStart: number;
  nodeEnd: number;
}

function getCodePointRangeAt(str: string, index: number): { start: number; end: number; ch: string } | null {
  if (index < 0 || index >= str.length) return null;
  let start = index;
  // If index points at a low surrogate, step back to the high surrogate.
  const code = str.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff && start > 0) {
    const prev = str.charCodeAt(start - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) start -= 1;
  }
  const cp = str.codePointAt(start);
  if (cp === undefined) return null;
  const ch = String.fromCodePoint(cp);
  return { start, end: start + ch.length, ch };
}

function getPrevCodePointRange(str: string, offset: number): { start: number; end: number; ch: string } | null {
  if (offset <= 0) return null;
  return getCodePointRangeAt(str, offset - 1);
}

function getCharRect(doc: Document, textNode: Text, start: number, end: number): RectSnapshot {
  const range = doc.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  return snapshotRect(range.getBoundingClientRect());
}

function hasNonZeroRect(rect: RectSnapshot): boolean {
  return rect.width > 0 || rect.height > 0;
}

function rectDistanceSquared(rect: RectSnapshot, x: number, y: number): number {
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
  return dx * dx + dy * dy;
}

function resolveCaretPoint(
  doc: Document,
  clientX: number,
  clientY: number
): { node: Node; offset: number } | null {
  const anyDoc = doc as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof anyDoc.caretPositionFromPoint === 'function') {
    const pos = anyDoc.caretPositionFromPoint(clientX, clientY);
    if (pos?.offsetNode) {
      return { node: pos.offsetNode, offset: pos.offset };
    }
  }
  if (typeof anyDoc.caretRangeFromPoint === 'function') {
    const range = anyDoc.caretRangeFromPoint(clientX, clientY);
    if (range?.startContainer) {
      return { node: range.startContainer, offset: range.startOffset };
    }
  }
  return null;
}

function pickTargetCharInTextNode(
  doc: Document,
  textNode: Text,
  caretOffset: number,
  clientX: number,
  clientY: number,
  matchChar: (ch: string) => boolean
): { charOffset: number; anchorRect: RectSnapshot } | null {
  const text = textNode.nodeValue ?? '';
  if (!text) return null;

  const after = getCodePointRangeAt(text, caretOffset);
  const before = getPrevCodePointRange(text, caretOffset);
  const candidates = [after, before].filter(
    (item): item is { start: number; end: number; ch: string } => item !== null
  );
  if (candidates.length === 0) return null;

  const measured = candidates.map((item) => ({
    ...item,
    rect: getCharRect(doc, textNode, item.start, item.end)
  }));

  const anyMeasuredRect = measured.some((item) => hasNonZeroRect(item.rect));
  if (anyMeasuredRect) {
    let best: (typeof measured)[number] | null = null;
    let bestDist = Infinity;
    for (const item of measured) {
      if (!hasNonZeroRect(item.rect)) continue;
      const dist = rectDistanceSquared(item.rect, clientX, clientY);
      if (dist < bestDist) {
        bestDist = dist;
        best = item;
      }
    }
    if (!best || bestDist > POINTER_HIT_TOLERANCE_PX * POINTER_HIT_TOLERANCE_PX) {
      return null;
    }
    return matchChar(best.ch)
      ? { charOffset: best.start, anchorRect: best.rect }
      : null;
  }

  for (const item of measured) {
    if (matchChar(item.ch)) {
      return { charOffset: item.start, anchorRect: item.rect };
    }
  }
  return null;
}

function findHitTextFromElement(
  doc: Document,
  el: Element,
  offset: number,
  clientX: number,
  clientY: number,
  matchChar: (ch: string) => boolean
): { textNode: Text; charOffset: number; anchorRect: RectSnapshot } | null {
  const candidates: Text[] = [];
  const child = el.childNodes[offset] ?? el.childNodes[offset - 1] ?? null;
  if (child?.nodeType === Node.TEXT_NODE) {
    candidates.push(child as Text);
  }
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (!candidates.includes(node as Text)) {
      candidates.push(node as Text);
    }
  }

  for (const textNode of candidates) {
    if (isExcludedWebTarget(textNode, doc.defaultView ?? undefined)) continue;
    const str = textNode.nodeValue ?? '';
    for (let idx = 0; idx < str.length; ) {
      const cp = getCodePointRangeAt(str, idx);
      if (!cp) break;
      const rect = getCharRect(doc, textNode, cp.start, cp.end);
      if (hasNonZeroRect(rect) && rectDistanceSquared(rect, clientX, clientY) <= POINTER_HIT_TOLERANCE_PX * POINTER_HIT_TOLERANCE_PX) {
        return matchChar(cp.ch) ? { textNode, charOffset: cp.start, anchorRect: rect } : null;
      }
      idx = cp.end;
    }
  }
  return null;
}

function isRubyOrReadingWrap(el: Element): boolean {
  return (
    el.tagName === 'RUBY' ||
    (el.tagName === 'SPAN' && el.getAttribute(READING_WRAP_ATTR) === '1')
  );
}

function isBlockContainer(
  el: Element,
  win: Window | null,
  blockCache?: WeakMap<Element, boolean>
): boolean {
  if (isRubyOrReadingWrap(el)) return false;
  if (BLOCK_TAG_RE.test(el.tagName)) return true;
  const cached = blockCache?.get(el);
  if (cached !== undefined) return cached;
  if (win && typeof win.getComputedStyle === 'function') {
    try {
      const display = win.getComputedStyle(el).display;
      const result = (
        display === 'block' ||
        display === 'list-item' ||
        display === 'table-cell' ||
        display === 'flex' ||
        display === 'grid' ||
        display === 'inline-flex' ||
        display === 'inline-block' ||
        display === 'inline-grid'
      );
      blockCache?.set(el, result);
      return result;
    } catch {
      return false;
    }
  }
  return false;
}

function findNearestBlockRoot(
  node: Node,
  doc: Document,
  blockCache?: WeakMap<Element, boolean>
): Element {
  const win = doc.defaultView;
  let cur: Element | null = node.parentElement;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    if (isBlockContainer(cur, win, blockCache)) return cur;
    cur = cur.parentElement;
  }
  return doc.body || doc.documentElement;
}

export function collectInlineRunAround(
  doc: Document,
  hitNode: Text,
  hitCharOffset: number,
  includeLatinPeriod: boolean
): {
  text: string;
  anchorOffset: number;
  sentence: string;
  segments: TextSegment[];
} {
  const win = doc.defaultView;
  const blockCache = new WeakMap<Element, boolean>();
  const hiddenStyleCache = new WeakMap<Element, boolean>();
  const blockRoot = findNearestBlockRoot(hitNode, doc, blockCache);
  const runs: Text[][] = [[]];

  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!isExcludedWebTarget(node, win ?? undefined, hiddenStyleCache)) {
        runs[runs.length - 1].push(node as Text);
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (isExcludedWebTarget(el, win ?? undefined, hiddenStyleCache)) return;

    if (
      el !== blockRoot &&
      el.matches(INTERACTIVE_CONTROL_SELECTOR) &&
      !el.contains(hitNode)
    ) {
      if (runs[runs.length - 1].length > 0) runs.push([]);
      return;
    }

    if (el.tagName === 'BR') {
      if (runs[runs.length - 1].length > 0) runs.push([]);
      return;
    }

    const isNestedBlock = el !== blockRoot && isBlockContainer(el, win, blockCache);
    if (isNestedBlock && runs[runs.length - 1].length > 0) {
      runs.push([]);
    }
    for (let i = 0; i < el.childNodes.length; i += 1) {
      visit(el.childNodes[i]);
    }
    if (isNestedBlock && runs[runs.length - 1].length > 0) {
      runs.push([]);
    }
  };

  visit(blockRoot);

  const activeRun = runs.find((run) => run.includes(hitNode)) ?? [hitNode];
  let fullText = '';
  let fullAnchorOffset = 0;
  const rawSegments: TextSegment[] = [];

  for (const textNode of activeRun) {
    const val = textNode.nodeValue ?? '';
    if (!val) continue;
    const winStart = fullText.length;
    if (textNode === hitNode) {
      fullAnchorOffset = winStart + hitCharOffset;
    }
    fullText += val;
    rawSegments.push({
      node: textNode,
      winStart,
      winEnd: fullText.length,
      nodeStart: 0,
      nodeEnd: val.length
    });
  }

  let sliceStart = Math.max(0, fullAnchorOffset - WINDOW_RADIUS_UTF16);
  let sliceEnd = Math.min(fullText.length, fullAnchorOffset + WINDOW_RADIUS_UTF16);
  // Avoid cutting inside a UTF-16 surrogate pair
  if (sliceStart > 0 && fullText.charCodeAt(sliceStart) >= 0xdc00 && fullText.charCodeAt(sliceStart) <= 0xdfff) {
    sliceStart -= 1;
  }
  if (
    sliceEnd < fullText.length &&
    fullText.charCodeAt(sliceEnd - 1) >= 0xd800 &&
    fullText.charCodeAt(sliceEnd - 1) <= 0xdbff
  ) {
    sliceEnd += 1;
  }

  const slicedText = fullText.slice(sliceStart, sliceEnd);
  const slicedSegments: TextSegment[] = [];
  for (const seg of rawSegments) {
    const overlapStart = Math.max(seg.winStart, sliceStart);
    const overlapEnd = Math.min(seg.winEnd, sliceEnd);
    if (overlapEnd <= overlapStart) continue;
    slicedSegments.push({
      node: seg.node,
      winStart: overlapStart - sliceStart,
      winEnd: overlapEnd - sliceStart,
      nodeStart: seg.nodeStart + (overlapStart - seg.winStart),
      nodeEnd: seg.nodeStart + (overlapEnd - seg.winStart)
    });
  }

  return {
    text: slicedText,
    anchorOffset: fullAnchorOffset - sliceStart,
    sentence: includeLatinPeriod
      ? extractSentenceAtOffset(fullText, fullAnchorOffset, Infinity)
      : extractContextSentence(fullText, fullAnchorOffset, Infinity),
    segments: slicedSegments
  };
}

function isSentenceTerminatorAt(text: string, index: number, includeLatinPeriod: boolean): boolean {
  const ch = text[index];
  if (/[。！？!?\n]/.test(ch)) return true;
  if (!includeLatinPeriod || ch !== '.') return false;
  if (
    index > 0 &&
    /\d/.test(text[index - 1]) &&
    index + 1 < text.length &&
    /\d/.test(text[index + 1])
  ) {
    return false;
  }
  if (isAbbreviationAt(text, index)) return false;
  return index === text.length - 1 || /\s/.test(text[index + 1]) || CLOSING_PUNCT_RE.test(text[index + 1]);
}

function extractSentenceAround(
  text: string,
  anchorOffset: number,
  limit: number,
  includeLatinPeriod: boolean
): string {
  if (!text) return '';
  const safeOffset = Math.max(0, Math.min(anchorOffset, text.length));
  let start = safeOffset;
  while (start > 0 && !isSentenceTerminatorAt(text, start - 1, includeLatinPeriod)) {
    start -= 1;
  }
  if (includeLatinPeriod && start > 0) {
    // Skip closing quotes/brackets attached to the preceding sentence terminator.
    while (start < safeOffset && (CLOSING_PUNCT_RE.test(text[start]) || /\s/.test(text[start]))) {
      start += 1;
    }
  }
  let end = safeOffset;
  while (end < text.length && !isSentenceTerminatorAt(text, end, includeLatinPeriod)) {
    end += 1;
  }
  if (end < text.length && isSentenceTerminatorAt(text, end, includeLatinPeriod)) {
    end += 1;
    if (includeLatinPeriod) {
      while (end < text.length && CLOSING_PUNCT_RE.test(text[end])) {
        end += 1;
      }
    }
  }
  return text.slice(start, end).trim().slice(0, limit);
}

export function extractContextSentence(text: string, anchorOffset: number, limit = 140): string {
  return extractSentenceAround(text, anchorOffset, limit, false);
}

export function extractSentenceAtOffset(text: string, anchorOffset: number, limit = Infinity): string {
  return extractSentenceAround(text, anchorOffset, limit, true);
}

function hitTestAtPoint(
  doc: Document,
  clientX: number,
  clientY: number,
  matchChar: (ch: string) => boolean,
  includeLatinPeriod: boolean
): CaretHitResult | null {
  const win = doc.defaultView ?? undefined;
  if (typeof doc.elementFromPoint === 'function') {
    const topEl = doc.elementFromPoint(clientX, clientY);
    if (!topEl || isExcludedWebTarget(topEl, win)) {
      return null;
    }
  }

  const caret = resolveCaretPoint(doc, clientX, clientY);
  if (!caret || isExcludedWebTarget(caret.node, win)) {
    return null;
  }

  let textNode: Text;
  let charOffset: number;
  let anchorRect: RectSnapshot;

  if (caret.node.nodeType === Node.TEXT_NODE) {
    textNode = caret.node as Text;
    const picked = pickTargetCharInTextNode(doc, textNode, caret.offset, clientX, clientY, matchChar);
    if (!picked) return null;
    charOffset = picked.charOffset;
    anchorRect = picked.anchorRect;
  } else if (caret.node.nodeType === Node.ELEMENT_NODE) {
    const picked = findHitTextFromElement(
      doc,
      caret.node as Element,
      caret.offset,
      clientX,
      clientY,
      matchChar
    );
    if (!picked) return null;
    textNode = picked.textNode;
    charOffset = picked.charOffset;
    anchorRect = picked.anchorRect;
  } else {
    return null;
  }

  const run = collectInlineRunAround(doc, textNode, charOffset, includeLatinPeriod);
  const anchorChar = getCodePointRangeAt(run.text, run.anchorOffset)?.ch ?? '';
  if (!run.text || !matchChar(anchorChar)) {
    return null;
  }

  const createSpanRange = (start: number, end: number): Range | null => {
    if (start < 0 || end <= start || end > run.text.length) return null;
    const first = run.segments.find((seg) => start >= seg.winStart && start < seg.winEnd);
    const last = run.segments.find((seg) => end > seg.winStart && end <= seg.winEnd);
    if (!first || !last) return null;
    try {
      const range = doc.createRange();
      range.setStart(first.node, first.nodeStart + (start - first.winStart));
      range.setEnd(last.node, last.nodeStart + (end - last.winStart));
      return range;
    } catch {
      return null;
    }
  };

  return {
    text: run.text,
    anchorOffset: run.anchorOffset,
    sentence: run.sentence,
    contextSentence: includeLatinPeriod
      ? extractSentenceAtOffset(run.text, run.anchorOffset, 140)
      : extractContextSentence(run.text, run.anchorOffset),
    textNode,
    charOffset,
    anchorRect,
    createSpanRange
  };
}

/**
 * Performs caret hit-testing at `(clientX, clientY)` and extracts a contiguous inline text window
 * around the hovered Han character without altering the DOM.
 */
export function hitTestChineseAtPoint(
  doc: Document,
  clientX: number,
  clientY: number
): CaretHitResult | null {
  return hitTestAtPoint(doc, clientX, clientY, (ch) => HAN_CHAR_RE.test(ch), false);
}

/**
 * Performs caret hit-testing at `(clientX, clientY)` for sentence-translation shortcuts,
 * accepting any non-whitespace character and protecting English abbreviations and decimals.
 */
export function hitTestSentenceAtPoint(
  doc: Document,
  clientX: number,
  clientY: number
): CaretHitResult | null {
  return hitTestAtPoint(doc, clientX, clientY, (ch) => NON_WHITESPACE_RE.test(ch), true);
}
