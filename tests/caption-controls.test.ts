// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findMeetStayButton } from '../src/content-meet/dom-detector';
import { FloatingSubtitleOverlay } from '../src/content-meet/floating-overlay';
import { sortNotebooksForPicker } from '../src/sidepanel/index';
import { DEFAULT_SETTINGS, RuntimeMessage, TranscriptSegment } from '../src/shared/types';

describe('Caption controls', () => {
  it('uses a wider floating box and enough height for three short caption blocks by default', () => {
    new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    const root = document.getElementById('mbt-overlay-host')?.shadowRoot;
    const box = root?.querySelector<HTMLElement>('.mbt-box');
    expect(box?.style.getPropertyValue('--mbt-height')).toBe('306px');
    expect(root?.querySelector('style')?.textContent).toContain('min(1050px, 90vw)');
  });

  it('shares reading presets while retaining source and translation font controls', () => {
    const document = new DOMParser().parseFromString(
      captionHtml(),
      'text/html'
    );
    expect(document.querySelector('#shared-settings #chk-enable-level-color')).not.toBeNull();
    expect(document.querySelectorAll('#shared-settings .font-levels')).toHaveLength(2);
    expect(document.querySelectorAll('#inp-pinyin-color')).toHaveLength(1);
    for (const row of ['zh', 'vi']) {
      expect(document.querySelector(`#font-levels-${row}[role="group"]`)).not.toBeNull();
      expect(document.querySelector(`#inp-${row}-color[type="color"]`)).not.toBeNull();
      expect(document.querySelector(`#inp-${row}-size[type="number"]`)).toBeNull();
    }
    expect(document.querySelector('#font-levels-gloss[role="group"]')).not.toBeNull();
    expect(document.querySelector('#groq-stt-group')?.classList.contains('hidden')).toBe(true);
    expect(document.querySelector('#btn-mic-listen')?.classList.contains('hidden')).toBe(true);
    expect(document.querySelector('#btn-empty-mic-listen')?.classList.contains('hidden')).toBe(true);
    expect(document.querySelector('#sel-translation-mode option[value="gemini_only"]')).toBeNull();
  });

  it('applies glossFontSize to --mbt-gloss-size on the floating overlay', () => {
    const overlay = new FloatingSubtitleOverlay({ ...DEFAULT_SETTINGS, glossFontSize: 18 });
    const box = document.getElementById('mbt-overlay-host')?.shadowRoot?.querySelector<HTMLElement>('.mbt-box');
    expect(box?.style.getPropertyValue('--mbt-gloss-size')).toBe('18px');
    overlay.applySettings({ ...DEFAULT_SETTINGS, glossFontSize: 14 });
    expect(box?.style.getPropertyValue('--mbt-gloss-size')).toBe('14px');
  });

  it('sorts NotebookLM display titles alphabetically and preserves the saved order', () => {
    const notebooks = ['Zebra', 'banana', 'Apple', 'apple 2', 'apple 10'].map((title, i) => ({
      id: String(i), url: 'https://notebooklm.google.com/notebook/' + i, title
    }));
    expect(sortNotebooksForPicker(notebooks, 'en').map(book => book.title)).toEqual([
      'Apple', 'apple 2', 'apple 10', 'banana', 'Zebra'
    ]);
    expect(notebooks[0].title).toBe('Zebra');
  });
});

describe('Meet inactive-call confirmation', () => {
  it.each([
    ['Are you still in the meeting?', 'You are the only participant.', 'Stay in call', 'Leave call'],
    ['Bạn vẫn đang ở trong cuộc họp?', 'Bạn là người tham gia duy nhất.', 'Ở lại cuộc gọi', 'Rời cuộc gọi'],
    ['你還在會議中嗎？', '你是唯一的參與者。', '繼續通話', '離開通話'],
    ['您还在会议中吗？', '您是唯一的参与者。', '继续会议', '离开会议']
  ])('identifies the stay button in the localized dialog %s', (title, body, stay, leave) => {
    const doc = new DOMParser().parseFromString(
      `<div role="dialog"><h2>${title}</h2><p>${body}</p><button id="stay">${stay}</button><button>${leave}</button></div>`,
      'text/html'
    );
    expect(findMeetStayButton(doc)?.id).toBe('stay');
  });

  it('prefers the visible stay action over a button hidden by its ancestor', () => {
    const doc = new DOMParser().parseFromString(
      '<div role="dialog"><h2>Are you still there?</h2>' +
      '<div style="display:none"><button>Stay in call</button></div>' +
      '<button id="visible">Continue</button><button>Leave call</button></div>',
      'text/html'
    );
    expect(findMeetStayButton(doc)?.id).toBe('visible');
  });

  it('ignores generic continue buttons, hidden prompts and dialogs asking to admit someone', () => {
    const doc = new DOMParser().parseFromString(
      '<div role="dialog"><h2>Admit this participant?</h2><button>Continue</button><button>Cancel</button></div>' +
      '<div role="alertdialog" hidden><h2>Are you still in the meeting?</h2><button>Stay in call</button><button>Leave call</button></div>',
      'text/html'
    );
    expect(findMeetStayButton(doc)).toBeNull();
  });
});

