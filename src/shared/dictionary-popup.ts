import {
  type DictionaryEntry,
  type DictionaryExampleSource,
  type DictionaryReading,
  type DictionarySense,
  formatHanVietLabel,
  formatMachineReadingBadge,
  localizeEntryForDisplay,
  sortDictionaryReadings
} from './dictionary-types';
import {
  defaultLearningRuntimeClient,
  type LearningRuntimeClient
} from './learning-runtime-client';
import { sanitizeVocabularySourceUrl } from './site-blacklist';
import { speakChineseText, type SpeechPlaybackResult, type SpeechSettings } from './speech';
import { getTargetLanguageLabel, type WebLearningPublicSettings } from './types';

const SYNSET_POS_LABELS: Record<string, { vi: string; en: string }> = {
  n: { vi: 'Danh từ', en: 'Noun' },
  v: { vi: 'Động từ', en: 'Verb' },
  a: { vi: 'Tính từ', en: 'Adjective' },
  s: { vi: 'Tính từ', en: 'Adjective' },
  r: { vi: 'Phó từ', en: 'Adverb' },
  x: { vi: 'Khác', en: 'Other' },
  u: { vi: 'Khác', en: 'Other' }
};

export function exampleSourceLabel(source: DictionaryExampleSource, en: boolean): string {
  return source === 'tatoeba' ? 'Tatoeba' : en ? 'Editorial' : 'Biên tập';
}

export function synsetPosLabel(pos: string | undefined, en: boolean): string | null {
  if (!pos) return null;
  const normalized = pos.trim().toLowerCase();
  const mapped = SYNSET_POS_LABELS[normalized];
  if (mapped) return en ? mapped.en : mapped.vi;
  return pos;
}

export interface DictionaryContext {
  before: string;
  after: string;
  pinyin: string;
}

export interface RectSnapshot {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ViewportBounds {
  minLeft: number;
  minTop: number;
  maxRight: number;
  maxBottom: number;
}

export interface LookupVocabularyPayload {
  word: string;
  traditional?: string;
  simplified?: string;
  pinyin: string;
  meaning: string;
  hanViet?: string;
  contextSentence?: string;
  sourceUrl?: string;
  entry?: DictionaryEntry;
}

export interface LookupDetailsPayload {
  word: string;
  pinyin?: string;
  contextSentence?: string;
  entry?: DictionaryEntry;
}

export interface LookupPopupCallbacks {
  onOpenDetails?: (details: LookupDetailsPayload) => void | Promise<void>;
  onSaveVocabulary?: (item: LookupVocabularyPayload) => boolean | void | Promise<boolean | void>;
  isVocabularySaved?: (word: string, pinyin?: string) => boolean | Promise<boolean>;
  speak?: (text: string, settings: SpeechSettings) => SpeechPlaybackResult;
  getSourceUrl?: () => string | undefined;
}

export function snapshotRect(rect: DOMRect | RectSnapshot): RectSnapshot {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height
  };
}

export function getViewportBounds(win: Window, doc: Document, gap = 8): ViewportBounds {
  const docEl = doc.documentElement;
  const layoutW =
    docEl && docEl.clientWidth > 0 ? Math.min(win.innerWidth, docEl.clientWidth) : win.innerWidth;
  const layoutH =
    docEl && docEl.clientHeight > 0 ? Math.min(win.innerHeight, docEl.clientHeight) : win.innerHeight;
  const vv = win.visualViewport;
  const hasVv = Boolean(vv && vv.width > 0 && vv.height > 0);
  const minLeft = (hasVv ? vv!.offsetLeft : 0) + gap;
  const minTop = (hasVv ? vv!.offsetTop : 0) + gap;
  const maxRight = (hasVv ? vv!.offsetLeft + vv!.width : layoutW) - gap;
  const maxBottom = (hasVv ? vv!.offsetTop + vv!.height : layoutH) - gap;
  return { minLeft, minTop, maxRight, maxBottom };
}

export function clampPopupPosition(
  rect: RectSnapshot,
  popupWidth: number,
  popupHeight: number,
  bounds: ViewportBounds,
  gap = 8
): { left: number; top: number } {
  const bottom = rect.bottom + gap;
  const above = rect.top - gap - popupHeight;
  const preferredTop =
    bottom + popupHeight <= bounds.maxBottom || above < bounds.minTop ? bottom : above;
  const maxLeft = Math.max(bounds.minLeft, bounds.maxRight - popupWidth);
  const maxTop = Math.max(bounds.minTop, bounds.maxBottom - popupHeight);
  return {
    left: Math.max(bounds.minLeft, Math.min(rect.left, maxLeft)),
    top: Math.max(bounds.minTop, Math.min(preferredTop, maxTop))
  };
}

