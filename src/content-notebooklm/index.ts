import { buildNotebookLMSource } from '../shared/exporter';
import { saveSettings } from '../shared/content-settings';
import { PendingNotebookLMPayload, SavedNotebookInfo, UiLocale } from '../shared/types';

const HOST_ID = 'mbt-notebooklm-helper-host';
let isAutomating = false;
let activeUiLocale: UiLocale = 'vi';

const NB_STRINGS: Record<
  UiLocale,
  {
    preparing: (count: number) => string;
    autoAdding: (count: number) => string;
    openHomeHint: string;
    openingAddSource: string;
    uploadingSource: string;
    uploadSuccess: string;
    fillingCopiedText: string;
    autoTimeout: string;
    openTextareaFail: string;
    pasteSuccess: string;
    submitNotActivated: string;
    includeTranslation: string;
    includePinyin: string;
    copiedPreviewLabel: string;
    closeTitle: string;
    copyBtn: string;
    copiedBtn: string;
    retryBtn: string;
    downloadBtn: string;
    fallbackHtml: (reason?: string) => string;
  }
> = {
  vi: {
    preparing: (count) => `Đang chuẩn bị nạp ${count} câu phụ đề...`,
    autoAdding: (count) => `⏳ Đang tự động thêm ${count} câu phụ đề vào Notebook...`,
    openHomeHint:
      'Hãy mở cuốn Notebook mặc định của bạn và nhấn Cmd+V / Ctrl+V để dán nội dung đã sao chép.',
    openingAddSource: '⏳ Đang mở hộp thoại Thêm nguồn...',
    uploadingSource: '⏳ Đang tải nguồn phụ đề lên...',
    uploadSuccess: '✅ Đã tự động thêm nguồn phụ đề vào Notebook thành công!',
    fillingCopiedText: '⏳ Đang điền vào mục Văn bản đã sao chép...',
    autoTimeout: 'Quá trình tự động tải nguồn bị gián đoạn hoặc hết thời gian chờ.',
    openTextareaFail: 'Không tự mở được ô nhập văn bản của NotebookLM.',
    pasteSuccess: '✅ Đã tự động dán và lưu nguồn phụ đề vào Notebook thành công!',
    submitNotActivated: 'Đã điền chữ nhưng nút Lưu/Insert của NotebookLM chưa tự kích hoạt.',
    includeTranslation: 'Kèm tiếng dịch',
    includePinyin: 'Kèm Pinyin',
    copiedPreviewLabel:
      'Nội dung đã được Copy vào bộ nhớ (click vào ô dưới để bôi đen / copy lại):',
    closeTitle: 'Đóng',
    copyBtn: '📋 Copy toàn bộ nội dung (Cmd+V để dán)',
    copiedBtn: '✅ Đã Copy vào bộ nhớ! Hãy nhấn Cmd+V (Ctrl+V)',
    retryBtn: '🔄 Thử tự động nạp lại',
    downloadBtn: '📥 Tải file .txt',
    fallbackHtml: (reason) =>
      `⚠️ <b>Quá trình tự động upload chưa hoàn tất</b>${
        reason ? ` (${escapeHtml(reason)})` : ''
      }.<br/>` +
      `Toàn bộ nội dung đã được <b>sao chép sẵn vào bộ nhớ (Clipboard)</b>. Bạn vui lòng bấm <b>+ Thêm nguồn → Văn bản đã sao chép (Copied text)</b> rồi nhấn <b>Cmd+V (Ctrl+V)</b> để dán nhé!`
  },
  en: {
    preparing: (count) => `Preparing ${count} caption segments...`,
    autoAdding: (count) => `⏳ Automatically adding ${count} caption segments to Notebook...`,
    openHomeHint:
      'Open your default Notebook and press Cmd+V / Ctrl+V to paste the copied transcript.',
    openingAddSource: '⏳ Opening Add source dialog...',
    uploadingSource: '⏳ Uploading caption source...',
    uploadSuccess: '✅ Caption source added to Notebook automatically!',
    fillingCopiedText: '⏳ Filling Copied text input...',
    autoTimeout: 'Automatic source upload was interrupted or timed out.',
    openTextareaFail: 'Could not open NotebookLM text input automatically.',
    pasteSuccess: '✅ Caption source pasted and saved to Notebook automatically!',
    submitNotActivated: 'Text filled, but NotebookLM Insert/Save button did not activate.',
    includeTranslation: 'Include translation',
    includePinyin: 'Include Pinyin',
    copiedPreviewLabel: 'Content copied to clipboard (click below to select / copy again):',
    closeTitle: 'Close',
    copyBtn: '📋 Copy full content (Cmd+V to paste)',
    copiedBtn: '✅ Copied to clipboard! Press Cmd+V (Ctrl+V)',
    retryBtn: '🔄 Retry auto-upload',
    downloadBtn: '📥 Download .txt',
    fallbackHtml: (reason) =>
      `⚠️ <b>Auto-upload did not finish</b>${
        reason ? ` (${escapeHtml(reason)})` : ''
      }.<br/>` +
      `The full transcript has been <b>copied to your Clipboard</b>. Click <b>+ Add source → Copied text</b> and press <b>Cmd+V (Ctrl+V)</b> to paste.`
  }
};

