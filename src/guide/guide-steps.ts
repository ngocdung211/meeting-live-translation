import { DINGMEI_EXAMPLE, type GuideCopy, type GuideLocale } from './guide-i18n';

export type GuideStep = 1 | 2 | 3 | 4 | 5;

export interface GuideViewState {
  locale: GuideLocale;
  currentStep: GuideStep;
  completed: boolean;
  siteAccessGranted: boolean;
  geminiConsentGranted: boolean;
  siteAccessError: string;
  consentError: string;
  vocabError: string;
  readingPinyin: boolean;
  readingHanViet: boolean;
  readingCharMode: boolean;
  cardPinyin: boolean;
  cardHanViet: boolean;
  cardCharMode: boolean;
  floatingIconVisible: boolean;
  studyCardOpen: boolean;
  offlinePopupOpen: boolean;
  altDown: boolean;
  shiftDown: boolean;
  altLabel: string;
  savedWords: Set<string>;
}

export interface GuideViewActions {
  onGrantSites(): void;
  onGrantConsent(): void;
  onToggleReading(key: 'pinyin' | 'hanViet' | 'charMode'): void;
  onToggleCardReading(key: 'pinyin' | 'hanViet' | 'charMode'): void;
  onSelectionInsideSentence(): void;
  onOpenGeminiCard(): void;
  onOpenOfflinePopup(): void;
  onSaveVocab(word: string): void;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderAnnotatedTokens(
  container: HTMLElement,
  opts: { pinyin: boolean; hanViet: boolean; charMode: boolean },
  onHoverDingmei?: (e: MouseEvent) => void
): void {
  container.replaceChildren();
  for (const tok of DINGMEI_EXAMPLE.tokens) {
    if (tok.punct) {
      container.appendChild(el('span', 'reading-token punct', tok.text));
      continue;
    }
    if (opts.charMode && tok.chars?.length) {
      for (const ch of tok.chars) {
        const wrap = el('span', 'reading-token char');
        if (tok.highlight) wrap.dataset.highlight = 'true';
        if (opts.pinyin) wrap.appendChild(el('span', 'tok-py', ch.py));
        if (opts.hanViet) wrap.appendChild(el('span', 'tok-hv', ch.hv));
        wrap.appendChild(el('span', 'tok-han', ch.ch));
        if (tok.highlight && onHoverDingmei) wrap.addEventListener('mouseenter', onHoverDingmei);
        container.appendChild(wrap);
      }
      continue;
    }
    const wrap = el('span', 'reading-token');
    if (tok.highlight) wrap.dataset.highlight = 'true';
    if (opts.pinyin && tok.pinyin) wrap.appendChild(el('span', 'tok-py', tok.pinyin));
    if (opts.hanViet && tok.hanViet) wrap.appendChild(el('span', 'tok-hv', tok.hanViet));
    wrap.appendChild(el('span', 'tok-han', tok.text));
    if (tok.highlight && onHoverDingmei) wrap.addEventListener('mouseenter', onHoverDingmei);
    container.appendChild(wrap);
  }
}

function buildReadingPills(
  copy: GuideCopy,
  state: { pinyin: boolean; hanViet: boolean; charMode: boolean },
  ids: { py: string; hv: string; ch: string },
  onToggle: (key: 'pinyin' | 'hanViet' | 'charMode') => void
): HTMLElement {
  const pills = el('div', 'reading-pills');
  const items: Array<{ key: 'pinyin' | 'hanViet' | 'charMode'; label: string; id: string; active: boolean }> = [
    { key: 'pinyin', label: copy.step2.pillPinyin, id: ids.py, active: state.pinyin },
    { key: 'hanViet', label: copy.step2.pillHanViet, id: ids.hv, active: state.hanViet },
    { key: 'charMode', label: copy.step2.pillChars, id: ids.ch, active: state.charMode }
  ];
  for (const item of items) {
    const btn = el('button', `pill-toggle${item.active ? ' active' : ''}`, item.label);
    btn.type = 'button';
    btn.id = item.id;
    btn.setAttribute('aria-pressed', String(item.active));
    btn.addEventListener('click', () => onToggle(item.key));
    pills.appendChild(btn);
  }
  return pills;
}

function stepShell(id: string, hidden: boolean, kicker: string, title: string, lead: string): HTMLElement {
  const panel = el('section', 'guide-step-panel');
  panel.id = id;
  panel.hidden = hidden;
  panel.append(
    el('span', 'guide-step-kicker', kicker),
    el('h2', 'guide-step-title', title),
    el('p', 'guide-step-lead', lead)
  );
  return panel;
}

export function buildStep1(copy: GuideCopy, st: GuideViewState, actions: GuideViewActions): HTMLElement {
  const panel = stepShell('guide-step-1', st.currentStep !== 1, copy.step1.kicker, copy.step1.title, copy.step1.lead);
  const grid = el('div', 'activation-grid');

  const siteCard = el('div', `feature-card${st.siteAccessGranted ? ' granted' : ''}`);
  const siteHead = el('div', 'feature-card-head');
  const siteBadge = el('span', `status-badge${st.siteAccessGranted ? ' ok' : ''}`, st.siteAccessGranted ? copy.step1.badgeGranted : copy.step1.badgePending);
  siteBadge.id = 'guide-site-access-badge';
  siteHead.append(el('h3', 'feature-card-title', copy.step1.siteTitle), siteBadge);
  const siteBtn = el('button', `btn ${st.siteAccessGranted ? 'btn-success' : 'btn-primary'}`, st.siteAccessGranted ? copy.step1.badgeGranted : copy.step1.siteBtn);
  siteBtn.type = 'button';
  siteBtn.id = 'guide-btn-grant-sites';
  siteBtn.disabled = st.siteAccessGranted;
  siteBtn.addEventListener('click', actions.onGrantSites);
  siteCard.append(siteHead, el('p', 'feature-card-desc', copy.step1.siteDesc), siteBtn);
  if (st.siteAccessError) siteCard.appendChild(el('p', 'inline-error', st.siteAccessError));
  siteCard.appendChild(el('p', 'feature-card-note', copy.step1.siteNote));

  const consentCard = el('div', `feature-card${st.geminiConsentGranted ? ' granted' : ''}`);
  const consentHead = el('div', 'feature-card-head');
  const consentBadge = el('span', `status-badge${st.geminiConsentGranted ? ' ok' : ''}`, st.geminiConsentGranted ? copy.step1.badgeGranted : copy.step1.badgePending);
  consentBadge.id = 'guide-consent-badge';
  consentHead.append(el('h3', 'feature-card-title', copy.step1.consentTitle), consentBadge);
  const consentBtn = el('button', `btn ${st.geminiConsentGranted ? 'btn-success' : 'btn-primary'}`, st.geminiConsentGranted ? copy.step1.badgeGranted : copy.step1.consentBtn);
  consentBtn.type = 'button';
  consentBtn.id = 'guide-btn-grant-consent';
  consentBtn.disabled = st.geminiConsentGranted;
  consentBtn.addEventListener('click', actions.onGrantConsent);
  consentCard.append(consentHead, el('p', 'feature-card-desc', copy.step1.consentDesc), consentBtn);
  if (st.consentError) consentCard.appendChild(el('p', 'inline-error', st.consentError));

  grid.append(siteCard, consentCard);
  panel.appendChild(grid);
  return panel;
}

export function buildStep2(copy: GuideCopy, st: GuideViewState, actions: GuideViewActions): HTMLElement {
  const panel = stepShell('guide-step-2', st.currentStep !== 2, copy.step2.kicker, copy.step2.title, copy.step2.lead);
  const social = el('div', 'social-card');
  const socialHead = el('div', 'social-card-header');
  const author = el('div', 'social-author');
  author.appendChild(el('span', 'social-avatar', '琳'));
  const meta = el('div');
  meta.append(el('div', 'social-author-name', copy.step2.authorName), el('div', 'social-author-meta', copy.step2.authorMeta));
  author.appendChild(meta);
  socialHead.append(
    author,
    buildReadingPills(
      copy,
      { pinyin: st.readingPinyin, hanViet: st.readingHanViet, charMode: st.readingCharMode },
      { py: 'guide-pill-py', hv: 'guide-pill-hv', ch: 'guide-pill-char' },
      actions.onToggleReading
    )
  );

  const sentenceWrap = el('div', 'social-sentence-wrap');
  const sentenceEl = el('div', 'social-sentence');
  sentenceEl.id = 'guide-sample-sentence';
  sentenceEl.lang = 'zh-Hans';
  renderAnnotatedTokens(
    sentenceEl,
    { pinyin: st.readingPinyin, hanViet: st.readingHanViet, charMode: st.readingCharMode },
    (e) => {
      if (e.altKey && e.shiftKey) actions.onOpenGeminiCard();
      else if (e.altKey) actions.onOpenOfflinePopup();
    }
  );
  sentenceEl.addEventListener('mouseenter', (e) => {
    if (e.altKey && e.shiftKey) actions.onOpenGeminiCard();
  });
  sentenceEl.addEventListener('mouseup', () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
    const inside = (typeof sel.containsNode === 'function' && sel.containsNode(sentenceEl, true)) ||
      (sel.anchorNode ? sentenceEl.contains(sel.anchorNode) : false);
    if (inside) actions.onSelectionInsideSentence();
  });

