import type { DictionaryEntry, DictionaryReading, DictionarySense } from './dictionary-types';

export interface DictionaryContext {
  before: string;
  after: string;
  pinyin: string;
}

function appendSenses(list: HTMLOListElement, senses: DictionarySense[]): void {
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
    if (sense.example) {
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
  translate: (pinyin: string) => Promise<string[]>
): void {
  const document = parent.ownerDocument;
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
    tag.textContent = en ? 'Vietnamese · machine' : 'Dịch máy';
    title.append(' ', tag);
  }

  const list = document.createElement('ol');
  appendSenses(list, reading.senses.slice(0, 2));
  parent.append(title, list);
  if (reading.source === 'cedict') {
    const translateButton = document.createElement('button');
    translateButton.type = 'button';
    translateButton.className = 'mbt-lookup-translate';
    translateButton.textContent = en ? 'Translate meanings to Vietnamese' : 'Dịch các nghĩa sang tiếng Việt';
    translateButton.addEventListener('click', async () => {
      translateButton.disabled = true;
      translateButton.textContent = en ? 'Translating…' : 'Đang dịch…';
      try {
        const meanings = await translate(reading.pinyin);
        const label = document.createElement('b');
        label.textContent = en ? 'Vietnamese · machine translation' : 'Nghĩa tiếng Việt · dịch máy';
        const translated = document.createElement('ol');
        appendSenses(translated, meanings.map((meaning) => ({ meaning })));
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
    appendSenses(rest, reading.senses.slice(2));
    extra.append(rest);
  }
  if (reading.english?.length) {
    const extra = disclosure(parent, en ? 'English reference' : 'Đối chiếu nghĩa tiếng Anh');
    const english = document.createElement('ol');
    appendSenses(english, reading.english.map((meaning) => ({ meaning })));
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
  translate: (pinyin: string) => Promise<string[]>
): void {
  const document = parent.ownerDocument;
  parent.replaceChildren();

  const alternate = entry.word === entry.traditional ? entry.simplified : entry.traditional;
  if (alternate !== entry.word) {
    const variant = document.createElement('small');
    variant.className = 'mbt-lookup-example';
    const traditional = alternate === entry.traditional;
    variant.textContent = (en ? (traditional ? 'Traditional · ' : 'Simplified · ') :
      (traditional ? 'Phồn thể · ' : 'Giản thể · ')) + alternate;
    parent.append(variant);
  }

  const contextual = entry.word === '行' && /(?:這樣|这样)$/.test(context.before) && /^[吗嗎]/.test(context.after);
  if (contextual) {
    const card = document.createElement('div');
    card.className = 'mbt-lookup-context';
    const label = document.createElement('b');
    label.textContent = en ? 'In this phrase' : 'Trong câu này';
    const example = document.createElement('div');
    const phrase = context.before.slice(-2) + '行' + context.after[0];
    example.textContent = `${phrase}？ — xíng · được, ổn`;
    card.append(label, example);
    parent.append(card);
  }

  const section = document.createElement('h3');
  section.textContent = en ? 'Meanings by pronunciation' : 'Các nghĩa theo cách đọc';
  parent.append(section);
  const preferred = contextual ? 'xíng' : context.pinyin.trim();
  const rank = (reading: DictionaryReading) =>
    (reading.pinyin === preferred ? 0 : 1) + (reading.source === 'cedict' ? 2 : 0);
  const readings = [...entry.readings].sort((a, b) => rank(a) - rank(b));
  for (const reading of readings.slice(0, 2)) appendReading(parent, reading, en, translate);
  if (readings.length > 2) {
    const extra = disclosure(parent, en ? 'More pronunciations' : 'Xem thêm cách đọc');
    for (const reading of readings.slice(2)) appendReading(extra, reading, en, translate);
  }

  const sources = document.createElement('footer');
  sources.append(en ? 'Sources · ' : 'Nguồn · ');
  appendSource(sources, 'CC-CEDICT', 'https://www.mdbg.net/chinese/dictionary?wdqb=' + encodeURIComponent(entry.word));
  if (entry.readings.some((reading) => reading.source === 'cvdict' || reading.senses.some((s) => s.source === 'cvdict'))) {
    sources.append(' · ');
    appendSource(sources, 'CVDICT', 'https://github.com/ph0ngp/CVDICT');
  }
  if (entry.readings.some((reading) => reading.source === 'wiktionary')) {
    sources.append(' · ');
    appendSource(sources, 'Wiktionary', 'https://vi.wiktionary.org/wiki/' + encodeURIComponent(entry.traditional));
  }
  parent.append(sources);
}
