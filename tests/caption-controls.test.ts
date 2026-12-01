// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findMeetStayButton } from '../src/content-meet/dom-detector';
import { FloatingSubtitleOverlay } from '../src/content-meet/floating-overlay';
import { sortNotebooksForPicker } from '../src/sidepanel/index';
import { DEFAULT_SETTINGS } from '../src/shared/types';

describe('Caption controls', () => {
  it('uses a wider floating box and enough height for three short caption blocks by default', () => {
    new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    const root = document.getElementById('mbt-overlay-host')?.shadowRoot;
    const box = root?.querySelector<HTMLElement>('.mbt-box');
    expect(box?.style.getPropertyValue('--mbt-height')).toBe('306px');
    expect(root?.querySelector('style')?.textContent).toContain('min(1050px, 90vw)');
  });

  it('exposes a size group and a color picker for each of the three caption rows', () => {
    const document = new DOMParser().parseFromString(
      captionHtml(),
      'text/html'
    );
    for (const row of ['zh', 'pinyin', 'vi']) {
      expect(document.querySelector(`#font-levels-${row}[role="group"]`)).not.toBeNull();
      expect(document.querySelector(`#inp-${row}-color[type="color"]`)).not.toBeNull();
      expect(document.querySelector(`#inp-${row}-size[type="number"]`)).toBeNull();
    }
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

function mockChrome(initialSettings = {}) {
  const records: Record<string, unknown> = {
    mbt_settings_v1: initialSettings,
    mbt_gemma4_clean_v10: true
  };
  const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void> = [];
  const sendMessage = vi.fn(async (_message: { type: string }) => ({ ok: true, archive: [] }));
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
    runtime: { onMessage: { addListener() {} }, sendMessage }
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

  it('automatically clicks the correct visible Meet confirmation once per appearance', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    mockChrome();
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
});
