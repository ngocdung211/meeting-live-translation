import {
  type CharacterEntry,
  type DictionaryEntry,
  type DictionaryExample,
  type DictionaryReading,
  type DictionarySynonymGroup,
  formatHanVietLabel,
  formatMachineReadingBadge,
  getDictionaryTargetLabels,
  localizeEntryForDisplay,
  sortDictionaryReadings
} from '../shared/dictionary-types';
import { exampleSourceLabel, synsetPosLabel } from '../shared/dictionary-popup';
import { defaultLearningRuntimeClient } from '../shared/learning-runtime-client';
import { speakWithNotice } from '../shared/speech';
import { setPendingDictionaryDetails } from '../shared/storage';
import { TARGET_LANGUAGES, type ExtensionSettings, type RuntimeMessage } from '../shared/types';
import { languageLabel, usesTraditionalChinese } from './i18n';
import type { SidePanelTab, WorkspaceStore } from './workspace-store';

export interface DictionaryDetailsViewData {
  query: string;
  entry?: DictionaryEntry;
  characters: CharacterEntry[];
  suggestions?: string[];
  preferredPinyin?: string;
}

export interface DictionaryViewCallbacks {
  getSettings: () => ExtensionSettings;
  onSelectQuery: (query: string) => void;
  onTranslateSenses: (word: string, pinyin: string) => Promise<string[]>;
  noticeEl: HTMLElement | null;
}

function dictionaryLabel(en: boolean, english: string, vietnamese: string, traditional: string): string {
  if (!en) return vietnamese;
  return usesTraditionalChinese('en') ? traditional : english;
}

function unknownSpan(doc: Document, en: boolean): HTMLElement {
  const el = doc.createElement('span');
  el.className = 'dict-unknown';
  el.textContent = dictionaryLabel(en, 'Not available', 'Chưa có dữ liệu', '暫無資料');
  return el;
}

function appendCharRow(
  body: HTMLElement,
  label: string,
  value: string | null,
  en: boolean
): void {
  const doc = body.ownerDocument;
  const row = doc.createElement('div');
  row.className = 'dict-char-row';
  const keyEl = doc.createElement('span');
  keyEl.className = 'dict-char-key';
  keyEl.textContent = label;
  const valEl = doc.createElement('span');
  valEl.className = 'dict-char-val';
  if (value !== null && value.trim().length > 0) {
    valEl.textContent = value;
  } else {
    valEl.appendChild(unknownSpan(doc, en));
  }
  row.append(keyEl, valEl);
  body.appendChild(row);
}

export function speakChineseWord(
  text: string,
  settings: ExtensionSettings,
  noticeEl: HTMLElement | null
): boolean {
  return speakWithNotice(text, settings, (msg) => {
    if (!noticeEl) return;
    const clean = msg.trim();
    noticeEl.textContent = clean;
    noticeEl.classList.toggle('hidden', !clean);
  }).ok;
}