export const POPUP_STYLES = `
  [data-lookup-word] { cursor: help; }
  [data-lookup-word]:focus-visible, [data-lookup-active] {
    outline: 2px solid #38bdf8;
    outline-offset: 2px;
    border-radius: 3px;
  }
  .mbt-lookup {
    all: initial;
    box-sizing: border-box;
    position: fixed;
    z-index: 2147483647;
    width: min(360px, calc(100vw - 16px));
    max-height: calc(100vh - 16px);
    overflow: auto;
    overscroll-behavior: contain;
    padding: 12px;
    border: 1px solid #cbd5e1;
    border-radius: 12px;
    background: #fff;
    color: #0f172a;
    box-shadow: 0 10px 30px #02061745;
    font: 14px/1.45 system-ui, sans-serif;
    user-select: text;
  }
  .mbt-lookup[hidden] { display: none; }
  .mbt-lookup header { display: flex; align-items: flex-start; gap: 8px; }
  .mbt-lookup strong {
    font-family: 'PingFang TC', 'Noto Sans TC', 'Hiragino Sans CNS', 'Microsoft JhengHei', 'PingFang SC', 'Noto Sans SC', system-ui, sans-serif;
    font-size: 23px;
    font-weight: 400;
    line-height: 1.25;
    letter-spacing: 0.01em;
    -webkit-font-smoothing: antialiased;
    overflow-wrap: anywhere;
    flex: 1 1 auto;
  }
  .mbt-lookup-toolbar { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
  .mbt-lookup button {
    color: #0f172a;
    background: #f1f5f9;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    padding: 2px 7px;
    font: inherit;
    cursor: pointer;
  }
  .mbt-lookup button:hover { background: #e2e8f0; }
  .mbt-lookup button:focus-visible,
  .mbt-lookup summary:focus-visible,
  .mbt-lookup a:focus-visible { outline: 2px solid #0369a1; outline-offset: 2px; }
  .mbt-lookup button[aria-pressed="true"] { border-color: #0369a1; background: #e0f2fe; color: #0c4a6e; }
  .mbt-lookup .mbt-lookup-pinyin { color: #475569; margin-top: 2px; font-weight: 500; }
  .mbt-lookup .mbt-lookup-options { display: flex; flex-wrap: wrap; gap: 5px; margin: 8px 0; }
  .mbt-lookup .mbt-lookup-notice {
    margin-top: 6px;
    padding: 6px 8px;
    border-radius: 6px;
    background: #fef3c7;
    color: #92400e;
    border: 1px solid #fcd34d;
    font-size: 12px;
  }
  .mbt-lookup .mbt-lookup-notice[hidden] { display: none; }
  .mbt-lookup .mbt-lookup-result { margin-top: 6px; overflow-wrap: anywhere; }
  .mbt-lookup .mbt-lookup-hanviet {
    margin-top: 6px;
    padding: 5px 8px;
    border-radius: 6px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
  }
  .mbt-lookup .mbt-lookup-hanviet-value { font-weight: 600; }
  .mbt-lookup :is(ul, ol) { margin: 4px 0 0; padding-inline-start: 22px; }
  .mbt-lookup li { margin-block: 3px; }
  .mbt-lookup :is(h3, h4) { margin: 9px 0 0; }
  .mbt-lookup h3 { font-size: 13px; color: #475569; }
  .mbt-lookup h4 { font-size: 15px; color: #075985; }
  .mbt-lookup .mbt-lookup-example { display: block; color: #475569; }
  .mbt-lookup .mbt-lookup-example-py { display: block; color: #0369a1; font-size: 12px; }
  .mbt-lookup .mbt-lookup-unavailable { color: #64748b; font-style: italic; font-size: 12px; margin-top: 3px; }
  .mbt-lookup .mbt-lookup-syn-group { margin-top: 4px; font-size: 12.5px; }
  .mbt-lookup .mbt-lookup-tag {
    color: #334155;
    background: #e2e8f0;
    border-radius: 4px;
    padding-inline: 4px;
    font: 11px/1.5 system-ui, sans-serif;
  }
  .mbt-lookup .mbt-lookup-translate { margin-top: 5px; }
  .mbt-lookup .mbt-lookup-context {
    background: #e0f2fe;
    border-radius: 6px;
    padding: 6px 8px;
    margin-block: 6px;
  }
  .mbt-lookup :is(footer, summary) { margin-top: 6px; color: #475569; font-size: 12px; }
  .mbt-lookup :is(summary, a) { cursor: pointer; color: #075985; }
  .mbt-lookup .mbt-lookup-footer-actions {
    display: flex;
    justify-content: flex-end;
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid #e2e8f0;
  }
  .mbt-lookup .mbt-lookup-details { font-size: 12px; padding: 4px 10px; }
  @media (prefers-color-scheme: dark) {
    .mbt-lookup {
      background: #0f172a;
      color: #f1f5f9;
      border-color: #334155;
      box-shadow: 0 10px 30px #02061799;
    }
    .mbt-lookup button {
      color: #f1f5f9;
      background: #1e293b;
      border-color: #475569;
    }
    .mbt-lookup button:hover { background: #334155; }
    .mbt-lookup button[aria-pressed="true"] {
      border-color: #38bdf8;
      background: #0c4a6e;
      color: #e0f2fe;
    }
    .mbt-lookup .mbt-lookup-pinyin,
    .mbt-lookup h3,
    .mbt-lookup .mbt-lookup-example,
    .mbt-lookup .mbt-lookup-unavailable,
    .mbt-lookup :is(footer, summary) { color: #cbd5e1; }
    .mbt-lookup .mbt-lookup-example-py { color: #38bdf8; }
    .mbt-lookup h4,
    .mbt-lookup :is(summary, a) { color: #38bdf8; }
    .mbt-lookup .mbt-lookup-tag {
      background: #334155;
      color: #e2e8f0;
    }
    .mbt-lookup .mbt-lookup-hanviet {
      background: #1e293b;
      border-color: #334155;
    }
    .mbt-lookup .mbt-lookup-context {
      background: #0c4a6e;
      color: #e0f2fe;
    }
    .mbt-lookup .mbt-lookup-notice {
      background: #451a03;
      color: #fde68a;
      border-color: #b45309;
    }
    .mbt-lookup .mbt-lookup-footer-actions { border-top-color: #334155; }
  }
`;

function appendSenses(
  list: HTMLOListElement,
  senses: DictionarySense[],
  showExamples: boolean
): void {
  const document = list.ownerDocument;
  for (const sense of senses) {
    const item = document.createElement('li');
    if (sense.pos) {
      const tag = document.createElement('span');
      tag.className = 'mbt-lookup-tag';
      tag.textContent = sense.pos;
      item.append(tag, ' ');
    }
    item.append(sense.meaning);
    if (showExamples && sense.example) {
      const example = document.createElement('small');
      example.className = 'mbt-lookup-example';
      example.textContent = sense.example.join(' — ');
      item.append(example);
    }
    list.append(item);
  }
}

