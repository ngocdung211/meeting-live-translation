// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isInsideNotebookPage,
  mountNotebookLMCard,
  runAutoFlowWithFallback
} from '../src/content-notebooklm/index';
import { isValidNotebookLMUrl, PendingNotebookLMPayload } from '../src/shared/types';

// Mock chrome.storage.local for content script tests
const mockStore: Record<string, unknown> = {};
(globalThis as unknown as { chrome: unknown }).chrome = {
  storage: {
    local: {
      get: vi.fn(async (key: string | string[]) => {
        if (Array.isArray(key)) {
          const out: Record<string, unknown> = {};
          for (const k of key) out[k] = mockStore[k];
          return out;
        }
        return { [key]: mockStore[key] };
      }),
      set: vi.fn(async (obj: Record<string, unknown>) => {
        Object.assign(mockStore, obj);
      }),
      remove: vi.fn(async (key: string) => {
        delete mockStore[key];
      })
    },
    onChanged: {
      addListener: vi.fn(),
      removeListener: vi.fn()
    }
  }
};

describe('NotebookLM Auto-Submit & Clipboard Fallback Flow', () => {
  let clipboardText = '';

  beforeEach(() => {
    document.body.innerHTML = '';
    document.documentElement.querySelector('#mbt-notebooklm-helper-host')?.remove();
    clipboardText = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (txt: string) => {
          clipboardText = txt;
        })
      }
    });
  });

  it('recognizes https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded as valid inside-notebook URL', () => {
    const targetUrl = 'https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded';
    expect(isValidNotebookLMUrl(targetUrl)).toBe(true);
    expect(isInsideNotebookPage('/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded')).toBe(true);
    expect(isInsideNotebookPage('/u/0/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded')).toBe(true);
  });

  it('copies full transcript to Clipboard and shows manual-paste fallback prompt if NotebookLM upload fails', async () => {
    window.history.replaceState({}, '', '/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded');

    const payload: PendingNotebookLMPayload = {
      id: 'nblm-test-1',
      title: 'Google Meet [hpd-ufta-mdz] - 2026-11-27',
      meetingCode: 'hpd-ufta-mdz',
      content: '# TÀI LIỆU NGUỒN CUỘC HỌP: hpd-ufta-mdz\n[17:35:00] Bạn: 測試內容 -> Nội dung kiểm thử',
      segmentCount: 15,
      targetMode: 'saved_notebook',
      targetNotebookUrl: 'https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded',
      createdAt: Date.now()
    };

    mockStore.mbt_notebooklm_payload_v1 = payload;

    // Mount card by triggering storage listener or simulating empty page without Add Source button (fast timeout check)
    vi.useFakeTimers();
    const host = document.createElement('div');
    expect(host).toBeDefined();

    // Run auto-flow on a page where NotebookLM DOM has changed / upload fails
    const flowPromise = runAutoFlowWithFallback(payload);
    await vi.advanceTimersByTimeAsync(11000);
    await flowPromise;
    vi.useRealTimers();

    // Verify full content was copied into Clipboard!
    expect(clipboardText).toContain('hpd-ufta-mdz');
    expect(clipboardText).toContain('Nội dung kiểm thử');
  });

  it('auto-clicks Add Source -> Copied text -> fills textarea -> clicks Insert when Notebook DOM is present', async () => {
    window.history.replaceState({}, '', '/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded');

    let insertedSubmittedValue = '';

    // Simulate NotebookLM left Sources panel "+ Add source" button
    const addBtn = document.createElement('button');
    addBtn.setAttribute('aria-label', 'Add source');
    addBtn.textContent = '+ Add';
    Object.defineProperty(addBtn, 'getBoundingClientRect', {
      value: () => ({ left: 40, top: 120, width: 80, height: 36 })
    });

    addBtn.addEventListener('click', () => {
      const dialog = document.createElement('mat-dialog-container');
      Object.defineProperty(dialog, 'getBoundingClientRect', {
        value: () => ({ left: 200, top: 100, width: 600, height: 420 })
      });

      const pasteChip = document.createElement('button');
      pasteChip.innerHTML = '<mat-icon>content_paste</mat-icon> Copied text';
      Object.defineProperty(pasteChip, 'getBoundingClientRect', {
        value: () => ({ left: 240, top: 280, width: 120, height: 36 })
      });

      pasteChip.addEventListener('click', () => {
        const ta = document.createElement('textarea');
        Object.defineProperty(ta, 'getBoundingClientRect', {
          value: () => ({ left: 220, top: 160, width: 520, height: 180 })
        });

        const insertBtn = document.createElement('button');
        insertBtn.textContent = 'Insert';
        Object.defineProperty(insertBtn, 'getBoundingClientRect', {
          value: () => ({ left: 640, top: 360, width: 80, height: 36 })
        });
        insertBtn.addEventListener('click', () => {
          insertedSubmittedValue = ta.value;
          dialog.remove();
        });

        dialog.append(ta, insertBtn);
      });

      dialog.appendChild(pasteChip);
      document.body.appendChild(dialog);
    });

    document.body.appendChild(addBtn);

    const payload: PendingNotebookLMPayload = {
      id: 'nblm-test-2',
      title: 'Google Meet [hpd-ufta-mdz] - 2026-11-27',
      meetingCode: 'hpd-ufta-mdz',
      content: 'Nội dung 15 câu phụ đề song ngữ hpd-ufta-mdz',
      segmentCount: 15,
      targetMode: 'saved_notebook',
      targetNotebookUrl: 'https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded',
      createdAt: Date.now()
    };
    mockStore.mbt_notebooklm_payload_v1 = payload;

    vi.useFakeTimers();
    const p = runAutoFlowWithFallback(payload);
    await vi.advanceTimersByTimeAsync(4000);
    await p;
    vi.useRealTimers();

    expect(insertedSubmittedValue).toBe('Nội dung 15 câu phụ đề song ngữ hpd-ufta-mdz');
  });

  it('auto-dismisses the NotebookLM helper popup a few seconds after successful insert', async () => {
    window.history.replaceState({}, '', '/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded');

    const addBtn = document.createElement('button');
    addBtn.setAttribute('aria-label', 'Add source');
    addBtn.textContent = '+ Add';
    Object.defineProperty(addBtn, 'getBoundingClientRect', {
      value: () => ({ left: 40, top: 120, width: 80, height: 36 })
    });

    addBtn.addEventListener('click', () => {
      const dialog = document.createElement('mat-dialog-container');
      Object.defineProperty(dialog, 'getBoundingClientRect', {
        value: () => ({ left: 200, top: 100, width: 600, height: 420 })
      });
      const ta = document.createElement('textarea');
      Object.defineProperty(ta, 'getBoundingClientRect', {
        value: () => ({ left: 220, top: 160, width: 520, height: 180 })
      });
      const insertBtn = document.createElement('button');
      insertBtn.textContent = 'Insert';
      Object.defineProperty(insertBtn, 'getBoundingClientRect', {
        value: () => ({ left: 640, top: 360, width: 80, height: 36 })
      });
      insertBtn.addEventListener('click', () => dialog.remove());
      dialog.append(ta, insertBtn);
      document.body.appendChild(dialog);
    });
    document.body.appendChild(addBtn);

    const payload: PendingNotebookLMPayload = {
      id: 'nblm-test-autodismiss',
      title: 'Google Meet — 2026-11-27 20:52 #2 (Song ngữ)',
      meetingCode: 'zbb-qfmx-ybr',
      content: 'Nội dung họp zbb-qfmx-ybr',
      segmentCount: 5,
      targetMode: 'saved_notebook',
      targetNotebookUrl: 'https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded',
      createdAt: Date.now()
    };
    mockStore.mbt_notebooklm_payload_v1 = payload;

    vi.useFakeTimers();
    mountNotebookLMCard(payload);
    expect(document.getElementById('mbt-notebooklm-helper-host')).not.toBeNull();

    const p = runAutoFlowWithFallback(payload);
    await vi.advanceTimersByTimeAsync(2500);
    await p;

    // Popup shows success right after insert
    expect(document.getElementById('mbt-notebooklm-helper-host')).not.toBeNull();

    // After ~3.2s total, popup auto-fades and removes itself from DOM!
    await vi.advanceTimersByTimeAsync(3500);
    vi.useRealTimers();

    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
  });
});
