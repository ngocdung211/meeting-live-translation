// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  characterToDictionaryEntry,
  matchesSentenceShortcut,
  StudyCardHost
} from '../src/shared/study-card-host';
import type { CharacterEntry, DictionaryEntry } from '../src/shared/dictionary-types';
import type { PageTranslationResult } from '../src/shared/page-translation';
import { DEFAULT_SETTINGS, type WebLearningPublicSettings } from '../src/shared/types';
import { pickCaptionSettings } from '../src/shared/content-settings';

const makeRect = (top = 100, left = 40) => ({
  left,
  top,
  right: left + 200,
  bottom: top + 30,
  width: 200,
  height: 30
});

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const SAMPLE_CHAR: CharacterEntry = {
  character: '行',
  readings: ['xíng', 'háng'],
  hanViet: ['hành', 'hàng'],
  hanVietSource: 'unihan',
  radical: null,
  strokeCount: 6,
  meanings: ['đi lại'],
  english: ['to walk'],
  knownFields: {
    readings: true,
    hanViet: true,
    radical: false,
    strokeCount: true,
    meanings: true,
    english: true
  }
};

const SAMPLE_ENTRY: DictionaryEntry = {
  word: '你好',
  traditional: '你好',
  simplified: '你好',
  readings: [
    {
      pinyin: 'nǐ hǎo',
      source: 'cedict',
      senses: [{ meaning: 'hello' }]
    }
  ]
};

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('matchesSentenceShortcut', () => {
  it('matches alt_shift, ctrl_shift, and rejects off, metaKey, or disabled web hover lookup', () => {
    const altShift = new KeyboardEvent('keydown', { altKey: true, shiftKey: true });
    const ctrlShift = new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true });
    const both = new KeyboardEvent('keydown', { altKey: true, ctrlKey: true, shiftKey: true });
    const withMeta = new KeyboardEvent('keydown', { altKey: true, shiftKey: true, metaKey: true });

    expect(matchesSentenceShortcut(altShift, { sentenceShortcut: 'alt_shift' })).toBe(true);
    expect(matchesSentenceShortcut(ctrlShift, { sentenceShortcut: 'alt_shift' })).toBe(false);
    expect(matchesSentenceShortcut(both, { sentenceShortcut: 'alt_shift' })).toBe(false);
    expect(matchesSentenceShortcut(withMeta, { sentenceShortcut: 'alt_shift' })).toBe(false);

    expect(matchesSentenceShortcut(ctrlShift, { sentenceShortcut: 'ctrl_shift' })).toBe(true);
    expect(matchesSentenceShortcut(altShift, { sentenceShortcut: 'ctrl_shift' })).toBe(false);

    expect(matchesSentenceShortcut(altShift, { sentenceShortcut: 'off' })).toBe(false);
    expect(
      matchesSentenceShortcut(altShift, {
        sentenceShortcut: 'alt_shift',
        webHoverLookupEnabled: false
      })
    ).toBe(false);
    expect(
      matchesSentenceShortcut(altShift, {
        sentenceShortcut: 'alt_shift',
        webHoverLookupEnabled: true
      })
    ).toBe(true);
  });
});

describe('characterToDictionaryEntry', () => {
  it('converts a CharacterEntry with Vietnamese meanings and character-derived Hán Việt', () => {
    const entry = characterToDictionaryEntry(SAMPLE_CHAR, false);
    expect(entry).not.toBeNull();
    expect(entry?.word).toBe('行');
    expect(entry?.readings).toHaveLength(2);
    expect(entry?.readings[0]).toEqual({
      pinyin: 'xíng',
      source: 'cvdict',
      senses: [{ meaning: 'đi lại' }]
    });
    expect(entry?.hanViet?.source).toBe('character-derived');
    expect(entry?.hanViet?.reading).toBe('hành');
    expect(entry?.characters).toEqual([SAMPLE_CHAR]);
  });

  it('falls back to Hán Việt or localized unavailable notice when meanings are empty', () => {
    const baseKnownFields = {
      readings: false,
      hanViet: false,
      radical: false,
      strokeCount: false,
      meanings: false,
      english: false
    };
    const hanVietOnly = characterToDictionaryEntry(
      {
        character: '孅',
        readings: [],
        hanViet: ['tiêm'],
        hanVietSource: 'unihan',
        radical: null,
        strokeCount: null,
        meanings: [],
        english: [],
        knownFields: { ...baseKnownFields, hanViet: true }
      },
      true
    );
    expect(hanVietOnly?.readings[0].senses[0].meaning).toBe('Hán Việt: tiêm');

    const emptyVi = characterToDictionaryEntry(
      {
        character: '𠀀',
        readings: [],
        hanViet: [],
        hanVietSource: 'unknown',
        radical: null,
        strokeCount: null,
        meanings: [],
        english: [],
        knownFields: baseKnownFields
      },
      false
    );
    expect(emptyVi?.readings[0].senses[0].meaning).toBe('Chưa có nghĩa ngoại tuyến');

    const emptyEn = characterToDictionaryEntry(
      {
        character: '𠀀',
        readings: [],
        hanViet: [],
        hanVietSource: 'unknown',
        radical: null,
        strokeCount: null,
        meanings: [],
        english: [],
        knownFields: baseKnownFields
      },
      true
    );
    expect(emptyEn?.readings[0].senses[0].meaning).toBe('No offline definition available');

    expect(characterToDictionaryEntry(undefined, false)).toBeNull();
  });

  it('promotes Unihan/CC-CEDICT English meanings for non-vi targets and localizes character-derived Hán Việt label', () => {
    const enEntry = characterToDictionaryEntry(SAMPLE_CHAR, true, 'en');
    expect(enEntry?.readings[0]).toEqual({
      pinyin: 'xíng',
      source: 'cedict',
      senses: [{ meaning: 'to walk' }]
    });
    expect(enEntry?.hanViet?.label).toBe('Hán Việt (character-derived)');

    const jaEntry = characterToDictionaryEntry(SAMPLE_CHAR, false, 'ja');
    expect(jaEntry?.readings[0]).toEqual({
      pinyin: 'xíng',
      source: 'cedict',
      senses: [{ meaning: 'to walk' }]
    });
    expect(jaEntry?.hanViet?.label).toBe('Hán Việt (ghép theo chữ)');
  });
});