function renderReadingBlock(
  parent: HTMLElement,
  word: string,
  reading: DictionaryReading,
  en: boolean,
  targetLang: string,
  callbacks: DictionaryViewCallbacks
): void {
  const doc = parent.ownerDocument;
  const uiLocale = en ? 'en' : 'vi';
  const isEnglishTarget = targetLang.startsWith('en');
  const isVietnameseTarget = targetLang.startsWith('vi');
  const { targetLabel, targetLabelVi, translateButtonLabel } = getDictionaryTargetLabels(
    targetLang,
    uiLocale
  );

  const zh = usesTraditionalChinese(uiLocale);
  const target = TARGET_LANGUAGES.find(item => item.code === targetLang);
  const targetName = target ? languageLabel(target, uiLocale) : targetLabel;
  const block = doc.createElement('div');
  block.className = 'dict-reading-block';

  const head = doc.createElement('div');
  head.className = 'dict-reading-head';

  const py = doc.createElement('span');
  py.className = 'dict-pinyin';
  py.textContent = reading.pinyin;

  head.append(py);
  if (reading.source === 'machine' || reading.source === 'cedict') {
    const tag = doc.createElement('span');
    tag.className = 'dict-tag';
    tag.textContent =
      reading.source === 'machine'
        ? zh ? `${targetName}（機器翻譯）` : formatMachineReadingBadge(targetLang, uiLocale)
        : dictionaryLabel(en, 'English definitions', 'Nghĩa tiếng Anh', '英文釋義');
    head.append(tag);
  }
  block.append(head);

  const list = doc.createElement('ol');
  list.className = 'dict-sense-list';
  for (const sense of reading.senses) {
    const li = doc.createElement('li');
    if (sense.pos) {
      const posTag = doc.createElement('span');
      posTag.className = 'dict-tag';
      posTag.textContent = sense.pos;
      li.append(posTag, ' ');
    }
    li.append(sense.meaning);
    if (isVietnameseTarget && sense.example) {
      const ex = doc.createElement('span');
      ex.className = 'dict-example';
      ex.textContent = sense.example.join(' — ');
      li.appendChild(ex);
    }
    list.appendChild(li);
  }
  block.appendChild(list);

  if (reading.source === 'cedict' && !isEnglishTarget) {
    const translateBtn = doc.createElement('button');
    translateBtn.type = 'button';
    translateBtn.className = 'btn btn-sm';
    translateBtn.textContent = zh ? `翻譯成${targetName}` : translateButtonLabel;
    translateBtn.addEventListener('click', async () => {
      translateBtn.disabled = true;
      translateBtn.textContent = dictionaryLabel(en, 'Translating…', 'Đang dịch…', '翻譯中…');
      try {
        const translated = await callbacks.onTranslateSenses(word, reading.pinyin);
        const label = doc.createElement('div');
        label.className = 'dict-section-title';
        label.textContent = dictionaryLabel(en, `${targetLabel} (machine translation)`,
          `Nghĩa ${targetLabelVi} (dịch máy)`, `${targetName}（機器翻譯）`);
        const translatedList = doc.createElement('ol');
        translatedList.className = 'dict-sense-list';
        for (const item of translated) {
          const li = doc.createElement('li');
          li.textContent = item;
          translatedList.appendChild(li);
        }
        translateBtn.replaceWith(label, translatedList);
      } catch {
        translateBtn.disabled = false;
        translateBtn.textContent = dictionaryLabel(en, `Retry ${targetLabel} translation`, 'Thử dịch lại', '重新翻譯');
      }
    });
    block.appendChild(translateBtn);
  }

  if (!isEnglishTarget && reading.english?.length) {
    const enDetails = doc.createElement('details');
    enDetails.className = 'dict-sub-details';
    const summary = doc.createElement('summary');
    summary.textContent = dictionaryLabel(en, 'English reference', 'Đối chiếu nghĩa tiếng Anh', '英文原文');
    const enList = doc.createElement('ol');
    enList.className = 'dict-sense-list';
    for (const def of reading.english) {
      const li = doc.createElement('li');
      li.textContent = def;
      enList.appendChild(li);
    }
    enDetails.append(summary, enList);
    block.appendChild(enDetails);
  }

  parent.appendChild(block);
}

