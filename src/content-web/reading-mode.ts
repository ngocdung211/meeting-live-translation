import { formatHanVietLabel } from '../shared/dictionary-types';
import type { AnnotateReadingFn } from '../shared/learning-runtime-client';
import { highlightReading, readingVisibility } from '../shared/learning-readings';
import { normalizeReadingAppearance } from '../shared/types';
import type { ReadingAnnotationToken, ReadingAppearance, ReadingMode, UiLocale } from '../shared/types';
import { isExcludedWebTarget } from './exclusions';

export type { AnnotateReadingFn };

export const READING_MODE_STYLE_ID = 'mbt-reading-mode-styles';
export const READING_RUBY_ATTR = 'data-mbt-reading';
export const READING_WRAP_ATTR = 'data-mbt-reading-wrap';

const HAN_CHAR_RE = /\p{Script=Han}/u;
const MAX_TEXT_NODE_LENGTH = 20000;
const MAX_CACHE_ENTRIES = 2000;

const UNSUPPORTED_READING_SELECTOR = [
  'ruby',
  'rt',
  'rp',
  'head',
  'title',
  'math',
  'var',
  'tt',
  'datalist',
  'optgroup',
  'progress',
  'meter',
  '[inert]',
  '[role="img"]',
  '.CodeMirror',
  '.cm-editor',
  '.monaco-editor',
  '.ace_editor',
  '.ProseMirror',
  '.ql-editor',
  '.tox-edit-area'
].join(', ');

const READING_MODE_CSS = `
ruby[${READING_RUBY_ATTR}="1"] {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  white-space: nowrap;
  vertical-align: middle;
  margin-inline: 0.09em;
  line-height: 1.2;
}
ruby[${READING_RUBY_ATTR}="1"] > rt[data-reading="pinyin"] {
  order: -1;
}
ruby[${READING_RUBY_ATTR}="1"] > rp {
  display: none;
  user-select: none;
  -webkit-user-select: none;
}
ruby[${READING_RUBY_ATTR}="1"] > rt {
  font-size: 0.62em;
  line-height: 1.15;
  font-weight: 500;
  color: inherit;
  opacity: 0.88;
  user-select: none;
  -webkit-user-select: none;
  pointer-events: none;
}
`;

export interface ReadingModeAnnotatorOptions {
  doc?: Document;
  win?: Window;
  annotate: AnnotateReadingFn;
  batchMaxNodes?: number;
  batchMaxChars?: number;
  batchYieldMs?: number;
  mutationDelayMs?: number;
}

interface AnnotationRecord {
  originalNode: Text;
  originalText: string;
  parent: ParentNode;
  insertedNodes: Node[];
  spans: Array<{ node: Node; start: number; end: number }>;
}

interface TextBoundaryMap {
  node: Node;
  offset: number;
}

function isUnsupportedReadingTarget(
  node: Node,
  win: Window,
  hiddenStyleCache?: WeakMap<Element, boolean>
): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  if (parent.namespaceURI && parent.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
    return true;
  }
  if (parent.closest(UNSUPPORTED_READING_SELECTOR)) return true;

  const closedDetails = parent.closest('details:not([open])');
  if (closedDetails && !parent.closest('summary')) {
    return true;
  }

  return isExcludedWebTarget(node, win, hiddenStyleCache);
}

function isFlexOrGridContainer(
  el: Element | null,
  win: Window,
  flexGridCache?: WeakMap<Element, boolean>
): boolean {
  if (!el || typeof win.getComputedStyle !== 'function') return false;
  const cached = flexGridCache?.get(el);
  if (cached !== undefined) return cached;
  let result = false;
  try {
    const display = win.getComputedStyle(el).display;
    result = (
      display === 'flex' ||
      display === 'inline-flex' ||
      display === 'grid' ||
      display === 'inline-grid'
    );
  } catch {
    result = false;
  }
  flexGridCache?.set(el, result);
  return result;
}

function extractRubyBaseText(ruby: Element): string {
  let out = '';
  for (let i = 0; i < ruby.childNodes.length; i++) {
    const child = ruby.childNodes[i];
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.nodeValue ?? '';
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const tag = (child as Element).tagName;
      if (tag !== 'RT' && tag !== 'RP') {
        out += child.textContent ?? '';
      }
    }
  }
  return out;
}