function disclosure(parent: HTMLElement, label: string): HTMLDetailsElement {
  const details = parent.ownerDocument.createElement('details');
  const summary = parent.ownerDocument.createElement('summary');
  summary.textContent = label;
  details.append(summary);
  parent.append(details);
  return details;
}

function appendReading(
  parent: HTMLElement,
  reading: DictionaryReading,
  en: boolean,
  targetLang: string,
  translate: (pinyin: string) => Promise<string[]>
): void {
  const document = parent.ownerDocument;
  const uiLocale = en ? 'en' : 'vi';
  const isEnglishTarget = targetLang.startsWith('en');
  const isVietnameseTarget = targetLang.startsWith('vi');
  const targetLabel = getTargetLanguageLabel(targetLang, uiLocale);
  const targetLabelVi = targetLabel.replace(/^Tiếng/, 'tiếng');

  const title = document.createElement('h4');
  title.textContent = reading.pinyin;
  if (reading.source === 'cedict') {
    const tag = document.createElement('span');
    tag.className = 'mbt-lookup-tag';
    tag.textContent = en ? 'English definitions' : 'Nghĩa tiếng Anh';
    title.append(' ', tag);
  } else if (reading.source === 'machine') {
    const tag = document.createElement('span');
    tag.className = 'mbt-lookup-tag';
    tag.textContent = formatMachineReadingBadge(targetLang, uiLocale);
    title.append(' ', tag);
  }

  const list = document.createElement('ol');
  appendSenses(list, reading.senses.slice(0, 2), isVietnameseTarget);
  parent.append(title, list);
  if (reading.source === 'cedict' && !isEnglishTarget) {
    const translateButton = document.createElement('button');
    translateButton.type = 'button';
    translateButton.className = 'mbt-lookup-translate';
    translateButton.textContent = en
      ? `Translate meanings to ${targetLabel}`
      : `Dịch các nghĩa sang ${targetLabelVi}`;
    translateButton.addEventListener('click', async () => {
      translateButton.disabled = true;
      translateButton.textContent = en ? 'Translating…' : 'Đang dịch…';
      try {
        const meanings = await translate(reading.pinyin);
        const label = document.createElement('b');
        label.textContent = en
          ? `${targetLabel} · machine translation`
          : `Nghĩa ${targetLabelVi} · dịch máy`;
        const translated = document.createElement('ol');
        appendSenses(translated, meanings.map((meaning) => ({ meaning })), false);
        translateButton.replaceWith(label, translated);
      } catch {
        translateButton.textContent = en ? 'Try translating again' : 'Thử dịch lại';
        translateButton.disabled = false;
      }
    });
    parent.append(translateButton);
  }
  if (reading.senses.length > 2) {
    const extra = disclosure(parent, en ? 'More meanings' : 'Xem thêm nghĩa');
    const rest = document.createElement('ol');
    rest.start = 3;
    appendSenses(rest, reading.senses.slice(2), isVietnameseTarget);
    extra.append(rest);
  }
  if (!isEnglishTarget && reading.english?.length) {
    const extra = disclosure(parent, en ? 'English reference' : 'Đối chiếu nghĩa tiếng Anh');
    const english = document.createElement('ol');
    appendSenses(english, reading.english.map((meaning) => ({ meaning })), false);
    extra.append(english);
  }
}

function appendSource(parent: HTMLElement, label: string, href: string): void {
  const link = parent.ownerDocument.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = label;
  parent.append(link);
}

