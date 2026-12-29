// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeMessage } from '../src/shared/types';

function createGuideChromeMock(options?: {
  initialSettings?: Record<string, unknown>;
  allSitesGranted?: boolean;
  onRuntimeMessage?: (msg: RuntimeMessage) => unknown;
}) {
  const store: Record<string, unknown> = {
    mbt_settings_v1: {
      uiLocale: 'vi',
      pageTranslationMode: 'ai_first',
      pageOnlineConsent: false,
      pageHostedConsent: false,
      captionOnlineConsent: false,
      ...(options?.initialSettings ?? {})
    },
    mbt_gemma4_clean_v10: true,
    mbt_gemini_default_v23: true,
    mbt_overlay_size_v2: true
  };
  let allSitesGranted = Boolean(options?.allSitesGranted);

  const storageListeners: Array<
    (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
  > = [];
  const permAddedListeners: Array<() => void> = [];
  const permRemovedListeners: Array<() => void> = [];

  const permContains = vi.fn(async () => allSitesGranted);
  const permRequest = vi.fn(async () => {
    allSitesGranted = true;
    permAddedListeners.forEach((cb) => cb());
    return true;
  });
  const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
    const custom = options?.onRuntimeMessage?.(msg);
    if (custom !== undefined) return custom;
    if (msg.type === 'VOCABULARY_CHECK') return { ok: true, saved: false };
    if (msg.type === 'VOCABULARY_SAVE') {
      return { ok: true, saved: true, duplicate: false, item: { id: 'vocab-dingmei' } };
    }
    return { ok: true };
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
        removeListener: (cb: (typeof storageListeners)[number]) => {
          const idx = storageListeners.indexOf(cb);
          if (idx >= 0) storageListeners.splice(idx, 1);
        }
      }
    },
    permissions: {
      contains: permContains,
      request: permRequest,
      getAll: vi.fn(async () => ({ origins: allSitesGranted ? ['http://*/*', 'https://*/*'] : [] })),
      onAdded: {
        addListener: (cb: () => void) => permAddedListeners.push(cb),
        removeListener: vi.fn()
      },
      onRemoved: {
        addListener: (cb: () => void) => permRemovedListeners.push(cb),
        removeListener: vi.fn()
      }
    },
    scripting: {
      getRegisteredContentScripts: vi.fn(async () => []),
      registerContentScripts: vi.fn(async () => {}),
      updateContentScripts: vi.fn(async () => {}),
      unregisterContentScripts: vi.fn(async () => {})
    },
    runtime: {
      getURL: (p: string) => `chrome-extension://duno-test/${p}`,
      sendMessage
    }
  });

  return {
    store,
    permContains,
    permRequest,
    sendMessage,
    setAllSitesGranted(granted: boolean) {
      allSitesGranted = granted;
      if (granted) permAddedListeners.forEach((cb) => cb());
      else permRemovedListeners.forEach((cb) => cb());
    },
    async updateSettingsExternally(patch: Record<string, unknown>) {
      const prev = structuredClone(store.mbt_settings_v1) as Record<string, unknown>;
      const next = { ...prev, ...patch };
      store.mbt_settings_v1 = next;
      const changes = { mbt_settings_v1: { oldValue: prev, newValue: structuredClone(next) } };
      for (const cb of storageListeners) cb(changes, 'local');
    }
  };
}