const captionHtml = () => readFileSync(resolve(__dirname, '../src/sidepanel/sidepanel.html'), 'utf8')
  .replace(/<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g, '');

function mockChrome(
  initialSettings = {},
  handleMessage: (message: { type: string }) => object = () => ({ ok: true, archive: [] }),
  receiveMessage = (_listener: (message: RuntimeMessage) => void) => {}
) {
  const records: Record<string, unknown> = {
    mbt_settings_v1: initialSettings,
    mbt_gemma4_clean_v10: true
  };
  const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void> = [];
  const sendMessage = vi.fn(async (message: { type: string }) => handleMessage(message));
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string | string[]) => Object.fromEntries(
          [keys].flat().map(key => [key, structuredClone(records[key])])
        ),
        set: async (fields: Record<string, unknown>) => {
          const changes: Record<string, chrome.storage.StorageChange> = {};
          for (const [key, value] of Object.entries(fields)) {
            changes[key] = { oldValue: records[key], newValue: structuredClone(value) };
            records[key] = structuredClone(value);
          }
          for (const callback of listeners) callback(changes, 'local');
        }
      },
      onChanged: { addListener: (callback: typeof listeners[number]) => listeners.push(callback) }
    },
    runtime: { onMessage: { addListener: receiveMessage }, sendMessage }
  });
  return records;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Extension entrypoints with simulated Chrome storage', () => {
  it('saves a chosen A size, Pinyin color and engine, and renders sorted notebooks with the saved choice', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const books = ['Zebra', 'apple', 'Banana'].map((title, i) => ({
      title, id: String(i), url: 'https://notebooklm.google.com/notebook/' + i
    }));
    const records = mockChrome({ savedNotebooks: books, defaultNotebookUrl: books[0].url, overlayHeight: 175 });
    document.body.innerHTML = captionHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    for (const row of ['cardChineseSize', 'cardVietnameseSize', 'ytSize', 'pinyin', 'hanViet']) {
      const buttons = document.querySelectorAll<HTMLButtonElement>(`#font-levels-${row} button`);
      expect(buttons).toHaveLength(5);
      buttons[3].click();
      await vi.advanceTimersByTimeAsync(0);
      expect(buttons[3].getAttribute('aria-pressed')).toBe('true');
    }
    expect(records.mbt_settings_v1).toMatchObject({
      cardChineseSize: 24, cardVietnameseSize: 18, youtube: { fontSize: 28 },
      readingAppearance: { pinyinSize: 120, hanVietSize: 120 }
    });

    const sizes = document.querySelectorAll<HTMLButtonElement>('#font-levels-zh button');
    expect(sizes).toHaveLength(5);
    expect(sizes[2].getAttribute('aria-pressed')).toBe('true');
    sizes[4].click();
    const color = document.querySelector<HTMLInputElement>('#inp-pinyin-color')!;
    color.value = '#7298ff';
    color.dispatchEvent(new Event('change'));
    const mode = document.querySelector<HTMLSelectElement>('#sel-translation-mode')!;
    mode.value = 'hybrid';
    mode.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(0);
    expect(records.mbt_settings_v1).toMatchObject({ zhFontSize: 32, pinyinColor: '#7298ff' });
    expect(records.mbt_translation_mode_v1).toBe('hybrid');
    expect(sizes[4].getAttribute('aria-pressed')).toBe('true');

    const glossSizes = document.querySelectorAll<HTMLButtonElement>('#font-levels-gloss button');
    expect(glossSizes).toHaveLength(5);
    expect(glossSizes[2].getAttribute('aria-pressed')).toBe('true');
    glossSizes[4].click();
    await vi.advanceTimersByTimeAsync(0);
    expect(records.mbt_settings_v1).toMatchObject({ glossFontSize: 18 });
    expect(glossSizes[4].getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--seg-gloss-size')).toBe('18px');
    expect(document.querySelector<HTMLElement>('.pv-zh-line')?.style.getPropertyValue('--pv-gloss-size')).toBe('18px');
    const picker = document.querySelector<HTMLSelectElement>('#sel-saved-notebooks')!;
    expect([...picker.options].slice(1).map(option => option.textContent)).toEqual([
      'apple', 'Banana', 'Zebra'
    ]);
    expect(picker.value).toBe(books[0].url);
    const height = document.querySelector<HTMLInputElement>('#inp-box-height')!;
    expect(height.value).toBe('306');
    height.value = '175';
    height.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(0);
    expect(height.value).toBe('175');
  });

  it('reads captions with lookup in the Side Panel and saves the chosen trigger', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const caption: TranscriptSegment = {
      id: 'panel', meetingCode: 'abc', speaker: 'A', sourceText: '你好。',
      translatedText: '', timestamp: 1, status: 'pending', isFinal: true
    };
    let deliver!: (message: RuntimeMessage) => void;
    const records = mockChrome({}, ({ type }) => {
      if (type === 'LOOKUP_WORD') return { ok: true, meaning: 'xin chào', details: [] };
      if (type === 'LOOKUP_WORD_GLOSSES') {
        return { ok: true, glosses: { '你好|nǐ hǎo': 'xin chào', '中文|zhōng wén': 'tiếng Trung' } };
      }
      if (type === 'GET_SESSION_STATE') {
        return { ok: true, session: {
          id: 'panel-session', meetingCode: 'abc', startedAt: 1, segments: [caption]
        } };
      }
      return { ok: true, archive: [] };
    }, (listener) => { deliver = listener; });
    document.body.innerHTML = captionHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const token = document.querySelector<HTMLElement>('[data-lookup-word]')!;
    token.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.mbt-lookup')?.textContent).toContain('xin chào');
    deliver({ type: 'SEGMENT_TRANSLATED', segment: {
      ...caption, translatedText: 'Xin chào bạn.', status: 'done'
    } });
    expect(document.querySelector('[data-lookup-word]')).toBe(token);
    expect(document.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);

    deliver({ type: 'SEGMENT_TRANSLATED', segment: {
      ...caption, id: 'panel-continued', sourceText: '我們學習中文。', timestamp: 2
    } });
    expect(document.querySelector('[data-lookup-word]')).toBe(token);
    expect(document.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);

    document.querySelector<HTMLButtonElement>('#top-tab-settings')!.click();
    expect(document.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(true);
    document.querySelector<HTMLButtonElement>('.tab[data-tab="transcript"]')!.click();

    const mode = document.querySelector<HTMLSelectElement>('#sel-word-lookup')!;
    mode.value = 'off';
    mode.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(0);
    expect(records.mbt_settings_v1).toMatchObject({ wordLookupMode: 'off' });
    expect(document.querySelector('[data-lookup-word]')).toBeNull();
    // Inline gloss threshold stays visible while showInlineGloss is enabled
    expect(document.querySelector('#hide-lookup-threshold-block')?.classList.contains('hidden')).toBe(false);

    mode.value = 'click';
    mode.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(0);
    const preset = document.querySelector<HTMLSelectElement>('#sel-hide-lookup-preset')!;
    expect(preset.value).toBe('0');
    expect(document.querySelector('[data-lookup-word="我們"] .seg-gloss')).not.toBeNull();

    // Only an explicit HSK filter hides familiar glosses. Lookup stays available.
    preset.value = '150';
    preset.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(0);
    expect(records.mbt_settings_v1).toMatchObject({ hideLookupThreshold: 150 });
    expect(document.querySelector('[data-lookup-word="我們"]')).not.toBeNull();
    expect(document.querySelector('[data-lookup-word="我們"] .seg-gloss')).toBeNull();
    expect(document.querySelector('[data-lookup-word="中文"] .seg-gloss')?.textContent).toBe('tiếng Trung');

    preset.value = '0';
    preset.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(0);
    expect(records.mbt_settings_v1).toMatchObject({ hideLookupThreshold: 0 });
    expect(document.querySelector('[data-lookup-word="我們"] .seg-gloss')).not.toBeNull();

    // Toggle full sentence translation off -> hides .seg-vi while keeping .seg-gloss visible
    const chkSentenceTrans = document.querySelector<HTMLInputElement>('#chk-show-sentence-trans')!;
    chkSentenceTrans.checked = false;
    chkSentenceTrans.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(0);
    expect(records.mbt_settings_v1).toMatchObject({ showSentenceTranslation: false });
    expect(document.querySelector('.seg-vi')?.classList.contains('hidden')).toBe(true);
    expect(document.querySelector('[data-lookup-word="中文"] .seg-gloss')?.textContent).toBe('tiếng Trung');

    // Toggle inline gloss off -> hides #hide-lookup-threshold-block and #row-gloss-font-size, and removes .seg-gloss
    const chkInlineGloss = document.querySelector<HTMLInputElement>('#chk-show-inline-gloss')!;
    chkInlineGloss.checked = false;
    chkInlineGloss.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(0);
    expect(records.mbt_settings_v1).toMatchObject({ showInlineGloss: false });
    expect(document.querySelector('#hide-lookup-threshold-block')?.classList.contains('hidden')).toBe(true);
    expect(document.querySelector('#row-gloss-font-size')?.classList.contains('hidden')).toBe(true);
    expect(document.querySelector('.seg-gloss')).toBeNull();
  });

  it('automatically clicks the correct visible Meet confirmation once per appearance', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    mockChrome({}, ({ type }) => type === 'GET_CAPTION_SETTINGS'
      ? { ok: true, settings: { showFloatingBox: true, uiLocale: 'vi' } }
      : { ok: true });
    // Content scripts have no access to trusted local storage.
    Reflect.deleteProperty(chrome, 'storage');
    window.history.replaceState({}, '', '/abc-defg-hij');
    document.body.innerHTML = '';
    await import('../src/content-meet/index');
    await vi.advanceTimersByTimeAsync(0);

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'alertdialog');
    dialog.innerHTML = '<h2>Are you still in the meeting?</h2><button>Continue</button><button>Leave call</button>';
    const onStay = vi.fn();
    const onLeave = vi.fn();
    dialog.querySelectorAll('button')[0].addEventListener('click', onStay);
    dialog.querySelectorAll('button')[1].addEventListener('click', onLeave);
    document.body.appendChild(dialog);
    await vi.advanceTimersByTimeAsync(1600);
    expect(onStay).toHaveBeenCalledTimes(1);
    expect(onLeave).not.toHaveBeenCalled();
    dialog.hidden = true;
    await vi.advanceTimersByTimeAsync(750);
    dialog.hidden = false;
    await vi.advanceTimersByTimeAsync(750);
    expect(onStay).toHaveBeenCalledTimes(2);
    dialog.remove();
  });

  it('renders the Side Panel transcript only once when readingAppearance settings change', async () => {
    vi.useFakeTimers();
    const store: Record<string, unknown> = {
      mbt_settings_v1: { readingAppearance: { filterPinyin: false, hsk: 1 } },
      mbt_gemma4_clean_v10: true
    };
    const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void> = [];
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
            for (const cb of listeners) cb(changes, 'local');
          },
          remove: async (key: string) => { delete store[key]; }
        },
        onChanged: {
          addListener: (cb: (typeof listeners)[number]) => listeners.push(cb),
          removeListener: () => {}
        }
      },
      tabs: { onActivated: { addListener: () => {} }, onUpdated: { addListener: () => {} } },
      runtime: {
        getURL: (p: string) => 'chrome-extension://test/' + p,
        onMessage: { addListener: () => {} },
        sendMessage: async (msg: { type: string }) => {
          if (msg.type === 'GET_SESSION_STATE') {
            return {
              ok: true,
              session: {
                id: 's1',
                meetingCode: 'abc-defg-hij',
                title: 'Meet',
                startedAt: 1,
                updatedAt: 1,
                segments: [
                  {
                    id: 'seg-1',
                    meetingCode: 'abc-defg-hij',
                    speaker: 'A',
                    sourceText: '它有呼吸中止症。',
                    translatedText: 'Nó bị ngưng thở.',
                    pinyin: '',
                    status: 'done',
                    engine: 'google',
                    isFinal: true,
                    timestamp: 1000
                  }
                ]
              },
              archive: []
            };
          }
          if (msg.type === 'KNOWN_WORDS_LIST') {
            return { ok: true, words: ['呼吸'] };
          }
          return { ok: true, archive: [] };
        }
      }
    });

    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    document.body.innerHTML = readFileSync(
      resolve(__dirname, '../src/sidepanel/sidepanel.html'),
      'utf8'
    ).replace(/<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g, '');

    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const listEl = document.getElementById('transcript-list')!;
    const addedCards: Node[] = [];
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (n instanceof HTMLElement && n.classList.contains('seg-card')) addedCards.push(n);
        }
      }
    });
    mo.observe(listEl, { childList: true });

    await chrome.storage.local.set({
      mbt_settings_v1: { readingAppearance: { filterPinyin: true, hsk: 1 } }
    });
    await vi.advanceTimersByTimeAsync(10);
    mo.disconnect();

    expect(addedCards).toHaveLength(1);
  });
});
