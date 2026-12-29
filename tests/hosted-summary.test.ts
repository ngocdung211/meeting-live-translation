import { afterEach, expect, it, vi } from 'vitest';
import { generateSummaryViaHostedAi } from '../src/background/hosted-ai';

const settings = {
  hostedAiBaseUrl: 'https://fixture.workers.dev',
  targetLang: 'en',
  liveModel: 'legacy'
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it('labels long summaries as partial and sends one bounded sample covering start, middle and end', async () => {
  const segments = Array.from({ length: 601 }, (_, i) => ({
    sourceText: 'Class ' + i + ': 今天我們一起討論人工智慧的發展以及未來的工作機會。',
    translatedText: 'Machine translation',
    speaker: 'Speaker label'
  }));
  const remote = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      ok: true,
      translatedText: 'Three topics.'
    })
  );
  vi.stubGlobal('fetch', remote);
  const result = await generateSummaryViaHostedAi(segments, settings);
  expect(remote).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(String(remote.mock.calls[0][1].body));
  expect(payload).toMatchObject({ operation: 'meeting_summary', model: 'gemini-3.1-flash-lite' });
  expect(Array.from(payload.text).length).toBeLessThanOrEqual(5000);
  for (const i of [0, 300, 600]) expect(payload.text).toContain('Class ' + i + ':');
  expect(payload.text).not.toContain('Machine translation');
  expect(payload.text).not.toContain('Speaker label');
  expect(result).toMatch(/excerpts/i);
  expect(result).toContain('Three topics.');
});

it('never sends a summary after cancellation', async () => {
  const remote = vi.fn();
  vi.stubGlobal('fetch', remote);
  await expect(
    generateSummaryViaHostedAi([{ sourceText: 'Sample' }], settings, AbortSignal.abort())
  ).rejects.toThrow();
  expect(remote).not.toHaveBeenCalled();
});
