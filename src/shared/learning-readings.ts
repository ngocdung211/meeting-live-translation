import type { CaptionSettings } from './content-settings';
import type { AnalyzedToken } from './chinese-nlp';
import { lookupWordDifficulty, toSimplifiedKey } from './chinese-nlp';
import type { ReadingAnnotationToken, ReadingAppearance } from './types';

export async function knownReadings(prefs?: ReadingAppearance): Promise<Set<string>> {
  if (prefs?.filterPinyin || prefs?.filterHanViet || prefs?.highlightOpacity) {
    const response = await chrome.runtime.sendMessage({ type: 'KNOWN_WORDS_LIST' }).catch(() => null);
    if (response?.ok && Array.isArray(response.words)) return new Set(response.words);
  }
  return new Set();
}

export function readingVisibility(text: string, known: Set<string>, prefs?: ReadingAppearance) {
  const key = toSimplifiedKey(text);
  return visibilityForDifficulty(lookupWordDifficulty(key), known.has(key), prefs);
}

function visibilityForDifficulty(
  difficulty: Pick<AnalyzedToken, 'level' | 'rank'>, known: boolean, prefs?: ReadingAppearance
) {
  const familiar = known || (prefs?.rankLimit === undefined
    ? difficulty.level <= (prefs?.hsk ?? 0) : difficulty.rank <= prefs.rankLimit);
  return {
    difficult: !known && (prefs?.highlightRank === undefined ? !familiar : difficulty.rank > prefs.highlightRank),
    pinyin: !(familiar && prefs?.filterPinyin),
    hanViet: !(familiar && prefs?.filterHanViet)
  };
}

export function highlightReading(unit: HTMLElement, prefs: ReadingAppearance | undefined): void {
  if (prefs?.highlightOpacity && prefs.highlightColor) {
    const alpha = Math.round(prefs.highlightOpacity * 255 / 100).toString(16).padStart(2, '0');
    unit.style.backgroundColor = prefs.highlightColor + alpha;
  }
}

export async function annotateWords(texts: string[]): Promise<ReadingAnnotationToken[][]> {
  const response = await chrome.runtime.sendMessage({ type: 'ANNOTATE_READING_TEXT', texts, mode: 'both' });
  return response?.ok && Array.isArray(response.annotations) ? response.annotations : [];
}

// Render live text synchronously. Resolve only the optional Hán Việt labels in
// batches, after prefix reconciliation has discarded duplicate caption nodes.
export class CaptionReadings {
  private known = new Set<string>();
  private revision = 0;
  private pending = new Map<string, HTMLElement[]>();

  async refresh(prefs: ReadingAppearance | undefined, redraw: () => void): Promise<void> {
    const revision = ++this.revision;
    const words = await knownReadings(prefs);
    if (revision !== this.revision || (words.size === this.known.size &&
      [...words].every(word => this.known.has(word)))) return;
    this.known = words;
    redraw();
  }

  append(parent: HTMLElement, token: AnalyzedToken, settings: CaptionSettings,
    legacyPinyin: boolean, prefix: 'seg' | 'mbt'): void {
    const prefs = settings.readingAppearance;
    const visible = visibilityForDifficulty(token, this.known.has(token.simplified), prefs);
    const show = prefs?.rankLimit !== undefined || prefs?.filterPinyin
      ? settings.showPinyin && visible.pinyin : legacyPinyin;
    const base = prefix === 'seg' ? 14.5 : settings.zhFontSize;
    if (show && token.pinyin) {
      const py = parent.ownerDocument.createElement('span');
      py.className = prefix + '-py';
      py.textContent = token.pinyin;
      if (prefs?.pinyinSize) py.style.fontSize = `${base * prefs.pinyinSize / 100}px`;
      if (prefs?.pinyinColor) py.style.color = prefs.pinyinColor;
      parent.appendChild(py);
    }
    if (!prefs?.captionHanViet || !visible.hanViet) return;
    const hv = parent.ownerDocument.createElement('span');
    hv.className = prefix + '-hv';
    hv.style.order = '3';
    hv.style.fontSize = `${base * (prefs.hanVietSize ?? 67) / 100}px`;
    if (prefs.hanVietColor) hv.style.color = prefs.hanVietColor;
    parent.appendChild(hv);
    if (!this.pending.size) queueMicrotask(() => this.fillLabels());
    const nodes = this.pending.get(token.surface) ?? [];
    nodes.push(hv);
    this.pending.set(token.surface, nodes);
  }

  private fillLabels(): void {
    const pending = this.pending;
    this.pending = new Map();
    const words = [...pending.keys()].filter(word => pending.get(word)!.some(node => node.isConnected));
    // The background annotation endpoint accepts up to 128 inputs.
    for (let i = 0; i < words.length; i += 128) {
      const batch = words.slice(i, i + 128);
      void annotateWords(batch).then(rows => rows.forEach((tokens, index) => {
        const word = batch[index];
        if (tokens.map(t => t.text).join('') !== word) return;
        const label = tokens.map(t => t.hanViet).filter(Boolean).join(' ');
        for (const node of pending.get(word)!) node.textContent = label;
      })).catch(() => {});
    }
  }
}
