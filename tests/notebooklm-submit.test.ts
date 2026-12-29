// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isInsideNotebookPage,
  runAutoFlowWithFallback,
  scanNotebooksOnPage
} from '../src/content-notebooklm/index';
import {
  getNotebookExportStatus,
  setNotebookExportStatus
} from '../src/shared/storage';
import {
  isValidNotebookLMUrl,
  type NotebookExportStatus,
  type PendingNotebookLMPayload
} from '../src/shared/types';

const sendMessage = vi.fn(async (_msg?: unknown) => ({ ok: true }));
vi.stubGlobal('chrome', { runtime: { sendMessage } });

function emittedStatuses(): NotebookExportStatus[] {
  return sendMessage.mock.calls
    .map((args) => args[0] as { type?: string; status?: NotebookExportStatus } | undefined)
    .filter((msg): msg is { type: 'NOTEBOOK_EXPORT_STATUS'; status: NotebookExportStatus } =>
      msg?.type === 'NOTEBOOK_EXPORT_STATUS' && Boolean(msg.status)
    )
    .map((msg) => msg.status);
}

describe('Silent NotebookLM Auto-Submit & Status Reporting', () => {
  let clipboardText = '';

  beforeEach(() => {
    sendMessage.mockReset();
    sendMessage.mockImplementation(async () => ({ ok: true }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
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

  it('copies full transcript to Clipboard and emits fallback status with zero injected helper DOM if upload times out', async () => {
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

    vi.useFakeTimers();
    const flowPromise = runAutoFlowWithFallback(payload, 'en');
    await vi.advanceTimersByTimeAsync(11000);
    await flowPromise;
    vi.useRealTimers();

    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
    expect(clipboardText).toContain('hpd-ufta-mdz');
    expect(clipboardText).toContain('Nội dung kiểm thử');

    const statuses = emittedStatuses();
    expect(statuses.length).toBeGreaterThanOrEqual(2);
    expect(statuses[0]).toMatchObject({
      payloadId: 'nblm-test-1',
      kind: 'captions',
      state: 'progress'
    });
    const last = statuses[statuses.length - 1];
    expect(last).toMatchObject({
      payloadId: 'nblm-test-1',
      kind: 'captions',
      state: 'fallback'
    });
    expect(last.message).toContain('Cmd+V');
    expect(last.message).toContain('Ctrl+V');
  });

  it('silently auto-clicks Add Source -> Copied text -> fills textarea -> clicks Insert and emits caption success status', async () => {
    window.history.replaceState({}, '', '/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded');

    let insertedSubmittedValue = '';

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

    vi.useFakeTimers();
    const p = runAutoFlowWithFallback(payload, 'en');
    await vi.advanceTimersByTimeAsync(4000);
    await p;
    vi.useRealTimers();

    expect(insertedSubmittedValue).toBe('Nội dung 15 câu phụ đề song ngữ hpd-ufta-mdz');
    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
    expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEAR_NOTEBOOK_PAYLOAD' });

    const statuses = emittedStatuses();
    expect(statuses.some((s) => s.state === 'progress' && s.kind === 'captions')).toBe(true);
    const success = statuses.find((s) => s.state === 'success');
    expect(success).toMatchObject({
      payloadId: 'nblm-test-2',
      kind: 'captions',
      state: 'success'
    });
    expect(success?.message).toContain('Caption source pasted and saved to Notebook automatically!');
  });

  it('emits vocabulary-specific success status when payload kind is vocabulary', async () => {
    window.history.replaceState({}, '', '/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded');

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

    const payload: PendingNotebookLMPayload = {
      id: 'nblm-vocab-1',
      kind: 'vocabulary',
      title: 'Saved Vocabulary',
      meetingCode: 'vocab',
      content: '潛力\tqiánlì\tpotential',
      segmentCount: 1,
      targetMode: 'saved_notebook',
      targetNotebookUrl: 'https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded',
      createdAt: Date.now()
    };

    vi.useFakeTimers();
    const p = runAutoFlowWithFallback(payload, 'en');
    await vi.advanceTimersByTimeAsync(2500);
    await p;
    vi.useRealTimers();

    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
    const statuses = emittedStatuses();
    expect(statuses.some((s) => s.state === 'progress' && s.kind === 'vocabulary' && s.message.toLowerCase().includes('vocabulary'))).toBe(true);
    const success = statuses.find((s) => s.state === 'success');
    expect(success).toMatchObject({
      payloadId: 'nblm-vocab-1',
      kind: 'vocabulary',
      state: 'success'
    });
    expect(success?.message.toLowerCase()).toContain('vocabulary');
  });

  it('emits vocabulary-specific fallback and error guidance without mounting popup DOM or referencing .txt downloads', async () => {
    window.history.replaceState({}, '', '/');

    const payload: PendingNotebookLMPayload = {
      id: 'nblm-vocab-home',
      kind: 'vocabulary',
      title: 'Chinese Vocabulary Sheet (2 items)',
      meetingCode: 'vocabulary',
      content: '### 1. 潛力\n- Pinyin: qián lì',
      segmentCount: 2,
      targetMode: 'saved_notebook',
      targetNotebookUrl: 'https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded',
      createdAt: Date.now()
    };

    await runAutoFlowWithFallback(payload, 'en');
    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
    const enFallback = emittedStatuses().at(-1);
    expect(enFallback).toMatchObject({
      payloadId: 'nblm-vocab-home',
      kind: 'vocabulary',
      state: 'fallback'
    });
    expect(enFallback?.message).toContain('Vocabulary Notebook');
    expect(enFallback?.message).toContain('Cmd+V');

    sendMessage.mockClear();
    await runAutoFlowWithFallback({ ...payload, id: 'nblm-vocab-home-vi' }, 'vi');
    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
    const viFallback = emittedStatuses().at(-1);
    expect(viFallback).toMatchObject({
      payloadId: 'nblm-vocab-home-vi',
      kind: 'vocabulary',
      state: 'fallback'
    });
    expect(viFallback?.message).toContain('Notebook Từ vựng');

    // Error with failed clipboard points to Vocabulary tab Retry Copy instead of .txt download.
    window.history.replaceState({}, '', '/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error('Clipboard denied'); }) }
    });
    document.execCommand = vi.fn(() => false);
    const origQueryAll = document.querySelectorAll.bind(document);
    const spy = vi.spyOn(document, 'querySelectorAll').mockImplementation((sel: string) => {
      if (sel.includes('mat-dialog-container')) throw new Error('DOM crash');
      return origQueryAll(sel);
    });

    sendMessage.mockClear();
    vi.useFakeTimers();
    const errPromise = runAutoFlowWithFallback({ ...payload, id: 'nblm-vocab-err' }, 'en');
    await vi.advanceTimersByTimeAsync(1000);
    await errPromise;
    vi.useRealTimers();
    spy.mockRestore();

    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
    const errStatus = emittedStatuses().find((s) => s.state === 'error');
    expect(errStatus).toMatchObject({
      payloadId: 'nblm-vocab-err',
      kind: 'vocabulary',
      state: 'error'
    });
    expect(errStatus?.message.toLowerCase()).toContain('vocabulary');
    expect(errStatus?.message).not.toContain('.txt');
  });

  it('emits localized fallback guidance on dashboard without mounting any popup DOM', async () => {
    window.history.replaceState({}, '', '/');

    const payloadEn: PendingNotebookLMPayload = {
      id: 'nblm-en-home',
      title: 'Meeting — Weekly Sync',
      meetingCode: 'abc-defg-hij',
      content: 'Hello team.',
      segmentCount: 1,
      targetMode: 'saved_notebook',
      targetNotebookUrl: 'https://notebook.google.com/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded',
      exportOptions: { includeTranslation: true, includePinyin: false, locale: 'en' },
      createdAt: Date.now()
    };

    await runAutoFlowWithFallback(payloadEn, 'en');
    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
    const enStatus = emittedStatuses().at(-1);
    expect(enStatus).toMatchObject({
      payloadId: 'nblm-en-home',
      kind: 'captions',
      state: 'fallback'
    });
    expect(enStatus?.message).toContain('Open your default Notebook');
    expect(enStatus?.message).toContain('Cmd+V');

    sendMessage.mockClear();
    await runAutoFlowWithFallback({ ...payloadEn, id: 'nblm-vi-home' }, 'vi');
    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
    const viStatus = emittedStatuses().at(-1);
    expect(viStatus).toMatchObject({
      payloadId: 'nblm-vi-home',
      kind: 'captions',
      state: 'fallback'
    });
    expect(viStatus?.message).toContain('Notebook mặc định');
    expect(viStatus?.message).toContain('Cmd+V');
  });

  it('emits error status when auto-flow throws unexpectedly and ignores closed-panel sendMessage errors', async () => {
    window.history.replaceState({}, '', '/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded');

    const origQueryAll = document.querySelectorAll.bind(document);
    const spy = vi.spyOn(document, 'querySelectorAll').mockImplementation((sel: string) => {
      if (sel.includes('mat-dialog-container')) {
        throw new Error('DOM mutation crash');
      }
      return origQueryAll(sel);
    });

    const payload: PendingNotebookLMPayload = {
      id: 'nblm-err-1',
      title: 'Broken DOM Test',
      meetingCode: 'err-code',
      content: 'Fallback content',
      segmentCount: 3,
      targetMode: 'saved_notebook',
      createdAt: Date.now()
    };

    vi.useFakeTimers();
    const p = runAutoFlowWithFallback(payload, 'en');
    await vi.advanceTimersByTimeAsync(1000);
    await p;
    vi.useRealTimers();
    spy.mockRestore();

    const errStatus = emittedStatuses().find((s) => s.state === 'error');
    expect(errStatus).toMatchObject({
      payloadId: 'nblm-err-1',
      kind: 'captions',
      state: 'error'
    });
    expect(errStatus?.message).toContain('DOM mutation crash');

    sendMessage.mockRejectedValue(new Error('Could not establish connection. Receiving end does not exist.'));
    window.history.replaceState({}, '', '/');
    await expect(runAutoFlowWithFallback({ ...payload, id: 'nblm-closed-panel' }, 'en')).resolves.toBeUndefined();
    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
  });

  it('continues discovering notebook title and URL silently', () => {
    window.history.replaceState({}, '', '/notebook/788cffdf-80f4-4141-8ec5-1899df6b8ded');
    document.body.innerHTML = '<h1 class="notebook-title">Weekly Chinese Standup</h1>';

    const discovered = scanNotebooksOnPage();
    expect(discovered).toEqual([
      expect.objectContaining({
        id: '788cffdf-80f4-4141-8ec5-1899df6b8ded',
        title: 'Weekly Chinese Standup'
      })
    ]);
    expect(document.getElementById('mbt-notebooklm-helper-host')).toBeNull();
  });

  it('persists and clears NotebookExportStatus under mbt_notebooklm_status_v1', async () => {
    const store: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: {
        local: {
          get: async (keys: string | string[]) =>
            Object.fromEntries([keys].flat().map((k) => [k, store[k]])),
          set: async (items: Record<string, unknown>) => {
            Object.assign(store, items);
          },
          remove: async (key: string) => {
            delete store[key];
          }
        }
      }
    });

    const status: NotebookExportStatus = {
      payloadId: 'nblm-status-1',
      kind: 'captions',
      state: 'success',
      message: 'Caption source pasted and saved to Notebook automatically!',
      timestamp: 1_700_000_000_000
    };

    await setNotebookExportStatus(status);
    expect(store.mbt_notebooklm_status_v1).toEqual(status);
    expect(await getNotebookExportStatus()).toEqual(status);

    await setNotebookExportStatus(null);
    expect('mbt_notebooklm_status_v1' in store).toBe(false);
    expect(await getNotebookExportStatus()).toBeNull();
  });
});