export function renderDictionaryEntry(
  parent: HTMLElement,
  entry: DictionaryEntry,
  context: DictionaryContext,
  en: boolean,
  translate: (pinyin: string) => Promise<string[]>,
  targetLang?: string
): void {
  const document = parent.ownerDocument;
  const uiLocale = en ? 'en' : 'vi';
  const activeTargetLang = (targetLang ?? uiLocale).trim() || uiLocale;
  const isEnglishTarget = activeTargetLang.startsWith('en');
  const isVietnameseTarget = activeTargetLang.startsWith('vi');
  const resolvedEntry = localizeEntryForDisplay(entry, activeTargetLang);
  parent.replaceChildren();

  const contextual = resolvedEntry.word === '行' && /(?:這樣|这样)$/.test(context.before) && /^[吗嗎]/.test(context.after);
  const preferred = contextual ? 'xíng' : context.pinyin.trim();
  const readings = sortDictionaryReadings(resolvedEntry.readings, preferred, {
    preferCurated: !isEnglishTarget
  });
  for (const reading of readings.slice(0, 2)) {
    appendReading(parent, reading, en, activeTargetLang, translate);
  }
  if (readings.length > 2) {
    const extra = disclosure(parent, en ? 'More pronunciations' : 'Xem thêm cách đọc');
    for (const reading of readings.slice(2)) {
      appendReading(extra, reading, en, activeTargetLang, translate);
    }
  }

  const trad = (resolvedEntry.traditional || resolvedEntry.word).trim();
  const simp = (resolvedEntry.simplified || resolvedEntry.word).trim();
  const variant = document.createElement('small');
  variant.className = 'mbt-lookup-variants mbt-lookup-example';
  if (trad !== simp) {
    variant.textContent = en
      ? `Traditional: ${trad} · Simplified: ${simp}`
      : `Phồn thể: ${trad} · Giản thể: ${simp}`;
  } else {
    variant.textContent = en ? `Trad / Simp: ${trad}` : `Phồn / Giản: ${trad}`;
  }

  if (resolvedEntry.hanViet?.reading) {
    const hvRow = document.createElement('div');
    hvRow.className = 'mbt-lookup-hanviet';
    const hvLabel = document.createElement('span');
    hvLabel.className = 'mbt-lookup-tag';
    hvLabel.textContent = formatHanVietLabel(resolvedEntry.hanViet.source, uiLocale);
    const hvValue = document.createElement('span');
    hvValue.className = 'mbt-lookup-hanviet-value';
    hvValue.textContent = resolvedEntry.hanViet.reading;
    hvRow.append(hvLabel, ' ', hvValue);
    parent.append(hvRow);
  }

  parent.append(variant);

  if (contextual) {
    const card = document.createElement('div');
    card.className = 'mbt-lookup-context';
    const label = document.createElement('b');
    label.textContent = en ? 'In this phrase' : 'Trong câu này';
    const example = document.createElement('div');
    const phrase = context.before.slice(-2) + '行' + context.after[0];
    example.textContent = en
      ? `${phrase}？ — xíng · OK, all right`
      : `${phrase}？ — xíng · được, ổn`;
    card.append(label, example);
    parent.append(card);
  }

  const lexicalDetails = disclosure(
    parent,
    isVietnameseTarget
      ? en
        ? 'Examples & Synonyms'
        : 'Ví dụ & Từ đồng nghĩa'
      : en
        ? 'Synonyms'
        : 'Từ đồng nghĩa'
  );
  lexicalDetails.className = 'mbt-lookup-lexical-details';

  if (isVietnameseTarget) {
    const exHeading = document.createElement('h3');
    exHeading.textContent = en ? 'Attested examples' : 'Ví dụ kiểm chứng';
    lexicalDetails.append(exHeading);
    if (resolvedEntry.examples?.length) {
      const exList = document.createElement('ul');
      for (const ex of resolvedEntry.examples) {
        const li = document.createElement('li');
        const srcTag = document.createElement('span');
        srcTag.className = 'mbt-lookup-tag';
        srcTag.textContent = exampleSourceLabel(ex.source, en);
        li.append(srcTag, ' ', ex.chinese);
        if (ex.pinyin?.trim()) {
          const py = document.createElement('small');
          py.className = 'mbt-lookup-example-py';
          py.textContent = ex.pinyin.trim();
          li.append(py);
        }
        const vi = document.createElement('small');
        vi.className = 'mbt-lookup-example';
        vi.textContent = ex.vietnamese;
        li.append(vi);
        exList.append(li);
      }
      lexicalDetails.append(exList);
    } else {
      const exEmpty = document.createElement('div');
      exEmpty.className = 'mbt-lookup-unavailable';
      exEmpty.textContent = en ? 'No attested examples available.' : 'Chưa có câu ví dụ kiểm chứng.';
      lexicalDetails.append(exEmpty);
    }
  }

  const synHeading = document.createElement('h3');
  synHeading.textContent = en ? 'Sense-linked synonyms' : 'Từ đồng nghĩa theo nghĩa';
  if (resolvedEntry.synonyms?.length) {
    const cowTag = document.createElement('span');
    cowTag.className = 'mbt-lookup-tag';
    cowTag.textContent = 'Chinese Open Wordnet';
    synHeading.append(' ', cowTag);
  }
  lexicalDetails.append(synHeading);
  if (resolvedEntry.synonyms?.length) {
    for (const group of resolvedEntry.synonyms) {
      const groupRow = document.createElement('div');
      groupRow.className = 'mbt-lookup-syn-group';
      const posText = synsetPosLabel(group.pos, en);
      if (posText) {
        const posTag = document.createElement('span');
        posTag.className = 'mbt-lookup-tag';
        posTag.textContent = posText;
        groupRow.append(posTag, ' ');
      }
      groupRow.append(group.words.map((w) => w.word).join(' · '));
      lexicalDetails.append(groupRow);
    }
  } else {
    const synEmpty = document.createElement('div');
    synEmpty.className = 'mbt-lookup-unavailable';
    synEmpty.textContent = en ? 'No sense-linked synonyms available.' : 'Chưa có từ đồng nghĩa theo nghĩa.';
    lexicalDetails.append(synEmpty);
  }

  const sources = document.createElement('footer');
  sources.append(en ? 'Sources · ' : 'Nguồn · ');
  appendSource(sources, 'CC-CEDICT', 'https://www.mdbg.net/chinese/dictionary?wdqb=' + encodeURIComponent(resolvedEntry.word));
  if (resolvedEntry.readings.some((reading) => reading.source === 'cvdict' || reading.senses.some((s) => s.source === 'cvdict'))) {
    sources.append(' · ');
    appendSource(sources, 'CVDICT', 'https://github.com/ph0ngp/CVDICT');
  }
  if (resolvedEntry.readings.some((reading) => reading.source === 'wiktionary')) {
    sources.append(' · ');
    appendSource(sources, 'Wiktionary', 'https://vi.wiktionary.org/wiki/' + encodeURIComponent(resolvedEntry.traditional));
  }
  if (isVietnameseTarget && resolvedEntry.examples?.some((ex) => ex.source === 'tatoeba')) {
    sources.append(' · ');
    appendSource(
      sources,
      'Tatoeba',
      'https://tatoeba.org/en/sentences/search?from=cmn&to=vie&query=' + encodeURIComponent(resolvedEntry.word)
    );
  }
  if (resolvedEntry.synonyms?.some((syn) => syn.source === 'cow')) {
    sources.append(' · ');
    appendSource(sources, 'Chinese Open Wordnet', 'https://bond-lab.github.io/cow/');
  }
  lexicalDetails.append(sources);
}