async function flush() {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

describe('First-install onboarding auto-open', () => {
  it('opens guide.html strictly when onInstalled reason is install, not update or chrome_update', async () => {
    const installedListeners: Array<(details: { reason?: string }) => void> = [];
    const createTab = vi.fn(async () => ({ id: 42 }));

    vi.stubGlobal('chrome', {
      sidePanel: { setPanelBehavior: vi.fn(async () => {}) },
      storage: {
        local: {
          setAccessLevel: vi.fn(async () => {}),
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => {}),
          remove: vi.fn(async () => {})
        },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
      },
      permissions: {
        contains: vi.fn(async () => false),
        getAll: vi.fn(async () => ({ origins: [] })),
        onAdded: { addListener: vi.fn() },
        onRemoved: { addListener: vi.fn() }
      },
      tabs: {
        create: createTab,
        query: vi.fn(async () => []),
        sendMessage: vi.fn(async () => {})
      },
      runtime: {
        getURL: (p: string) => `chrome-extension://duno-test/${p}`,
        sendMessage: vi.fn(async () => {}),
        onInstalled: {
          addListener: (cb: (details: { reason?: string }) => void) => installedListeners.push(cb)
        },
        onMessage: { addListener: vi.fn() }
      }
    });

    await import('../src/background/index');
    expect(installedListeners).toHaveLength(1);

    installedListeners[0]({ reason: 'update' });
    installedListeners[0]({ reason: 'chrome_update' });
    expect(createTab).not.toHaveBeenCalled();

    installedListeners[0]({ reason: 'install' });
    expect(createTab).toHaveBeenCalledTimes(1);
    expect(createTab).toHaveBeenCalledWith({
      url: 'chrome-extension://duno-test/guide.html',
      active: true
    });
  });
});

