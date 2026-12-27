import { pinyin } from 'pinyin-pro';
import { toSimplified1To1 } from '../shared/chinese-script';

// Minimal GM.* / GM_* declarations for Userscripts (iOS Safari) / Tampermonkey / Violentmonkey
interface GmXhrResponse {
  status: number;
  responseText: string;
}

interface GmXhrDetails {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  data?: string;
  timeout?: number;
  onload?: (res: GmXhrResponse) => void;
  onerror?: (err: unknown) => void;
  ontimeout?: () => void;
}

declare function GM_getValue<T>(key: string, defaultValue: T): T;
declare function GM_setValue<T>(key: string, value: T): void;
declare function GM_xmlhttpRequest(details: GmXhrDetails): unknown;
declare const GM:
  | {
      getValue?: <T>(key: string, defaultValue?: T) => Promise<T>;
      setValue?: (key: string, value: unknown) => Promise<void>;
      xmlHttpRequest?: (details: GmXhrDetails) => Promise<GmXhrResponse> | unknown;
    }
  | undefined;

type Provider = 'google' | 'gemini';

interface UserScriptConfig {
  pinyinEnabled: boolean;
  tapTranslateEnabled: boolean;
  provider: Provider;
  geminiApiKey: string;
  geminiModel: string;
  targetLang: string;
}

const DEFAULT_CONFIG: UserScriptConfig = {
  pinyinEnabled: true,
  tapTranslateEnabled: false,
  provider: 'google',
  geminiApiKey: '',
  geminiModel: 'gemini-2.5-flash',
  targetLang: 'vi'
};

const STORAGE_KEY = 'mbt_threads_pinyin_config_v1';
const RUBY_ATTR = 'data-mbt-us-ruby';
const WRAP_ATTR = 'data-mbt-us-wrap';
const TRANS_BLOCK_ATTR = 'data-mbt-us-trans';
const UI_HOST_ID = 'mbt-us-ui-host';
const PAGE_STYLE_ID = 'mbt-us-page-style';

const HAN_CHAR_RE = /\p{Script=Han}/u;
const HAN_RUN_RE = /(\p{Script=Han}+)/gu;

const EXCLUDED_SELECTOR = [
  'script',
  'style',
  'noscript',
  'textarea',
  'input',
  'select',
  'option',
  'button',
  'code',
  'pre',
  'svg',
  'ruby',
  'rt',
  'rp',
  '[contenteditable="true"]',
  `#${UI_HOST_ID}`,
  `[${TRANS_BLOCK_ATTR}="1"]`
].join(', ');

export function toPinyinArray(hanText: string): string[] {
  return pinyin(toSimplified1To1(hanText), { type: 'array', toneType: 'symbol' });
}

export function toPinyinString(text: string): string {
  return pinyin(toSimplified1To1(text), { toneType: 'symbol' });
}

// ---------------------------------------------------------------------------
// Storage helpers (Async GM.* for Safari Userscripts -> GM_* -> localStorage)
// ---------------------------------------------------------------------------

export async function loadConfig(): Promise<UserScriptConfig> {
  try {
    if (typeof GM !== 'undefined' && typeof GM?.getValue === 'function') {
      const raw = await GM.getValue<string>(STORAGE_KEY, '');
      if (raw && typeof raw === 'string') {
        return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
      }
    }
  } catch {
    // Fall through
  }
  try {
    if (typeof GM_getValue === 'function') {
      const raw = GM_getValue<string>(STORAGE_KEY, '');
      if (raw && typeof raw === 'string') {
        return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
      }
    }
  } catch {
    // Fall through
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
    }
  } catch {
    // Ignore (e.g. Safari Private Browsing)
  }
  return { ...DEFAULT_CONFIG };
}

