import { DINGMEI_EXAMPLE, GUIDE_COPY, resolveInitialGuideLocale } from '../guide/guide-i18n';
import type { UiLocale } from '../shared/types';
import type { WorkspaceStore } from './workspace-store';

export interface QuickStartViewHandle {
  applyLocale(locale: UiLocale): void;
}

export function openInteractiveGuide(): void {
  try {
    const url = chrome.runtime?.getURL?.('guide.html');
    if (url) {
      void chrome.tabs?.create?.({ url, active: true })?.catch?.(() => {});
    }
  } catch {
    // Ignore when extension tabs API is unavailable
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderQuickPreview(container: HTMLElement, uiLocale: UiLocale): void {
  const locale = resolveInitialGuideLocale(uiLocale);
  const copy = GUIDE_COPY[locale];
  container.replaceChildren();

  const header = el('div', 'quick-preview-head');
  header.append(
    el('span', 'quick-preview-badge', 'Gemini Translate'),
    el('span', 'quick-preview-src', DINGMEI_EXAMPLE.sentence)
  );

  const tr = el('p', 'quick-preview-tr', DINGMEI_EXAMPLE.translation[locale]);

  const vocabRow = el('div', 'quick-preview-vocab');
  for (const item of DINGMEI_EXAMPLE.vocab) {
    const chip = el('span', 'quick-preview-chip');
    chip.append(
      el('strong', '', item.word),
      el('span', 'quick-preview-py', ` ${item.pinyin}`),
      el('span', '', ` · ${item.meaning[locale]}`)
    );
    vocabRow.appendChild(chip);
  }

  const nuance = el('div', 'quick-preview-nuance');
  nuance.append(
    el('strong', '', `${copy.step2.impliedHeading}: `),
    el('span', '', DINGMEI_EXAMPLE.impliedMeaning[locale])
  );

  container.append(header, tr, vocabRow, nuance);
}

export function setupQuickStartView(store: WorkspaceStore): QuickStartViewHandle {
  const headerGuideBtn = document.getElementById('btn-open-guide');
  headerGuideBtn?.addEventListener('click', openInteractiveGuide);

  const guide = document.querySelector<HTMLDetailsElement>('#quick-start');
  const previewCard = document.getElementById('quick-dingmei-preview');
  const previewToggle = document.getElementById('quick-preview-toggle') as HTMLButtonElement | null;
  const openGuideBtn = document.getElementById('quick-open-guide');

  if (guide) {
    const preference = 'dunoQuickStartClosed';
    guide.open = !localStorage.getItem(preference);
    guide.addEventListener('toggle', () => {
      if (guide.open) localStorage.removeItem(preference);
      else localStorage.setItem(preference, '1');
    });
    document.getElementById('quick-skip')?.addEventListener('click', () => {
      guide.open = false;
      guide.querySelector('summary')?.focus();
    });
  }

  openGuideBtn?.addEventListener('click', openInteractiveGuide);

  if (previewToggle && previewCard) {
    previewToggle.setAttribute('aria-expanded', String(!previewCard.hidden));
    previewToggle.addEventListener('click', () => {
      const nextHidden = !previewCard.hidden;
      previewCard.hidden = nextHidden;
      previewToggle.setAttribute('aria-expanded', String(!nextHidden));
    });
  }

  const applyLocale = (locale: UiLocale): void => {
    if (previewCard) {
      renderQuickPreview(previewCard, locale);
    }
  };

  applyLocale(store.getLocale());
  return { applyLocale };
}
