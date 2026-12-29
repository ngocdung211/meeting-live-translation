// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { annotateReadingTexts } from '../src/background/caption-dictionary';
import { WebLearningController, type WebLearningAdapter } from '../src/content-web/controller';
import { ReadingModeAnnotator } from '../src/content-web/reading-mode';
import type { DictionaryEntry, DictionarySpanMatch } from '../src/shared/dictionary-types';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type ReadingAnnotationToken,
  type RuntimeMessage
} from '../src/shared/types';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
  document.getElementById('mbt-reading-mode-styles')?.remove();
  document.getElementById('mbt-web-learning-host')?.remove();
  document.getElementById('mbt-overlay-host')?.remove();
  window.getSelection()?.removeAllRanges();
});

describe('Reading Mode annotation engine (annotateReadingTexts)', () => {
  it('resolves contextual dictionary Pinyin with pinyin-pro fallback and primary Unihan Hán Việt with zero network calls', async () => {
    const dictGz = readFileSync(join(process.cwd(), 'public/dictionary/entries.json.gz'));
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('dictionary/entries.json.gz')) {
        return new Response(dictGz);
      }
      throw new Error(`Unexpected network call: ${url}`);
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('chrome', {
      runtime: { getURL: (path: string) => `chrome-extension://test/${path}` }
    });

    const pinyinSamples = [
      '這是一個潛力市場',
      '請還書給我',
      '他還沒來',
      'Hello 銀行 123!'
    ];
    const pinyinResult = await annotateReadingTexts(pinyinSamples, 'pinyin');

    expect(pinyinResult).toHaveLength(4);
    expect(pinyinResult[0].map((t) => t.text).join('')).toBe('這是一個潛力市場');
    expect(pinyinResult[0].find((t) => t.text === '潛力')?.reading).toBe('qián lì');
    expect(pinyinResult[0].every((t) => Boolean(t.reading))).toBe(true);

    expect(pinyinResult[1].map((t) => t.text).join('')).toBe('請還書給我');
    expect(pinyinResult[1].find((t) => t.text === '還書')?.reading).toBe('huán shū');

    expect(pinyinResult[2].map((t) => t.text).join('')).toBe('他還沒來');
    const haiToken = pinyinResult[2].find((t) => t.text.includes('還'));
    expect(haiToken?.reading).toContain('hái');

    expect(pinyinResult[3].map((t) => t.text).join('')).toBe('Hello 銀行 123!');
    expect(pinyinResult[3][0]).toEqual({ text: 'Hello ' });
    expect(pinyinResult[3][1]).toEqual({ text: '銀行', reading: 'yín háng' });
    expect(pinyinResult[3][2]).toEqual({ text: ' 123!' });

    const hanVietSamples = ['潛力', '银行', '潛㑸', 'Hello 潛力!'];
    const hanVietResult = await annotateReadingTexts(hanVietSamples, 'han_viet');

    expect(hanVietResult[0].map((t) => t.text).join('')).toBe('潛力');
    expect(hanVietResult[0][0].reading).toBe('tiềm lực');

    expect(hanVietResult[1].map((t) => t.text).join('')).toBe('银行');
    expect(hanVietResult[1][0].reading).toBe('ngân hàng');

    expect(hanVietResult[2].map((t) => t.text).join('')).toBe('潛㑸');
    expect(hanVietResult[2].find((t) => t.text === '潛')?.reading).toBe('tiềm');
    expect(hanVietResult[2].find((t) => t.text === '㑸')?.reading).toBeUndefined();

    expect(hanVietResult[3]).toEqual([
      { text: 'Hello ' },
      { text: '潛力', reading: 'tiềm lực', hanVietSource: 'character-derived' },
      { text: '!' }
    ]);

    const [bank, potential] = await annotateReadingTexts(['银行', '潛力'], 'both');
    expect(bank).toEqual([{ text: '银行', reading: 'yín háng', hanViet: 'ngân hàng', hanVietSource: 'curated' }]);
    expect(potential[0]).toMatchObject({ hanViet: 'tiềm lực', hanVietSource: 'character-derived' });
    document.body.innerHTML = '<a>銀行</a>';
    const link = document.querySelector('a')!;
    const original = link.firstChild;
    const reader = new ReadingModeAnnotator({ annotate: annotateReadingTexts });
    await reader.setMode('both_char');
    expect(Array.from(link.querySelectorAll('rt'), rt => rt.textContent)).toEqual(['yín', 'ngân', 'háng', 'hàng']);
    await reader.setMode('off');
    expect(link.firstChild).toBe(original);
    reader.destroy();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('routes ANNOTATE_READING_TEXT in background service worker with zero remote network calls', async () => {
    const dictGz = readFileSync(join(process.cwd(), 'public/dictionary/entries.json.gz'));
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('dictionary/entries.json.gz')) {
        return new Response(dictGz);
      }
      throw new Error(`Unexpected network call: ${url}`);
    });
    vi.stubGlobal('fetch', fetchSpy);

    const store: Record<string, unknown> = {};
    let listener!: (
      message: RuntimeMessage,
      sender: chrome.runtime.MessageSender,
      reply: (res: unknown) => void
    ) => void;

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async (keys: string | string[]) =>
            Object.fromEntries([keys].flat().map((k) => [k, structuredClone(store[k])])),
          set: async (fields: Record<string, unknown>) => {
            Object.assign(store, structuredClone(fields));
          },
          remove: async (key: string) => {
            delete store[key];
          }
        },
        onChanged: { addListener: () => {} }
      },
      sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
      tabs: { query: async () => [] },
      runtime: {
        getURL: (path: string) => `chrome-extension://test/${path}`,
        onMessage: {
          addListener: (fn: typeof listener) => {
            listener = fn;
          }
        },
        sendMessage: async () => {}
      }
    });

    await import('../src/background/index');

    const res = (await new Promise<unknown>((resolve) =>
      listener(
        { type: 'ANNOTATE_READING_TEXT', texts: ['潛力', '銀行'], mode: 'pinyin' },
        {},
        resolve
      )
    )) as { ok: boolean; annotations?: ReadingAnnotationToken[][] };

    expect(res.ok).toBe(true);
    expect(res.annotations).toEqual([
      [{ text: '潛力', reading: 'qián lì' }],
      [{ text: '銀行', reading: 'yín háng' }]
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('ReadingModeAnnotator — reversible, idempotent ruby & DOM preservation', () => {
  const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  it('annotates Pinyin and Hán Việt reversibly, remains idempotent on repeated toggles, and preserves links and event handlers', async () => {
    const p = document.createElement('p');
    p.append(document.createTextNode('請看 '));
    const link = document.createElement('a');
    link.href = 'https://example.com/bank';
    link.textContent = '台灣銀行';
    const onLinkClick = vi.fn((e: Event) => e.preventDefault());
    link.addEventListener('click', onLinkClick);
    p.append(link, document.createTextNode(' 的報告。'));
    document.body.append(p);

    const originalHtml = p.innerHTML;
    const originalLinkTextNode = link.firstChild as Text;

    const annotate = vi.fn(async (texts: string[], mode: Exclude<import('../src/shared/types').ReadingMode, 'off'>) =>
      texts.map((text) => {
        if (text === '台灣銀行') {
          return mode === 'pinyin'
            ? [
                { text: '台灣', reading: 'Tái wān' },
                { text: '銀行', reading: 'yín háng' }
              ]
            : [
                { text: '台灣', reading: 'Đài Loan' },
                { text: '銀行', reading: 'ngân hàng' }
              ];
        }
        if (text === '請看 ') {
          return mode === 'pinyin'
            ? [{ text: '請看', reading: 'qǐng kàn' }, { text: ' ' }]
            : [{ text: '請看', reading: 'thỉnh khán' }, { text: ' ' }];
        }
        if (text === ' 的報告。') {
          return mode === 'pinyin'
            ? [{ text: ' ' }, { text: '的報告', reading: 'de bào gào' }, { text: '。' }]
            : [{ text: ' ' }, { text: '的報告', reading: 'đích báo cáo' }, { text: '。' }];
        }
        return [{ text }];
      })
    );

    const annotator = new ReadingModeAnnotator({
      doc: document,
      win: window,
      annotate,
      mutationDelayMs: 0
    });

    await annotator.setMode('pinyin');
    await flush();

    expect(document.getElementById('mbt-reading-mode-styles')).not.toBeNull();
    const rubies = Array.from(p.querySelectorAll('ruby[data-mbt-reading="1"]'));
    expect(rubies.length).toBe(4);
    expect(p.querySelectorAll('ruby ruby')).toHaveLength(0);
    expect(link.querySelector('rt')?.textContent).toBe('Tái wān');
    // Original link element & event handler preserved
    expect(p.querySelector('a')).toBe(link);
    link.click();
    expect(onLinkClick).toHaveBeenCalledTimes(1);

    // Repeated toggle to same mode is strictly idempotent
    const callsAfterFirst = annotate.mock.calls.length;
    await annotator.setMode('pinyin');
    await flush();
    expect(annotate.mock.calls.length).toBe(callsAfterFirst);
    expect(p.querySelectorAll('ruby[data-mbt-reading="1"]')).toHaveLength(4);
    expect(p.querySelectorAll('ruby ruby')).toHaveLength(0);

    // Switching directly to Hán Việt replaces cleanly without duplicates
    await annotator.setMode('han_viet');
    await flush();
    expect(p.querySelectorAll('ruby[data-mbt-reading="1"]')).toHaveLength(4);
    expect(p.querySelectorAll('ruby ruby')).toHaveLength(0);
    expect(link.querySelectorAll('rt')[1]?.textContent).toBe('ngân hàng');

    // Toggling back to Off restores exact original DOM & removes style tag
    await annotator.setMode('off');
    expect(p.querySelectorAll('ruby')).toHaveLength(0);
    expect(document.getElementById('mbt-reading-mode-styles')).toBeNull();
    expect(p.innerHTML).toBe(originalHtml);
    expect(link.firstChild).toBe(originalLinkTextNode);
    expect(p.querySelector('a')).toBe(link);
    link.click();
    expect(onLinkClick).toHaveBeenCalledTimes(2);

    annotator.destroy();
  });

  it('skips editable, password, code, hidden, extension Shadow DOM, Caption Surfaces, and complex DOM while preserving selection', async () => {
    const input = document.createElement('input');
    input.type = 'password';
    input.value = '密碼';

    const textarea = document.createElement('textarea');
    textarea.textContent = '輸入框文字';

    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'plaintext-only');
    editable.innerHTML = '<p>可編輯內容</p>';

    const pre = document.createElement('pre');
    pre.innerHTML = '<code>const x = "程式碼";</code>';

    const hiddenDiv = document.createElement('div');
    hiddenDiv.style.display = 'none';
    hiddenDiv.textContent = '隱藏文字';

    const closedDetails = document.createElement('details');
    const detailsSummary = document.createElement('summary');
    detailsSummary.textContent = '摘要';
    const detailsBody = document.createElement('p');
    detailsBody.textContent = '折疊內容';
    closedDetails.append(detailsSummary, detailsBody);

    const overlayHost = document.createElement('div');
    overlayHost.id = 'mbt-overlay-host';
    const overlayShadow = overlayHost.attachShadow({ mode: 'open' });
    const overlaySpan = document.createElement('span');
    overlaySpan.textContent = '字幕覆蓋';
    overlayShadow.append(overlaySpan);

    const ytCaption = document.createElement('div');
    ytCaption.className = 'ytp-caption-window-container';
    ytCaption.innerHTML = '<span class="ytp-caption-segment">直播字幕</span>';

    const meetCaption = document.createElement('div');
    meetCaption.setAttribute('role', 'region');
    meetCaption.setAttribute('aria-label', 'Captions');
    meetCaption.textContent = '會議字幕';

    const existingRuby = document.createElement('ruby');
    existingRuby.innerHTML = '漢<rt>hàn</rt>';

    const editor = document.createElement('div');
    editor.className = 'monaco-editor';
    editor.textContent = '編輯器';

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const svgText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    svgText.textContent = '圖形文字';
    svg.append(svgText);

    const article = document.createElement('p');
    article.textContent = '潛力市場';

    document.body.append(
      input,
      textarea,
      editable,
      pre,
      hiddenDiv,
      closedDetails,
      overlayHost,
      ytCaption,
      meetCaption,
      existingRuby,
      editor,
      svg,
      article
    );

    // Select '潛力' inside `article` before toggling Reading Mode ON
    const range = document.createRange();
    range.setStart(article.firstChild!, 0);
    range.setEnd(article.firstChild!, 2);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const annotate = vi.fn(async (texts: string[]) =>
      texts.map((t) => [{ text: t, reading: t === '潛力市場' ? 'qián lì shì chǎng' : 'zhāi yào' }])
    );

    const annotator = new ReadingModeAnnotator({
      doc: document,
      win: window,
      annotate,
      mutationDelayMs: 0
    });

    await annotator.setMode('pinyin');
    await flush();

    // Only `article` and `detailsSummary` should be annotated
    expect(article.querySelectorAll('ruby[data-mbt-reading="1"]')).toHaveLength(1);
    expect(detailsSummary.querySelectorAll('ruby[data-mbt-reading="1"]')).toHaveLength(1);
    expect(detailsBody.querySelectorAll('ruby')).toHaveLength(0);
    expect(textarea.querySelectorAll('ruby')).toHaveLength(0);
    expect(editable.querySelectorAll('ruby')).toHaveLength(0);
    expect(pre.querySelectorAll('ruby')).toHaveLength(0);
    expect(hiddenDiv.querySelectorAll('ruby')).toHaveLength(0);
    expect(overlayShadow.querySelectorAll('ruby')).toHaveLength(0);
    expect(ytCaption.querySelectorAll('ruby')).toHaveLength(0);
    expect(meetCaption.querySelectorAll('ruby')).toHaveLength(0);
    expect(existingRuby.querySelectorAll('ruby')).toHaveLength(0);
    expect(editor.querySelectorAll('ruby')).toHaveLength(0);
    expect(svg.querySelectorAll('ruby')).toHaveLength(0);

    // Selection still covers the base text '潛力' (not collapsed or lost)
    expect(sel.rangeCount).toBe(1);
    const activeRange = sel.getRangeAt(0);
    expect(activeRange.startOffset).toBe(0);
    expect(activeRange.endOffset).toBe(2);
    expect(activeRange.startContainer.nodeValue).toBe('潛力市場');

    // Switching back to Off keeps selection intact on the restored original Text node
    await annotator.setMode('off');
    expect(sel.rangeCount).toBe(1);
    expect(sel.toString()).toBe('潛力');

    annotator.destroy();
  });

  it('processes large DOM in non-blocking chunks, handles incremental SPA mutations, and ignores stale responses', async () => {
    vi.useFakeTimers();
    const texts = ['銀行', '潛力', '銀行', '市場', '學習'];
    for (const txt of texts) {
      const p = document.createElement('p');
      p.textContent = txt;
      document.body.append(p);
    }

    const annotate = vi.fn(async (batch: string[], mode: Exclude<import('../src/shared/types').ReadingMode, 'off'>) =>
      batch.map((t) => [{ text: t, reading: `${mode}:${t}` }])
    );

    const annotator = new ReadingModeAnnotator({
      doc: document,
      win: window,
      annotate,
      batchMaxNodes: 2,
      batchYieldMs: 10,
      mutationDelayMs: 15
    });

    const initialPromise = annotator.setMode('pinyin');
    // Batch 1 (nodes 0, 1) completes without blocking while remaining chunks wait for timer yield
    await flush();
    expect(document.querySelectorAll('ruby[data-mbt-reading="1"]')).toHaveLength(2);
    // Duplicate '銀行' in batch 2 is resolved from cache, so batch 2 only asks for '市場'
    await vi.advanceTimersByTimeAsync(15);
    await flush();
    await vi.advanceTimersByTimeAsync(15);
    await initialPromise;

    expect(document.querySelectorAll('ruby[data-mbt-reading="1"]')).toHaveLength(5);
    expect(annotate.mock.calls.flatMap((c) => c[0])).toEqual(['銀行', '潛力', '市場', '學習']);

    // Incremental SPA DOM insertion triggers annotation only on new nodes
    const spaSection = document.createElement('section');
    spaSection.innerHTML = '<p>中文</p><p>潛力</p>';
    document.body.append(spaSection);
    await vi.advanceTimersByTimeAsync(20);
    await flush();

    expect(spaSection.querySelectorAll('ruby[data-mbt-reading="1"]')).toHaveLength(2);
    // '潛力' was cached, only '中文' requested
    expect(annotate.mock.calls[annotate.mock.calls.length - 1][0]).toEqual(['中文']);

    // Stale async response from an aborted run is discarded when toggled to 'off' mid-flight
    let resolveStale!: (res: ReadingAnnotationToken[][]) => void;
    const staleAnnotate = vi.fn(
      () =>
        new Promise<ReadingAnnotationToken[][]>((resolve) => {
          resolveStale = resolve;
        })
    );
    const staleCtrl = new ReadingModeAnnotator({
      doc: document,
      win: window,
      annotate: staleAnnotate,
      mutationDelayMs: 0
    });
    await annotator.setMode('off');
    const pNew = document.createElement('p');
    pNew.textContent = '新文章';
    document.body.replaceChildren(pNew);

    const pendingRun = staleCtrl.setMode('pinyin');
    await staleCtrl.setMode('off');
    resolveStale([[{ text: '新文章', reading: 'xīn wén zhāng' }]]);
    await pendingRun;

    expect(pNew.querySelectorAll('ruby')).toHaveLength(0);
    expect(document.getElementById('mbt-reading-mode-styles')).toBeNull();
    staleCtrl.destroy();
    annotator.destroy();
  });

  it('handles SPA popstate navigation and flex container wrapping reversibly', async () => {
    const flexLink = document.createElement('a');
    flexLink.style.display = 'flex';
    flexLink.textContent = '台灣銀行';
    document.body.append(flexLink);

    const annotate = vi.fn(async (texts: string[]) =>
      texts.map((t) =>
        t === '台灣銀行'
          ? [
              { text: '台灣', reading: 'Tái wān' },
              { text: '銀行', reading: 'yín háng' }
            ]
          : [{ text: t, reading: 'xīn yè' }]
      )
    );

    const annotator = new ReadingModeAnnotator({
      doc: document,
      win: window,
      annotate,
      mutationDelayMs: 0
    });

    await annotator.setMode('pinyin');
    await flush();

    // Flex container keeps a single inline wrapper child so words aren't split into separate flex items
    expect(flexLink.children).toHaveLength(1);
    expect(flexLink.firstElementChild?.getAttribute('data-mbt-reading-wrap')).toBe('1');
    expect(flexLink.querySelectorAll('ruby[data-mbt-reading="1"]')).toHaveLength(2);

    // Simulate SPA popstate adding unannotated content
    const spaNode = document.createElement('p');
    spaNode.textContent = '新頁';
    document.body.append(spaNode);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await flush();
    expect(spaNode.querySelectorAll('ruby[data-mbt-reading="1"]')).toHaveLength(1);

    await annotator.setMode('off');
    expect(flexLink.children).toHaveLength(0);
    expect(flexLink.textContent).toBe('台灣銀行');
    expect(spaNode.querySelectorAll('ruby')).toHaveLength(0);
    annotator.destroy();
  });
});

describe('WebLearningController & initWebLearning — live Reading Mode & Lookup integration', () => {
  const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  function makeEntry(
    word: string,
    traditional: string,
    simplified: string,
    pinyin: string,
    meaning: string
  ): DictionaryEntry {
    return {
      word,
      traditional,
      simplified,
      readings: [{ pinyin, source: 'cvdict', senses: [{ meaning }] }]
    };
  }

  function makeMatch(word: string, entry: DictionaryEntry, start = 0, end = word.length): DictionarySpanMatch {
    return { entry, matchedWord: word, start, end, alternatives: [], characters: [] };
  }

  it('applies persisted Reading Mode, keeps Alt+Hover and Selection Lookup working over ruby, and restores DOM when blacklisted', async () => {
    const p = document.createElement('p');
    p.textContent = '潛力市場';
    document.body.append(p);

    const potentialEntry = makeEntry('潛力', '潛力', '潜力', 'qián lì', 'tiềm năng');
    const adapter: WebLearningAdapter = {
      lookupSpan: vi.fn(async () => makeMatch('潛力', potentialEntry, 0, 2)),
      lookupWordOffline: vi.fn(async () => potentialEntry),
      annotateReading: vi.fn(async (texts: string[], mode: Exclude<import('../src/shared/types').ReadingMode, 'off'>) =>
        texts.map((text) =>
          text === '潛力市場'
            ? [
                { text: '潛力', reading: mode === 'pinyin' ? 'qián lì' : 'tiềm lực' },
                { text: '市場', reading: mode === 'pinyin' ? 'shì chǎng' : 'thị trường' }
              ]
            : [{ text }]
        )
      )
    };

    let settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      siteReadingModes: { 'zh.wikipedia.org': 'pinyin' }
    };

    const ctrl = new WebLearningController({
      url: 'https://zh.wikipedia.org/wiki/台灣',
      getSettings: () => settings,
      adapter,
      hoverDelayMs: 0,
      selectionDelayMs: 0
    });
    await flush();

    expect(ctrl.getReadingMode()).toBe('pinyin');
    const rubies = p.querySelectorAll('ruby[data-mbt-reading="1"]');
    expect(rubies).toHaveLength(2);

    // Alt+Hover on base text inside <ruby> resolves '潛力市場' without <rt> noise
    const baseText = rubies[0].firstChild as Text;
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(rubies[0]);
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: baseText, offset: 0 })
    });

    p.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: 10, clientY: 10 }));
    await flush();
    expect(adapter.lookupSpan).toHaveBeenCalledWith('潛力市場', 0);

    // Selection across <ruby> nodes triggers Selection Lookup with clean Chinese text
    const selRange = document.createRange();
    selRange.setStart(rubies[0].firstChild!, 0);
    selRange.setEnd(rubies[1].firstChild!, 2);
    selRange.getClientRects = () =>
      [{ left: 10, top: 20, right: 60, bottom: 40, width: 50, height: 20 }] as unknown as DOMRectList;
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(selRange);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const trigger = document
      .getElementById('mbt-web-learning-host')!
      .shadowRoot!.querySelector<HTMLButtonElement>('.mbt-selection-trigger')!;
    expect(trigger.hidden).toBe(false);
    trigger.click();
    await flush();
    expect(adapter.lookupSpan).toHaveBeenLastCalledWith('潛力市場', 0);

    // Blacklisting site restores exact original DOM immediately
    settings = { ...settings, siteBlacklist: ['zh.wikipedia.org'] };
    ctrl.updateSettings(settings);
    expect(ctrl.isActive()).toBe(false);
    expect(p.querySelectorAll('ruby')).toHaveLength(0);
    expect(p.innerHTML).toBe('潛力市場');
    expect(document.getElementById('mbt-reading-mode-styles')).toBeNull();

    ctrl.destroy();
  });

  it('syncs live SITE_STATE_UPDATED messages from Side Panel in initWebLearning per hostname', async () => {
    const p = document.createElement('p');
    p.textContent = '銀行';
    document.body.append(p);

    const storage: Record<string, unknown> = {
      mbt_settings_v1: {
        ...DEFAULT_SETTINGS,
        siteReadingModes: { 'other.org': 'pinyin' }
      },
      mbt_gemma4_clean_v10: true,
      mbt_overlay_size_v2: true
    };
    let onMessageListener: ((msg: RuntimeMessage) => void) | undefined;

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async (keys: string | string[]) =>
            Object.fromEntries([keys].flat().map((k) => [k, structuredClone(storage[k])])),
          set: async (fields: Record<string, unknown>) => {
            Object.assign(storage, structuredClone(fields));
          },
          remove: async (key: string) => {
            delete storage[key];
          }
        },
        onChanged: { addListener: () => {}, removeListener: () => {} }
      },
      runtime: {
        onMessage: {
          addListener: (fn: typeof onMessageListener) => {
            onMessageListener = fn;
          },
          removeListener: () => {}
        },
        sendMessage: vi.fn(async (msg: RuntimeMessage) => {
          if (msg.type === 'ANNOTATE_READING_TEXT') {
            return {
              ok: true,
              annotations: msg.texts.map((text) => [
                { text, reading: msg.mode === 'pinyin' ? 'yín háng' : 'ngân hàng' }
              ])
            };
          }
          return { ok: false };
        })
      }
    });

    vi.stubGlobal('location', { href: 'https://example.org/article' });
    const { initWebLearning, destroyWebLearning } = await import('../src/content-web/index');
    const ctrl = await initWebLearning();
    await flush();

    // Another host's Reading Mode does not affect example.org
    expect(ctrl?.getReadingMode()).toBe('pinyin');
    expect(p.querySelectorAll('ruby')).toHaveLength(1);

    // Side Panel toggles example.org to Pinyin live
    onMessageListener?.({
      type: 'SITE_STATE_UPDATED',
      hostname: 'example.org',
      readingMode: 'pinyin',
      blacklisted: false
    });
    await flush();
    expect(ctrl?.getReadingMode()).toBe('pinyin');
    expect(p.querySelector('ruby[data-mbt-reading="1"] rt')?.textContent).toBe('yín háng');

    // Side Panel switches example.org to Hán Việt live
    onMessageListener?.({
      type: 'SITE_STATE_UPDATED',
      hostname: 'example.org',
      readingMode: 'han_viet',
      blacklisted: false
    });
    await flush();
    expect(ctrl?.getReadingMode()).toBe('han_viet');
    expect(p.querySelector('ruby[data-mbt-reading="1"] rt')?.textContent).toBe('ngân hàng');

    // Side Panel switches example.org back to Off -> exact DOM restored
    onMessageListener?.({
      type: 'SITE_STATE_UPDATED',
      hostname: 'example.org',
      readingMode: 'off',
      blacklisted: false
    });
    await flush();
    expect(ctrl?.getReadingMode()).toBe('off');
    expect(p.querySelectorAll('ruby')).toHaveLength(0);
    expect(p.innerHTML).toBe('銀行');

    destroyWebLearning();
  });
});

