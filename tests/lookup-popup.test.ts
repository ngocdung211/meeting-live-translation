// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CaptionLookup, markLookupToken } from '../src/shared/caption-lookup';
import { FloatingSubtitleOverlay } from '../src/content-meet/floating-overlay';
import { DEFAULT_SETTINGS, type ExtensionSettings, type RuntimeMessage, type TranscriptSegment } from '../src/shared/types';
import { type DictionaryEntry, sortDictionaryReadings } from '../src/shared/dictionary-types';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  window.localStorage?.clear();
  document.body.replaceChildren();
  document.getElementById('mbt-overlay-host')?.remove();
  Reflect.deleteProperty(window, 'speechSynthesis');
});

describe('sortDictionaryReadings', () => {
  it('prioritizes preferred pinyin and places cedict fallbacks after curated readings', () => {
    const sorted = sortDictionaryReadings(
      [
        { pinyin: 'háng', source: 'cedict', senses: [{ meaning: 'line' }] },
        { pinyin: 'xíng', source: 'cedict', senses: [{ meaning: 'walk' }] },
        { pinyin: 'háng', source: 'wiktionary', senses: [{ meaning: 'ngành' }] },
        { pinyin: 'xíng', source: 'editorial', senses: [{ meaning: 'được' }] }
      ],
      'xíng'
    );
    expect(sorted.map((r) => `${r.pinyin}:${r.source}`)).toEqual([
      'xíng:editorial',
      'háng:wiktionary',
      'xíng:cedict',
      'háng:cedict'
    ]);
  });

  it('does not mutate the input readings array', () => {
    const original = [
      { pinyin: 'háng', source: 'cedict' as const, senses: [{ meaning: 'line' }] },
      { pinyin: 'xíng', source: 'wiktionary' as const, senses: [{ meaning: 'được' }] }
    ];
    sortDictionaryReadings(original, 'xíng');
    expect(original[0].pinyin).toBe('háng');
  });

  it('keeps preferred cedict reading first when preferCurated is false', () => {
    const sorted = sortDictionaryReadings(
      [
        { pinyin: 'háng', source: 'wiktionary', senses: [{ meaning: 'ngành' }] },
        { pinyin: 'xíng', source: 'cedict', senses: [{ meaning: 'walk' }] }
      ],
      'xíng',
      { preferCurated: false }
    );
    expect(sorted[0].pinyin).toBe('xíng');
  });
});

describe('Open Details in Side Panel contract', () => {
  it('stores pending dictionary details, opens side panel, and notifies open panels on OPEN_DICTIONARY_DETAILS', async () => {
    const storage: Record<string, unknown> = {};
    const runtimeMessages: RuntimeMessage[] = [];
    const openSidePanel = vi.fn(async () => {});
    let listener!: (
      message: RuntimeMessage,
      sender: chrome.runtime.MessageSender,
      reply: (result: unknown) => void
    ) => void;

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
        onChanged: { addListener: () => {} }
      },
      sidePanel: {
        setPanelBehavior: async () => {},
        open: openSidePanel
      },
      tabs: { query: async () => [{ id: 77 }] },
      runtime: {
        onMessage: {
          addListener: (fn: typeof listener) => {
            listener = fn;
          }
        },
        sendMessage: async (msg: RuntimeMessage) => {
          runtimeMessages.push(msg);
        }
      }
    });

    await import('../src/background/index');
    const response = await new Promise((resolve) =>
      listener(
        {
          type: 'OPEN_DICTIONARY_DETAILS',
          word: '潛力',
          pinyin: 'qián lì',
          contextSentence: '這是一個有潛力的市場。'
        },
        { tab: { id: 42 } as chrome.tabs.Tab },
        resolve
      )
    );

    expect(response).toEqual({ ok: true });
    expect(openSidePanel).toHaveBeenCalledWith({ tabId: 42 });
    expect(runtimeMessages).toContainEqual(
      expect.objectContaining({
        type: 'DICTIONARY_DETAILS_REQUESTED',
        details: expect.objectContaining({
          word: '潛力',
          pinyin: 'qián lì',
          contextSentence: '這是一個有潛力的市場。'
        })
      })
    );

    const { getPendingDictionaryDetails, setPendingDictionaryDetails } = await import('../src/shared/storage');
    const pending = await getPendingDictionaryDetails();
    expect(pending).toMatchObject({
      word: '潛力',
      pinyin: 'qián lì',
      contextSentence: '這是一個有潛力的市場。'
    });

    await setPendingDictionaryDetails(null);
    expect(await getPendingDictionaryDetails()).toBeNull();
  });
});

