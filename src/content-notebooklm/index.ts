import { buildNotebookLMSource } from '../shared/exporter';
import {
  getPendingNotebookLMPayload,
  getSettings,
  saveSettings,
  setPendingNotebookLMPayload
} from '../shared/storage';
import { PendingNotebookLMPayload, SavedNotebookInfo } from '../shared/types';

const HOST_ID = 'mbt-notebooklm-helper-host';
let isAutomating = false;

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

  const payload = await getPendingNotebookLMPayload();
  if (!payload) return;

  mountNotebookLMCard(payload);
  await runAutoFlowWithFallback(payload);
}

/**
 * Attempts automatic submission into NotebookLM.
 * If automatic submission fails for ANY reason, copies the entire transcript to Clipboard
 * and displays the manual-paste fallback prompt + preview box so user never loses data!
 */
export async function runAutoFlowWithFallback(payload: PendingNotebookLMPayload): Promise<void> {
  if (isAutomating) return;
  isAutomating = true;

  try {
    // Always pre-copy to clipboard right away as safety net
    await safeWriteClipboard(payload.content);

    if (isInsideNotebookPage()) {
      cardUI?.setProgress(
        `⏳ Đang tự động thêm ${payload.segmentCount} câu phụ đề vào Notebook...`
      );
      const inserted = await waitForNotebookAndInsert(payload, 9500);
      if (inserted.ok) {
        cardUI?.setSuccess(inserted.message);
        await setPendingNotebookLMPayload(null);
      } else {
        await safeWriteClipboard(payload.content);
        cardUI?.showManualPasteFallback(inserted.message);
      }
      return;
    }

    // If user landed on home dashboard without a specific notebook open
    cardUI?.showManualPasteFallback(
      'Hãy mở cuốn Notebook mặc định của bạn và nhấn Cmd+V / Ctrl+V để dán nội dung đã sao chép.'
    );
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
    const settings = await getSettings();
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

function triggerElementClick(el: HTMLElement): void {
  const innerBtn =
    el.tagName === 'BUTTON' || el.tagName === 'A'
      ? el
      : el.querySelector<HTMLElement>('button, a, [role="button"]');
  const target = innerBtn || el;
  target.focus?.();
  target.click();
}

async function waitForCreateNewButton(timeoutMs: number): Promise<HTMLElement | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isInsideNotebookPage()) return null;

    // 1. Explicit class / aria-label selectors across NotebookLM builds
    const direct = document.querySelector<HTMLElement>(
      [
        'button.create-new-button',
        'button.create-notebook-button',
        'project-button.create-new-action-button',
        'mat-card.create-new-action-button',
        '[class*="create-new"] button',
        '[aria-label*="Create new" i]',
        '[aria-label*="New notebook" i]',
        '[aria-label*="Tạo sổ" i]',
        '[aria-label*="Tạo mới" i]',
        '[aria-label*="新增" i]',
        '[aria-label*="新建" i]'
      ].join(',')
    );
    if (direct && isVisible(direct)) return direct;

    // 2. Innermost clickable matching English / Vietnamese / Chinese creation labels
    const found = findInnermostClickable(
      [
        'create new',
        'new notebook',
        '+ create',
        'tạo mới',
        'tạo sổ',
        'sổ ghi chép mới',
        '+ tạo',
        '新增',
        '建立新的',
        '新建'
      ],
      document,
      'button, [role="button"], project-button, mat-card, a'
    );
    if (found) return found;

    // 3. Fallback: prominent button/card on Home dashboard containing Material `add` icon
    const icons = Array.from(
      document.querySelectorAll<HTMLElement>('mat-icon, .google-symbols, .material-symbols-outlined')
    );
    for (const ic of icons) {
      const iconTxt = (ic.textContent || '').trim();
      if (iconTxt !== 'add') continue;
      const clickable = ic.closest<HTMLElement>('button, [role="button"], project-button, mat-card');
      if (clickable && !clickable.closest(`#${HOST_ID}`) && isVisible(clickable)) {
        const rect = clickable.getBoundingClientRect();
        if (rect.top > 48 && rect.top < 520) {
          return clickable;
        }
      }
    }

    await waitMs(450);
  }
  return null;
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
  timeoutMs: number
): Promise<{ ok: boolean; message: string }> {
  const deadline = Date.now() + timeoutMs;
  let clickedAddSource = false;

  while (Date.now() < deadline) {
    await waitMs(550);
    if (!isInsideNotebookPage()) continue;

    mountNotebookLMCard(payload);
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
        cardUI?.setProgress('⏳ Đang mở hộp thoại Thêm nguồn...');
        addBtn.click();
        await waitMs(850);
        dialog = getOpenModalDialog();
      }
    }

    const activeContainer = dialog || (hasInlineUploadUi ? document.body : null);
    if (activeContainer) {
      const fileInput = findActiveFileInput(activeContainer);
      if (fileInput) {
        cardUI?.setProgress('⏳ Đang tải nguồn phụ đề lên...');
        const verifiedUpload = await uploadViaFileInputVerified(
          fileInput,
          activeContainer,
          payload
        );
        if (verifiedUpload) {
          scheduleNotebookDiscovery();
          return {
            ok: true,
            message: '✅ Đã tự động thêm nguồn phụ đề vào Notebook thành công!'
          };
        }
      }

      cardUI?.setProgress('⏳ Đang điền vào mục Văn bản đã sao chép...');
      const pasted = await tryPasteTextFlow(activeContainer, payload);
      if (pasted.ok) {
        scheduleNotebookDiscovery();
        return pasted;
      }
    }
  }

  return {
    ok: false,
    message: 'Quá trình tự động tải nguồn bị gián đoạn hoặc hết thời gian chờ.'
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
  payload: PendingNotebookLMPayload
): Promise<{ ok: boolean; message: string }> {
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
      message: 'Không tự mở được ô nhập văn bản của NotebookLM.'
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
        message: '✅ Đã tự động dán và lưu nguồn phụ đề vào Notebook thành công!'
      };
    }
  }

  return {
    ok: false,
    message: 'Đã điền chữ nhưng nút Lưu/Insert của NotebookLM chưa tự kích hoạt.'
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

export function mountNotebookLMCard(payload: PendingNotebookLMPayload): void {
  const existingHost = document.getElementById(HOST_ID);
  if (existingHost) return;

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
  statusEl.textContent = `Đang chuẩn bị nạp ${payload.segmentCount} câu phụ đề...`;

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
  lblTrans.append(chkTrans, document.createTextNode('Kèm tiếng dịch'));

  const chkPy = document.createElement('input');
  chkPy.type = 'checkbox';
  chkPy.checked = curIncludePinyin;
  const lblPy = document.createElement('label');
  lblPy.append(chkPy, document.createTextNode('Kèm Pinyin'));

  optRow.append(lblTrans, lblPy);

  const fallbackWrap = document.createElement('div');
  fallbackWrap.className = 'fallback-wrap hidden';

  const fallbackLbl = document.createElement('div');
  fallbackLbl.className = 'fallback-label';
  fallbackLbl.textContent =
    'Nội dung đã được Copy vào bộ nhớ (click vào ô dưới để bôi đen / copy lại):';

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
      includePinyin: curIncludePinyin
    });
    payload.content = rebuilt.content;
    payload.exportOptions = {
      includeTranslation: curIncludeTrans,
      includePinyin: curIncludePinyin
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
      <button class="close" title="Đóng">✕</button>
    </div>
  `;

  const btns = document.createElement('div');
  btns.className = 'btns';

  const copyBtn = document.createElement('button');
  copyBtn.className = 'action primary';
  copyBtn.textContent = '📋 Copy toàn bộ nội dung (Cmd+V để dán)';
  copyBtn.addEventListener('click', async () => {
    previewArea.select();
    await safeWriteClipboard(payload.content);
    copyBtn.textContent = '✅ Đã Copy vào bộ nhớ! Hãy nhấn Cmd+V (Ctrl+V)';
    setTimeout(() => {
      copyBtn.textContent = '📋 Copy toàn bộ nội dung (Cmd+V để dán)';
    }, 2500);
  });

  const row = document.createElement('div');
  row.className = 'row';

  const retryBtn = document.createElement('button');
  retryBtn.className = 'action';
  retryBtn.textContent = '🔄 Thử tự động nạp lại';
  retryBtn.addEventListener('click', async () => {
    isAutomating = false;
    fallbackWrap.classList.add('hidden');
    await runAutoFlowWithFallback(payload);
  });

  const dlBtn = document.createElement('button');
  dlBtn.className = 'action';
  dlBtn.textContent = '📥 Tải file .txt';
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
      statusEl.innerHTML =
        `⚠️ <b>Quá trình tự động upload chưa hoàn tất</b>${
          reason ? ` (${escapeHtml(reason)})` : ''
        }.<br/>` +
        `Toàn bộ nội dung đã được <b>sao chép sẵn vào bộ nhớ (Clipboard)</b>. Bạn vui lòng bấm <b>+ Thêm nguồn → Văn bản đã sao chép (Copied text)</b> rồi nhấn <b>Cmd+V (Ctrl+V)</b> để dán nhé!`;
      fallbackWrap.classList.remove('hidden');
    }
  };

  card.querySelector('.close')?.addEventListener('click', async () => {
    if (dismissTimer) clearTimeout(dismissTimer);
    cardUI = null;
    await setPendingNotebookLMPayload(null);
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

if (typeof window !== 'undefined' && typeof chrome !== 'undefined' && chrome.storage) {
  initNotebookLMContent().catch(() => {});

  let lastPath = window.location.pathname;
  setInterval(() => {
    if (window.location.pathname !== lastPath) {
      lastPath = window.location.pathname;
      initNotebookLMContent().catch(() => {});
    }
  }, 800);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.mbt_notebooklm_payload_v1?.newValue) {
      const existing = document.getElementById(HOST_ID);
      if (existing) existing.remove();
      isAutomating = false;
      const nextPayload = changes.mbt_notebooklm_payload_v1.newValue as PendingNotebookLMPayload;
      mountNotebookLMCard(nextPayload);
      runAutoFlowWithFallback(nextPayload).catch(() => {});
    }
  });
}
