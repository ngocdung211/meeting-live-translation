import { markLookupToken } from './caption-lookup';
import { analyzeChineseSentence, evaluateTokenVisualStyle } from './chinese-nlp';
import type { CaptionSettings } from './content-settings';
import { glossItemKey, InlineGlossClient } from './inline-gloss';
import { CaptionReadings } from './learning-readings';
import type { ReadingAppearance } from './types';

export type CaptionTokenPrefix = 'mbt' | 'seg';

export interface CaptionTokenRendererOptions {
  prefix: CaptionTokenPrefix;
  readings?: CaptionReadings;
  glossClient?: InlineGlossClient;
}

interface PendingGlossBinding {
  glossEl: HTMLElement;
  surface: string;
  pinyin: string;
  targetLang: string;
}

const EMPTY_SET = new Set<string>();
const HAN_RE = /[\u4e00-\u9fff]/;
const KANA_RE = /[\u3040-\u30ff]/;
const CLAUSE_PUNCT_RE = /^[，,、；;。？！?!：:]$/;

export function isChineseSourceLang(sourceLang?: string): boolean {
  const src = sourceLang || 'zh-TW';
  return src.startsWith('zh') || src === 'auto';
}

export function isChineseCaptionText(text: string, sourceLang?: string): boolean {
  if (sourceLang !== undefined && !isChineseSourceLang(sourceLang)) {
    return false;
  }
  return HAN_RE.test(text) && !KANA_RE.test(text);
}

/**
 * Compares two optional reading spans (Pinyin or Hán Việt) during prefix reconciliation.
 * When `allowPendingText` is true, an empty newly created span matches an already-populated
 * old span (preserving resolved async Hán Việt labels across live ASR updates).
 */
function readingSpansMatch(
  oldSpan: HTMLElement | null,
  newSpan: HTMLElement | null,
  allowPendingText: boolean
): boolean {
  if (Boolean(oldSpan) !== Boolean(newSpan)) return false;
  if (!oldSpan || !newSpan) return true;
  if (oldSpan.style.fontSize !== newSpan.style.fontSize) return false;
  if (oldSpan.style.color !== newSpan.style.color) return false;
  if (allowPendingText) {
    return !oldSpan.textContent || !newSpan.textContent || oldSpan.textContent === newSpan.textContent;
  }
  return oldSpan.textContent === newSpan.textContent;
}

function tokensMatch(oldToken: HTMLElement, newToken: HTMLElement, prefix: CaptionTokenPrefix): boolean {
  const oldHz = oldToken.querySelector(`.${prefix}-hz`);
  const newHz = newToken.querySelector(`.${prefix}-hz`);
  if (!oldHz && !newHz) {
    return oldToken.className === newToken.className && oldToken.textContent === newToken.textContent;
  }
  if (
    oldToken.className !== newToken.className ||
    oldToken.style.color !== newToken.style.color ||
    oldHz?.textContent !== newHz?.textContent ||
    oldToken.dataset.lookupWord !== newToken.dataset.lookupWord ||
    oldToken.dataset.lookupPinyin !== newToken.dataset.lookupPinyin ||
    oldToken.dataset.captionWord !== newToken.dataset.captionWord ||
    oldToken.dataset.captionPinyin !== newToken.dataset.captionPinyin ||
    oldToken.dataset.glossKey !== newToken.dataset.glossKey ||
    oldToken.dataset.glossLang !== newToken.dataset.glossLang
  ) {
    return false;
  }
  const oldPy = oldToken.querySelector<HTMLElement>(`.${prefix}-py`);
  const newPy = newToken.querySelector<HTMLElement>(`.${prefix}-py`);
  if (!readingSpansMatch(oldPy, newPy, false)) return false;

  const oldHv = oldToken.querySelector<HTMLElement>(`.${prefix}-hv`);
  const newHv = newToken.querySelector<HTMLElement>(`.${prefix}-hv`);
  if (!readingSpansMatch(oldHv, newHv, true)) return false;

  const oldGloss = oldToken.querySelector<HTMLElement>(`.${prefix}-gloss`);
  const newGloss = newToken.querySelector<HTMLElement>(`.${prefix}-gloss`);
  if (!readingSpansMatch(oldGloss, newGloss, true)) return false;

  return true;
}