export interface LookupPopupHooks {
  client?: LearningRuntimeClient;
  isEventInsideTarget?: (event: Event) => boolean;
  getAnchorRect?: () => RectSnapshot | null;
  onClosed?: (restoreFocus: boolean) => void;
  onMouseLeavePopup?: () => void;
  onMouseEnterPopup?: () => void;
}

export class LookupPopup {
  readonly element: HTMLElement;
  readonly optionsContainer: HTMLElement;
  readonly closeButton: HTMLButtonElement;
  readonly speakButton: HTMLButtonElement;
  readonly saveVocabButton: HTMLButtonElement;
  readonly pinButton: HTMLButtonElement;
  readonly detailsButton: HTMLButtonElement;

  private readonly style: HTMLStyleElement;
  private readonly headword: HTMLElement;
  private readonly pinyinEl: HTMLElement;
  private readonly noticeEl: HTMLElement;
  private readonly resultEl: HTMLElement;
  private readonly resizeObserver: ResizeObserver;
  private readonly client: LearningRuntimeClient;
  private readonly win: Window;
  private readonly doc: Document;
  private readonly listeners = new AbortController();
  private readonly internalEvents = new WeakSet<Event>();

  private openState = false;
  private pinnedState = false;
  private hoveringState = false;
  private requestSeq = 0;
  private currentWord = '';
  private currentPinyin = '';
  private currentContextSentence = '';
  private currentMeaningText = '';
  private currentEntry?: DictionaryEntry;
  private savedItemId?: string;
  private lastRect: RectSnapshot | null = null;

  constructor(
    mount: HTMLElement | ShadowRoot,
    private readonly getSettings: () => WebLearningPublicSettings,
    private readonly callbacks: LookupPopupCallbacks = {},
    private readonly hooks: LookupPopupHooks = {}
  ) {
    this.doc = mount.ownerDocument;
    this.win = this.doc.defaultView!;
    this.client = this.hooks.client ?? defaultLearningRuntimeClient;
    this.style = this.doc.createElement('style');
    this.style.textContent = POPUP_STYLES;

    this.element = this.doc.createElement('section');
    this.element.className = 'mbt-lookup';
    this.element.hidden = true;
    this.element.setAttribute('role', 'region');

    const header = this.doc.createElement('header');
    this.headword = this.doc.createElement('strong');

    const toolbar = this.doc.createElement('div');
    toolbar.className = 'mbt-lookup-toolbar';

    this.speakButton = this.doc.createElement('button');
    this.speakButton.type = 'button';
    this.speakButton.className = 'mbt-lookup-speak';
    this.speakButton.textContent = '🔊';
    this.speakButton.addEventListener('click', () => this.handleSpeak());

    this.saveVocabButton = this.doc.createElement('button');
    this.saveVocabButton.type = 'button';
    this.saveVocabButton.className = 'mbt-lookup-save-vocab';
    this.saveVocabButton.textContent = '☆';
    this.saveVocabButton.setAttribute('aria-pressed', 'false');
    this.saveVocabButton.addEventListener('click', () => void this.handleSaveVocabulary());

    this.pinButton = this.doc.createElement('button');
    this.pinButton.type = 'button';
    this.pinButton.className = 'mbt-lookup-pin';
    this.pinButton.textContent = '📌';
    this.pinButton.setAttribute('aria-pressed', 'false');
    this.pinButton.addEventListener('click', () => this.setPinned(!this.pinnedState));

    this.closeButton = this.doc.createElement('button');
    this.closeButton.type = 'button';
    this.closeButton.className = 'mbt-lookup-close';
    this.closeButton.textContent = '×';
    this.closeButton.addEventListener('click', () => this.close(true));

    toolbar.append(this.speakButton, this.pinButton, this.closeButton);
    header.append(this.headword, toolbar);

    this.pinyinEl = this.doc.createElement('div');
    this.pinyinEl.className = 'mbt-lookup-pinyin';
    this.optionsContainer = this.doc.createElement('div');
    this.optionsContainer.className = 'mbt-lookup-options';
    this.noticeEl = this.doc.createElement('div');
    this.noticeEl.className = 'mbt-lookup-notice';
    this.noticeEl.setAttribute('role', 'status');
    this.noticeEl.hidden = true;
    this.resultEl = this.doc.createElement('div');
    this.resultEl.className = 'mbt-lookup-result';
    this.resultEl.setAttribute('role', 'status');

    const footerActions = this.doc.createElement('div');
    footerActions.className = 'mbt-lookup-footer-actions';
    this.detailsButton = this.doc.createElement('button');
    this.detailsButton.type = 'button';
    this.detailsButton.className = 'mbt-lookup-details';
    this.detailsButton.addEventListener('click', () => void this.handleOpenDetails());
    footerActions.append(this.saveVocabButton, this.detailsButton);

    this.element.append(
      header,
      this.pinyinEl,
      this.optionsContainer,
      this.noticeEl,
      this.resultEl,
      footerActions
    );
    mount.append(this.style, this.element);

    this.resizeObserver = new ResizeObserver(() => this.reposition());
    this.resizeObserver.observe(this.element);

    const signal = this.listeners.signal;
    const markInternal = (event: Event) => {
      this.internalEvents.add(event);
    };
    this.element.addEventListener('pointerdown', markInternal, { capture: true, signal });
    this.element.addEventListener('click', markInternal, { capture: true, signal });
    this.element.addEventListener(
      'mouseenter',
      () => {
        this.hoveringState = true;
        this.hooks.onMouseEnterPopup?.();
      },
      { signal }
    );
    this.element.addEventListener(
      'mouseleave',
      () => {
        this.hoveringState = false;
        this.hooks.onMouseLeavePopup?.();
      },
      { signal }
    );
    this.element.addEventListener('keydown', this.onKeyDown, { signal });

    this.win.addEventListener('resize', () => this.reposition(), { signal });
    this.win.addEventListener('scroll', () => this.reposition(), { signal, passive: true });
    this.doc.addEventListener(
      'scroll',
      (event) => {
        if (event.target === this.element) return;
        this.reposition();
      },
      { capture: true, passive: true, signal }
    );
    this.win.visualViewport?.addEventListener('resize', () => this.reposition(), { signal });
    this.win.visualViewport?.addEventListener('scroll', () => this.reposition(), { signal });
    this.win.addEventListener('pointerdown', this.onOutsidePointerOrClick, { signal });
    this.win.addEventListener('click', this.onOutsidePointerOrClick, { signal });
    this.win.addEventListener('keydown', this.onKeyDown, { signal });
  }