function renderExamplesSection(
  parent: HTMLElement,
  examples: DictionaryExample[] | undefined,
  en: boolean
): void {
  const doc = parent.ownerDocument;
  const section = doc.createElement('section');
  section.className = 'dict-sub-section dict-examples-section';

  const title = doc.createElement('div');
  title.className = 'dict-section-title';
  title.textContent = dictionaryLabel(en, 'Attested examples', 'Ví dụ kiểm chứng', '例句');
  section.appendChild(title);

  if (!examples?.length) {
    const empty = doc.createElement('div');
    empty.className = 'dict-unavailable';
    empty.textContent = dictionaryLabel(en, 'No attested example sentences available.', 'Chưa có câu ví dụ kiểm chứng.', '暫無例句。');
    section.appendChild(empty);
    parent.appendChild(section);
    return;
  }

  const list = doc.createElement('div');
  list.className = 'dict-examples-list';
  for (const ex of examples) {
    const card = doc.createElement('div');
    card.className = 'dict-example-card';

    const zhRow = doc.createElement('div');
    zhRow.className = 'dict-example-head';
    const zh = doc.createElement('span');
    zh.className = 'dict-example-zh';
    zh.textContent = ex.chinese;
    const tag = doc.createElement('span');
    tag.className = 'dict-tag';
    tag.textContent = exampleSourceLabel(ex.source, en);
    zhRow.append(zh, tag);
    card.appendChild(zhRow);

    if (ex.pinyin?.trim()) {
      const py = doc.createElement('div');
      py.className = 'dict-example-py';
      py.textContent = ex.pinyin.trim();
      card.appendChild(py);
    }

    const vi = doc.createElement('div');
    vi.className = 'dict-example-vi';
    vi.textContent = ex.vietnamese;
    card.appendChild(vi);

    list.appendChild(card);
  }
  section.appendChild(list);
  parent.appendChild(section);
}

const traditionalPartsOfSpeech: Record<string, string> = {
  n: '名詞', v: '動詞', a: '形容詞', s: '形容詞', r: '副詞', x: '其他', u: '其他'
};

function renderSynonymsSection(
  parent: HTMLElement,
  synonyms: DictionarySynonymGroup[] | undefined,
  en: boolean,
  onSelectQuery: (query: string) => void
): void {
  const doc = parent.ownerDocument;
  const section = doc.createElement('section');
  section.className = 'dict-sub-section dict-synonyms-section';

  const header = doc.createElement('div');
  header.className = 'dict-section-head';
  const title = doc.createElement('div');
  title.className = 'dict-section-title';
  title.textContent = dictionaryLabel(en, 'Sense-linked synonyms', 'Từ đồng nghĩa theo nghĩa', '依詞義分類的同義詞');
  header.appendChild(title);

  if (synonyms?.length) {
    const sourceTag = doc.createElement('span');
    sourceTag.className = 'dict-tag';
    sourceTag.textContent = 'Chinese Open Wordnet';
    header.appendChild(sourceTag);
  }
  section.appendChild(header);

  if (!synonyms?.length) {
    const empty = doc.createElement('div');
    empty.className = 'dict-unavailable';
    empty.textContent = dictionaryLabel(en, 'No sense-linked synonyms available.', 'Chưa có từ đồng nghĩa theo nghĩa.', '暫無同義詞。');
    section.appendChild(empty);
    parent.appendChild(section);
    return;
  }

  for (const group of synonyms) {
    const groupEl = doc.createElement('div');
    groupEl.className = 'dict-syn-group';

    const posText = en && usesTraditionalChinese('en')
      ? traditionalPartsOfSpeech[group.pos ?? ''] ?? group.pos
      : synsetPosLabel(group.pos, en);
    if (posText || group.definition) {
      const meta = doc.createElement('div');
      meta.className = 'dict-syn-head';
      if (posText) {
        const posTag = doc.createElement('span');
        posTag.className = 'dict-tag';
        posTag.textContent = posText;
        meta.appendChild(posTag);
      }
      if (group.definition) {
        const def = doc.createElement('span');
        def.className = 'dict-syn-def';
        def.textContent = group.definition;
        meta.appendChild(def);
      }
      groupEl.appendChild(meta);
    }

    const chips = doc.createElement('div');
    chips.className = 'dict-chips';
    for (const syn of group.words) {
      const chip = doc.createElement('button');
      chip.type = 'button';
      chip.className = 'dict-chip';
      chip.textContent = syn.word;
      const metaParts: string[] = [];
      if (syn.traditional !== syn.simplified) {
        metaParts.push(`${syn.traditional} / ${syn.simplified}`);
      }
      if (syn.pinyin) metaParts.push(syn.pinyin);
      if (metaParts.length) chip.title = metaParts.join(' · ');
      chip.addEventListener('click', () => onSelectQuery(syn.word));
      chips.appendChild(chip);
    }
    groupEl.appendChild(chips);
    section.appendChild(groupEl);
  }

  parent.appendChild(section);
}

