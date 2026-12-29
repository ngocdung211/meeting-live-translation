import { usesTraditionalChinese } from './i18n';
import { safeCopyText } from './live-captions-view';
import { sortNotebooksForPicker } from './settings-view';
import { speakWithNotice } from '../shared/speech';
import {
  formatLocalDateYYYYMMDD,
  getNotebookExportStatus,
  getPendingNotebookLMPayload,
  saveSettings
} from '../shared/storage';
import {
  isValidNotebookLMUrl,
  normalizeNotebookLMUrl,
  type ExtensionSettings,
  type NotebookExportStatus,
  type RuntimeMessage,
  type UiLocale,
  type VocabularyItem
} from '../shared/types';
import { matchesVocabularyQuery, sanitizeVocabularySourceUrl } from '../shared/vocabulary';
import {
  detectVocabularyImportFormat,
  formatVocabularyForNotebookLM,
  formatVocabularyForQuizletAnki,
  parseAndValidateVocabularyImport,
  type VocabularyImportPreview
} from '../shared/vocabulary-io';
import type { SidePanelTab, WorkspaceStore } from './workspace-store';

const NOTEBOOK_STATUS_MAX_AGE_MS = 5 * 60 * 1000;

export interface VocabularyViewCallbacks {
  getSettings: () => ExtensionSettings;
  noticeEl: HTMLElement | null;
  onRemove: (id: string) => void;
}

function pickVocabText(locale: UiLocale, vi: string, en: string, zh: string): string {
  if (usesTraditionalChinese(locale)) return zh;
  return locale === 'en' ? en : vi;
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
    noticeEl.classList.remove('warn', 'progress', 'error');
    return;
  }
  noticeEl.textContent = clean;
  noticeEl.classList.remove('hidden', 'progress', 'error');
  noticeEl.classList.toggle('warn', kind === 'warn');
}

function renderVocabularyStatusNote(
  noticeEl: HTMLElement | null,
  message: string,
  variant: NotebookExportStatus['state'],
  actions?: Array<{ label: string; onClick: () => void }>
): void {
  if (!noticeEl) return;
  const clean = message.trim();
  if (!clean) {
    showVocabularyNotice(noticeEl, '');
    return;
  }
  const doc = noticeEl.ownerDocument;
  noticeEl.replaceChildren();
  noticeEl.classList.remove('hidden', 'progress', 'warn', 'error');
  if (variant === 'progress') {
    noticeEl.classList.add('progress');
  } else if (variant === 'fallback') {
    noticeEl.classList.add('warn');
  } else if (variant === 'error') {
    noticeEl.classList.add('warn', 'error');
  }

  const textDiv = doc.createElement('div');
  textDiv.textContent = clean;
  noticeEl.appendChild(textDiv);

  if (actions && actions.length > 0) {
    const actRow = doc.createElement('div');
    actRow.className = 'status-actions';
    for (const act of actions) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'sample-link-btn';
      btn.textContent = act.label;
      btn.addEventListener('click', act.onClick);
      actRow.appendChild(btn);
    }
    noticeEl.appendChild(actRow);
  }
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
    speakBtn.setAttribute('aria-label', zh ? `朗讀「${item.word}」` : en ? `Pronounce ${item.word}` : `Phát âm ${item.word}`);
    speakBtn.title = zh ? '朗讀' : en ? 'Pronounce' : 'Phát âm';
    speakBtn.addEventListener('click', () =>
      speakVocabularyWord(item, callbacks.getSettings(), callbacks.noticeEl)
    );

    const removeBtn = doc.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'mini-btn vocab-remove-btn';
    removeBtn.textContent = zh ? '移除' : en ? 'Remove' : 'Xoá';
    removeBtn.setAttribute('aria-label', zh ? `移除「${item.word}」` : en ? `Remove ${item.word}` : `Xoá ${item.word}`);
    removeBtn.addEventListener('click', () => callbacks.onRemove(item.id));

    actions.append(speakBtn, removeBtn);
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

/**
 * Stateful Side Panel Vocabulary controller owning lazy-load/dirty flags, search,
 * import preview state, export actions, and VOCABULARY_UPDATED IPC handling.
 */
