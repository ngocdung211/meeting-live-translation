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


it('uses the existing Google mirror on 429 and lets the primary lookup cool down', async () => {
  const hosts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input);
    hosts.push(url.hostname);
    return url.hostname === 'translate.googleapis.com'
      ? new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
      : Response.json([url.searchParams.get('q') === '學中文' ? 'học tiếng Trung' : 'đọc sách']);
  }));
  await expect(lookupChineseWordMeaning('學中文')).resolves.toEqual({ meaning: 'học tiếng Trung', details: [] });
  await expect(lookupChineseWordMeaning('讀書')).resolves.toEqual({ meaning: 'đọc sách', details: [] });
  expect(hosts).toEqual(['translate.googleapis.com', 'clients5.google.com', 'clients5.google.com']);
});
