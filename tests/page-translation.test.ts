import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  countUnicodeCharacters,
  detectChineseSourceCandidates,
  hashPageTranslationContext,
  PAGE_TRANSLATION_CONTEXT_MAX_CHARS,
  PAGE_TRANSLATION_MAX_CHARS,
  PAGE_TRANSLATION_STUDY_MAX_CHARS,
  parseStructuredAiPageTranslation,
  probeLocalTranslatorAvailability,
  translateWithLocalTranslator,
  validatePageTranslationText,
  watchTranslationStream,
  type ChromeTranslatorApi
} from '../src/shared/page-translation';
import { pickWebLearningPublicSettings, DEFAULT_SETTINGS } from '../src/shared/types';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Page Translation text validation & Unicode limit', () => {
  it('enforces the 5,000 Unicode character limit by code point without silent truncation', () => {
    expect(PAGE_TRANSLATION_MAX_CHARS).toBe(5000);

    // Astral CJK Extension B character (U+20000) is 2 UTF-16 code units but 1 Unicode character
    const astral = '𠀀';
    expect(astral.length).toBe(2);
    expect(countUnicodeCharacters(astral)).toBe(1);

    const exact = astral.repeat(5000);
    expect(exact.length).toBe(10000);
    const valid = validatePageTranslationText(`  ${exact}  `);
    expect(valid).toEqual({
      ok: true,
      text: exact,
      charCount: 5000
    });

    const tooLong = astral.repeat(5001);
    const rejected = validatePageTranslationText(tooLong);
    expect(rejected).toEqual({
      ok: false,
      code: 'TEXT_TOO_LONG',
      charCount: 5001,
      maxChars: 5000
    });

    const empty = validatePageTranslationText('   \n\t  ');
    expect(empty).toEqual({
      ok: false,
      code: 'EMPTY_TEXT',
      charCount: 0,
      maxChars: 5000
    });
  });
});

