// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeMessage } from '../src/shared/types';

const loadSidePanelHtml = () =>
  readFileSync(resolve(__dirname, '../src/sidepanel/sidepanel.html'), 'utf8').replace(
    /<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g,
    ''
  );

interface StubOptions {
  initialSettings?: Record<string, unknown>;
  activeSiteState?: {
    hostname: string | null;
    url: string;
    supported: boolean;
    readingMode: import('../src/shared/types').ReadingMode;
    blacklisted: boolean;
  };
  onRuntimeMessage?: (msg: RuntimeMessage) => unknown;
}

function setupSidePanelEnvironment(options: StubOptions = {}) {
  const store: Record<string, unknown> = {
    mbt_settings_v1: options.initialSettings ?? {},
    mbt_gemma4_clean_v10: true
  };
  const storageListeners: Array<
    (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
  > = [];
  const runtimeListeners: Array<(msg: RuntimeMessage) => void> = [];
  const tabActivatedListeners: Array<() => void> = [];

  let siteState = options.activeSiteState ?? {
    hostname: 'zh.wikipedia.org',
    url: 'https://zh.wikipedia.org/wiki/台灣',
    supported: true,
    readingMode: 'off' as const,
    blacklisted: false
  };

  const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
    const custom = options.onRuntimeMessage?.(msg);
    if (custom !== undefined) return custom;

    switch (msg.type) {
      case 'GET_SESSION_STATE':
        return { ok: true, session: null, archive: [] };
      case 'GET_MEET_STATUS':
        return { ok: true, hasMeetTab: false, inRoom: false, captionDetected: false, meetingCode: '', platform: 'meet' };
      case 'GET_ACTIVE_SITE_STATE':
        return { ok: true, ...siteState };
      case 'SET_SITE_READING_MODE':
        siteState = {
          ...siteState,
          readingMode: siteState.blacklisted ? 'off' : msg.mode
        };
        return { ok: true, hostname: siteState.hostname, readingMode: siteState.readingMode, blacklisted: siteState.blacklisted };
      case 'SET_SITE_BLACKLIST':
        siteState = {
          ...siteState,
          blacklisted: msg.blacklisted,
          readingMode: msg.blacklisted ? 'off' : siteState.readingMode
        };
        return { ok: true, hostname: siteState.hostname, readingMode: siteState.readingMode, blacklisted: siteState.blacklisted };
      default:
        return { ok: true, archive: [] };
    }
  });

  const createTab = vi.fn(async () => ({ id: 99 }));
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          Object.fromEntries([keys].flat().map((k) => [k, structuredClone(store[k])])),
        set: async (fields: Record<string, unknown>) => {
          const changes: Record<string, chrome.storage.StorageChange> = {};
          for (const [k, v] of Object.entries(fields)) {
            changes[k] = { oldValue: store[k], newValue: structuredClone(v) };
            store[k] = structuredClone(v);
          }
          for (const cb of storageListeners) cb(changes, 'local');
        },
        remove: async (key: string) => {
          delete store[key];
        }
      },
      onChanged: {
        addListener: (cb: (typeof storageListeners)[number]) => storageListeners.push(cb),
        removeListener: () => {}
      }
    },
    tabs: {
      create: createTab,
      onActivated: { addListener: (cb: () => void) => tabActivatedListeners.push(cb) },
      onUpdated: { addListener: () => {} }
    },
    runtime: {
      getURL: (p: string) => 'chrome-extension://test/' + p,
      onMessage: { addListener: (cb: (msg: RuntimeMessage) => void) => runtimeListeners.push(cb) },
      sendMessage
    }
  });

  return {
    store,
    sendMessage,
    createTab,
    setSiteState: (next: typeof siteState) => {
      siteState = next;
    },
    triggerTabActivated: () => tabActivatedListeners.forEach((cb) => cb()),
    deliverRuntimeMessage: (msg: RuntimeMessage) => runtimeListeners.forEach((cb) => cb(msg))
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

describe('Side Panel Current Site Bar & Workspace', () => {
  it('displays active tab hostname and toggles Reading Mode and Site Blacklist controls', async () => {
    vi.useFakeTimers();
    const env = setupSidePanelEnvironment();
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const hostEl = document.getElementById('current-site-host')!;
    const blacklistBtn = document.getElementById('btn-site-blacklist') as HTMLButtonElement;
    const pinyinBtn = document.querySelector<HTMLButtonElement>(
      '[data-reading-mode="pinyin"]'
    )!;
    const hanVietBtn = document.querySelector<HTMLButtonElement>(
      '[data-reading-mode="han_viet"]'
    )!;
    const offBtn = document.querySelector<HTMLButtonElement>('[data-reading-mode="off"]')!;

    expect(hostEl.textContent).toBe('zh.wikipedia.org');
    expect(blacklistBtn.disabled).toBe(false);
    expect(blacklistBtn.getAttribute('aria-pressed')).toBe('false');
    expect(offBtn.getAttribute('aria-pressed')).toBe('true');

    const dropdown = document.querySelector<HTMLDetailsElement>('.site-bar-reading')!;
    const choice = document.getElementById('current-reading-mode')!;
    expect(choice.textContent).toBe('Tắt');
    dropdown.open = true;
    pinyinBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'SET_SITE_READING_MODE',
      hostname: 'zh.wikipedia.org',
      mode: 'pinyin'
    });
    expect(choice.textContent).toBe('Pinyin');
    expect(dropdown.open).toBe(false);
    expect(pinyinBtn.hidden).toBe(true);
    expect(pinyinBtn.getAttribute('aria-pressed')).toBe('true');
    expect(offBtn.getAttribute('aria-pressed')).toBe('false');

    const both = document.querySelector<HTMLButtonElement>('[data-reading-mode="both"]')!;
    both.click();
    await vi.advanceTimersByTimeAsync(0);
    document.getElementById('site-character-mode')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'SET_SITE_READING_MODE', hostname: 'zh.wikipedia.org', mode: 'both_char'
    });
    expect(choice.textContent).toBe('Cả hai · Từng chữ');
    expect(both.getAttribute('aria-pressed')).toBe('true');

    // Blacklisting disables Reading Mode buttons and sets readingMode back to off
    blacklistBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'SET_SITE_BLACKLIST',
      hostname: 'zh.wikipedia.org',
      blacklisted: true
    });
    expect(blacklistBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pinyinBtn.disabled).toBe(true);
    expect(hanVietBtn.disabled).toBe(true);
    expect(offBtn.getAttribute('aria-pressed')).toBe('true');

    // Switching to an unsupported chrome:// tab disables all site controls
    env.setSiteState({
      hostname: null,
      url: 'chrome://extensions',
      supported: false,
      readingMode: 'off',
      blacklisted: false
    });
    env.triggerTabActivated();
    await vi.advanceTimersByTimeAsync(0);
    expect(blacklistBtn.disabled).toBe(true);
    expect(offBtn.disabled).toBe(true);
  });

  it('switches four top-level tabs cleanly with keyboard navigation, Vietnamese/English copy, and dark mode CSS', async () => {
    vi.useFakeTimers();
    setupSidePanelEnvironment();
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const topTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.top-tab'));
    expect(topTabs.map((t) => t.dataset.topTab)).toEqual([
      'live',
      'translate',
      'vocabulary',
      'settings'
    ]);
    expect(document.getElementById('top-tab-dictionary')).toBeNull();
    expect(document.getElementById('top-panel-dictionary')).toBeNull();
    expect(topTabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('top-panel-live')?.hidden).toBe(false);
    expect(document.getElementById('top-panel-translate')?.hidden).toBe(true);

    // ArrowRight moves focus and activates Translate tab
    topTabs[0].focus();
    topTabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(topTabs[1].getAttribute('aria-selected')).toBe('true');
    expect(topTabs[1].tabIndex).toBe(0);
    expect(topTabs[0].tabIndex).toBe(-1);
    expect(document.getElementById('top-panel-translate')?.hidden).toBe(false);
    expect(document.getElementById('top-panel-live')?.hidden).toBe(true);

    // End jumps to Settings, Home jumps back to Live Captions
    topTabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(topTabs[3].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('top-panel-settings')?.hidden).toBe(false);

    topTabs[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(topTabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('top-panel-live')?.hidden).toBe(false);

    // Vietnamese copy by default, toggles cleanly to English
    expect(topTabs[1].textContent?.trim()).toBe('Dịch');
    document.getElementById('btn-ui-lang')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(topTabs[1].textContent?.trim()).toBe('Translate');

    // System light/dark mode support + visible focus indicators in CSS
    const css = readFileSync(resolve(__dirname, '../src/sidepanel/sidepanel.css'), 'utf8');
    expect(css).toContain('@media (prefers-color-scheme: dark)');
    expect(css).toContain('.top-tab:focus-visible');
  });

  it('ignores legacy pending dictionary details and DICTIONARY_DETAILS_* messages without throwing or changing tabs', async () => {
    vi.useFakeTimers();
    const env = setupSidePanelEnvironment();
    env.store.mbt_pending_dict_details_v1 = {
      word: '銀行',
      pinyin: 'yín háng',
      createdAt: Date.now()
    };

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    expect(document.getElementById('top-tab-live')?.getAttribute('aria-selected')).toBe('true');

    expect(() => {
      env.deliverRuntimeMessage({
        type: 'DICTIONARY_DETAILS_REQUESTED',
        details: { word: '行走', pinyin: 'xíng zǒu', createdAt: Date.now() }
      });
      env.deliverRuntimeMessage({
        type: 'DICTIONARY_DETAILS_OPENED',
        word: '潛力',
        pinyin: 'qián lì'
      });
    }).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);

    expect(document.getElementById('top-tab-live')?.getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('top-panel-dictionary')).toBeNull();
  });

  it('localizes fallback error messages for NotebookLM prepare and summary generation in Vietnamese', async () => {
    setupSidePanelEnvironment({
      initialSettings: {
        uiLocale: 'vi',
        defaultNotebookUrl: 'https://notebooklm.google.com/notebook/test-1',
        geminiApiKey: 'key-1'
      },
      onRuntimeMessage: (msg) => {
        if (msg.type === 'GET_SESSION_STATE') {
          return {
            ok: true,
            session: {
              id: 's1',
              meetingCode: 'abc-defg-hij',
              title: 'Cuộc họp test',
              startedAt: 1,
              updatedAt: 1,
              segments: [
                {
                  id: 'seg-1',
                  meetingCode: 'abc-defg-hij',
                  speaker: 'Host',
                  sourceText: '你好',
                  translatedText: 'Xin chào',
                  isFinal: true,
                  status: 'done',
                  timestamp: 1
                }
              ]
            }
          };
        }
        if (msg.type === 'PREPARE_NOTEBOOKLM') return { ok: false };
        if (msg.type === 'GENERATE_SUMMARY') return { ok: false };
        return undefined;
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.waitFor(() => {
      expect(document.getElementById('btn-generate-summary')).not.toBeNull();
    });

    document.getElementById('top-tab-live')?.click();
    await vi.waitFor(() => {
      const sel = document.getElementById('sel-export-session') as HTMLSelectElement | null;
      expect(sel && sel.options.length > 0).toBe(true);
    });
    const summaryBtn = document.getElementById('btn-generate-summary') as HTMLButtonElement;
    vi.stubGlobal('confirm', vi.fn(() => true));
    summaryBtn.disabled = false;
    summaryBtn.click();
    await vi.waitFor(() => {
      expect(document.getElementById('summary-output')?.textContent).toContain('Không thể tạo tóm tắt');
    });

    const urlInp = document.getElementById('inp-default-notebook-url') as HTMLInputElement;
    urlInp.value = 'https://notebooklm.google.com/notebook/test-1';
    const nblmBtn = document.getElementById('btn-send-notebooklm') as HTMLButtonElement;
    nblmBtn.disabled = false;
    nblmBtn.click();
    await vi.waitFor(() => {
      expect(document.getElementById('export-status')?.textContent).toContain(
        'Không thể chuẩn bị dữ liệu NotebookLM'
      );
    });
  });
});

it('shows header guide button, upgraded 3-step quick-start checklist, inline 顶美 preview toggle, and skip/reopen flow', async () => {
  vi.useFakeTimers();
  const env = setupSidePanelEnvironment();
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);

  // Header ? button opens guide.html
  const headerGuideBtn = document.getElementById('btn-open-guide') as HTMLButtonElement;
  expect(headerGuideBtn).not.toBeNull();
  headerGuideBtn.click();
  expect(env.createTab).toHaveBeenCalledWith({
    url: 'chrome-extension://test/guide.html',
    active: true
  });

  // Upgraded 3-step checklist inside #quick-start
  const guide = document.querySelector<HTMLDetailsElement>('#quick-start')!;
  expect(guide.open).toBe(true);
  expect(guide.querySelectorAll('.quick-checklist li').length).toBe(3);

  // Toggle inline 顶美 Gemini preview card
  const previewBtn = document.getElementById('quick-preview-toggle') as HTMLButtonElement;
  const previewCard = document.getElementById('quick-dingmei-preview')!;
  expect(previewCard.hidden).toBe(true);
  previewBtn.click();
  expect(previewCard.hidden).toBe(false);
  expect(previewCard.textContent).toContain('然后他们管这种叫“顶美”');
  expect(previewCard.textContent).toContain('đỉnh của chóp');
  expect(previewCard.textContent).toContain('đẹp hết nước chấm');
  expect(previewBtn.getAttribute('aria-expanded')).toBe('true');

  // Primary launcher button opens guide.html
  document.getElementById('quick-open-guide')!.click();
  expect(env.createTab).toHaveBeenCalledTimes(2);

  // Skip closes and summary reopens
  document.getElementById('quick-skip')!.click();
  expect(guide.open).toBe(false);
  guide.querySelector('summary')!.click();
  expect(guide.open).toBe(true);

  expect(document.getElementById('top-panel-dictionary')).toBeNull();
  expect(document.getElementById('top-tab-live')?.getAttribute('aria-selected')).toBe('true');
});