function renderCharacterCard(
  parent: HTMLElement,
  char: CharacterEntry,
  en: boolean,
  targetLang: string,
  defaultOpen: boolean,
  callbacks: DictionaryViewCallbacks
): void {
  const doc = parent.ownerDocument;
  const details = doc.createElement('details');
  details.className = 'dict-char-card';
  details.open = defaultOpen;

  const summary = doc.createElement('summary');
  summary.className = 'dict-char-summary';

  const main = doc.createElement('div');
  main.className = 'dict-char-summary-main';
  const glyph = doc.createElement('span');
  glyph.className = 'dict-char-glyph';
  glyph.textContent = char.character;

  const preview = doc.createElement('span');
  preview.className = 'dict-char-preview';
  const pyPart = char.knownFields.readings ? char.readings.join(', ') : (dictionaryLabel(en, 'no pinyin', 'chưa có pinyin', '暫無拼音'));
  preview.textContent = pyPart;

  main.append(glyph, preview);

  const speakCharBtn = doc.createElement('button');
  speakCharBtn.type = 'button';
  speakCharBtn.className = 'mini-btn dict-speak-btn';
  speakCharBtn.textContent = '🔊';
  speakCharBtn.setAttribute('aria-label', dictionaryLabel(en, `Speak ${char.character}`, `Phát âm ${char.character}`, `朗讀「${char.character}」`));
  speakCharBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    speakChineseWord(char.character, callbacks.getSettings(), callbacks.noticeEl);
  });

  summary.append(main, speakCharBtn);
  details.appendChild(summary);

  const body = doc.createElement('div');
  body.className = 'dict-char-body';

  appendCharRow(
    body,
    dictionaryLabel(en, 'Readings (Pinyin)', 'Phiên âm (Pinyin)', '漢語拼音'),
    char.knownFields.readings ? char.readings.join(', ') : null,
    en
  );

  const hvValue = char.knownFields.hanViet
    ? char.hanViet.join(', ') +
      (char.hanVietSource === 'unihan-variant'
        ? dictionaryLabel(en, ' (from traditional variant)', ' (kế thừa từ phồn thể)', '（取自繁體字）')
        : '')
    : null;
  if (hvValue) {
    const reading = doc.createElement('details');
    reading.open = callbacks.getSettings().cardHanViet === true;
    const label = doc.createElement('summary');
    label.textContent = dictionaryLabel(en, 'Hán Việt', 'Hán Việt', '漢越音');
    reading.append(label, hvValue);
    body.appendChild(reading);
  }

  const radicalValue =
    char.knownFields.radical && char.radical
      ? `${char.radical.glyph} (${dictionaryLabel(en, 'Radical', 'Bộ', '部首')} ${char.radical.number}${
          char.radical.simplified ? (dictionaryLabel(en, ' · simplified', ' · giản thể', ' · 簡體')) : ''
        }, +${char.radical.residualStrokes} ${dictionaryLabel(en, 'strokes', 'nét', '畫')})`
      : null;
  appendCharRow(body, dictionaryLabel(en, 'Radical', 'Bộ thủ', '部首'), radicalValue, en);

  const strokeValue =
    char.knownFields.strokeCount && char.strokeCount !== null
      ? `${char.strokeCount} ${dictionaryLabel(en, 'strokes', 'nét', '畫')}`
      : null;
  appendCharRow(body, dictionaryLabel(en, 'Stroke count', 'Tổng số nét', '筆畫數'), strokeValue, en);

  const meaningParts: string[] = [];
  if (targetLang.startsWith('en')) {
    if (char.knownFields.english && char.english.length > 0) {
      meaningParts.push(char.english.join('; '));
    }
  } else if (targetLang.startsWith('vi')) {
    if (char.knownFields.meanings && char.meanings.length > 0) {
      meaningParts.push(char.meanings.join('; '));
    }
    if (char.knownFields.english && char.english.length > 0) {
      meaningParts.push(`${dictionaryLabel(en, 'EN', 'Anh', '英文')}: ${char.english.join('; ')}`);
    }
  } else {
    if (char.knownFields.english && char.english.length > 0) {
      meaningParts.push(`${dictionaryLabel(en, 'EN', 'Anh', '英文')}: ${char.english.join('; ')}`);
    }
  }
  appendCharRow(
    body,
    dictionaryLabel(en, 'Character meanings', 'Nghĩa chữ', '字義'),
    meaningParts.length > 0 ? meaningParts.join(' · ') : null,
    en
  );

  if (char.traditionalVariants?.length) {
    appendCharRow(
      body,
      dictionaryLabel(en, 'Traditional variant', 'Biến thể phồn thể', '繁體字'),
      char.traditionalVariants.join(', '),
      en
    );
  }
  if (char.simplifiedVariants?.length) {
    appendCharRow(
      body,
      dictionaryLabel(en, 'Simplified variant', 'Biến thể giản thể', '簡體字'),
      char.simplifiedVariants.join(', '),
      en
    );
  }

  details.appendChild(body);
  parent.appendChild(details);
}