describe('renderDictionaryEntry upgrades', () => {
  it('uses crisp unbolded 23px CJK typography for LookupPopup header', async () => {
    const { POPUP_STYLES } = await import('../src/shared/dictionary-popup');
    const rule = POPUP_STYLES.match(/\.mbt-lookup strong\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('font-size: 23px');
    expect(rule).toContain('font-weight: 400');
    expect(rule).toContain("'PingFang TC'");
    expect(rule).toContain("'Noto Sans TC'");
  });

  it.each([false, true])('shows both scripts and respects the Hán Việt disclosure preference (%s)', async showHanViet => {
    const { renderDictionaryEntry } = await import('../src/shared/dictionary-popup');
    const panel = document.createElement('div');
    renderDictionaryEntry(
      panel,
      {
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        readings: [
          {
            pinyin: 'qián lì',
            source: 'cvdict',
            senses: [{ meaning: 'tiềm năng; năng lực tiềm ẩn' }]
          }
        ],
        hanViet: {
          reading: 'tiềm lực',
          source: 'curated',
          label: 'Hán Việt',
          isTranslation: false,
          complete: true,
          perChar: [
            { character: '潛', readings: ['tiềm'], selected: 'tiềm' },
            { character: '力', readings: ['lực'], selected: 'lực' }
          ]
        }
      },
      { before: '', after: '', pinyin: '' },
      false,
      vi.fn(async () => []),
      'vi',
      showHanViet
    );

    const variants = panel.querySelector('.mbt-lookup-variants');
    expect(variants?.textContent).toContain('Phồn thể');
    expect(variants?.textContent).toContain('潛力');
    expect(variants?.textContent).toContain('Giản thể');
    expect(variants?.textContent).toContain('潜力');

    const hv = panel.querySelector<HTMLDetailsElement>('.mbt-lookup-hanviet');
    expect(hv?.open).toBe(showHanViet);
    expect(hv?.textContent).toContain('Hán Việt');
    expect(hv?.textContent).toContain('tiềm lực');
    expect(hv?.textContent).not.toContain('ghép theo chữ');
  });

  it('explicitly labels character-derived Hán Việt and distinguishes it from Vietnamese translation', async () => {
    const { renderDictionaryEntry } = await import('../src/shared/dictionary-popup');
    const panel = document.createElement('div');
    renderDictionaryEntry(
      panel,
      {
        word: '行走',
        traditional: '行走',
        simplified: '行走',
        readings: [
          {
            pinyin: 'xíng zǒu',
            source: 'cvdict',
            senses: [{ meaning: 'đi lại, bước đi' }]
          }
        ],
        hanViet: {
          reading: 'hành tẩu',
          source: 'character-derived',
          label: 'Hán Việt (ghép theo chữ)',
          isTranslation: false,
          complete: true,
          perChar: [
            { character: '行', readings: ['hành'], selected: 'hành' },
            { character: '走', readings: ['tẩu'], selected: 'tẩu' }
          ]
        }
      },
      { before: '', after: '', pinyin: '' },
      true,
      vi.fn(async () => [])
    );

    const hv = panel.querySelector('.mbt-lookup-hanviet');
    expect(hv?.textContent).toContain('character-derived');
    expect(hv?.textContent).toContain('hành tẩu');
    expect(hv?.textContent).not.toMatch(/not a translation/i);
    expect(panel.firstElementChild?.tagName).toBe('H4');
    expect(panel.querySelector('ol')?.nextElementSibling).toBe(hv);
    expect(panel.querySelector('footer')?.closest('details')?.open).toBe(false);
    expect(panel.querySelector('.mbt-lookup-variants')?.textContent).toContain('行走');
  });

  it('renders expandable examples and sense-linked synonyms with provenance labels and explicit unavailable states', async () => {
    const { renderDictionaryEntry } = await import('../src/shared/dictionary-popup');
    const panel = document.createElement('div');
    renderDictionaryEntry(
      panel,
      {
        word: '學習',
        traditional: '學習',
        simplified: '学习',
        readings: [
          { pinyin: 'xué xí', source: 'editorial', senses: [{ meaning: 'học, học tập' }] }
        ],
        examples: [
          {
            chinese: '到了最後，大家一定要靠自己學習。',
            pinyin: 'dào le zuì hòu ， dà jiā yī dìng yào kào zì jǐ xué xí 。',
            vietnamese: 'Rốt cuộc, ai cũng phải tự học thôi.',
            source: 'tatoeba'
          }
        ],
        synonyms: [
          {
            synsetId: 'cow-00604576-v',
            pos: 'v',
            source: 'cow',
            words: [
              { word: '學會', traditional: '學會', simplified: '学会', pinyin: 'xué huì' }
            ]
          }
        ]
      },
      { before: '', after: '', pinyin: '' },
      false,
      vi.fn(async () => [])
    );

    const details = panel.querySelector<HTMLDetailsElement>('.mbt-lookup-lexical-details');
    expect(details).not.toBeNull();
    expect(details!.querySelector('summary')?.textContent).toContain('Ví dụ & Từ đồng nghĩa');
    expect(details!.textContent).toContain('到了最後，大家一定要靠自己學習。');
    expect(details!.textContent).toContain('dào le zuì hòu');
    expect(details!.textContent).toContain('Rốt cuộc, ai cũng phải tự học thôi.');
    expect(details!.textContent).toContain('Tatoeba');
    expect(details!.textContent).toContain('Chinese Open Wordnet');
    expect(details!.textContent).toContain('Động từ');
    expect(details!.textContent).toContain('學會');

    const footer = panel.querySelector('footer');
    expect(footer?.textContent).toContain('Tatoeba');
    expect(footer?.textContent).toContain('Chinese Open Wordnet');

    // When target language is non-vi (default en when en=true and no targetLang), Vietnamese-only examples are hidden
    const emptyPanel = document.createElement('div');
    renderDictionaryEntry(
      emptyPanel,
      {
        word: '二線',
        traditional: '二線',
        simplified: '二线',
        readings: [{ pinyin: 'èr xiàn', source: 'cedict', senses: [{ meaning: 'second line' }] }]
      },
      { before: '', after: '', pinyin: '' },
      true,
      vi.fn(async () => []),
      'en'
    );
    const emptyDetails = emptyPanel.querySelector<HTMLDetailsElement>('.mbt-lookup-lexical-details');
    expect(emptyDetails).not.toBeNull();
    expect(emptyDetails!.textContent).not.toContain('No attested examples available');
    expect(emptyDetails!.textContent).toContain('No sense-linked synonyms available');

    // When target language is vi, explicit unavailable state is still shown
    const emptyViPanel = document.createElement('div');
    renderDictionaryEntry(
      emptyViPanel,
      {
        word: '二線',
        traditional: '二線',
        simplified: '二线',
        readings: [{ pinyin: 'èr xiàn', source: 'cedict', senses: [{ meaning: 'second line' }] }]
      },
      { before: '', after: '', pinyin: '' },
      true,
      vi.fn(async () => []),
      'vi'
    );
    const emptyViDetails = emptyViPanel.querySelector<HTMLDetailsElement>('.mbt-lookup-lexical-details');
    expect(emptyViDetails!.textContent).toContain('No attested examples available');
    expect(emptyViDetails!.textContent).toContain('No sense-linked synonyms available');
  });

  it('promotes English senses, hides Vietnamese examples, and localizes contextual hints and Hán Việt labels', async () => {
    const { renderDictionaryEntry } = await import('../src/shared/dictionary-popup');
    const panel = document.createElement('div');
    renderDictionaryEntry(
      panel,
      {
        word: '行',
        traditional: '行',
        simplified: '行',
        readings: [
          {
            pinyin: 'xíng',
            source: 'editorial',
            senses: [
              {
                meaning: 'được, ổn',
                example: ['這樣行嗎？', 'Như vậy được không?']
              }
            ],
            english: ['all right; OK', 'to walk']
          }
        ],
        hanViet: {
          reading: 'hành',
          source: 'character-derived',
          label: 'Hán Việt (ghép theo chữ)',
          isTranslation: false,
          complete: true,
          perChar: [{ character: '行', readings: ['hành'], selected: 'hành' }]
        },
        examples: [
          {
            chinese: '這樣行嗎？',
            pinyin: 'zhè yàng xíng ma ?',
            vietnamese: 'Như vậy được không?',
            source: 'tatoeba'
          }
        ]
      },
      { before: '這樣', after: '嗎', pinyin: 'xíng' },
      true,
      vi.fn(async () => []),
      'en'
    );

    expect(panel.textContent).toContain('all right; OK');
    expect(panel.textContent).not.toContain('được, ổn');
    expect(panel.textContent).not.toContain('Như vậy được không?');
    expect(panel.querySelector('button.mbt-lookup-translate')).toBeNull();
    expect(panel.textContent).not.toContain('English reference');
    expect(panel.querySelector('.mbt-lookup-context')?.textContent).toContain('xíng · OK, all right');
    expect(panel.querySelector('.mbt-lookup-hanviet')?.textContent).toContain('Hán Việt (character-derived)');
    expect(panel.querySelector('footer')?.textContent).not.toContain('Tatoeba');

    // Switching uiLocale back to vi overrides stale English hanViet.label from background
    renderDictionaryEntry(
      panel,
      {
        word: '行走',
        traditional: '行走',
        simplified: '行走',
        readings: [{ pinyin: 'xíng zǒu', source: 'cvdict', senses: [{ meaning: 'đi bộ' }] }],
        hanViet: {
          reading: 'hành tẩu',
          source: 'character-derived',
          label: 'Hán Việt (character-derived)',
          isTranslation: false,
          complete: true,
          perChar: []
        }
      },
      { before: '', after: '', pinyin: 'xíng zǒu' },
      false,
      vi.fn(async () => []),
      'vi'
    );
    expect(panel.querySelector('.mbt-lookup-hanviet')?.textContent).toContain('Hán Việt (ghép theo chữ)');
  });

  it('displays target-aware machine provenance badges and translate buttons for non-vi/non-en targets', async () => {
    const { renderDictionaryEntry } = await import('../src/shared/dictionary-popup');
    const panel = document.createElement('div');
    const translate = vi.fn(async () => ['電話']);
    renderDictionaryEntry(
      panel,
      {
        word: '電話',
        traditional: '電話',
        simplified: '电话',
        readings: [
          {
            pinyin: 'diàn huà',
            source: 'cedict',
            senses: [{ meaning: 'telephone' }]
          }
        ],
        examples: [
          { chinese: '打電話。', vietnamese: 'Gọi điện thoại.', source: 'tatoeba' }
        ]
      },
      { before: '', after: '', pinyin: 'diàn huà' },
      true,
      translate,
      'ja'
    );

    expect(panel.textContent).not.toContain('Gọi điện thoại.');
    const btn = panel.querySelector<HTMLButtonElement>('button.mbt-lookup-translate')!;
    expect(btn.textContent).toContain('Translate meanings to Japanese');
    btn.click();
    await flush();
    expect(panel.textContent).toContain('Japanese · machine translation');

    // Already auto-translated machine reading displays target-aware badge in both EN and VI UI
    const machineEntry: DictionaryEntry = {
      word: '電話',
      traditional: '電話',
      simplified: '电话',
      readings: [
        {
          pinyin: 'diàn huà',
          source: 'machine',
          senses: [{ meaning: 'でんわ' }],
          english: ['telephone']
        }
      ]
    };
    renderDictionaryEntry(panel, machineEntry, { before: '', after: '', pinyin: '' }, true, translate, 'ja');
    expect(panel.textContent).toContain('Japanese · machine');
    renderDictionaryEntry(panel, machineEntry, { before: '', after: '', pinyin: '' }, false, translate, 'ja');
    expect(panel.textContent).toContain('Tiếng Nhật · dịch máy');
  });
});

function createLookupFixture(options?: {
  settings?: Partial<ExtensionSettings>;
  entry?: DictionaryEntry;
  callbacks?: Record<string, unknown>;
}) {
  const list = document.createElement('div');
  document.body.append(list);
  const words = [
    { word: '我們', pinyin: 'wǒ men' },
    { word: '潛力', pinyin: 'qián lì' },
    { word: '很大', pinyin: 'hěn dà' }
  ];
  const mode = options?.settings?.wordLookupMode ?? 'click';
  const tokens = words.map(({ word, pinyin }) => {
    const span = document.createElement('span');
    markLookupToken(span, word, pinyin, mode);
    span.textContent = word;
    list.append(span);
    return span;
  });

  const entry: DictionaryEntry = options?.entry ?? {
    word: '潛力',
    traditional: '潛力',
    simplified: '潜力',
    readings: [
      {
        pinyin: 'qián lì',
        source: 'cvdict',
        senses: [
          { meaning: 'tiềm năng; năng lực tiềm ẩn' },
          { meaning: 'sức mạnh chưa khai thác' },
          { meaning: 'khả năng phát triển' }
        ]
      }
    ],
    hanViet: {
      reading: 'tiềm lực',
      source: 'curated',
      label: 'Hán Việt',
      isTranslation: false,
      complete: true,
      perChar: [
        { character: '潛', readings: ['tiềm'], selected: 'tiềm' },
        { character: '力', readings: ['lực'], selected: 'lực' }
      ]
    }
  };

  const lookup = vi.fn(async () => entry);
  const controller = new CaptionLookup(
    list,
    document.body,
    () => ({ ...DEFAULT_SETTINGS, ...options?.settings }),
    lookup,
    undefined,
    options?.callbacks as never
  );

  return { list, tokens, lookup, controller, entry };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe('Shared LookupPopup controls and interactions', () => {
  it('renders variants, tone-marked Pinyin, Hán Việt, expandable senses, speaker, save vocabulary, pin, and Open Details buttons', async () => {
    createLookupFixture();
    const token = document.querySelector<HTMLElement>('[data-lookup-word="潛力"]')!;
    token.click();
    await flush();

    const popup = document.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);
    expect(popup.querySelector('strong')?.textContent).toBe('潛力');
    expect(popup.querySelector('.mbt-lookup-pinyin')?.textContent).toContain('qián lì');
    expect(popup.querySelector('.mbt-lookup-variants')?.textContent).toContain('潜力');
    expect(popup.querySelector('.mbt-lookup-hanviet')?.textContent).toContain('tiềm lực');
    expect(popup.querySelector('details summary')?.textContent).toBe('Xem thêm nghĩa');

    expect(popup.querySelector<HTMLButtonElement>('.mbt-lookup-speak')).not.toBeNull();
    expect(popup.querySelector<HTMLButtonElement>('.mbt-lookup-save-vocab')).not.toBeNull();
    expect(popup.querySelector<HTMLButtonElement>('.mbt-lookup-pin')?.getAttribute('aria-pressed')).toBe('false');
    expect(popup.querySelector<HTMLButtonElement>('.mbt-lookup-close')).not.toBeNull();
    expect(popup.querySelector<HTMLButtonElement>('.mbt-lookup-details')?.textContent).toContain('Side Panel');
  });

  it('dismisses unpinned popup on Escape or outside click, but keeps pinned popup open until unpinned or closed', async () => {
    vi.useFakeTimers();
    const { tokens } = createLookupFixture({ settings: { wordLookupMode: 'hover' } });

    // Hover opens unpinned popup
    tokens[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(320);
    await flush();
    const popup = document.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);

    // Outside click closes unpinned popup
    document.body.click();
    expect(popup.hidden).toBe(true);

    // Re-open via hover, enter popup, pin it, leave popup, press Escape & click outside -> stays open
    tokens[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(320);
    await flush();
    expect(popup.hidden).toBe(false);

    const pinBtn = popup.querySelector<HTMLButtonElement>('.mbt-lookup-pin')!;
    pinBtn.click();
    expect(pinBtn.getAttribute('aria-pressed')).toBe('true');

    tokens[1].dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(popup.hidden).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popup.hidden).toBe(false);

    document.body.click();
    expect(popup.hidden).toBe(false);

    // Unpinning restores Escape dismissal
    pinBtn.click();
    expect(pinBtn.getAttribute('aria-pressed')).toBe('false');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popup.hidden).toBe(true);
  });

  it('plays speech via speaker button and shows a non-blocking warning when voice is unavailable', async () => {
    const speakMock = vi.fn();
    const cancelMock = vi.fn();
    class MockUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: unknown = null;
      onerror: unknown = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => [{ name: 'Samantha', lang: 'en-US', voiceURI: 'en-us' }],
        cancel: cancelMock,
        speak: speakMock
      }
    });

    createLookupFixture({ settings: { uiLocale: 'en', speechLang: 'zh-TW', speechRate: 1.25 } });
    document.querySelector<HTMLElement>('[data-lookup-word="潛力"]')!.click();
    await flush();

    const popup = document.querySelector<HTMLElement>('.mbt-lookup')!;
    popup.querySelector<HTMLButtonElement>('.mbt-lookup-speak')!.click();

    expect(cancelMock).not.toHaveBeenCalled();
    expect(speakMock).not.toHaveBeenCalled();
    const notice = popup.querySelector<HTMLElement>('.mbt-lookup-notice')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toMatch(/zh-TW/i);
    expect(popup.hidden).toBe(false);
  });

  it('invokes save vocabulary and Open Details callbacks, and falls back to OPEN_DICTIONARY_DETAILS and VOCABULARY_SAVE messages', async () => {
    const onSaveVocabulary = vi.fn(async () => true);
    const onOpenDetails = vi.fn();
    const { list } = createLookupFixture({
      callbacks: { onSaveVocabulary, onOpenDetails }
    });
    list.querySelector<HTMLElement>('[data-lookup-word="潛力"]')!.click();
    await flush();

    const popup = list.parentElement!.querySelector<HTMLElement>('.mbt-lookup')!;
    const saveBtn = popup.querySelector<HTMLButtonElement>('.mbt-lookup-save-vocab')!;
    const saveEvents: unknown[] = [];
    popup.addEventListener('mbt:lookup-save-vocab', (ev) => saveEvents.push((ev as CustomEvent).detail));
    saveBtn.click();
    await flush();
    expect(saveEvents).toHaveLength(1);
    expect(onSaveVocabulary).toHaveBeenCalledWith(
      expect.objectContaining({
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        pinyin: 'qián lì',
        hanViet: 'tiềm lực',
        meaning: 'tiềm năng; năng lực tiềm ẩn'
      })
    );
    expect(saveBtn.getAttribute('aria-pressed')).toBe('true');

    popup.querySelector<HTMLButtonElement>('.mbt-lookup-details')!.click();
    expect(onOpenDetails).toHaveBeenCalledWith(
      expect.objectContaining({
        word: '潛力',
        pinyin: 'qián lì'
      })
    );

    // Without callbacks: sends OPEN_DICTIONARY_DETAILS and VOCABULARY_SAVE messages
    document.body.replaceChildren();
    const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
      if (msg.type === 'LOOKUP_WORD') {
        return {
          ok: true,
          word: '潛力',
          traditional: '潛力',
          simplified: '潜力',
          readings: [{ pinyin: 'qián lì', source: 'cvdict', senses: [{ meaning: 'tiềm năng' }] }]
        };
      }
      return { ok: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const list2 = document.createElement('div');
    document.body.append(list2);
    const span2 = document.createElement('span');
    markLookupToken(span2, '潛力', 'qián lì', 'click');
    span2.textContent = '潛力';
    list2.append(span2);
    new CaptionLookup(list2, document.body, () => DEFAULT_SETTINGS);

    span2.click();
    await flush();
    const popup2 = document.querySelector<HTMLElement>('.mbt-lookup')!;
    popup2.querySelector<HTMLButtonElement>('.mbt-lookup-save-vocab')!.click();
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'VOCABULARY_SAVE',
        item: expect.objectContaining({
          word: '潛力',
          pinyin: 'qián lì',
          meaning: 'tiềm năng'
        })
      })
    );

    popup2.querySelector<HTMLButtonElement>('.mbt-lookup-details')!.click();
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'OPEN_DICTIONARY_DETAILS',
        word: '潛力',
        pinyin: 'qián lì'
      })
    );
  });

  it('clamps popup position within viewport near edges, inside scrolled containers, and under visualViewport zoom', async () => {
    const { list, tokens } = createLookupFixture();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 300 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        offsetLeft: 20,
        offsetTop: 10,
        width: 360,
        height: 260,
        scale: 1.5,
        addEventListener: () => {},
        removeEventListener: () => {}
      }
    });

    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, x: 0, y: 0, toJSON: () => ({})
    });
    vi.spyOn(tokens[1], 'getBoundingClientRect').mockReturnValue({
      left: 350, top: 245, right: 390, bottom: 265, width: 40, height: 20, x: 350, y: 245, toJSON: () => ({})
    });

    tokens[1].click();
    await flush();

    const popup = document.querySelector<HTMLElement>('.mbt-lookup')!;
    Object.defineProperty(popup, 'offsetWidth', { configurable: true, value: 240 });
    Object.defineProperty(popup, 'offsetHeight', { configurable: true, value: 140 });
    // Trigger reposition on scroll from an ancestor scrolled container
    list.dispatchEvent(new Event('scroll', { bubbles: false }));

    const left = parseFloat(popup.style.left);
    const top = parseFloat(popup.style.top);
    // Clamped inside visualViewport [offsetLeft+8 .. offsetLeft+width-240-8] = [28 .. 132]
    expect(left).toBeGreaterThanOrEqual(28);
    expect(left).toBeLessThanOrEqual(132);
    // Placed above anchor (245 - 8 - 140 = 97) since bottom exceeds viewport
    expect(top).toBeGreaterThanOrEqual(18);
    expect(top + 140).toBeLessThanOrEqual(262);
  });

  it('ignores stale async responses if popup closes before lookup resolves', async () => {
    const list = document.createElement('div');
    document.body.append(list);
    const span = document.createElement('span');
    markLookupToken(span, '潛力', 'qián lì', 'click');
    span.textContent = '潛力';
    list.append(span);

    let resolveLookup!: (entry: DictionaryEntry) => void;
    const lookup = vi.fn(
      () =>
        new Promise<DictionaryEntry>((resolve) => {
          resolveLookup = resolve;
        })
    );
    const controller = new CaptionLookup(list, document.body, () => DEFAULT_SETTINGS, lookup);

    span.click();
    controller.close();
    resolveLookup({
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      readings: [{ pinyin: 'qián lì', source: 'cvdict', senses: [{ meaning: 'stale meaning' }] }]
    });
    await flush();

    const popup = document.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(true);
    expect(popup.textContent).not.toContain('stale meaning');
  });

  it('keeps unpinned hover popup open while pointer is inside popup and closes after pointer leaves', async () => {
    vi.useFakeTimers();
    const { tokens } = createLookupFixture({ settings: { wordLookupMode: 'hover' } });

    tokens[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(320);
    await flush();

    const popup = document.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);

    tokens[1].dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    popup.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(500);
    expect(popup.hidden).toBe(false);

    popup.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(260);
    expect(popup.hidden).toBe(true);
  });

  it('speaks simplified form with zh-CN settings when configured', async () => {
    const speakMock = vi.fn();
    const cnVoice = { name: 'Tingting', lang: 'zh-CN', voiceURI: 'cn-tingting' };
    class MockUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: unknown = null;
      onerror: unknown = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => [{ ...cnVoice, localService: true }],
        cancel: vi.fn(),
        speak: speakMock
      }
    });

    createLookupFixture({
      settings: { speechLang: 'zh-CN', speechVoiceURI: 'cn-tingting', speechRate: 0.9 }
    });
    document.querySelector<HTMLElement>('[data-lookup-word="潛力"]')!.click();
    await flush();

    const popup = document.querySelector<HTMLElement>('.mbt-lookup')!;
    popup.querySelector<HTMLButtonElement>('.mbt-lookup-speak')!.click();

    expect(speakMock).toHaveBeenCalledTimes(1);
    expect(speakMock.mock.calls[0][0]).toMatchObject({
      text: '潜力',
      lang: 'zh-CN',
      rate: 0.9,
      voice: cnVoice
    });
    expect(popup.querySelector<HTMLElement>('.mbt-lookup-notice')?.hidden).toBe(true);
  });

  it('renders upgraded LookupPopup in Meet/YouTube Shadow DOM without breaking live updates or keyboard accessibility', async () => {
    const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
      if (msg.type === 'LOOKUP_WORD_GLOSSES') {
        return { ok: true, glosses: { '潛力|qián lì': 'tiềm năng' } };
      }
      if (msg.type === 'LOOKUP_WORD') {
        return {
          ok: true,
          word: '潛力',
          traditional: '潛力',
          simplified: '潜力',
          readings: [{ pinyin: 'qián lì', source: 'cvdict', senses: [{ meaning: 'tiềm năng' }] }],
          hanViet: {
            reading: 'tiềm lực',
            source: 'curated',
            label: 'Hán Việt',
            isTranslation: false,
            complete: true,
            perChar: []
          }
        };
      }
      return { ok: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    const liveSeg: TranscriptSegment = {
      id: 'seg-1',
      meetingCode: 'yt-abcdef12',
      speaker: 'Host',
      sourceText: '很有潛力',
      translatedText: '',
      timestamp: 1,
      status: 'pending',
      isFinal: false
    };
    overlay.setSegments([liveSeg]);
    await flush();

    const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
    const token = root.querySelector<HTMLElement>('[data-lookup-word="潛力"]')!;
    token.focus();
    token.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    const popup = root.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);
    expect(popup.querySelector('.mbt-lookup-hanviet')?.textContent).toContain('tiềm lực');
    expect(popup.querySelector('.mbt-lookup-speak')).not.toBeNull();
    expect(popup.querySelector('.mbt-lookup-save-vocab')).not.toBeNull();
    expect(popup.querySelector('.mbt-lookup-pin')).not.toBeNull();
    expect(popup.querySelector('.mbt-lookup-details')).not.toBeNull();

    // Live caption translation update keeps popup open
    overlay.upsertSegment({ ...liveSeg, translatedText: 'Rất có tiềm năng', status: 'done', isFinal: true });
    await flush();
    expect(popup.hidden).toBe(false);

    // Escape closes unpinned popup and restores focus to the caption token
    popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popup.hidden).toBe(true);
    expect(root.activeElement).toBe(token);
  });

  it('saves Vocabulary Items from LookupPopup on webpages and Caption Surfaces with variants, Hán Việt, punctuated context, and opt-in sourceUrl', async () => {
    const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
      if (msg.type === 'LOOKUP_WORD_GLOSSES') {
        return { ok: true, glosses: { '潛力|qián lì': 'tiềm năng' } };
      }
      if (msg.type === 'LOOKUP_WORD') {
        return {
          ok: true,
          word: '潛力',
          traditional: '潛力',
          simplified: '潜力',
          readings: [{ pinyin: 'qián lì', source: 'cvdict', senses: [{ meaning: 'tiềm năng' }] }],
          hanViet: {
            reading: 'tiềm lực',
            source: 'curated',
            label: 'Hán Việt',
            isTranslation: false,
            complete: true,
            perChar: []
          }
        };
      }
      if (msg.type === 'VOCABULARY_CHECK') {
        return { ok: true, saved: false };
      }
      if (msg.type === 'VOCABULARY_SAVE') {
        return { ok: true, saved: true, duplicate: false, item: { id: 'vocab-1', ...msg.item } };
      }
      if (msg.type === 'VOCABULARY_REMOVE') {
        return { ok: true, removed: true };
      }
      return { ok: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    // 1. Caption Surface (FloatingSubtitleOverlay) with default vocabCaptureSourceUrl=false
    window.history.replaceState({}, '', '/abc-defg-hij');
    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    overlay.setSegments([
      {
        id: 'seg-ctx',
        meetingCode: 'abc-defg-hij',
        speaker: 'Host',
        sourceText: '這個市場很有潛力！',
        translatedText: 'Thị trường này rất có tiềm năng!',
        timestamp: 1,
        status: 'done',
        isFinal: true
      }
    ]);
    await flush();

    const root = document.getElementById('mbt-overlay-host')!.shadowRoot!;
    root.querySelector<HTMLElement>('[data-lookup-word="潛力"]')!.click();
    await flush();

    const popup = root.querySelector<HTMLElement>('.mbt-lookup')!;
    const saveBtn = popup.querySelector<HTMLButtonElement>('.mbt-lookup-save-vocab')!;
    saveBtn.click();
    await flush();

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'VOCABULARY_SAVE',
      item: {
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        pinyin: 'qián lì',
        hanViet: 'tiềm lực',
        meaning: 'tiềm năng',
        contextSentence: '這個市場很有潛力！'
      }
    });
    expect(saveBtn.getAttribute('aria-pressed')).toBe('true');
    expect(saveBtn.textContent).toBe('★');

    // Clicking again removes Vocabulary Item by saved id
    saveBtn.click();
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'VOCABULARY_REMOVE',
        id: 'vocab-1',
        word: '潛力'
      })
    );
    expect(saveBtn.getAttribute('aria-pressed')).toBe('false');
    overlay.dispose();

    // 2. Webpage LookupPopup with opt-in vocabCaptureSourceUrl=true
    sendMessage.mockClear();
    const { LookupPopup } = await import('../src/shared/dictionary-popup');
    const webPopup = new LookupPopup(
      document.body,
      () => ({ ...DEFAULT_SETTINGS, vocabCaptureSourceUrl: true }),
      { getSourceUrl: () => 'https://zh.wikipedia.org/wiki/潛力' }
    );
    webPopup.openShell({ left: 10, top: 10, right: 50, bottom: 30, width: 40, height: 20 });
    webPopup.setHeadword('潛力', 'qián lì', '我們看重潛力。');
    webPopup.showDictionaryEntry(
      {
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        readings: [{ pinyin: 'qián lì', source: 'cvdict', senses: [{ meaning: 'tiềm năng' }] }],
        hanViet: {
          reading: 'tiềm lực',
          source: 'curated',
          label: 'Hán Việt',
          isTranslation: false,
          complete: true,
          perChar: []
        }
      },
      { before: '我們看重', after: '。', pinyin: 'qián lì' },
      false,
      async () => []
    );
    await flush();
    webPopup.saveVocabButton.click();
    await flush();

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'VOCABULARY_SAVE',
      item: {
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        pinyin: 'qián lì',
        hanViet: 'tiềm lực',
        meaning: 'tiềm năng',
        contextSentence: '我們看重潛力。',
        sourceUrl: 'https://zh.wikipedia.org/wiki/%E6%BD%9B%E5%8A%9B'
      }
    });
    webPopup.dispose();
  });

  it('captures primary English meaning when saving a Vocabulary Item with targetLang en', async () => {
    const { LookupPopup } = await import('../src/shared/dictionary-popup');
    const onSaveVocabulary = vi.fn(async () => true);
    const popup = new LookupPopup(
      document.body,
      () => ({ ...DEFAULT_SETTINGS, uiLocale: 'en', targetLang: 'en' }),
      { onSaveVocabulary }
    );
    popup.openShell({ left: 10, top: 10, right: 50, bottom: 30, width: 40, height: 20 });
    popup.setHeadword('潛力', 'qián lì', '我們看重潛力。');
    popup.showDictionaryEntry(
      {
        word: '潛力',
        traditional: '潛力',
        simplified: '潜力',
        readings: [
          {
            pinyin: 'qián lì',
            source: 'cvdict',
            senses: [{ meaning: 'tiềm năng' }],
            english: ['potential', 'capacity']
          }
        ]
      },
      { before: '', after: '', pinyin: 'qián lì' },
      true,
      async () => []
    );
    await flush();
    popup.saveVocabButton.click();
    await flush();

    expect(onSaveVocabulary).toHaveBeenCalledWith(
      expect.objectContaining({
        word: '潛力',
        pinyin: 'qián lì',
        meaning: 'potential'
      })
    );
    popup.dispose();
  });
});