function resolveNotebookLocale(
  payload?: PendingNotebookLMPayload,
  explicitLocale?: UiLocale
): UiLocale {
  const candidate = explicitLocale ?? payload?.exportOptions?.locale ?? activeUiLocale;
  return candidate === 'en' ? 'en' : 'vi';
}

interface CardUIController {
  setProgress: (msg: string) => void;
  setSuccess: (msg: string) => void;
  showManualPasteFallback: (reason?: string) => void;
}

let cardUI: CardUIController | null = null;

export function isInsideNotebookPage(pathname = window.location.pathname): boolean {
  return /\/(?:u\/\d+\/)?notebook\/[a-zA-Z0-9_-]+/.test(pathname);
}

function getCurrentNotebookCleanUrl(): string {
  return window.location.origin + window.location.pathname;
}

async function initNotebookLMContent(): Promise<void> {
  scheduleNotebookDiscovery();

  const { payload, uiLocale } = await chrome.runtime.sendMessage({ type: 'GET_NOTEBOOK_STATE' });
  if (uiLocale === 'en' || uiLocale === 'vi') {
    activeUiLocale = uiLocale;
  }
  if (!payload) return;

  const locale = resolveNotebookLocale(payload, uiLocale);
  mountNotebookLMCard(payload, locale);
  await runAutoFlowWithFallback(payload, locale);
}

/**
 * Attempts automatic submission into NotebookLM.
 * If automatic submission fails for ANY reason, copies the entire transcript to Clipboard
 * and displays the manual-paste fallback prompt + preview box so user never loses data!
 */
export async function runAutoFlowWithFallback(
  payload: PendingNotebookLMPayload,
  explicitLocale?: UiLocale
): Promise<void> {
  if (isAutomating) return;
  isAutomating = true;
  const locale = resolveNotebookLocale(payload, explicitLocale);
  const strings = NB_STRINGS[locale];

  try {
    // Always pre-copy to clipboard right away as safety net
    await safeWriteClipboard(payload.content);

    if (isInsideNotebookPage()) {
      cardUI?.setProgress(strings.autoAdding(payload.segmentCount));
      const inserted = await waitForNotebookAndInsert(payload, 9500, locale);
      if (inserted.ok) {
        cardUI?.setSuccess(inserted.message);
        await chrome.runtime.sendMessage({ type: 'CLEAR_NOTEBOOK_PAYLOAD' });
      } else {
        await safeWriteClipboard(payload.content);
        cardUI?.showManualPasteFallback(inserted.message);
      }
      return;
    }

    // If user landed on home dashboard without a specific notebook open
    cardUI?.showManualPasteFallback(strings.openHomeHint);
  } catch (err) {
    await safeWriteClipboard(payload.content);
    cardUI?.showManualPasteFallback(err instanceof Error ? err.message : undefined);
  } finally {
    isAutomating = false;
  }
}

