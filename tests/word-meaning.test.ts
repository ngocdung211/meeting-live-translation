import { afterEach, expect, it, vi } from 'vitest';
import { lookupChineseWordMeaning, translateViaGoogleFast } from '../src/background/gemini';

afterEach(() => vi.unstubAllGlobals());

it('queries only the requested phrase in Vietnamese, supplies a timeout signal and caches the result', async () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json([[['học tiếng Trung']], [['verb', ['học', 'tìm hiểu']]]])
  );
  vi.stubGlobal('fetch', fetchMock);
  const expected = { meaning: 'học tiếng Trung', details: ['verb: học, tìm hiểu'] };
  expect(await lookupChineseWordMeaning('學習中文')).toEqual(expected);
  expect(await lookupChineseWordMeaning('學習中文')).toEqual(expected);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [[input, init]] = fetchMock.mock.calls;
  expect(new URL(input).searchParams.get('q')).toBe('學習中文');
  expect(new URL(input).searchParams.get('tl')).toBe('vi');
  expect(init.signal).toBeInstanceOf(AbortSignal);
});

it('rejects missing definitions without caching them as successes', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json([[['môi trường']]]));
  vi.stubGlobal('fetch', fetchMock);
  await expect(lookupChineseWordMeaning('環境')).rejects.toThrow();
  await expect(lookupChineseWordMeaning('環境')).resolves.toEqual({ meaning: 'môi trường', details: [] });
});


it('respects Retry-After across lookups and captions before resuming the primary service', async () => {
  vi.useFakeTimers();
  try {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
      .mockResolvedValueOnce(Response.json([[['đọc sách']]]));
    vi.stubGlobal('fetch', fetchMock);
    await expect(lookupChineseWordMeaning('學中文')).rejects.toMatchObject({ status: 429 });
    vi.advanceTimersByTime(59999);
    await expect(translateViaGoogleFast('晴天', 'vi')).rejects.toMatchObject({ status: 429 });
    await expect(lookupChineseWordMeaning('讀書')).rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await expect(lookupChineseWordMeaning('讀書')).resolves.toMatchObject({ meaning: 'đọc sách' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ credentials: 'omit', redirect: 'error' });
  } finally {
    vi.useRealTimers();
  }
});