  isOpen(): boolean {
    return this.openState;
  }

  isPinned(): boolean {
    return this.pinnedState;
  }

  isHovering(): boolean {
    return this.hoveringState;
  }

  nextRequestId(): number {
    this.requestSeq += 1;
    return this.requestSeq;
  }

  isCurrentRequest(requestId: number): boolean {
    return this.openState && requestId === this.requestSeq;
  }

  setPinned(pinned: boolean): void {
    this.pinnedState = pinned;
    this.pinButton.setAttribute('aria-pressed', String(pinned));
    const en = this.getSettings().uiLocale === 'en';
    const label = pinned
      ? en
        ? 'Unpin popup'
        : 'Bỏ ghim thẻ'
      : en
        ? 'Pin popup'
        : 'Ghim thẻ';
    this.pinButton.setAttribute('aria-label', label);
    this.pinButton.title = label;
  }

  setNotice(message: string): void {
    const clean = message.trim();
    if (!clean) {
      this.clearNotice();
      return;
    }
    this.noticeEl.textContent = clean;
    this.noticeEl.hidden = false;
    this.reposition();
  }

  clearNotice(): void {
    this.noticeEl.textContent = '';
    this.noticeEl.hidden = true;
  }

  private syncLabels(): void {
    const en = this.getSettings().uiLocale === 'en';
    this.element.setAttribute('aria-label', en ? 'Chinese word lookup' : 'Tra nghĩa tiếng Trung');

    const speakLabel = en ? 'Pronounce' : 'Phát âm';
    this.speakButton.setAttribute('aria-label', speakLabel);
    this.speakButton.title = speakLabel;

    const saveLabel = en ? 'Save to Vocabulary' : 'Lưu vào từ vựng';
    this.saveVocabButton.setAttribute('aria-label', saveLabel);
    this.saveVocabButton.title = saveLabel;

    this.setPinned(this.pinnedState);

    const closeLabel = en ? 'Close' : 'Đóng';
    this.closeButton.setAttribute('aria-label', closeLabel);
    this.closeButton.title = closeLabel;

    this.detailsButton.textContent = en ? 'Open Details in Side Panel' : 'Mở chi tiết trong Side Panel';
  }

  private setVocabularySavedState(saved: boolean): void {
    const en = this.getSettings().uiLocale === 'en';
    const label = saved
      ? en
        ? 'Remove from Vocabulary'
        : 'Bỏ khỏi sổ từ vựng'
      : en
        ? 'Save to Vocabulary'
        : 'Lưu vào từ vựng';
    this.saveVocabButton.setAttribute('aria-pressed', String(saved));
    this.saveVocabButton.textContent = saved ? '★' : '☆';
    this.saveVocabButton.setAttribute('aria-label', label);
    this.saveVocabButton.title = label;
  }

  openShell(rect: RectSnapshot, pinned = false): void {
    this.openState = true;
    this.lastRect = snapshotRect(rect);
    this.savedItemId = undefined;
    this.setPinned(pinned);
    this.setVocabularySavedState(false);
    this.clearNotice();
    this.syncLabels();
    this.optionsContainer.replaceChildren();
    this.element.hidden = false;
  }

  setHeadword(word: string, pinyin: string, contextSentence = ''): void {
    this.currentWord = word;
    this.currentPinyin = pinyin;
    this.currentContextSentence = contextSentence;
    this.currentEntry = undefined;
    this.currentMeaningText = '';
    this.savedItemId = undefined;
    this.headword.textContent = word;
    this.pinyinEl.textContent = pinyin;
  }

  showLoading(en: boolean): void {
    this.clearNotice();
    this.savedItemId = undefined;
    this.setVocabularySavedState(false);
    this.resultEl.textContent = en ? 'Looking up…' : 'Đang tra nghĩa…';
    this.reposition();
  }

  showDictionaryEntry(
    entry: DictionaryEntry,
    context: DictionaryContext,
    en: boolean,
    translate: (pinyin: string) => Promise<string[]>
  ): void {
    const targetLang = this.getSettings().targetLang || 'vi';
    const resolvedEntry = localizeEntryForDisplay(entry, targetLang);
    this.currentEntry = resolvedEntry;
    this.currentWord = resolvedEntry.word;
    const preferred = context.pinyin.trim();
    const sorted = sortDictionaryReadings(resolvedEntry.readings, preferred, {
      preferCurated: false
    });
    const pinyins = [...new Set(sorted.map((r) => r.pinyin).filter(Boolean))];
    this.currentPinyin = pinyins[0] || preferred;
    this.pinyinEl.textContent = pinyins.length ? pinyins.join(' · ') : preferred;
    const firstMeaning = sorted[0]?.senses[0]?.meaning ?? '';
    this.currentMeaningText = firstMeaning;

    renderDictionaryEntry(this.resultEl, resolvedEntry, context, en, translate, targetLang);
    this.showKnownWords(resolvedEntry.simplified || resolvedEntry.word, en);
    void this.syncVocabularySavedState();
    this.reposition();
  }

