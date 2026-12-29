// Opt-in real Chrome component download. Use disposable profiles and synthetic text only.
import { chromium } from '@playwright/test';
import path from 'node:path';

const dist = path.resolve('dist');
const sample = '今天的天氣很好。';
// Compare the same pair with and without the extension in the same browser build.
for (const [channel, sourceLanguage, panel] of [
  ['chromium', 'zh-Hant', true],
  ['chromium', 'zh-Hant', false],
  ['chrome', 'zh-Hant', false],
  ['chrome', 'zh', false]
]) {
  const context = await chromium.launchPersistentContext('', {
    channel, headless: true, locale: 'en-US',
    ignoreDefaultArgs: ['--disable-component-update', '--disable-background-networking'],
    args: panel ? [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`] : []
  });
  try {
    let external = 0;
    await context.route(/^https?:/, route => {
      if (route.request().url() === 'http://127.0.0.1/') {
        return route.fulfill({ contentType: 'text/html', body: '<button>Translate</button>' });
      }
      external++;
      return route.abort();
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      if (!globalThis.Translator) return;
      const create = Translator.create.bind(Translator);
      Translator.create = async options => {
        window.pair = [options.sourceLanguage, options.targetLanguage];
        try {
          return await create(options);
        } catch (error) {
          window.failure = error.name;
          throw error;
        }
      };
    });
    if (panel) {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      await page.goto(new URL('sidepanel.html', worker.url()).href);
      await page.click('#top-tab-translate');
      await page.fill('#inp-translate-source', sample);
      await page.click('#btn-translate-local');
      await page.locator('#btn-translate-download:visible, #translate-result-card:visible, #translate-error-box:visible').first().waitFor();
    } else {
      // Native API control on a synthetic loopback document, without the extension.
      await page.goto('http://127.0.0.1/');
      await page.evaluate(({ text, sourceLanguage }) => {
        document.querySelector('button').onclick = async () => {
          try {
            const api = await Translator.create({ sourceLanguage, targetLanguage: 'en' });
            window.output = await api.translate(text);
            api.destroy();
          } catch (error) {
            window.failure = error.name;
          }
        };
      }, { text: sample, sourceLanguage });
    }
    const availability = await page.evaluate(sourceLanguage => globalThis.Translator?.availability({
      sourceLanguage, targetLanguage: 'en'
    }), sourceLanguage);
    const start = Date.now();
    const trigger = page.locator(panel ? '#btn-translate-download' : 'button');
    if (await trigger.isVisible()) await trigger.click();
    const outcome = await page.waitForFunction(() => {
      const result = window.output || document.querySelector('#translate-output-text')?.textContent;
      if (result) return /weather|sunny|nice|fine/i.test(result) ? 'English weather wording' : 'other output';
      if (document.querySelector('#translate-error-box:not(.hidden)') || window.failure) {
        return window.failure || 'panel error';
      }
    }, null, { timeout: 120000 }).then(handle => handle.jsonValue()).catch(error => {
      if (error.name !== 'TimeoutError') throw error;
      return 'timeout';
    });
    console.log({ channel, version: context.browser().version(), panel, availability,
      pair: await page.evaluate(() => window.pair), outcome, ms: Date.now() - start, external });
  } finally {
    await context.close();
  }
}