interface PrefixStyleConfig {
  lineClass: string;
  tokenClass: string;
  highClass: string;
  gateTokenizeBySourceLang: boolean;
  alwaysAllowLookup: boolean;
  inlineHighColor: boolean;
  syncColumnGap: boolean;
  stylePunctuation: boolean;
  applyPinyinBelowClass: boolean;
}

const PREFIX_CONFIG: Record<CaptionTokenPrefix, PrefixStyleConfig> = {
  mbt: {
    lineClass: 'mbt-zh-line',
    tokenClass: 'mbt-word',
    highClass: 'tier-high',
    gateTokenizeBySourceLang: true,
    alwaysAllowLookup: true,
    inlineHighColor: false,
    syncColumnGap: false,
    stylePunctuation: true,
    applyPinyinBelowClass: true
  },
  seg: {
    lineClass: 'seg-zh-tokens',
    tokenClass: 'seg-token',
    highClass: 'high',
    gateTokenizeBySourceLang: false,
    alwaysAllowLookup: false,
    inlineHighColor: true,
    syncColumnGap: true,
    stylePunctuation: false,
    applyPinyinBelowClass: false
  }
};

/**
 * In-process Chinese caption token renderer and prefix-preserving DOM reconciler
 * shared by the floating overlay (`mbt`) and Side Panel Live Captions (`seg`).
 */
export class CaptionTokenRenderer {
  private readonly prefix: CaptionTokenPrefix;
  private readonly cfg: PrefixStyleConfig;
  private readonly readings: CaptionReadings;
  private readonly glossClient: InlineGlossClient;

  constructor(options: CaptionTokenRendererOptions) {
    this.prefix = options.prefix;
    this.cfg = PREFIX_CONFIG[options.prefix];
    this.readings = options.readings ?? new CaptionReadings();
    this.glossClient = options.glossClient ?? new InlineGlossClient();
  }

  refreshReadings(prefs: ReadingAppearance | undefined, redraw: () => void): Promise<void> {
    return this.readings.refresh(prefs, redraw);
  }

  render(
    container: HTMLElement,
    sourceText: string,
    settings: CaptionSettings,
    createPlainElement: (doc: Document, text: string) => HTMLElement
  ): boolean {
    const doc = container.ownerDocument || document;
    const previousSource = container.firstElementChild as HTMLElement | null;
    const shouldTokenize = this.cfg.gateTokenizeBySourceLang
      ? isChineseCaptionText(sourceText, settings.sourceLang)
      : isChineseCaptionText(sourceText);

    if (!shouldTokenize) {
      const plain = createPlainElement(doc, sourceText);
      if (previousSource) {
        previousSource.replaceWith(plain);
      } else {
        container.appendChild(plain);
      }
      return false;
    }

    const { lineEl, pendingGlosses } = this.buildTokenLine(doc, sourceText, settings);
    if (previousSource?.classList.contains(this.cfg.lineClass)) {
      this.reconcileLinePrefix(previousSource, lineEl);
    } else if (previousSource) {
      previousSource.replaceWith(lineEl);
    } else {
      container.appendChild(lineEl);
    }

    // Register gloss IPC callbacks directly on retained DOM nodes so resolved glosses
    // update in O(1) per occurrence without full-DOM scans or discarded-node requests.
    for (const binding of pendingGlosses) {
      if (container.contains(binding.glossEl)) {
        const { glossEl } = binding;
        this.glossClient.request(binding.surface, binding.pinyin, binding.targetLang, (gloss) => {
          if (container.contains(glossEl)) {
            glossEl.textContent = gloss;
          }
        });
      }
    }
    return true;
  }

