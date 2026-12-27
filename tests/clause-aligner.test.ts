// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FloatingSubtitleOverlay } from '../src/content-meet/floating-overlay';
import { alignBilingualClauses, splitIntoClauses } from '../src/shared/clause-aligner';
import { DEFAULT_SETTINGS } from '../src/shared/types';
import {
  explainSegmentWithGemini,
  generateMeetingSummaryWithGemini,
  translateViaGemini
} from '../src/background/gemini';

describe('alignBilingualClauses & Model Fallback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('aligns Chinese and Vietnamese comma clauses from user screenshot into matched vertical columns', () => {
    const zh = '所有人但一定不要弄丟自己，不一定成為太陽，';
    const viText = 'Mọi người không được đánh mất chính mình, không nhất thiết phải trở thành mặt trời,';

    const pairs = alignBilingualClauses(zh, viText);
    expect(pairs).toEqual([
      {
        sourceClause: '所有人但一定不要弄丟自己，',
        translatedClause: 'Mọi người không được đánh mất chính mình,'
      },
      {
        sourceClause: '不一定成為太陽，',
        translatedClause: 'không nhất thiết phải trở thành mặt trời,'
      }
    ]);
  });

  it('aligns multi-sentence and comma-separated clauses while preserving decimals', () => {
    const zh = '謝謝你！吃看看。進度已達95.5%，我們繼續努力。';
    const viText = 'Cảm ơn bạn! Ăn thử xem. Tiến độ đã đạt 95.5%, chúng ta tiếp tục cố gắng.';

    const clauses = splitIntoClauses(viText, 'clause');
    expect(clauses).toHaveLength(4);
    expect(clauses[2]).toBe('Tiến độ đã đạt 95.5%,');

    const pairs = alignBilingualClauses(zh, viText);
    expect(pairs).toEqual([
      { sourceClause: '謝謝你！', translatedClause: 'Cảm ơn bạn!' },
      { sourceClause: '吃看看。', translatedClause: 'Ăn thử xem.' },
      { sourceClause: '進度已達95.5%，', translatedClause: 'Tiến độ đã đạt 95.5%,' },
      { sourceClause: '我們繼續努力。', translatedClause: 'chúng ta tiếp tục cố gắng.' }
    ]);
  });

  it('gracefully merges proportionally when comma counts differ between languages', () => {
    const zh = '今天天氣很好，微風徐徐，非常適合散步。';
    const viText = 'Hôm nay trời rất đẹp, rất thích hợp để đi dạo.';

    const pairs = alignBilingualClauses(zh, viText);
    expect(pairs).toHaveLength(2);
    expect(pairs.map((p) => p.sourceClause).join('')).toBe(zh);
    expect(pairs[1].translatedClause).toBe('rất thích hợp để đi dạo.');
  });

  it('automatically falls back from Gemma 4 31B to Gemini 3.1 Flash Lite on 429 rate limit', async () => {
    const calledUrls: string[] = [];
    const calledBodies: Record<string, unknown>[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const urlStr = String(url);
        calledUrls.push(urlStr);
        if (init?.body) {
          calledBodies.push(JSON.parse(String(init.body)));
        }

        if (urlStr.includes('gemma-4-31b-it')) {
          return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), {
            status: 429
          });
        }

        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: '{"translation": "Cuộc họp bắt đầu."}' }]
                }
              }
            ]
          }),
          { status: 200 }
        );
      })
    );

    const res = await translateViaGemini('會議開始。', 'Host', [], {
      ...DEFAULT_SETTINGS,
      geminiApiKey: 'test-key',
      translationMode: 'gemini_only',
      liveModel: 'gemma-4-31b-it',
      fallbackLiveModel: 'gemini-3.1-flash-lite',
      showPinyin: false
    });

    expect(res.translatedText).toBe('Cuộc họp bắt đầu.');
    expect(calledUrls.some((u) => u.includes('gemma-4-31b-it'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('gemini-3.1-flash-lite'))).toBe(true);
    // Verify Gemma request omitted systemInstruction to avoid 400 error on Gemma endpoints
    expect(calledBodies[0].systemInstruction).toBeUndefined();
  });

  it('renders stable stacked layout and surgically updates only translation without rebuilding Chinese DOM', () => {
    const overlay = new FloatingSubtitleOverlay(DEFAULT_SETTINGS);
    overlay.setSegments([
      {
        id: 'seg-1',
        meetingCode: 'abc-defg-hij',
        speaker: 'Host',
        sourceText: '所有人但一定不要弄丟自己，不一定成為太陽，',
        translatedText: 'Mọi người không được đánh mất mình,',
        isFinal: false,
        status: 'draft',
        timestamp: Date.now()
      }
    ]);

    const host = document.getElementById('mbt-overlay-host');
    const itemBefore = host?.shadowRoot?.querySelector<HTMLElement>('.mbt-item[data-seg-id="seg-1"]');
    const zhLineBefore = itemBefore?.querySelector('.mbt-zh-line');
    expect(zhLineBefore).not.toBeNull();
    // Ensure clause-column wrapper is gone in favor of rock-solid segment stacking
    expect(itemBefore?.querySelector('.mbt-clause-col')).toBeNull();

    // Update ONLY the translation (e.g. Gemma 4 31B refined result arrives with different commas/length)
    overlay.upsertSegment({
      id: 'seg-1',
      meetingCode: 'abc-defg-hij',
      speaker: 'Host',
      sourceText: '所有人但一定不要弄丟自己，不一定成為太陽，',
      translatedText:
        'Mọi người nhất định đừng đánh mất chính mình; không cần thiết phải trở thành mặt trời.',
      isFinal: true,
      status: 'done',
      timestamp: Date.now()
    });

    const itemAfter = host?.shadowRoot?.querySelector<HTMLElement>('.mbt-item[data-seg-id="seg-1"]');
    const zhLineAfter = itemAfter?.querySelector('.mbt-zh-line');

    // Exact same DOM node preserved — zero reflow or re-grouping of Chinese words!
    expect(itemAfter).toBe(itemBefore);
    expect(zhLineAfter).toBe(zhLineBefore);
    expect(itemAfter?.querySelector('.mbt-vi')?.textContent).toContain(
      'Mọi người nhất định đừng đánh mất chính mình;'
    );
  });

  it('uses generic meeting wording, enforces zh-TW vs zh-CN terminology, and omits pinyin for non-Chinese source', async () => {
    const prompts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          systemInstruction?: { parts: Array<{ text: string }> };
          contents?: Array<{ parts: Array<{ text: string }> }>;
        };
        const sys = body.systemInstruction?.parts.map((p) => p.text).join('\n') ?? '';
        const usr = body.contents?.flatMap((c) => c.parts.map((p) => p.text)).join('\n') ?? '';
        prompts.push(`${sys}\n${usr}`);
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: '{"translation": "軟體資訊", "pinyin": "ruan jian"}' }]
                }
              }
            ]
          }),
          { status: 200 }
        );
      })
    );

    const tw = await translateViaGemini('Check the software info.', 'Host', [], {
      ...DEFAULT_SETTINGS,
      uiLocale: 'en',
      sourceLang: 'en',
      targetLang: 'zh-TW',
      geminiApiKey: 'key-t5-tw',
      liveModel: 'gemini-3.1-flash-lite',
      fallbackLiveModel: 'none',
      showPinyin: true
    });

    expect(tw.pinyin).toBeUndefined();
    expect(prompts[0]).not.toContain('Google Meet');
    expect(prompts[0]).toContain('Traditional Chinese');
    expect(prompts[0]).toMatch(/Taiwan/i);
    expect(prompts[0]).not.toContain('"pinyin"');

    await translateViaGemini('Check the software info.', 'Host', [], {
      ...DEFAULT_SETTINGS,
      uiLocale: 'en',
      sourceLang: 'en',
      targetLang: 'zh-CN',
      geminiApiKey: 'key-t5-cn',
      liveModel: 'gemini-3.1-flash-lite',
      fallbackLiveModel: 'none',
      showPinyin: true
    });

    expect(prompts[1]).not.toContain('Google Meet');
    expect(prompts[1]).toContain('Simplified Chinese');
    expect(prompts[1]).toMatch(/Mainland/i);
  });

  it('localizes summary errors in uiLocale and writes AI summary & segment explanations in targetLang', async () => {
    await expect(
      generateMeetingSummaryWithGemini([], 'room-1', {
        ...DEFAULT_SETTINGS,
        uiLocale: 'en',
        geminiApiKey: ''
      })
    ).rejects.toThrow(/API Key/i);
    await expect(
      generateMeetingSummaryWithGemini([], 'room-1', {
        ...DEFAULT_SETTINGS,
        uiLocale: 'en',
        geminiApiKey: ''
      })
    ).rejects.not.toThrow(/Vui lòng/);

    await expect(
      generateMeetingSummaryWithGemini([], 'room-1', {
        ...DEFAULT_SETTINGS,
        uiLocale: 'en',
        geminiApiKey: 'key-t5-empty'
      })
    ).rejects.toThrow(/No captions/i);

    await expect(
      generateMeetingSummaryWithGemini([], 'room-1', {
        ...DEFAULT_SETTINGS,
        uiLocale: 'vi',
        geminiApiKey: ''
      })
    ).rejects.toThrow(/Vui lòng nhập API Key/);

    const prompts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        if (String(url).includes('translate.googleapis.com')) {
          return new Response(JSON.stringify([[['測試翻譯', 'Test translation']]]), { status: 200 });
        }
        const body = JSON.parse(String(init?.body)) as {
          systemInstruction?: { parts: Array<{ text: string }> };
          contents?: Array<{ parts: Array<{ text: string }> }>;
        };
        const sys = body.systemInstruction?.parts.map((p) => p.text).join('\n') ?? '';
        const usr = body.contents?.flatMap((c) => c.parts.map((p) => p.text)).join('\n') ?? '';
        prompts.push(`${sys}\n${usr}`);
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK summary' }] } }] }),
          { status: 200 }
        );
      })
    );

    await generateMeetingSummaryWithGemini(
      [
        {
          id: 's1',
          meetingCode: 'teams-1',
          speaker: 'Alice',
          sourceText: 'We will ship the software update tomorrow.',
          translatedText: '我們明天發布軟體更新。',
          isFinal: true,
          status: 'done',
          timestamp: Date.UTC(2026, 11, 27, 9, 0, 0)
        }
      ],
      'teams-1',
      {
        ...DEFAULT_SETTINGS,
        uiLocale: 'en',
        sourceLang: 'en',
        targetLang: 'zh-TW',
        geminiApiKey: 'key-t5-sum',
        liveModel: 'gemini-3.1-flash-lite'
      }
    );

    expect(prompts[0]).not.toContain('Google Meet');
    expect(prompts[0]).toContain('Traditional Chinese');
    expect(prompts[0]).toMatch(/Taiwan/i);

    await explainSegmentWithGemini('We ship tomorrow.', 'Context line', {
      ...DEFAULT_SETTINGS,
      uiLocale: 'en',
      sourceLang: 'en',
      targetLang: 'zh-CN',
      translationMode: 'hybrid',
      geminiApiKey: 'key-t5-exp',
      liveModel: 'gemini-3.1-flash-lite',
      fallbackLiveModel: 'none'
    });

    expect(prompts[1]).toContain('Simplified Chinese');
    expect(prompts[1]).toMatch(/Mainland/i);

    const enFallback = await explainSegmentWithGemini('We ship tomorrow.', '', {
      ...DEFAULT_SETTINGS,
      uiLocale: 'en',
      sourceLang: 'en',
      targetLang: 'zh-TW',
      translationMode: 'google_free',
      geminiApiKey: ''
    });
    expect(enFallback).toContain('Original: We ship tomorrow.');
    expect(enFallback).toContain('Translation: 測試翻譯');
    expect(enFallback).not.toContain('Câu gốc');

    const viFallback = await explainSegmentWithGemini('We ship tomorrow.', '', {
      ...DEFAULT_SETTINGS,
      uiLocale: 'vi',
      sourceLang: 'en',
      targetLang: 'zh-TW',
      translationMode: 'google_free',
      geminiApiKey: ''
    });
    expect(viFallback).toContain('Câu gốc: We ship tomorrow.');
    expect(viFallback).toContain('Bản dịch: 測試翻譯');
  });
});