const FALLBACK_NOTEBOOK_TITLE_RE = /^Notebook \([a-zA-Z0-9_-]{6,10}\)$/;
const UI_ICON_OR_META_RE =
  /^(?:more_vert|more_horiz|add|add_circle|edit|delete|share|public|lock|star|book|description|folder|source|sources|\d+\s*(?:sources?|nguồn|來源|来源)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b.*|thg\s*\d+.*)$/i;

function isFallbackNotebookTitle(title: string): boolean {
  return !title.trim() || FALLBACK_NOTEBOOK_TITLE_RE.test(title.trim());
}

function cleanCandidateTitle(raw: string): string {
  const lines = raw
    .split('\n')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((line) => {
      if (!line || line.length < 2) return false;
      if (UI_ICON_OR_META_RE.test(line)) return false;
      // Skip pure emoji / symbol lines
      if (/^[\p{Emoji}\p{P}\p{S}\s]+$/u.test(line)) return false;
      return true;
    });
  return lines[0] || '';
}

export function extractNotebookTitleFromElement(el: HTMLElement): string {
  const aria = (el.getAttribute('aria-label') || '').trim();
  if (aria && !UI_ICON_OR_META_RE.test(aria) && aria.length > 2) {
    const cleanedAria = aria.replace(/^(?:open|mở)\s+/i, '').trim();
    if (cleanedAria.length > 1) return cleanedAria;
  }

  const directText = cleanCandidateTitle(el.innerText || el.textContent || '');
  if (directText) return directText;

  // On NotebookLM dashboard, <a> is often an empty overlay link inside a project card or table row
  const cardContainer = el.closest<HTMLElement>(
    'project-button, mat-card, tr, [role="row"], [class*="project-button"], [class*="project-card"], [class*="notebook-card"]'
  );
  if (cardContainer) {
    const titleNode = cardContainer.querySelector<HTMLElement>(
      '.project-button-title, .notebook-title, [class*="title"], h1, h2, h3, h4, td:first-child'
    );
    if (titleNode) {
      const t = cleanCandidateTitle(titleNode.innerText || titleNode.textContent || '');
      if (t) return t;
    }
    const cardText = cleanCandidateTitle(cardContainer.innerText || cardContainer.textContent || '');
    if (cardText) return cardText;
  }

  return '';
}

function scheduleNotebookDiscovery(): void {
  const scan = async () => {
    const discovered = scanNotebooksOnPage();
    if (discovered.length === 0) return;
    const settings = await chrome.runtime.sendMessage({ type: 'GET_NOTEBOOK_STATE' });
    const map = new Map<string, SavedNotebookInfo>();
    for (const item of settings.savedNotebooks || []) {
      map.set(item.id, item);
    }
    for (const item of discovered) {
      const prev = map.get(item.id);
      // Never overwrite an already-discovered real title with a fallback `Notebook (xxxx)` ID!
      if (prev && !isFallbackNotebookTitle(prev.title) && isFallbackNotebookTitle(item.title)) {
        map.set(item.id, { ...item, title: prev.title });
      } else {
        map.set(item.id, item);
      }
    }
    const merged = Array.from(map.values()).slice(-30);
    await saveSettings({ savedNotebooks: merged });
  };

  setTimeout(() => scan().catch(() => {}), 1800);
  setTimeout(() => scan().catch(() => {}), 4500);
  setTimeout(() => scan().catch(() => {}), 8500);
}

