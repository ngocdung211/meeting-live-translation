// Run after building. Pass a separate earlier dist directory to compare profiles.
import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const output = 'docs/qa/personas';
mkdirSync(output, { recursive: true });
for (const [phase, dir] of [
  ['before', process.argv[2]],
  ['after', 'dist']
]) {
  if (!dir) continue;
  const ext = resolve(dir);
  const entry = JSON.parse(readFileSync(resolve(ext, 'manifest.json'))).side_panel.default_path;
  for (const locale of ['en-US', 'vi-VN', 'zh-TW']) {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      locale,
      viewport: { width: 340, height: 720 },
      args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext, '--lang=' + locale]
    });
    try {
      await context.route(/^https?:/, (route) => route.abort());
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(new URL(entry, worker.url()).href);
      await page.locator('#btn-try-sample').waitFor();
      const capture = (name) =>
        page.screenshot({ path: `${output}/${phase}-${locale}-${name}.png` });
      await capture('start');
      let steps = 0;
      const click = async (id) => {
        await page.locator('#' + id).click();
        steps++;
      };
      const start = performance.now();
      if (locale === 'en-US') {
        if (await page.locator('#quick-word').isVisible()) await click('quick-word');
        else {
          await click('top-tab-dictionary');
          await page.fill('#inp-dict-search', '潛力');
          steps++;
          await click('btn-dict-search');
        }
        await page
          .locator('#dict-details-container')
          .getByText(/qián lì/)
          .first()
          .waitFor();
      } else if (locale === 'vi-VN') {
        await click('btn-try-sample');
        await page.locator('.seg-card').first().waitFor();
      } else {
        await click('top-tab-translate');
        await page.fill('#inp-translate-source', '今天的天氣很好。');
        steps++;
        await click('btn-translate-local');
        await page
          .locator(
            '#translate-error-box:visible,#translate-download-prompt:visible,#translate-result-card:visible,#translate-remote-prompt:visible'
          )
          .first()
          .waitFor();
      }
      console.log(
        phase,
        locale,
        steps,
        Math.round(performance.now() - start),
        await page.evaluate(() => [
          document.documentElement.scrollWidth,
          document.querySelector(
            '#top-panel-translate:not([hidden]) :is(.translate-prompt,.status-note,.translate-result-card):not(.hidden)'
          )?.id
        ])
      );
      await capture('task');
      await click('top-tab-settings');
      await page.locator('#sel-page-translation-mode').waitFor();
    } finally {
      await context.close();
    }
  }
}