function findFirstBaseTextNode(node: Node): Text | null {
  if (node.nodeType === Node.TEXT_NODE) return node as Text;
  for (let i = 0; i < node.childNodes.length; i++) {
    const child = node.childNodes[i];
    if (child.nodeType === Node.TEXT_NODE) return child as Text;
    if (child.nodeType === Node.ELEMENT_NODE) {
      const tag = (child as Element).tagName;
      if (tag !== 'RT' && tag !== 'RP') {
        const nested = findFirstBaseTextNode(child);
        if (nested) return nested;
      }
    }
  }
  return null;
}

function mapOriginalOffsetToReplacement(
  spans: Array<{ node: Node; start: number; end: number }>,
  offset: number
): TextBoundaryMap | null {
  if (spans.length === 0) return null;
  for (const span of spans) {
    if (offset <= span.end) {
      const localOffset = Math.max(0, Math.min(span.end - span.start, offset - span.start));
      const textNode = findFirstBaseTextNode(span.node);
      if (textNode) {
        return { node: textNode, offset: Math.min(localOffset, textNode.nodeValue?.length ?? 0) };
      }
    }
  }
  const last = spans[spans.length - 1];
  const lastText = findFirstBaseTextNode(last.node);
  return lastText ? { node: lastText, offset: lastText.nodeValue?.length ?? 0 } : null;
}

function mapReplacementPointToOriginalOffset(
  record: AnnotationRecord,
  container: Node,
  offset: number
): number | null {
  for (const span of record.spans) {
    if (container === span.node) {
      return span.start + Math.min(offset, span.end - span.start);
    }
    if (span.node.contains(container)) {
      const baseText = findFirstBaseTextNode(span.node);
      if (container === baseText) {
        return span.start + Math.min(offset, baseText.nodeValue?.length ?? 0);
      }
      return span.start;
    }
  }
  return null;
}

const COPY_BLOCK_TAG_RE =
  /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H1|H2|H3|H4|H5|H6|HEADER|HGROUP|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL)$/;

function closestElementMatching(node: Node | null, selector: string): Element | null {
  if (!node) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return el?.closest(selector) ?? null;
}

function isAnnotatedRuby(node: Node | null, rubyAttr: string): boolean {
  return Boolean(
    node &&
    node.nodeType === Node.ELEMENT_NODE &&
    (node as Element).tagName === 'RUBY' &&
    (node as Element).getAttribute(rubyAttr) === '1'
  );
}

function findAdjacentSibling(node: Node, dir: 'previousSibling' | 'nextSibling'): Node | null {
  let cur = node[dir];
  while (cur && cur.nodeType === Node.TEXT_NODE && !cur.nodeValue) {
    cur = cur[dir];
  }
  return cur;
}

function isEditableCopyNode(node: Node | null): boolean {
  if (!node) return false;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el) return false;
  if (el.closest('input, textarea, select, [role="textbox"], [role="searchbox"]')) return true;
  const editableHost = el.closest('[contenteditable]');
  if (editableHost && editableHost.getAttribute('contenteditable')?.toLowerCase() !== 'false') {
    return true;
  }
  return 'isContentEditable' in el && (el as HTMLElement).isContentEditable === true;
}

/**
 * Serializes a cloned selection fragment without `<rt>`/`<rp>` annotations, collapsing
 * spurious newlines solely between adjacent annotated `<ruby>` elements while preserving
 * real `<br>`, `<p>`, `<div>`, and other block breaks.
 */
