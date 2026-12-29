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

it('lets a beginner skip and revisit quick-start without redirecting to a removed Dictionary tab', async () => {
  vi.useFakeTimers();
  const env = setupSidePanelEnvironment();
  document.body.innerHTML = loadSidePanelHtml();
  await import('../src/sidepanel/index');
  await vi.advanceTimersByTimeAsync(0);

  const guide = document.querySelector<HTMLDetailsElement>('#quick-start')!;
  expect(guide.open).toBe(true);
  document.getElementById('quick-skip')!.click();
  expect(guide.open).toBe(false);
  guide.querySelector('summary')!.click();
  expect(guide.open).toBe(true);
  expect(() => document.getElementById('quick-word')?.click()).not.toThrow();
  await vi.advanceTimersByTimeAsync(0);
  expect(document.getElementById('top-panel-dictionary')).toBeNull();
  expect(document.getElementById('top-tab-live')?.getAttribute('aria-selected')).toBe('true');
  expect(env.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'INJECT_DEMO_CAPTIONS' }));
});
