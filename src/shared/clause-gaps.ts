export const CLAUSE_TEXT_SPLIT_RE = /([。？！；，、]|[.!?;:]+(?=\s+\S)|,(?!\d)(?=\s+\S))/g;
export const CJK_FULLWIDTH_PUNCT_RE = /^[，、。；？！]$/;

export interface ClauseGapOptions {
  className?: string;
  marginRightPx?: number;
  compactCjkPunct?: boolean;
}

/**
 * Splits text at clause boundaries and appends separator spans with optional spacing,
 * using the container's ownerDocument so PiP windows and Side Panel previews behave identically.
 */
export function appendTextWithClauseGaps(
  container: HTMLElement,
  text: string,
  options: ClauseGapOptions = {}
): void {
  const doc = container.ownerDocument;
  const className = options.className ?? 'mbt-clause-sep';
  container.innerHTML = '';
  const parts = text.split(CLAUSE_TEXT_SPLIT_RE);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const isSeparator =
      i % 2 === 1 && i < parts.length - 1 && parts.slice(i + 1).join('').trim().length > 0;
    const skipGap = options.compactCjkPunct && CJK_FULLWIDTH_PUNCT_RE.test(part);
    if (isSeparator && !skipGap) {
      const span = doc.createElement('span');
      span.className = className;
      if (options.marginRightPx !== undefined) {
        span.style.marginRight = `${options.marginRightPx}px`;
      }
      span.textContent = part;
      container.appendChild(span);
    } else {
      container.appendChild(doc.createTextNode(part));
    }
  }
}
