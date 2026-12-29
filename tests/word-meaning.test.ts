import { afterEach, expect, it, vi } from 'vitest';
import { lookupChineseWordMeaning } from '../src/background/gemini';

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
  // Isolate the simulated deadline from tests running on the real clock.
  vi.resetModules();
  const { lookupChineseWordMeaning, translateViaGoogleFast } = await import('../src/background/gemini');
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

it('does not send a stale lookup or cache a late response after revocation', async () => {
  const controller = new AbortController();
  const fetchMock = vi.fn()
    .mockImplementationOnce(async () => {
      controller.abort();
      return Response.json([[['late result']]]);
    })
    .mockResolvedValueOnce(Response.json([[['fresh result']]]));
  vi.stubGlobal('fetch', fetchMock);
  await expect(lookupChineseWordMeaning('測試詞', 'en', controller.signal))
    .rejects.toMatchObject({ name: 'AbortError' });
  await expect(lookupChineseWordMeaning('測試詞', 'en', controller.signal))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await expect(lookupChineseWordMeaning('測試詞', 'en')).resolves.toMatchObject({ meaning: 'fresh result' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
