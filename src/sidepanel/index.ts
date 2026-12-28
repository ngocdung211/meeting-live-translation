import {
  consumePendingDictionaryDetails,
  consumePendingPageTranslation,
  consumePendingSettingsFocus,
  getSettings,
  onSettingsChanged,
  saveSettings,
  setPendingPageTranslation
} from '../shared/storage';
import {
  type ExtensionSettings,
  getReadingModeForHost,
  isHostBlacklisted,
  type PendingSettingsFocusSection,
  type RuntimeMessage,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  type UiLocale
} from '../shared/types';
import { createCurrentSiteBar } from './current-site-bar';
import { createDictionaryTab } from './dictionary-view';
import { applyUiLocaleDom } from './i18n';
import {
  createLiveCaptionsTab,
  groupSegmentsForReading,
  safeCopyText
} from './live-captions-view';
import { createSettingsView, sortNotebooksForPicker } from './settings-view';
import { TranslateTabController } from './translate-view';
import { createVocabularyTab } from './vocabulary-view';
import {
  createWorkspaceStore,
  type SidePanelTab,
  type TopTabId
} from './workspace-store';

export { groupSegmentsForReading, safeCopyText, sortNotebooksForPicker };

function populateLanguageDropdowns(s: ExtensionSettings): void {
  const isEn = s.uiLocale === 'en';
  const srcSel = document.getElementById('sel-source-lang') as HTMLSelectElement;
  const tgtSel = document.getElementById('sel-target-lang') as HTMLSelectElement;

  srcSel.innerHTML = '';
  for (const lang of SOURCE_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = isEn ? lang.labelEn : lang.labelVi;
    srcSel.appendChild(opt);
  }
  srcSel.value = s.sourceLang || 'zh-TW';

  tgtSel.innerHTML = '';
  for (const lang of TARGET_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = isEn ? lang.labelEn : lang.labelVi;
    tgtSel.appendChild(opt);
  }
  tgtSel.value = s.targetLang || 'vi';
}

function wireTablistKeyboardNav(
  buttons: HTMLButtonElement[],
  onActivate: (btn: HTMLButtonElement) => void
): void {
  buttons.forEach((btn, idx) => {
    btn.addEventListener('keydown', (e) => {
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = buttons.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        const nextBtn = buttons[nextIdx];
        onActivate(nextBtn);
        nextBtn.focus();
      }
    });
  });
}

function createTranslateTabAdapter(controller: TranslateTabController): SidePanelTab {
  return {
    id: 'translate',
    onSettingsChanged(): void {
      controller.syncSettingsState();
    },
    onLocaleChanged(locale: UiLocale): void {
      controller.applyLocale(locale);
    },
    onMessage(msg: RuntimeMessage, sendResponse: (response?: unknown) => void): boolean | void {
      if (msg.type === 'SIDEPANEL_LOCAL_TRANSLATE') {
        controller
          .handleBackgroundLocalTranslate(
            msg.requestId,
            msg.text,
            msg.sourceLanguage,
            msg.targetLanguage,
            msg.locale
          )
          .then(sendResponse)
          .catch(() => sendResponse(undefined));
        return true;
      }
      if (
        msg.type === 'SIDEPANEL_CANCEL_PAGE_TRANSLATION' ||
        msg.type === 'CANCEL_PAGE_TRANSLATION'
      ) {
        controller.cancelBackgroundLocalTranslate(msg.requestId);
        return false;
      }
      if (msg.type === 'SIDEPANEL_CHECK_TRANSLATOR') {
        controller
          .handleBackgroundLocalCheck(msg.sourceLanguage, msg.targetLanguage)
          .then(sendResponse)
          .catch(() => sendResponse(undefined));
        return true;
      }
      if (msg.type === 'PAGE_TRANSLATION_REQUESTED') {
        setPendingPageTranslation(null).catch(() => {});
        controller.loadPendingTranslation(msg.payload).catch(() => {});
        return false;
      }
      return undefined;
    }
  };
}

