import { describe, expect, it, vi } from 'vitest';
import { createLocalTranslatorHost } from '../src/shared/local-translator-host';
import type { ChromeTranslatorApi } from '../src/shared/page-translation';

describe('LocalTranslatorHost', () => {
  it('probes availability and falls back to unsupported when API throws or is absent', async () => {
    const missing = createLocalTranslatorHost({ getApi: () => undefined });
    await expect(missing.probe('zh-TW', 'vi')).resolves.toEqual({
      availability: 'unsupported',
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'vi'
    });

    const throwingApi: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn()
    };
    const throwingHost = createLocalTranslatorHost({
      getApi: () => {
        throw new Error('blocked');
      }
    });
    await expect(throwingHost.probe('zh-CN', 'vi')).resolves.toEqual({
      availability: 'unsupported',
      sourceLanguage: 'zh',
      targetLanguage: 'vi'
    });
    expect(throwingApi.create).not.toHaveBeenCalled();

    const availableApi: ChromeTranslatorApi = {
      availability: vi.fn(async ({ sourceLanguage }) =>
        sourceLanguage === 'zh-Hant' ? 'unavailable' : 'available'
      ),
      create: vi.fn()
    };
    const host = createLocalTranslatorHost({ getApi: () => availableApi });
    await expect(host.probe('zh-TW', 'vi')).resolves.toEqual({
      availability: 'available',
      sourceLanguage: 'zh',
      targetLanguage: 'vi'
    });
  });

  it('aborts in-flight translations and ignores stale completions on cancel', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveTranslate!: (value: string) => void;
    const destroy = vi.fn();
    const api: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async (opts) => {
        capturedSignal = opts.signal;
        return {
          translate: () =>
            new Promise<string>((resolve) => {
              resolveTranslate = resolve;
            }),
          destroy
        };
      })
    };

    const host = createLocalTranslatorHost({ getApi: () => api });
    const pending = host.translate({
      requestId: 'req-1',
      text: '你好世界',
      targetLanguage: 'vi',
      locale: 'en'
    });

    await vi.waitFor(() => expect(capturedSignal).toBeDefined());
    expect(capturedSignal?.aborted).toBe(false);

    host.cancel('req-1');
    expect(capturedSignal?.aborted).toBe(true);
    expect(host.isCancelled('req-1')).toBe(true);

    resolveTranslate('Xin chào thế giới');
    await expect(pending).resolves.toMatchObject({
      ok: false,
      requestId: 'req-1',
      code: 'CANCELLED'
    });
    expect(destroy).toHaveBeenCalled();
  });

  it('tracks bounded cancellation history and rejects pre-cancelled requests without calling Translator', async () => {
    const api: ChromeTranslatorApi = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn()
    };
    const host = createLocalTranslatorHost({ getApi: () => api, maxCancelledHistory: 2 });

    host.cancel('c-1');
    host.cancel('c-2');
    host.cancel('c-3');

    expect(host.isCancelled('c-1')).toBe(false);
    expect(host.isCancelled('c-2')).toBe(true);
    expect(host.isCancelled('c-3')).toBe(true);

    const res = await host.translate({
      requestId: 'c-2',
      text: '台灣',
      targetLanguage: 'vi',
      locale: 'vi'
    });
    expect(res).toMatchObject({
      ok: false,
      requestId: 'c-2',
      code: 'CANCELLED'
    });
    expect(api.availability).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('forwards allowDownload and progress callbacks for in-gesture download triggers', async () => {
    const progress: number[] = [];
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
        listeners.forEach((cb) => cb({ loaded: 0.5, total: 1 }));
        return {
          translate: vi.fn(async () => 'Xin chào'),
          destroy: vi.fn()
        };
      })
    };

    const host = createLocalTranslatorHost({ getApi: () => api });

    const blocked = await host.translate({
      requestId: 'dl-0',
      text: '你好',
      allowDownload: false
    });
    expect(blocked).toMatchObject({ ok: false, code: 'LOCAL_DOWNLOADABLE' });
    expect(api.create).not.toHaveBeenCalled();

    const allowed = await host.translate({
      requestId: 'dl-1',
      text: '你好',
      allowDownload: true,
      onDownloadProgress: (loaded) => progress.push(loaded)
    });
    expect(progress).toEqual([0.5]);
    expect(allowed).toMatchObject({
      ok: true,
      requestId: 'dl-1',
      provider: 'local_translator',
      translatedText: 'Xin chào'
    });
  });

  it('returns LOCAL_UNAVAILABLE instead of throwing on unexpected API getter failures', async () => {
    const host = createLocalTranslatorHost({
      getApi: () => {
        throw new Error('boom');
      }
    });
    await expect(
      host.translate({ requestId: 'err-1', text: '你好', locale: 'en' })
    ).resolves.toMatchObject({
      ok: false,
      requestId: 'err-1',
      code: 'LOCAL_UNAVAILABLE',
      canOfferRemoteFallback: true
    });
  });

  it('probes and translates en -> zh-TW/zh-CN and formats errors in the requested locale', async () => {
    const api: ChromeTranslatorApi = {
      availability: vi.fn(async ({ sourceLanguage, targetLanguage }) =>
        sourceLanguage === 'en' && targetLanguage === 'zh-Hant' ? 'available' : 'unavailable'
      ),
      create: vi.fn(async () => ({
        translate: vi.fn(async () => '你好世界')
      }))
    };

    const host = createLocalTranslatorHost({ getApi: () => api });
    await expect(host.probe('en', 'zh-TW')).resolves.toEqual({
      availability: 'available',
      sourceLanguage: 'en',
      targetLanguage: 'zh-Hant'
    });

    await expect(
      host.translate({
        requestId: 'en-auto',
        text: 'Hello world',
        sourceLanguage: 'auto',
        targetLanguage: 'zh-TW',
        locale: 'en'
      })
    ).resolves.toMatchObject({
      ok: true,
      sourceLanguage: 'en',
      targetLanguage: 'zh-Hant',
      translatedText: '你好世界',
      providerLabel: 'Local Translator (On-device)'
    });

    const missing = createLocalTranslatorHost({ getApi: () => undefined });
    const errEn = await missing.translate({
      requestId: 'err-en',
      text: 'Hello',
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      locale: 'en'
    });
    expect(errEn).toMatchObject({
      ok: false,
      code: 'LOCAL_UNAVAILABLE',
      sourceLanguage: 'en',
      targetLanguage: 'zh-Hans'
    });
    if (!errEn.ok) {
      expect(errEn.error).toContain('unavailable');
    }
  });
});
