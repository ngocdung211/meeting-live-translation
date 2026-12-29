import { usesTraditionalChinese } from './i18n';
import { speakWithNotice } from '../shared/speech';
import { formatLocalDateYYYYMMDD, saveSettings } from '../shared/storage';
import type { ExtensionSettings, RuntimeMessage, VocabularyItem } from '../shared/types';
import { matchesVocabularyQuery, sanitizeVocabularySourceUrl } from '../shared/vocabulary';
import {
  detectVocabularyImportFormat,
  parseAndValidateVocabularyImport,
  type VocabularyImportPreview
} from '../shared/vocabulary-io';
import type { SidePanelTab, WorkspaceStore } from './workspace-store';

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
  speakWithNotice(text, settings, (msg) => showVocabularyNotice(noticeEl, msg, 'warn'));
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
  const zh = usesTraditionalChinese(settings.uiLocale);
  container.replaceChildren();

  if (items.length === 0) {
    const empty = doc.createElement('div');
    empty.id = 'vocab-empty-state';
    empty.className = 'empty-state';
    const p = doc.createElement('p');
    if (query.trim() && totalCount > 0) {
      p.textContent = zh ? `找不到符合「${query.trim()}」的字詞。` : en
        ? `No Vocabulary Items match "${query.trim()}".`
        : `Không tìm thấy từ vựng khớp "${query.trim()}".`;
    } else {
      p.textContent = zh ? '尚未儲存任何字詞。在網頁或即時字幕中查詞時，按 ☆ 就能加入單字本。' : en
        ? 'No saved vocabulary yet. Click the ☆ button in any Lookup Popup (on webpages or live captions) to save Vocabulary Items here.'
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

    const showPinyin = settings.cardPinyin !== false && item.pinyin;
    const showHanViet = settings.cardHanViet === true && item.hanViet;
    if (showPinyin || showHanViet) {
      const readingRow = doc.createElement('div');
      readingRow.className = 'vocab-reading-row';
      if (showPinyin) {
        const pyEl = doc.createElement('span');
        pyEl.className = 'vocab-pinyin';
        pyEl.textContent = showPinyin;
        readingRow.appendChild(pyEl);
      }
      if (showHanViet) {
        const hvEl = doc.createElement('span');
        hvEl.className = 'vocab-hanviet';
        hvEl.textContent = (zh ? '漢越音：' : 'Hán Việt: ') + showHanViet;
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
    speakBtn.setAttribute('aria-label', zh ? `朗讀「${item.word}」` : en ? `Pronounce ${item.word}` : `Phát âm ${item.word}`);
    speakBtn.title = zh ? '朗讀' : en ? 'Pronounce' : 'Phát âm';
    speakBtn.addEventListener('click', () =>
      speakVocabularyWord(item, callbacks.getSettings(), callbacks.noticeEl)
    );

    const detailsBtn = doc.createElement('button');
    detailsBtn.type = 'button';
    detailsBtn.className = 'mini-btn vocab-details-btn';
    detailsBtn.textContent = zh ? '詳細資料' : en ? 'Details' : 'Chi tiết';
    detailsBtn.addEventListener('click', () => callbacks.onOpenDetails(item));

    const removeBtn = doc.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'mini-btn vocab-remove-btn';
    removeBtn.textContent = zh ? '移除' : en ? 'Remove' : 'Xoá';
    removeBtn.setAttribute('aria-label', zh ? `移除「${item.word}」` : en ? `Remove ${item.word}` : `Xoá ${item.word}`);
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

  const zh = en && usesTraditionalChinese('en');
  const title = doc.createElement('div');
  title.className = 'vocab-preview-title';
  title.textContent = zh ? `匯入預覽 · ${filename}（${preview.format.toUpperCase()}）` : en
    ? `Import preview · ${filename} (${preview.format.toUpperCase()})`
    : `Xem trước nhập dữ liệu · ${filename} (${preview.format.toUpperCase()})`;

  const summary = doc.createElement('div');
  summary.id = 'vocab-import-summary';
  summary.className = 'vocab-preview-summary';
  summary.textContent = zh ? `共 ${preview.totalRows} 筆 · 新增 ${preview.validItems.length} 筆 · 略過 ${preview.duplicateCount} 筆重複資料 · ${preview.errorCount} 筆錯誤` : en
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
        ? zh ? `第 ${err.row} 列：${err.message}` : en
          ? `Row ${err.row}: ${err.message}`
          : `Dòng ${err.row}: ${err.message}`
        : err.message;
      errList.appendChild(li);
    }
    if (preview.errors.length > 10) {
      const more = doc.createElement('li');
      more.textContent = zh ? `另有 ${preview.errors.length - 10} 筆錯誤` : en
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
  confirmBtn.textContent = zh ? `匯入 ${preview.validItems.length} 個字詞` : en
    ? `Import ${preview.validItems.length} item(s)`
    : `Nhập ${preview.validItems.length} từ`;
  confirmBtn.addEventListener('click', () => callbacks.onConfirm());

  const cancelBtn = doc.createElement('button');
  cancelBtn.id = 'btn-vocab-import-cancel';
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-sm';
  cancelBtn.textContent = zh ? '取消' : en ? 'Cancel' : 'Huỷ';
  cancelBtn.addEventListener('click', () => callbacks.onCancel());

  actions.append(confirmBtn, cancelBtn);
  container.appendChild(actions);
}

function downloadBlobFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export interface VocabularyTabController extends SidePanelTab {
  setup(): void;
  refresh(): Promise<void>;
  render(): void;
}

export interface VocabularyTabOptions {
  onOpenDetails: (details: { word: string; pinyin?: string }) => void;
}

/**
 * Stateful Side Panel Vocabulary controller owning lazy-load/dirty flags, search,
 * import preview state, export actions, and VOCABULARY_UPDATED IPC handling.
 */
export function createVocabularyTab(
  store: WorkspaceStore,
  options: VocabularyTabOptions
): VocabularyTabController {
  let vocabItems: VocabularyItem[] = [];
  let vocabSearchQuery = '';
  let vocabLoaded = false;
  let revision = 0;
  let loadState: 'idle' | 'loading' | 'failed' = 'idle';
  let vocabDirty = true;
  let vocabNeedsRender = false;
  let pendingVocabImport: {
    format: 'json' | 'csv';
    content: string;
    filename: string;
    preview: VocabularyImportPreview;
  } | null = null;

  const isEn = () => store.getLocale() === 'en';
  const localize = (zh: string, en: string, vi: string) =>
    usesTraditionalChinese(store.getLocale()) ? zh : isEn() ? en : vi;

  const renderLoadStatus = (): void => {
    const failed = loadState === 'failed';
    const loading = loadState === 'loading';
    const message = failed
      ? localize('無法載入已儲存的字詞。', 'Couldn’t load your saved words.', 'Không thể tải từ đã lưu.')
      : loading ? localize('正在載入已儲存的字詞…', 'Loading saved words…', 'Đang tải từ đã lưu…') : '';
    showVocabularyNotice(document.getElementById('vocab-load-status'), message, failed ? 'warn' : 'info');
    document.getElementById('btn-vocab-retry')?.classList.toggle('hidden', !failed);
    const list = document.getElementById('vocab-list');
    list?.setAttribute('aria-busy', String(loading));
    // Keep previously loaded cards readable, but don't claim a stale total or empty list.
    document.getElementById('vocab-count-badge')?.classList.toggle('hidden', !vocabLoaded || failed || loading);
    list?.querySelector('#vocab-empty-state')?.classList.toggle('hidden', failed || loading);
  };

  const render = (): void => {
    const listContainer = document.getElementById('vocab-list');
    const badgeEl = document.getElementById('vocab-count-badge');
    const noticeEl = document.getElementById('vocab-status-notice');
    const previewEl = document.getElementById('vocab-import-preview');
    const chkUrl = document.getElementById('chk-vocab-capture-url') as HTMLInputElement | null;
    const settings = store.getSettings();

    if (chkUrl) {
      chkUrl.checked = Boolean(settings.vocabCaptureSourceUrl);
    }

    const filtered = vocabSearchQuery.trim()
      ? vocabItems.filter((item) => matchesVocabularyQuery(item, vocabSearchQuery))
      : vocabItems;

    if (badgeEl && vocabLoaded) {
      badgeEl.textContent = vocabSearchQuery.trim()
        ? `${filtered.length}/${vocabItems.length}`
        : String(vocabItems.length);
    }

    if (listContainer && vocabLoaded) {
      renderVocabularyList(listContainer, filtered, vocabItems.length, vocabSearchQuery, {
        getSettings: () => store.getSettings(),
        noticeEl,
        onRemove: (id) => {
          void removeEntry(id);
        },
        onOpenDetails: (item) => {
          options.onOpenDetails({ word: item.word, pinyin: item.pinyin || undefined });
        }
      });
    }

    renderLoadStatus();

    if (previewEl) {
      renderVocabularyImportPreview(
        previewEl,
        pendingVocabImport?.preview ?? null,
        pendingVocabImport?.filename ?? '',
        isEn(),
        {
          onConfirm: () => {
            void confirmImport();
          },
          onCancel: () => {
            pendingVocabImport = null;
            const fileInp = document.getElementById('inp-vocab-import-file') as HTMLInputElement | null;
            if (fileInp) fileInp.value = '';
            render();
          }
        }
      );
    }
  };

  const refresh = async (): Promise<void> => {
    const request = ++revision;
    loadState = 'loading';
    renderLoadStatus();
    const res = await chrome.runtime.sendMessage({ type: 'VOCABULARY_LIST' }).catch(() => null);
    if (request !== revision) return;
    if (res?.ok && Array.isArray(res.items)) {
      loadState = 'idle';
      vocabItems = res.items as VocabularyItem[];
      vocabLoaded = true;
      vocabDirty = false;
      if (pendingVocabImport) {
        pendingVocabImport.preview = parseAndValidateVocabularyImport(
          pendingVocabImport.content,
          pendingVocabImport.format,
          vocabItems
        );
      }
      if (store.getActiveTab() === 'vocabulary') {
        vocabNeedsRender = false;
        render();
      } else {
        vocabNeedsRender = true;
      }
    } else {
      vocabDirty = true;
      loadState = 'failed';
      renderLoadStatus();
    }
  };

  const removeEntry = async (id: string): Promise<void> => {
    const res = await chrome.runtime
      .sendMessage({ type: 'VOCABULARY_REMOVE', id })
      .catch(() => null);
    if (res?.ok && res.removed) {
      vocabItems = vocabItems.filter((item) => item.id !== id);
      render();
      if (loadState === 'loading') void refresh();
    } else {
      showVocabularyNotice(document.getElementById('vocab-status-notice'),
        localize('無法刪除此字詞，請再試一次。', 'Couldn’t remove this word. Try again.',
          'Không thể xóa từ này. Hãy thử lại.'), 'warn');
    }
  };

  const exportFile = async (format: 'json' | 'csv'): Promise<void> => {
    const noticeEl = document.getElementById('vocab-status-notice');
    const en = isEn();
    const res = await chrome.runtime
      .sendMessage({ type: 'VOCABULARY_EXPORT', format })
      .catch(() => null);
    if (!res?.ok || typeof res.content !== 'string') {
      showVocabularyNotice(
        noticeEl,
        localize('目前無法匯出單字本。', 'Could not export vocabulary right now.', 'Không thể xuất sổ từ vựng lúc này.'),
        'warn'
      );
      return;
    }

    const filename =
      typeof res.filename === 'string' && res.filename
        ? res.filename
        : `vocabulary.${format}`;
    if (format === 'csv') {
      downloadBlobFile(filename, `\uFEFF${res.content}`, 'text/csv;charset=utf-8');
    } else {
      downloadBlobFile(filename, res.content, 'application/json;charset=utf-8');
    }

    const count = Number(res.itemCount ?? vocabItems.length);
    showVocabularyNotice(
      noticeEl,
      usesTraditionalChinese(store.getLocale()) ? `已將 ${count} 個字詞匯出至 ${filename}。` : en
        ? `Exported ${count} item(s) to ${filename}.`
        : `Đã xuất ${count} từ ra tệp ${filename}.`,
      'info'
    );
  };

  const confirmImport = async (): Promise<void> => {
    if (!pendingVocabImport) return;
    const noticeEl = document.getElementById('vocab-status-notice');
    const en = isEn();
    const { format, content } = pendingVocabImport;
    const res = await chrome.runtime
      .sendMessage({ type: 'VOCABULARY_IMPORT', format, content })
      .catch(() => null);

    pendingVocabImport = null;
    const fileInp = document.getElementById('inp-vocab-import-file') as HTMLInputElement | null;
    if (fileInp) fileInp.value = '';

    if (!res?.ok) {
      render();
      showVocabularyNotice(
        noticeEl,
        localize('匯入失敗，請檢查檔案後再試一次。', 'Import failed. Check the file and try again.', 'Nhập dữ liệu thất bại. Hãy kiểm tra tệp và thử lại.'),
        'warn'
      );
      return;
    }

    await refresh();
    const added = Number(res.addedCount ?? 0);
    const dupes = Number(res.duplicateCount ?? 0);
    const errs = Number(res.errorCount ?? 0);
    showVocabularyNotice(
      noticeEl,
      usesTraditionalChinese(store.getLocale()) ? `已匯入 ${added} 個字詞，略過 ${dupes} 筆重複資料，${errs} 筆格式錯誤。` : en
        ? `Imported ${added} item(s), skipped ${dupes} duplicate(s), ${errs} invalid row(s).`
        : `Đã nhập ${added} từ, bỏ qua ${dupes} từ trùng, ${errs} dòng lỗi.`,
      errs > 0 ? 'warn' : 'info'
    );
  };

  return {
    id: 'vocabulary',
    setup(): void {
      const searchInp = document.getElementById('inp-vocab-search') as HTMLInputElement | null;
      const exportJsonBtn = document.getElementById('btn-vocab-export-json');
      const exportCsvBtn = document.getElementById('btn-vocab-export-csv');
      const importChooseBtn = document.getElementById('btn-vocab-import-choose');
      const importFileInp = document.getElementById('inp-vocab-import-file') as HTMLInputElement | null;
      const chkCaptureUrl = document.getElementById('chk-vocab-capture-url') as HTMLInputElement | null;
      const noticeEl = document.getElementById('vocab-status-notice');

      document.getElementById('btn-vocab-retry')?.addEventListener('click', () => void refresh());
      searchInp?.addEventListener('input', () => {
        vocabSearchQuery = searchInp.value || '';
        render();
      });

      exportJsonBtn?.addEventListener('click', () => {
        void exportFile('json');
      });
      exportCsvBtn?.addEventListener('click', () => {
        void exportFile('csv');
      });

      importChooseBtn?.addEventListener('click', () => {
        importFileInp?.click();
      });

      importFileInp?.addEventListener('change', async () => {
        const file = importFileInp.files?.[0];
        if (!file) return;
        try {
          const content = await file.text();
          const format = detectVocabularyImportFormat(file.name, content);
          const preview = parseAndValidateVocabularyImport(content, format, vocabItems);
          pendingVocabImport = {
            format,
            content,
            filename: file.name,
            preview
          };
          showVocabularyNotice(noticeEl, '');
          render();
        } catch {
          pendingVocabImport = null;
          showVocabularyNotice(
            noticeEl,
            localize('無法讀取所選檔案。', 'Could not read the selected file.', 'Không thể đọc tệp đã chọn.'),
            'warn'
          );
          render();
        }
      });

      chkCaptureUrl?.addEventListener('change', async () => {
        const next = await saveSettings({ vocabCaptureSourceUrl: chkCaptureUrl.checked });
        store.setSettings(next);
      });
    },
    refresh,
    render,
    onActivate(): void {
      if (!vocabLoaded || vocabDirty) {
        render();
        void refresh();
      } else if (vocabNeedsRender) {
        vocabNeedsRender = false;
        render();
      }
    },
    onSettingsChanged(next, prev): void {
      const chkVocabUrl = document.getElementById('chk-vocab-capture-url') as HTMLInputElement | null;
      if (chkVocabUrl) {
        chkVocabUrl.checked = Boolean(next.vocabCaptureSourceUrl);
      }
      if (store.getActiveTab() === 'vocabulary') {
        vocabNeedsRender = false;
        render();
      } else if (vocabLoaded && (next.uiLocale !== prev.uiLocale ||
          next.cardHanViet !== prev.cardHanViet || next.cardPinyin !== prev.cardPinyin)) {
        vocabNeedsRender = true;
      }
    },
    onLocaleChanged(): void {
      if (store.getActiveTab() === 'vocabulary') {
        vocabNeedsRender = false;
        render();
      } else if (vocabLoaded) {
        vocabNeedsRender = true;
      }
    },
    onMessage(msg: RuntimeMessage): boolean {
      if (msg.type === 'VOCABULARY_UPDATED') {
        if (store.getActiveTab() === 'vocabulary') {
          void refresh();
        } else {
          ++revision;
          vocabDirty = true;
        }
      }
      return false;
    }
  };
}
