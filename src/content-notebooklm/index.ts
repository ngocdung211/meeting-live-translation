import { saveSettings } from '../shared/content-settings';
import {
  type NotebookExportStatus,
  type PendingNotebookLMPayload,
  type SavedNotebookInfo,
  type UiLocale
} from '../shared/types';

type NotebookExportKind = 'captions' | 'vocabulary';

let isAutomating = false;
let activeUiLocale: UiLocale = 'vi';

const NB_STRINGS: Record<
  'vi' | 'en',
  {
    autoAdding: (count: number, kind: NotebookExportKind) => string;
    openHomeHint: (kind: NotebookExportKind) => string;
    openingAddSource: string;
    uploadingSource: (kind: NotebookExportKind) => string;
    uploadSuccess: (kind: NotebookExportKind) => string;
    fillingCopiedText: string;
    autoTimeout: string;
    openTextareaFail: string;
    pasteSuccess: (kind: NotebookExportKind) => string;
    submitNotActivated: string;
    fallbackMessage: (reason?: string) => string;
    errorMessage: (detail?: string, copied?: boolean, kind?: NotebookExportKind) => string;
  }
> = {
  vi: {
    autoAdding: (count, kind) =>
      kind === 'vocabulary'
        ? `Đang tự động thêm ${count} mục từ vựng vào Notebook...`
        : `Đang tự động thêm ${count} câu phụ đề vào Notebook...`,
    openHomeHint: (kind) =>
      kind === 'vocabulary'
        ? 'Hãy mở cuốn Notebook Từ vựng của bạn trước.'
        : 'Hãy mở cuốn Notebook mặc định của bạn trước.',
    openingAddSource: 'Đang mở hộp thoại Thêm nguồn...',
    uploadingSource: (kind) =>
      kind === 'vocabulary' ? 'Đang tải nguồn từ vựng lên...' : 'Đang tải nguồn phụ đề lên...',
    uploadSuccess: (kind) =>
      kind === 'vocabulary'
        ? 'Đã tự động thêm nguồn từ vựng vào Notebook thành công!'
        : 'Đã tự động thêm nguồn phụ đề vào Notebook thành công!',
    fillingCopiedText: 'Đang điền vào mục Văn bản đã sao chép...',
    autoTimeout: 'Quá trình tự động tải nguồn bị gián đoạn hoặc hết thời gian chờ.',
    openTextareaFail: 'Không tự mở được ô nhập văn bản của NotebookLM.',
    pasteSuccess: (kind) =>
      kind === 'vocabulary'
        ? 'Đã tự động dán và lưu nguồn từ vựng vào Notebook thành công!'
        : 'Đã tự động dán và lưu nguồn phụ đề vào Notebook thành công!',
    submitNotActivated: 'Đã điền chữ nhưng nút Lưu/Insert của NotebookLM chưa tự kích hoạt.',
    fallbackMessage: (reason) =>
      `${reason ? `${reason} ` : ''}Toàn bộ nội dung đã được sao chép vào bộ nhớ (Clipboard). Bấm + Thêm nguồn → Văn bản đã sao chép (Copied text) rồi nhấn Cmd+V (Ctrl+V) để dán.`,
    errorMessage: (detail, copied, kind = 'captions') =>
      `Lỗi khi tự động gửi ${kind === 'vocabulary' ? 'từ vựng ' : ''}sang NotebookLM${detail ? ` (${detail})` : ''}. ` +
      (copied
        ? 'Nội dung đã được sao chép sẵn vào bộ nhớ (Clipboard) — nhấn Cmd+V (Ctrl+V) để dán thủ công.'
        : kind === 'vocabulary'
          ? 'Vui lòng bấm Sao chép lại trong tab Từ vựng của Side Panel.'
          : 'Vui lòng bấm Sao chép lại hoặc Tải file .txt trong Side Panel.')
  },
  en: {
    autoAdding: (count, kind) =>
      kind === 'vocabulary'
        ? `Automatically adding ${count} vocabulary items to Notebook...`
        : `Automatically adding ${count} caption segments to Notebook...`,
    openHomeHint: (kind) =>
      kind === 'vocabulary'
        ? 'Open your Vocabulary Notebook first.'
        : 'Open your default Notebook first.',
    openingAddSource: 'Opening Add source dialog...',
    uploadingSource: (kind) =>
      kind === 'vocabulary' ? 'Uploading vocabulary source...' : 'Uploading caption source...',
    uploadSuccess: (kind) =>
      kind === 'vocabulary'
        ? 'Vocabulary source added to Notebook automatically!'
        : 'Caption source added to Notebook automatically!',
    fillingCopiedText: 'Filling Copied text input...',
    autoTimeout: 'Automatic source upload was interrupted or timed out.',
    openTextareaFail: 'Could not open NotebookLM text input automatically.',
    pasteSuccess: (kind) =>
      kind === 'vocabulary'
        ? 'Vocabulary source pasted and saved to Notebook automatically!'
        : 'Caption source pasted and saved to Notebook automatically!',
    submitNotActivated: 'Text filled, but NotebookLM Insert/Save button did not activate.',
    fallbackMessage: (reason) =>
      `${reason ? `${reason} ` : ''}Content copied to clipboard. Click + Add source → Copied text and press Cmd+V (Ctrl+V) to paste.`,
    errorMessage: (detail, copied, kind = 'captions') =>
      `Error while exporting ${kind === 'vocabulary' ? 'vocabulary ' : ''}to NotebookLM${detail ? ` (${detail})` : ''}. ` +
      (copied
        ? 'Content was copied to your clipboard — press Cmd+V (Ctrl+V) to paste manually.'
        : kind === 'vocabulary'
          ? 'Please click Retry Copy in the Side Panel Vocabulary tab.'
          : 'Please click Retry Copy or Download .txt in the Side Panel.')
  }
};

