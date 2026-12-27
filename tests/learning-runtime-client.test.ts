import { describe, expect, it, vi } from 'vitest';
import {
  createLearningRuntimeClient,
  type RuntimeMessageSender
} from '../src/shared/learning-runtime-client';
import type { CharacterEntry, DictionaryEntry } from '../src/shared/dictionary-types';
import type { PageTranslationResult } from '../src/shared/page-translation';

const SAMPLE_ENTRY: DictionaryEntry = {
  word: '你好',
  traditional: '你好',
  simplified: '你好',
  readings: [{ pinyin: 'nǐ hǎo', source: 'cvdict', senses: [{ meaning: 'xin chào' }] }]
};

const SAMPLE_CHAR: CharacterEntry = {
  character: '行',
  readings: ['xíng'],
  hanViet: ['hành'],
  hanVietSource: 'unihan',
  radical: null,
  strokeCount: 6,
  meanings: ['đi'],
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

describe('LearningRuntimeClient', () => {
  it('routes dictionary lookup, span match, details, and sense translation through the injected sender', async () => {
    const send = vi.fn<RuntimeMessageSender>(async (msg) => {
      switch (msg.type) {
        case 'LOOKUP_SPAN':
          return {
            ok: true,
            match: {
              matchedWord: '你好',
              start: 0,
              end: 2,
              alternatives: [],
              entry: SAMPLE_ENTRY,
              characters: []
            }
          };
        case 'LOOKUP_WORD':
          if (msg.word === '你好') return { ok: true, ...SAMPLE_ENTRY };
          if (msg.word === '行' && msg.offlineOnly) return { ok: true, character: SAMPLE_CHAR };
          if (msg.word === '快') return { ok: true, meaning: 'nhanh', provider: 'google' };
          return { ok: false };
        case 'LOOKUP_DICTIONARY_DETAILS':
          return { ok: true, query: msg.query, exact: SAMPLE_ENTRY, related: [], characters: [] };
        case 'TRANSLATE_DICTIONARY_SENSES':
          return { ok: true, senses: ['đi bộ'] };
        default:
          return { ok: false };
      }
    });

    const client = createLearningRuntimeClient(send);

    const span = await client.lookupSpan('你好世界', 0);
    expect(span?.matchedWord).toBe('你好');
    expect(send).toHaveBeenCalledWith({ type: 'LOOKUP_SPAN', text: '你好世界', anchorOffset: 0 });

    expect(await client.lookupWordOffline('你好')).toEqual({ ok: true, ...SAMPLE_ENTRY });
    expect(await client.lookupWordOffline('行')).toEqual(SAMPLE_CHAR);
    expect(await client.lookupWordOffline('不存在')).toBeNull();
    expect(send).toHaveBeenCalledWith({ type: 'LOOKUP_WORD', word: '行', offlineOnly: true });

    const captionMeaning = await client.lookupWord('快', {
      candidates: ['快樂'],
      targetLang: 'vi'
    });
    expect(captionMeaning).toEqual({ ok: true, meaning: 'nhanh', provider: 'google' });
    expect(send).toHaveBeenCalledWith({
      type: 'LOOKUP_WORD',
      word: '快',
      candidates: ['快樂'],
      targetLang: 'vi'
    });
    await expect(client.lookupWord('missing')).rejects.toThrow('Lookup unavailable');

    const details = await client.lookupDictionaryDetails('你好');
    expect(details?.ok).toBe(true);
    expect(send).toHaveBeenCalledWith({ type: 'LOOKUP_DICTIONARY_DETAILS', query: '你好' });

    expect(await client.translateDictionarySenses('行', 'xíng')).toEqual(['đi bộ']);
    expect(send).toHaveBeenCalledWith({
      type: 'TRANSLATE_DICTIONARY_SENSES',
      word: '行',
      pinyin: 'xíng'
    });
  });

  it('throws on invalid sense translation responses', async () => {
    const client = createLearningRuntimeClient(async () => ({ ok: false }));
    await expect(client.translateDictionarySenses('行', 'xíng')).rejects.toThrow(
      'Translation unavailable'
    );
  });

  it('handles reading annotation fallback, known words, and vocabulary CRUD through the sender', async () => {
    const send = vi.fn<RuntimeMessageSender>(async (msg) => {
      switch (msg.type) {
        case 'ANNOTATE_READING_TEXT':
          return msg.mode === 'both_char'
            ? { ok: false }
            : { ok: true, annotations: [[{ text: '你好', reading: 'nǐ hǎo' }]] };
        case 'KNOWN_WORDS_LIST':
          return { ok: true, words: ['你好'] };
        case 'KNOWN_WORD_SET':
          return { ok: true, words: msg.known ? ['你好', msg.word] : [] };
        case 'VOCABULARY_SAVE':
          return { ok: true, saved: true, duplicate: false, item: { id: 'v1' } };
        case 'VOCABULARY_CHECK':
          return { ok: true, saved: true, item: { id: 'v1' } };
        case 'VOCABULARY_REMOVE':
          return { ok: true, removed: true };
        case 'OPEN_DICTIONARY_DETAILS':
          return { ok: true };
        default:
          return { ok: false };
      }
    });

    const client = createLearningRuntimeClient(send);

    expect(await client.annotateReading(['你好'])).toEqual([[{ text: '你好', reading: 'nǐ hǎo' }]]);
    expect(send).toHaveBeenCalledWith({
      type: 'ANNOTATE_READING_TEXT',
      texts: ['你好'],
      mode: 'both'
    });
    expect(await client.annotateReading(['行'], 'both_char')).toEqual([[{ text: '行' }]]);

    expect(await client.listKnownWords()).toEqual(['你好']);
    expect(await client.setKnownWord('世界', true)).toEqual(['你好', '世界']);
    expect(send).toHaveBeenCalledWith({ type: 'KNOWN_WORD_SET', word: '世界', known: true });

    const saved = await client.saveVocabulary({ word: '你好', pinyin: 'nǐ hǎo', meaning: 'xin chào' });
    expect(saved).toEqual({ ok: true, saved: true, duplicate: false, item: { id: 'v1' } });

    const checked = await client.checkVocabulary({ word: '你好', pinyin: 'nǐ hǎo', meaning: 'xin chào' });
    expect(checked).toEqual({ saved: true, item: { id: 'v1' } });

    expect(await client.removeVocabulary({ id: 'v1', word: '你好' })).toBe(true);

    await client.openDictionaryDetails({ word: '你好', pinyin: 'nǐ hǎo', contextSentence: '你好世界' });
    expect(send).toHaveBeenCalledWith({
      type: 'OPEN_DICTIONARY_DETAILS',
      word: '你好',
      pinyin: 'nǐ hǎo',
      contextSentence: '你好世界'
    });
  });

  it('rejects known word and vocabulary mutations when background responds ok: false', async () => {
    const client = createLearningRuntimeClient(async () => ({ ok: false }));
    await expect(client.listKnownWords()).rejects.toThrow();
    await expect(client.setKnownWord('行', true)).rejects.toThrow();
    await expect(client.saveVocabulary({ word: '行', meaning: 'đi' })).rejects.toThrow('Save failed');
    await expect(client.removeVocabulary({ word: '行' })).rejects.toThrow('Remove failed');
    expect(await client.checkVocabulary({ word: '行' })).toBeNull();
  });

  it('routes page translation, cancellation, and sidepanel focus requests and wraps malformed responses', async () => {
    const okResult: PageTranslationResult = {
      ok: true,
      requestId: 'r1',
      sourceText: '你好',
      translatedText: 'Xin chào',
      provider: 'gemini',
      providerLabel: 'Gemini',
      sourceLanguage: 'zh',
      targetLanguage: 'vi'
    };
    const send = vi.fn<RuntimeMessageSender>(async (msg) => {
      if (msg.type === 'TRANSLATE_PAGE_TEXT') {
        return msg.requestId === 'r1' ? okResult : undefined;
      }
      return { ok: true };
    });

    const client = createLearningRuntimeClient(send);

    expect(
      await client.translatePageText({
        requestId: 'r1',
        text: '你好',
        mode: 'ai_first',
        fromCaptionSurface: true,
        allowRemoteFallback: false
      })
    ).toEqual(okResult);
    expect(send).toHaveBeenCalledWith({
      type: 'TRANSLATE_PAGE_TEXT',
      requestId: 'r1',
      text: '你好',
      mode: 'ai_first',
      fromCaptionSurface: true,
      allowRemoteFallback: false
    });

    const malformed = await client.translatePageText({ requestId: 'r2', text: '你好' });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.code).toBe('REMOTE_ERROR');
      expect(malformed.requestId).toBe('r2');
    }

    client.cancelPageTranslation('r1');
    expect(send).toHaveBeenCalledWith({ type: 'CANCEL_PAGE_TRANSLATION', requestId: 'r1' });

    await client.openTranslateInSidePanel({ text: '你好', promptDownload: true });
    expect(send).toHaveBeenCalledWith({
      type: 'OPEN_TRANSLATE_IN_SIDEPANEL',
      text: '你好',
      promptDownload: true
    });

    await client.openSettingsInSidePanel('page_translation');
    expect(send).toHaveBeenCalledWith({
      type: 'OPEN_SETTINGS_IN_SIDEPANEL',
      section: 'page_translation'
    });
  });

  it('swallows rejected promises for fire-and-forget cancel and sidepanel focus messages', async () => {
    const client = createLearningRuntimeClient(async () => {
      throw new Error('Extension context invalidated');
    });
    expect(() => client.cancelPageTranslation('r1')).not.toThrow();
    await expect(client.openTranslateInSidePanel({ text: '你好' })).resolves.toBeUndefined();
    await expect(client.openSettingsInSidePanel('ai')).resolves.toBeUndefined();
    await expect(client.openDictionaryDetails({ word: '你好' })).resolves.toBeUndefined();
  });

  it('formats fallback translatePageText errors in the active Interface Language', async () => {
    const clientEn = createLearningRuntimeClient(async () => undefined, { getLocale: () => 'en' });
    const errEn = await clientEn.translatePageText({ requestId: 'loc-en', text: 'Hello' });
    expect(errEn.ok).toBe(false);
    if (!errEn.ok) {
      expect(errEn.error).toBe('Gemini translation failed. Please retry.');
    }

    const clientVi = createLearningRuntimeClient(async () => undefined, { getLocale: () => 'vi' });
    const errVi = await clientVi.translatePageText({ requestId: 'loc-vi', text: '你好' });
    expect(errVi.ok).toBe(false);
    if (!errVi.ok) {
      expect(errVi.error).toBe('Dịch qua Gemini thất bại. Vui lòng thử lại.');
    }

    const errOverride = await clientEn.translatePageText({
      requestId: 'loc-override',
      text: '你好',
      locale: 'vi'
    });
    expect(errOverride.ok).toBe(false);
    if (!errOverride.ok) {
      expect(errOverride.error).toBe('Dịch qua Gemini thất bại. Vui lòng thử lại.');
    }
  });
});