export function scanNotebooksOnPage(): SavedNotebookInfo[] {
  const byId = new Map<string, SavedNotebookInfo>();

  const upsert = (id: string, title: string, url: string) => {
    const existing = byId.get(id);
    if (existing && !isFallbackNotebookTitle(existing.title) && isFallbackNotebookTitle(title)) {
      return;
    }
    byId.set(id, {
      id,
      title: title || `Notebook (${id.slice(0, 8)})`,
      url
    });
  };

  const currentMatch = window.location.pathname.match(/\/notebook\/([a-zA-Z0-9_-]+)/);
  if (currentMatch?.[1]) {
    const id = currentMatch[1];
    const headingEl = document.querySelector<HTMLElement>(
      'input.title-input, input[aria-label*="title" i], .notebook-title, .project-title, h1'
    );
    const headingRaw =
      headingEl instanceof HTMLInputElement
        ? headingEl.value
        : headingEl?.innerText || headingEl?.textContent || '';
    const docTitleRaw = document.title
      .replace(/\s*[-–|]\s*Google\s*NotebookLM.*$/i, '')
      .replace(/\s*[-–|]\s*NotebookLM.*$/i, '')
      .replace(/^NotebookLM$/i, '')
      .trim();
    const cleanTitle = cleanCandidateTitle(headingRaw) || docTitleRaw;
    upsert(id, cleanTitle, getCurrentNotebookCleanUrl());
  }

  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/notebook/"]'));
  for (const a of links) {
    const m = a.href.match(/\/notebook\/([a-zA-Z0-9_-]+)/);
    if (!m?.[1]) continue;
    const id = m[1];
    const title = extractNotebookTitleFromElement(a);
    upsert(id, title, a.href.split('?')[0]);
  }

  return Array.from(byId.values());
}

function getOpenModalDialog(): HTMLElement | null {
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>(
      'mat-dialog-container, [role="dialog"], add-sources-dialog, upload-dialog, .cdk-overlay-pane'
    )
  );
  return (
    dialogs.find(
      (d) =>
        isVisible(d) &&
        !d.closest(`#${HOST_ID}`) &&
        (d.querySelector('textarea, input[type="file"], mat-chip, button') !== null)
    ) || null
  );
}

async function waitForNotebookAndInsert(
  payload: PendingNotebookLMPayload,
  timeoutMs: number,
  locale: UiLocale
): Promise<{ ok: boolean; message: string }> {
  const strings = NB_STRINGS[locale];
  const deadline = Date.now() + timeoutMs;
  let clickedAddSource = false;

  while (Date.now() < deadline) {
    await waitMs(550);
    if (!isInsideNotebookPage()) continue;

    mountNotebookLMCard(payload, locale);
    let dialog = getOpenModalDialog();

    // New empty notebooks sometimes render the Add Sources panel inline (without mat-dialog-container)
    const hasInlineUploadUi =
      !dialog &&
      (Boolean(findModalTextarea(document)) ||
        Boolean(findActiveFileInput(document)) ||
        Boolean(
          findInnermostClickable(
            ['copied text', 'paste text', 'văn bản đã sao chép', 'dán văn bản', '貼上的文字'],
            document
          )
        ));

    if (!dialog && !hasInlineUploadUi && !clickedAddSource) {
      const addBtn = findAddSourceButton();
      if (addBtn) {
        clickedAddSource = true;
        cardUI?.setProgress(strings.openingAddSource);
        addBtn.click();
        await waitMs(850);
        dialog = getOpenModalDialog();
      }
    }

    const activeContainer = dialog || (hasInlineUploadUi ? document.body : null);
    if (activeContainer) {
      const fileInput = findActiveFileInput(activeContainer);
      if (fileInput) {
        cardUI?.setProgress(strings.uploadingSource);
        const verifiedUpload = await uploadViaFileInputVerified(
          fileInput,
          activeContainer,
          payload
        );
        if (verifiedUpload) {
          scheduleNotebookDiscovery();
          return {
            ok: true,
            message: strings.uploadSuccess
          };
        }
      }

      cardUI?.setProgress(strings.fillingCopiedText);
      const pasted = await tryPasteTextFlow(activeContainer, payload, locale);
      if (pasted.ok) {
        scheduleNotebookDiscovery();
        return pasted;
      }
    }
  }

  return {
    ok: false,
    message: strings.autoTimeout
  };
}

function findActiveFileInput(root: ParentNode = document): HTMLInputElement | null {
  const inRoot = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="file"]'));
  if (inRoot.length > 0) return inRoot[0];
  const all = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));
  return all[0] || null;
}

