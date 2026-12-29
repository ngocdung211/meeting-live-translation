// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeMessage, VocabularyItem } from '../src/shared/types';
import { createVocabularyItemRecord } from '../src/shared/vocabulary';
import { resetVocabularyDbForTests } from '../src/shared/vocabulary-db';

const loadSidePanelHtml = () =>
  readFileSync(resolve(__dirname, '../src/sidepanel/sidepanel.html'), 'utf8').replace(
    /<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g,
    ''
  );

function setupPanelWithMockRuntime(
  initialItems: VocabularyItem[] = [],
  initialStorage: Record<string, unknown> = {}
) {
  let items = [...initialItems];
  const store: Record<string, unknown> = {
    mbt_settings_v1: {},
    mbt_gemma4_clean_v10: true,
    ...initialStorage
  };
  const storageListeners: Array<
    (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
  > = [];
  const runtimeListeners: Array<(msg: RuntimeMessage) => void> = [];

  const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
    switch (msg.type) {
      case 'GET_SESSION_STATE':
        return { ok: true, session: null, archive: [] };
      case 'GET_MEET_STATUS':
        return { ok: true, hasMeetTab: false, inRoom: false, captionDetected: false, meetingCode: '', platform: 'meet' };
      case 'GET_ACTIVE_SITE_STATE':
        return { ok: true, hostname: 'zh.wikipedia.org', url: 'https://zh.wikipedia.org/', supported: true, readingMode: 'off', blacklisted: false };
      case 'VOCABULARY_LIST':
        return { ok: true, items };
      case 'VOCABULARY_REMOVE': {
        const before = items.length;
        items = items.filter((i) => i.id !== msg.id);
        return { ok: true, removed: items.length < before };
      }
      case 'VOCABULARY_EXPORT': {
        const { exportVocabularyToCsv, exportVocabularyToJson } = await import(
          '../src/shared/vocabulary-io'
        );
        const content =
          msg.format === 'csv' ? exportVocabularyToCsv(items) : exportVocabularyToJson(items);
        return {
          ok: true,
          format: msg.format,
          content,
          filename: `vocabulary-2026-12-16.${msg.format}`,
          itemCount: items.length
        };
      }
      case 'VOCABULARY_IMPORT': {
        const { parseAndValidateVocabularyImport } = await import('../src/shared/vocabulary-io');
        const preview = parseAndValidateVocabularyImport(msg.content, msg.format, items);
        if (preview.validItems.length === 0 && preview.errorCount > 0) {
          return {
            ok: false,
            error: preview.errors[0]?.message || 'Malformed import',
            addedCount: 0,
            duplicateCount: preview.duplicateCount,
            errorCount: preview.errorCount,
            errors: preview.errors
          };
        }
        const added = preview.validItems.map((input) =>
          createVocabularyItemRecord(input, { allowExistingSourceUrl: true })
        );
        items = [...added, ...items];
        return {
          ok: true,
          addedCount: added.length,
          duplicateCount: preview.duplicateCount,
          errorCount: preview.errorCount,
          errors: preview.errors,
          items: added
        };
      }
      case 'PREPARE_VOCAB_NOTEBOOKLM': {
        const { formatVocabularyForNotebookLM } = await import('../src/shared/vocabulary-io');
        const list = Array.isArray(msg.items) && msg.items.length > 0 ? msg.items : items;
        const { title, content } = formatVocabularyForNotebookLM(list, 'vi');
        return { ok: true, title, content, itemCount: list.length };
      }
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
      onActivated: { addListener: () => {} },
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
    setItems: (next: VocabularyItem[]) => {
      items = next;
    },
    deliverRuntimeMessage: (msg: RuntimeMessage) => runtimeListeners.forEach((cb) => cb(msg))
  };
}

describe('Side Panel Vocabulary tab', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
  });

  afterEach(() => {
    resetVocabularyDbForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
    document.body.replaceChildren();
  });

  it('lists, searches, speaks, removes, and toggles opt-in sourceUrl capture completely offline', async () => {
    vi.useFakeTimers();
    const item1 = createVocabularyItemRecord({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng phát triển',
      contextSentence: '這個市場很有潛力。',
      createdAt: 2000
    });
    const item2 = createVocabularyItemRecord({
      word: '銀行',
      traditional: '銀行',
      simplified: '银行',
      pinyin: 'yín háng',
      hanViet: 'ngân hàng',
      meaning: 'ngân hàng',
      contextSentence: '我去銀行辦事。',
      createdAt: 1000
    });
    const env = setupPanelWithMockRuntime([item1, item2]);

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-vocabulary')?.click();
    await vi.advanceTimersByTimeAsync(0);

    const listEl = document.getElementById('vocab-list')!;
    expect(listEl.querySelectorAll('.vocab-card')).toHaveLength(2);
    expect(document.getElementById('vocab-count-badge')?.textContent).toBe('2');
    expect(listEl.textContent).toContain('潛力');
    expect(listEl.textContent).toContain('tiềm lực');
    expect(listEl.textContent).toContain('這個市場很有潛力。');

    // Offline search filters across Simplified/Traditional, Pinyin, Hán Việt, meaning
    const searchInp = document.getElementById('inp-vocab-search') as HTMLInputElement;
    searchInp.value = 'yin hang';
    searchInp.dispatchEvent(new Event('input', { bubbles: true }));
    expect(listEl.querySelectorAll('.vocab-card')).toHaveLength(1);
    expect(listEl.textContent).toContain('銀行');

    searchInp.value = '';
    searchInp.dispatchEvent(new Event('input', { bubbles: true }));
    expect(listEl.querySelectorAll('.vocab-card')).toHaveLength(2);

    // Opt-in sourceUrl toggle is off by default and persists when enabled
    const chkUrl = document.getElementById('chk-vocab-capture-url') as HTMLInputElement;
    expect(chkUrl.checked).toBe(false);
    chkUrl.checked = true;
    chkUrl.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect((env.store.mbt_settings_v1 as { vocabCaptureSourceUrl?: boolean }).vocabCaptureSourceUrl).toBe(true);

    // Delete item
    const firstRemove = listEl.querySelector<HTMLButtonElement>('.vocab-remove-btn')!;
    firstRemove.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'VOCABULARY_REMOVE',
      id: item1.id
    });
    expect(listEl.querySelectorAll('.vocab-card')).toHaveLength(1);
    expect(document.getElementById('vocab-count-badge')?.textContent).toBe('1');
  });

  it('previews JSON/CSV imports with counts and errors, rejects invalid files, and exports JSON/CSV', async () => {
    vi.useFakeTimers();
    const existing = createVocabularyItemRecord({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng',
      contextSentence: 'Original context.',
      createdAt: 1000
    });
    const env = setupPanelWithMockRuntime([existing]);

    const createdUrls: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
        if (!(blob instanceof Blob)) throw new Error('Expected a vocabulary file');
        createdUrls.push(blob);
        return 'blob:test-url';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-vocabulary')?.click();
    await vi.advanceTimersByTimeAsync(0);

    // Export JSON and CSV
    document.getElementById('btn-vocab-export-json')?.click();
    await vi.advanceTimersByTimeAsync(0);
    document.getElementById('btn-vocab-export-csv')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({ type: 'VOCABULARY_EXPORT', format: 'json' });
    expect(env.sendMessage).toHaveBeenCalledWith({ type: 'VOCABULARY_EXPORT', format: 'csv' });
    expect(createdUrls).toHaveLength(2);

    // Select a CSV file with 1 valid item, 1 duplicate, and 1 malformed row
    const csvContent = [
      'word,traditional,simplified,pinyin,hanViet,meaning,contextSentence',
      '潜力,潛力,潜力,qián lì,tiềm lực,tiềm năng,Duplicate must not overwrite',
      '學習,學習,学习,xué xí,học tập,học tập,我每天學習。',
      ',,,,,,missing word'
    ].join('\n');

    const fileInput = document.getElementById('inp-vocab-import-file') as HTMLInputElement;
    const file = new File([csvContent], 'vocab.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', { value: async () => csvContent });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    const previewEl = document.getElementById('vocab-import-preview')!;
    expect(previewEl.classList.contains('hidden')).toBe(false);
    expect(previewEl.textContent).toContain('1');
    expect(document.getElementById('vocab-import-errors')?.textContent).toContain('4');

    // Confirm import
    document.getElementById('btn-vocab-import-confirm')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(previewEl.classList.contains('hidden')).toBe(true);
    expect(document.querySelectorAll('#vocab-list .vocab-card')).toHaveLength(2);

    // Malformed file disables confirm button and does not alter saved items
    const badFile = new File(['{bad-json'], 'bad.json', { type: 'application/json' });
    Object.defineProperty(badFile, 'text', { value: async () => '{bad-json' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [badFile] });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    const confirmBtn = document.getElementById('btn-vocab-import-confirm') as HTMLButtonElement;
    expect(previewEl.classList.contains('hidden')).toBe(false);
    expect(confirmBtn.disabled).toBe(true);
    expect(document.querySelectorAll('#vocab-list .vocab-card')).toHaveLength(2);
  });

  it('refreshes live on VOCABULARY_UPDATED, speaks items with voice warning, renders opt-in sourceUrl, and omits Details button', async () => {
    vi.useFakeTimers();
    const speakMock = vi.fn();
    let voices: Array<{ lang: string; voiceURI: string }> = [{ lang: 'zh-TW', voiceURI: 'tw-1' }];
    vi.stubGlobal('speechSynthesis', {
      speak: speakMock,
      cancel: vi.fn(),
      getVoices: () => voices.map(v => ({ localService: true, ...v }))
    });
    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        text: string;
        lang = '';
        rate = 1;
        voice: unknown = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }
    );

    const env = setupPanelWithMockRuntime([]);
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-vocabulary')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelectorAll('#vocab-list .vocab-card')).toHaveLength(0);

    const newItem = createVocabularyItemRecord(
      {
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        pinyin: 'qián lì',
        hanViet: 'tiềm lực',
        meaning: 'tiềm năng',
        contextSentence: '很有潛力。',
        sourceUrl: 'https://zh.wikipedia.org/wiki/Test'
      },
      { captureSourceUrl: true }
    );
    env.setItems([newItem]);
    env.deliverRuntimeMessage({ type: 'VOCABULARY_UPDATED' });
    await vi.advanceTimersByTimeAsync(0);

    const card = document.querySelector<HTMLElement>('#vocab-list .vocab-card')!;
    expect(card).not.toBeNull();
    expect(card.querySelector<HTMLAnchorElement>('.vocab-source-link')?.href).toBe(
      'https://zh.wikipedia.org/wiki/Test'
    );

    // Speech works and surfaces missing-voice warning when unavailable
    card.querySelector<HTMLButtonElement>('.vocab-speak-btn')?.click();
    expect(speakMock).toHaveBeenCalledTimes(1);
    voices = [{ lang: 'en-US', voiceURI: 'en-1' }];
    card.querySelector<HTMLButtonElement>('.vocab-speak-btn')?.click();
    const notice = document.getElementById('vocab-status-notice')!;
    expect(notice.classList.contains('hidden')).toBe(false);
    expect(notice.textContent).toContain('zh-TW');

    // Details button was removed with the Dictionary tab
    expect(card.querySelector('.vocab-details-btn')).toBeNull();
    expect(card.textContent).not.toContain('Chi tiết');
    expect(card.textContent).not.toContain('Details');
    expect(card.textContent).not.toContain('詳細資料');
  });

  it('lazy-loads and lazy-renders Vocabulary only when the Vocabulary tab is opened', async () => {
    vi.useFakeTimers();
    const item = createVocabularyItemRecord({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng',
      contextSentence: '這個市場很有潛力。',
      createdAt: 1000
    });
    const env = setupPanelWithMockRuntime([item]);

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    const vocabListCalls = () =>
      env.sendMessage.mock.calls.filter(([m]) => m?.type === 'VOCABULARY_LIST').length;

    // On initial load (Live Captions active), Vocabulary must NOT be fetched or rendered.
    expect(vocabListCalls()).toBe(0);
    expect(document.querySelectorAll('#vocab-list .vocab-card')).toHaveLength(0);

    // Unrelated settings change while on another tab must NOT fetch or render Vocabulary.
    await chrome.storage.local.set({
      mbt_settings_v1: { zhFontSize: 22 }
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(vocabListCalls()).toBe(0);
    expect(document.querySelectorAll('#vocab-list .vocab-card')).toHaveLength(0);

    // VOCABULARY_UPDATED while inactive marks dirty without eagerly querying.
    env.deliverRuntimeMessage({ type: 'VOCABULARY_UPDATED' });
    await vi.advanceTimersByTimeAsync(0);
    expect(vocabListCalls()).toBe(0);

    // Opening the Vocabulary tab loads and renders on demand.
    document.getElementById('top-tab-vocabulary')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vocabListCalls()).toBe(1);
    expect(document.querySelectorAll('#vocab-list .vocab-card')).toHaveLength(1);

    // Returning to Live Captions then back to Vocabulary without changes reuses loaded state.
    document.getElementById('top-tab-live')?.click();
    await vi.advanceTimersByTimeAsync(0);
    document.getElementById('top-tab-vocabulary')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vocabListCalls()).toBe(1);

    // Updating while inactive then reopening Vocabulary refreshes once.
    document.getElementById('top-tab-live')?.click();
    env.deliverRuntimeMessage({ type: 'VOCABULARY_UPDATED' });
    await vi.advanceTimersByTimeAsync(0);
    expect(vocabListCalls()).toBe(1);
    document.getElementById('top-tab-vocabulary')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vocabListCalls()).toBe(2);
  });

  it('presents Vocabulary NotebookLM and Quizlet/Anki copy as primary controls with collapsed backup disclosure', async () => {
    vi.useFakeTimers();
    const clipboardWrites: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (txt: string) => {
          clipboardWrites.push(txt);
        })
      }
    });

    const item = createVocabularyItemRecord({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'tiềm năng',
      contextSentence: '這個市場很有潛力。',
      createdAt: 1000
    });
    const env = setupPanelWithMockRuntime([item], {
      mbt_settings_v1: {
        uiLocale: 'en',
        defaultNotebookUrl: 'https://notebook.google.com/notebook/meeting-nb',
        vocabNotebookUrl: '',
        savedNotebooks: [
          { id: 'b', title: 'Zebra Vocab', url: 'https://notebook.google.com/notebook/zebra-vocab' },
          { id: 'a', title: 'Alpha Vocab', url: 'https://notebook.google.com/notebook/alpha-vocab' }
        ]
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-vocabulary')?.click();
    await vi.advanceTimersByTimeAsync(0);

    // Backup/Restore disclosure is collapsed by default and houses existing backup controls.
    const backupDetails = document.getElementById('vocab-backup-details') as HTMLDetailsElement;
    expect(backupDetails).not.toBeNull();
    expect(backupDetails.open).toBe(false);
    expect(backupDetails.querySelector('#btn-vocab-export-json')).not.toBeNull();
    expect(backupDetails.querySelector('#btn-vocab-export-csv')).not.toBeNull();
    expect(backupDetails.querySelector('#btn-vocab-import-choose')).not.toBeNull();
    expect(backupDetails.querySelector('#chk-vocab-capture-url')).not.toBeNull();

    // Dedicated Vocabulary Notebook selector is sorted and helper link is visible when URL is empty.
    const selNb = document.getElementById('sel-vocab-notebooks') as HTMLSelectElement;
    const urlInp = document.getElementById('inp-vocab-notebook-url') as HTMLInputElement;
    const helperEl = document.getElementById('vocab-nb-helper')!;
    const noticeEl = document.getElementById('vocab-status-notice')!;
    expect(Array.from(selNb.options).slice(1).map((o) => o.textContent)).toEqual([
      'Alpha Vocab',
      'Zebra Vocab'
    ]);
    expect(urlInp.value).toBe('');
    expect(helperEl.classList.contains('hidden')).toBe(false);

    // Sending without a valid URL warns and does not dispatch PREPARE_VOCAB_NOTEBOOKLM.
    document.getElementById('btn-vocab-send-notebooklm')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage.mock.calls.some(([m]) => m?.type === 'PREPARE_VOCAB_NOTEBOOKLM')).toBe(false);
    expect(noticeEl.classList.contains('warn')).toBe(true);

    // Selecting a notebook populates URL, hides helper, and persists vocabNotebookUrl without overwriting defaultNotebookUrl.
    selNb.value = 'https://notebook.google.com/notebook/alpha-vocab';
    selNb.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(urlInp.value).toBe('https://notebook.google.com/notebook/alpha-vocab');
    expect(helperEl.classList.contains('hidden')).toBe(true);
    expect(env.store.mbt_settings_v1).toMatchObject({
      defaultNotebookUrl: 'https://notebook.google.com/notebook/meeting-nb',
      vocabNotebookUrl: 'https://notebook.google.com/notebook/alpha-vocab'
    });

    // Send to NotebookLM dispatches PREPARE_VOCAB_NOTEBOOKLM with kind snapshot and pre-copies sheet.
    document.getElementById('btn-vocab-send-notebooklm')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.sendMessage).toHaveBeenCalledWith({
      type: 'PREPARE_VOCAB_NOTEBOOKLM',
      targetNotebookUrl: 'https://notebook.google.com/notebook/alpha-vocab',
      items: [item]
    });
    expect(clipboardWrites[0]).toContain('潛力');
    expect(clipboardWrites[0]).toContain('Flashcards');

    // Copy for Quizlet / Anki outputs clean 2-column TSV and confirms inline.
    clipboardWrites.length = 0;
    document.getElementById('btn-vocab-copy-flashcards')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboardWrites[0]).toBe('潛力 (qián lì)\ttiềm năng · Hán Việt: tiềm lực · 這個市場很有潛力。');
    expect(noticeEl.classList.contains('hidden')).toBe(false);
    expect(noticeEl.textContent).toMatch(/Quizlet|Anki/i);
  });

  it('restores recent vocabulary NOTEBOOK_EXPORT_STATUS, ignores stale or caption status, and supports live updates with Retry Copy', async () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 29, 9, 0, 0);
    vi.setSystemTime(now);

    const clipboardWrites: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (txt: string) => {
          clipboardWrites.push(txt);
        })
      }
    });

    const item = createVocabularyItemRecord({
      word: '銀行',
      traditional: '銀行',
      simplified: '银行',
      pinyin: 'yín háng',
      hanViet: 'ngân hàng',
      meaning: 'bank',
      contextSentence: '我去銀行。',
      createdAt: 1000
    });

    // Recent (< 5 min) vocabulary status is restored.
    const env = setupPanelWithMockRuntime([item], {
      mbt_settings_v1: { uiLocale: 'en' },
      mbt_notebooklm_status_v1: {
        payloadId: 'nblm-v-restore',
        kind: 'vocabulary',
        state: 'success',
        message: 'Vocabulary source pasted and saved to Notebook automatically!',
        timestamp: now - 2 * 60 * 1000
      }
    });

    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('top-tab-vocabulary')?.click();
    await vi.advanceTimersByTimeAsync(0);
    const noticeEl = document.getElementById('vocab-status-notice')!;
    expect(noticeEl.classList.contains('hidden')).toBe(false);
    expect(noticeEl.textContent).toContain('Vocabulary source pasted and saved');

    // Live caption status must be ignored by Vocabulary tab.
    env.deliverRuntimeMessage({
      type: 'NOTEBOOK_EXPORT_STATUS',
      status: {
        payloadId: 'nblm-c-1',
        kind: 'captions',
        state: 'error',
        message: 'CAPTION ERROR SHOULD NOT APPEAR',
        timestamp: now
      }
    });
    expect(noticeEl.textContent).not.toContain('CAPTION ERROR');

    // Live vocabulary progress -> fallback with Retry Copy button.
    env.deliverRuntimeMessage({
      type: 'NOTEBOOK_EXPORT_STATUS',
      status: {
        payloadId: 'nblm-v-2',
        kind: 'vocabulary',
        state: 'progress',
        message: 'Uploading vocabulary source...',
        timestamp: now
      }
    });
    expect(noticeEl.classList.contains('progress')).toBe(true);
    expect(noticeEl.textContent).toContain('Uploading vocabulary source...');

    env.deliverRuntimeMessage({
      type: 'NOTEBOOK_EXPORT_STATUS',
      status: {
        payloadId: 'nblm-v-2',
        kind: 'vocabulary',
        state: 'fallback',
        message: 'Content copied. Press Cmd+V.',
        timestamp: now
      }
    });
    expect(noticeEl.classList.contains('warn')).toBe(true);
    const retryBtn = noticeEl.querySelector<HTMLButtonElement>('.status-actions button');
    expect(retryBtn).not.toBeNull();
    retryBtn?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboardWrites.at(-1)).toContain('銀行');

    // Clean unmount and verify stale (>= 5 min) status is ignored.
    vi.resetModules();
    document.body.replaceChildren();
    setupPanelWithMockRuntime([item], {
      mbt_settings_v1: { uiLocale: 'en' },
      mbt_notebooklm_status_v1: {
        payloadId: 'nblm-v-stale',
        kind: 'vocabulary',
        state: 'success',
        message: 'STALE VOCAB STATUS',
        timestamp: now - 6 * 60 * 1000
      }
    });
    document.body.innerHTML = loadSidePanelHtml();
    await import('../src/sidepanel/index');
    await vi.advanceTimersByTimeAsync(0);
    expect(document.getElementById('vocab-status-notice')?.classList.contains('hidden')).toBe(true);
  });
});