it('marks from lookup and undoes removal from the Known Words list', async () => {
  const { LookupPopup } = await import('../src/shared/dictionary-popup');
  vi.stubGlobal('chrome', { runtime: {
    sendMessage: async (message: RuntimeMessage) => {
      if (message.type === 'KNOWN_WORD_SET') {
        return { ok: true, words: message.known ? ['银行'] : [] };
      }
      return { ok: true, words: [] };
    }
  } });
  const popup = new LookupPopup(document.body, () => DEFAULT_SETTINGS);
  popup.openShell({ left: 10, top: 10, right: 50, bottom: 30, width: 40, height: 20 });
  popup.setHeadword('銀行', 'yín háng', '銀行。');
  popup.showDictionaryEntry(
    { word: '銀行', traditional: '銀行', simplified: '银行', readings: [] },
    { before: '', after: '。', pinyin: 'yín háng' }, true, async () => []
  );
  const click = async (label: string) => {
    const button = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === label);
    await vi.waitFor(() => expect(button()).toBeDefined());
    button()!.click();
  };
  await click('Mark as known');
  const known = Array.from(document.querySelectorAll('details')).find(
    section => section.querySelector('summary')?.textContent?.startsWith('Known Words')
  );
  known!.open = true;
  await click('Remove 银行');
  await click('Undo');
  await vi.waitFor(() => expect(document.body.textContent).toContain('Remove 银行'));
  popup.dispose();
});