function resolveNotebookLocale(
  payload?: PendingNotebookLMPayload,
  explicitLocale?: UiLocale
): 'vi' | 'en' {
  const candidate = explicitLocale ?? payload?.exportOptions?.locale ?? activeUiLocale;
  return candidate === 'en' ? 'en' : 'vi';
}

function resolvePayloadKind(payload: PendingNotebookLMPayload): NotebookExportKind {
  return payload.kind === 'vocabulary' ? 'vocabulary' : 'captions';
}

async function emitExportStatus(
  payload: PendingNotebookLMPayload,
  state: NotebookExportStatus['state'],
  message: string
): Promise<void> {
  const status: NotebookExportStatus = {
    payloadId: payload.id,
    kind: resolvePayloadKind(payload),
    state,
    message,
    timestamp: Date.now()
  };
  try {
    await chrome.runtime.sendMessage({
      type: 'NOTEBOOK_EXPORT_STATUS',
      status
    });
  } catch {
    // Ignore errors when the Side Panel or background listener is closed.
  }
}

export function isInsideNotebookPage(pathname = window.location.pathname): boolean {
  return /\/(?:u\/\d+\/)?notebook\/[a-zA-Z0-9_-]+/.test(pathname);
}

function getCurrentNotebookCleanUrl(): string {
  return window.location.origin + window.location.pathname;
}

async function initNotebookLMContent(): Promise<void> {
  scheduleNotebookDiscovery();

  const res = await chrome.runtime.sendMessage({ type: 'GET_NOTEBOOK_STATE' });
  const payload = res?.payload as PendingNotebookLMPayload | null | undefined;
  const uiLocale = res?.uiLocale as UiLocale | undefined;
  if (uiLocale === 'en' || uiLocale === 'vi') {
    activeUiLocale = uiLocale;
  }
  if (!payload) return;

  const locale = resolveNotebookLocale(payload, uiLocale);
  await runAutoFlowWithFallback(payload, locale);
}

/**
 * Silently attempts automatic submission into NotebookLM and reports progress,
 * success, manual-paste fallback, or errors to the Side Panel via NOTEBOOK_EXPORT_STATUS.
 */
