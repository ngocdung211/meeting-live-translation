// @vitest-environment happy-dom
import { HTMLElement as HappyHTMLElement, Window as HappyWindow } from 'happy-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { CaptionLookup, markLookupToken } from '../src/shared/caption-lookup';
import { FloatingSubtitleOverlay } from '../src/content-meet/floating-overlay';
import { DEFAULT_SETTINGS, TranscriptSegment } from '../src/shared/types';

function fixture(mode = DEFAULT_SETTINGS.wordLookupMode) {
  const list = document.createElement('div');
  document.body.append(list);
  const tokens = ['我們', '學習', '中文', '。', '今天'].map((word, i) => {
    const node = document.createElement('span');
    if (i !== 3) markLookupToken(node, word, 'pīn yīn', mode);
    node.textContent = word;
    list.append(node);
    return node;
  });
  const lookup = vi.fn(async (_word: string) => ({ meaning: 'học', details: ['động từ: tìm hiểu'] }));
  new CaptionLookup(list, document.body, () => ({ ...DEFAULT_SETTINGS, wordLookupMode: mode }), lookup);
  return { tokens, lookup };
}

const popup = () => document.querySelector<HTMLElement>('.mbt-lookup')!;
const option = (count: number) => popup().querySelector<HTMLButtonElement>(`[data-count="${count}"]`)!;
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

