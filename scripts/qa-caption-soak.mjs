import { launchExtensionContext } from '../e2e/helpers.ts';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const ext = await launchExtensionContext();
try {
  const { context } = ext;
  const page = await context.newPage();
  const url = 'https://meet.google.com/abc-defg-hij';
  await page.route(url, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<div role="region" aria-label="Captions"></div>' })
  );
  await context.serviceWorkers()[0].evaluate(async () => {
    const { mbt_settings_v1: s } = await chrome.storage.local.get('mbt_settings_v1');
    await chrome.storage.local.set({ mbt_settings_v1: { ...s, captionOnlineConsent: true } });
  });
  await context.serviceWorkers()[0].evaluate(() => {
    globalThis.fetch = async () => Response.json([[['Bản dịch thử nghiệm.']]]);
  });
  await page.goto(url);
  const [pip] = await Promise.all([
    context.waitForEvent('page', { timeout: 6000 }),
    page
      .locator('.mbt-strip-btn')
      .filter({ hasText: /Tách cửa sổ|Pop out/ })
      .click({ force: true, timeout: 5000 })
  ]);
  const cdp = await context.browser().newBrowserCDPSession();
  const init = performance.now();
  const sentence = '今天我們一起討論人工智慧的發展以及未來的工作機會。';
  const expected = [],
    lag = [];
  const items = pip.locator('.mbt-item');
  let misses = 0;
  for (let i = 0; i < 600; i++) {
    await delay(Math.max(0, init + i * 3000 - performance.now()));
    const source = String(i + 1) + sentence;
    expected.push(source);
    const t = performance.now();
    await page.evaluate((source) => {
      const block = document.createElement('div');
      block.textContent = source;
      document.querySelector('[role=region]').append(block);
    }, source);
    try {
      await pip
        .locator('[data-source-text="' + source + '"]')
        .waitFor({ state: 'attached', timeout: 2700 });
      lag.push(performance.now() - t);
    } catch {
      misses++;
    }
    if (i % 20 === 0 || i === 599) {
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
      let rss = 0,
        cpu = 0;
      for (const p of processInfo) {
        cpu += p.cpuTime;
        try {
          rss += Number(
            readFileSync('/proc/' + p.id + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1]
          );
        } catch {}
      }
      const data = await items.evaluateAll((rows) => rows.map((row) => row.dataset.sourceText));
      console.log(
        JSON.stringify({
          t: (performance.now() - init) / 1000,
          i,
          misses,
          cpu,
          rss: rss / 1024,
          count: data.length,
          ordered: data.every((v, j) => v === expected[expected.length - data.length + j]),
          dupes: data.length - new Set(data).size,
          translated: (await pip.locator('.mbt-pip-root').innerText()).includes(
            'Bản dịch thử nghiệm.'
          )
        })
      );
    }
  }
  await delay(Math.max(0, init + 1800000 - performance.now()));
  await pip.close();
  await page.locator('.mbt-box .mbt-item').first().waitFor({ state: 'attached' });
  const restored = await page
    .locator('.mbt-box .mbt-item')
    .evaluateAll((rows) => rows.map((row) => row.dataset.sourceText));
  lag.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      elapsed: (performance.now() - init) / 1000,
      restored: restored.length,
      ordered: restored.every((v, j) => v === expected[expected.length - restored.length + j]),
      p50: lag[Math.ceil(lag.length * 0.5) - 1],
      p95: lag[Math.ceil(lag.length * 0.95) - 1],
      max: lag.at(-1),
      misses
    })
  );
} finally {
  await ext.close();
}