  showMachineMeaning(
    meaning: { meaning: string; details?: string[] },
    count: number,
    en: boolean
  ): void {
    this.currentEntry = undefined;
    this.currentMeaningText = meaning.meaning;
    const label = this.doc.createElement('h3');
    label.textContent = en
      ? count > 1
        ? 'Phrase translation'
        : 'Machine translation'
      : count > 1
        ? 'Bản dịch cụm'
        : 'Bản dịch máy';
    this.resultEl.replaceChildren(label, this.doc.createTextNode(meaning.meaning));
    if (meaning.details?.length) {
      const list = this.doc.createElement('ul');
      for (const detail of meaning.details) {
        const item = this.doc.createElement('li');
        item.textContent = detail;
        list.append(item);
      }
      this.resultEl.append(list);
    }
    void this.syncVocabularySavedState();
    this.reposition();
  }

  showError(en: boolean): void {
    this.resultEl.textContent = en
      ? 'Meaning unavailable. Try again.'
      : 'Chưa tra được nghĩa. Hãy thử lại.';
    this.reposition();
  }

  private showKnownWords(key: string, en: boolean): void {
    if (!this.client.isAvailable()) return;
    // Bind asynchronous updates to this entry's container, even if the pointer moves.
    const controls = this.doc.createElement('div');
    const list = this.doc.createElement('details');
    const summary = this.doc.createElement('summary');
    list.append(summary);
    this.resultEl.append(controls, list);

    const action = (label: string, word: string, known: boolean, undo = false) => {
      const button = this.doc.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.onclick = () => void refresh(word, known, undo);
      return button;
    };

    const refresh = async (word?: string, known = false, undo = false) => {
      controls.replaceChildren();
      list.ontoggle = null;
      list.replaceChildren(summary);
      try {
        const words = word
          ? await this.client.setKnownWord(word, known)
          : await this.client.listKnownWords();
        const marked = words.includes(key);
        const mark = en ? 'Mark as known' : 'Đánh dấu đã biết';
        const unmark = en ? 'Unmark known' : 'Bỏ đánh dấu đã biết';
        controls.append(action(marked ? unmark : mark, key, !marked));
        if (word && !undo) controls.append(action(en ? 'Undo' : 'Hoàn tác', word, !known, true));
        summary.textContent = (en ? 'Known Words' : 'Từ đã biết') + ' (' + words.length + ')';
        // Avoid building a large list on every hover.
        const populate = () => {
          if (!list.open) return;
          list.ontoggle = null;
          for (const item of words) {
            list.append(action((en ? 'Remove ' : 'Bỏ ') + item, item, false));
          }
        };
        list.ontoggle = populate;
        populate();
        this.reposition();
      } catch {
        list.hidden = true;
        if (word) controls.textContent = en ? 'Could not update known words.' : 'Không thể cập nhật từ đã biết.';
      }
    };
    void refresh();
  }

  private async syncVocabularySavedState(): Promise<void> {
    if (!this.currentWord) return;
    const wordSnapshot = this.currentWord;
    const pinyinSnapshot = this.currentPinyin;
    const meaningSnapshot = this.currentMeaningText;
    try {
      if (this.callbacks.isVocabularySaved) {
        const saved = await this.callbacks.isVocabularySaved(wordSnapshot, pinyinSnapshot);
        if (this.openState && this.currentWord === wordSnapshot) {
          this.setVocabularySavedState(Boolean(saved));
        }
        return;
      }
      if (this.client.isAvailable()) {
        const res = await this.client
          .checkVocabulary({
            word: wordSnapshot,
            ...(this.currentEntry?.traditional ? { traditional: this.currentEntry.traditional } : {}),
            ...(this.currentEntry?.simplified ? { simplified: this.currentEntry.simplified } : {}),
            pinyin: pinyinSnapshot,
            meaning: meaningSnapshot
          })
          .catch(() => null);
        if (this.openState && this.currentWord === wordSnapshot && res) {
          this.savedItemId = res.saved ? res.item?.id : undefined;
          this.setVocabularySavedState(res.saved);
        }
      }
    } catch {
      // Ignore Vocabulary Item check errors so popup remains responsive
    }
  }

  private getSpeechText(settings: SpeechSettings): string {
    if (this.currentEntry) {
      return settings.speechLang === 'zh-CN'
        ? this.currentEntry.simplified || this.currentWord
        : this.currentEntry.traditional || this.currentWord;
    }
    return this.currentWord;
  }

  private handleSpeak(): void {
    const settings = this.getSettings();
    const text = this.getSpeechText(settings);
    const speakFn =
      this.callbacks.speak ??
      ((targetText, targetSettings) =>
        speakChineseText(targetText, targetSettings, {
          win: this.win,
          onErrorWarning: (warning) => {
            if (this.openState) this.setNotice(warning);
          }
        }));

    const res = speakFn(text, settings);
    if (res.warning) {
      this.setNotice(res.warning);
    } else {
      this.clearNotice();
    }
  }