export async function runAutoFlowWithFallback(
  payload: PendingNotebookLMPayload,
  explicitLocale?: UiLocale
): Promise<void> {
  if (isAutomating) return;
  isAutomating = true;
  const locale = resolveNotebookLocale(payload, explicitLocale);
  const strings = NB_STRINGS[locale];
  const kind = resolvePayloadKind(payload);

  try {
    // Always pre-copy to clipboard right away as safety net.
    await safeWriteClipboard(payload.content);

    if (isInsideNotebookPage()) {
      await emitExportStatus(payload, 'progress', strings.autoAdding(payload.segmentCount, kind));
      const inserted = await waitForNotebookAndInsert(payload, 9500, locale, (msg) => {
        void emitExportStatus(payload, 'progress', msg);
      });
      if (inserted.ok) {
        await emitExportStatus(payload, 'success', inserted.message);
        await chrome.runtime.sendMessage({ type: 'CLEAR_NOTEBOOK_PAYLOAD' }).catch(() => {});
      } else {
        await safeWriteClipboard(payload.content);
        await emitExportStatus(payload, 'fallback', strings.fallbackMessage(inserted.message));
      }
      return;
    }

    // User landed on the dashboard without a specific notebook open.
    await emitExportStatus(payload, 'fallback', strings.fallbackMessage(strings.openHomeHint(kind)));
  } catch (err) {
    const copied = await safeWriteClipboard(payload.content);
    const detail = err instanceof Error ? err.message : String(err || '');
    await emitExportStatus(payload, 'error', strings.errorMessage(detail, copied, kind));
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

  // On NotebookLM dashboard, <a> is often an empty overlay link inside a project card or table row.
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
      // Never overwrite an already-discovered real title with a fallback `Notebook (xxxx)` ID.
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
        d.querySelector('textarea, input[type="file"], mat-chip, button') !== null
    ) || null
  );
}

async function waitForNotebookAndInsert(
  payload: PendingNotebookLMPayload,
  timeoutMs: number,
  locale: 'vi' | 'en',
  onProgress: (msg: string) => void
): Promise<{ ok: boolean; message: string }> {
  const strings = NB_STRINGS[locale];
  const kind = resolvePayloadKind(payload);
  const deadline = Date.now() + timeoutMs;
  let clickedAddSource = false;

  while (Date.now() < deadline) {
    await waitMs(550);
    if (!isInsideNotebookPage()) continue;

    let dialog = getOpenModalDialog();

    // New empty notebooks sometimes render the Add Sources panel inline (without mat-dialog-container).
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
        onProgress(strings.openingAddSource);
        addBtn.click();
        await waitMs(850);
        dialog = getOpenModalDialog();
      }
    }

    const activeContainer = dialog || (hasInlineUploadUi ? document.body : null);
    if (activeContainer) {
      const fileInput = findActiveFileInput(activeContainer);
      if (fileInput) {
        onProgress(strings.uploadingSource(kind));
        const verifiedUpload = await uploadViaFileInputVerified(
          fileInput,
          activeContainer,
          payload
        );
        if (verifiedUpload) {
          scheduleNotebookDiscovery();
          return {
            ok: true,
            message: strings.uploadSuccess(kind)
          };
        }
      }

      onProgress(strings.fillingCopiedText);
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
    if (!btn || !isVisible(btn)) continue;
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
  locale: 'vi' | 'en'
): Promise<{ ok: boolean; message: string }> {
  const strings = NB_STRINGS[locale];
  const kind = resolvePayloadKind(payload);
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
      await waitMs(400);
      return {
        ok: true,
        message: strings.pasteSuccess(kind)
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

if (typeof window !== 'undefined' && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  initNotebookLMContent().catch(() => {});

  let lastPath = window.location.pathname;
  setInterval(() => {
    if (window.location.pathname !== lastPath) {
      lastPath = window.location.pathname;
      initNotebookLMContent().catch(() => {});
    }
  }, 800);

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== 'NOTEBOOK_PAYLOAD_UPDATED') return;
    isAutomating = false;
    initNotebookLMContent().catch(() => {});
  });
}