export function serializeCleanCopyFragment(fragment: DocumentFragment, rubyAttr: string): string {
  for (const annotation of Array.from(fragment.querySelectorAll('rt, rp'))) {
    annotation.remove();
  }

  let out = '';
  let pendingBreak = false;

  const flushBreak = () => {
    if (pendingBreak && out.length > 0 && !out.endsWith('\n')) {
      out += '\n';
    }
    pendingBreak = false;
  };

  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const val = node.nodeValue ?? '';
      if (!val) return;
      if (/^[ \t\r\n]*[\r\n][ \t\r\n]*$/.test(val)) {
        const prev = findAdjacentSibling(node, 'previousSibling');
        const next = findAdjacentSibling(node, 'nextSibling');
        if (isAnnotatedRuby(prev, rubyAttr) && isAnnotatedRuby(next, rubyAttr)) {
          return;
        }
        if (pendingBreak || out.endsWith('\n')) {
          return;
        }
      }
      if (pendingBreak && /^[ \t]+$/.test(val)) {
        return;
      }
      flushBreak();
      out += val;
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
      return;
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const tag = el.tagName;
      if (tag === 'RT' || tag === 'RP') return;
      if (tag === 'BR') {
        pendingBreak = false;
        out += '\n';
        return;
      }
      const isBlock = COPY_BLOCK_TAG_RE.test(tag);
      if (isBlock && out.length > 0 && !out.endsWith('\n')) {
        pendingBreak = true;
      }
      for (let i = 0; i < el.childNodes.length; i += 1) {
        visit(el.childNodes[i]);
      }
      if (isBlock && out.length > 0 && !out.endsWith('\n')) {
        pendingBreak = true;
      }
      return;
    }

    for (let i = 0; i < node.childNodes.length; i += 1) {
      visit(node.childNodes[i]);
    }
  };

  visit(fragment);
  return out;
}

/**
 * Manages reversible, idempotent per-page `<ruby>` annotations (`Off` / `Pinyin` / `Hán Việt`)
 * with chunked async scheduling, incremental MutationObserver updates, and exact DOM restoration.
 */
export class ReadingModeAnnotator {
  private readonly doc: Document;
  private readonly win: Window;
  private readonly annotate: AnnotateReadingFn;
  private readonly batchMaxNodes: number;
  private readonly batchMaxChars: number;
  private readonly batchYieldMs: number;
  private readonly mutationDelayMs: number;

  private mode: ReadingMode = 'off';
  private uiLocale: UiLocale = 'vi';
  private appearance = normalizeReadingAppearance();
  private known = new Set<string>();
  private destroyed = false;
  private activeRunId = 0;

  private records: AnnotationRecord[] = [];
  private annotatedSet = new WeakSet<Node>();
  private queuedSet = new WeakSet<Text>();
  private queue: Text[] = [];
  private queueHead = 0;
  private processingQueue = false;
  private activeDrainRunId: number | null = null;
  private batchTimer?: number;
  private mutationTimer?: number;
  private pendingMutationNodes = new Set<Node>();
  private suppressMutations = false;

  private bodyObserver: MutationObserver | null = null;
  private rootObserver: MutationObserver | null = null;
  private observedBody: HTMLElement | null = null;
  private navAbort: AbortController | null = null;
  private copyAbort: AbortController | null = null;

  private readonly cache = new Map<string, ReadingAnnotationToken[]>();

  constructor(options: ReadingModeAnnotatorOptions) {
    this.doc = options.doc ?? document;
    this.win = options.win ?? this.doc.defaultView ?? window;
    this.annotate = options.annotate;
    this.batchMaxNodes = options.batchMaxNodes ?? 32;
    this.batchMaxChars = options.batchMaxChars ?? 4000;
    this.batchYieldMs = options.batchYieldMs ?? 0;
    this.mutationDelayMs = options.mutationDelayMs ?? 40;
  }

  getMode(): ReadingMode {
    return this.mode;
  }