  const floatingBtn = el('button', 'floating-trigger-btn');
  floatingBtn.type = 'button';
  floatingBtn.id = 'guide-floating-icon';
  floatingBtn.hidden = !st.floatingIconVisible;
  const fImg = el('img');
  fImg.src = chrome.runtime?.getURL?.('icons/icon32.png') ?? 'icons/icon32.png';
  fImg.alt = '';
  floatingBtn.append(fImg, el('span', '', copy.step2.floatingLabel));
  floatingBtn.addEventListener('click', actions.onOpenGeminiCard);
  sentenceWrap.append(sentenceEl, floatingBtn);

  const actionsRow = el('div', 'social-actions-row');
  const oneClickBtn = el('button', 'btn btn-sky btn-sm', copy.step2.oneClickBtn);
  oneClickBtn.type = 'button';
  oneClickBtn.id = 'guide-btn-open-gemini-card';
  oneClickBtn.addEventListener('click', actions.onOpenGeminiCard);
  actionsRow.append(el('span', 'social-hint', copy.step2.selectionHint), oneClickBtn);

  const offlinePopup = el('div', 'offline-popup-preview');
  offlinePopup.id = 'guide-offline-popup';
  offlinePopup.hidden = !st.offlinePopupOpen;
  const offHead = el('div', 'offline-popup-head');
  offHead.append(el('span', 'offline-popup-word', '顶美'), el('span', 'offline-popup-py', 'dǐng měi'), el('span', 'offline-popup-badge', copy.step2.offlineBadge));
  offlinePopup.append(offHead, el('p', 'offline-popup-meaning', DINGMEI_EXAMPLE.vocab[0].meaning[st.locale]));