export function renderDictionaryDetailsView(
  container: HTMLElement,
  data: DictionaryDetailsViewData,
  callbacks: DictionaryViewCallbacks
): void {
  const doc = container.ownerDocument;
  const settings = callbacks.getSettings();
  const en = settings.uiLocale === 'en';
  const uiLocale = en ? 'en' : 'vi';
  const targetLang = settings.targetLang || 'vi';
  const isEnglishTarget = targetLang.startsWith('en');
  const isVietnameseTarget = targetLang.startsWith('vi');
  container.replaceChildren();
  if (callbacks.noticeEl) {
    callbacks.noticeEl.textContent = '';
    callbacks.noticeEl.classList.add('hidden');
  }

  const { entry: rawEntry, characters, suggestions, query, preferredPinyin } = data;
  const entry = rawEntry ? localizeEntryForDisplay(rawEntry, targetLang) : undefined;
  if (!entry && characters.length === 0) {
    const empty = doc.createElement('div');
    empty.id = 'dict-empty-state';
    empty.className = 'empty-state';
    const p = doc.createElement('p');
    p.textContent = query
      ? dictionaryLabel(en,
          `No offline dictionary or character entry found for "${query}".`,
          `Không tìm thấy mục từ hoặc chữ Hán phù hợp cho "${query}" trong từ điển ngoại tuyến.`,
          `離線字典中找不到「${query}」。`)
      : dictionaryLabel(en,
          'Enter a Chinese word or character above to view definitions, Hán Việt readings, and character details.',
          'Nhập từ tiếng Trung (Phồn thể hoặc Giản thể) để xem nghĩa, âm Hán Việt và phân tích từng chữ.',
          '輸入中文字詞，即可查看釋義、漢越音和單字解析。');
    empty.appendChild(p);
    container.appendChild(empty);
    return;
  }

  if (entry) {
    const card = doc.createElement('article');
    card.className = 'dict-entry-card';

    const headRow = doc.createElement('div');
    headRow.className = 'dict-head-row';

    const headLeft = doc.createElement('div');
    const headword = doc.createElement('div');
    headword.className = 'dict-headword';
    headword.textContent = entry.word;

    const variants = doc.createElement('div');
    variants.className = 'dict-variants';
    variants.textContent =
      entry.traditional === entry.simplified
        ? `${dictionaryLabel(en, 'Traditional / Simplified', 'Phồn / Giản thể', '繁簡同形')}: ${entry.traditional}`
        : `${dictionaryLabel(en, 'Traditional', 'Phồn thể', '繁體')}: ${entry.traditional} · ${
            dictionaryLabel(en, 'Simplified', 'Giản thể', '簡體')
          }: ${entry.simplified}`;

    headLeft.append(headword);

    const speakBtn = doc.createElement('button');
    speakBtn.id = 'btn-dict-speak';
    speakBtn.type = 'button';
    speakBtn.className = 'btn btn-sm dict-speak-btn';
    speakBtn.textContent = dictionaryLabel(en, '🔊 Speak', '🔊 Phát âm', '🔊 朗讀');
    speakBtn.addEventListener('click', () => {
      speakChineseWord(entry.word, callbacks.getSettings(), callbacks.noticeEl);
    });

    headRow.append(headLeft, speakBtn);
    card.appendChild(headRow);

    const sortedReadings = sortDictionaryReadings(entry.readings, preferredPinyin, {
      preferCurated: !isEnglishTarget
    });

    for (const reading of sortedReadings) {
      renderReadingBlock(card, entry.word, reading, en, targetLang, callbacks);
    }

    if (entry.hanViet) {
      const hvBox = doc.createElement('details');
      hvBox.open = settings.cardHanViet === true;
      hvBox.className = 'dict-hanviet-box';

      const hvHeader = doc.createElement('summary');
      hvHeader.className = 'dict-hanviet-header';

      const hvTag = doc.createElement('span');
      hvTag.className = 'dict-tag';
      hvTag.textContent = usesTraditionalChinese(uiLocale)
        ? entry.hanViet.source === 'character-derived' ? '漢越音（逐字推算）' : '漢越音'
        : formatHanVietLabel(entry.hanViet.source, uiLocale);

      const hvReading = doc.createElement('span');
      hvReading.className = 'dict-hanviet-reading';
      hvReading.textContent = entry.hanViet.reading;

      hvHeader.appendChild(hvTag);
      hvBox.append(hvHeader, hvReading);

      card.appendChild(hvBox);
    }

    card.appendChild(variants);
    if (isVietnameseTarget) {
      renderExamplesSection(card, entry.examples, en);
    }
    renderSynonymsSection(card, entry.synonyms, en, callbacks.onSelectQuery);

    container.appendChild(card);
  }

  if (suggestions && suggestions.length > 0) {
    const sugWrap = doc.createElement('div');
    sugWrap.className = 'dict-chars-section';
    const sugTitle = doc.createElement('div');
    sugTitle.className = 'dict-section-title';
    sugTitle.textContent = dictionaryLabel(en, 'Related words', 'Từ gợi ý liên quan', '相關詞語');
    const chips = doc.createElement('div');
    chips.className = 'dict-chips';
    for (const word of suggestions) {
      const chip = doc.createElement('button');
      chip.type = 'button';
      chip.className = 'dict-chip';
      chip.textContent = word;
      chip.addEventListener('click', () => callbacks.onSelectQuery(word));
      chips.appendChild(chip);
    }
    sugWrap.append(sugTitle, chips);
    container.appendChild(sugWrap);
  }

  const charList = entry?.characters?.length ? entry.characters : characters;
  if (charList.length > 0) {
    const charsWrap = doc.createElement('div');
    charsWrap.className = 'dict-chars-section';
    const charsTitle = doc.createElement('div');
    charsTitle.className = 'dict-section-title';
    charsTitle.textContent = dictionaryLabel(en, 'Character breakdown', 'Phân tích từng chữ', '單字解析');
    charsWrap.appendChild(charsTitle);

    const openByDefault = !entry || charList.length === 1;
    for (const ch of charList) {
      renderCharacterCard(charsWrap, ch, en, targetLang, openByDefault, callbacks);
    }
    container.appendChild(charsWrap);
  }
}

