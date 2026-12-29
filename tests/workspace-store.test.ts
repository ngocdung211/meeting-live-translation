// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type RuntimeMessage } from '../src/shared/types';
import { createVocabularyTab } from '../src/sidepanel/vocabulary-view';
import { createWorkspaceStore } from '../src/sidepanel/workspace-store';
import { getReadingModeForHost } from '../src/shared/types';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('WorkspaceStore', () => {
  it('defaults to showing every Chinese word and Pinyin reading mode', () => {
    expect(DEFAULT_SETTINGS.hidePinyinThreshold).toBe(0);
    expect(DEFAULT_SETTINGS.cardHanViet).toBe(false);
    expect(DEFAULT_SETTINGS.liveModel).toBe('gemini-3.1-flash-lite');
    expect(getReadingModeForHost(DEFAULT_SETTINGS, 'example.com')).toBe('pinyin');
    expect(getReadingModeForHost({ ...DEFAULT_SETTINGS, siteReadingModes: { 'example.com': 'both' } }, 'example.com')).toBe('both');
  });

  it('initializes with default settings, unsupported site state, and live tab', () => {
    const store = createWorkspaceStore();

    expect(store.getSettings()).toEqual(DEFAULT_SETTINGS);
    expect(store.getActiveSiteState()).toEqual({
      hostname: null,
      url: '',
      supported: false,
      tabId: null,
      hasSiteAccess: true,
      readingMode: 'off',
      blacklisted: false
    });
    expect(store.getActiveTab()).toBe('live');
    expect(store.getLocale()).toBe('vi');
  });

  it('notifies settings subscribers with next and previous values and supports unsubscribe', () => {
    const store = createWorkspaceStore();
    const seen: Array<{ nextLocale: string; prevLocale: string }> = [];
    const unsubscribe = store.subscribeSettings((next, prev) => {
      seen.push({ nextLocale: next.uiLocale, prevLocale: prev.uiLocale });
    });

    store.setSettings({ ...store.getSettings(), uiLocale: 'en' });
    unsubscribe();
    store.setSettings({ ...store.getSettings(), uiLocale: 'vi' });

    expect(seen).toEqual([{ nextLocale: 'en', prevLocale: 'vi' }]);
  });

  it('notifies active site and active tab subscribers cleanly', () => {
    const store = createWorkspaceStore();
    const siteListener = vi.fn();
    const tabListener = vi.fn();

    const unsubSite = store.subscribeActiveSite(siteListener);
    const unsubTab = store.subscribeActiveTab(tabListener);

    store.setActiveSiteState({
      hostname: 'zh.wikipedia.org',
      url: 'https://zh.wikipedia.org/wiki/台灣',
      supported: true,
      readingMode: 'pinyin',
      blacklisted: false
    });
    store.setActiveTab('translate');
    store.setActiveTab('translate'); // no-op when tab does not change

    expect(siteListener).toHaveBeenCalledTimes(1);
    expect(siteListener).toHaveBeenCalledWith(
      expect.objectContaining({ hostname: 'zh.wikipedia.org', readingMode: 'pinyin' }),
      expect.objectContaining({ hostname: null, supported: false })
    );
    expect(tabListener).toHaveBeenCalledTimes(1);
    expect(tabListener).toHaveBeenCalledWith('translate', 'live');

    unsubSite();
    unsubTab();
    store.setActiveTab('vocabulary');
    expect(tabListener).toHaveBeenCalledTimes(1);
  });

  it('resolves localized UI strings and reading mode labels from current settings locale', () => {
    const store = createWorkspaceStore({
      settings: { ...DEFAULT_SETTINGS, uiLocale: 'vi' }
    });

    expect(store.t('btnBlacklistSite')).toBe('Chặn trang');
    expect(store.readingModeLabel('both_char')).toBe('Cả hai · Từng chữ');

    store.setSettings({ ...store.getSettings(), uiLocale: 'en' });
    expect(store.t('btnBlacklistSite')).toBe('Blacklist');
    expect(store.readingModeLabel('han_viet')).toBe('Hán Việt');
    expect(store.readingModeLabel('off')).toBe('Off');
  });
});

describe('Deepened SidePanelTab controllers', () => {
  it('vocabulary tab lazy-loads on activate, tracks dirty updates while inactive, and re-renders on locale switch', async () => {
    document.body.innerHTML = `
      <input id="inp-vocab-search" />
      <button id="btn-vocab-export-json"></button>
      <button id="btn-vocab-export-csv"></button>
      <button id="btn-vocab-import-choose"></button>
      <input id="inp-vocab-import-file" type="file" />
      <input id="chk-vocab-capture-url" type="checkbox" />
      <span id="vocab-count-badge">0</span>
      <div id="vocab-status-notice" class="hidden"></div>
      <div id="vocab-import-preview" class="hidden"></div>
      <div id="vocab-list"></div>
    `;

    const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
      if (msg.type === 'VOCABULARY_LIST') {
        return {
          ok: true,
          items: [
            {
              id: 'v1',
              word: '潛力',
              traditional: '潛力',
              simplified: '潜力',
              pinyin: 'qiánlì',
              hanViet: 'tiềm lực',
              meaning: 'tiềm năng',
              contextSentence: '',
              createdAt: 1700000000000
            }
          ]
        };
      }
      return { ok: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const store = createWorkspaceStore({
      settings: { ...DEFAULT_SETTINGS, uiLocale: 'vi' },
      activeTab: 'live'
    });
    const vocabTab = createVocabularyTab(store);

    // Inactive VOCABULARY_UPDATED should mark dirty instead of fetching immediately
    vocabTab.onMessage?.({ type: 'VOCABULARY_UPDATED' } as RuntimeMessage, () => {});
    expect(sendMessage).not.toHaveBeenCalled();

    // First activation triggers lazy load
    store.setActiveTab('vocabulary');
    vocabTab.onActivate?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(document.getElementById('vocab-list')?.textContent).toContain('Xoá');
    expect(document.getElementById('vocab-list')?.textContent).not.toContain('Chi tiết');

    // Switch away, change locale, switch back -> re-renders without refetching
    store.setActiveTab('live');
    store.setSettings({ ...store.getSettings(), uiLocale: 'en' });
    vocabTab.onSettingsChanged?.(store.getSettings(), { ...DEFAULT_SETTINGS, uiLocale: 'vi' });
    vocabTab.onLocaleChanged?.('en');
    store.setActiveTab('vocabulary');
    vocabTab.onActivate?.();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(document.getElementById('vocab-list')?.textContent).toContain('Remove');
    expect(document.getElementById('vocab-list')?.textContent).not.toContain('Details');
  });
});
