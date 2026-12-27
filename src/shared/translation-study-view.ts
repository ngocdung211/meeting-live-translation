import type { PageTranslationVocabItem } from './page-translation';

export interface TranslationStudyViewClasses {
  row: string;
  main: string;
  word: string;
  pinyin: string;
  meaning: string;
  saveButton: string;
}

export interface TranslationStudySaveItem {
  word: string;
  pinyin: string;
  meaning: string;
  contextSentence: string;
}

export interface TranslationStudyViewOptions {
  doc: Document;
  sectionEl: HTMLElement;
  listEl: HTMLUListElement;
  headerEl?: HTMLElement;
  nuanceSectionEl: HTMLElement;
  nuanceBodyEl: HTMLElement;
  classes: TranslationStudyViewClasses;
  visibilityMode: 'hidden' | 'class';
  savedWords: Set<string>;
  onSave: (button: HTMLButtonElement, item: TranslationStudySaveItem) => void | Promise<void>;
}

export interface TranslationStudyView {
  clear: () => void;
  renderVocab: (
    vocab: PageTranslationVocabItem[] | undefined,
    en: boolean,
    contextSentence: string
  ) => void;
  renderNuance: (nuance: string | undefined) => void;
}

/**
 * Shared incremental DOM renderer for structured AI study notes (Key Vocabulary rows + Implied Meaning callout).
 * Preserves row elements across streaming updates so active Save buttons keep their state.
 */
export function createTranslationStudyView(
  options: TranslationStudyViewOptions
): TranslationStudyView {
  const {
    doc,
    sectionEl,
    listEl,
    headerEl,
    nuanceSectionEl,
    nuanceBodyEl,
    classes,
    visibilityMode,
    savedWords,
    onSave
  } = options;
  const rowEls = new Map<string, HTMLLIElement>();
  const wordSelector = `.${classes.word}`;
  const pinyinSelector = `.${classes.pinyin}`;
  const meaningSelector = `.${classes.meaning}`;
  const saveSelector = `.${classes.saveButton.trim().split(/\s+/).join('.')}`;

  const setVisible = (el: HTMLElement, visible: boolean): void => {
    if (visibilityMode === 'hidden') {
      el.hidden = !visible;
    } else {
      el.classList.toggle('hidden', !visible);
    }
  };

  const clearVocab = (): void => {
    setVisible(sectionEl, false);
    listEl.replaceChildren();
    rowEls.clear();
  };

  return {
    clear(): void {
      clearVocab();
      setVisible(nuanceSectionEl, false);
      nuanceBodyEl.textContent = '';
    },

    renderVocab(vocab, en, contextSentence): void {
      if (!vocab || vocab.length === 0) {
        clearVocab();
        return;
      }

      if (headerEl) {
        headerEl.textContent = en ? 'Key Vocabulary' : 'Từ vựng nổi bật';
      }

      const nextKeys = new Set<string>();
      const orderedRows: HTMLLIElement[] = [];

      for (const item of vocab) {
        const word = item.word.trim();
        if (!word || nextKeys.has(word)) continue;
        nextKeys.add(word);

        let row = rowEls.get(word);
        const isSaved = savedWords.has(word);
        if (!row) {
          row = doc.createElement('li');
          row.className = classes.row;
          row.dataset.word = word;

          const main = doc.createElement('div');
          main.className = classes.main;

          const wordEl = doc.createElement('span');
          wordEl.className = classes.word;
          const pinyinEl = doc.createElement('span');
          pinyinEl.className = classes.pinyin;
          const meaningEl = doc.createElement('span');
          meaningEl.className = classes.meaning;
          main.append(wordEl, pinyinEl, meaningEl);

          const saveBtn = doc.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = classes.saveButton;
          saveBtn.addEventListener('click', () => {
            void onSave(saveBtn, {
              word,
              pinyin: saveBtn.dataset.pinyin || '',
              meaning: saveBtn.dataset.meaning || '',
              contextSentence: saveBtn.dataset.contextSentence || contextSentence
            });
          });

          row.append(main, saveBtn);
          rowEls.set(word, row);
        }

        row.querySelector(wordSelector)!.textContent = word;
        const pinyinEl = row.querySelector<HTMLElement>(pinyinSelector)!;
        pinyinEl.textContent = item.pinyin;
        pinyinEl.hidden = !item.pinyin;
        row.querySelector(meaningSelector)!.textContent = item.meaning;

        const saveBtn = row.querySelector<HTMLButtonElement>(saveSelector)!;
        saveBtn.dataset.pinyin = item.pinyin;
        saveBtn.dataset.meaning = item.meaning;
        saveBtn.dataset.contextSentence = contextSentence;
        if (isSaved) {
          saveBtn.disabled = true;
          saveBtn.textContent = en ? 'Saved' : 'Đã lưu';
        } else if (!saveBtn.disabled) {
          saveBtn.textContent = en ? 'Save' : 'Lưu';
        }

        orderedRows.push(row);
      }

      for (const [key] of rowEls) {
        if (!nextKeys.has(key)) rowEls.delete(key);
      }

      if (orderedRows.length === 0) {
        setVisible(sectionEl, false);
        listEl.replaceChildren();
        return;
      }

      listEl.replaceChildren(...orderedRows);
      setVisible(sectionEl, true);
    },

    renderNuance(nuance): void {
      const trimmed = nuance?.trim() || '';
      if (!trimmed) {
        setVisible(nuanceSectionEl, false);
        nuanceBodyEl.textContent = '';
        return;
      }
      nuanceBodyEl.textContent = trimmed;
      setVisible(nuanceSectionEl, true);
    }
  };
}
