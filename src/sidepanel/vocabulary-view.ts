import { speakChineseText } from '../shared/speech';
import { formatLocalDateYYYYMMDD } from '../shared/storage';
import type { ExtensionSettings, VocabularyItem } from '../shared/types';
import { sanitizeVocabularySourceUrl } from '../shared/vocabulary';
import type { VocabularyImportPreview } from '../shared/vocabulary-io';

export interface VocabularyViewCallbacks {
  getSettings: () => ExtensionSettings;
  noticeEl: HTMLElement | null;
  onRemove: (id: string) => void;
  onOpenDetails: (item: VocabularyItem) => void;
}

export function showVocabularyNotice(
  noticeEl: HTMLElement | null,
  message: string,
  kind: 'info' | 'warn' = 'info'
): void {
  if (!noticeEl) return;
  const clean = message.trim();
  if (!clean) {
    noticeEl.textContent = '';
    noticeEl.classList.add('hidden');
    noticeEl.classList.remove('warn');
    return;
  }
  noticeEl.textContent = clean;
  noticeEl.classList.remove('hidden');
  noticeEl.classList.toggle('warn', kind === 'warn');
}

export function speakVocabularyWord(
  item: VocabularyItem,
  settings: ExtensionSettings,
  noticeEl: HTMLElement | null
): void {
  const text =
    settings.speechLang === 'zh-CN'
      ? item.simplified || item.word
      : item.traditional || item.word;
  const res = speakChineseText(text, settings, {
    onErrorWarning: (warning) => showVocabularyNotice(noticeEl, warning, 'warn')
  });
  if (res.warning) {
    showVocabularyNotice(noticeEl, res.warning, 'warn');
  } else {
    showVocabularyNotice(noticeEl, '');
  }
}

export function renderVocabularyList(
  container: HTMLElement,
  items: readonly VocabularyItem[],
  totalCount: number,
  query: string,
  callbacks: VocabularyViewCallbacks
): void {
  const doc = container.ownerDocument;
  const settings = callbacks.getSettings();
  const en = settings.uiLocale === 'en';
  container.replaceChildren();

  if (items.length === 0) {
    const empty = doc.createElement('div');
    empty.id = 'vocab-empty-state';
    empty.className = 'empty-state';
    const p = doc.createElement('p');
    if (query.trim() && totalCount > 0) {
      p.textContent = en
        ? `No saved words match "${query.trim()}".`
        : `Không tìm thấy từ vựng khớp "${query.trim()}".`;
    } else {
      p.textContent = en
        ? 'No saved vocabulary yet. Click the ☆ button in any Lookup Popup (on webpages or live captions) to save words here.'
        : 'Chưa có từ vựng nào được lưu. Bấm nút ☆ trong cửa sổ tra từ (trên trang web hoặc phụ đề) để lưu từ vào đây.';
    }
    empty.appendChild(p);
    container.appendChild(empty);
    return;
  }

  for (const item of items) {
    const card = doc.createElement('article');
    card.className = 'vocab-card';
    card.dataset.vocabId = item.id;

    const head = doc.createElement('div');
    head.className = 'vocab-card-head';

    const titleWrap = doc.createElement('div');
    titleWrap.className = 'vocab-title-wrap';

    const wordRow = doc.createElement('div');
    wordRow.className = 'vocab-word-row';

    const wordEl = doc.createElement('span');
    wordEl.className = 'vocab-word';
    wordEl.textContent = item.word;
    wordRow.appendChild(wordEl);

    if (item.traditional && item.simplified && item.traditional !== item.simplified) {
      const alt = item.word === item.traditional ? item.simplified : item.traditional;
      const altEl = doc.createElement('span');
      altEl.className = 'vocab-variants';
      altEl.textContent = `(${alt})`;
      wordRow.appendChild(altEl);
    }

    titleWrap.appendChild(wordRow);

    if (item.pinyin || item.hanViet) {
      const readingRow = doc.createElement('div');
      readingRow.className = 'vocab-reading-row';
      if (item.pinyin) {
        const pyEl = doc.createElement('span');
        pyEl.className = 'vocab-pinyin';
        pyEl.textContent = item.pinyin;
        readingRow.appendChild(pyEl);
      }
      if (item.hanViet) {
        const hvEl = doc.createElement('span');
        hvEl.className = 'vocab-hanviet';
        hvEl.textContent = `Hán Việt: ${item.hanViet}`;
        readingRow.appendChild(hvEl);
      }
      titleWrap.appendChild(readingRow);
    }

    const actions = doc.createElement('div');
    actions.className = 'vocab-card-actions';

    const speakBtn = doc.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'mini-btn vocab-speak-btn';
    speakBtn.textContent = '🔊';
    speakBtn.setAttribute('aria-label', en ? `Pronounce ${item.word}` : `Phát âm ${item.word}`);
    speakBtn.title = en ? 'Pronounce' : 'Phát âm';
    speakBtn.addEventListener('click', () =>
      speakVocabularyWord(item, callbacks.getSettings(), callbacks.noticeEl)
    );

    const detailsBtn = doc.createElement('button');
    detailsBtn.type = 'button';
    detailsBtn.className = 'mini-btn vocab-details-btn';
    detailsBtn.textContent = en ? 'Details' : 'Chi tiết';
    detailsBtn.addEventListener('click', () => callbacks.onOpenDetails(item));

    const removeBtn = doc.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'mini-btn vocab-remove-btn';
    removeBtn.textContent = en ? 'Remove' : 'Xoá';
    removeBtn.setAttribute('aria-label', en ? `Remove ${item.word}` : `Xoá ${item.word}`);
    removeBtn.addEventListener('click', () => callbacks.onRemove(item.id));

    actions.append(speakBtn, detailsBtn, removeBtn);
    head.append(titleWrap, actions);
    card.appendChild(head);

    if (item.meaning) {
      const meaningEl = doc.createElement('div');
      meaningEl.className = 'vocab-meaning';
      meaningEl.textContent = item.meaning;
      card.appendChild(meaningEl);
    }

    if (item.contextSentence) {
      const ctxEl = doc.createElement('div');
      ctxEl.className = 'vocab-context';
      ctxEl.textContent = item.contextSentence;
      card.appendChild(ctxEl);
    }

    const meta = doc.createElement('div');
    meta.className = 'vocab-meta';
    const dateEl = doc.createElement('span');
    dateEl.textContent = formatLocalDateYYYYMMDD(item.createdAt);
    meta.appendChild(dateEl);

    const safeUrl = sanitizeVocabularySourceUrl(item.sourceUrl);
    if (safeUrl) {
      const link = doc.createElement('a');
      link.className = 'vocab-source-link';
      link.href = safeUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      try {
        link.textContent = new URL(safeUrl).hostname;
      } catch {
        link.textContent = safeUrl;
      }
      meta.appendChild(link);
    }
    card.appendChild(meta);

    container.appendChild(card);
  }
}