function renderActiveTopTabDom(target: TopTabId): void {
  const topTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.top-tab'));
  const topPanels = Array.from(document.querySelectorAll<HTMLElement>('.top-panel'));

  topTabs.forEach((btn) => {
    const isActive = btn.dataset.topTab === target;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
    btn.tabIndex = isActive ? 0 : -1;
  });

  topPanels.forEach((panel) => {
    const isActive = panel.id === `top-panel-${target}`;
    panel.classList.toggle('active', isActive);
    panel.hidden = !isActive;
  });
}

function setupSubTabs(onCloseLookup: () => void, onOpenExport: () => void): void {
  const tabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('.tab-panel'));

  const activateSubTab = (btn: HTMLButtonElement) => {
    const target = btn.dataset.tab;
    if (target !== 'transcript') onCloseLookup();
    tabBtns.forEach((b) => {
      const isActive = b === btn;
      b.classList.toggle('active', isActive);
      b.setAttribute('aria-selected', String(isActive));
    });
    panels.forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
    if (target === 'export') onOpenExport();
  };

  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => activateSubTab(btn));
  });
  wireTablistKeyboardNav(tabBtns, activateSubTab);
}

/**
 * Bootstraps the Side Panel workspace shell, connecting WorkspaceStore, Current Site bar,
 * and all five tab controllers behind the uniform SidePanelTab interface.
 */
