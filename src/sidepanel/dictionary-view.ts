import type {
  CharacterEntry,
  DictionaryEntry,
  DictionaryExample,
  DictionaryReading,
  DictionaryReadingSource,
  DictionarySynonymGroup
} from '../shared/dictionary-types';
import { exampleSourceLabel, synsetPosLabel } from '../shared/dictionary-popup';
import { speakChineseText } from '../shared/speech';
import type { ExtensionSettings } from '../shared/types';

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

function readingSourceLabel(source: DictionaryReadingSource, en: boolean): string {
  switch (source) {
    case 'editorial':
      return en ? 'Editorial' : 'Biên tập';
    case 'wiktionary':
      return 'Wiktionary';
    case 'cvdict':
      return 'CVDICT';
    case 'machine':
      return en ? 'Machine translation' : 'Dịch máy';
    case 'cedict':
      return en ? 'CC-CEDICT (English)' : 'CC-CEDICT (Nghĩa tiếng Anh)';
  }
}

function unknownSpan(doc: Document, en: boolean): HTMLElement {
  const el = doc.createElement('span');
  el.className = 'dict-unknown';
  el.textContent = en ? 'Not available' : 'Chưa có dữ liệu';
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
  const showNotice = (msg: string) => {
    if (!noticeEl) return;
    noticeEl.textContent = msg;
    noticeEl.classList.remove('hidden');
  };
  const clearNotice = () => {
    if (!noticeEl) return;
    noticeEl.textContent = '';
    noticeEl.classList.add('hidden');
  };

  clearNotice();
  const result = speakChineseText(text, settings, {
    onErrorWarning: showNotice
  });
  if (result.warning) {
    showNotice(result.warning);
  }
  return result.ok;
}