  const studyCard = el('div', 'gemini-study-card');
  studyCard.id = 'guide-gemini-card';
  studyCard.hidden = !st.studyCardOpen;
  const cardHead = el('div', 'gemini-card-header');
  const titleWrap = el('div', 'gemini-card-title-wrap');
  titleWrap.append(el('span', 'gemini-card-title', copy.step2.cardTitle), el('span', 'gemini-card-model', DINGMEI_EXAMPLE.modelBadge));
  cardHead.append(
    titleWrap,
    buildReadingPills(
      copy,
      { pinyin: st.cardPinyin, hanViet: st.cardHanViet, charMode: st.cardCharMode },
      { py: 'guide-card-pill-py', hv: 'guide-card-pill-hv', ch: 'guide-card-pill-char' },
      actions.onToggleCardReading
    )
  );
  const cardBody = el('div', 'gemini-card-body');
  const cardSrc = el('div', 'gemini-source-box');
  cardSrc.lang = 'zh-Hans';
  renderAnnotatedTokens(cardSrc, { pinyin: st.cardPinyin, hanViet: st.cardHanViet, charMode: st.cardCharMode });

  const vocabWrap = el('div');
  vocabWrap.appendChild(el('h3', 'gemini-section-label', copy.step2.vocabHeading));
  const vocabList = el('div', 'vocab-preview-list');
  for (const item of DINGMEI_EXAMPLE.vocab) {
    const row = el('div', 'vocab-preview-item');
    const vMeta = el('div', 'vocab-preview-meta');
    const wRow = el('div', 'vocab-preview-word-row');
    wRow.append(el('span', 'vocab-preview-word', item.word), el('span', 'vocab-preview-py', item.pinyin));
    vMeta.append(wRow, el('div', 'vocab-preview-meaning', item.meaning[st.locale]));
    const isSaved = st.savedWords.has(item.word);
    const saveBtn = el('button', `btn btn-sm${isSaved ? ' btn-success' : ' btn-primary'}`, isSaved ? copy.step2.savedBtn : copy.step2.saveBtn);
    saveBtn.type = 'button';
    saveBtn.dataset.saveVocab = item.word;
    saveBtn.disabled = isSaved;
    saveBtn.addEventListener('click', () => actions.onSaveVocab(item.word));
    row.append(vMeta, saveBtn);
    vocabList.appendChild(row);
  }
  vocabWrap.appendChild(vocabList);
  if (st.vocabError) vocabWrap.appendChild(el('p', 'inline-error', st.vocabError));