  async setMode(
    nextMode: ReadingMode,
    appearance: ReadingAppearance = {},
    known: string[] = [],
    uiLocale: UiLocale = 'vi'
  ): Promise<void> {
    if (this.destroyed) return;
    const normalized = normalizeReadingAppearance(appearance);
    if (nextMode === this.mode && uiLocale === this.uiLocale
      && JSON.stringify(this.appearance) === JSON.stringify(normalized)
      && this.known.size === known.length && known.every(word => this.known.has(word))) return;
    this.uiLocale = uiLocale;
    this.appearance = normalized;
    this.known = new Set(known);

    this.activeRunId += 1;
    this.clearTimersAndQueue();

    if (this.mode !== 'off') {
      this.restoreAll();
    }

    this.mode = nextMode;
    if (nextMode === 'off') {
      this.teardownObservers();
      return;
    }

    this.ensureStylesInjected();
    this.setupObservers();
    if (this.doc.body) {
      this.enqueueSubtree(this.doc.body);
      await this.drainQueue(this.activeRunId);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.activeRunId += 1;
    this.clearTimersAndQueue();
    this.teardownObservers();
    if (this.mode !== 'off') {
      this.restoreAll();
    }
    this.mode = 'off';
    this.cache.clear();
  }

  private clearTimersAndQueue(): void {
    this.win.clearTimeout(this.batchTimer);
    this.win.clearTimeout(this.mutationTimer);
    this.batchTimer = undefined;
    this.mutationTimer = undefined;
    this.queue = [];
    this.queueHead = 0;
    this.queuedSet = new WeakSet<Text>();
    this.pendingMutationNodes.clear();
    this.processingQueue = false;
    this.activeDrainRunId = null;
  }

  private ensureStylesInjected(): void {
    if (this.doc.getElementById(READING_MODE_STYLE_ID)) return;
    const target = this.doc.head || this.doc.documentElement;
    if (!target) return;
    const style = this.doc.createElement('style');
    style.id = READING_MODE_STYLE_ID;
    style.setAttribute('data-mbt-extension-ui', 'true');
    style.textContent = READING_MODE_CSS;
    this.withSuppressedObserver(() => {
      target.append(style);
    });
  }

  private removeStyles(): void {
    const style = this.doc.getElementById(READING_MODE_STYLE_ID);
    if (style) {
      this.withSuppressedObserver(() => {
        style.remove();
      });
    }
  }

  private withSuppressedObserver(fn: () => void): void {
    this.suppressMutations = true;
    try {
      fn();
    } finally {
      this.bodyObserver?.takeRecords();
      this.suppressMutations = false;
    }
  }

  private setupObservers(): void {
    if (typeof MutationObserver !== 'undefined') {
      this.attachBodyObserver();
      if (!this.rootObserver && this.doc.documentElement) {
        this.rootObserver = new MutationObserver(() => {
          if (this.mode === 'off' || this.destroyed) return;
          if (this.doc.body && this.doc.body !== this.observedBody) {
            this.attachBodyObserver();
            this.enqueueSubtree(this.doc.body);
            void this.drainQueue(this.activeRunId);
          }
        });
        this.rootObserver.observe(this.doc.documentElement, { childList: true });
      }
    }

    if (!this.navAbort) {
      this.navAbort = new AbortController();
      const onSpaNav = () => {
        if (this.mode === 'off' || this.destroyed || !this.doc.body) return;
        this.enqueueSubtree(this.doc.body);
        void this.drainQueue(this.activeRunId);
      };
      this.win.addEventListener('popstate', onSpaNav, { signal: this.navAbort.signal });
      this.win.addEventListener('hashchange', onSpaNav, { signal: this.navAbort.signal });
    }

    this.attachCopySanitizer();
  }

  private readonly onCopy = (event: Event): void => {
    if (this.mode === 'off' || this.destroyed) return;
    const clipboardEvent = event as ClipboardEvent;
    if (!clipboardEvent.clipboardData) return;
    if (
      isEditableCopyNode(this.doc.activeElement) ||
      isEditableCopyNode(event.target as Node | null)
    ) {
      return;
    }
    const sel = this.doc.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (
      isEditableCopyNode(range.startContainer) ||
      isEditableCopyNode(range.endContainer)
    ) {
      return;
    }
    const readingRubySelector = `ruby[${READING_RUBY_ATTR}="1"]`;
    const commonAnnotation = closestElementMatching(range.commonAncestorContainer, 'rt, rp');
    if (commonAnnotation && commonAnnotation.closest(readingRubySelector)) {
      clipboardEvent.clipboardData.setData('text/plain', '');
      event.preventDefault();
      return;
    }
    const fragment = range.cloneContents();
    const touchesReadingRuby =
      fragment.querySelector(readingRubySelector) !== null ||
      closestElementMatching(range.startContainer, readingRubySelector) !== null ||
      closestElementMatching(range.endContainer, readingRubySelector) !== null;
    if (!touchesReadingRuby) return;
    const cleanText = serializeCleanCopyFragment(fragment, READING_RUBY_ATTR);
    clipboardEvent.clipboardData.setData('text/plain', cleanText);
    event.preventDefault();
  };

  private attachCopySanitizer(): void {
    if (this.copyAbort) return;
    this.copyAbort = new AbortController();
    this.doc.addEventListener('copy', this.onCopy, { signal: this.copyAbort.signal });
  }

  private detachCopySanitizer(): void {
    this.copyAbort?.abort();
    this.copyAbort = null;
  }

  private attachBodyObserver(): void {
    this.bodyObserver?.disconnect();
    this.observedBody = this.doc.body;
    if (!this.observedBody || typeof MutationObserver === 'undefined') return;

    this.bodyObserver = new MutationObserver((mutations) => {
      if (this.suppressMutations || this.mode === 'off' || this.destroyed) return;
      let queuedAny = false;
      for (const mutation of mutations) {
        if (mutation.type === 'characterData') {
          const target = mutation.target;
          if (!this.annotatedSet.has(target)) {
            this.pendingMutationNodes.add(target);
            queuedAny = true;
          }
        } else if (mutation.type === 'childList') {
          for (let i = 0; i < mutation.addedNodes.length; i++) {
            const added = mutation.addedNodes[i];
            if (!this.annotatedSet.has(added)) {
              this.pendingMutationNodes.add(added);
              queuedAny = true;
            }
          }
        }
      }
      if (queuedAny) {
        this.scheduleMutationFlush();
      }
    });

    this.bodyObserver.observe(this.observedBody, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  private teardownObservers(): void {
    this.bodyObserver?.disconnect();
    this.bodyObserver = null;
    this.observedBody = null;
    this.rootObserver?.disconnect();
    this.rootObserver = null;
    this.navAbort?.abort();
    this.navAbort = null;
    this.detachCopySanitizer();
  }

  private scheduleMutationFlush(): void {
    if (this.mutationTimer !== undefined) return;
    const flush = () => {
      this.mutationTimer = undefined;
      if (this.mode === 'off' || this.destroyed) return;
      const nodes = Array.from(this.pendingMutationNodes);
      this.pendingMutationNodes.clear();
      const hiddenStyleCache = new WeakMap<Element, boolean>();
      for (const node of nodes) {
        if (!node.isConnected || this.annotatedSet.has(node)) continue;
        if (node.nodeType === Node.TEXT_NODE) {
          this.enqueueTextNode(node as Text, hiddenStyleCache);
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          this.enqueueSubtree(node as Element, hiddenStyleCache);
        }
      }
      if (this.queueHead < this.queue.length) {
        void this.drainQueue(this.activeRunId);
      }
    };

    if (this.mutationDelayMs <= 0) {
      this.mutationTimer = this.win.setTimeout(flush, 0);
    } else {
      this.mutationTimer = this.win.setTimeout(flush, this.mutationDelayMs);
    }
  }

  private enqueueTextNode(node: Text, hiddenStyleCache?: WeakMap<Element, boolean>): void {
    if (!node.isConnected || this.annotatedSet.has(node) || this.queuedSet.has(node)) return;
    const val = node.nodeValue;
    if (!val || val.length > MAX_TEXT_NODE_LENGTH || !HAN_CHAR_RE.test(val)) return;
    if (isUnsupportedReadingTarget(node, this.win, hiddenStyleCache)) return;
    this.queuedSet.add(node);
    this.queue.push(node);
  }

  private enqueueSubtree(root: Element, hiddenStyleCache = new WeakMap<Element, boolean>()): void {
    if (this.annotatedSet.has(root) || isUnsupportedReadingTarget(root, this.win, hiddenStyleCache)) return;
    const walker = this.doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode();
    while (current) {
      this.enqueueTextNode(current as Text, hiddenStyleCache);
      current = walker.nextNode();
    }
  }

  private getCached(mode: Exclude<ReadingMode, 'off'>, text: string): ReadingAnnotationToken[] | undefined {
    const key = `${mode}|${text}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) {
      this.cache.delete(key);
      this.cache.set(key, hit);
    }
    return hit;
  }

  private setCached(
    mode: Exclude<ReadingMode, 'off'>,
    text: string,
    tokens: ReadingAnnotationToken[]
  ): void {
    const key = `${mode}|${text}`;
    this.cache.delete(key);
    this.cache.set(key, tokens);
    if (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }

  private dequeueNext(): Text | undefined {
    if (this.queueHead >= this.queue.length) {
      this.queue = [];
      this.queueHead = 0;
      return undefined;
    }
    const item = this.queue[this.queueHead++];
    if (this.queueHead >= this.queue.length) {
      this.queue = [];
      this.queueHead = 0;
    } else if (this.queueHead > 256 && this.queueHead * 2 >= this.queue.length) {
      this.queue = this.queue.slice(this.queueHead);
      this.queueHead = 0;
    }
    return item;
  }

  private async drainQueue(runId: number): Promise<void> {
    if (this.processingQueue || runId !== this.activeRunId) return;
    this.processingQueue = true;
    this.activeDrainRunId = runId;

    try {
      while (this.queueHead < this.queue.length) {
        if (this.destroyed || runId !== this.activeRunId || this.mode === 'off') return;

        const mode = this.mode;
        const batch: Array<{ node: Text; text: string }> = [];
        const hiddenStyleCache = new WeakMap<Element, boolean>();
        const flexGridCache = new WeakMap<Element, boolean>();
        let batchChars = 0;

        while (this.queueHead < this.queue.length && batch.length < this.batchMaxNodes) {
          const candidate = this.dequeueNext()!;
          this.queuedSet.delete(candidate);
          if (!candidate.isConnected || this.annotatedSet.has(candidate)) continue;
          const text = candidate.nodeValue ?? '';
          if (!text || text.length > MAX_TEXT_NODE_LENGTH || !HAN_CHAR_RE.test(text)) continue;
          if (isUnsupportedReadingTarget(candidate, this.win, hiddenStyleCache)) continue;

          batch.push({ node: candidate, text });
          batchChars += text.length;
          if (batchChars >= this.batchMaxChars) break;
        }

        if (batch.length === 0) continue;

        const uncachedTexts: string[] = [];
        const uncachedSet = new Set<string>();
        for (const item of batch) {
          if (!this.getCached(mode, item.text) && !uncachedSet.has(item.text)) {
            uncachedSet.add(item.text);
            uncachedTexts.push(item.text);
          }
        }

        if (uncachedTexts.length > 0) {
          const resolved = await this.annotate(uncachedTexts, mode);
          if (this.destroyed || runId !== this.activeRunId || this.mode !== mode) return;
          for (let i = 0; i < uncachedTexts.length; i++) {
            const tokens = Array.isArray(resolved?.[i]) ? resolved[i] : [{ text: uncachedTexts[i] }];
            this.setCached(mode, uncachedTexts[i], tokens);
          }
        }

        // Read phase: validate targets and compute flex/grid flags before mutating the DOM
        // so writes never invalidate computed styles mid-loop.
        const writePlan: Array<{
          node: Text;
          text: string;
          tokens: ReadingAnnotationToken[];
          wrapForFlexOrGrid: boolean;
        }> = [];
        const postAnnotateHiddenCache = new WeakMap<Element, boolean>();
        for (const item of batch) {
          if (!item.node.isConnected || item.node.nodeValue !== item.text) continue;
          if (
            this.annotatedSet.has(item.node) ||
            isUnsupportedReadingTarget(item.node, this.win, postAnnotateHiddenCache)
          ) {
            continue;
          }
          const tokens = this.getCached(mode, item.text);
          if (!tokens || tokens.length === 0) continue;
          const wrapForFlexOrGrid = isFlexOrGridContainer(
            item.node.parentElement,
            this.win,
            flexGridCache
          );
          writePlan.push({ node: item.node, text: item.text, tokens, wrapForFlexOrGrid });
        }

        // Write phase: apply all DOM mutations without calling getComputedStyle.
        this.withSuppressedObserver(() => {
          for (const plan of writePlan) {
            this.applyTokensToTextNode(plan.node, plan.text, plan.tokens, plan.wrapForFlexOrGrid);
          }
        });

        // Yield to the browser event loop between chunks so large pages stay responsive.
        if (this.queueHead < this.queue.length) {
          await new Promise<void>((resolve) => {
            this.batchTimer = this.win.setTimeout(() => {
              this.batchTimer = undefined;
              resolve();
            }, this.batchYieldMs);
          });
        }
      }
    } finally {
      if (this.activeDrainRunId === runId) {
        this.processingQueue = false;
        this.activeDrainRunId = null;
      }
      this.pruneDisconnectedRecords();
    }
  }

  private applyTokensToTextNode(
    textNode: Text,
    originalText: string,
    tokens: ReadingAnnotationToken[],
    wrapForFlexOrGrid?: boolean
  ): void {
    const parent = textNode.parentNode;
    if (!parent) return;
    if (!tokens.some((tok) => Boolean(tok.reading || tok.hanViet))) return;

    const fragment = this.doc.createDocumentFragment();
    const rawNodes: Node[] = [];
    const spans: Array<{ node: Node; start: number; end: number }> = [];
    let cursor = 0;

    for (const token of tokens) {
      if (!token.text) continue;
      const start = cursor;
      const end = start + token.text.length;
      cursor = end;

      const prefs = this.appearance;
      const visible = readingVisibility(token.text, this.known, prefs);
      const onlyHanViet = this.mode.startsWith('han_viet');
      const pinyin = onlyHanViet || !visible.pinyin ? undefined : token.reading;
      const hanViet = !visible.hanViet ? undefined
        : onlyHanViet ? token.reading : token.hanViet;
      if (!pinyin && !hanViet) {
        const plain = this.doc.createTextNode(token.text);
        this.annotatedSet.add(plain);
        rawNodes.push(plain);
        spans.push({ node: plain, start, end });
        fragment.append(plain);
        continue;
      }

      const ruby = this.doc.createElement('ruby');
      ruby.setAttribute(READING_RUBY_ATTR, '1');
      const baseText = this.doc.createTextNode(token.text);
      ruby.append(baseText);
      // Centering each stack only aligns the base text if both reading rows keep their height.
      if (this.mode.startsWith('both')) {
        if (!pinyin) ruby.style.paddingTop = (prefs.pinyinSize / 100) * 1.15 + 'em';
        if (!hanViet) ruby.style.paddingBottom = (prefs.hanVietSize / 100) * 1.15 + 'em';
      }
      if (visible.difficult) highlightReading(ruby, prefs);
      if (pinyin) {
        const above = this.doc.createElement('rt');
        above.dataset.reading = 'pinyin';
        above.style.fontSize = Number((prefs.pinyinSize / 100).toFixed(4)) + 'em';
        if (prefs.pinyinColor) above.style.color = prefs.pinyinColor;
        above.textContent = pinyin;
        ruby.append(above);
      }
      if (hanViet) {
        const below = this.doc.createElement('rt');
        below.dataset.reading = 'han-viet';
        below.style.fontSize = Number((prefs.hanVietSize / 100).toFixed(4)) + 'em';
        if (prefs.hanVietColor) below.style.color = prefs.hanVietColor;
        below.textContent = hanViet;
        if (token.hanVietSource) {
          below.dataset.source = token.hanVietSource;
          ruby.title = formatHanVietLabel(token.hanVietSource, this.uiLocale);
        }
        ruby.append(below);
      }
      this.annotatedSet.add(ruby);
      this.annotatedSet.add(baseText);
      rawNodes.push(ruby);
      spans.push({ node: ruby, start, end });
      fragment.append(ruby);
    }

    if (rawNodes.length === 0) return;

    let insertedNodes = rawNodes;
    const needsWrapper =
      wrapForFlexOrGrid ?? isFlexOrGridContainer(textNode.parentElement, this.win);
    if (needsWrapper) {
      const wrapper = this.doc.createElement('span');
      wrapper.setAttribute(READING_WRAP_ATTR, '1');
      wrapper.style.display = 'inline';
      wrapper.append(fragment);
      this.annotatedSet.add(wrapper);
      insertedNodes = [wrapper];
    }

    // Preserve active selection if it overlaps the text node being annotated.
    const sel = this.doc.getSelection();
    let savedStart: number | null = null;
    let savedEnd: number | null = null;
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (range.startContainer === textNode) savedStart = range.startOffset;
      if (range.endContainer === textNode) savedEnd = range.endOffset;
    }

    parent.insertBefore(insertedNodes.length === 1 ? insertedNodes[0] : fragment, textNode);
    textNode.remove();

    const record: AnnotationRecord = {
      originalNode: textNode,
      originalText,
      parent,
      insertedNodes,
      spans
    };
    this.records.push(record);

    if (sel && (savedStart !== null || savedEnd !== null)) {
      const range = sel.getRangeAt(0);
      const startMap = savedStart !== null ? mapOriginalOffsetToReplacement(spans, savedStart) : null;
      const endMap = savedEnd !== null ? mapOriginalOffsetToReplacement(spans, savedEnd) : null;
      try {
        const nextRange = this.doc.createRange();
        nextRange.setStart(
          startMap ? startMap.node : range.startContainer,
          startMap ? startMap.offset : range.startOffset
        );
        nextRange.setEnd(
          endMap ? endMap.node : range.endContainer,
          endMap ? endMap.offset : range.endOffset
        );
        sel.removeAllRanges();
        sel.addRange(nextRange);
      } catch {
        // Ignore selection errors if DOM changed externally
      }
    }
  }

  private restoreAll(): void {
    this.withSuppressedObserver(() => {
      const sel = this.doc.getSelection();
      const activeRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      let restoredStart: TextBoundaryMap | null = null;
      let restoredEnd: TextBoundaryMap | null = null;

      for (let i = this.records.length - 1; i >= 0; i--) {
        const record = this.records[i];
        const first = record.insertedNodes[0];
        if (!first || first.parentNode !== record.parent) continue;
        if (!record.insertedNodes.every((n) => n.parentNode === record.parent)) continue;

        if (activeRange) {
          const startOff = mapReplacementPointToOriginalOffset(
            record,
            activeRange.startContainer,
            activeRange.startOffset
          );
          if (startOff !== null) {
            restoredStart = { node: record.originalNode, offset: startOff };
          }
          const endOff = mapReplacementPointToOriginalOffset(
            record,
            activeRange.endContainer,
            activeRange.endOffset
          );
          if (endOff !== null) {
            restoredEnd = { node: record.originalNode, offset: endOff };
          }
        }

        record.originalNode.nodeValue = record.originalText;
        record.parent.insertBefore(record.originalNode, first);
        for (const node of record.insertedNodes) {
          if (node.parentNode === record.parent) {
            node.parentNode.removeChild(node);
          }
        }
      }

      // Sweep any remaining reading rubies/wrappers that were moved or cloned by page scripts.
      if (this.doc.body) {
        const leftoverWraps = Array.from(
          this.doc.body.querySelectorAll(`span[${READING_WRAP_ATTR}="1"]`)
        );
        for (const wrap of leftoverWraps) {
          const parent = wrap.parentNode;
          if (!parent) continue;
          while (wrap.firstChild) {
            parent.insertBefore(wrap.firstChild, wrap);
          }
          wrap.remove();
        }

        const leftoverRubies = Array.from(
          this.doc.body.querySelectorAll(`ruby[${READING_RUBY_ATTR}="1"]`)
        );
        const parentsToNormalize = new Set<Node>();
        for (const ruby of leftoverRubies) {
          const parent = ruby.parentNode;
          if (!parent) continue;
          parentsToNormalize.add(parent);
          parent.replaceChild(this.doc.createTextNode(extractRubyBaseText(ruby)), ruby);
        }
        for (const parent of parentsToNormalize) {
          parent.normalize();
        }
      }

      if (sel && activeRange && (restoredStart || restoredEnd)) {
        try {
          const nextRange = this.doc.createRange();
          nextRange.setStart(
            restoredStart ? restoredStart.node : activeRange.startContainer,
            restoredStart ? restoredStart.offset : activeRange.startOffset
          );
          nextRange.setEnd(
            restoredEnd ? restoredEnd.node : activeRange.endContainer,
            restoredEnd ? restoredEnd.offset : activeRange.endOffset
          );
          sel.removeAllRanges();
          sel.addRange(nextRange);
        } catch {
          // Ignore selection restoration failure if external nodes disappeared
        }
      }

      this.records = [];
      this.annotatedSet = new WeakSet<Node>();
    });

    this.detachCopySanitizer();
    this.removeStyles();
  }

  private pruneDisconnectedRecords(): void {
    if (this.records.length < 100) return;
    this.records = this.records.filter((record) =>
      record.insertedNodes.some((node) => node.isConnected)
    );
  }
}