it('filters familiar readings independently across scripts and restores cached readings on undo', async () => {
  document.body.innerHTML = '<a>銀行银行愛</a>';
  const link = document.querySelector('a')!;
  const annotate = vi.fn(async () => [['銀行', '银行', '愛'].map(text => ({
    text, reading: 'py', hanViet: 'hv'
  }))]);
  const reader = new ReadingModeAnnotator({ annotate });
  const prefs = { hsk: 1, filterPinyin: true, filterHanViet: false };
  await reader.setMode('both', prefs, ['银行']);
  expect(link.querySelectorAll('rt')).toHaveLength(3);
  expect(link.querySelector('[data-reading=pinyin]')).toBeNull();
  await reader.setMode('both', prefs, []);
  expect(link.querySelectorAll('rt')).toHaveLength(5);
  await reader.setMode('both', { ...prefs, hsk: 3, filterPinyin: false, filterHanViet: true });
  expect(link.querySelectorAll('rt')).toHaveLength(3);
  expect(link.querySelector('[data-reading=han-viet]')).toBeNull();
  expect(annotate).toHaveBeenCalledTimes(1);
  reader.destroy();
  expect(link.textContent).toBe('銀行银行愛');
});

it('styles difficult readings separately with bounded sizes and highlight opacity', async () => {
  document.body.textContent = '銀行';
  const reader = new ReadingModeAnnotator({
    annotate: async () => [[{ text: '銀行', reading: 'yín háng', hanViet: 'ngân hàng' }]]
  });
  await reader.setMode('both', {
    hsk: 2, pinyinSize: 320, hanVietSize: 5, highlightOpacity: 50,
    highlightColor: '#ff0000', pinyinColor: '#123456', hanVietColor: '#abcdef'
  });
  const [above, below] = document.querySelectorAll('rt');
  expect(above.style.fontSize).toBe('3em');
  expect(below.style.fontSize).toBe('0.1em');
  expect(above.style.color).toBeTruthy();
  expect(below.style.color).not.toBe(above.style.color);
  expect(document.querySelector('ruby')!.style.backgroundColor).toBeTruthy();
  reader.destroy();
});