describe('Local Translator API detection, availability, download & cancellation', () => {
  it('returns unsupported when Chrome Translator API is missing', async () => {
    const probe = await probeLocalTranslatorAvailability(undefined, ['zh-Hant', 'zh'], 'vi');
    expect(probe).toEqual({
      availability: 'unsupported',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    });
  });

  it('checks zh-Hant and zh availability to vi and selects the best supported tag', async () => {
    const candidates = detectChineseSourceCandidates('台灣的半導體產業發展迅速。');
    expect(candidates).toEqual(['zh-Hant', 'zh']);

    const api: ChromeTranslatorApi = {
      availability: vi.fn(async ({ sourceLanguage }) =>
        sourceLanguage === 'zh-Hant' ? 'unavailable' : 'available'
      ),
      create: vi.fn()
    };

    const probe = await probeLocalTranslatorAvailability(api, candidates, 'vi');
    expect(api.availability).toHaveBeenCalledWith({ sourceLanguage: 'zh-Hant', targetLanguage: 'vi' });
    expect(api.availability).toHaveBeenCalledWith({ sourceLanguage: 'zh', targetLanguage: 'vi' });
    expect(probe).toEqual({
      availability: 'available',
      sourceLanguage: 'zh',
      targetLanguage: 'vi'
    });
  });

  it('requires explicit user gesture download when downloadable, reports progress when allowed, and supports abort', async () => {
    const progressEvents: number[] = [];
    const destroy = vi.fn();
    let resolveTranslate!: (val: string) => void;

    const api: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'downloadable'),
      create: vi.fn(async (opts) => {
        const listeners: Array<(e: { loaded: number; total?: number }) => void> = [];
        opts.monitor?.({
          addEventListener: (
            _type: 'downloadprogress',
            cb: (e: { loaded: number; total?: number }) => void
          ) => listeners.push(cb)
        });
        listeners.forEach((cb) => cb({ loaded: 0.4 }));
        listeners.forEach((cb) => cb({ loaded: 1 }));
        return {
          translate: vi.fn(
            () =>
              new Promise<string>((resolve) => {
                resolveTranslate = resolve;
              })
          ),
          destroy
        };
      })
    };

    // Without allowDownload, does not trigger Translator.create()
    const blocked = await translateWithLocalTranslator(api, {
      requestId: 'req-1',
      text: '今天天氣很好',
      allowDownload: false
    });
    expect(api.create).not.toHaveBeenCalled();
    expect(blocked).toMatchObject({
      ok: false,
      requestId: 'req-1',
      code: 'LOCAL_DOWNLOADABLE',
      availability: 'downloadable',
      canDownloadLocal: true,
      canOfferRemoteFallback: true
    });

    // With allowDownload (user gesture), emits progress and translates
    const pendingPromise = translateWithLocalTranslator(api, {
      requestId: 'req-2',
      text: '今天天氣很好',
      targetLanguage: 'vi',
      allowDownload: true,
      onDownloadProgress: (loaded) => progressEvents.push(loaded)
    });
    await vi.waitFor(() => expect(resolveTranslate).toBeTypeOf('function'));
    resolveTranslate('Hôm nay thời tiết rất đẹp');
    const result = await pendingPromise;

    expect(progressEvents).toEqual([0.4, 1]);
    expect(result).toMatchObject({
      ok: true,
      requestId: 'req-2',
      sourceText: '今天天氣很好',
      translatedText: 'Hôm nay thời tiết rất đẹp',
      provider: 'local_translator',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    });

    // Aborting mid-flight cancels cleanly and destroys/ignores late result
    const ac = new AbortController();
    let resolveAborted!: (val: string) => void;
    (api.create as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({
      translate: () =>
        new Promise<string>((resolve) => {
          resolveAborted = resolve;
        }),
      destroy
    }));
    const abortedPromise = translateWithLocalTranslator(api, {
      requestId: 'req-3',
      text: '今天天氣很好',
      allowDownload: true,
      signal: ac.signal
    });
    await vi.waitFor(() => expect(resolveAborted).toBeTypeOf('function'));
    ac.abort();
    resolveAborted('Late stale translation');
    const abortedRes = await abortedPromise;
    expect(abortedRes).toMatchObject({
      ok: false,
      requestId: 'req-3',
      code: 'CANCELLED'
    });
  });

  it('probes arbitrary BCP-47 pairs and resolves script-based auto candidates including en -> zh-TW/zh-CN', async () => {
    const pt = await import('../src/shared/page-translation');
    const resolveSource = (pt as unknown as {
      resolveLocalSourceCandidates: (text: string, pref?: string) => string[];
    }).resolveLocalSourceCandidates;
    const resolveTarget = (pt as unknown as {
      resolveLocalTargetCandidates: (target?: string) => string[];
    }).resolveLocalTargetCandidates;

    expect(resolveSource('Hello world, how are you?', 'auto')).toEqual(['en']);
    expect(resolveSource('Xin chào bạn', 'auto')).toEqual(['vi']);
    expect(resolveSource('こんにちは世界', 'auto')).toEqual(['ja']);
    expect(resolveSource('안녕하세요 세계', 'auto')).toEqual(['ko']);
    expect(resolveSource('สวัสดีครับ', 'auto')).toEqual(['th']);
    expect(resolveSource('这是一个简体中文测试', 'auto')).toEqual(['zh', 'zh-Hans']);
    expect(resolveSource('這是一個繁體中文測試', 'auto')).toEqual(['zh-Hant', 'zh']);
    expect(resolveSource('Hello', 'en-US')).toEqual(['en-US', 'en']);
    expect(resolveSource('anything', 'zh-CN')).toEqual(['zh', 'zh-Hans']);
    expect(resolveTarget('zh-TW')).toEqual(['zh-Hant', 'zh']);
    expect(resolveTarget('zh-CN')).toEqual(['zh-Hans', 'zh']);
    expect(resolveTarget('en')).toEqual(['en']);

    const api: ChromeTranslatorApi = {
      availability: vi.fn(async ({ sourceLanguage, targetLanguage }) =>
        sourceLanguage === 'en' && targetLanguage === 'zh-Hans' ? 'available' : 'unavailable'
      ),
      create: vi.fn(async () => ({
        translate: vi.fn(async () => '你好世界')
      }))
    };

    const probeCn = await probeLocalTranslatorAvailability(api, ['en'], 'zh-CN');
    expect(api.availability).toHaveBeenCalledWith({ sourceLanguage: 'en', targetLanguage: 'zh-Hans' });
    expect(probeCn).toEqual({
      availability: 'available',
      sourceLanguage: 'en',
      targetLanguage: 'zh-Hans'
    });

    const translated = await translateWithLocalTranslator(api, {
      requestId: 'en-zh-cn',
      text: 'Hello world',
      sourceCandidates: resolveSource('Hello world', 'en'),
      targetLanguage: 'zh-CN',
      locale: 'en'
    });
    expect(translated).toMatchObject({
      ok: true,
      sourceLanguage: 'en',
      targetLanguage: 'zh-Hans',
      translatedText: '你好世界'
    });

    expect(pt.formatPageTranslationError('EMPTY_TEXT', 'en')).not.toMatch(/Chinese/i);
    expect(pt.formatPageTranslationError('LOCAL_DOWNLOADABLE', 'en')).not.toMatch(/Chinese–Vietnamese/i);
  });
});