afterEach(() => {
  document.body.replaceChildren();
  document.getElementById('mbt-overlay-host')?.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('looks up one, two and three consecutive caption tokens with no selection gesture', async () => {
  const { tokens, lookup } = fixture();
  tokens[0].click();
  await flush();
  expect(popup().textContent).toContain('học');
  expect(popup().textContent).toContain('động từ: tìm hiểu');
  option(2).click();
  await flush();
  option(3).click();
  await flush();
  expect(lookup.mock.calls).toEqual([['我們', ['我們學習中文', '我們學習']], ['我們學習'], ['我們學習中文']]);
  expect(popup().textContent).toContain('我們學習中文');
  tokens[4].click();
  expect(option(2)).toBeNull();
});

it('delays hover and keeps phrase controls available while entering the popup', async () => {
  vi.useFakeTimers();
  const { tokens, lookup } = fixture('hover');
  tokens[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  expect(lookup).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(350);
  expect(lookup).toHaveBeenCalledWith('我們', ['我們學習中文', '我們學習']);
  tokens[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(100);
  popup().dispatchEvent(new MouseEvent('mouseenter'));
  await vi.advanceTimersByTimeAsync(250);
  option(3).click();
  expect(lookup).toHaveBeenCalledWith('我們學習中文');
});

it('ignores a late response after switching words and supports keyboard dismissal', async () => {
  const { tokens, lookup } = fixture();
  let resolveFirst!: (value: { meaning: string; details: string[] }) => void;
  lookup.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));
  tokens[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  tokens[1].click();
  await flush();
  resolveFirst({ meaning: 'kết quả cũ', details: [] });
  await flush();
  expect(popup().textContent).not.toContain('kết quả cũ');
  tokens[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(popup().hidden).toBe(true);
});

it('keeps lookups disabled in Off mode', () => {
  const { tokens, lookup } = fixture('off');
  tokens[0].click();
  expect(lookup).not.toHaveBeenCalled();
  expect(tokens[0].tabIndex).toBe(-1);
});

it('keeps the same popup and source token when only the Meet translation changes', async () => {
  const sendMessage = vi.fn(async () => ({ ok: true, meaning: 'xin chào', details: [] }));
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
  const caption: TranscriptSegment = {
    id: 'lookup', meetingCode: 'abc', speaker: 'A', sourceText: '你好。', translatedText: '', timestamp: 1,
    status: 'pending', isFinal: true
  };
  overlay.setSegments([caption]);
  const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
  const token = root.querySelector<HTMLElement>('[data-lookup-word]')!;
  token.click();
  await flush();
  overlay.upsertSegment({ ...caption, translatedText: 'Xin chào.', status: 'done' });
  expect(root.querySelector('[data-lookup-word]')).toBe(token);
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);
  expect(sendMessage).toHaveBeenCalledWith({ type: 'LOOKUP_WORD', word: '你好', targetLang: 'vi' });
});


it('opens lookup in the PiP document and removes it when PiP closes', async () => {
  const pip = new HappyWindow();
  const requestWindow = vi.fn(async () => pip);
  Object.defineProperty(window, 'documentPictureInPicture', {
    configurable: true,
    value: { requestWindow }
  });
  const sendMessage = vi.fn(async () => ({ ok: true, meaning: 'xin chào', details: [] }));
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  try {
    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    overlay.setSegments([{
      id: 'pip', meetingCode: 'abc', speaker: 'A', sourceText: '你好。',
      translatedText: '', timestamp: 1, status: 'pending', isFinal: true
    }]);
    expect(await overlay.togglePictureInPicture()).toBe(true);
    pip.document.querySelector<HappyHTMLElement>('[data-lookup-word]')!.click();
    await flush();
    expect(pip.document.querySelector('.mbt-lookup')?.textContent).toContain('xin chào');
    pip.dispatchEvent(new pip.Event('pagehide'));
    expect(pip.document.querySelector('.mbt-lookup')).toBeNull();
  } finally {
    Reflect.deleteProperty(window, 'documentPictureInPicture');
    await pip.happyDOM.close();
  }
});


it('opens a dictionary compound that includes the word to the left, then lets the user inspect the clicked word', async () => {
  const { tokens, lookup } = fixture();
  const entry = {
    word: '學習中文',
    traditional: '學習中文',
    simplified: '学习中文',
    readings: [{
      pinyin: 'xué xí zhōng wén',
      source: 'editorial',
      senses: [{ meaning: 'học tiếng Trung' }]
    }]
  };
  lookup.mockResolvedValueOnce({ ...entry, meaning: 'học tiếng Trung', details: [] });
  tokens[2].click();
  await flush();
  expect(lookup).toHaveBeenCalledWith('中文', ['我們學習中文', '學習中文']);
  expect(popup().querySelector('strong')?.textContent).toBe('學習中文');
  expect(tokens[0].hasAttribute('data-lookup-active')).toBe(false);
  expect(tokens[1].hasAttribute('data-lookup-active')).toBe(true);
  expect(popup().textContent).toContain('học tiếng Trung');
  option(1).click();
  expect(lookup).toHaveBeenLastCalledWith('中文');
});

it('groups meanings by reading and only shows the contextual hint for a matching cue', async () => {
  const { renderDictionaryEntry } = await import('../src/shared/dictionary-popup');
  const panel = document.createElement('div');
  const entry = {
    word: '行', traditional: '行', simplified: '行',
    readings: [
      { pinyin: 'háng', source: 'editorial' as const, senses: [{ meaning: 'hàng, dòng' }] },
      { pinyin: 'xíng', source: 'editorial' as const, senses: [
        { meaning: 'được, ổn', example: ['這樣行嗎？', 'Như vậy được không?'] as [string, string] },
        { meaning: 'đi' },
        { meaning: 'thực hiện' }
      ] }
    ]
  };
  const translate = vi.fn(async () => ['chỉ dùng cho mục tiếng Anh']);
  renderDictionaryEntry(panel, entry, { before: '這樣', after: '嗎', pinyin: 'háng' }, false, translate);
  expect(panel.querySelector('.mbt-lookup-context')?.textContent).toContain('xíng · được');
  expect(panel.querySelector('h4')?.textContent).toBe('xíng');
  expect(panel.querySelector('summary')?.textContent).toBe('Xem thêm nghĩa');
  expect(panel.querySelector('details ol')?.getAttribute('start')).toBe('3');
  renderDictionaryEntry(panel, entry, { before: '', after: '', pinyin: 'háng' }, false, translate);
  expect(panel.querySelector('.mbt-lookup-context')).toBeNull();
});

it('offers Vietnamese translation on demand while keeping the original dictionary definitions', async () => {
  const { renderDictionaryEntry } = await import('../src/shared/dictionary-popup');
  const panel = document.createElement('div');
  const translate = vi.fn(async () => ['điện thoại']);
  renderDictionaryEntry(panel, {
    word: '電話', traditional: '電話', simplified: '电话',
    readings: [{ pinyin: 'diàn huà', source: 'cedict', senses: [{ meaning: 'telephone' }] }]
  }, { before: '', after: '', pinyin: '' }, false, translate);
  expect(panel.textContent).toContain('Nghĩa tiếng Anh');
  expect(translate).not.toHaveBeenCalled();
  panel.querySelector('button')!.click();
  await flush();
  expect(translate).toHaveBeenCalledWith('diàn huà');
  expect(panel.textContent).toContain('Nghĩa tiếng Việt · dịch máy');
  expect(panel.textContent).toContain('telephone');
  expect(panel.textContent).toContain('điện thoại');
});

it('displays auto-translated Vietnamese meanings immediately while keeping English in a collapsed reference', async () => {
  const { renderDictionaryEntry } = await import('../src/shared/dictionary-popup');
  const panel = document.createElement('div');
  const translate = vi.fn(async () => ['không cần bấm lại']);
  renderDictionaryEntry(panel, {
    word: '電話',
    traditional: '電話',
    simplified: '电话',
    readings: [{
      pinyin: 'diàn huà',
      source: 'machine',
      senses: [{ meaning: 'điện thoại' }, { meaning: 'cuộc gọi điện thoại' }],
      english: ['telephone', 'phone call']
    }]
  }, { before: '', after: '', pinyin: '' }, false, translate);

  expect(panel.textContent).toContain('Dịch máy');
  expect(panel.textContent).toContain('điện thoại');
  expect(panel.querySelector('button.mbt-lookup-translate')).toBeNull();
  const ref = panel.querySelector('details');
  expect(ref?.open).toBe(false);
  expect(ref?.querySelector('summary')?.textContent).toBe('Đối chiếu nghĩa tiếng Anh');
  expect(ref?.textContent).toContain('telephone');
});

it('displays offline CVDICT Vietnamese meanings without machine translation and cites CVDICT source', async () => {
  const { renderDictionaryEntry } = await import('../src/shared/dictionary-popup');
  const panel = document.createElement('div');
  const translate = vi.fn(async () => ['unused']);
  renderDictionaryEntry(panel, {
    word: '潛力',
    traditional: '潛力',
    simplified: '潜力',
    readings: [{
      pinyin: 'qián lì',
      source: 'cvdict',
      senses: [{ meaning: 'tiềm năng; năng lực tiềm ẩn' }],
      english: ['potential; latent capacity']
    }]
  }, { before: '', after: '', pinyin: '' }, false, translate);

  expect(panel.textContent).toContain('tiềm năng; năng lực tiềm ẩn');
  expect(panel.querySelector('button.mbt-lookup-translate')).toBeNull();
  expect(panel.querySelector('footer')?.textContent).toContain('CVDICT');
});

it('keeps the popup and clicked token intact when a live segment appends new words', async () => {
  const sendMessage = vi.fn(async () => ({ ok: true, meaning: 'chúng tôi', details: [] }));
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const overlay = new FloatingSubtitleOverlay({ ...DEFAULT_SETTINGS, hideLookupThreshold: 0 });
  const live: TranscriptSegment = {
    id: 'live-append',
    meetingCode: 'abc',
    speaker: 'A',
    sourceText: '我們學習',
    translatedText: '',
    timestamp: 1,
    status: 'pending',
    isFinal: false
  };
  overlay.setSegments([live]);
  const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
  const firstToken = root.querySelector<HTMLElement>('[data-lookup-word="我們"]')!;
  firstToken.click();
  await flush();

  overlay.upsertSegment({ ...live, sourceText: '我們學習中文今天' });
  await flush();

  expect(root.querySelector('[data-lookup-word="我們"]')).toBe(firstToken);
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);
  expect(firstToken.hasAttribute('data-lookup-active')).toBe(true);
});

it('rebinds the active token when live ASR revises an earlier word before the clicked word', async () => {
  const sendMessage = vi.fn(async () => ({ ok: true, meaning: 'tiếng Trung', details: [] }));
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
  const live: TranscriptSegment = {
    id: 'live-revise',
    meetingCode: 'abc',
    speaker: 'A',
    sourceText: '我們學習中文',
    translatedText: '',
    timestamp: 1,
    status: 'pending',
    isFinal: false
  };
  overlay.setSegments([live]);
  const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
  const clicked = root.querySelector<HTMLElement>('[data-lookup-word="中文"]')!;
  clicked.click();
  await flush();

  // Earlier word changes ("我們" -> "他們"), forcing span recreation from index 0
  overlay.upsertSegment({ ...live, sourceText: '他們學習中文' });
  await flush();

  const rebound = root.querySelector<HTMLElement>('[data-lookup-word="中文"]')!;
  expect(rebound).not.toBe(clicked);
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);
  expect(rebound.hasAttribute('data-lookup-active')).toBe(true);

  rebound.click();
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(true);
});

it('keeps the popup open and renders an in-flight lookup if live ASR modifies the clicked word', async () => {
  let resolveLookup!: (value: { ok: boolean; meaning: string; details: string[] }) => void;
  const sendMessage = vi.fn((msg: { type: string }) => {
    if (msg.type === 'LOOKUP_WORD_GLOSSES') {
      return Promise.resolve({ ok: true, glosses: {} });
    }
    return new Promise<{ ok: boolean; meaning: string; details: string[] }>((resolve) => {
      resolveLookup = resolve;
    });
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const overlay = new FloatingSubtitleOverlay({ ...DEFAULT_SETTINGS, hideLookupThreshold: 0 });
  const live: TranscriptSegment = {
    id: 'live-merge',
    meetingCode: 'abc',
    speaker: 'A',
    sourceText: '我們學習中',
    translatedText: '',
    timestamp: 1,
    status: 'pending',
    isFinal: false
  };
  overlay.setSegments([live]);
  const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
  const clicked = root.querySelector<HTMLElement>('[data-lookup-word="中"]')!;
  clicked.click();

  // Live ASR merges the clicked character into a compound ("中" -> "中文") before response returns
  overlay.upsertSegment({ ...live, sourceText: '我們學習中文' });
  await flush();

  const lookupPopup = root.querySelector<HTMLElement>('.mbt-lookup')!;
  expect(lookupPopup.hidden).toBe(false);

  resolveLookup({ ok: true, meaning: 'ở giữa', details: [] });
  await flush();
  expect(lookupPopup.hidden).toBe(false);
  expect(lookupPopup.textContent).toContain('ở giữa');

  lookupPopup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(lookupPopup.hidden).toBe(true);
});

it('stays open and keeps phrase controls working when a neighbor token in choices is removed', async () => {
  const { tokens, lookup } = fixture();
  tokens[0].click();
  await flush();

  // Remove the 3rd neighbor token ("中文") that was part of the 3-word choice
  tokens[2].remove();
  await flush();

  expect(popup().hidden).toBe(false);
  option(2).click();
  await flush();
  expect(lookup).toHaveBeenLastCalledWith('我們學習');
  expect(popup().textContent).toContain('我們學習');
});

it('closes the open popup when all segments are cleared', async () => {
  const sendMessage = vi.fn(async () => ({ ok: true, meaning: 'xin chào', details: [] }));
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
  overlay.setSegments([{
    id: 'clear-seg',
    meetingCode: 'abc',
    speaker: 'A',
    sourceText: '你好。',
    translatedText: '',
    timestamp: 1,
    status: 'pending',
    isFinal: true
  }]);
  const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
  root.querySelector<HTMLElement>('[data-lookup-word]')!.click();
  await flush();
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);

  overlay.setSegments([]);
  await flush();
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(true);
});

it('hides inline short glosses for familiar words while keeping popup lookup available on all words', async () => {
  vi.useFakeTimers();
  const sendMessage = vi.fn(async (msg: { type: string; word?: string; words?: Array<{ word: string; pinyin?: string }> }) => {
    if (msg.type === 'LOOKUP_WORD_GLOSSES') {
      return { ok: true, glosses: { '呼吸|hū xī': 'hô hấp' } };
    }
    return { ok: true, meaning: msg.word === '我們' ? 'chúng tôi' : 'hô hấp', details: [] };
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const overlay = new FloatingSubtitleOverlay({ ...DEFAULT_SETTINGS, hideLookupThreshold: 150 });
  overlay.setSegments([{
    id: 'threshold-seg',
    meetingCode: 'abc',
    speaker: 'A',
    sourceText: '我們呼吸',
    translatedText: 'Chúng tôi thở',
    timestamp: 1,
    status: 'done',
    isFinal: true
  }]);
  await flush();

  const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
  const simple = root.querySelector<HTMLElement>('[data-lookup-word="我們"]')!;
  const hard = root.querySelector<HTMLElement>('[data-lookup-word="呼吸"]')!;
  expect(simple.querySelector('.mbt-gloss')).toBeNull();
  expect(hard.querySelector('.mbt-gloss')?.textContent).toBe('hô hấp');
  expect(root.querySelector<HTMLElement>('.mbt-vi')?.classList.contains('hidden')).toBe(false);

  // Simple word is still clickable for popup lookup
  simple.click();
  await flush();
  expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'LOOKUP_WORD', word: '我們' }));
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);

  // Hover mode also keeps popup lookup on simple words while only hard words show inline gloss
  overlay.applySettings({ ...DEFAULT_SETTINGS, wordLookupMode: 'hover', hideLookupThreshold: 150 });
  const simpleHover = root.querySelector<HTMLElement>('[data-lookup-word="我們"]')!;
  expect(simpleHover.querySelector('.mbt-gloss')).toBeNull();
  simpleHover.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(400);
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);
});