export function createVocabularyTab(
  store: WorkspaceStore
): VocabularyTabController {
  let vocabItems: VocabularyItem[] = [];
  let vocabSearchQuery = '';
  let vocabLoaded = false;
  let vocabDirty = true;
  let vocabNeedsRender = false;
  let sawLiveVocabNotebookStatus = false;
  let lastVocabNotebookContent = '';
  let isSendingVocabNotebook = false;
  let pendingVocabImport: {
    format: 'json' | 'csv';
    content: string;
    filename: string;
    preview: VocabularyImportPreview;
  } | null = null;

  const isEn = () => store.getLocale() === 'en';
  const locText = (vi: string, en: string, zh: string) => pickVocabText(store.getLocale(), vi, en, zh);

  const updateVocabNbHelperVisibility = (rawUrl?: string): void => {
    const urlInp = document.getElementById('inp-vocab-notebook-url') as HTMLInputElement | null;
    const helperEl = document.getElementById('vocab-nb-helper');
    const candidate = rawUrl ?? urlInp?.value ?? store.getSettings().vocabNotebookUrl ?? '';
    helperEl?.classList.toggle('hidden', isValidNotebookLMUrl(candidate));
  };

  const syncNotebookControls = (): void => {
    const savedSel = document.getElementById('sel-vocab-notebooks') as HTMLSelectElement | null;
    const urlInp = document.getElementById('inp-vocab-notebook-url') as HTMLInputElement | null;
    const settings = store.getSettings();
    const currentUrl = settings.vocabNotebookUrl || '';

    if (urlInp && document.activeElement !== urlInp) {
      urlInp.value = currentUrl;
    }

    if (savedSel) {
      const notebooks = sortNotebooksForPicker(settings.savedNotebooks || [], settings.uiLocale);
      savedSel.replaceChildren();
      const placeholderOpt = document.createElement('option');
      placeholderOpt.value = '';
      placeholderOpt.textContent =
        notebooks.length > 0
          ? locText(
              '-- Chọn một Notebook của bạn --',
              '-- Select one of your Notebooks --',
              '-- 選擇一本筆記本 --'
            )
          : locText(
              '-- Mở notebook.google.com 1 lần để tự lấy danh sách --',
              '-- Open notebook.google.com once to auto-list --',
              '-- 請先開啟 notebook.google.com 一次以自動列出 --'
            );
      savedSel.appendChild(placeholderOpt);
      for (const nb of notebooks) {
        const opt = document.createElement('option');
        opt.value = nb.url;
        opt.textContent = nb.title;
        savedSel.appendChild(opt);
      }
      const matchUrl = urlInp?.value.trim() || currentUrl;
      savedSel.value = notebooks.some((nb) => nb.url === matchUrl) ? matchUrl : '';
    }

    updateVocabNbHelperVisibility(urlInp?.value ?? currentUrl);
  };

  const resolveRetryNotebookContent = async (): Promise<string> => {
    if (lastVocabNotebookContent) return lastVocabNotebookContent;
    if (vocabItems.length > 0) {
      return formatVocabularyForNotebookLM(vocabItems, store.getLocale()).content;
    }
    const pending = await getPendingNotebookLMPayload().catch(() => null);
    if (pending?.kind === 'vocabulary' && pending.content) {
      return pending.content;
    }
    return '';
  };

  const buildRetryCopyActions = () => [
    {
      label: locText('Sao chép lại', 'Retry Copy', '重新複製'),
      onClick: () => {
        void (async () => {
          const content = await resolveRetryNotebookContent();
          if (!content) return;
          const noticeEl = document.getElementById('vocab-status-notice');
          const ok = await safeCopyText(content);
          showVocabularyNotice(
            noticeEl,
            ok
              ? locText(
                  'Đã sao chép danh sách từ vựng vào bộ nhớ!',
                  'Copied vocabulary sheet to clipboard!',
                  '已將單字清單複製到剪貼簿！'
                )
              : locText(
                  'Không thể sao chép vào bộ nhớ. Vui lòng thử lại.',
                  'Could not copy to clipboard. Please try again.',
                  '無法複製到剪貼簿，請再試一次。'
                ),
            ok ? 'info' : 'warn'
          );
        })();
      }
    }
  ];

  const renderVocabNotebookStatus = (status: NotebookExportStatus): void => {
    if (status.kind !== 'vocabulary') return;
    const noticeEl = document.getElementById('vocab-status-notice');
    if (status.state === 'fallback' || status.state === 'error') {
      renderVocabularyStatusNote(noticeEl, status.message, status.state, buildRetryCopyActions());
      return;
    }
    renderVocabularyStatusNote(noticeEl, status.message, status.state);
  };

  const restoreRecentVocabNotebookStatus = async (): Promise<void> => {
    const status = await getNotebookExportStatus().catch(() => null);
    const noticeEl = document.getElementById('vocab-status-notice');
    if (sawLiveVocabNotebookStatus || noticeEl?.textContent?.trim()) return;
    if (!status || status.kind !== 'vocabulary') return;
    if (Date.now() - status.timestamp >= NOTEBOOK_STATUS_MAX_AGE_MS) return;
    renderVocabNotebookStatus(status);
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
    syncNotebookControls();

    const filtered = vocabSearchQuery.trim()
      ? vocabItems.filter((item) => matchesVocabularyQuery(item, vocabSearchQuery))
      : vocabItems;

    if (badgeEl) {
      badgeEl.textContent = vocabSearchQuery.trim()
        ? `${filtered.length}/${vocabItems.length}`
        : String(vocabItems.length);
    }

    if (listContainer) {
      renderVocabularyList(listContainer, filtered, vocabItems.length, vocabSearchQuery, {
        getSettings: () => store.getSettings(),
        noticeEl,
        onRemove: (id) => {
          void removeEntry(id);
        }
      });
    }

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
    const res = await chrome.runtime.sendMessage({ type: 'VOCABULARY_LIST' }).catch(() => null);
    if (res?.ok && Array.isArray(res.items)) {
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
    }
  };

  const sendVocabToNotebookLM = async (): Promise<void> => {
    if (isSendingVocabNotebook) return;
    const noticeEl = document.getElementById('vocab-status-notice');
    const urlInp = document.getElementById('inp-vocab-notebook-url') as HTMLInputElement | null;
    const sendBtn = document.getElementById('btn-vocab-send-notebooklm') as HTMLButtonElement | null;
    const typedUrl = normalizeNotebookLMUrl(urlInp?.value ?? store.getSettings().vocabNotebookUrl ?? '');

    if (!isValidNotebookLMUrl(typedUrl)) {
      updateVocabNbHelperVisibility(typedUrl);
      urlInp?.focus();
      showVocabularyNotice(
        noticeEl,
        locText(
          'Vui lòng chọn hoặc dán link Notebook Từ vựng hợp lệ trước khi gửi.',
          'Please select or paste a valid Vocabulary Notebook URL first.',
          '請先選擇或貼上有效的單字本筆記本網址。'
        ),
        'warn'
      );
      return;
    }

    if (!vocabLoaded || vocabDirty) {
      await refresh();
    }
    if (vocabItems.length === 0) {
      showVocabularyNotice(
        noticeEl,
        locText(
          'Chưa có từ vựng nào để gửi sang NotebookLM.',
          'No saved Vocabulary Items to send to NotebookLM yet.',
          '目前沒有可傳送至 NotebookLM 的單字。'
        ),
        'warn'
      );
      return;
    }

    sawLiveVocabNotebookStatus = true;
    isSendingVocabNotebook = true;
    if (sendBtn) sendBtn.disabled = true;

    let copiedToClipboard = false;
    const localPreview = formatVocabularyForNotebookLM(vocabItems, store.getLocale());
    lastVocabNotebookContent = localPreview.content;

    try {
      copiedToClipboard = await safeCopyText(localPreview.content);
      const next = await saveSettings({ vocabNotebookUrl: typedUrl });
      store.setSettings(next);

      const res = await chrome.runtime.sendMessage({
        type: 'PREPARE_VOCAB_NOTEBOOKLM',
        targetNotebookUrl: typedUrl,
        items: vocabItems
      });
      if (!res?.ok) {
        throw new Error(
          String(
            res?.error ||
              locText(
                'Không thể chuẩn bị dữ liệu NotebookLM',
                'Failed to prepare NotebookLM payload',
                '無法準備 NotebookLM 匯出內容'
              )
          )
        );
      }

      if (typeof res.content === 'string' && res.content) {
        lastVocabNotebookContent = res.content;
      }
      if (!copiedToClipboard && lastVocabNotebookContent) {
        copiedToClipboard = await safeCopyText(lastVocabNotebookContent);
      }

      if (copiedToClipboard) {
        renderVocabularyStatusNote(
          noticeEl,
          locText(
            `Đã mở NotebookLM để tự động thêm ${vocabItems.length} từ vựng (đã sao chép sẵn dự phòng).`,
            `Opened NotebookLM to auto-add ${vocabItems.length} vocabulary item(s) (copied to clipboard as backup).`,
            `已開啟 NotebookLM 自動加入 ${vocabItems.length} 個單字（已複製到剪貼簿備用）。`
          ),
          'progress'
        );
      } else {
        renderVocabularyStatusNote(
          noticeEl,
          locText(
            'Đã mở NotebookLM nhưng chưa sao chép tự động vào bộ nhớ. Hãy bấm Sao chép lại nếu cần.',
            'Opened NotebookLM, but automatic clipboard copy failed. Click Retry Copy if needed.',
            '已開啟 NotebookLM，但自動複製失敗。如有需要請按「重新複製」。'
          ),
          'fallback',
          buildRetryCopyActions()
        );
      }
    } catch (err) {
      if (!copiedToClipboard && lastVocabNotebookContent) {
        copiedToClipboard = await safeCopyText(lastVocabNotebookContent);
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      renderVocabularyStatusNote(
        noticeEl,
        copiedToClipboard
          ? locText(
              `Đã sao chép danh sách từ vựng. Vui lòng mở Notebook Từ vựng và dán (${errMsg}).`,
              `Copied vocabulary sheet to clipboard. Open your Vocabulary Notebook and paste (${errMsg}).`,
              `已複製單字清單，請開啟單字本筆記本貼上（${errMsg}）。`
            )
          : locText(
              `Gửi thất bại và chưa sao chép được (${errMsg}). Vui lòng bấm Sao chép lại.`,
              `Failed to send and copy to clipboard (${errMsg}). Please click Retry Copy.`,
              `傳送與複製失敗（${errMsg}），請按「重新複製」。`
            ),
        'error',
        buildRetryCopyActions()
      );
    } finally {
      isSendingVocabNotebook = false;
      if (sendBtn) sendBtn.disabled = false;
    }
  };

  const copyForQuizletAnki = async (): Promise<void> => {
    const noticeEl = document.getElementById('vocab-status-notice');
    if (!vocabLoaded || vocabDirty) {
      await refresh();
    }
    if (vocabItems.length === 0) {
      showVocabularyNotice(
        noticeEl,
        locText(
          'Chưa có từ vựng nào để sao chép cho Quizlet / Anki.',
          'No saved Vocabulary Items to copy for Quizlet / Anki.',
          '目前沒有可複製給 Quizlet / Anki 的單字。'
        ),
        'warn'
      );
      return;
    }
    const tsv = formatVocabularyForQuizletAnki(vocabItems);
    const ok = await safeCopyText(tsv);
    if (ok) {
      showVocabularyNotice(
        noticeEl,
        locText(
          `Đã copy ${vocabItems.length} từ định dạng TSV cho Quizlet / Anki!`,
          `Copied ${vocabItems.length} item(s) as 2-column TSV for Quizlet / Anki!`,
          `已複製 ${vocabItems.length} 個單字（TSV 格式），可直接貼入 Quizlet / Anki！`
        ),
        'info'
      );
    } else {
      renderVocabularyStatusNote(
        noticeEl,
        locText(
          'Không thể sao chép tự động cho Quizlet / Anki. Hãy thử lại.',
          'Could not copy TSV for Quizlet / Anki automatically. Please retry.',
          '無法自動複製 Quizlet / Anki TSV，請再試一次。'
        ),
        'error',
        [
          {
            label: locText('Sao chép lại', 'Retry Copy', '重新複製'),
            onClick: () => {
              void copyForQuizletAnki();
            }
          }
        ]
      );
    }
  };

  const removeEntry = async (id: string): Promise<void> => {
    const res = await chrome.runtime
      .sendMessage({ type: 'VOCABULARY_REMOVE', id })
      .catch(() => null);
    if (res?.ok && res.removed) {
      vocabItems = vocabItems.filter((item) => item.id !== id);
      render();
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
        en ? 'Could not export vocabulary right now.' : 'Không thể xuất sổ từ vựng lúc này.',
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
        String(res?.error || (en ? 'Import failed.' : 'Nhập dữ liệu thất bại.')),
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
      const savedSel = document.getElementById('sel-vocab-notebooks') as HTMLSelectElement | null;
      const urlInp = document.getElementById('inp-vocab-notebook-url') as HTMLInputElement | null;
      const sendNbBtn = document.getElementById('btn-vocab-send-notebooklm');
      const copyFlashcardsBtn = document.getElementById('btn-vocab-copy-flashcards');
      const exportJsonBtn = document.getElementById('btn-vocab-export-json');
      const exportCsvBtn = document.getElementById('btn-vocab-export-csv');
      const importChooseBtn = document.getElementById('btn-vocab-import-choose');
      const importFileInp = document.getElementById('inp-vocab-import-file') as HTMLInputElement | null;
      const chkCaptureUrl = document.getElementById('chk-vocab-capture-url') as HTMLInputElement | null;
      const noticeEl = document.getElementById('vocab-status-notice');

      searchInp?.addEventListener('input', () => {
        vocabSearchQuery = searchInp.value || '';
        render();
      });

      savedSel?.addEventListener('change', async () => {
        if (!savedSel.value || !urlInp) return;
        urlInp.value = savedSel.value;
        updateVocabNbHelperVisibility(savedSel.value);
        const next = await saveSettings({ vocabNotebookUrl: savedSel.value });
        store.setSettings(next);
      });

      urlInp?.addEventListener('input', () => {
        updateVocabNbHelperVisibility(urlInp.value);
      });

      urlInp?.addEventListener('change', async () => {
        const trimmed = urlInp.value.trim();
        updateVocabNbHelperVisibility(trimmed);
        const next = await saveSettings({ vocabNotebookUrl: trimmed });
        store.setSettings(next);
      });

      sendNbBtn?.addEventListener('click', () => {
        void sendVocabToNotebookLM();
      });

      copyFlashcardsBtn?.addEventListener('click', () => {
        void copyForQuizletAnki();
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
        const en = isEn();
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
            en ? 'Could not read the selected file.' : 'Không thể đọc tệp đã chọn.',
            'warn'
          );
          render();
        }
      });

      chkCaptureUrl?.addEventListener('change', async () => {
        const next = await saveSettings({ vocabCaptureSourceUrl: chkCaptureUrl.checked });
        store.setSettings(next);
      });

      syncNotebookControls();
      void restoreRecentVocabNotebookStatus();
    },
    refresh,
    render,
    onActivate(): void {
      syncNotebookControls();
      void restoreRecentVocabNotebookStatus();
      if (!vocabLoaded || vocabDirty) {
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
      syncNotebookControls();
      if (store.getActiveTab() === 'vocabulary') {
        vocabNeedsRender = false;
        render();
      } else if (next.uiLocale !== prev.uiLocale && vocabLoaded) {
        vocabNeedsRender = true;
      }
    },
    onLocaleChanged(): void {
      syncNotebookControls();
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
          vocabDirty = true;
        }
      } else if (msg.type === 'NOTEBOOK_EXPORT_STATUS') {
        if (msg.status.kind === 'vocabulary') {
          sawLiveVocabNotebookStatus = true;
          renderVocabNotebookStatus(msg.status);
        }
      }
      return false;
    }
  };
}