  const impliedBox = el('div', 'implied-callout');
  impliedBox.append(el('h3', 'gemini-section-label', copy.step2.impliedHeading), el('p', '', DINGMEI_EXAMPLE.impliedMeaning[st.locale]));
  cardBody.append(cardSrc, el('p', 'gemini-translation', DINGMEI_EXAMPLE.translation[st.locale]), vocabWrap, impliedBox);
  studyCard.append(cardHead, cardBody);
  social.append(socialHead, sentenceWrap, actionsRow, offlinePopup, studyCard);

  const strip = el('div', 'shortcut-strip');
  strip.id = 'guide-shortcut-strip';
  const alt1 = el('span', `keycap${st.altDown ? ' active' : ''}`, st.altLabel);
  alt1.dataset.keycap = 'alt';
  const kg1 = el('div', 'keycap-group');
  kg1.append(alt1, el('span', '', '+ Hover'));
  const d1 = el('div', 'shortcut-desc');
  d1.append(el('strong', '', copy.step2.shortcutHoverTitle), el('span', '', copy.step2.shortcutHoverDesc));
  const row1 = el('div', 'shortcut-row');
  row1.append(kg1, d1);

  const alt2 = el('span', `keycap${st.altDown ? ' active' : ''}`, st.altLabel);
  alt2.dataset.keycap = 'alt';
  const shiftCap = el('span', `keycap${st.shiftDown ? ' active' : ''}`, 'Shift');
  shiftCap.dataset.keycap = 'shift';
  const kg2 = el('div', 'keycap-group');
  kg2.append(alt2, el('span', '', '+'), shiftCap);
  const d2 = el('div', 'shortcut-desc');
  d2.append(el('strong', '', copy.step2.shortcutCardTitle), el('span', '', copy.step2.shortcutCardDesc));
  const row2 = el('div', 'shortcut-row');
  row2.append(kg2, d2);
  strip.append(row1, row2);

  panel.append(social, strip);
  return panel;
}

