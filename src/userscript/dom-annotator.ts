import { pinyin } from 'pinyin-pro';
import { toSimplified1To1 } from '../shared/chinese-script';

export const RUBY_ATTR = 'data-mbt-us-ruby';
export const WRAP_ATTR = 'data-mbt-us-wrap';
export const TRANS_BLOCK_ATTR = 'data-mbt-us-trans';
export const UI_HOST_ID = 'mbt-us-ui-host';

export const HAN_CHAR_RE = /\p{Script=Han}/u;
const HAN_RUN_RE = /(\p{Script=Han}+)/gu;

const EXCLUDED_SELECTOR = [
  'script',
  'style',
  'noscript',
  'textarea',
  'input',
  'select',
  'option',
  'button',
  'code',
  'pre',
  'svg',
  'ruby',
  'rt',
  'rp',
  '[contenteditable="true"]',
  `#${UI_HOST_ID}`,
  `[${TRANS_BLOCK_ATTR}="1"]`
].join(', ');

interface AnnotationRecord {
  wrapper: HTMLSpanElement;
  originalText: string;
}

const annotatedRecords = new Set<AnnotationRecord>();

export function toPinyinArray(hanText: string): string[] {
  return pinyin(toSimplified1To1(hanText), { type: 'array', toneType: 'symbol' });
}

export function toPinyinString(text: string): string {
  return pinyin(toSimplified1To1(text), { toneType: 'symbol' });
}

export function isExcludedElement(el: Element | null): boolean {
  if (!el) return true;
  return Boolean(el.closest(EXCLUDED_SELECTOR));
}

function isAnnotatableTextNode(textNode: Text): boolean {
  const value = textNode.nodeValue;
  if (!value || !HAN_CHAR_RE.test(value)) return false;
  const parent = textNode.parentElement;
  if (!parent || isExcludedElement(parent)) return false;
  if (parent.hasAttribute(WRAP_ATTR) || parent.closest(`[${WRAP_ATTR}="1"]`)) return false;
  return true;
}

function buildRubyFragment(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let lastIndex = 0;

  for (const match of text.matchAll(HAN_RUN_RE)) {
    const run = match[0];
    const start = match.index ?? 0;
    if (start > lastIndex) {
      frag.appendChild(document.createTextNode(text.slice(lastIndex, start)));
    }
    const chars = Array.from(run);
    const pyList = toPinyinArray(run);

    for (let i = 0; i < chars.length; i++) {
      const ruby = document.createElement('ruby');
      ruby.setAttribute(RUBY_ATTR, '1');
      ruby.appendChild(document.createTextNode(chars[i]));
      const rt = document.createElement('rt');
      rt.textContent = pyList[i] ?? '';
      ruby.appendChild(rt);
      frag.appendChild(ruby);
    }
    lastIndex = start + run.length;
  }

  if (lastIndex < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
  return frag;
}

function annotateTextNode(textNode: Text): void {
  if (!isAnnotatableTextNode(textNode)) return;
  const value = textNode.nodeValue!;
  const parent = textNode.parentElement!;

  const wrapper = document.createElement('span');
  wrapper.setAttribute(WRAP_ATTR, '1');
  wrapper.appendChild(buildRubyFragment(value));
  parent.replaceChild(wrapper, textNode);
  annotatedRecords.add({ wrapper, originalText: value });
}

export function annotateSubtree(root: Node): void {
  if (!root.isConnected) return;
  if (root.nodeType === Node.TEXT_NODE) {
    annotateTextNode(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) {
    return;
  }
  if (root.nodeType === Node.ELEMENT_NODE && isExcludedElement(root as Element)) {
    return;
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current: Node | null;

  while ((current = walker.nextNode())) {
    const textNode = current as Text;
    if (isAnnotatableTextNode(textNode)) {
      textNodes.push(textNode);
    }
  }

  for (const textNode of textNodes) {
    annotateTextNode(textNode);
  }
}

export function clearAllAnnotations(): void {
  for (const rec of annotatedRecords) {
    if (rec.wrapper.isConnected && rec.wrapper.parentNode) {
      rec.wrapper.parentNode.replaceChild(document.createTextNode(rec.originalText), rec.wrapper);
    }
  }
  annotatedRecords.clear();
}

export function resetAnnotationRecords(): void {
  annotatedRecords.clear();
}

export function extractCleanText(root: Node): string {
  const clone = root.cloneNode(true) as Element | DocumentFragment;
  if ('querySelectorAll' in clone) {
    clone.querySelectorAll(`rt, rp, [${TRANS_BLOCK_ATTR}="1"]`).forEach((n) => n.remove());
  }
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function extractCleanSelectionText(): string {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return '';
  try {
    const frag = sel.getRangeAt(0).cloneContents();
    return extractCleanText(frag);
  } catch {
    return sel.toString().trim();
  }
}

const COPY_BLOCK_TAG_RE =
  /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H1|H2|H3|H4|H5|H6|HEADER|HGROUP|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL)$/;

function closestElementMatching(node: Node | null, selector: string): Element | null {
  if (!node) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return el?.closest(selector) ?? null;
}

function isUserscriptRuby(node: Node | null): boolean {
  return Boolean(
    node &&
    node.nodeType === Node.ELEMENT_NODE &&
    (node as Element).tagName === 'RUBY' &&
    (node as Element).getAttribute(RUBY_ATTR) === '1'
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

function serializeCleanCopyFragment(fragment: DocumentFragment): string {
  fragment.querySelectorAll('rt, rp').forEach((n) => n.remove());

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
        if (isUserscriptRuby(prev) && isUserscriptRuby(next)) {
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
 * Returns clean plain text for a selection touching userscript `<ruby data-mbt-us-ruby="1">`
 * elements (stripping `<rt>`/`<rp>` and spurious newlines between adjacent rubies while
 * preserving `<br>`, `<p>`, and `<div>` breaks), or `null` when native copy should proceed.
 */
export function getCleanCopyTextForSelection(
  sel: Selection | null,
  eventTarget: EventTarget | null
): string | null {
  if (
    isEditableCopyNode(document.activeElement) ||
    isEditableCopyNode(eventTarget as Node | null)
  ) {
    return null;
  }
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (isEditableCopyNode(range.startContainer) || isEditableCopyNode(range.endContainer)) {
    return null;
  }
  const rubySelector = `ruby[${RUBY_ATTR}="1"]`;
  const commonAnnotation = closestElementMatching(range.commonAncestorContainer, 'rt, rp');
  if (commonAnnotation && commonAnnotation.closest(rubySelector)) {
    return '';
  }
  try {
    const fragment = range.cloneContents();
    const touchesRuby =
      fragment.querySelector(rubySelector) !== null ||
      closestElementMatching(range.startContainer, rubySelector) !== null ||
      closestElementMatching(range.endContainer, rubySelector) !== null;
    if (!touchesRuby) return null;
    return serializeCleanCopyFragment(fragment);
  } catch {
    return null;
  }
}