it('updates inline glosses, toggles sentence translation, and keeps live popup open when gloss resolves', async () => {
  let resolveGlosses!: (value: { ok: boolean; glosses: Record<string, string> }) => void;
  const sendMessage = vi.fn((msg: { type: string; words?: Array<{ word: string; pinyin?: string }> }) => {
    if (msg.type === 'LOOKUP_WORD_GLOSSES') {
      return new Promise<{ ok: boolean; glosses: Record<string, string> }>((resolve) => {
        resolveGlosses = resolve;
      });
    }
    return Promise.resolve({ ok: true, meaning: 'hô hấp', details: [] });
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const overlay = new FloatingSubtitleOverlay({ ...DEFAULT_SETTINGS, hideLookupThreshold: 150 });
  const live: TranscriptSegment = {
    id: 'threshold-update',
    meetingCode: 'abc',
    speaker: 'A',
    sourceText: '我們呼吸',
    translatedText: 'Chúng tôi thở',
    timestamp: 1,
    status: 'done',
    isFinal: false
  };
  overlay.setSegments([live]);

  const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
  const hard = root.querySelector<HTMLElement>('[data-lookup-word="呼吸"]')!;
  expect(root.querySelector('[data-lookup-word="我們"] .mbt-gloss')).toBeNull();
  expect(hard.querySelector('.mbt-gloss')?.textContent).toBe('');

  // Open popup on hard word before gloss resolves, then resolve gloss and extend live line
  hard.click();
  await Promise.resolve();
  resolveGlosses({ ok: true, glosses: { '呼吸|hū xī': 'hô hấp' } });
  await flush();
  expect(hard.querySelector('.mbt-gloss')?.textContent).toBe('hô hấp');
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);

  overlay.upsertSegment({ ...live, sourceText: '我們呼吸今天' });
  await flush();
  expect(root.querySelector('[data-lookup-word="呼吸"]')).toBe(hard);
  expect(root.querySelector<HTMLElement>('.mbt-lookup')?.hidden).toBe(false);

  // Hiding full sentence translation keeps inline gloss visible
  overlay.applySettings({
    ...DEFAULT_SETTINGS,
    hideLookupThreshold: 150,
    showSentenceTranslation: false
  });
  expect(root.querySelector<HTMLElement>('.mbt-vi')?.classList.contains('hidden')).toBe(true);
  expect(root.querySelector('[data-lookup-word="呼吸"] .mbt-gloss')?.textContent).toBe('hô hấp');

  // Disabling inline gloss removes .mbt-gloss completely
  overlay.applySettings({
    ...DEFAULT_SETTINGS,
    hideLookupThreshold: 150,
    showSentenceTranslation: true,
    showInlineGloss: false
  });
  expect(root.querySelector('.mbt-gloss')).toBeNull();
});

it('keeps phrase context and compound candidates from adjacent filtered simple words', async () => {
  const list = document.createElement('div');
  document.body.append(list);
  const words = [
    { word: '這樣', pinyin: 'zhè yàng', allow: true },
    { word: '行', pinyin: 'xíng', allow: true },
    { word: '嗎', pinyin: 'ma', allow: false }
  ];
  const nodes = words.map(({ word, pinyin, allow }) => {
    const node = document.createElement('span');
    markLookupToken(node, word, pinyin, 'click', allow);
    node.textContent = word;
    list.append(node);
    return node;
  });
  const entry = {
    word: '行',
    traditional: '行',
    simplified: '行',
    readings: [{ pinyin: 'xíng', source: 'editorial' as const, senses: [{ meaning: 'được, ổn' }] }]
  };
  const lookup = vi.fn(async () => ({ ...entry, meaning: 'được, ổn', details: [] }));
  new CaptionLookup(list, document.body, () => DEFAULT_SETTINGS, lookup);

  // Clicking filtered simple word "嗎" does not open lookup
  nodes[2].click();
  await flush();
  expect(lookup).not.toHaveBeenCalled();
  expect(popup().hidden).toBe(true);

  // Clicking "行" still sees passive neighbor "嗎" for contextual cue and compound candidates
  nodes[1].click();
  await flush();
  expect(lookup).toHaveBeenCalledWith('行', ['這樣行嗎', '行嗎', '這樣行']);
  expect(popup().querySelector('.mbt-lookup-context')?.textContent).toContain('這樣行嗎？');
});

it('filters caption readings across scripts and restores them on undo without replacing the segment', async () => {
  const words = ['台湾'];
  vi.stubGlobal('chrome', { runtime: { sendMessage: async ({ type }: { type: string }) =>
    type === 'KNOWN_WORDS_LIST' ? { ok: true, words }
      : { ok: true, annotations: [[{ text: '台灣', hanViet: 'Đài Loan' }]] } } });
  const settings = { ...DEFAULT_SETTINGS, showInlineGloss: false, hidePinyinThreshold: 0,
    readingAppearance: { captionHanViet: true, filterPinyin: true, captionHanVietSize: 125 } };
  const overlay = new FloatingSubtitleOverlay(settings);
  overlay.setSegments([{ id: 'live', meetingCode: 'abc', speaker: 'A', sourceText: '台灣',
    translatedText: 'Taiwan', timestamp: 12, status: 'done', isFinal: true }]);
  const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
  expect(root.querySelector('.mbt-hz')?.textContent).toBe('台灣');
  await vi.waitFor(() => expect(root.querySelector('.mbt-hv')?.textContent).toBe('Đài Loan'));
  expect(root.querySelector('.mbt-py')).toBeNull();
  words.pop();
  overlay.applySettings(settings);
  await vi.waitFor(() => expect(root.querySelector('.mbt-py')).not.toBeNull());
});