  private async handleSaveVocabulary(): Promise<void> {
    const settings = this.getSettings();
    const en = settings.uiLocale === 'en';
    const captureSourceUrl = Boolean(settings.vocabCaptureSourceUrl);
    const sourceUrl = captureSourceUrl
      ? sanitizeVocabularySourceUrl(this.callbacks.getSourceUrl?.() ?? this.win.location?.href)
      : undefined;

    const payload: LookupVocabularyPayload = {
      word: this.currentWord,
      ...(this.currentEntry?.traditional ? { traditional: this.currentEntry.traditional } : {}),
      ...(this.currentEntry?.simplified ? { simplified: this.currentEntry.simplified } : {}),
      pinyin: this.currentPinyin,
      meaning: this.currentMeaningText,
      ...(this.currentEntry?.hanViet?.reading ? { hanViet: this.currentEntry.hanViet.reading } : {}),
      ...(this.currentContextSentence ? { contextSentence: this.currentContextSentence } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(this.currentEntry ? { entry: this.currentEntry } : {})
    };

    const EventCtor =
      (this.win as unknown as { CustomEvent?: typeof CustomEvent }).CustomEvent ?? CustomEvent;
    this.element.dispatchEvent(
      new EventCtor('mbt:lookup-save-vocab', {
        detail: payload,
        bubbles: true,
        composed: true
      })
    );

    if (this.callbacks.onSaveVocabulary) {
      try {
        const result = await this.callbacks.onSaveVocabulary(payload);
        const nextSaved =
          typeof result === 'boolean'
            ? result
            : this.saveVocabButton.getAttribute('aria-pressed') !== 'true';
        this.setVocabularySavedState(nextSaved);
        this.clearNotice();
      } catch {
        this.setNotice(
          en ? 'Could not save Vocabulary Item right now.' : 'Không thể lưu từ vựng lúc này.'
        );
      }
      return;
    }

    if (this.client.isAvailable()) {
      const currentlySaved = this.saveVocabButton.getAttribute('aria-pressed') === 'true';
      try {
        if (currentlySaved) {
          await this.client.removeVocabulary({
            ...(this.savedItemId ? { id: this.savedItemId } : {}),
            word: payload.word,
            ...(payload.traditional ? { traditional: payload.traditional } : {}),
            ...(payload.simplified ? { simplified: payload.simplified } : {}),
            pinyin: payload.pinyin,
            meaning: payload.meaning
          });
          this.savedItemId = undefined;
          this.setVocabularySavedState(false);
          this.clearNotice();
        } else {
          const res = await this.client.saveVocabulary({
            word: payload.word,
            ...(payload.traditional ? { traditional: payload.traditional } : {}),
            ...(payload.simplified ? { simplified: payload.simplified } : {}),
            pinyin: payload.pinyin,
            ...(payload.hanViet ? { hanViet: payload.hanViet } : {}),
            meaning: payload.meaning,
            ...(payload.contextSentence ? { contextSentence: payload.contextSentence } : {}),
            ...(payload.sourceUrl ? { sourceUrl: payload.sourceUrl } : {})
          });
          this.savedItemId = res.item?.id;
          this.setVocabularySavedState(true);
          this.clearNotice();
        }
      } catch {
        this.setNotice(
          en ? 'Could not save Vocabulary Item right now.' : 'Không thể lưu từ vựng lúc này.'
        );
      }
      return;
    }

    this.setNotice(
      en
        ? 'Vocabulary saving requires the extension context.'
        : 'Lưu từ vựng chỉ hỗ trợ trong tiện ích mở rộng.'
    );
  }

  private async handleOpenDetails(): Promise<void> {
    const details: LookupDetailsPayload = {
      word: this.currentWord,
      ...(this.currentPinyin ? { pinyin: this.currentPinyin } : {}),
      ...(this.currentContextSentence ? { contextSentence: this.currentContextSentence } : {}),
      ...(this.currentEntry ? { entry: this.currentEntry } : {})
    };

    if (this.callbacks.onOpenDetails) {
      await this.callbacks.onOpenDetails(details);
      return;
    }

    const EventCtor =
      (this.win as unknown as { CustomEvent?: typeof CustomEvent }).CustomEvent ?? CustomEvent;
    this.element.dispatchEvent(
      new EventCtor('mbt:open-dictionary-details', {
        detail: details,
        bubbles: true,
        composed: true
      })
    );

    if (this.client.isAvailable()) {
      await this.client.openDictionaryDetails({
        word: details.word,
        ...(details.pinyin ? { pinyin: details.pinyin } : {}),
        ...(details.contextSentence ? { contextSentence: details.contextSentence } : {})
      });
    }
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.openState && !this.pinnedState) {
      event.stopPropagation();
      this.close(true);
    }
  };

  private readonly onOutsidePointerOrClick = (event: Event): void => {
    if (!this.openState || this.pinnedState) return;
    if (this.internalEvents.has(event) || this.hooks.isEventInsideTarget?.(event)) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.includes(this.element)) return;
    this.close(false);
  };

  reposition(explicitRect?: RectSnapshot): void {
    if (!this.openState) return;
    const rect = explicitRect ?? this.hooks.getAnchorRect?.() ?? this.lastRect;
    if (!rect) return;
    this.lastRect = snapshotRect(rect);
    const bounds = getViewportBounds(this.win, this.doc);
    const pos = clampPopupPosition(
      rect,
      this.element.offsetWidth,
      this.element.offsetHeight,
      bounds
    );
    this.element.style.left = `${pos.left}px`;
    this.element.style.top = `${pos.top}px`;
  }

  close(restoreFocus = false): void {
    if (!this.openState) return;
    this.requestSeq += 1;
    this.openState = false;
    this.hoveringState = false;
    this.setPinned(false);
    this.clearNotice();
    this.lastRect = null;
    this.currentWord = '';
    this.currentPinyin = '';
    this.currentContextSentence = '';
    this.currentMeaningText = '';
    this.currentEntry = undefined;
    this.savedItemId = undefined;
    this.element.hidden = true;
    this.hooks.onClosed?.(restoreFocus);
  }

  dispose(): void {
    this.close(false);
    this.listeners.abort();
    this.resizeObserver.disconnect();
    this.element.remove();
    this.style.remove();
  }
}