export async function bootstrapSidePanel(): Promise<void> {
  const initialSettings = await getSettings();
  const store = createWorkspaceStore({ settings: initialSettings, activeTab: 'live' });

  const currentSiteBar = createCurrentSiteBar(store);
  const settingsView = createSettingsView(store);
  const liveTab = createLiveCaptionsTab(store, {
    onNeedGroqKey: () => {
      if (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) {
        store.setActiveTab('live');
        const status = document.getElementById('lbl-live-status');
        if (status) {
          const locale = store.getLocale();
          status.textContent = locale === 'en'
            ? 'Microphone translation is unavailable in this release.'
            : navigator.language.toLowerCase().startsWith('zh')
              ? '此版本尚未提供麥克風翻譯。'
              : 'Dịch bằng mic chưa khả dụng trong phiên bản này.';
        }
        return;
      }
      store.setActiveTab('settings');
      const groqInp = document.getElementById('inp-groq-api-key') as HTMLInputElement | null;
      const groqRes = document.getElementById('groq-key-test-result');
      if (groqRes) {
        groqRes.textContent =
          store.getLocale() === 'en'
            ? 'Enter a free Groq API Key from console.groq.com/keys to use Mic'
            : 'Nhập Groq API Key miễn phí tại console.groq.com/keys để dùng Mic';
      }
      groqInp?.focus();
    }
  });
  const dictionaryTab = createDictionaryTab(store, {
    onActivateTab: () => store.setActiveTab('dictionary')
  });
  const translateController = new TranslateTabController({
    getSettings: () => store.getSettings(),
    saveSettings,
    copyText: safeCopyText,
    onActivateTranslateTab: () => store.setActiveTab('translate'),
    onOpenSettings: () => {
      store.setActiveTab('settings');
      settingsView.focusTranslationModeSetting();
    }
  });
  const translateTab = createTranslateTabAdapter(translateController);
  const vocabularyTab = createVocabularyTab(store, {
    onOpenDetails: (details) => dictionaryTab.openDetails(details)
  });

  const tabs: SidePanelTab[] = [
    liveTab,
    dictionaryTab,
    translateTab,
    vocabularyTab,
    settingsView
  ];
  const tabsById = new Map<TopTabId, SidePanelTab>(tabs.map((tab) => [tab.id, tab]));

  store.subscribeActiveTab((next, prev) => {
    tabsById.get(prev)?.onDeactivate?.();
    renderActiveTopTabDom(next);
    tabsById.get(next)?.onActivate?.();
  });

  const focusSettingsSection = (section: PendingSettingsFocusSection) => {
    store.setActiveTab('settings');
    if (section === 'ai') settingsView.focusAiSettings();
    else settingsView.focusTranslationModeSetting();
  };

  // Initial render and DOM wiring
  void liveTab.refreshReadings();
  applyUiLocaleDom(initialSettings.uiLocale || 'vi');
  populateLanguageDropdowns(initialSettings);
  settingsView.populate(initialSettings);
  currentSiteBar.render();
  settingsView.renderLivePreview();

  currentSiteBar.setup();
  const topTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.top-tab'));
  topTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setActiveTab((btn.dataset.topTab as TopTabId) || 'live');
    });
  });
  wireTablistKeyboardNav(topTabs, (nextBtn) => {
    store.setActiveTab((nextBtn.dataset.topTab as TopTabId) || 'live');
  });
  setupSubTabs(
    () => liveTab.closeLookup(),
    () => liveTab.updateExportButtonsState()
  );
  document.getElementById('btn-ui-lang')?.addEventListener('click', async () => {
    const nextLocale: UiLocale = store.getLocale() === 'en' ? 'vi' : 'en';
    await saveSettings({ uiLocale: nextLocale });
  });

  const guide = document.querySelector<HTMLDetailsElement>('#quick-start');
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
    document.getElementById('quick-word')?.addEventListener('click', () => {
      store.setActiveTab('dictionary');
      const input = document.querySelector<HTMLInputElement>('#inp-dict-search')!;
      if (!input.value.trim()) input.value = '潛力';
      document.getElementById('btn-dict-search')?.click();
      input.select();
    });
  }
  dictionaryTab.setup();
  vocabularyTab.setup();
  liveTab.setup();
  settingsView.setup();

  // Global settings sync (registered before async boot awaits so early user actions never miss fan-out)
  onSettingsChanged((next) => {
    const prev = store.getSettings();
    const localeChanged = next.uiLocale !== prev.uiLocale;
    store.setSettings(next);

    const currentSite = store.getActiveSiteState();
    if (currentSite.supported && currentSite.hostname) {
      store.setActiveSiteState({
        ...currentSite,
        readingMode: getReadingModeForHost(next, currentSite.hostname),
        blacklisted: isHostBlacklisted(next, currentSite.hostname)
      });
    }

    if (localeChanged) {
      const nextLocale = next.uiLocale || 'vi';
      applyUiLocaleDom(nextLocale);
      populateLanguageDropdowns(next);
      for (const tab of tabs) {
        tab.onLocaleChanged?.(nextLocale);
      }
    }

    for (const tab of tabs) {
      tab.onSettingsChanged?.(next, prev);
    }
  });

  // Consume any pending handoffs from content scripts / popups
  const pendingDetails = await consumePendingDictionaryDetails().catch(() => null);
  if (pendingDetails?.word) {
    dictionaryTab.openDetails(pendingDetails);
  }
  const pendingTranslation = await consumePendingPageTranslation().catch(() => null);
  if (pendingTranslation?.text) {
    await translateController.loadPendingTranslation(pendingTranslation);
  }
  const pendingSettingsFocus = await consumePendingSettingsFocus().catch(() => null);
  if (pendingSettingsFocus) {
    focusSettingsSection(pendingSettingsFocus);
  }

  // Hydrate active site state, session history, and meet status
  currentSiteBar.refresh().catch(() => {});
  chrome.tabs?.onActivated?.addListener(() => {
    currentSiteBar.refresh().catch(() => {});
  });
  chrome.tabs?.onUpdated?.addListener((_tabId, changeInfo, tab) => {
    if (tab?.active && (changeInfo.url || changeInfo.status === 'complete')) {
      currentSiteBar.refresh().catch(() => {});
    }
  });

  await liveTab.loadSessionState();
  liveTab.refreshMeetStatus().catch(() => {});

  // Runtime message fan-out

  chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
    currentSiteBar.onMessage(msg);
    let isAsync = false;
    for (const tab of tabs) {
      if (tab.onMessage?.(msg, sendResponse) === true) {
        isAsync = true;
      }
    }
    return isAsync;
  });
}

if (typeof chrome !== 'undefined' && chrome.storage?.local) {
  bootstrapSidePanel().catch((err) => console.error('SidePanel init error:', err));
}
