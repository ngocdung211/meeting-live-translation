import { expect, test } from '@playwright/test';
import { launchHostedFixture } from './helpers';

test('hosted Translate displays first text before vocabulary and implied meaning arrive', async () => {
  const ext = await launchHostedFixture();
  try {
    const worker = ext.context.serviceWorkers()[0];
    await worker.evaluate(async () => {
      const local = chrome.storage.local;
      const { mbt_settings_v1 } = await local.get('mbt_settings_v1');
      await local.set({
        mbt_settings_v1: {
          ...mbt_settings_v1, uiLocale: 'en', sourceLang: 'zh-TW', targetLang: 'vi',
          pageTranslationMode: 'ai_first', pageTranslationIncludeStudy: true,
          pageHostedConsent: true, pageConsentOrigin: 'https://fixture.workers.dev',
          pageOnlineConsent: false
        }
      });
      const original = globalThis.fetch;
      const requests: string[] = [];
      Object.assign(globalThis, { testStreamRequests: requests });
      globalThis.fetch = async (input, init) => {
        if (String(input).startsWith('chrome-extension:')) return original(input, init);
        requests.push(String(input));
        if (!String(input).startsWith('https://fixture.workers.dev/')) return new Response('', {status:503});
        const payload = JSON.parse(String(init?.body));
        if (!payload.stream || !payload.includeStudy) return new Response('', {status:400});
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            const send = (text: string) => controller.enqueue(new TextEncoder().encode(JSON.stringify(text) + '\n'));
            send('[TRANSLATION]\nCố lên!');
            Object.assign(globalThis, {
              finishTestStream: () => {
                send('\n[VOCAB]\n加油 (jiā yóu): cố lên\n[NUANCE]\nĐộng viên');
                controller.close();
              }
            });
          }
        });
        return new Response(body, {headers:{'Content-Type':'application/x-ndjson','X-Duno-Model':'gemini-3.1-flash-lite'}});
      };
    });
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-translate').click();
    await page.fill('#inp-translate-source', '加油！');
    await page.locator('#btn-translate-local').click();
    await expect(page.locator('#translate-output-text')).toHaveText('Cố lên!');
    await expect(page.locator('#translate-vocab-section')).toBeHidden();
    await expect(page.locator('#translate-nuance-section')).toBeHidden();
    await worker.evaluate(() => (globalThis as typeof globalThis & {finishTestStream: () => void}).finishTestStream());
    await expect(page.locator('#translate-vocab-list')).toContainText('加油');
    await expect(page.locator('#translate-nuance-text')).toHaveText('Động viên');
    expect(await worker.evaluate(() => (globalThis as typeof globalThis & {testStreamRequests: string[]}).testStreamRequests))
      .toEqual(['https://fixture.workers.dev/v1/ai/translate']);
  } finally {
    await ext.close();
  }
});