export function buildStep3(copy: GuideCopy, st: GuideViewState, actions: GuideViewActions): HTMLElement {
  const panel = stepShell('guide-step-3', st.currentStep !== 3, copy.step3.kicker, copy.step3.title, copy.step3.lead);
  const isSaved = st.savedWords.has('顶美');
  const hero = el('div', 'vocab-hero-card');
  const info = el('div');
  const wordRow = el('div', 'vocab-preview-word-row');
  wordRow.append(
    el('span', 'vocab-hero-word', '顶美'),
    el('span', 'vocab-preview-py', st.locale === 'vi' ? 'dǐng měi · đỉnh mỹ' : 'dǐng měi')
  );
  info.append(
    wordRow,
    el('div', 'vocab-hero-sub', DINGMEI_EXAMPLE.vocab[0].meaning[st.locale]),
    el('div', 'vocab-hero-context', `${copy.step3.contextLabel} ${DINGMEI_EXAMPLE.sentence}`)
  );
  const controls = el('div', 'reading-pills');
  const badge = el('span', `status-badge${isSaved ? ' ok' : ''}`, isSaved ? copy.step3.savedHeroBadge : copy.step3.pendingHeroBadge);
  badge.id = 'guide-step3-save-badge';
  const btn = el('button', `btn ${isSaved ? 'btn-success' : 'btn-primary'}`, isSaved ? copy.step2.savedBtn : copy.step3.saveHeroBtn);
  btn.type = 'button';
  btn.id = 'guide-step3-save-dingmei';
  btn.disabled = isSaved;
  btn.addEventListener('click', () => actions.onSaveVocab('顶美'));
  controls.append(badge, btn);
  hero.append(info, controls);
  panel.appendChild(hero);
  if (st.vocabError) panel.appendChild(el('p', 'inline-error', st.vocabError));

  const grid = el('div', 'showcase-grid');
  for (const card of copy.step3.cards) {
    const box = el('div', 'showcase-card');
    box.append(el('h3', '', card.title), el('p', '', card.desc));
    const chips = el('div', 'chip-row');
    for (const chip of card.chips) chips.appendChild(el('span', 'mini-chip', chip));
    box.appendChild(chips);
    grid.appendChild(box);
  }
  panel.appendChild(grid);
  return panel;
}

export function buildStep4(copy: GuideCopy, st: GuideViewState): HTMLElement {
  const panel = stepShell('guide-step-4', st.currentStep !== 4, copy.step4.kicker, copy.step4.title, copy.step4.lead);
  const platforms = el('div', 'platform-pills');
  for (const name of ['Google Meet', 'Microsoft Teams Web', 'Zoom Web Client', 'YouTube']) {
    platforms.appendChild(el('span', 'platform-pill', name));
  }
  const mock = el('div', 'caption-mock');
  const bar = el('div', 'caption-mock-bar');
  bar.append(el('span', '', copy.step4.mockStatus), el('span', '', 'Alt+W · PiP'));
  mock.append(bar, el('div', 'caption-mock-py', copy.step4.mockPy), el('div', 'caption-mock-zh', copy.step4.mockZh), el('div', 'caption-mock-tr', copy.step4.mockTr));
  const grid = el('div', 'walkthrough-grid-2');
  const c1 = el('div', 'showcase-card');
  c1.append(el('h3', '', copy.step4.pipTitle), el('p', '', copy.step4.pipDesc));
  const c2 = el('div', 'showcase-card');
  c2.append(el('h3', '', copy.step4.shortcutTitle), el('p', '', copy.step4.shortcutDesc));
  grid.append(c1, c2);
  panel.append(platforms, mock, grid);
  return panel;
}

export function buildStep5(copy: GuideCopy, st: GuideViewState): HTMLElement {
  const panel = stepShell('guide-step-5', st.currentStep !== 5, copy.step5.kicker, copy.step5.title, copy.step5.lead);
  const flow = el('div', 'nb-flow');
  const s1 = el('div', 'nb-step-card');
  s1.append(el('span', 'nb-step-badge', '1'), el('h3', 'feature-card-title', copy.step5.s1Title), el('p', 'feature-card-desc', copy.step5.s1Desc), el('div', 'nb-url-mock', copy.step5.s1Placeholder));
  const s2 = el('div', 'nb-step-card');
  s2.append(el('span', 'nb-step-badge', '2'), el('h3', 'feature-card-title', copy.step5.s2Title), el('p', 'feature-card-desc', copy.step5.s2Desc), el('span', 'nb-btn-mock', copy.step5.s2Btn));
  flow.append(s1, s2);
  panel.append(flow, el('div', 'nb-status-mock', copy.step5.statusMock));
  return panel;
}