export async function saveConfig(cfg: UserScriptConfig): Promise<void> {
  const serialized = JSON.stringify(cfg);
  try {
    if (typeof GM !== 'undefined' && typeof GM?.setValue === 'function') {
      await GM.setValue(STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore
  }
  try {
    if (typeof GM_setValue === 'function') {
      GM_setValue(STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore
  }
  try {
    localStorage.setItem(STORAGE_KEY, serialized);
  } catch {
    // Ignore
  }
}

// ---------------------------------------------------------------------------
// HTTP helper (Supports both Promise-based GM.xmlHttpRequest & callback GM_xmlhttpRequest)
// ---------------------------------------------------------------------------

export function httpRequest(options: {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; text: string }> {
  const gmXhr =
    typeof GM !== 'undefined' && typeof GM?.xmlHttpRequest === 'function'
      ? GM.xmlHttpRequest.bind(GM)
      : typeof GM_xmlhttpRequest === 'function'
        ? GM_xmlhttpRequest
        : null;

  if (gmXhr) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const doneResolve = (res: GmXhrResponse) => {
        if (settled) return;
        settled = true;
        resolve({ status: res.status ?? 200, text: res.responseText ?? '' });
      };
      const doneReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err || 'Network error')));
      };

      try {
        const maybePromise = gmXhr({
          method: options.method,
          url: options.url,
          headers: options.headers,
          data: options.body,
          timeout: 20000,
          onload: (res) => doneResolve(res),
          onerror: (err) => doneReject(err || new Error('Network error')),
          ontimeout: () => doneReject(new Error('Request timed out'))
        });

        if (
          maybePromise &&
          typeof (maybePromise as Promise<GmXhrResponse>).then === 'function'
        ) {
          (maybePromise as Promise<GmXhrResponse>).then(
            (res) => {
              if (res && typeof res.responseText === 'string') {
                doneResolve(res);
              }
            },
            (err) => doneReject(err)
          );
        }
      } catch (err) {
        doneReject(err);
      }
    });
  }

  return fetch(options.url, {
    method: options.method,
    headers: options.headers,
    body: options.body
  }).then(async (res) => ({ status: res.status, text: await res.text() }));
}

// ---------------------------------------------------------------------------
// Translation providers
// ---------------------------------------------------------------------------

const translationCache = new Map<string, string>();

async function translateWithGoogle(text: string, targetLang: string): Promise<string> {
  const url =
    'https://translate.googleapis.com/translate_a/single' +
    `?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;
  const res = await httpRequest({ method: 'GET', url });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Google Translate HTTP ${res.status}`);
  }
  const data = JSON.parse(res.text);
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('Unexpected Google Translate response');
  }
  return data[0]
    .map((chunk: unknown) => (Array.isArray(chunk) && typeof chunk[0] === 'string' ? chunk[0] : ''))
    .join('')
    .trim();
}

async function translateWithGemini(
  text: string,
  apiKey: string,
  model: string,
  targetLang: string
): Promise<string> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('Chưa nhập Gemini API key (mở ⚙️ để nhập).');
  }
  const cleanModel = (model || 'gemini-2.5-flash').trim();
  const langLabel = targetLang === 'vi' ? 'Vietnamese' : targetLang;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
  const prompt =
    `Translate the following social media post (Chinese) into natural ${langLabel}. ` +
    `Output ONLY the translation, no explanation or markdown.\n\n${text}`;

  const res = await httpRequest({
    method: 'POST',
    url,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2 }
    })
  });

  if (res.status < 200 || res.status >= 300) {
    let detail = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(res.text);
      if (parsed?.error?.message) detail = parsed.error.message;
    } catch {
      // Ignore
    }
    throw new Error(`Gemini lỗi: ${detail}`);
  }

  const parsed = JSON.parse(res.text);
  const translated = parsed?.candidates?.[0]?.content?.parts
    ?.map((p: { text?: string }) => p.text ?? '')
    .join('')
    .trim();
  if (!translated) {
    throw new Error('Gemini không trả về nội dung dịch.');
  }
  return translated;
}

async function translateText(text: string, cfg: UserScriptConfig): Promise<string> {
  const normalized = text.trim();
  if (!normalized) return '';
  const cacheKey = `${cfg.provider}:${cfg.geminiModel}:${cfg.targetLang}:${normalized}`;
  const cached = translationCache.get(cacheKey);
  if (cached) return cached;

  const result =
    cfg.provider === 'gemini'
      ? await translateWithGemini(normalized, cfg.geminiApiKey, cfg.geminiModel, cfg.targetLang)
      : await translateWithGoogle(normalized, cfg.targetLang);

  if (translationCache.size > 300) {
    const firstKey = translationCache.keys().next().value;
    if (firstKey) translationCache.delete(firstKey);
  }
  translationCache.set(cacheKey, result);
  return result;
}

