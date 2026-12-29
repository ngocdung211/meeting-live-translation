import {
  HAN_CHAR_RE,
  TRANS_BLOCK_ATTR,
  annotateSubtree,
  clearAllAnnotations,
  extractCleanSelectionText,
  extractCleanText,
  getCleanCopyTextForSelection,
  isExcludedElement,
  resetAnnotationRecords,
  toPinyinArray,
  toPinyinString
} from './dom-annotator';
import {
  DEFAULT_CONFIG,
  loadConfig,
  saveConfig,
  type Provider,
  type UserScriptConfig
} from './storage';
import { clearTranslationCache, httpRequest, translateText } from './translators';
import { createUserscriptUi, ensurePageStyles } from './ui-view';

export {
  DEFAULT_CONFIG,
  annotateSubtree,
  clearAllAnnotations,
  extractCleanText,
  httpRequest,
  loadConfig,
  saveConfig,
  toPinyinArray,
  toPinyinString,
  translateText,
  type Provider,
  type UserScriptConfig
};

let bootstrapped = false;
let copyAbort: AbortController | null = null;

export function resetUserscriptForTests(): void {
  bootstrapped = false;
  copyAbort?.abort();
  copyAbort = null;
  resetAnnotationRecords();
  clearTranslationCache();
}

export async function init(): Promise<void> {
  if (bootstrapped) return;
  bootstrapped = true;

  ensurePageStyles();
  const config = await loadConfig();

  let selectedText = '';
  let clearSelTimer: number | null = null;

  const onCopy = (event: Event) => {
    if (!config.pinyinEnabled) return;
    const clipboardEvent = event as ClipboardEvent;
    if (!clipboardEvent.clipboardData) return;
    const cleanText = getCleanCopyTextForSelection(window.getSelection(), event.target);
    if (cleanText === null) return;
    clipboardEvent.clipboardData.setData('text/plain', cleanText);
    event.preventDefault();
  };

  const syncCopySanitizer = () => {
    if (config.pinyinEnabled) {
      if (!copyAbort) {
        copyAbort = new AbortController();
        document.addEventListener('copy', onCopy, { signal: copyAbort.signal });
      }
    } else {
      copyAbort?.abort();
      copyAbort = null;
    }
  };

  const ui = createUserscriptUi(config, {
    onTogglePinyin: () => {
      config.pinyinEnabled = !config.pinyinEnabled;
      void saveConfig(config);
      ui.setPinyinActive(config.pinyinEnabled);
      syncCopySanitizer();
      if (config.pinyinEnabled) {
        if (document.body) annotateSubtree(document.body);
      } else {
        clearAllAnnotations();
      }
    },
    onToggleTapTranslate: () => {
      config.tapTranslateEnabled = !config.tapTranslateEnabled;
      void saveConfig(config);
      ui.setTapTranslateActive(config.tapTranslateEnabled);
    },
    onSaveSettings: (patch) => {
      config.provider = patch.provider;
      config.geminiApiKey = patch.geminiApiKey;
      config.geminiModel = patch.geminiModel;
      void saveConfig(config);
    },
    onTranslateSelection: (e) => {
      void triggerSelectionTranslate(e);
    }
  });
  syncCopySanitizer();

  const triggerSelectionTranslate = async (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    const text = selectedText || extractCleanSelectionText();
    if (!text) return;
    selectedText = '';
    ui.showSelectionButton(false);

    ui.showTranslationCard({
      title: config.provider === 'gemini' ? `Gemini (${config.geminiModel})` : 'Google Translate',
      original: text,
      pinyin: toPinyinString(text),
      result: 'Đang dịch...'
    });

    try {
      ui.updateTranslationResult(await translateText(text, config));
    } catch (err) {
      ui.updateTranslationResult(err instanceof Error ? err.message : 'Lỗi khi dịch.');
    }
  };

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
    ui.ensureMounted();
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

  // Selection-based translation (handles iOS Safari selection collapse on tap & strips <rt>)
  document.addEventListener('selectionchange', () => {
    const raw = extractCleanSelectionText();
    if (raw.length >= 2 && HAN_CHAR_RE.test(raw)) {
      if (clearSelTimer !== null) {
        window.clearTimeout(clearSelTimer);
        clearSelTimer = null;
      }
      selectedText = raw;
      ui.showSelectionButton(true);
    } else {
      if (clearSelTimer !== null) window.clearTimeout(clearSelTimer);
      clearSelTimer = window.setTimeout(() => {
        selectedText = '';
        ui.showSelectionButton(false);
      }, 300);
    }
  });

  // Tap-to-translate paragraph mode
  document.addEventListener(
    'click',
    async (e) => {
      if (!config.tapTranslateEnabled) return;
      if (e.composedPath().includes(ui.host)) return;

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
      const block = target.closest('div[dir="auto"], p') || target.closest('span[dir="auto"]');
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
        box.textContent = await translateText(cleanText, config);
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