export interface DictionaryTabController extends SidePanelTab {
  setup(): void;
  search(rawQuery: string, preferredPinyin?: string): Promise<void>;
  openDetails(details: { word: string; entry?: DictionaryEntry; pinyin?: string }): void;
}

export interface DictionaryTabOptions {
  onActivateTab: () => void;
}

/**
 * Stateful Side Panel Dictionary controller owning search lifecycle, stale-request
 * cancellation, last rendered state for locale switches, and dictionary IPC messages.
 */
export function createDictionaryTab(
  store: WorkspaceStore,
  options: DictionaryTabOptions
): DictionaryTabController {
  let dictRequestId = 0;
  let lastDictionaryState: DictionaryDetailsViewData | null = null;

  const renderState = (state: DictionaryDetailsViewData): void => {
    lastDictionaryState = state;
    const container = document.getElementById('dict-details-container');
    const noticeEl = document.getElementById('dict-speech-notice');
    if (!container) return;
    renderDictionaryDetailsView(container, state, {
      getSettings: () => store.getSettings(),
      noticeEl,
      onSelectQuery: (nextQuery) => {
        const inp = document.getElementById('inp-dict-search') as HTMLInputElement | null;
        if (inp) inp.value = nextQuery;
        void search(nextQuery);
      },
      onTranslateSenses: (word, pinyin) =>
        defaultLearningRuntimeClient.translateDictionarySenses(word, pinyin)
    });
  };

  const search = async (rawQuery: string, preferredPinyin?: string): Promise<void> => {
    const query = (rawQuery || '').trim();
    const reqId = ++dictRequestId;
    if (!query) {
      renderState({ query: '', entry: undefined, characters: [] });
      return;
    }

    const res = await chrome.runtime
      .sendMessage({ type: 'LOOKUP_DICTIONARY_DETAILS', query })
      .catch(() => null);
    if (reqId !== dictRequestId) return;

    if (res?.ok) {
      renderState({
        query: res.query ?? query,
        entry: res.entry,
        characters: Array.isArray(res.characters) ? res.characters : [],
        suggestions: Array.isArray(res.suggestions) ? res.suggestions : [],
        preferredPinyin
      });
    } else {
      renderState({ query, entry: undefined, characters: [] });
    }
  };

  const openDetails = (details: {
    word: string;
    entry?: DictionaryEntry;
    pinyin?: string;
  }): void => {
    options.onActivateTab();
    const inp = document.getElementById('inp-dict-search') as HTMLInputElement | null;
    if (inp) inp.value = details.word;

    if (details.entry && details.entry.characters?.length) {
      dictRequestId += 1;
      renderState({
        query: details.word,
        entry: details.entry,
        characters: details.entry.characters,
        suggestions: details.entry.alternatives ?? [],
        preferredPinyin: details.pinyin
      });
      return;
    }

    if (details.entry) {
      renderState({
        query: details.word,
        entry: details.entry,
        characters: details.entry.characters ?? [],
        suggestions: details.entry.alternatives ?? [],
        preferredPinyin: details.pinyin
      });
    }
    void search(details.word, details.pinyin);
  };

  return {
    id: 'dictionary',
    setup(): void {
      const form = document.getElementById('dict-search-form');
      const inp = document.getElementById('inp-dict-search') as HTMLInputElement | null;
      form?.addEventListener('submit', (e) => {
        e.preventDefault();
        void search(inp?.value || '');
      });
    },
    search,
    openDetails,
    onLocaleChanged(): void {
      if (lastDictionaryState) renderState(lastDictionaryState);
    },
    onSettingsChanged(next, prev): void {
      if (next.targetLang !== prev.targetLang && lastDictionaryState) {
        if (lastDictionaryState.query) {
          void search(lastDictionaryState.query, lastDictionaryState.preferredPinyin);
        } else {
          renderState(lastDictionaryState);
        }
      }
    },
    onMessage(msg: RuntimeMessage): boolean {
      if (msg.type === 'DICTIONARY_DETAILS_REQUESTED') {
        setPendingDictionaryDetails(null).catch(() => {});
        openDetails(msg.details);
        return false;
      }
      if (msg.type === 'DICTIONARY_DETAILS_OPENED') {
        setPendingDictionaryDetails(null).catch(() => {});
        openDetails(msg);
        return false;
      }
      return false;
    }
  };
}
