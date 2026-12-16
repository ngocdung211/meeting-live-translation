import type { CaptionSettings } from './content-settings';
import type { AnalyzedToken } from './chinese-nlp';
import { lookupWordDifficulty, toSimplifiedKey } from './chinese-nlp';
import type { ReadingAnnotationToken, ReadingAppearance } from './types';

export async function knownReadings(prefs?: ReadingAppearance): Promise<Set<string>> {
  if (prefs?.filterPinyin || prefs?.filterHanViet) {
    const response = await chrome.runtime.sendMessage({ type: 'KNOWN_WORDS_LIST' }).catch(() => null);
    if (response?.ok && Array.isArray(response.words)) return new Set(response.words);
  }
  return new Set();
}

export function readingVisibility(text: string, known: Set<string>, prefs?: ReadingAppearance) {
  const key = toSimplifiedKey(text);
  const familiar = known.has(key) || lookupWordDifficulty(key).level <= (prefs?.hsk ?? 0);
  return {
    pinyin: !(familiar && prefs?.filterPinyin),
    hanViet: !(familiar && prefs?.filterHanViet)
  };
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
    const familiar = this.known.has(token.simplified) || token.level <= (prefs?.hsk ?? 0);
    const show = prefs?.filterPinyin ? settings.showPinyin && !familiar : legacyPinyin;
    const base = prefix === 'seg' ? 11 : settings.pinyinFontSize;
    if (show && token.pinyin) {
      const py = parent.ownerDocument.createElement('span');
      py.className = prefix + '-py';
      py.textContent = token.pinyin;
      if (prefs?.captionPinyinSize) py.style.fontSize = `${base * prefs.captionPinyinSize / 100}px`;
      parent.appendChild(py);
    }
    if (!prefs?.captionHanViet || (prefs.filterHanViet && familiar)) return;
    const hv = parent.ownerDocument.createElement('span');
    hv.className = prefix + '-hv';
    hv.style.order = '3';
    hv.style.fontSize = `${base * (prefs.captionHanVietSize ?? 100) / 100}px`;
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