describe('StudyCardHost', () => {
  it('stacks nested LookupPopup above TranslationCard, resolves Character Entry fallback, and routes translateSenses', async () => {
    vi.useFakeTimers();
    const mount = document.createElement('div');
    document.body.append(mount);
    const settings: WebLearningPublicSettings = pickCaptionSettings(DEFAULT_SETTINGS);

    const lookupOffline = vi.fn(async (word: string) =>
      word === '行' ? SAMPLE_CHAR : SAMPLE_ENTRY
    );
    const translateSenses = vi.fn(async () => ['xin chào']);
    const host = new StudyCardHost(mount, () => settings, {
      annotate: vi.fn(async () => [[{ text: '行', reading: 'xíng' }]]),
      lookupOffline,
      translateSenses,
      translatePageText: vi.fn(async (req): Promise<PageTranslationResult> => ({
        ok: true,
        requestId: req.requestId,
        sourceText: req.text,
        translatedText: 'Đi',
        provider: 'gemini',
        providerLabel: 'Gemini',
        sourceLanguage: 'zh',
        targetLanguage: 'vi'
      }))
    });

    host.openAndTranslate('行', makeRect(), 'ai_first');
    await flush();

    const unit = mount.querySelector<HTMLElement>('.mbt-tr-unit')!;
    unit.click();
    await vi.advanceTimersByTimeAsync(400);
    await flush();

    const card = mount.querySelector<HTMLElement>('.mbt-tr-card')!;
    const popup = mount.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(card.hidden).toBe(false);
    expect(popup.hidden).toBe(false);
    // Nested popup must be painted after the card when sharing max z-index.
    expect(
      card.compareDocumentPosition(popup) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(popup.textContent).toContain('đi lại');
    expect(popup.textContent).toContain('hành');

    // Clicking inside the nested popup must NOT close the underlying card.
    popup.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(host.isOpen()).toBe(true);

    // Escape dismisses nested popup FIRST, leaving TranslationCard open; second Escape closes the card.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(popup.hidden).toBe(true);
    expect(host.isOpen()).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(host.isOpen()).toBe(false);

    // Verify translateSenses is wired for CC-CEDICT dictionary entries.
    host.openAndTranslate('你好', makeRect(), 'ai_first');
    await flush();
    await host.openNestedLookup('你好', '你好', makeRect());
    await flush();
    const translateBtn = mount.querySelector<HTMLButtonElement>('.mbt-lookup-translate');
    expect(translateBtn).not.toBeNull();
    translateBtn!.click();
    await flush();
    expect(translateSenses).toHaveBeenCalledWith('你好', 'nǐ hǎo');

    host.dispose();
    expect(mount.querySelector('.mbt-tr-card')).toBeNull();
    expect(mount.querySelector('.mbt-lookup')).toBeNull();
  });

  it('closes owned nested LookupPopup when the TranslationCard is dismissed via its close button', async () => {
    const mount = document.createElement('div');
    document.body.append(mount);
    const settings = pickCaptionSettings(DEFAULT_SETTINGS);

    const host = new StudyCardHost(mount, () => settings, {
      annotate: vi.fn(async (texts: string[]) => texts.map((text) => [{ text }])),
      lookupOffline: vi.fn(async () => SAMPLE_ENTRY),
      translatePageText: vi.fn(async (req): Promise<PageTranslationResult> => ({
        ok: true,
        requestId: req.requestId,
        sourceText: req.text,
        translatedText: 'Xin chào',
        provider: 'gemini',
        providerLabel: 'Gemini',
        sourceLanguage: 'zh',
        targetLanguage: 'vi'
      }))
    });

    host.openAndTranslate('你好', makeRect(), 'ai_first');
    await flush();
    await host.openNestedLookup('你好', '你好', makeRect());
    await flush();

    const popup = mount.querySelector<HTMLElement>('.mbt-lookup')!;
    expect(popup.hidden).toBe(false);

    mount.querySelector<HTMLButtonElement>('.mbt-tr-close')!.click();
    expect(host.isOpen()).toBe(false);
    expect(popup.hidden).toBe(true);

    host.dispose();
  });

  it('sets lang attribute on TranslationCard output element and includes SC+TC font priority rules', async () => {
    const mount = document.createElement('div');
    document.body.append(mount);
    const settings = {
      ...pickCaptionSettings(DEFAULT_SETTINGS),
      sourceLang: 'en',
      targetLang: 'zh-CN'
    };

    const host = new StudyCardHost(mount, () => settings, {
      translatePageText: vi.fn(async (req): Promise<PageTranslationResult> => ({
        ok: true,
        requestId: req.requestId,
        sourceText: req.text,
        translatedText: '这是简体中文输出。',
        provider: 'gemini',
        providerLabel: 'Gemini',
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN'
      }))
    });

    host.openAndTranslate('This is Simplified Chinese output.', makeRect(), 'ai_first');
    await flush();

    const styleText = Array.from(mount.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n');
    expect(styleText).toContain('PingFang SC');
    expect(styleText).toContain('Noto Sans SC');
    expect(styleText).toContain('Microsoft YaHei');
    expect(styleText).toContain('.mbt-tr-output:lang(zh-Hans)');
    expect(styleText).toContain('.mbt-tr-output:lang(zh-Hant)');

    const output = mount.querySelector<HTMLElement>('.mbt-tr-output')!;
    expect(output.getAttribute('lang')).toBe('zh-Hans');

    host.dispose();
  });

  it('skips Chinese reading annotations, offline Sentence Analysis, and Word Lookup switch when source text has no Han characters', async () => {
    const mount = document.createElement('div');
    document.body.append(mount);
    const settings: WebLearningPublicSettings = {
      ...pickCaptionSettings(DEFAULT_SETTINGS),
      uiLocale: 'en',
      sourceLang: 'en',
      targetLang: 'zh-TW'
    };

    const annotate = vi.fn(async (texts: string[]) =>
      texts.map((text) => [{ text, reading: 'nǐ hǎo', hanViet: 'nễ hảo' }])
    );
    const lookupOffline = vi.fn(async () => SAMPLE_ENTRY);
    const onSwitchToLookup = vi.fn();
    const translatePageText = vi.fn(async (req): Promise<PageTranslationResult> => ({
      ok: true,
      requestId: req.requestId,
      sourceText: req.text,
      translatedText: '半導體供應鏈具備高度韌性。',
      provider: 'gemini',
      providerLabel: 'Gemini',
      sourceLanguage: 'en',
      targetLanguage: 'zh-TW'
    }));

    const host = new StudyCardHost(mount, () => settings, {
      annotate,
      lookupOffline,
      onSwitchToLookup,
      translatePageText
    });

    host.openAndTranslate('The semiconductor supply chain is resilient.', makeRect(), 'ai_first');
    await flush();

    expect(translatePageText).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceLanguage: 'en',
        targetLanguage: 'zh-TW'
      })
    );
    const card = mount.querySelector<HTMLElement>('.mbt-tr-card')!;
    expect(annotate).not.toHaveBeenCalled();
    expect(card.querySelector('.mbt-tr-characters')?.closest('div')?.hidden).toBe(true);
    expect(card.querySelector('[data-pinyin]')).toBeNull();
    expect(card.querySelector('[data-han-viet]')).toBeNull();
    expect(card.querySelector('.mbt-tr-source')?.textContent).toBe(
      'The semiconductor supply chain is resilient.'
    );
    expect(card.querySelector<HTMLButtonElement>('.mbt-tr-to-lookup')?.hidden).toBe(true);
    expect(card.querySelector('.mbt-tr-output')?.getAttribute('lang')).toBe('zh-Hant');

    // Opening Study details skips offline Chinese Sentence Analysis completely
    const study = card.querySelector('details')!;
    study.open = true;
    study.dispatchEvent(new Event('toggle'));
    await flush();

    expect(annotate).not.toHaveBeenCalled();
    expect(lookupOffline).not.toHaveBeenCalled();
    expect(card.querySelector('.mbt-tr-analysis')?.textContent).toBe('');

    host.dispose();
  });
});
