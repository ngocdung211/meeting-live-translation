import { defaultLearningRuntimeClient } from '../shared/learning-runtime-client';
import { ALL_WEB_ORIGINS, defaultSitePermissions } from '../shared/site-permissions';
import {
  buildUnifiedConsentPatch,
  getSettings,
  isOnlineTranslationConsented,
  onSettingsChanged,
  saveSettings
} from '../shared/storage';
import type { ExtensionSettings } from '../shared/types';
import {
  buildSampleVocabInput,
  DINGMEI_EXAMPLE,
  GUIDE_COPY,
  type GuideLocale,
  isMacPlatform,
  resolveInitialGuideLocale
} from './guide-i18n';
import {
  buildStep1,
  buildStep2,
  buildStep3,
  buildStep4,
  buildStep5,
  el,
  type GuideStep,
  type GuideViewActions,
  type GuideViewState
} from './guide-steps';

export interface GuideHandle {
  dispose(): void;
}

const LOCALE_OPTIONS: ReadonlyArray<{ code: GuideLocale; label: string }> = [
  { code: 'vi', label: 'VI' },
  { code: 'en', label: 'EN' },
  { code: 'zh-TW', label: '繁中' }
];

export async function mountGuide(container: HTMLElement): Promise<GuideHandle> {
  let settings: ExtensionSettings = await getSettings();
  const state: GuideViewState = {
    locale: resolveInitialGuideLocale(settings.uiLocale),
    currentStep: 1,
    completed: false,
    siteAccessGranted: false,
    geminiConsentGranted: isOnlineTranslationConsented(settings),
    siteAccessError: '',
    consentError: '',
    vocabError: '',
    readingPinyin: true,
    readingHanViet: false,
    readingCharMode: false,
    cardPinyin: true,
    cardHanViet: false,
    cardCharMode: false,
    floatingIconVisible: false,
    studyCardOpen: false,
    offlinePopupOpen: false,
    altDown: false,
    shiftDown: false,
    altLabel: isMacPlatform() ? 'Option ⌥' : 'Alt',
    savedWords: new Set<string>()
  };
  const origins = [...ALL_WEB_ORIGINS];

  const checkSiteAccess = async (): Promise<void> => {
    try {
      state.siteAccessGranted = Boolean(await chrome.permissions?.contains?.({ origins }));
    } catch {
      state.siteAccessGranted = false;
    }
  };

  const checkInitialVocab = async (): Promise<void> => {
    try {
      const checked = await defaultLearningRuntimeClient.checkVocabulary({
        word: '顶美',
        simplified: '顶美',
        pinyin: 'dǐng měi',
        meaning: DINGMEI_EXAMPLE.vocab[0].meaning[state.locale]
      });
      if (checked?.saved) state.savedWords.add('顶美');
    } catch {
      // Ignore when background worker is unavailable
    }
  };

  await Promise.all([checkSiteAccess(), checkInitialVocab()]);

  const syncKeycaps = (): void => {
    container.querySelectorAll<HTMLElement>('[data-keycap="alt"]').forEach((c) => c.classList.toggle('active', state.altDown));
    container.querySelectorAll<HTMLElement>('[data-keycap="shift"]').forEach((c) => c.classList.toggle('active', state.shiftDown));
  };

  const handleSaveVocab = async (word: string): Promise<void> => {
    const entry = DINGMEI_EXAMPLE.vocab.find((v) => v.word === word);
    if (!entry) return;
    state.vocabError = '';
    try {
      const res = await defaultLearningRuntimeClient.saveVocabulary(buildSampleVocabInput(entry, state.locale));
      if (res.ok) state.savedWords.add(word);
      else state.vocabError = GUIDE_COPY[state.locale].step2.saveError;
    } catch {
      state.vocabError = GUIDE_COPY[state.locale].step2.saveError;
    }
    render();
  };

  const actions: GuideViewActions = {
    onGrantSites: () => {
      state.siteAccessError = '';
      void (async () => {
        try {
          const granted = Boolean(await chrome.permissions?.request?.({ origins }));
          state.siteAccessGranted = granted;
          if (granted) void defaultSitePermissions.syncWebLearningContentScript();
          else state.siteAccessError = GUIDE_COPY[state.locale].step1.permError;
        } catch {
          state.siteAccessError = GUIDE_COPY[state.locale].step1.permError;
        }
        render();
      })();
    },
    onGrantConsent: () => {
      state.consentError = '';
      void (async () => {
        try {
          const next = await saveSettings(
            buildUnifiedConsentPatch(true, settings.hostedAiBaseUrl?.trim() || undefined)
          );
          settings = next;
          state.geminiConsentGranted = isOnlineTranslationConsented(next);
        } catch {
          state.consentError = GUIDE_COPY[state.locale].step1.consentError;
        }
        render();
      })();
    },
    onToggleReading: (key) => {
      if (key === 'pinyin') state.readingPinyin = !state.readingPinyin;
      else if (key === 'hanViet') state.readingHanViet = !state.readingHanViet;
      else state.readingCharMode = !state.readingCharMode;
      render();
    },
    onToggleCardReading: (key) => {
      if (key === 'pinyin') state.cardPinyin = !state.cardPinyin;
      else if (key === 'hanViet') state.cardHanViet = !state.cardHanViet;
      else state.cardCharMode = !state.cardCharMode;
      render();
    },
    onSelectionInsideSentence: () => {
      state.floatingIconVisible = true;
      render();
    },
    onOpenGeminiCard: () => {
      state.studyCardOpen = true;
      state.floatingIconVisible = false;
      state.offlinePopupOpen = false;
      render();
    },
    onOpenOfflinePopup: () => {
      state.offlinePopupOpen = true;
      render();
    },
    onSaveVocab: (word) => {
      void handleSaveVocab(word);
    }
  };

  const buildHeader = (copy: (typeof GUIDE_COPY)[GuideLocale]): HTMLElement => {
    const header = el('header', 'guide-header');
    const brand = el('div', 'guide-brand');
    const icon = el('img', 'guide-brand-icon');
    icon.src = chrome.runtime?.getURL?.('icons/icon48.png') ?? 'icons/icon48.png';
    icon.alt = 'Duno';
    const textWrap = el('div', 'guide-brand-text');
    textWrap.append(el('h1', 'guide-brand-title', copy.brandTitle), el('p', 'guide-brand-subtitle', copy.brandSubtitle));
    brand.append(icon, textWrap);

    const langPill = el('div', 'guide-lang-pill');
    langPill.setAttribute('role', 'group');
    langPill.setAttribute('aria-label', 'Language');
    for (const opt of LOCALE_OPTIONS) {
      const btn = el('button', `guide-lang-btn${opt.code === state.locale ? ' active' : ''}`, opt.label);
      btn.type = 'button';
      btn.dataset.guideLang = opt.code;
      btn.setAttribute('aria-pressed', String(opt.code === state.locale));
      btn.addEventListener('click', () => {
        state.locale = opt.code;
        render();
        void saveSettings({ uiLocale: opt.code }).catch(() => {});
      });
      langPill.appendChild(btn);
    }
    header.append(brand, langPill);
    return header;
  };

  const buildRail = (copy: (typeof GUIDE_COPY)[GuideLocale]): HTMLElement => {
    const nav = el('nav', 'guide-rail');
    nav.setAttribute('aria-label', copy.brandTitle);
    copy.stepLabels.forEach((label, idx) => {
      const stepNum = (idx + 1) as GuideStep;
      const isCurrent = stepNum === state.currentStep;
      const btn = el('button', `guide-rail-btn${isCurrent ? ' active' : ''}${state.completed || stepNum < state.currentStep ? ' completed' : ''}`);
      btn.type = 'button';
      btn.dataset.guideStepNav = String(stepNum);
      if (isCurrent) btn.setAttribute('aria-current', 'step');
      btn.append(el('span', 'guide-rail-num', stepNum < state.currentStep || state.completed ? '✓' : String(stepNum)), el('span', 'guide-rail-label', label));
      btn.addEventListener('click', () => {
        state.currentStep = stepNum;
        render();
      });
      nav.appendChild(btn);
    });
    return nav;
  };

  const buildPopover = (copy: (typeof GUIDE_COPY)[GuideLocale]): HTMLElement => {
    const meta = copy.popovers[state.currentStep - 1];
    const pop = el('aside', 'guide-popover');
    pop.dataset.stepPopover = String(state.currentStep);
    const top = el('div', 'guide-popover-top');
    const skipBtn = el('button', 'guide-popover-skip', copy.skip);
    skipBtn.type = 'button';
    skipBtn.id = 'guide-btn-skip';
    skipBtn.addEventListener('click', () => {
      state.completed = true;
      state.currentStep = 5;
      render();
    });
    top.append(el('span', 'guide-popover-counter', `${state.currentStep}/5`), skipBtn);

    const actionRow = el('div', 'guide-popover-actions');
    const backBtn = el('button', 'btn', copy.back);
    backBtn.type = 'button';
    backBtn.id = 'guide-btn-back';
    backBtn.disabled = state.currentStep === 1;
    backBtn.addEventListener('click', () => {
      if (state.currentStep > 1) {
        state.currentStep = (state.currentStep - 1) as GuideStep;
        render();
      }
    });
    const nextBtn = el('button', 'btn btn-primary', state.currentStep === 5 ? copy.finish : copy.next);
    nextBtn.type = 'button';
    nextBtn.id = 'guide-btn-next';
    nextBtn.addEventListener('click', () => {
      if (state.currentStep < 5) state.currentStep = (state.currentStep + 1) as GuideStep;
      else state.completed = true;
      render();
    });
    actionRow.append(backBtn, nextBtn);

    const doneBanner = el('div', 'guide-complete-banner', copy.doneBanner);
    doneBanner.id = 'guide-complete-banner';
    doneBanner.hidden = !state.completed;
    pop.append(top, el('h3', 'guide-popover-title', meta.title), el('p', 'guide-popover-body', meta.body), el('p', 'guide-popover-tip', meta.tip), actionRow, doneBanner);
    return pop;
  };

  const render = (): void => {
    const copy = GUIDE_COPY[state.locale];
    document.documentElement.lang = state.locale === 'zh-TW' ? 'zh-Hant' : state.locale;
    document.title = copy.pageTitle;
    const stage = el('div', 'guide-stage');
    const main = el('main', 'guide-stage-main');
    main.append(
      buildStep1(copy, state, actions),
      buildStep2(copy, state, actions),
      buildStep3(copy, state, actions),
      buildStep4(copy, state),
      buildStep5(copy, state)
    );
    stage.append(main, buildPopover(copy));
    container.replaceChildren(buildHeader(copy), buildRail(copy), stage);
    syncKeycaps();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    const nextAlt = e.altKey || e.key === 'Alt';
    const nextShift = e.shiftKey || e.key === 'Shift';
    if (nextAlt !== state.altDown || nextShift !== state.shiftDown) {
      state.altDown = nextAlt;
      state.shiftDown = nextShift;
      syncKeycaps();
    }
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    const nextAlt = e.key === 'Alt' ? false : e.altKey;
    const nextShift = e.key === 'Shift' ? false : e.shiftKey;
    if (nextAlt !== state.altDown || nextShift !== state.shiftDown) {
      state.altDown = nextAlt;
      state.shiftDown = nextShift;
      syncKeycaps();
    }
  };
  const onBlur = (): void => {
    state.altDown = false;
    state.shiftDown = false;
    syncKeycaps();
  };
  let disposed = false;
  const onPermChanged = (): void => {
    void checkSiteAccess().then(() => {
      if (!disposed) render();
    });
  };
  const unsubSettings = onSettingsChanged((next) => {
    settings = next;
    state.geminiConsentGranted = isOnlineTranslationConsented(next);
    state.locale = resolveInitialGuideLocale(next.uiLocale);
    render();
  });

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  chrome.permissions?.onAdded?.addListener(onPermChanged);
  chrome.permissions?.onRemoved?.addListener(onPermChanged);
  render();

  return {
    dispose(): void {
      disposed = true;
      unsubSettings();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    }
  };
}

const autoRoot = typeof document !== 'undefined' ? document.getElementById('guide-app') : null;
if (autoRoot && autoRoot.dataset.autoInit === 'true' && typeof chrome !== 'undefined' && chrome.storage?.local) {
  void mountGuide(autoRoot).catch((err) => console.error('Guide init error:', err));
}