describe('Interactive 5-step onboarding guide', () => {
  it('navigates all 5 steps via contextual popover controls and syncs VI / EN / 繁中 two-way with uiLocale', async () => {
    const env = createGuideChromeMock({ initialSettings: { uiLocale: 'vi' } });
    document.body.innerHTML = '<div id="guide-app" class="guide-shell"></div>';
    const { mountGuide } = await import('../src/guide/guide');
    const handle = await mountGuide(document.getElementById('guide-app')!);

    expect(document.querySelector('.guide-popover-counter')?.textContent).toBe('1/5');
    expect(document.querySelector<HTMLButtonElement>('#guide-btn-back')?.disabled).toBe(true);
    expect(document.getElementById('guide-step-1')?.hidden).toBe(false);
    expect(document.getElementById('guide-step-2')?.hidden).toBe(true);

    // Next -> 2/5 -> 3/5 -> 4/5 -> 5/5
    document.querySelector<HTMLButtonElement>('#guide-btn-next')!.click();
    expect(document.querySelector('.guide-popover-counter')?.textContent).toBe('2/5');
    expect(document.getElementById('guide-step-2')?.hidden).toBe(false);

    document.querySelector<HTMLButtonElement>('#guide-btn-next')!.click();
    expect(document.querySelector('.guide-popover-counter')?.textContent).toBe('3/5');

    document.querySelector<HTMLButtonElement>('#guide-btn-next')!.click();
    expect(document.querySelector('.guide-popover-counter')?.textContent).toBe('4/5');
    const step4Text = document.getElementById('guide-step-4')?.textContent || '';
    expect(step4Text).toContain('Google Meet');
    expect(step4Text).toContain('Microsoft Teams Web');
    expect(step4Text).toContain('Zoom Web Client');
    expect(step4Text).toContain('YouTube');
    expect(step4Text).toContain('Alt+W');

    document.querySelector<HTMLButtonElement>('#guide-btn-next')!.click();
    expect(document.querySelector('.guide-popover-counter')?.textContent).toBe('5/5');
    expect(document.getElementById('guide-step-5')?.textContent).toContain('NotebookLM');

    // Finish shows completion banner
    document.querySelector<HTMLButtonElement>('#guide-btn-next')!.click();
    expect(document.getElementById('guide-complete-banner')?.hidden).toBe(false);

    // Back returns to step 4
    document.querySelector<HTMLButtonElement>('#guide-btn-back')!.click();
    expect(document.querySelector('.guide-popover-counter')?.textContent).toBe('4/5');

    // Skip completes cleanly
    document.querySelector<HTMLButtonElement>('#guide-btn-skip')!.click();
    expect(document.getElementById('guide-complete-banner')?.hidden).toBe(false);

    // Language switcher updates DOM and persists settings.uiLocale
    document.querySelector<HTMLButtonElement>('[data-guide-lang="en"]')!.click();
    await flush();
    expect((env.store.mbt_settings_v1 as { uiLocale: string }).uiLocale).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.querySelector('.guide-brand-title')?.textContent).toContain('Duno');
    expect(document.getElementById('guide-btn-skip')?.textContent).toBe('Skip');

    document.querySelector<HTMLButtonElement>('[data-guide-lang="zh-TW"]')!.click();
    await flush();
    expect((env.store.mbt_settings_v1 as { uiLocale: string }).uiLocale).toBe('zh-TW');
    expect(document.documentElement.lang).toBe('zh-Hant');
    expect(document.getElementById('guide-btn-skip')?.textContent).toBe('略過');

    // External settings change updates guide locale back to Vietnamese
    await env.updateSettingsExternally({ uiLocale: 'vi' });
    await flush();
    expect(document.documentElement.lang).toBe('vi');
    expect(document.getElementById('guide-btn-skip')?.textContent).toBe('Bỏ qua');

    handle.dispose();
  });

  it('Step 1 reflects live Website Access permissions and grants unified Gemini Translate consent', async () => {
    const env = createGuideChromeMock({
      initialSettings: { uiLocale: 'vi', hostedAiBaseUrl: 'https://duno-worker.example.workers.dev' },
      allSitesGranted: false
    });
    document.body.innerHTML = '<div id="guide-app" class="guide-shell"></div>';
    const { mountGuide } = await import('../src/guide/guide');
    const handle = await mountGuide(document.getElementById('guide-app')!);

    expect(env.permContains).toHaveBeenCalledWith({ origins: ['http://*/*', 'https://*/*'] });
    expect(document.getElementById('guide-site-access-badge')?.classList.contains('ok')).toBe(false);
    expect(document.getElementById('guide-consent-badge')?.classList.contains('ok')).toBe(false);

    // Grant all websites
    document.querySelector<HTMLButtonElement>('#guide-btn-grant-sites')!.click();
    await flush();
    expect(env.permRequest).toHaveBeenCalledWith({ origins: ['http://*/*', 'https://*/*'] });
    expect(document.getElementById('guide-site-access-badge')?.classList.contains('ok')).toBe(true);

    // External revoke updates live badge
    env.setAllSitesGranted(false);
    await flush();
    expect(document.getElementById('guide-site-access-badge')?.classList.contains('ok')).toBe(false);

    // Grant unified Gemini Translate consent
    document.querySelector<HTMLButtonElement>('#guide-btn-grant-consent')!.click();
    await flush();
    const saved = env.store.mbt_settings_v1 as Record<string, unknown>;
    expect(saved.pageOnlineConsent).toBe(true);
    expect(saved.pageHostedConsent).toBe(true);
    expect(saved.captionOnlineConsent).toBe(true);
    expect(saved.pageConsentOrigin).toBe('https://duno-worker.example.workers.dev');
    expect(saved.captionConsentOrigin).toBe('https://duno-worker.example.workers.dev');
    expect(document.getElementById('guide-consent-badge')?.classList.contains('ok')).toBe(true);

    handle.dispose();
  });

  it('Step 2 renders 顶美 with Pinyin ON by default, toggles readings, opens Gemini card from floating icon, and lights OS-aware shortcut keycaps', async () => {
    createGuideChromeMock({ initialSettings: { uiLocale: 'vi' } });
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    document.body.innerHTML = '<div id="guide-app" class="guide-shell"></div>';
    const { mountGuide } = await import('../src/guide/guide');
    const handle = await mountGuide(document.getElementById('guide-app')!);

    document.querySelector<HTMLButtonElement>('[data-guide-step-nav="2"]')!.click();

    const sentence = document.getElementById('guide-sample-sentence')!;
    expect(sentence.textContent).toContain('然后');
    expect(sentence.textContent).toContain('顶美');
    // Pinyin ON by default
    expect(sentence.textContent).toContain('rán hòu');
    expect(sentence.textContent).toContain('dǐng měi');
    expect(sentence.textContent).not.toContain('đỉnh mỹ');

    // Toggle Hán Việt ON
    document.querySelector<HTMLButtonElement>('#guide-pill-hv')!.click();
    let liveSentence = document.getElementById('guide-sample-sentence')!;
    expect(liveSentence.textContent).toContain('nhiên hậu');
    expect(liveSentence.textContent).toContain('đỉnh mỹ');

    // Toggle Từng chữ (character mode)
    document.querySelector<HTMLButtonElement>('#guide-pill-char')!.click();
    liveSentence = document.getElementById('guide-sample-sentence')!;
    expect(liveSentence.querySelectorAll('.reading-token.char').length).toBeGreaterThanOrEqual(9);

    // Selection reveals floating Duno trigger icon
    const fakeSelection = {
      isCollapsed: false,
      toString: () => '顶美',
      anchorNode: liveSentence.firstChild,
      focusNode: liveSentence.firstChild,
      containsNode: () => true,
      rangeCount: 1,
      getRangeAt: () => ({ commonAncestorContainer: liveSentence })
    } as unknown as Selection;
    vi.spyOn(window, 'getSelection').mockReturnValue(fakeSelection);
    liveSentence.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    const floatingIcon = document.getElementById('guide-floating-icon')!;
    expect(floatingIcon.hidden).toBe(false);

    // Clicking floating icon opens rich Gemini Translate study card
    floatingIcon.click();
    const studyCard = document.getElementById('guide-gemini-card')!;
    expect(studyCard.hidden).toBe(false);
    expect(studyCard.textContent).toContain('Gemini Translate · gemini-3.1-flash-lite');
    expect(studyCard.textContent).toContain('Thế rồi họ gọi kiểu này là "đỉnh của chóp".');
    expect(studyCard.textContent).toContain('顶美');
    expect(studyCard.textContent).toContain('管这种叫');
    expect(studyCard.textContent).toContain('đẹp hết nước chấm');

    // OS-aware shortcut labels for Mac
    const shortcutStrip = document.getElementById('guide-shortcut-strip')!;
    expect(shortcutStrip.textContent).toContain('Option ⌥');

    // Live keycap lighting on keydown/keyup
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
    expect(document.querySelector('[data-keycap="alt"]')?.classList.contains('active')).toBe(true);

    // Holding Alt and hovering 顶美 reveals offline lookup preview
    const dingmeiTok = document.querySelector<HTMLElement>('#guide-sample-sentence [data-highlight="true"]')!;
    dingmeiTok.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, altKey: true }));
    expect(document.getElementById('guide-offline-popup')?.hidden).toBe(false);
    expect(document.getElementById('guide-offline-popup')?.textContent).toContain('dǐng měi');

    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false }));
    expect(document.querySelector('[data-keycap="alt"]')?.classList.contains('active')).toBe(false);

    handle.dispose();
  });

  it('Step 3 saves 顶美 via VOCABULARY_SAVE and updates confirmation badge in both Step 2 and Step 3', async () => {
    const env = createGuideChromeMock({ initialSettings: { uiLocale: 'vi' } });
    document.body.innerHTML = '<div id="guide-app" class="guide-shell"></div>';
    const { mountGuide } = await import('../src/guide/guide');
    const handle = await mountGuide(document.getElementById('guide-app')!);

    document.querySelector<HTMLButtonElement>('[data-guide-step-nav="3"]')!.click();
    const saveBtn = document.querySelector<HTMLButtonElement>('#guide-step3-save-dingmei')!;
    saveBtn.click();
    await flush();

    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'VOCABULARY_SAVE',
      item: expect.objectContaining({
        word: '顶美',
        simplified: '顶美',
        pinyin: 'dǐng měi',
        hanViet: 'đỉnh mỹ',
        contextSentence: '然后他们管这种叫“顶美”'
      })
    });
    expect(document.getElementById('guide-step3-save-badge')?.classList.contains('ok')).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('[data-save-vocab="顶美"]')?.classList.contains('btn-success')).toBe(true);

    const step3Text = document.getElementById('guide-step-3')?.textContent || '';
    expect(step3Text).toContain('NotebookLM');
    expect(step3Text).toContain('Quizlet / Anki');
    expect(step3Text).toContain('HSK');

    handle.dispose();
  });
});