describe('Side Panel NotebookLM Export Status', () => {
  it('renders live captions export status updates, ignores vocabulary kind, and shows inline Retry Copy / Download .txt on fallback and error', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          copied.push(text);
        })
      }
    });
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test-export');
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      const env = setupSidePanelEnvironment({
        initialSettings: { uiLocale: 'en', defaultNotebookUrl: 'https://notebooklm.google.com/notebook/test-1' },
        onRuntimeMessage: (msg) => {
          if (msg.type === 'GET_SESSION_STATE') {
            return {
              ok: true,
              archive: [],
              session: {
                id: 's-exp',
                meetingCode: 'abc-defg-hij',
                title: 'Weekly Sync',
                startedAt: Date.UTC(2026, 11, 29, 5, 0, 0),
                updatedAt: Date.UTC(2026, 11, 29, 5, 5, 0),
                segments: [
                  {
                    id: 'seg-1',
                    meetingCode: 'abc-defg-hij',
                    speaker: 'Host',
                    sourceText: '你好世界',
                    translatedText: 'Hello world',
                    isFinal: true,
                    status: 'done',
                    timestamp: Date.UTC(2026, 11, 29, 5, 1, 0)
                  }
                ]
              }
            };
          }
          return undefined;
        }
      });

      document.body.innerHTML = loadSidePanelHtml();
      await import('../src/sidepanel/index');
      await vi.waitFor(() => {
        const sel = document.getElementById('sel-export-session') as HTMLSelectElement | null;
        expect(sel && sel.options.length > 0).toBe(true);
      });
      await new Promise((r) => setTimeout(r, 0));

      const statusEl = document.getElementById('export-status')!;

      // Progress update
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p1',
          kind: 'captions',
          state: 'progress',
          message: 'Opening Add source dialog...',
          timestamp: Date.now()
        }
      });
      expect(statusEl.classList.contains('hidden')).toBe(false);
      expect(statusEl.classList.contains('progress')).toBe(true);
      expect(statusEl.textContent).toContain('Opening Add source dialog...');
      expect(statusEl.querySelectorAll('button').length).toBe(0);

      // Vocabulary status must be ignored by Live Captions export panel
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p-vocab',
          kind: 'vocabulary',
          state: 'success',
          message: 'Vocabulary source pasted and saved to Notebook automatically!',
          timestamp: Date.now()
        }
      });
      expect(statusEl.textContent).toContain('Opening Add source dialog...');

      // Success update
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p1',
          kind: 'captions',
          state: 'success',
          message: 'Caption source pasted and saved to Notebook automatically!',
          timestamp: Date.now()
        }
      });
      expect(statusEl.classList.contains('warn')).toBe(false);
      expect(statusEl.classList.contains('progress')).toBe(false);
      expect(statusEl.textContent).toContain('Caption source pasted and saved to Notebook automatically!');
      expect(statusEl.querySelectorAll('button').length).toBe(0);

      // Fallback update shows inline Retry Copy and Download .txt actions
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p1',
          kind: 'captions',
          state: 'fallback',
          message: 'Timed out. Press Cmd+V / Ctrl+V.',
          timestamp: Date.now()
        }
      });
      expect(statusEl.classList.contains('warn')).toBe(true);
      const buttons = Array.from(statusEl.querySelectorAll('button'));
      expect(buttons.map((b) => b.textContent)).toEqual(['Retry Copy', 'Download .txt']);

      buttons[0].click();
      await vi.waitFor(() => expect(copied.some((txt) => txt.includes('你好世界'))).toBe(true));

      // Re-deliver error state (since Retry Copy updates status note) and verify Download .txt works
      env.deliverRuntimeMessage({
        type: 'NOTEBOOK_EXPORT_STATUS',
        status: {
          payloadId: 'p1',
          kind: 'captions',
          state: 'error',
          message: 'DOM crash during export',
          timestamp: Date.now()
        }
      });
      expect(statusEl.classList.contains('error')).toBe(true);
      expect(statusEl.classList.contains('warn')).toBe(true);
      const errButtons = Array.from(statusEl.querySelectorAll('button'));
      expect(errButtons.map((b) => b.textContent)).toEqual(['Retry Copy', 'Download .txt']);
      errButtons[1].click();
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      clickSpy.mockRestore();
    }
  });

  it('restores recent captions status (< 5 min) on setup and ignores stale or vocabulary statuses', async () => {
    const env = setupSidePanelEnvironment({
      initialSettings: { uiLocale: 'en' }
    });
    env.store.mbt_notebooklm_status_v1 = {
      payloadId: 'recent-1',
      kind: 'captions',
      state: 'success',
      message: 'Caption source pasted and saved to Notebook automatically!',
      timestamp: Date.now() - 60_000
    };
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.waitFor(() => {
      expect(document.getElementById('export-status')?.textContent).toContain(
        'Caption source pasted and saved to Notebook automatically!'
      );
    });
    expect(document.getElementById('export-status')?.classList.contains('hidden')).toBe(false);

    // Stale status (>= 5 min old) is ignored on fresh reopen
    vi.resetModules();
    document.body.replaceChildren();
    const envStale = setupSidePanelEnvironment({ initialSettings: { uiLocale: 'en' } });
    envStale.store.mbt_notebooklm_status_v1 = {
      payloadId: 'stale-1',
      kind: 'captions',
      state: 'success',
      message: 'Should not appear',
      timestamp: Date.now() - 5 * 60_000 - 1000
    };
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('export-status')?.classList.contains('hidden')).toBe(true);

    // Recent vocabulary status is ignored on fresh reopen
    vi.resetModules();
    document.body.replaceChildren();
    const envVocab = setupSidePanelEnvironment({ initialSettings: { uiLocale: 'en' } });
    envVocab.store.mbt_notebooklm_status_v1 = {
      payloadId: 'vocab-1',
      kind: 'vocabulary',
      state: 'success',
      message: 'Vocabulary exported',
      timestamp: Date.now() - 10_000
    };
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('export-status')?.classList.contains('hidden')).toBe(true);
  });
});