async function uploadViaFileInputVerified(
  fileInput: HTMLInputElement,
  dialog: HTMLElement,
  payload: PendingNotebookLMPayload
): Promise<boolean> {
  try {
    const cleanFileName = `${payload.title.replace(/[\\/:*?"<>|]/g, '-')}.txt`;
    const file = new File([payload.content], cleanFileName, {
      type: 'text/plain;charset=utf-8',
      lastModified: Date.now()
    });
    const dt = new DataTransfer();
    dt.items.add(file);
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event('input', { bubbles: true }));
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));

    const dropzone = dialog.querySelector<HTMLElement>(
      '.dropzone, [dropzone], .upload-area, .file-drop-area'
    );
    if (dropzone) {
      const dropEvt = new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt
      });
      dropzone.dispatchEvent(dropEvt);
    }

    for (let i = 0; i < 5; i++) {
      await waitMs(300);
      if (!document.contains(dialog) || !isVisible(dialog)) {
        return true;
      }
      if (dialog.querySelector('mat-progress-bar, mat-spinner, [role="progressbar"]')) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function findAddSourceButton(): HTMLElement | null {
  const attrSelectors = [
    'button[aria-label*="Add source" i]',
    'button[aria-label*="Add sources" i]',
    'button[aria-label*="Thêm nguồn" i]',
    'button[aria-label*="新增來源" i]',
    'button[aria-label*="添加来源" i]',
    'button[mattooltip*="Add source" i]',
    'button[mattooltip*="Thêm nguồn" i]'
  ];
  const byAttr = document.querySelector<HTMLElement>(attrSelectors.join(','));
  if (byAttr && isVisible(byAttr)) return byAttr;

  const byText = findInnermostClickable([
    'add source',
    'add sources',
    '+ add',
    'thêm nguồn',
    '+ thêm',
    '新增來源',
    '添加来源'
  ]);
  if (byText && byText.getBoundingClientRect().left < window.innerWidth * 0.5) {
    return byText;
  }

  const icons = Array.from(
    document.querySelectorAll<HTMLElement>('mat-icon, .google-symbols, .material-symbols-outlined')
  );
  for (const ic of icons) {
    const name = (ic.textContent || '').trim();
    if (name !== 'add' && name !== 'add_circle') continue;
    const btn = ic.closest<HTMLElement>('button, [role="button"]');
    if (!btn || btn.closest(`#${HOST_ID}`) || !isVisible(btn)) continue;
    const rect = btn.getBoundingClientRect();
    if (rect.left < window.innerWidth * 0.36 && rect.top > 40 && rect.top < 300) {
      return btn;
    }
  }

  return null;
}

async function tryPasteTextFlow(
  dialog: HTMLElement,
  payload: PendingNotebookLMPayload,
  locale: UiLocale
): Promise<{ ok: boolean; message: string }> {
  const strings = NB_STRINGS[locale];
  if (!findModalTextarea(dialog)) {
    let pasteChip: HTMLElement | null = null;

    const icons = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'mat-icon, .google-symbols, .material-symbols-outlined, i'
      )
    );
    for (const ic of icons) {
      const iconName = (ic.textContent || '').trim();
      if (iconName === 'content_paste' || iconName === 'markdown_paste') {
        pasteChip =
          (ic.closest(
            'button, [role="button"], mat-chip, mat-chip-option, .mdc-evolution-chip'
          ) as HTMLElement) || ic;
        break;
      }
    }

    if (!pasteChip) {
      pasteChip = findInnermostClickable(
        [
          'copied text',
          'paste text',
          'văn bản đã sao chép',
          'dán văn bản',
          '貼上的文字',
          '复制的文字'
        ],
        dialog
      );
    }

    if (pasteChip) {
      pasteChip.click();
      for (let w = 0; w < 8; w++) {
        await waitMs(250);
        if (findModalTextarea(dialog)) break;
      }
    }
  }

  const textarea = findModalTextarea(dialog);
  if (!textarea) {
    return {
      ok: false,
      message: strings.openTextareaFail
    };
  }

  textarea.focus();
  textarea.select();
  let insertedByExec = false;
  try {
    insertedByExec = document.execCommand('insertText', false, payload.content);
  } catch {
    insertedByExec = false;
  }
  if (!insertedByExec || !textarea.value) {
    setNativeInputValue(textarea, payload.content);
  }

  const titleInputs = Array.from(
    dialog.querySelectorAll<HTMLInputElement>('input[type="text"], input:not([type])')
  );
  for (const inp of titleInputs) {
    if (isVisible(inp) && !inp.value) {
      inp.focus();
      setNativeInputValue(inp, payload.title);
      break;
    }
  }

  for (let i = 0; i < 10; i++) {
    await waitMs(250);
    const currentDialog = getOpenModalDialog() || dialog;
    const submitBtn = findInnermostClickable(
      ['insert', 'save', 'chèn', 'lưu', 'nhập', '插入', '儲存'],
      currentDialog,
      'button'
    ) as HTMLButtonElement | null;

    if (submitBtn && !submitBtn.disabled && submitBtn.getAttribute('aria-disabled') !== 'true') {
      submitBtn.click();
      // Wait briefly to confirm button click wasn't rejected
      await waitMs(400);
      return {
        ok: true,
        message: strings.pasteSuccess
      };
    }
  }

  return {
    ok: false,
    message: strings.submitNotActivated
  };
}