describe('Structured AI Page Translation parser, context hash, stream watcher & settings defaults', () => {
  it('exports study and context char limits and T1 setting defaults with tri-state consent', () => {
    expect(PAGE_TRANSLATION_STUDY_MAX_CHARS).toBe(300);
    expect(PAGE_TRANSLATION_CONTEXT_MAX_CHARS).toBe(1500);
    expect(DEFAULT_SETTINGS.pageTranslationIncludeStudy).toBe(true);
    expect(DEFAULT_SETTINGS.pageTranslationContext).toBe('');

    // Tri-state pageOnlineConsent preserved; pageTranslationContext excluded from public settings
    const unset = pickWebLearningPublicSettings({
      ...DEFAULT_SETTINGS,
      pageOnlineConsent: undefined,
      pageTranslationContext: 'Secret prompt hint'
    });
    expect('pageOnlineConsent' in unset).toBe(false);
    expect(unset.pageOnlineConsent).toBeUndefined();
    expect('pageTranslationContext' in unset).toBe(false);

    const denied = pickWebLearningPublicSettings({ ...DEFAULT_SETTINGS, pageOnlineConsent: false });
    expect(denied.pageOnlineConsent).toBe(false);

    const allowed = pickWebLearningPublicSettings({ ...DEFAULT_SETTINGS, pageOnlineConsent: true });
    expect(allowed.pageOnlineConsent).toBe(true);
  });

  it('parses [TRANSLATION], [VOCAB] (capped at 3, variant formats), and optional [NUANCE]', () => {
    const raw = [
      '[TRANSLATION]',
      'Bạn đổi đùi gà lấy bằng lái à?',
      '[vocab]:',
      '- 雞腿 (jītuǐ): đùi gà',
      '* 駕照（jiàzhào）： bằng lái xe',
      '• 換來 - huànlái - đổi lấy',
      '4. 超過 (chāoguò): mục thứ 4 bị bỏ qua',
      '[NUANCE]',
      'Cách nói mỉa mai của người Đài Loan về kỹ năng lái xe kém.'
    ].join('\n');

    expect(parseStructuredAiPageTranslation(raw)).toEqual({
      translatedText: 'Bạn đổi đùi gà lấy bằng lái à?',
      vocab: [
        { word: '雞腿', pinyin: 'jītuǐ', meaning: 'đùi gà' },
        { word: '駕照', pinyin: 'jiàzhào', meaning: 'bằng lái xe' },
        { word: '換來', pinyin: 'huànlái', meaning: 'đổi lấy' }
      ],
      nuance: 'Cách nói mỉa mai của người Đài Loan về kỹ năng lái xe kém.'
    });
  });

  it('parses [VOCAB] entries without parenthesized readings (phrase: meaning) and ignores incomplete streaming lines', () => {
    const raw = [
      '[TRANSLATION]',
      '這項方案需要權衡利弊。',
      '[VOCAB]',
      '- trade-off: 權衡利弊',
      '* bottleneck： 瓶頸',
      '• fallback (backup plan): 備案',
      '- incomplete:',
      '- partial (read',
      '- fourth item: ignored'
    ].join('\n');

    expect(parseStructuredAiPageTranslation(raw)).toEqual({
      translatedText: '這項方案需要權衡利弊。',
      vocab: [
        { word: 'trade-off', pinyin: '', meaning: '權衡利弊' },
        { word: 'bottleneck', pinyin: '', meaning: '瓶頸' },
        { word: 'fallback', pinyin: 'backup plan', meaning: '備案' }
      ],
      nuance: undefined
    });
  });

  it('treats empty/none/không có/n/a nuance as undefined and handles resilient fallback without [TRANSLATION]', () => {
    for (const marker of ['', 'none', 'None.', 'không có', 'N/A']) {
      const parsed = parseStructuredAiPageTranslation(
        `[TRANSLATION]\nXin chào\n[NUANCE]\n${marker}`
      );
      expect(parsed).toEqual({
        translatedText: 'Xin chào',
        vocab: [],
        nuance: undefined
      });
    }

    const fallback = parseStructuredAiPageTranslation('```\nDịch thẳng không có marker.\n```');
    expect(fallback).toEqual({
      translatedText: 'Dịch thẳng không có marker.',
      vocab: [],
      nuance: undefined
    });
  });

  it('hashes normalized context deterministically and returns empty string for blank context', () => {
    expect(hashPageTranslationContext('')).toBe('');
    expect(hashPageTranslationContext('   \n\t  ')).toBe('');
    const h1 = hashPageTranslationContext('  Dùng   thuật ngữ\nphần cứng  ');
    const h2 = hashPageTranslationContext('Dùng thuật ngữ phần cứng');
    const h3 = hashPageTranslationContext('Ngữ cảnh khác');
    expect(h1).toMatch(/^[0-9a-f]{8}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it('watches PAGE_TRANSLATION_STREAM updates filtered by requestId', () => {
    const listeners = new Set<(msg: unknown) => void>();
    vi.stubGlobal('chrome', {
      runtime: {
        onMessage: {
          addListener: (fn: (msg: unknown) => void) => listeners.add(fn),
          removeListener: (fn: (msg: unknown) => void) => listeners.delete(fn)
        }
      }
    });

    const received: unknown[] = [];
    const stop = watchTranslationStream('req-stream', (chunk) => received.push(chunk));
    for (const fn of listeners) {
      fn({
        type: 'PAGE_TRANSLATION_STREAM',
        requestId: 'other-req',
        translatedText: 'Bỏ qua',
        providerLabel: 'Gemini'
      });
      fn({
        type: 'PAGE_TRANSLATION_STREAM',
        requestId: 'req-stream',
        translatedText: 'Xin chào',
        vocab: [{ word: '你好', pinyin: 'nǐhǎo', meaning: 'xin chào' }],
        providerLabel: 'Gemini · gemini-3.1-flash-lite'
      });
    }
    stop();
    expect(received).toEqual([
      {
        translatedText: 'Xin chào',
        vocab: [{ word: '你好', pinyin: 'nǐhǎo', meaning: 'xin chào' }],
        nuance: undefined,
        providerLabel: 'Gemini · gemini-3.1-flash-lite'
      }
    ]);
    expect(listeners.size).toBe(0);
  });

  it('defaults omitted targetLanguage to en in probeLocalTranslatorAvailability and translateWithLocalTranslator', async () => {
    const api: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: vi.fn(async () => 'Hello'),
        destroy: vi.fn()
      }))
    };

    const probe = await probeLocalTranslatorAvailability(api, ['zh-Hant']);
    expect(api.availability).toHaveBeenCalledWith({
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'en'
    });
    expect(probe.targetLanguage).toBe('en');

    const res = await translateWithLocalTranslator(api, {
      requestId: 'default-en',
      text: '你好'
    });
    expect(res).toMatchObject({ ok: true, targetLanguage: 'en', translatedText: 'Hello' });
  });
});
