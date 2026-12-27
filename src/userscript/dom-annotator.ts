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