it('bounds getComputedStyle calls per traversal pass on a large nested DOM tree', async () => {
  const article = document.createElement('article');
  for (let s = 0; s < 10; s++) {
    const sec = document.createElement('section');
    for (let p = 0; p < 20; p++) {
      const para = document.createElement('p');
      for (let k = 0; k < 5; k++) {
        const sp = document.createElement('span');
        sp.textContent = '潛力';
        para.appendChild(sp);
      }
      sec.appendChild(para);
    }
    article.appendChild(sec);
  }
  document.body.appendChild(article);

  const elementsBefore = document.body.querySelectorAll('*').length;
  const styleSpy = vi.spyOn(window, 'getComputedStyle');
  const reader = new ReadingModeAnnotator({
    batchMaxNodes: 64,
    batchYieldMs: 0,
    annotate: async (texts) => texts.map((text) => [{ text, reading: 'qián lì' }])
  });

  await reader.setMode('pinyin');
  // Previously called 19,002 times for 1,000 text nodes; with WeakMap caching and
  // separated read/write phases, calls stay strictly bounded by element count.
  expect(styleSpy.mock.calls.length).toBeLessThanOrEqual(elementsBefore * 4);
  expect(document.querySelectorAll('ruby[data-mbt-reading="1"]').length).toBe(1000);
  reader.destroy();
});

it('localizes character-derived Hán Việt tooltip by uiLocale and refreshes on locale change', async () => {
  document.body.textContent = '潛力';
  const reader = new ReadingModeAnnotator({
    annotate: async () => [
      [{ text: '潛力', reading: 'qián lì', hanViet: 'tiềm lực', hanVietSource: 'character-derived' }]
    ]
  });

  await reader.setMode('both', {}, [], 'en');
  expect(document.querySelector('ruby')?.title).toBe('Hán Việt (character-derived)');

  await reader.setMode('both', {}, [], 'vi');
  expect(document.querySelector('ruby')?.title).toBe('Hán Việt (ghép theo chữ)');
  reader.destroy();
});
