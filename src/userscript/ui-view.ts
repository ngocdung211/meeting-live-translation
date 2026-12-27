import { RUBY_ATTR, TRANS_BLOCK_ATTR, UI_HOST_ID } from './dom-annotator';
import type { Provider, UserScriptConfig } from './storage';

const PAGE_STYLE_ID = 'mbt-us-page-style';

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

export interface UserscriptUiCallbacks {
  onTogglePinyin: () => void;
  onToggleTapTranslate: () => void;
  onTranslateSelection: (event: Event) => void;
  onSaveSettings: (patch: Pick<UserScriptConfig, 'provider' | 'geminiApiKey' | 'geminiModel'>) => void;
}

export interface UserscriptUi {
  host: HTMLDivElement;
  ensureMounted: () => void;
  setPinyinActive: (active: boolean) => void;
  setTapTranslateActive: (active: boolean) => void;
  showSelectionButton: (visible: boolean) => void;
  showTranslationCard: (entry: {
    title: string;
    original: string;
    pinyin: string;
    result: string;
  }) => void;
  updateTranslationResult: (text: string) => void;
}

export function ensurePageStyles(): void {
  if (document.getElementById(PAGE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PAGE_STYLE_ID;
  style.textContent = PAGE_CSS;
  (document.head || document.documentElement).appendChild(style);
}

function createButton(className: string, text: string, ariaLabel?: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = text;
  if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
  return btn;
}

function createLabeledField(labelText: string, control: HTMLElement): HTMLDivElement {
  const field = document.createElement('div');
  field.className = 'mbt-us-field';
  const label = document.createElement('label');
  label.textContent = labelText;
  field.append(label, control);
  return field;
}

/**
 * Mounts all userscript controls inside a Shadow DOM host on document.documentElement
 * using DOM APIs exclusively (zero raw HTML parsing for Meta/Threads Trusted Types safety).
 */
export function createUserscriptUi(
  config: UserScriptConfig,
  callbacks: UserscriptUiCallbacks
): UserscriptUi {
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

  const pinyinBtn = createButton(`mbt-us-btn${config.pinyinEnabled ? ' active' : ''}`, '拼 Pinyin');
  const tapBtn = createButton(
    `mbt-us-btn${config.tapTranslateEnabled ? ' active' : ''}`,
    '译 Chạm dịch'
  );
  const settingsBtn = createButton('mbt-us-btn', '⚙️');
  bar.append(pinyinBtn, tapBtn, settingsBtn);
  floatWrap.appendChild(bar);

  // Selection pill
  const selBtn = createButton('mbt-us-sel-btn', 'Dịch đoạn đã chọn');

  // Translation result card
  const card = document.createElement('div');
  card.className = 'mbt-us-card';
  const cardHead = document.createElement('div');
  cardHead.className = 'mbt-us-card-head';
  const cardTitle = document.createElement('span');
  cardTitle.className = 'mbt-us-card-title';
  cardTitle.textContent = 'Bản dịch';
  const cardClose = createButton('mbt-us-close', '×', 'Đóng');
  cardHead.append(cardTitle, cardClose);

  const cardOrig = document.createElement('div');
  cardOrig.className = 'mbt-us-orig';
  const cardPy = document.createElement('div');
  cardPy.className = 'mbt-us-py';
  const cardRes = document.createElement('div');
  cardRes.className = 'mbt-us-res';
  card.append(cardHead, cardOrig, cardPy, cardRes);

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
  const modalClose = createButton('mbt-us-close', '×', 'Đóng');
  modalHead.append(modalTitle, modalClose);

  const providerSelect = document.createElement('select');
  const optGoogle = document.createElement('option');
  optGoogle.value = 'google';
  optGoogle.textContent = 'Google Translate (Miễn phí)';
  const optGemini = document.createElement('option');
  optGemini.value = 'gemini';
  optGemini.textContent = 'Gemini API (Dùng API Key)';
  providerSelect.append(optGoogle, optGemini);

  const keyInput = document.createElement('input');
  keyInput.type = 'password';
  keyInput.placeholder = 'AIza...';
  keyInput.autocomplete = 'off';

  const modelInput = document.createElement('input');
  modelInput.type = 'text';
  modelInput.placeholder = 'gemini-2.5-flash';

  const modalSave = createButton('mbt-us-save', 'Lưu cài đặt');
  modalBox.append(
    modalHead,
    createLabeledField('Nguồn dịch', providerSelect),
    createLabeledField('Gemini API Key', keyInput),
    createLabeledField('Gemini Model', modelInput),
    modalSave
  );
  modal.appendChild(modalBox);

  shadow.append(floatWrap, selBtn, card, modal);

  const ensureMounted = () => {
    ensurePageStyles();
    if (!host.isConnected && document.documentElement) {
      document.documentElement.appendChild(host);
    }
  };
  ensureMounted();

  cardClose.addEventListener('click', () => {
    card.style.display = 'none';
  });
  settingsBtn.addEventListener('click', () => {
    providerSelect.value = config.provider;
    keyInput.value = config.geminiApiKey;
    modelInput.value = config.geminiModel;
    modal.style.display = 'flex';
  });
  modalClose.addEventListener('click', () => {
    modal.style.display = 'none';
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.style.display = 'none';
  });
  modalSave.addEventListener('click', () => {
    callbacks.onSaveSettings({
      provider: (providerSelect.value as Provider) || 'google',
      geminiApiKey: keyInput.value.trim(),
      geminiModel: modelInput.value.trim() || 'gemini-2.5-flash'
    });
    modal.style.display = 'none';
  });
  pinyinBtn.addEventListener('click', callbacks.onTogglePinyin);
  tapBtn.addEventListener('click', callbacks.onToggleTapTranslate);
  selBtn.addEventListener('pointerdown', (e) => {
    // Prevent iOS Safari from collapsing the text selection before tap completes
    e.preventDefault();
  });
  selBtn.addEventListener('click', callbacks.onTranslateSelection);

  return {
    host,
    ensureMounted,
    setPinyinActive: (active) => {
      pinyinBtn.classList.toggle('active', active);
    },
    setTapTranslateActive: (active) => {
      tapBtn.classList.toggle('active', active);
    },
    showSelectionButton: (visible) => {
      selBtn.style.display = visible ? 'block' : 'none';
    },
    showTranslationCard: ({ title, original, pinyin, result }) => {
      cardTitle.textContent = title;
      cardOrig.textContent = original;
      cardPy.textContent = pinyin;
      cardRes.textContent = result;
      card.style.display = 'block';
    },
    updateTranslationResult: (text) => {
      cardRes.textContent = text;
    }
  };
}