// ---------------------------------------------------------------------------
// Pinyin DOM Annotator
// ---------------------------------------------------------------------------

interface AnnotationRecord {
  wrapper: HTMLSpanElement;
  originalText: string;
}

const annotatedRecords = new Set<AnnotationRecord>();

function isExcludedElement(el: Element | null): boolean {
  if (!el) return true;
  if (el.closest(EXCLUDED_SELECTOR)) return true;
  return false;
}

function buildRubyFragment(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let lastIndex = 0;

  for (const match of text.matchAll(HAN_RUN_RE)) {
    const run = match[0];
    const start = match.index ?? 0;
    if (start > lastIndex) {
      frag.appendChild(document.createTextNode(text.slice(lastIndex, start)));
    }
    const chars = Array.from(run);
    const pyList = toPinyinArray(run);

    for (let i = 0; i < chars.length; i++) {
      const ruby = document.createElement('ruby');
      ruby.setAttribute(RUBY_ATTR, '1');
      ruby.appendChild(document.createTextNode(chars[i]));
      const rt = document.createElement('rt');
      rt.textContent = pyList[i] ?? '';
      ruby.appendChild(rt);
      frag.appendChild(ruby);
    }
    lastIndex = start + run.length;
  }

  if (lastIndex < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
  return frag;
}

function annotateTextNode(textNode: Text): void {
  const value = textNode.nodeValue;
  if (!value || !HAN_CHAR_RE.test(value)) return;
  const parent = textNode.parentElement;
  if (!parent || isExcludedElement(parent)) return;
  if (parent.hasAttribute(WRAP_ATTR) || parent.closest(`[${WRAP_ATTR}="1"]`)) return;

  const wrapper = document.createElement('span');
  wrapper.setAttribute(WRAP_ATTR, '1');
  wrapper.appendChild(buildRubyFragment(value));
  parent.replaceChild(wrapper, textNode);
  annotatedRecords.add({ wrapper, originalText: value });
}

export function annotateSubtree(root: Node): void {
  if (!root.isConnected) return;
  if (root.nodeType === Node.TEXT_NODE) {
    annotateTextNode(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) {
    return;
  }
  if (root.nodeType === Node.ELEMENT_NODE && isExcludedElement(root as Element)) {
    return;
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current: Node | null;

  while ((current = walker.nextNode())) {
    const textNode = current as Text;
    const value = textNode.nodeValue;
    if (!value || !HAN_CHAR_RE.test(value)) continue;
    const parent = textNode.parentElement;
    if (!parent || isExcludedElement(parent)) continue;
    if (parent.hasAttribute(WRAP_ATTR) || parent.closest(`[${WRAP_ATTR}="1"]`)) continue;
    textNodes.push(textNode);
  }

  for (const textNode of textNodes) {
    annotateTextNode(textNode);
  }
}

export function clearAllAnnotations(): void {
  for (const rec of annotatedRecords) {
    if (rec.wrapper.isConnected && rec.wrapper.parentNode) {
      rec.wrapper.parentNode.replaceChild(document.createTextNode(rec.originalText), rec.wrapper);
    }
  }
  annotatedRecords.clear();
}

export function extractCleanText(root: Node): string {
  const clone = root.cloneNode(true) as Element | DocumentFragment;
  if ('querySelectorAll' in clone) {
    clone
      .querySelectorAll(`rt, rp, [${TRANS_BLOCK_ATTR}="1"]`)
      .forEach((n) => n.remove());
  }
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function extractCleanSelectionText(): string {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return '';
  try {
    const frag = sel.getRangeAt(0).cloneContents();
    return extractCleanText(frag);
  } catch {
    return sel.toString().trim();
  }
}

// ---------------------------------------------------------------------------
// Page Styles (for inline <ruby> and bilingual translation blocks in page DOM)
// ---------------------------------------------------------------------------

const PAGE_CSS = `
ruby[${RUBY_ATTR}="1"] {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  vertical-align: bottom;
  line-height: 1.2;
  margin-inline: 0.06em;
}
ruby[${RUBY_ATTR}="1"] > rt {
  order: -1;
  font-size: 0.62em;
  line-height: 1.1;
  font-weight: 500;
  color: inherit;
  opacity: 0.82;
  user-select: none;
  -webkit-user-select: none;
  pointer-events: none;
}
[${TRANS_BLOCK_ATTR}="1"] {
  display: block;
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(59, 130, 246, 0.14);
  border-left: 3px solid #3b82f6;
  font-size: 0.92em;
  line-height: 1.45;
  color: inherit;
  white-space: pre-wrap;
}
`;

// Isolated Shadow DOM CSS for Floating Bar, Selection Pill, Card & Settings Modal
const SHADOW_UI_CSS = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
*, *::before, *::after {
  box-sizing: border-box;
}
.mbt-us-float {
  position: fixed;
  right: 12px;
  bottom: calc(env(safe-area-inset-bottom, 0px) + 76px);
  z-index: 2147483640;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}
.mbt-us-bar {
  display: flex;
  gap: 6px;
  padding: 6px;
  border-radius: 999px;
  background: rgba(20, 20, 24, 0.9);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
  border: 1px solid rgba(255, 255, 255, 0.12);
}
.mbt-us-btn {
  appearance: none;
  -webkit-appearance: none;
  border: none;
  border-radius: 999px;
  padding: 7px 11px;
  font-size: 13px;
  line-height: 1.2;
  font-weight: 600;
  color: #e5e7eb;
  background: rgba(255, 255, 255, 0.1);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}
.mbt-us-btn.active {
  background: #2563eb;
  color: #ffffff;
}
.mbt-us-sel-btn {
  appearance: none;
  -webkit-appearance: none;
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  bottom: calc(env(safe-area-inset-bottom, 0px) + 132px);
  z-index: 2147483641;
  border: none;
  border-radius: 999px;
  padding: 9px 18px;
  font-size: 14px;
  line-height: 1.2;
  font-weight: 600;
  color: #fff;
  background: #2563eb;
  box-shadow: 0 6px 20px rgba(37, 99, 235, 0.45);
  cursor: pointer;
  display: none;
  touch-action: manipulation;
}
.mbt-us-card {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: calc(env(safe-area-inset-bottom, 0px) + 132px);
  max-height: 50vh;
  overflow-y: auto;
  z-index: 2147483642;
  background: #18181b;
  color: #f4f4f5;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 14px;
  padding: 14px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
  display: none;
}
.mbt-us-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  font-size: 12px;
  color: #a1a1aa;
}
.mbt-us-close {
  appearance: none;
  -webkit-appearance: none;
  border: none;
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  border-radius: 999px;
  width: 28px;
  height: 28px;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.mbt-us-orig {
  font-size: 14px;
  line-height: 1.5;
  color: #d4d4d8;
  margin-bottom: 8px;
  white-space: pre-wrap;
}
.mbt-us-py {
  font-size: 12px;
  line-height: 1.45;
  color: #93c5fd;
  margin-bottom: 8px;
}
.mbt-us-res {
  font-size: 15px;
  line-height: 1.5;
  color: #ffffff;
  font-weight: 500;
  white-space: pre-wrap;
}
.mbt-us-modal {
  position: fixed;
  inset: 0;
  z-index: 2147483645;
  background: rgba(0, 0, 0, 0.6);
  display: none;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.mbt-us-modal-box {
  width: 100%;
  max-width: 380px;
  background: #18181b;
  color: #f4f4f5;
  border-radius: 16px;
  padding: 16px;
  border: 1px solid rgba(255, 255, 255, 0.16);
}
.mbt-us-field {
  margin-bottom: 12px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 13px;
  color: #e4e4e7;
}
.mbt-us-field input,
.mbt-us-field select {
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: #27272a;
  color: #fff;
  font-size: 16px; /* >=16px prevents iOS Safari auto-zoom on focus */
}
.mbt-us-save {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  padding: 10px;
  border: none;
  border-radius: 10px;
  background: #2563eb;
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
`;

function ensurePageStyles(): void {
  if (document.getElementById(PAGE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PAGE_STYLE_ID;
  style.textContent = PAGE_CSS;
  (document.head || document.documentElement).appendChild(style);
}

// ---------------------------------------------------------------------------
// Main bootstrap
// ---------------------------------------------------------------------------

let bootstrapped = false;

export function resetUserscriptForTests(): void {
  bootstrapped = false;
  annotatedRecords.clear();
  translationCache.clear();
}

export async function init(): Promise<void> {
  if (bootstrapped) return;
  bootstrapped = true;

  ensurePageStyles();
  const config = await loadConfig();

  // Mount UI inside Shadow DOM on document.documentElement so React body hydration
  // and Threads global CSS resets never interfere with our controls.
  const host = document.createElement('div');
  host.id = UI_HOST_ID;
  const shadow = host.attachShadow({ mode: 'open' });

  const shadowStyle = document.createElement('style');
  shadowStyle.textContent = SHADOW_UI_CSS;
  shadow.appendChild(shadowStyle);

  // Floating bar
  const floatWrap = document.createElement('div');
  floatWrap.className = 'mbt-us-float';

  const bar = document.createElement('div');
  bar.className = 'mbt-us-bar';

  const pinyinBtn = document.createElement('button');
  pinyinBtn.type = 'button';
  pinyinBtn.className = `mbt-us-btn${config.pinyinEnabled ? ' active' : ''}`;
  pinyinBtn.textContent = '拼 Pinyin';

  const tapBtn = document.createElement('button');
  tapBtn.type = 'button';
  tapBtn.className = `mbt-us-btn${config.tapTranslateEnabled ? ' active' : ''}`;
  tapBtn.textContent = '译 Chạm dịch';

  const settingsBtn = document.createElement('button');
  settingsBtn.type = 'button';
  settingsBtn.className = 'mbt-us-btn';
  settingsBtn.textContent = '⚙️';

  bar.append(pinyinBtn, tapBtn, settingsBtn);
  floatWrap.appendChild(bar);

  // Selection "Dịch" button
  const selBtn = document.createElement('button');
  selBtn.type = 'button';
  selBtn.className = 'mbt-us-sel-btn';
  selBtn.textContent = 'Dịch đoạn đã chọn';

  // Translation result card
  const card = document.createElement('div');
  card.className = 'mbt-us-card';

  const cardHead = document.createElement('div');
  cardHead.className = 'mbt-us-card-head';
  const cardTitle = document.createElement('span');
  cardTitle.className = 'mbt-us-card-title';
  cardTitle.textContent = 'Bản dịch';
  const cardClose = document.createElement('button');
  cardClose.type = 'button';
  cardClose.className = 'mbt-us-close';
  cardClose.setAttribute('aria-label', 'Đóng');
  cardClose.textContent = '×';
  cardHead.append(cardTitle, cardClose);

  const cardOrig = document.createElement('div');
  cardOrig.className = 'mbt-us-orig';
  const cardPy = document.createElement('div');
  cardPy.className = 'mbt-us-py';
  const cardRes = document.createElement('div');
  cardRes.className = 'mbt-us-res';

  card.append(cardHead, cardOrig, cardPy, cardRes);
  cardClose.addEventListener('click', () => {
    card.style.display = 'none';
  });

  // Settings modal
  const modal = document.createElement('div');
  modal.className = 'mbt-us-modal';
  const modalBox = document.createElement('div');
  modalBox.className = 'mbt-us-modal-box';

  const modalHead = document.createElement('div');
  modalHead.className = 'mbt-us-card-head';
  const modalTitle = document.createElement('strong');
  modalTitle.style.color = '#fff';
  modalTitle.style.fontSize = '15px';
  modalTitle.textContent = 'Cài đặt Threads Pinyin & Dịch';
  const modalClose = document.createElement('button');
  modalClose.type = 'button';
  modalClose.className = 'mbt-us-close';
  modalClose.setAttribute('aria-label', 'Đóng');
  modalClose.textContent = '×';
  modalHead.append(modalTitle, modalClose);

  const providerField = document.createElement('div');
  providerField.className = 'mbt-us-field';
  const providerLabel = document.createElement('label');
  providerLabel.textContent = 'Nguồn dịch';
  const providerSelect = document.createElement('select');
  const optGoogle = document.createElement('option');
  optGoogle.value = 'google';
  optGoogle.textContent = 'Google Translate (Miễn phí)';
  const optGemini = document.createElement('option');
  optGemini.value = 'gemini';
  optGemini.textContent = 'Gemini API (Dùng API Key)';
  providerSelect.append(optGoogle, optGemini);
  providerField.append(providerLabel, providerSelect);

  const keyField = document.createElement('div');
  keyField.className = 'mbt-us-field';
  const keyLabel = document.createElement('label');
  keyLabel.textContent = 'Gemini API Key';
  const keyInput = document.createElement('input');
  keyInput.type = 'password';
  keyInput.placeholder = 'AIza...';
  keyInput.autocomplete = 'off';
  keyField.append(keyLabel, keyInput);

  const modelField = document.createElement('div');
  modelField.className = 'mbt-us-field';
  const modelLabel = document.createElement('label');
  modelLabel.textContent = 'Gemini Model';
  const modelInput = document.createElement('input');
  modelInput.type = 'text';
  modelInput.placeholder = 'gemini-2.5-flash';
  modelField.append(modelLabel, modelInput);

  const modalSave = document.createElement('button');
  modalSave.type = 'button';
  modalSave.className = 'mbt-us-save';
  modalSave.textContent = 'Lưu cài đặt';

  modalBox.append(modalHead, providerField, keyField, modelField, modalSave);
  modal.appendChild(modalBox);

  shadow.append(floatWrap, selBtn, card, modal);
  document.documentElement.appendChild(host);

  const openModal = () => {
    providerSelect.value = config.provider;
    keyInput.value = config.geminiApiKey;
    modelInput.value = config.geminiModel;
    modal.style.display = 'flex';
  };
  modalClose.addEventListener('click', () => {
    modal.style.display = 'none';
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.style.display = 'none';
  });
  modalSave.addEventListener('click', () => {
    config.provider = (providerSelect.value as Provider) || 'google';
    config.geminiApiKey = keyInput.value.trim();
    config.geminiModel = modelInput.value.trim() || 'gemini-2.5-flash';
    void saveConfig(config);
    modal.style.display = 'none';
  });
  settingsBtn.addEventListener('click', openModal);

  // MutationObserver for infinite scroll & dynamic text updates
  const pendingNodes = new Set<Node>();
  let flushTimer: number | null = null;

  const scheduleFlush = () => {
    if (flushTimer !== null) return;
    flushTimer = window.setTimeout(() => {
      flushTimer = null;
      if (!config.pinyinEnabled) {
        pendingNodes.clear();
        return;
      }
      const batch = Array.from(pendingNodes);
      pendingNodes.clear();
      for (const node of batch) {
        if (node.isConnected) annotateSubtree(node);
      }
    }, 250);
  };

  const observer = new MutationObserver((mutations) => {
    if (!config.pinyinEnabled) return;
    for (const m of mutations) {
      if (m.type === 'characterData' && m.target.nodeType === Node.TEXT_NODE) {
        pendingNodes.add(m.target);
      } else if (m.type === 'childList') {
        for (const added of m.addedNodes) {
          if (added.nodeType === Node.ELEMENT_NODE || added.nodeType === Node.TEXT_NODE) {
            pendingNodes.add(added);
          }
        }
      }
    }
    if (pendingNodes.size > 0) scheduleFlush();
  });

  let observedBody: HTMLElement | null = null;
  const ensureObservedAndMounted = () => {
    ensurePageStyles();
    if (!host.isConnected && document.documentElement) {
      document.documentElement.appendChild(host);
    }
    if (document.body && document.body !== observedBody) {
      observer.disconnect();
      observedBody = document.body;
      observer.observe(observedBody, {
        childList: true,
        subtree: true,
        characterData: true
      });
      if (config.pinyinEnabled) {
        annotateSubtree(observedBody);
      }
    }
  };

  // Delay initial body scan slightly so React finishes SSR hydration first
  window.setTimeout(ensureObservedAndMounted, 350);
  window.setTimeout(() => {
    if (config.pinyinEnabled && document.body) annotateSubtree(document.body);
  }, 1500);
  window.setInterval(ensureObservedAndMounted, 2000);

  pinyinBtn.addEventListener('click', () => {
    config.pinyinEnabled = !config.pinyinEnabled;
    void saveConfig(config);
    pinyinBtn.classList.toggle('active', config.pinyinEnabled);
    if (config.pinyinEnabled) {
      if (document.body) annotateSubtree(document.body);
    } else {
      clearAllAnnotations();
    }
  });

  tapBtn.addEventListener('click', () => {
    config.tapTranslateEnabled = !config.tapTranslateEnabled;
    void saveConfig(config);
    tapBtn.classList.toggle('active', config.tapTranslateEnabled);
  });

  // Selection-based translation (handles iOS Safari selection collapse on tap & strips <rt>)
  let selectedText = '';
  let clearSelTimer: number | null = null;

  document.addEventListener('selectionchange', () => {
    const raw = extractCleanSelectionText();
    if (raw.length >= 2 && HAN_CHAR_RE.test(raw)) {
      if (clearSelTimer !== null) {
        window.clearTimeout(clearSelTimer);
        clearSelTimer = null;
      }
      selectedText = raw;
      selBtn.style.display = 'block';
    } else {
      if (clearSelTimer !== null) window.clearTimeout(clearSelTimer);
      clearSelTimer = window.setTimeout(() => {
        selectedText = '';
        selBtn.style.display = 'none';
      }, 300);
    }
  });

  const triggerSelectionTranslate = async (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    const text = selectedText || extractCleanSelectionText();
    if (!text) return;
    selectedText = '';
    selBtn.style.display = 'none';

    cardTitle.textContent =
      config.provider === 'gemini' ? `Gemini (${config.geminiModel})` : 'Google Translate';
    cardOrig.textContent = text;
    cardPy.textContent = toPinyinString(text);
    cardRes.textContent = 'Đang dịch...';
    card.style.display = 'block';

    try {
      const translated = await translateText(text, config);
      cardRes.textContent = translated;
    } catch (err) {
      cardRes.textContent = err instanceof Error ? err.message : 'Lỗi khi dịch.';
    }
  };

  selBtn.addEventListener('pointerdown', (e) => {
    // Prevent iOS Safari from collapsing the text selection before tap completes
    e.preventDefault();
  });
  selBtn.addEventListener('click', (e) => {
    void triggerSelectionTranslate(e);
  });

  // Tap-to-translate paragraph mode
  document.addEventListener(
    'click',
    async (e) => {
      if (!config.tapTranslateEnabled) return;
      const path = e.composedPath();
      if (path.includes(host)) return;

      const target = e.target as Element | null;
      if (!target) return;

      // Let clicks on existing translation block toggle it off
      const tappedTrans = target.closest(`[${TRANS_BLOCK_ATTR}="1"]`);
      if (tappedTrans) {
        e.preventDefault();
        e.stopPropagation();
        tappedTrans.remove();
        return;
      }

      // Prefer block-level post text container (div[dir="auto"] / p) over inline span[dir="auto"]
      const block =
        target.closest('div[dir="auto"], p') ||
        target.closest('span[dir="auto"]');
      if (!block || isExcludedElement(block)) return;

      const cleanText = extractCleanText(block);
      if (cleanText.length < 2 || !HAN_CHAR_RE.test(cleanText)) return;

      // Stop Threads from navigating away to the post detail page when tapping to translate
      e.preventDefault();
      e.stopPropagation();

      const existing = block.nextElementSibling;
      if (existing && existing.getAttribute(TRANS_BLOCK_ATTR) === '1') {
        existing.remove();
        return;
      }

      const box = document.createElement('div');
      box.setAttribute(TRANS_BLOCK_ATTR, '1');
      box.textContent = 'Đang dịch...';
      block.insertAdjacentElement('afterend', box);

      try {
        const translated = await translateText(cleanText, config);
        box.textContent = translated;
      } catch (err) {
        box.textContent = err instanceof Error ? err.message : 'Lỗi khi dịch.';
      }
    },
    true
  );
}

function safeInit(): void {
  if (!document.documentElement) {
    window.setTimeout(safeInit, 100);
    return;
  }
  init().catch((err) => {
    console.error('[Threads Pinyin Userscript] Init failed:', err);
  });
}

if (!(globalThis as { __MBT_US_NO_AUTO_INIT__?: boolean }).__MBT_US_NO_AUTO_INIT__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', safeInit, { once: true });
  } else {
    safeInit();
  }
}