  private buildTokenLine(
    doc: Document,
    sourceText: string,
    settings: CaptionSettings
  ): { lineEl: HTMLElement; pendingGlosses: PendingGlossBinding[] } {
    const lineEl = doc.createElement('div');
    lineEl.className =
      this.cfg.applyPinyinBelowClass && settings.pinyinPosition === 'below'
        ? `${this.cfg.lineClass} pinyin-below`
        : this.cfg.lineClass;
    if (this.cfg.syncColumnGap) {
      lineEl.style.columnGap = `${Math.max(4, Math.round((settings.wordGapPx ?? 11) * 0.75))}px`;
    }

    const targetLang = settings.targetLang || 'vi';
    const allowLookupByLang = this.cfg.alwaysAllowLookup || isChineseSourceLang(settings.sourceLang);
    const pendingGlosses: PendingGlossBinding[] = [];
    let lineHasGloss = false;

    const tokens = analyzeChineseSentence(sourceText);
    tokens.forEach((tok, idx) => {
      if (!tok.isChineseWord) {
        const punct = doc.createElement('span');
        if (this.cfg.stylePunctuation) {
          const isClausePunct = CLAUSE_PUNCT_RE.test(tok.surface.trim());
          const isLastToken = idx === tokens.length - 1;
          punct.className = isClausePunct
            ? `mbt-punct ${isLastToken ? 'is-last' : ''}`
            : 'mbt-word';
        }
        punct.textContent = tok.surface;
        lineEl.appendChild(punct);
        return;
      }

      const styleInfo = evaluateTokenVisualStyle(tok, settings, EMPTY_SET, EMPTY_SET);
      const tokenEl = doc.createElement('span');
      const isHigh = styleInfo.colorType === 'high';
      tokenEl.className = `${this.cfg.tokenClass} ${isHigh ? this.cfg.highClass : ''}`;
      if (this.cfg.inlineHighColor && isHigh) {
        tokenEl.style.color = settings.highLevelColor;
      }

      this.readings.append(tokenEl, tok, settings, styleInfo.showPinyin, this.prefix);

      if (allowLookupByLang) {
        markLookupToken(tokenEl, tok.surface, tok.pinyin, settings.wordLookupMode, styleInfo.showLookup);
      }

      const hz = doc.createElement('span');
      hz.className = `${this.prefix}-hz`;
      hz.textContent = tok.surface;
      tokenEl.appendChild(hz);

      if (styleInfo.showInlineGloss) {
        lineHasGloss = true;
        tokenEl.classList.add('has-word-gloss');
        tokenEl.dataset.glossKey = glossItemKey(tok.surface, tok.pinyin);
        tokenEl.dataset.glossLang = targetLang;
        const glossEl = doc.createElement('span');
        glossEl.className = `${this.prefix}-gloss`;
        const cached = this.glossClient.getCached(tok.surface, tok.pinyin, targetLang);
        if (cached !== undefined) {
          glossEl.textContent = cached;
        } else {
          pendingGlosses.push({ glossEl, surface: tok.surface, pinyin: tok.pinyin, targetLang });
        }
        tokenEl.appendChild(glossEl);
      }

      lineEl.appendChild(tokenEl);
    });

    if (lineHasGloss) {
      lineEl.classList.add('has-gloss');
    }

    return { lineEl, pendingGlosses };
  }

  private reconcileLinePrefix(previousLine: HTMLElement, nextLine: HTMLElement): void {
    // Preserve unchanged prefix token nodes during live ASR updates so open lookup popups and focus do not drop.
    previousLine.className = nextLine.className;
    if (this.cfg.syncColumnGap) {
      previousLine.style.columnGap = nextLine.style.columnGap;
    }
    const previousTokens = Array.from(previousLine.children) as HTMLElement[];
    const nextTokens = Array.from(nextLine.children) as HTMLElement[];
    let prefix = 0;

    while (prefix < previousTokens.length && prefix < nextTokens.length) {
      const oldToken = previousTokens[prefix];
      const newToken = nextTokens[prefix];
      if (!tokensMatch(oldToken, newToken, this.prefix)) {
        break;
      }
      const oldHv = oldToken.querySelector<HTMLElement>(`.${this.prefix}-hv`);
      const newHv = newToken.querySelector<HTMLElement>(`.${this.prefix}-hv`);
      if (oldHv && newHv && !oldHv.textContent && newHv.textContent) {
        oldHv.textContent = newHv.textContent;
      }
      const oldGloss = oldToken.querySelector<HTMLElement>(`.${this.prefix}-gloss`);
      const newGloss = newToken.querySelector<HTMLElement>(`.${this.prefix}-gloss`);
      if (oldGloss && newGloss && !oldGloss.textContent && newGloss.textContent) {
        oldGloss.textContent = newGloss.textContent;
      }
      prefix += 1;
    }

    previousTokens.slice(prefix).forEach((token) => token.remove());
    previousLine.append(...nextTokens.slice(prefix));
  }
}