function renderReadingBlock(
  parent: HTMLElement,
  word: string,
  reading: DictionaryReading,
  en: boolean,
  callbacks: DictionaryViewCallbacks
): void {
  const doc = parent.ownerDocument;
  const block = doc.createElement('div');
  block.className = 'dict-reading-block';

  const head = doc.createElement('div');
  head.className = 'dict-reading-head';

  const py = doc.createElement('span');
  py.className = 'dict-pinyin';
  py.textContent = reading.pinyin;

  const tag = doc.createElement('span');
  tag.className = 'dict-tag';
  tag.textContent = readingSourceLabel(reading.source, en);

  head.append(py, tag);
  block.appendChild(head);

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
    if (sense.example) {
      const ex = doc.createElement('span');
      ex.className = 'dict-example';
      ex.textContent = sense.example.join(' — ');
      li.appendChild(ex);
    }
    list.appendChild(li);
  }
  block.appendChild(list);

  if (reading.source === 'cedict') {
    const translateBtn = doc.createElement('button');
    translateBtn.type = 'button';
    translateBtn.className = 'btn btn-sm';
    translateBtn.textContent = en
      ? 'Translate meanings to Vietnamese'
      : 'Dịch các nghĩa sang tiếng Việt';
    translateBtn.addEventListener('click', async () => {
      translateBtn.disabled = true;
      translateBtn.textContent = en ? 'Translating…' : 'Đang dịch…';
      try {
        const translated = await callbacks.onTranslateSenses(word, reading.pinyin);
        const label = doc.createElement('div');
        label.className = 'dict-section-title';
        label.textContent = en ? 'Vietnamese (machine translation)' : 'Nghĩa tiếng Việt (dịch máy)';
        const viList = doc.createElement('ol');
        viList.className = 'dict-sense-list';
        for (const item of translated) {
          const li = doc.createElement('li');
          li.textContent = item;
          viList.appendChild(li);
        }
        translateBtn.replaceWith(label, viList);
      } catch {
        translateBtn.disabled = false;
        translateBtn.textContent = en ? 'Retry Vietnamese translation' : 'Thử dịch lại';
      }
    });
    block.appendChild(translateBtn);
  }

  if (reading.english?.length) {
    const enDetails = doc.createElement('details');
    enDetails.className = 'dict-sub-details';
    const summary = doc.createElement('summary');
    summary.textContent = en ? 'English reference' : 'Đối chiếu nghĩa tiếng Anh';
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
  title.textContent = en ? 'Attested examples' : 'Ví dụ kiểm chứng';
  section.appendChild(title);

  if (!examples?.length) {
    const empty = doc.createElement('div');
    empty.className = 'dict-unavailable';
    empty.textContent = en ? 'No attested example sentences available.' : 'Chưa có câu ví dụ kiểm chứng.';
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
  title.textContent = en ? 'Sense-linked synonyms' : 'Từ đồng nghĩa theo nghĩa';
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
    empty.textContent = en ? 'No sense-linked synonyms available.' : 'Chưa có từ đồng nghĩa theo nghĩa.';
    section.appendChild(empty);
    parent.appendChild(section);
    return;
  }

  for (const group of synonyms) {
    const groupEl = doc.createElement('div');
    groupEl.className = 'dict-syn-group';

    const posText = synsetPosLabel(group.pos, en);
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
  const pyPart = char.knownFields.readings ? char.readings.join(', ') : (en ? 'no pinyin' : 'chưa có pinyin');
  const hvPart = char.knownFields.hanViet
    ? char.hanViet.join(', ')
    : (en ? 'no Hán Việt' : 'chưa có Hán Việt');
  preview.textContent = `${pyPart} · ${hvPart}`;

  main.append(glyph, preview);

  const speakCharBtn = doc.createElement('button');
  speakCharBtn.type = 'button';
  speakCharBtn.className = 'mini-btn dict-speak-btn';
  speakCharBtn.textContent = '🔊';
  speakCharBtn.setAttribute('aria-label', en ? `Speak ${char.character}` : `Phát âm ${char.character}`);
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
    en ? 'Readings (Pinyin)' : 'Phiên âm (Pinyin)',
    char.knownFields.readings ? char.readings.join(', ') : null,
    en
  );

  const hvValue = char.knownFields.hanViet
    ? char.hanViet.join(', ') +
      (char.hanVietSource === 'unihan-variant'
        ? en
          ? ' (from traditional variant)'
          : ' (kế thừa từ phồn thể)'
        : '')
    : null;
  appendCharRow(body, 'Hán Việt', hvValue, en);

  const radicalValue =
    char.knownFields.radical && char.radical
      ? `${char.radical.glyph} (${en ? 'Radical' : 'Bộ'} ${char.radical.number}${
          char.radical.simplified ? (en ? ' · simplified' : ' · giản thể') : ''
        }, +${char.radical.residualStrokes} ${en ? 'strokes' : 'nét'})`
      : null;
  appendCharRow(body, en ? 'Radical' : 'Bộ thủ', radicalValue, en);

  const strokeValue =
    char.knownFields.strokeCount && char.strokeCount !== null
      ? `${char.strokeCount} ${en ? 'strokes' : 'nét'}`
      : null;
  appendCharRow(body, en ? 'Stroke count' : 'Tổng số nét', strokeValue, en);

  const meaningParts: string[] = [];
  if (char.knownFields.meanings && char.meanings.length > 0) {
    meaningParts.push(char.meanings.join('; '));
  }
  if (char.knownFields.english && char.english.length > 0) {
    meaningParts.push(
      `${en ? 'EN' : 'Anh'}: ${char.english.join('; ')}`
    );
  }
  appendCharRow(
    body,
    en ? 'Character meanings' : 'Nghĩa chữ',
    meaningParts.length > 0 ? meaningParts.join(' · ') : null,
    en
  );

  if (char.traditionalVariants?.length) {
    appendCharRow(
      body,
      en ? 'Traditional variant' : 'Biến thể phồn thể',
      char.traditionalVariants.join(', '),
      en
    );
  }
  if (char.simplifiedVariants?.length) {
    appendCharRow(
      body,
      en ? 'Simplified variant' : 'Biến thể giản thể',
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
  container.replaceChildren();
  if (callbacks.noticeEl) {
    callbacks.noticeEl.textContent = '';
    callbacks.noticeEl.classList.add('hidden');
  }

  const { entry, characters, suggestions, query, preferredPinyin } = data;
  if (!entry && characters.length === 0) {
    const empty = doc.createElement('div');
    empty.id = 'dict-empty-state';
    empty.className = 'empty-state';
    const p = doc.createElement('p');
    p.textContent = query
      ? en
        ? `No offline dictionary or character entry found for "${query}".`
        : `Không tìm thấy mục từ hoặc chữ Hán phù hợp cho "${query}" trong từ điển ngoại tuyến.`
      : en
      ? 'Enter a Chinese word or character above to view definitions, Hán Việt readings, and character details.'
      : 'Nhập từ tiếng Trung (Phồn thể hoặc Giản thể) để xem nghĩa, âm Hán Việt và phân tích từng chữ.';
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
        ? `${en ? 'Traditional / Simplified' : 'Phồn / Giản thể'}: ${entry.traditional}`
        : `${en ? 'Traditional' : 'Phồn thể'}: ${entry.traditional} · ${
            en ? 'Simplified' : 'Giản thể'
          }: ${entry.simplified}`;

    headLeft.append(headword, variants);

    const speakBtn = doc.createElement('button');
    speakBtn.id = 'btn-dict-speak';
    speakBtn.type = 'button';
    speakBtn.className = 'btn btn-sm dict-speak-btn';
    speakBtn.textContent = en ? '🔊 Speak' : '🔊 Phát âm';
    speakBtn.addEventListener('click', () => {
      speakChineseWord(entry.word, callbacks.getSettings(), callbacks.noticeEl);
    });

    headRow.append(headLeft, speakBtn);
    card.appendChild(headRow);

    if (entry.hanViet) {
      const hvBox = doc.createElement('div');
      hvBox.className = 'dict-hanviet-box';

      const hvHeader = doc.createElement('div');
      hvHeader.className = 'dict-hanviet-header';

      const hvTag = doc.createElement('span');
      hvTag.className = 'dict-tag';
      hvTag.textContent =
        entry.hanViet.source === 'character-derived'
          ? en
            ? 'Hán Việt (character-derived)'
            : 'Hán Việt (ghép theo chữ)'
          : 'Hán Việt';

      const hvReading = doc.createElement('span');
      hvReading.className = 'dict-hanviet-reading';
      hvReading.textContent = entry.hanViet.reading;

      hvHeader.append(hvTag, hvReading);
      hvBox.appendChild(hvHeader);

      if (entry.hanViet.source === 'character-derived') {
        const hvNote = doc.createElement('div');
        hvNote.className = 'dict-hanviet-note';
        hvNote.textContent = en
          ? 'Assembled character-by-character; not a Vietnamese translation.'
          : 'Âm Hán Việt ghép theo từng chữ, không phải nghĩa dịch tiếng Việt.';
        hvBox.appendChild(hvNote);
      }
      card.appendChild(hvBox);
    }

    const pref = (preferredPinyin || '').trim();
    const rank = (r: DictionaryReading) =>
      (pref && r.pinyin === pref ? 0 : 1) + (r.source === 'cedict' ? 2 : 0);
    const sortedReadings = [...entry.readings].sort((a, b) => rank(a) - rank(b));

    for (const reading of sortedReadings) {
      renderReadingBlock(card, entry.word, reading, en, callbacks);
    }

    renderExamplesSection(card, entry.examples, en);
    renderSynonymsSection(card, entry.synonyms, en, callbacks.onSelectQuery);

    container.appendChild(card);
  }

  if (suggestions && suggestions.length > 0) {
    const sugWrap = doc.createElement('div');
    sugWrap.className = 'dict-chars-section';
    const sugTitle = doc.createElement('div');
    sugTitle.className = 'dict-section-title';
    sugTitle.textContent = en ? 'Related words' : 'Từ gợi ý liên quan';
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
    charsTitle.textContent = en ? 'Character breakdown' : 'Phân tích từng chữ';
    charsWrap.appendChild(charsTitle);

    const openByDefault = !entry || charList.length === 1;
    for (const ch of charList) {
      renderCharacterCard(charsWrap, ch, en, openByDefault, callbacks);
    }
    container.appendChild(charsWrap);
  }
}
