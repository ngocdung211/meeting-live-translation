// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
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
    expect(initial.targetLang).toBe('vi');

    const updated = await saveSettings({ targetLang: 'en', zhFontSize: 22 });
    expect(updated.targetLang).toBe('en');
    expect(updated.zhFontSize).toBe(22);

    const reloaded = await getSettings();
    expect(reloaded.targetLang).toBe('en');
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
  });
});
