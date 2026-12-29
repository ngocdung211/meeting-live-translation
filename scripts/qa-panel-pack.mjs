// Optional real component download in a disposable Chromium profile.
import { chromium, expect } from '@playwright/test';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

const dist = path.resolve('dist');
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', locale: 'en-US', headless: true,
  ignoreDefaultArgs: ['--disable-component-update', '--disable-background-networking'],
  args: ['--enable-unsafe-extension-debugging', '--disable-extensions-except=' + dist,
    '--load-extension=' + dist]
});

try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  const page = context.pages()[0];
  await page.route('http://127.0.0.1/', route =>
    route.fulfill({ contentType: 'text/html', body: '<p>晴天。</p>' }));
  await page.goto('http://127.0.0.1/');
  await expect.poll(() => worker.evaluate(async () =>
    (await chrome.sidePanel.getPanelBehavior()).openPanelOnActionClick)).toBe(true);
  const browser = await context.browser().newBrowserCDPSession();
  const targets = async type => (await browser.send('Target.getTargets', {
    filter: [{ type }]
  })).targetInfos;
  const tab = (await targets('tab')).find(item => item.url === page.url());
  await browser.send('Extensions.triggerAction', { id, targetId: tab.targetId });
  const url = `chrome-extension://${id}/sidepanel.html`;
  await expect.poll(() => worker.evaluate(async () =>
    (await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.SIDE_PANEL] }))
      .map(item => item.documentUrl))).toContain(url);
  const panel = (await targets('page')).find(item => item.url === url);
  // Playwright does not expose the toolbar panel in context.pages().
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId: panel.targetId });
  let sequence = 0;
  async function send(method, params = {}) {
    const id = ++sequence;
    const reply = new Promise(resolve => {
      function receive(event) {
        if (event.sessionId !== sessionId) return;
        const data = JSON.parse(event.message);
        if (data.id !== id) return;
        browser.off('Target.receivedMessageFromTarget', receive);
        resolve(data);
      }
      browser.on('Target.receivedMessageFromTarget', receive);
    });
    await browser.send('Target.sendMessageToTarget', {
      sessionId, message: JSON.stringify({ id, method, params })
    });
    const response = await reply;
    if (response.error) throw Error(response.error.message);
    return response.result;
  }
  async function read(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw Error('Panel inspection failed');
    return result.result.value;
  }
  async function click(selector) {
    const position = await read(`(() => {
      const button = document.querySelector('${selector}');
      button.scrollIntoView({block:'center'});
      const rect = button.getBoundingClientRect();
      if (!rect.width || !rect.height || button.disabled) return null;
      return {x:rect.x + rect.width / 2, y:rect.y + rect.height / 2};
    })()`);
    if (!position) throw Error('Missing control ' + selector);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { ...position, type, button: 'left', clickCount: 1 });
    }
  }
  await expect.poll(() => read('document.readyState')).toBe('complete');
  await click('#top-tab-translate');
  const sample = '今天的天氣很好。';
  await click('#inp-translate-source');
  await send('Input.insertText', { text: sample });
  const outcome = () => read(`['translate-error-box','translate-result-card','btn-translate-download']
    .find(id => {const el=document.getElementById(id);return el.offsetWidth && !el.disabled}) || ''`);
  await click('#btn-translate-local');
  await expect.poll(outcome).not.toBe('');
  const start = Date.now();
  if (await outcome() === 'btn-translate-download') {
    await click('#btn-translate-download');
    await expect.poll(outcome, { timeout: 120000, intervals: [250, 500, 1000, 2000] })
      .toMatch(/^translate-(error-box|result-card)$/);
  }
  const status = await outcome();
  const matches = await read(`/weather|sunny|nice|fine/i.test(document.querySelector('#translate-output-text').textContent)`);
  const retained = await read("document.querySelector('#inp-translate-source').value") === sample;
  console.log({ version: context.browser().version(), status, matches, retained, ms: Date.now() - start });
  if (status === 'translate-error-box') {
    const weather = `[...document.querySelectorAll('#offline-words button')].find(b => b.textContent.includes('天氣'))`;
    await expect.poll(() => read(`Boolean(${weather})`)).toBe(true);
    const index = await read(`[...document.querySelector('#offline-words').children].indexOf(${weather})`);
    await click(`#offline-words button:nth-child(${index + 1})`);
    await expect.poll(() => read(`/weather/i.test(document.querySelector('#offline-meaning').textContent)`)).toBe(true);
    console.log('Offline weather definition available after pack failure.');
  }
  if (process.argv[2]) {
    const image = await send('Page.captureScreenshot');
    await writeFile(process.argv[2], Buffer.from(image.data, 'base64'), { flag: 'wx' });
  }
  if (!matches || !retained || status !== 'translate-result-card') process.exitCode = 1;
} finally {
  await context.close();
}
