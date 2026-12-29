// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { translateViaGoogleFast } from '../src/background/gemini';
import { getSettings, saveSettings, saveStoredSession, getStoredSession } from '../src/shared/storage';
import { MeetingSession } from '../src/shared/types';

describe('Mobile Classroom PWA & Universal Storage', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const memStorage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      key: (idx: number) => Array.from(store.keys())[idx] ?? null
    };
    Object.defineProperty(window, 'localStorage', { value: memStorage, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: memStorage, configurable: true });
  });

  it('persists settings and sessions to browser localStorage when chrome.storage is unavailable', async () => {
    const initial = await getSettings();
    expect(initial.sourceLang).toBe('zh-TW');
    expect(initial.targetLang).toBe('en');

    const updated = await saveSettings({ targetLang: 'vi', zhFontSize: 22 });
    expect(updated.targetLang).toBe('vi');
    expect(updated.zhFontSize).toBe(22);

    const reloaded = await getSettings();
    expect(reloaded.targetLang).toBe('vi');
    expect(reloaded.zhFontSize).toBe(22);

    const session: MeetingSession = {
      id: 'class-1',
      meetingCode: 'classroom',
      title: '2026-12-01 16:00 #1',
      startedAt: Date.now(),
      updatedAt: Date.now(),
      segments: []
    };
    await saveStoredSession(session);
    const loaded = await getStoredSession();
    expect(loaded?.id).toBe('class-1');
    expect(loaded?.title).toBe('2026-12-01 16:00 #1');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('automatically falls back to clients5.google.com when primary Google Translate returns 503', async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes('translate.googleapis.com')) {
        return new Response('Service unavailable', { status: 503 });
      }
      if (input.includes('clients5.google.com')) {
        return Response.json(['Xin chào bạn']);
      }
      return new Response('Not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await translateViaGoogleFast('你好朋友', 'vi', false, 'zh-TW');
    expect(res.translatedText).toBe('Xin chào bạn');
    expect(res.engine).toBe('google_fast');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('contains required iOS PWA meta tags, manifest, and classroom controls in mobile/index.html', () => {
    const html = fs.readFileSync(
      path.resolve(__dirname, '../src/mobile/index.html'),
      'utf8'
    );
    expect(html).toContain('apple-mobile-web-app-capable');
    expect(html).toContain('apple-touch-icon');
    expect(html).toContain('manifest.webmanifest');
    expect(html).toContain('id="btn-listen"');
    expect(html).toContain('id="btn-open-nb"');
    expect(html).toContain('id="sel-stt-mode"');
    expect(html).toContain('id="chk-show-sentence-trans"');
    expect(html).toContain('id="chk-show-inline-gloss"');
    expect(html).toContain('id="sel-hsk-gloss-hide"');
    expect(html).toContain('id="rng-gloss-font-size"');
    expect(html).not.toContain('value="gemini_only"');
    expect(html).toContain('id="chk-raw-mic"');
    expect(html).toContain('id="mic-settings-debug"');
  });

  it('batches and caches inline glosses in web mode without chrome.runtime', async () => {
    const { InlineGlossClient } = await import('../src/shared/inline-gloss');
    const fetcher = vi.fn(async () => ({
      '討論|tǎo lùn': 'Thảo luận',
      '呼吸|hū xī': 'hô hấp'
    }));
    const client = new InlineGlossClient(fetcher);
    const resolved: string[] = [];

    client.request('討論', 'tǎo lùn', 'vi', (g) => resolved.push(g));
    client.request('呼吸', 'hū xī', 'vi', (g) => resolved.push(g));
    client.request('討論', 'tǎo lùn', 'vi', (g) => resolved.push(g));

    await Promise.resolve();
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      [
        { word: '討論', pinyin: 'tǎo lùn' },
        { word: '呼吸', pinyin: 'hū xī' }
      ],
      'vi'
    );
    expect(resolved).toEqual(['Thảo luận', 'Thảo luận', 'hô hấp']);
    expect(client.getCached('呼吸', 'hū xī', 'vi')).toBe('hô hấp');
  });
});