function findModalTextarea(root: ParentNode): HTMLTextAreaElement | null {
  const areas = Array.from(root.querySelectorAll<HTMLTextAreaElement>('textarea'));
  return areas.find((a) => isVisible(a) && a.getBoundingClientRect().height > 45) || null;
}

function findInnermostClickable(
  keywords: string[],
  root: ParentNode = document,
  selector = 'button, [role="button"], mat-chip, mat-chip-option, .mdc-evolution-chip, mat-card, a'
): HTMLElement | null {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(selector));
  let best: HTMLElement | null = null;
  let bestLen = Infinity;

  for (const el of candidates) {
    if (el.closest(`#${HOST_ID}`)) continue;
    if (!isVisible(el)) continue;

    const rawText = (
      (el.innerText || el.textContent || '') +
      ' ' +
      (el.getAttribute('aria-label') || '')
    )
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();

    if (!rawText || rawText.length > 95) continue;
    if (keywords.some((kw) => rawText.includes(kw))) {
      if (rawText.length < bestLen) {
        best = el;
        bestLen = rawText.length;
      }
    }
  }

  return best;
}

function isVisible(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function setNativeInputValue(el: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value })
  );
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function mountNotebookLMCard(
  payload: PendingNotebookLMPayload,
  explicitLocale?: UiLocale
): void {
  const existingHost = document.getElementById(HOST_ID);
  if (existingHost) return;

  const locale = resolveNotebookLocale(payload, explicitLocale);
  const strings = NB_STRINGS[locale];

  const host = document.createElement('div');
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      position: fixed;
      bottom: 20px;
      right: 20px;
      width: 380px;
      max-width: calc(100vw - 32px);
      background: #ffffff;
      color: #0f172a;
      border: 1px solid #cbd5e1;
      border-radius: 14px;
      padding: 15px;
      box-shadow: 0 18px 44px rgba(15, 23, 42, 0.26);
      z-index: 2147483645;
      opacity: 1;
      transform: translateY(0);
      transition: opacity 0.35s ease, transform 0.35s ease;
    }
    .card.closing {
      opacity: 0;
      transform: translateY(10px);
      pointer-events: none;
    }
    .top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }
    .title {
      font-size: 13.5px;
      font-weight: 600;
      color: #0f172a;
      line-height: 1.35;
    }
    .close {
      background: transparent;
      border: none;
      color: #64748b;
      font-size: 15px;
      cursor: pointer;
      padding: 0 4px;
    }
    .status {
      font-size: 12.5px;
      padding: 9px 11px;
      border-radius: 8px;
      background: #f1f5f9;
      color: #334155;
      margin-bottom: 10px;
      line-height: 1.48;
    }
    .status.ok {
      background: #f0fdf4;
      color: #166534;
      border: 1px solid #bbf7d0;
    }
    .status.warn {
      background: #fffbeb;
      color: #92400e;
      border: 1px solid #fcd34d;
    }
    .fallback-wrap {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-bottom: 10px;
    }
    .fallback-wrap.hidden {
      display: none;
    }
    .fallback-label {
      font-size: 11.5px;
      font-weight: 600;
      color: #475569;
    }
    .opt-row {
      display: flex;
      align-items: center;
      gap: 14px;
      font-size: 12px;
      color: #334155;
      margin-bottom: 8px;
    }
    .opt-row label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
      user-select: none;
    }
    .opt-row input[type="checkbox"] {
      accent-color: #2563eb;
      cursor: pointer;
    }
    textarea.preview {
      width: 100%;
      height: 120px;
      padding: 8px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #f8fafc;
      color: #0f172a;
      font-size: 11.5px;
      line-height: 1.4;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      resize: vertical;
      box-sizing: border-box;
    }
    .btns {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .row {
      display: flex;
      gap: 7px;
    }
    button.action {
      flex: 1;
      appearance: none;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #0f172a;
      font-size: 12px;
      font-weight: 500;
      padding: 8px 10px;
      border-radius: 8px;
      cursor: pointer;
    }
    button.action:hover {
      background: #f8fafc;
    }
    button.action.primary {
      background: #2563eb;
      border-color: #2563eb;
      color: #ffffff;
    }
    button.action.primary:hover {
      background: #1d4ed8;
    }
  `;

  const card = document.createElement('div');
  card.className = 'card';

  const statusEl = document.createElement('div');
  statusEl.className = 'status';
  statusEl.textContent = strings.preparing(payload.segmentCount);

  // Live format toggles right inside the NotebookLM helper card!
  let curIncludeTrans = payload.exportOptions?.includeTranslation ?? true;
  let curIncludePinyin = payload.exportOptions?.includePinyin ?? false;

  const optRow = document.createElement('div');
  optRow.className = 'opt-row';
  if (!payload.sessionSnapshot) {
    optRow.style.display = 'none';
  }

  const chkTrans = document.createElement('input');
  chkTrans.type = 'checkbox';
  chkTrans.checked = curIncludeTrans;
  const lblTrans = document.createElement('label');
  lblTrans.append(chkTrans, document.createTextNode(strings.includeTranslation));

  const chkPy = document.createElement('input');
  chkPy.type = 'checkbox';
  chkPy.checked = curIncludePinyin;
  const lblPy = document.createElement('label');
  lblPy.append(chkPy, document.createTextNode(strings.includePinyin));

  optRow.append(lblTrans, lblPy);

  const fallbackWrap = document.createElement('div');
  fallbackWrap.className = 'fallback-wrap hidden';

  const fallbackLbl = document.createElement('div');
  fallbackLbl.className = 'fallback-label';
  fallbackLbl.textContent = strings.copiedPreviewLabel;

  const previewArea = document.createElement('textarea');
  previewArea.className = 'preview';
  previewArea.readOnly = true;
  previewArea.value = payload.content;
  previewArea.addEventListener('click', async () => {
    previewArea.select();
    await safeWriteClipboard(payload.content);
  });

  const recomputePayloadContent = async () => {
    if (!payload.sessionSnapshot) return;
    curIncludeTrans = chkTrans.checked;
    curIncludePinyin = chkPy.checked;
    const rebuilt = buildNotebookLMSource(payload.sessionSnapshot, [], {
      includeTranslation: curIncludeTrans,
      includePinyin: curIncludePinyin,
      locale
    });
    payload.content = rebuilt.content;
    payload.exportOptions = {
      includeTranslation: curIncludeTrans,
      includePinyin: curIncludePinyin,
      locale
    };
    previewArea.value = payload.content;
    await safeWriteClipboard(payload.content);
    await saveSettings({
      exportIncludeTranslation: curIncludeTrans,
      exportIncludePinyin: curIncludePinyin
    }).catch(() => {});
  };

  chkTrans.addEventListener('change', () => recomputePayloadContent().catch(() => {}));
  chkPy.addEventListener('change', () => recomputePayloadContent().catch(() => {}));

  fallbackWrap.append(fallbackLbl, previewArea);

  card.innerHTML = `
    <div class="top">
      <div class="title">${escapeHtml(payload.title)}</div>
      <button class="close" title="${escapeHtml(strings.closeTitle)}">✕</button>
    </div>
  `;

  const btns = document.createElement('div');
  btns.className = 'btns';

  const copyBtn = document.createElement('button');
  copyBtn.className = 'action primary';
  copyBtn.textContent = strings.copyBtn;
  copyBtn.addEventListener('click', async () => {
    previewArea.select();
    await safeWriteClipboard(payload.content);
    copyBtn.textContent = strings.copiedBtn;
    setTimeout(() => {
      copyBtn.textContent = strings.copyBtn;
    }, 2500);
  });

  const row = document.createElement('div');
  row.className = 'row';

  const retryBtn = document.createElement('button');
  retryBtn.className = 'action';
  retryBtn.textContent = strings.retryBtn;
  retryBtn.addEventListener('click', async () => {
    isAutomating = false;
    fallbackWrap.classList.add('hidden');
    await runAutoFlowWithFallback(payload, locale);
  });

  const dlBtn = document.createElement('button');
  dlBtn.className = 'action';
  dlBtn.textContent = strings.downloadBtn;
  dlBtn.addEventListener('click', () => {
    const blob = new Blob([payload.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `notebooklm-meet-${payload.meetingCode}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  });

  row.append(retryBtn, dlBtn);
  btns.append(copyBtn, row);
  card.append(statusEl, optRow, fallbackWrap, btns);

  let dismissTimer: ReturnType<typeof setTimeout> | null = null;

  cardUI = {
    setProgress(msg: string) {
      statusEl.className = 'status';
      statusEl.textContent = msg;
    },
    setSuccess(msg: string) {
      statusEl.className = 'status ok';
      statusEl.style.marginBottom = '0';
      statusEl.textContent = msg;
      optRow.style.display = 'none';
      fallbackWrap.classList.add('hidden');
      btns.style.display = 'none';

      // Auto-dismiss success popup cleanly after ~2.8 seconds!
      if (dismissTimer) clearTimeout(dismissTimer);
      dismissTimer = setTimeout(() => {
        card.classList.add('closing');
        setTimeout(() => {
          cardUI = null;
          host.remove();
        }, 350);
      }, 2800);
    },
    showManualPasteFallback(reason?: string) {
      if (dismissTimer) {
        clearTimeout(dismissTimer);
        dismissTimer = null;
      }
      statusEl.className = 'status warn';
      statusEl.style.marginBottom = '10px';
      optRow.style.display = payload.sessionSnapshot ? '' : 'none';
      btns.style.display = '';
      statusEl.innerHTML = strings.fallbackHtml(reason);
      fallbackWrap.classList.remove('hidden');
    }
  };

  card.querySelector('.close')?.addEventListener('click', async () => {
    if (dismissTimer) clearTimeout(dismissTimer);
    cardUI = null;
    await chrome.runtime.sendMessage({ type: 'CLEAR_NOTEBOOK_PAYLOAD' });
    host.remove();
  });

  shadow.append(style, card);
  document.documentElement.appendChild(host);
}

export async function safeWriteClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

if (typeof window !== 'undefined' && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  initNotebookLMContent().catch(() => {});

  let lastPath = window.location.pathname;
  setInterval(() => {
    if (window.location.pathname !== lastPath) {
      lastPath = window.location.pathname;
      initNotebookLMContent().catch(() => {});
    }
  }, 800);

  chrome.runtime.onMessage.addListener(message => {
    if (message.type !== 'NOTEBOOK_PAYLOAD_UPDATED') return;
    document.getElementById(HOST_ID)?.remove();
    isAutomating = false;
    initNotebookLMContent().catch(() => {});
  });
}