export function renderVocabularyImportPreview(
  container: HTMLElement,
  preview: VocabularyImportPreview | null,
  filename: string,
  en: boolean,
  callbacks: { onConfirm: () => void; onCancel: () => void }
): void {
  const doc = container.ownerDocument;
  if (!preview) {
    container.replaceChildren();
    container.classList.add('hidden');
    return;
  }

  container.classList.remove('hidden');
  container.replaceChildren();

  const title = doc.createElement('div');
  title.className = 'vocab-preview-title';
  title.textContent = en
    ? `Import preview · ${filename} (${preview.format.toUpperCase()})`
    : `Xem trước nhập dữ liệu · ${filename} (${preview.format.toUpperCase()})`;

  const summary = doc.createElement('div');
  summary.id = 'vocab-import-summary';
  summary.className = 'vocab-preview-summary';
  summary.textContent = en
    ? `Total rows: ${preview.totalRows} · New: ${preview.validItems.length} · Duplicates skipped: ${preview.duplicateCount} · Errors: ${preview.errorCount}`
    : `Tổng dòng: ${preview.totalRows} · Thêm mới: ${preview.validItems.length} · Trùng bỏ qua: ${preview.duplicateCount} · Lỗi: ${preview.errorCount}`;

  container.append(title, summary);

  if (preview.errors.length > 0) {
    const errList = doc.createElement('ul');
    errList.id = 'vocab-import-errors';
    errList.className = 'vocab-preview-errors';
    for (const err of preview.errors.slice(0, 10)) {
      const li = doc.createElement('li');
      li.textContent = err.row > 0
        ? en
          ? `Row ${err.row}: ${err.message}`
          : `Dòng ${err.row}: ${err.message}`
        : err.message;
      errList.appendChild(li);
    }
    if (preview.errors.length > 10) {
      const more = doc.createElement('li');
      more.textContent = en
        ? `…and ${preview.errors.length - 10} more error(s)`
        : `…và ${preview.errors.length - 10} lỗi khác`;
      errList.appendChild(more);
    }
    container.appendChild(errList);
  }

  const actions = doc.createElement('div');
  actions.className = 'vocab-preview-actions';

  const confirmBtn = doc.createElement('button');
  confirmBtn.id = 'btn-vocab-import-confirm';
  confirmBtn.type = 'button';
  confirmBtn.className = 'btn btn-primary btn-sm';
  confirmBtn.disabled = !preview.canImport;
  confirmBtn.textContent = en
    ? `Import ${preview.validItems.length} item(s)`
    : `Nhập ${preview.validItems.length} từ`;
  confirmBtn.addEventListener('click', () => callbacks.onConfirm());

  const cancelBtn = doc.createElement('button');
  cancelBtn.id = 'btn-vocab-import-cancel';
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-sm';
  cancelBtn.textContent = en ? 'Cancel' : 'Huỷ';
  cancelBtn.addEventListener('click', () => callbacks.onCancel());

  actions.append(confirmBtn, cancelBtn);
  container.appendChild(actions);
}
