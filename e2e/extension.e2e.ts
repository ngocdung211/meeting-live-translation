import { expect, test, type BrowserContext } from '@playwright/test';
import {
  buildTeamsCaptionFixtureHtml,
  buildZoomCaptionFixtureHtml,
  launchExtensionContext,
  launchHostedFixture,
  startFixtureServer,
  type ExtensionTestContext,
  type FixtureServer
} from './helpers';

const FIXTURE_HTML = `<!doctype html>
<html lang="zh-Hant">
  <head>
    <meta charset="UTF-8" />
    <title>Chinese Reading E2E Fixture</title>
    <style>
      body { font-family: system-ui, sans-serif; padding: 32px; line-height: 1.8; font-size: 20px; }
      #reading-container { max-width: 720px; }
      .row { margin: 16px 0; }
      a { color: #0369a1; }
      button { padding: 6px 12px; font-size: 16px; }
    </style>
  </head>
  <body>
    <main id="reading-container">
      <p id="hover-target" class="row">潛力無窮。</p>
      <p id="short-word" class="row">銀行</p>
      <p id="passage-text" class="row">台灣的半導體產業發展非常迅速。</p>
      <div class="row">
        <a id="preserved-link" href="/next-page">銀行連結</a>
      </div>
      <div class="row">
        <button id="handler-btn" type="button">點擊測試</button>
      </div>
    </main>
    <div class="row">Clicks: <span id="handler-count">0</span></div>
    <script>
      let clicks = 0;
      document.getElementById('handler-btn').addEventListener('click', () => {
        clicks += 1;
        document.getElementById('handler-count').textContent = String(clicks);
      });
    </script>
  </body>
</html>`;

const NEXT_PAGE_HTML = `<!doctype html>
<html lang="zh-Hant">
  <head><meta charset="UTF-8" /><title>Next Fixture Page</title></head>
  <body><p id="arrived">已到達下一頁</p></body>
</html>`;

const ENGLISH_FIXTURE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>English Reading E2E Fixture</title>
    <style>
      body { font-family: system-ui, sans-serif; padding: 32px; line-height: 1.6; font-size: 18px; }
      p { margin: 14px 0; }
    </style>
  </head>
  <body>
    <main>
      <p id="en-passage">Semiconductor research drives global innovation.</p>
      <p id="en-url">https://example.com/docs</p>
      <p id="en-number">123456</p>
      <p id="en-single">A</p>
    </main>
  </body>
</html>`;

test.describe('Unpacked Chrome Extension Smoke/E2E Suite', () => {
  let server: FixtureServer;
  let ext: ExtensionTestContext;
  let context: BrowserContext;
  let extensionId: string;
  let remoteRequests: string[];

  test.beforeAll(async () => {
    server = await startFixtureServer(FIXTURE_HTML, {
      '/next-page': NEXT_PAGE_HTML,
      '/en-fixture.html': ENGLISH_FIXTURE_HTML
    });
    ext = await launchExtensionContext({ preGrantOrigins: ['http://127.0.0.1/*'] });
    context = ext.context;
    extensionId = ext.extensionId;
    remoteRequests = ext.remoteRequests;
    const worker = context.serviceWorkers()[0];
    await expect
      .poll(
        async () =>
          worker.evaluate(async () => {
            const scripts = await chrome.scripting.getRegisteredContentScripts({
              ids: ['mbt-web-learning']
            });
            return scripts.length;
          }),
        { timeout: 10_000 }
      )
      .toBe(1);
  });

  test.beforeEach(() => {
    remoteRequests.length = 0;
  });

  test.afterAll(async () => {
    await ext?.close();
    await server?.close();
  });

  for (const url of [
    'https://meet.google.com/abc-defg-hij',
    'https://www.youtube.com/watch?v=ABCdef12345'
  ]) {
    test(`activates the caption overlay on ${new URL(url).host}`, async () => {
      const page = await context.newPage();
      await page.route(url, route => route.fulfill({
        contentType: 'text/html',
        body: '<main id="movie_player"></main>'
      }));
      await page.goto(url);
      await expect(page.locator('#mbt-overlay-host')).toBeAttached();
      if (url.includes('youtube')) {
        await expect(page.locator('#movie_player > #mbt-overlay-host')).toBeAttached({ timeout: 2000 });
        await expect(page.locator('.mbt-top-strip')).toBeHidden();
      }
      await page.close();
    });
  }

  async function toggleCaptionConsent(enabled: boolean) {
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await panel.locator('#top-tab-settings').click();
    const consent = panel.locator('#unified-online-consent');
    await consent.setChecked(enabled);
    await expect.poll(() => panel.evaluate(async () =>
      (await chrome.storage.local.get('mbt_settings_v1')).mbt_settings_v1.captionOnlineConsent
    )).toBe(enabled);
    await panel.close();
  }

  test('Meet Chinese caption replay during video presentation', async () => {
    const page = await context.newPage();
    const url = 'https://meet.google.com/abc-defg-hij';
    await page.route(url, route => route.fulfill({contentType: 'text/html',
      body: '<video autoplay muted width="640"></video><div role="region" aria-label="Captions"></div>'}));
    const worker = context.serviceWorkers()[0];
    await toggleCaptionConsent(true);
    await worker.evaluate(() => {
      const original = globalThis.fetch;
      Object.assign(globalThis, { restoreReplay: () => { globalThis.fetch = original; } });
      globalThis.fetch = (input, init) => String(input).includes('translate.googleapis.com')
        ? Promise.resolve(Response.json([[['Bản dịch thử nghiệm.']]])) : original(input, init);
    });
    try {
      await page.goto(url);
      await expect(page.locator('#mbt-overlay-host')).toBeAttached();
      const [pip] = await Promise.all([
        context.waitForEvent('page', {timeout: 4000}),
        page.locator('.mbt-strip-btn').filter({hasText: /Tách cửa sổ|Pop out/}).click({force: true, timeout: 3000})
      ]);
      const metrics = await page.evaluate(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext('2d')!;
        const video = document.querySelector('video')!;
        video.srcObject = canvas.captureStream(30);
        const captions = document.querySelector('[role=region]')!;
        const sentence = '今天我們一起討論人工智慧的發展以及未來的工作機會。';
        for (let i = 0; i < 100; i++) {
          const block = document.createElement('div');
          block.textContent = String(i + 1) + sentence;
          captions.append(block);
        }
        const frames: number[] = [];
        let last = performance.now();
        for (let i = 0; i < 120; i++) {
          const now = await new Promise<number>(resolve => requestAnimationFrame(resolve));
          if (i > 10) frames.push(now - last);
          last = now;
          ctx.fillStyle = i % 2 ? '#234' : '#345';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = 'white';
          ctx.fillText(sentence, i, 100);
          if (i % 4 === 0) {
            const block = document.createElement('div');
            block.textContent = String(i / 4 + 101) + sentence;
            captions.append(block);
          }
        }
        return {
          max: Math.max(...frames),
          slow: frames.filter(ms => ms > 50).length,
          p95: frames.sort((a, b) => a - b)[Math.floor(frames.length * .95)]
        };
      });
      console.log('Meet frame gaps (ms)', metrics);
      await expect(pip.locator('.mbt-pip-root')).toContainText('Bản dịch thử nghiệm.');
      const items = pip.locator('.mbt-item');
      await expect(items).toHaveCount(130);
      await expect(page.locator('.mbt-box .mbt-item')).toHaveCount(0);
      const sources = await page.locator('[aria-label=Captions] > div').allTextContents();
      expect(await items.evaluateAll(rows => rows.map(row => row.getAttribute('data-source-text')))).toEqual(sources);
      await pip.close();
      const restored = page.locator('.mbt-box .mbt-item');
      await expect(restored).toHaveCount(130);
      expect(await restored.evaluateAll(rows => rows.map(row => row.getAttribute('data-source-text')))).toEqual(sources);
      // Timing budgets apply only on an isolated performance run, not on shared CI.
      if (process.env.MEET_PERF === '1') {
        expect(metrics.max).toBeLessThan(50);
        expect(metrics.p95).toBeLessThan(34);
      }
    } finally {
      await page.close();
      await worker.evaluate(() => (globalThis as any).restoreReplay());
      await toggleCaptionConsent(false);
    }
  });

  test('places bilingual cues inside the player and gives YouTube controls and CC priority', async () => {
    const page = await context.newPage();
    const worker = context.serviceWorkers()[0];
    const url = 'https://www.youtube.com/watch?v=VideoTest123';
    await page.route(url, route => route.fulfill({
      contentType: 'text/html',
      body: `<main id="movie_player" class="html5-video-player" style="position:relative;width:640px;height:360px;margin:48px;background:#345">
        <video hidden></video><button class="ytp-subtitles-button" aria-pressed="true">CC</button>
        <div class="ytp-caption-window-container"><span class="ytp-caption-segment">今天的天氣非常好。</span></div>
      </main>`
    }));
    // Keep the caption pipeline deterministic without contacting translation providers.
    await toggleCaptionConsent(true);
    await worker.evaluate(() => {
      const original = globalThis.fetch;
      Object.assign(globalThis, { restoreCaptionFetch: () => { globalThis.fetch = original; } });
      globalThis.fetch = (input, init) => String(input).includes('translate.googleapis.com')
        ? (async () => {
          const request = decodeURIComponent(String(input));
          if (request.includes('等待')) {
            // Hold the old response until the replacement is already visible.
            await new Promise<void>(resolve => Object.assign(globalThis, { releaseOldCue: resolve }));
            return Response.json([[['Bản dịch cũ']]]);
          }
          if (request.includes('新的')) return Response.json([[['Câu mới']]]);
          const second = request.includes('明天');
          if (second) await new Promise(resolve => setTimeout(resolve, 600));
          return Response.json([[[second ? 'Ngày mai gặp lại.' : 'Hôm nay trời rất đẹp.']]]);
        })() : original(input, init);
    });
    try {
      await page.goto(url);
      const player = page.locator('#movie_player');
      const box = player.locator('.mbt-box');
      await expect(box.locator('.mbt-vi').last()).toContainText('Hôm nay', {timeout: 10000});
      await expect(page.locator('html')).toHaveAttribute('data-mbt-hide-yt-captions', '1');
      const gap = async () => (await player.evaluate(el => el.getBoundingClientRect().bottom)) -
        (await box.evaluate(el => el.getBoundingClientRect().bottom));
      expect(await gap()).toBeGreaterThanOrEqual(60);
      await player.evaluate(el => el.classList.add('ytp-autohide'));
      await expect.poll(gap).toBeLessThan(30);
      await page.keyboard.press('Alt+s');
      await expect(box).toBeHidden();
      await expect(page.locator('html')).not.toHaveAttribute('data-mbt-hide-yt-captions', '1');
      await page.keyboard.press('Alt+s');
      await expect(box).toBeVisible();
      const cue = player.locator('.ytp-caption-segment');
      await cue.evaluate(el => el.textContent = '');
      await expect(box).toBeHidden();
      await cue.evaluate(el => el.textContent = '明天再見。');
      await expect(box.getByText('Hôm nay trời rất đẹp.')).toBeHidden();
      await expect(box.locator('.mbt-vi').last()).toContainText('Ngày mai');
      await expect(box.locator('.mbt-item:visible')).toHaveCount(1);
      await expect(box.locator('.mbt-item:visible')).not.toContainText('Hôm nay');
      // Exercise player resizing, the browser fullscreen API and CC restoration.
      await player.evaluate(el => { el.style.width = '95vw'; el.style.height = '70vh'; });
      await expect.poll(gap).toBeLessThan(40);
      await player.evaluate(el => el.requestFullscreen());
      await expect(box).toBeVisible();
      await expect.poll(gap).toBeLessThan(60);
      await page.evaluate(() => document.exitFullscreen());
      await player.evaluate(el => el.classList.add('ad-showing'));
      await expect(box).toBeHidden();
      await expect(page.locator('html')).not.toHaveAttribute('data-mbt-hide-yt-captions', '1');
      await player.evaluate(el => el.classList.remove('ad-showing'));
      await expect(box).toBeVisible();
      for (const action of ['seek', 'navigate']) {
        await cue.evaluate(el => el.textContent = '');
        await expect(box).toBeHidden();
        await cue.evaluate((el, text) => el.textContent = text,
          action === 'seek' ? '等待第一次翻譯。' : '等待第二次翻譯。');
        await expect.poll(() => worker.evaluate(() => 'releaseOldCue' in globalThis)).toBe(true);
        await cue.evaluate((el, action) => {
          el.textContent = action === 'seek' ? '新的開始。' : '新的影片。';
          if (action === 'seek') document.querySelector('video')!.dispatchEvent(new Event('seeked'));
          else {
            history.pushState({}, '', '/watch?v=NextTest123');
            window.dispatchEvent(new Event('yt-navigate-finish'));
          }
        }, action);
        const visible = box.locator('.mbt-item:visible');
        await expect(visible).toContainText('Câu mới');
        await worker.evaluate(() => {
          const scope = globalThis as typeof globalThis & { releaseOldCue?: () => void };
          scope.releaseOldCue!();
          delete scope.releaseOldCue;
        });
        await expect(visible).toContainText('Câu mới');
        await expect(box).not.toContainText('Bản dịch cũ');
      }
      const cc = player.locator('button.ytp-subtitles-button');
      for (const state of ['false', 'true', 'false']) {
        await cc.evaluate((el, value) => el.setAttribute('aria-pressed', value), state);
        await expect(box).toBeVisible({ visible: state === 'true' });
      }
      await expect(page.locator('html')).not.toHaveAttribute('data-mbt-hide-yt-captions', '1');
      // Other panel tests must not request inline glosses for this synthetic transcript.
      await page.goto(`chrome-extension://${extensionId}/manifest.json`);
      const cleared = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'CLEAR_SESSION' }));
      expect(cleared.session.segments).toEqual([]);
    } finally {
      await page.close();
      await worker.evaluate(() => (globalThis as typeof globalThis & {restoreCaptionFetch(): void}).restoreCaptionFetch());
      await toggleCaptionConsent(false);
    }
  });

  test('keeps optional host permissions opt-in before user grants access on unmodified dist/', async () => {
    const cleanExt = await launchExtensionContext({ prefix: 'mbt-ext-optin-' });
    try {
      const page = await cleanExt.context.newPage();
      await page.goto(`${server.baseUrl}/fixture.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(300);
      await expect(page.locator('#mbt-web-learning-host')).toBeHidden();

      // Verify Side Panel Current Site Bar surfaces the grant prompt for ungranted web pages
      const panel = await cleanExt.context.newPage();
      await panel.goto(`chrome-extension://${cleanExt.extensionId}/sidepanel.html`);
      await page.bringToFront();
      await panel.evaluate(async () => {
        await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_SITE_STATE' });
      });
      await expect(panel.locator('#site-access-banner')).toBeVisible({ timeout: 5_000 });
      await expect(panel.locator('#btn-grant-site-access')).toBeVisible();
      await expect(panel.locator('#btn-grant-all-sites')).toBeVisible();
      await panel.close();
      await page.close();
    } finally {
      await cleanExt.close();
    }
  });

  for (const scope of ['global', 'site']) {
    test(`Local Only (${scope}) blocks online providers with consent and keeps pinned cards open`, async () => {
      const worker = context.serviceWorkers()[0];
      const previous = await worker.evaluate(async scope => {
        const { mbt_settings_v1: settings } = await chrome.storage.local.get('mbt_settings_v1');
        await chrome.storage.local.set({ mbt_settings_v1: {
          ...settings, pageOnlineConsent: true,
          pageTranslationMode: scope === 'global' ? 'local_only' : 'google_first',
          localOnlySites: scope === 'site' ? ['127.0.0.1'] : []
        } });
        return settings;
      }, scope);
      const page = await context.newPage();
      try {
        await page.goto(`${server.baseUrl}/fixture.html`);
        await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached' });
        await page.locator('#passage-text').evaluate(el => window.getSelection()!.selectAllChildren(el));
        await page.locator('.mbt-selection-trigger').click();
        const card = page.locator('.mbt-tr-card');
        await expect(card.locator('.mbt-tr-loading')).toBeHidden();
        await expect(card.locator('.mbt-tr-remote-btn')).toBeHidden();
        const pin = card.locator('.mbt-tr-pin');
        await pin.click();
        await expect(pin).toHaveAttribute('aria-pressed', 'true');
        await page.keyboard.press('Escape');
        await expect(card).toBeVisible();
        await pin.click();
        await page.keyboard.press('Escape');
        await expect(card).toBeHidden();
        expect(remoteRequests).toEqual([]);
      } finally {
        await page.close();
        await worker.evaluate(async settings => {
          if (settings) await chrome.storage.local.set({ mbt_settings_v1: settings });
          else await chrome.storage.local.remove('mbt_settings_v1');
        }, previous);
      }
    });
  }

  test('Study analyzes and saves words offline without changing the source', async () => {
    const page = await context.newPage();
    await page.goto(`${server.baseUrl}/fixture.html`);
    await page.locator('#mbt-web-learning-host').waitFor({state: 'attached'});
    const sentence = '你是用雞腿換來的駕照嗎？';
    await page.locator('#passage-text').evaluate((el, text) => {
      el.textContent = text;
      window.getSelection()!.selectAllChildren(el);
    }, sentence);
    await page.locator('.mbt-selection-trigger').click();
    const card = page.locator('.mbt-tr-card');
    await card.locator('summary').click();
    const rows = card.locator('.mbt-tr-analysis li');
    await expect(rows.filter({hasText: '駕照'})).toBeVisible();
    const save = rows.filter({hasText: '雞腿'}).getByRole('button');
    await save.click();
    await expect(save).toHaveText(/Saved|Đã lưu/);
    await card.locator('summary').click();
    await expect(card.locator('.mbt-tr-source')).toHaveText(sentence);
    expect(remoteRequests).toEqual([]);
    await page.close();
  });

  test('card wraps offline readings with words and retains contextual pronunciation', async () => {
    const worker = context.serviceWorkers()[0];
    const page = await context.newPage();
    let previous: Record<string, unknown> | undefined;
    try {
      await page.setViewportSize({width: 290, height: 600});
      await page.goto(`${server.baseUrl}/fixture.html`);
      await page.locator('#mbt-web-learning-host').waitFor({state: 'attached'});
      previous = await worker.evaluate(async () => {
        const { mbt_settings_v1: settings } = await chrome.storage.local.get('mbt_settings_v1');
        await chrome.storage.local.set({
          mbt_settings_v1: { ...settings, cardHanViet: true }
        });
        return settings;
      });
      await page.reload();
      await page.locator('#mbt-web-learning-host').waitFor({state: 'attached'});
      await page.locator('#passage-text').evaluate(el => {
        el.textContent = '銀行，銀行，銀行，銀行，銀行，銀行。';
        window.getSelection()!.selectAllChildren(el);
      });
      await page.locator('.mbt-selection-trigger').click();
      const card = page.locator('.mbt-tr-card');
      const words = card.locator('[data-pinyin="yín háng"][data-han-viet="ngân hàng"]');
      await expect(words).toHaveCount(6);
      expect(await words.evaluateAll(nodes => new Set(nodes.map(n => n.getBoundingClientRect().top)).size)).toBeGreaterThan(1);
      expect(await words.evaluateAll(nodes => nodes.every(n =>
        n.getClientRects().length === 1 && getComputedStyle(n, '::before').content.includes('yín háng')
        && getComputedStyle(n, '::after').content.includes('ngân hàng')))).toBe(true);
      await card.getByText('Pinyin', {exact: true}).click();
      await expect(card.locator('[data-pinyin]')).toHaveCount(0);
      await expect(card.locator('[data-han-viet]')).toHaveCount(6);
      await card.getByText('Pinyin', {exact: true}).click();
      await card.locator('.mbt-tr-characters').click();
      await expect(card.locator('[data-pinyin="háng"]')).toHaveCount(6);
      await card.locator('.mbt-tr-characters').click();
      await expect(words).toHaveCount(6);
      const lookup = page.locator('.mbt-lookup');
      await words.first().dblclick();
      await card.getByText('Hán Việt', {exact: true}).click();
      await expect(card.locator('[data-han-viet]')).toHaveCount(0);
      await expect(card.locator('[data-pinyin]')).toHaveCount(6);
      await expect(lookup).toBeHidden();
      await card.getByText('Hán Việt', {exact: true}).click();
      await words.first().click();
      await expect(lookup).toBeVisible();
      await expect(lookup.locator('.mbt-lookup-hanviet-value')).toBeVisible();
      await lookup.locator('.mbt-lookup-save-vocab').click();
      await expect(lookup.locator('.mbt-lookup-save-vocab')).toHaveAttribute('aria-pressed', 'true');
      await lookup.locator('.mbt-lookup-close').click();
      await expect(card).toBeVisible();
      expect(remoteRequests).toEqual([]);
    } finally {
      await page.close();
      await worker.evaluate(async settings => {
        if (settings) await chrome.storage.local.set({ mbt_settings_v1: settings });
        else await chrome.storage.local.remove('mbt_settings_v1');
      }, previous);
    }
  });

  test('card appearance persists and respects narrow screens and keyboard focus', async () => {
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await panel.locator('#top-tab-settings').click();
    await expect(panel.locator('#tab-settings > details[open]')).toHaveCount(3);
    await panel.locator('#advanced-settings > summary').click();
    for (const [id, size] of Object.entries({cardWidth: 720, cardIconSize: 56})) {
      await panel.locator('#' + id).fill(String(size), {timeout: 3000});
      await panel.locator('#' + id).press('Tab');
    }
    await panel.locator('#font-levels-cardChineseSize button').last().click();
    await panel.locator('#font-levels-cardVietnameseSize button').last().click();
    await expect(panel.locator('#font-levels-cardVietnameseSize button').last()).toHaveAttribute('aria-pressed', 'true');
    await panel.reload();
    await expect(panel.locator('#font-levels-cardVietnameseSize button').last()).toHaveAttribute('aria-pressed', 'true');
    const page = await context.newPage();
    await page.goto(`${server.baseUrl}/fixture.html`);
    await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached' });
    await page.emulateMedia({colorScheme: 'dark'});
    await page.locator('#passage-text').evaluate(el => window.getSelection()!.selectAllChildren(el));
    const trigger = page.locator('.mbt-selection-trigger');
    await expect(trigger).toHaveCSS('width', '56px');
    await trigger.click();
    const card = page.locator('.mbt-tr-card');
    await expect(card).toHaveCSS('width', '720px');
    await expect(card).toHaveCSS('background-color', 'rgb(15, 23, 42)');
    await expect(card.locator('.mbt-tr-source')).toHaveCSS('font-size', '36px');
    await expect(card.locator('.mbt-tr-output')).toHaveCSS('font-size', '28px');
    await page.setViewportSize({width: 270, height: 340});
    await expect(card).toHaveCSS('width', '254px');
    await expect.poll(() => page.evaluate(() => String(window.getSelection()))).toContain('台灣');
    await page.emulateMedia({colorScheme: 'light'});
    await expect(card).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await card.locator('summary').press('Enter');
    await expect(card.locator('.mbt-tr-save')).toBeVisible();
    await expect(card.locator('summary')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(card).toBeHidden();
    expect(remoteRequests).toEqual([]);
    await page.close();
    await panel.close();
  });

  test('sentence shortcut keeps internal commas and stops at the previous sentence', async () => {
    const page = await context.newPage();
    await page.goto(`${server.baseUrl}/fixture.html`);
    await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached' });
    await page.locator('#hover-target').evaluate((el) => {
      el.innerHTML = '我昨天去台北買東西。今天下午要去<span id="university">清華大學</span>上課，晚上再回家。';
    });
    await page.locator('#university').hover({ modifiers: ['Alt', 'Shift'] });
    await page.keyboard.down('Shift');
    await page.keyboard.down('Alt');
    const card = page.locator('#mbt-web-learning-host .mbt-tr-card');
    await expect(card.locator('.mbt-tr-source')).toHaveText('今天下午要去清華大學上課，晚上再回家。');
    await page.keyboard.up('Alt');
    await page.keyboard.up('Shift');
    await page.keyboard.press('Escape');
    await expect(card).toBeHidden();
    expect(remoteRequests).toEqual([]);
    await page.close();
  });

  test('verifies Alt+Hover caret hit-testing, selection trigger, Reading Mode toggle/restore, Side Panel 5-tab navigation, and zero remote traffic', async () => {
    const page = await context.newPage();
    await page.goto(`${server.baseUrl}/fixture.html`, { waitUntil: 'domcontentloaded' });

    // Wait for content-web.js to mount its Shadow DOM host
    await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached', timeout: 10_000 });

    const lookupPopup = page.locator('#mbt-web-learning-host .mbt-lookup');
    const selectionTrigger = page.locator('#mbt-web-learning-host .mbt-selection-trigger');
    const translationCard = page.locator('#mbt-web-learning-host .mbt-tr-card');

    // 1. Ordinary hover WITHOUT Alt must NOT open LookupPopup
    const hoverTargetBox = await page.evaluate(() => {
      const p = document.getElementById('hover-target')!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 0);
      range.setEnd(p.firstChild!, 1);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });

    await page.mouse.move(hoverTargetBox.x, hoverTargetBox.y);
    await page.waitForTimeout(200);
    await expect(lookupPopup).toBeHidden();

    // 2. Alt+Hover caret hit-testing opens LookupPopup for longest match ("潛力")
    await page.keyboard.down('Alt');
    await page.mouse.move(hoverTargetBox.x + 1, hoverTargetBox.y);
    await page.mouse.move(hoverTargetBox.x, hoverTargetBox.y);
    await expect(lookupPopup).toBeVisible({ timeout: 10_000 });
    await expect(lookupPopup).toContainText('潛力');
    await expect(lookupPopup).toContainText('qián lì');
    await expect(lookupPopup).toContainText('tiềm lực');

    // Releasing Alt dismisses unpinned hover LookupPopup
    await page.keyboard.up('Alt');
    await expect(lookupPopup).toBeHidden();

    // 3. Selection trigger icon opens LookupPopup on short word and TranslationCard on passage
    const shortWordBounds = await page.evaluate(() => {
      const p = document.getElementById('short-word')!;
      const range = document.createRange();
      range.selectNodeContents(p.firstChild!);
      const rect = range.getBoundingClientRect();
      return {
        startX: Math.max(0, rect.left - 2),
        endX: rect.right + 2,
        y: rect.top + rect.height / 2
      };
    });

    await page.mouse.move(shortWordBounds.startX, shortWordBounds.y);
    await page.mouse.down();
    await page.mouse.move(shortWordBounds.endX, shortWordBounds.y, { steps: 6 });
    await page.mouse.up();

    await expect(selectionTrigger).toBeVisible({ timeout: 5_000 });
    await selectionTrigger.click();
    await expect(lookupPopup).toBeVisible({ timeout: 10_000 });
    await expect(lookupPopup).toContainText('銀行');
    await expect(lookupPopup).toContainText('yín háng');
    await expect(lookupPopup).toContainText('ngân hàng');

    // Switch from LookupPopup to Page Translation card, then dismiss with Escape
    await lookupPopup.locator('.mbt-lookup-to-translate').click();
    await expect(translationCard).toBeVisible({ timeout: 5_000 });
    await expect(translationCard).toContainText('銀行');
    await page.keyboard.press('Escape');
    await expect(translationCard).toBeHidden();

    // Select a longer Chinese passage -> selection trigger opens Page Translation card directly
    const passageBounds = await page.evaluate(() => {
      const p = document.getElementById('passage-text')!;
      const range = document.createRange();
      range.selectNodeContents(p);
      const rect = range.getBoundingClientRect();
      return {
        startX: Math.max(0, rect.left - 2),
        endX: rect.right + 2,
        y: rect.top + rect.height / 2
      };
    });
    await page.mouse.move(passageBounds.startX, passageBounds.y);
    await page.mouse.down();
    await page.mouse.move(passageBounds.endX, passageBounds.y, { steps: 8 });
    await page.mouse.up();
    await expect(selectionTrigger).toBeVisible({ timeout: 5_000 });
    await expect(selectionTrigger.locator("svg")).toBeVisible();
    await selectionTrigger.click();
    await expect(translationCard).toBeVisible({ timeout: 5_000 });
    await expect(translationCard).toContainText('台灣的半導體產業發展非常迅速。');
    await page.keyboard.press('Escape');
    await expect(translationCard).toBeHidden();

    // 4. Side Panel four-tab navigation (no Dictionary tab)
    const sidePanelPage = await context.newPage();
    await sidePanelPage.goto(`chrome-extension://${extensionId}/sidepanel.html`, {
      waitUntil: 'domcontentloaded'
    });

    const topTabs = sidePanelPage.locator('.top-tab');
    await expect(topTabs).toHaveCount(4);
    await expect(sidePanelPage.locator('#top-tab-dictionary')).toHaveCount(0);
    await expect(lookupPopup.locator('.mbt-lookup-details')).toHaveCount(0);
    await expect(sidePanelPage.locator('#top-tab-live')).toHaveAttribute('aria-selected', 'true');
    await expect(sidePanelPage.locator('#top-panel-live')).toBeVisible();

    await sidePanelPage.locator('#top-tab-translate').click();
    await expect(sidePanelPage.locator('#top-tab-translate')).toHaveAttribute('aria-selected', 'true');
    await expect(sidePanelPage.locator('#top-panel-translate')).toBeVisible();

    await sidePanelPage.locator('#top-tab-vocabulary').click();
    await expect(sidePanelPage.locator('#top-tab-vocabulary')).toHaveAttribute('aria-selected', 'true');
    await expect(sidePanelPage.locator('#top-panel-vocabulary')).toBeVisible();

    await sidePanelPage.locator('#top-tab-live').click();
    await expect(sidePanelPage.locator('#top-tab-live')).toHaveAttribute('aria-selected', 'true');

    // Verify Settings UI exposes Ticket #10 controls
    await sidePanelPage.locator('#top-tab-settings').click();
    await sidePanelPage.locator('[data-view="web"]').click();
    await sidePanelPage.locator('#advanced-settings > summary').click();
    await expect(sidePanelPage.locator('#chk-web-learning-enabled')).toBeVisible();
    await expect(sidePanelPage.locator('#chk-web-hover-lookup')).toBeVisible();
    await expect(sidePanelPage.locator('#chk-web-selection-lookup')).toBeVisible();
    await sidePanelPage.locator('summary[data-i18n="generalGroup"]').click();
    await expect(sidePanelPage.locator('#sel-speech-lang')).toBeVisible();
    await expect(sidePanelPage.locator('#sel-speech-voice')).toBeVisible();
    await expect(sidePanelPage.locator('#rng-speech-rate')).toBeVisible();
    await expect(sidePanelPage.locator('#gemini-vault-notice')).toHaveCount(0);
    await expect(sidePanelPage.locator('#site-blacklist-group')).toBeVisible();

    await expect(sidePanelPage.locator('#sel-page-translation-mode')).toBeVisible();
    // 5. Reading Mode (Pinyin / Hán Việt / Off) toggle & exact DOM restoration preserving links & event handlers
    const originalHtml = await page.evaluate(html => {
      const fixture = new DOMParser().parseFromString(html, 'text/html');
      return fixture.querySelector('#reading-container')!.innerHTML;
    }, FIXTURE_HTML);
    await page.locator('#handler-btn').click();
    await expect(page.locator('#handler-count')).toHaveText('1');

    // Toggle Reading Mode -> Pinyin via background runtime message
    await sidePanelPage.evaluate(async () => {
      await chrome.runtime.sendMessage({
        type: 'SET_SITE_READING_MODE',
        hostname: '127.0.0.1',
        mode: 'pinyin'
      });
    });

    await expect(page.locator('#reading-container ruby[data-mbt-reading="1"]').first()).toBeVisible({
      timeout: 10_000
    });
    const pinyinRtText = await page.locator('#hover-target ruby[data-mbt-reading="1"] rt').allTextContents();
    expect(pinyinRtText.join(' ')).toContain('qián');

    // Event handler and link remain functional while Reading Mode is active
    await page.locator('#handler-btn').click();
    await expect(page.locator('#handler-count')).toHaveText('2');
    await expect(page.locator('#preserved-link')).toHaveAttribute('href', '/next-page');

    // Switch Reading Mode -> Hán Việt
    await sidePanelPage.evaluate(async () => {
      await chrome.runtime.sendMessage({
        type: 'SET_SITE_READING_MODE',
        hostname: '127.0.0.1',
        mode: 'han_viet'
      });
    });
    await expect
      .poll(async () =>
        (await page.locator('#hover-target ruby[data-mbt-reading="1"] rt').allTextContents()).join(' ')
      )
      .toContain('tiềm');

    await page.evaluate(() => {
      const line = document.createElement('p');
      line.id = 'mixed-readings';
      line.style.cssText = 'white-space: nowrap; line-height: 1.2';
      line.textContent = '是不是阿公阿嬤走了';
      document.body.append(line);
    });
    await sidePanelPage.evaluate(() => chrome.runtime.sendMessage({
      type: 'SET_SITE_READING_MODE', hostname: '127.0.0.1', mode: 'both'
    }));
    const mixed = page.locator('#mixed-readings');
    await expect(mixed.locator('rt[data-reading="pinyin"]').first()).toBeAttached();
    const tops = await mixed.locator('ruby').evaluateAll(words => words.map(word => {
      const range = document.createRange();
      range.selectNodeContents(word.firstChild!);
      return range.getBoundingClientRect().top;
    }));
    expect(tops.length).toBeGreaterThan(1);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);

    // Threads-style narrow post with a manual break and an inline action.
    const layout = await mixed.evaluate(line => {
      line.style.cssText = 'width: 300px; line-height: 1.2';
      const action = document.createElement('span');
      action.textContent = ' Translate';
      line.append(document.createElement('br'), '就是家族團滅的開始.....', action);
      return line.clientWidth;
    });
    await expect(mixed.locator('br ~ ruby').first()).toBeAttached();
    expect(await mixed.evaluate(line => line.scrollWidth)).toBeLessThanOrEqual(layout + 1);
    const rows = await mixed.locator('ruby').evaluateAll(words => words.map(word => {
      const rect = word.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    }));
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1], next = rows[i];
      expect(next.left >= prev.right || next.top >= prev.bottom - 1).toBe(true);
    }

    // Toggle Reading Mode -> Off and verify exact DOM restoration + preserved link & event handler
    await sidePanelPage.evaluate(async () => {
      await chrome.runtime.sendMessage({
        type: 'SET_SITE_READING_MODE',
        hostname: '127.0.0.1',
        mode: 'off'
      });
    });
    await expect(page.locator('#reading-container ruby[data-mbt-reading="1"]')).toHaveCount(0);
    const restoredHtml = await page.locator('#reading-container').innerHTML();
    expect(restoredHtml).toBe(originalHtml);

    await page.locator('#handler-btn').click();
    await expect(page.locator('#handler-count')).toHaveText('3');
    await page.locator('#preserved-link').click();
    await expect(page).toHaveURL(`${server.baseUrl}/next-page`);
    await expect(page.locator('#arrived')).toHaveText('已到達下一頁');

    // 6. Assert zero remote network traffic during dictionary/reading workflows
    expect(remoteRequests).toEqual([]);
  });

  test('keeps common controls accessible across panel widths, locales and themes', async () => {
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await panel.locator('#top-tab-settings').click();
    const quick = panel.locator('#quick-settings');
    await expect(panel.locator('#translation-settings select').first()).toHaveId('sel-source-lang');
    await expect(panel.locator('#sel-page-translation-mode')).toBeVisible();
    await expect(quick.locator('#font-levels-cardChineseSize')).toBeVisible();
    await expect(panel.locator('#sel-hide-lookup-preset')).toBeVisible();
    await expect(quick.locator('#cardWidth')).toBeHidden();
    await expect(panel.locator('#ai-settings')).toHaveCount(0);
    await quick.locator('[data-view="youtube"]').click();
    await expect(quick.locator('#font-levels-ytSize')).toBeVisible();
    await expect(quick.locator('#font-levels-cardChineseSize')).toBeHidden();
    await quick.locator('[data-view="meet"]').click();
    await expect(quick.locator('#font-levels-zh')).toBeVisible();
    await expect(quick.locator('#font-levels-ytSize')).toBeHidden();
    await quick.locator('[data-view="card"]').click();
    await expect(quick.locator('#view-py')).toBeVisible();
    await expect(quick.locator('#view-hv')).toBeVisible();
    await expect(panel.locator('#sel-hide-pinyin-preset')).toBeVisible();
    await expect(panel.locator('#inp-api-key')).toHaveCount(0);
    await expect(panel.locator('#sel-live-model')).toHaveCount(0);
    await expect(panel.locator('#site-reading-mode-group')).toBeHidden();
    await expect(panel.locator('#top-panel-vocabulary #known-settings')).toHaveCount(1);
    for (const locale of ['en', 'vi']) {
      await expect(panel.locator('#settings-search')).toHaveAccessibleName(
        locale === 'vi' ? 'Tìm cài đặt' : 'Search settings');
      for (const colorScheme of ['light', 'dark'] as const) {
        await panel.emulateMedia({ colorScheme });
        for (const width of [320, 400, 480]) {
          await panel.setViewportSize({ width, height: 740 });
          const overflow = await panel.evaluate(() => {
            const elements = document.querySelectorAll('.top-tabs, .top-tab, #top-panel-settings, #quick-settings, #shared-settings, .font-levels');
            return [...elements].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.className);
          });
          expect(overflow, `${locale} ${colorScheme} ${width}`).toEqual([]);
          for (const id of ['view-py', 'view-hv', 'font-levels-pinyin button:first-child', 'font-levels-hanViet button:first-child', 'sel-hide-pinyin-preset']) {
            await panel.locator('#' + id).click({ trial: true, timeout: 2000 });
          }
          const preview = panel.locator('#appearance-preview');
          for (const id of ['view-py', 'view-hv']) {
            if (!await panel.locator('#' + id).isChecked()) await panel.locator('#' + id).check();
          }
          await expect.poll(() => preview.evaluate(el => {
            const [py, zh, hv] = [...el.children].map(child => child.getBoundingClientRect());
            return py.height > 0 && hv.height > 0 && py.bottom <= zh.top && zh.bottom <= hv.top;
          })).toBe(true);
        }
      }
      await panel.locator('#btn-ui-lang').click();
      if (locale === 'en') await panel.locator('#btn-ui-lang').click();
    }
    await expect(panel.locator('#settings-search')).toHaveAccessibleName('Search settings');
    await expect(panel.locator('#ai-settings')).toHaveCount(0);
    await expect(panel.locator('#inp-api-key')).toHaveCount(0);
    await expect(panel.locator('#sel-live-model')).toHaveCount(0);
    await panel.close();
  });

  test('settings search, keyboard, preview, scoped reset and study data', async () => {
    const worker = context.serviceWorkers()[0];
    const previous = await worker.evaluate(async () => {
      const { mbt_settings_v1: settings } = await chrome.storage.local.get('mbt_settings_v1');
      return settings;
    });
    const panel = await context.newPage();
    panel.setDefaultTimeout(3500);
    try {
      await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
      await panel.locator('#top-tab-settings').click();
      const search = panel.locator('#settings-search');
      await expect(search).toHaveAccessibleName('Search settings');
      await panel.locator('#btn-ui-lang').click();
      await panel.locator('#btn-ui-lang').click();
      await expect(search).toHaveAccessibleName('Tìm cài đặt');
      await search.fill('vi tri tu day');
      await expect(panel.locator('[data-yt="bottom"]')).toBeVisible();
      await expect(panel.locator('#font-levels-cardChineseSize')).toBeHidden();
      await search.clear();
      await expect(panel.locator('#font-levels-cardChineseSize')).toBeVisible();
      await expect(panel.locator('#advanced-settings')).toHaveJSProperty('open', false);
      await search.fill('giao dien');
      const appearance = panel.locator('#tab-settings > details:visible > summary');
      await appearance.press('Enter');
      await expect(panel.locator('#font-levels-cardChineseSize')).toBeHidden();
      await appearance.press('Space');
      await panel.locator('#font-levels-cardChineseSize button').last().click();
      await expect(panel.locator('#appearance-preview strong')).toHaveCSS('font-size', '36px');
      await panel.locator('#reset-card').click();
      await expect(panel.locator('#font-levels-cardChineseSize button').nth(2)).toHaveAttribute('aria-pressed', 'true');
      await search.clear();
      await panel.locator('#btn-ui-lang').click();
      await expect(search).toHaveAccessibleName('Search settings');
      await panel.evaluate(() => chrome.runtime.sendMessage({type:'KNOWN_WORD_SET', word:'中国', known:true}));
      await panel.locator('#top-tab-vocabulary').click();
      await panel.locator('#known-settings summary').click();
      await expect(panel.locator('#known-settings-list')).toContainText('中国');
      await panel.locator('#known-settings-list button').filter({hasText:'中国'}).click();
      await expect(panel.locator('#known-settings-list')).not.toContainText('中国');
      await panel.locator('#top-tab-settings').click();
      await search.fill('privacy');
      await panel.locator('#manage-history').click();
      await expect(panel.locator('#history-enabled')).toBeVisible();
      await panel.locator('#btn-ui-lang').click();
      await panel.locator('#btn-ui-lang').click();
      await expect(search).toHaveAttribute('aria-label', 'Tìm cài đặt');
      expect(remoteRequests).toEqual([]);
    } finally {
      await panel.close();
      await worker.evaluate(async settings => {
        if (settings) await chrome.storage.local.set({ mbt_settings_v1: settings });
        else await chrome.storage.local.remove('mbt_settings_v1');
      }, previous);
    }
  });

  test('captures Microsoft Teams Web live captions into FloatingSubtitleOverlay with teams- prefix', async () => {
    await context.route('https://teams.microsoft.com/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: buildTeamsCaptionFixtureHtml('Alice Chen', '我們今天討論這個專案的潛力。這是一個很重要的方向。')
      });
    });

    const page = await context.newPage();
    await page.goto(
      'https://teams.microsoft.com/l/meetup-join/19%3ameeting_TeamFixture01%40thread.v2/0',
      { waitUntil: 'domcontentloaded' }
    );

    const overlayHost = page.locator('#mbt-overlay-host');
    await expect(overlayHost).toBeAttached({ timeout: 10000 });
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const shadow = document.getElementById('mbt-overlay-host')?.shadowRoot;
            const items = Array.from(shadow?.querySelectorAll<HTMLElement>('.mbt-item') ?? []);
            return items.map((el) => el.dataset.sourceText || el.textContent || '').join(' ');
          }),
        { timeout: 10000 }
      )
      .toContain('我們今天討論這個專案的潛力');

    const statusPanel = await context.newPage();
    await statusPanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    const status = await statusPanel.evaluate(async () =>
      chrome.runtime.sendMessage({ type: 'GET_SESSION_STATE', meetingCode: 'teams-teamfixture01' })
    );
    expect(status?.ok).toBe(true);
    expect(status?.session?.meetingCode).toBe('teams-teamfixture01');
    expect(status?.session?.segments?.length).toBeGreaterThanOrEqual(1);
    await statusPanel.close();
    await page.close();
  });

  test('captures Zoom Web Client live captions into FloatingSubtitleOverlay with zoom- prefix', async () => {
    await context.route('https://app.zoom.us/wc/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: buildZoomCaptionFixtureHtml('Dr. Lin', '我們今天確認睡眠評估報告。下週再討論後續計畫。')
      });
    });

    const page = await context.newPage();
    await page.goto('https://app.zoom.us/wc/9988776655/join', { waitUntil: 'domcontentloaded' });

    const overlayHost = page.locator('#mbt-overlay-host');
    await expect(overlayHost).toBeAttached({ timeout: 10000 });
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const shadow = document.getElementById('mbt-overlay-host')?.shadowRoot;
            const items = Array.from(shadow?.querySelectorAll<HTMLElement>('.mbt-item') ?? []);
            return items.map((el) => el.dataset.sourceText || el.textContent || '').join(' ');
          }),
        { timeout: 10000 }
      )
      .toContain('我們今天確認睡眠評估報告');

    const statusPanel = await context.newPage();
    await statusPanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    const status = await statusPanel.evaluate(async () =>
      chrome.runtime.sendMessage({ type: 'GET_SESSION_STATE', meetingCode: 'zoom-9988776655' })
    );
    expect(status?.ok).toBe(true);
    expect(status?.session?.meetingCode).toBe('zoom-9988776655');
    expect(status?.session?.segments?.length).toBeGreaterThanOrEqual(1);
    await statusPanel.close();
    await page.close();
  });

  test('enforces v2.2 UX invariants across Side Panel widths, LookupPopup, and TranslationCard', async () => {
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
    await panel.emulateMedia({ colorScheme: 'dark' });
    for (const width of [320, 400, 480]) {
      await panel.setViewportSize({ width, height: 780 });
      for (const tab of ['live', 'translate', 'vocabulary', 'settings']) {
        await panel.locator(`#top-tab-${tab}`).click();
        const metrics = await panel.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          blacklistH: Math.round(document.getElementById('btn-site-blacklist')!.getBoundingClientRect().height),
          langH: Math.round(document.getElementById('btn-ui-lang')!.getBoundingClientRect().height)
        }));
        expect(metrics.overflow, `overflow at ${width}px tab=${tab}`).toBeLessThanOrEqual(1);
        expect(metrics.blacklistH).toBeGreaterThanOrEqual(24);
        expect(metrics.langH).toBeGreaterThanOrEqual(24);
      }
      // Verify #sel-page-translation-mode expands to full card width so options aren't clipped.
      const selectWidth = await panel.evaluate(() => {
        const sel = document.getElementById('sel-page-translation-mode')!;
        const group = document.getElementById('page-translation-settings-group')!;
        return {
          selW: sel.getBoundingClientRect().width,
          groupW: group.getBoundingClientRect().width
        };
      });
      expect(selectWidth.selW).toBeGreaterThanOrEqual(selectWidth.groupW - 2);
    }
    await panel.close();

    // Verify LookupPopup crisp unbolded 23px CJK headword and TranslationCard source box height.
    const page = await context.newPage();
    await page.setViewportSize({ width: 380, height: 680 });
    await page.goto(`${server.baseUrl}/`, { waitUntil: 'domcontentloaded' });
    const hoverTarget = await page.evaluate(() => {
      const p = document.getElementById('hover-target')!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 0);
      range.setEnd(p.firstChild!, 2);
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.evaluate(({ x, y }) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', altKey: true, bubbles: true }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, altKey: true, bubbles: true }));
    }, hoverTarget);
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const sr = document.getElementById('mbt-web-learning-host')?.shadowRoot;
          const el = sr?.querySelector('.mbt-lookup header strong');
          if (!el) return null;
          const st = getComputedStyle(el);
          return { fontSize: st.fontSize, weight: Number(st.fontWeight) };
        })
      )
      .toEqual({ fontSize: '23px', weight: 400 });

    // Open TranslationCard on narrow 380px viewport and assert source box fits wrapped Pinyin + Hán Việt.
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const p = document.getElementById('passage-text')!;
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 160, clientY: 120 }));
    });
    await page.locator('.mbt-selection-trigger').click();
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const sr = document.getElementById('mbt-web-learning-host')?.shadowRoot;
          const src = sr?.querySelector('.mbt-tr-source');
          if (!src) return null;
          const st = getComputedStyle(src);
          return { maxH: parseFloat(st.maxHeight), right: src.getBoundingClientRect().right, vw: window.innerWidth };
        })
      )
      .toMatchObject({ vw: 380 });
    const cardSource = await page.evaluate(() => {
      const sr = document.getElementById('mbt-web-learning-host')?.shadowRoot;
      const src = sr?.querySelector('.mbt-tr-source')!;
      return {
        maxH: parseFloat(getComputedStyle(src).maxHeight),
        right: src.getBoundingClientRect().right
      };
    });
    expect(cardSource.maxH).toBeGreaterThanOrEqual(200);
    expect(cardSource.right).toBeLessThanOrEqual(380);
    await page.close();
  });

  test('Side Panel consent placement, inline warning, study/context settings, and settings deep-links', async () => {
    const worker = context.serviceWorkers()[0];
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await panel.locator('#top-tab-settings').click();

    const group = panel.locator('#translation-settings');
    const mode = group.locator('#sel-page-translation-mode');
    const consent = group.locator('#unified-online-consent');
    const warning = group.locator('#page-online-consent-warning');

    await expect(mode).toBeVisible();
    await expect(consent).toBeVisible();
    await expect(warning).toBeVisible();

    // An online-first choice needs consent even when hosted AI is unavailable.
    await mode.selectOption('google_first');
    await expect(warning).toBeVisible();

    // Checking consent immediately hides inline warning
    await consent.check();
    await expect(warning).toBeHidden();

    // Restore clean defaults (ai_first is disabled in unconfigured dist/ dropdown)
    await consent.uncheck();
    await panel.evaluate(async () => {
      const { mbt_settings_v1: s } = await chrome.storage.local.get('mbt_settings_v1');
      await chrome.storage.local.set({ mbt_settings_v1: { ...s, pageTranslationMode: 'ai_first' } });
    });
    await expect(warning).toBeVisible();

    await expect(panel.locator('#chk-page-translation-include-study')).toHaveCount(0);
    await expect(panel.locator('#chk-page-translation-cache')).toHaveCount(0);
    await expect(panel.locator('#btn-clear-translation-cache')).toBeAttached();
    const ctx = panel.locator('#inp-page-translation-context');
    await expect(ctx).toHaveAttribute('maxlength', '1500');

    // Production builds keep user-facing model and key controls unavailable.
    await panel.locator('#top-tab-translate').click();
    await worker.evaluate(() => chrome.runtime.sendMessage({
      type: 'SETTINGS_FOCUS_REQUESTED',
      section: 'ai'
    }));
    await expect(panel.locator('#top-panel-settings')).toBeVisible();
    await expect(panel.locator('#ai-settings')).toHaveCount(0);
    await expect(panel.locator('#inp-api-key')).toHaveCount(0);

    // Verify SETTINGS_FOCUS_REQUESTED opens page translation settings and focuses mode select
    await worker.evaluate(() => chrome.runtime.sendMessage({
      type: 'SETTINGS_FOCUS_REQUESTED',
      section: 'page_translation'
    }));
    await expect(panel.locator('#translation-settings')).toHaveJSProperty('open', true);
    await expect(mode).toBeFocused();

    await panel.close();
  });

  test('TranslationCard renders 3-section AI output in light/dark themes and unclipped local action bar', async () => {
    const hosted = await launchHostedFixture(['http://127.0.0.1/*']);
    try {
      const { context, remoteRequests } = hosted;
      const worker = context.serviceWorkers()[0];
      await worker.evaluate(async () => {
        const { mbt_settings_v1: settings } = await chrome.storage.local.get('mbt_settings_v1');
        await chrome.storage.local.set({
          mbt_settings_v1: {
            ...settings,
            pageTranslationMode: 'ai_first',
            pageOnlineConsent: true,
            pageHostedConsent: true,
            pageConsentOrigin: 'https://fixture.workers.dev',
            pageTranslationIncludeStudy: true,
            pageTranslationCacheEnabled: false,
            localOnlySites: []
          }
        });

        const originalFetch = globalThis.fetch;
        const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);

        globalThis.fetch = async (input, init) => {
          if (String(input).startsWith('https://fixture.workers.dev/v1/ai/translate')) {
            return Response.json({
              ok: true,
              translatedText: 'Ngành bán dẫn của Đài Loan phát triển rất nhanh.',
              vocab: [
                { word: '半導體', pinyin: 'bàn dǎo tǐ', meaning: 'chất bán dẫn' },
                { word: '發展', pinyin: 'fā zhǎn', meaning: 'phát triển' }
              ],
              nuance: 'Nhấn mạnh tốc độ tăng trưởng vượt trội.'
            });
          }
          if (String(input).startsWith('chrome-extension:')) return originalFetch(input, init);
          throw new Error('Unexpected provider');
        };

        chrome.runtime.sendMessage = (async (msg: { type?: string; requestId?: string; text?: string }) => {
          if (msg?.type === 'OFFSCREEN_TRANSLATE_PAGE' || msg?.type === 'SIDEPANEL_LOCAL_TRANSLATE') {
            return {
              ok: true,
              requestId: msg.requestId ?? 'e2e-local',
              sourceText: msg.text ?? '',
              translatedText: 'Bản dịch trên thiết bị.',
              provider: 'local_translator',
              providerLabel: 'Local Translator (Trên thiết bị)',
              sourceLanguage: 'zh-Hant',
              targetLanguage: 'vi'
            };
          }
          return originalSendMessage(msg as Parameters<typeof chrome.runtime.sendMessage>[0]);
        }) as typeof chrome.runtime.sendMessage;

      });
      const page = await context.newPage();
      await page.setViewportSize({ width: 420, height: 760 });
      await page.emulateMedia({ colorScheme: 'light' });
      await page.goto(`${server.baseUrl}/fixture.html`, { waitUntil: 'domcontentloaded' });
      await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached' });

      // 1. Trigger 3-section Gemini TranslationCard in light theme
      await page.locator('#passage-text').evaluate((el) => {
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.selectAllChildren(el);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 160, clientY: 120 }));
      });
      await page.locator('.mbt-selection-trigger').click();

      const card = page.locator('.mbt-tr-card');
      await expect(card).toBeVisible();
      await expect(card).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await expect(card.locator('.mbt-tr-output')).toContainText('Ngành bán dẫn của Đài Loan');

      const vocabRows = card.locator('.mbt-tr-vocab-row');
      await expect(vocabRows).toHaveCount(2);
      const firstSave = vocabRows.first().locator('.mbt-tr-vocab-save');
      await firstSave.click();
      await expect(firstSave).toBeDisabled();
      await expect(firstSave).toHaveText(/Saved|Đã lưu/);

      const nuance = card.locator('.mbt-tr-nuance');
      await expect(nuance).toBeVisible();
      await expect(nuance).toContainText('Nhấn mạnh tốc độ tăng trưởng vượt trội.');

      // 2. Verify dark theme styling across card and nuance callout
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(card).toHaveCSS('background-color', 'rgb(15, 23, 42)');
      await expect(nuance).toHaveCSS('background-color', 'rgb(12, 42, 62)');
      await expect(vocabRows).toHaveCount(2);
      await expect(card.locator('.mbt-tr-output')).toBeVisible();

      // 3. Switch to auto_local and verify Local Translator action bar fits without clipping
      await page.keyboard.press('Escape');
      await expect(card).toBeHidden();
      await worker.evaluate(async () => {
        const { mbt_settings_v1: settings } = await chrome.storage.local.get('mbt_settings_v1');
        await chrome.storage.local.set({
          mbt_settings_v1: {
            ...settings,
            pageTranslationMode: 'auto_local',
            pageOnlineConsent: true,
            pageTranslationCacheEnabled: false
          }
        });
      });

      await page.locator('#passage-text').evaluate((el) => {
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.selectAllChildren(el);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 160, clientY: 120 }));
      });
      await page.locator('.mbt-selection-trigger').click();
      await expect(card.locator('.mbt-tr-output')).toContainText('Bản dịch trên thiết bị.');
      await expect(card.locator('.mbt-tr-ai-btn')).toBeVisible();
      await expect(card.locator('.mbt-tr-prioritize-ai-btn')).toBeVisible();

      const actionBarBounds = await card.evaluate((cardEl) => {
        const cr = cardEl.getBoundingClientRect();
        const btns = Array.from(cardEl.querySelectorAll<HTMLButtonElement>('.mbt-tr-actions button')).filter(
          (b) => !b.hidden
        );
        return btns.map((b) => {
          const br = b.getBoundingClientRect();
          return {
            cls: b.className,
            clippedLeft: br.left < cr.left - 1,
            clippedRight: br.right > cr.right + 1,
            width: br.width
          };
        });
      });
      expect(actionBarBounds.length).toBeGreaterThanOrEqual(4);
      for (const b of actionBarBounds) {
        expect(b.clippedLeft, `${b.cls} clipped left`).toBe(false);
        expect(b.clippedRight, `${b.cls} clipped right`).toBe(false);
        expect(b.width).toBeGreaterThan(0);
      }

      expect(remoteRequests).toEqual([]);
    } finally {
      await hosted.close();
    }
  });

  test('fresh install on English Chromium defaults to English UI, Hán Việt off, and zero Vietnamese UI leaks', async () => {
    const cleanExt = await launchExtensionContext({ prefix: 'mbt-ext-en-defaults-' });
    try {
      const panel = await cleanExt.context.newPage();
      await panel.goto(`chrome-extension://${cleanExt.extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded'
      });
      await expect(panel.locator('#settings-search')).toHaveAttribute('aria-label', 'Search settings');

      const stored = await panel.evaluate(async () => {
        const { mbt_settings_v1: settings } = await chrome.storage.local.get('mbt_settings_v1');
        return settings;
      });
      expect(stored?.uiLocale).toBe('en');
      expect(stored?.sourceLang).toBe('zh-TW');
      expect(stored?.targetLang).toBe('en');
      expect(stored?.cardHanViet).toBe(false);
      expect(stored?.readingAppearance?.translateHanViet).toBe(false);
      expect(stored?.readingAppearance?.captionHanViet).toBe(false);
      expect(stored?.youtube?.hanViet).toBe(false);

      const collectVietnameseLeaks = async (scopeLabel: string) =>
        panel.evaluate((label) => {
          // Strip intentional domain term "Hán Việt" and the "VI" switch button before scanning for VI diacritics.
          const viDiacriticRe =
            /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;
          const isVisible = (el: Element): boolean => {
            if (el.closest('[hidden]')) return false;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          };
          const clean = (raw: string) => raw.replace(/hán\s+việt/gi, '').trim();
          const isPinyinPreviewSample = (el: Element): boolean =>
            el.matches('#appearance-preview > span:first-child') ||
            Boolean(el.closest('#appearance-preview > span:first-child'));
          const leaks: string[] = [];

          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          let node: Node | null;
          while ((node = walker.nextNode())) {
            const parent = node.parentElement;
            if (!parent || ['SCRIPT', 'STYLE', 'OPTION'].includes(parent.tagName)) continue;
            if (!isVisible(parent) || isPinyinPreviewSample(parent)) continue;
            const text = clean(node.nodeValue || '');
            if (text && viDiacriticRe.test(text)) {
              leaks.push(`[${label} text] ${text}`);
            }
          }

          for (const el of document.querySelectorAll<HTMLElement>('[aria-label], [title], [placeholder]')) {
            if (!isVisible(el)) continue;
            for (const attr of ['aria-label', 'title', 'placeholder'] as const) {
              const value = clean(el.getAttribute(attr) || '');
              if (value && viDiacriticRe.test(value)) {
                leaks.push(`[${label} ${attr}] ${value}`);
              }
            }
          }

          for (const opt of document.querySelectorAll<HTMLOptionElement>('select option')) {
            const select = opt.closest('select');
            if (!select || !isVisible(select)) continue;
            const text = clean(opt.textContent || '');
            if (text && viDiacriticRe.test(text)) {
              leaks.push(`[${label} option] ${text}`);
            }
          }

          return [...new Set(leaks)];
        }, scopeLabel);

      const allLeaks: string[] = [];
      for (const tab of ['live', 'translate', 'vocabulary'] as const) {
        await panel.locator(`#top-tab-${tab}`).click();
        allLeaks.push(...(await collectVietnameseLeaks(`tab:${tab}`)));
      }

      // Open Translate History section and check for English chrome / zero VI leaks.
      await panel.locator('#top-tab-translate').click();
      const historyDetails = panel.locator('#history-panel');
      if ((await historyDetails.count()) > 0 && (await historyDetails.isVisible())) {
        allLeaks.push(...(await collectVietnameseLeaks('translate:history')));
      }

      // Expand every Settings group (Appearance preview, Advanced, AI / API Key Pool, etc.).
      await panel.locator('#top-tab-settings').click();
      await panel.evaluate(() => {
        for (const d of document.querySelectorAll<HTMLDetailsElement>('#top-panel-settings details')) {
          d.open = true;
        }
      });
      await expect(panel.locator('#appearance-preview')).toBeVisible();
      await expect(panel.locator('#ai-settings')).toHaveCount(0);
      allLeaks.push(...(await collectVietnameseLeaks('tab:settings-expanded')));

      // Also check History management panel opened via #manage-history.
      const manageHistory = panel.locator('#manage-history');
      if (await manageHistory.isVisible()) {
        await manageHistory.click();
        await expect(panel.locator('#history-enabled')).toBeVisible();
        allLeaks.push(...(await collectVietnameseLeaks('settings:history')));
      }

      expect(allLeaks).toEqual([]);
      expect(cleanExt.remoteRequests).toEqual([]);
      await panel.close();
    } finally {
      await cleanExt.close();
    }
  });

  test('offline English LookupPopup shows CC-CEDICT English meanings with zero remote calls and no Vietnamese examples', async () => {
    // Earlier layout checks deliberately change the card reading preferences.
    const fresh = await launchExtensionContext({ preGrantOrigins: ['http://127.0.0.1/*'] });
    try {
      const page = await fresh.context.newPage();
      await expect.poll(() => fresh.context.serviceWorkers()[0].evaluate(async () =>
        (await chrome.scripting.getRegisteredContentScripts({ ids: ['mbt-web-learning'] })).length
      )).toBe(1);
      await page.goto(`${server.baseUrl}/fixture.html`, { waitUntil: 'domcontentloaded' });
      await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached', timeout: 10_000 });

      const lookupPopup = page.locator('#mbt-web-learning-host .mbt-lookup');

      // 1. Alt+Hover on 潛力 -> English CC-CEDICT primary sense, no Vietnamese meanings/examples.
      const hoverTargetBox = await page.evaluate(() => {
        const p = document.getElementById('hover-target')!;
        const range = document.createRange();
        range.setStart(p.firstChild!, 0);
        range.setEnd(p.firstChild!, 1);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      await page.keyboard.down('Alt');
      await page.mouse.move(hoverTargetBox.x + 1, hoverTargetBox.y);
      await page.mouse.move(hoverTargetBox.x, hoverTargetBox.y);
      await expect(lookupPopup).toBeVisible({ timeout: 10_000 });
      await expect(lookupPopup).toContainText('潛力');
      await expect(lookupPopup).toContainText('qián lì');
      await expect(lookupPopup.locator('h4 .mbt-lookup-tag').first()).toHaveText('English definitions');

      const reading = lookupPopup.locator('.mbt-lookup-hanviet-value');
      await expect(reading).toBeHidden();
      await lookupPopup.locator('.mbt-lookup-hanviet > summary').click();
      await expect(reading).toBeVisible();
      await expect(reading).toHaveText('tiềm lực');

      const sensesText = await lookupPopup.locator('.mbt-lookup-result > ol').allTextContents();
      expect(sensesText.join(' ')).toMatch(/potential|capacity/i);
      expect(sensesText.join(' ')).not.toMatch(/tiềm lực/i);

      const lexicalSummary = lookupPopup.locator('.mbt-lookup-lexical-details > summary');
      await expect(lexicalSummary).toHaveText('Synonyms');
      await lexicalSummary.click();
      const lexicalText = await lookupPopup.locator('.mbt-lookup-lexical-details').innerText();
      expect(lexicalText).not.toMatch(/Attested examples|Ví dụ kiểm chứng|Tatoeba|Examples & Synonyms/i);
      expect(lexicalText).not.toMatch(
        /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i
      );

      await page.keyboard.up('Alt');
      await page.keyboard.press('Escape');
      await expect(lookupPopup).toBeHidden();

      // 2. Verify a second common word (銀行) also renders English CC-CEDICT primary sense without VI examples.
      const bankBox = await page.evaluate(() => {
        const p = document.getElementById('short-word')!;
        const range = document.createRange();
        range.setStart(p.firstChild!, 0);
        range.setEnd(p.firstChild!, 1);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      await page.keyboard.down('Alt');
      await page.mouse.move(bankBox.x + 1, bankBox.y);
      await page.mouse.move(bankBox.x, bankBox.y);
      await expect(lookupPopup).toBeVisible({ timeout: 10_000 });
      await expect(lookupPopup.locator('h4 .mbt-lookup-tag').first()).toHaveText('English definitions');
      const bankSenses = await lookupPopup.locator('.mbt-lookup-result > ol').allTextContents();
      expect(bankSenses.join(' ')).toMatch(/\bbank\b/i);
      expect(bankSenses.join(' ')).not.toMatch(/ngân hàng/i);
      await expect(lookupPopup.locator('.mbt-lookup-lexical-details > summary')).toHaveText('Synonyms');
      await page.keyboard.up('Alt');

      expect(fresh.remoteRequests).toEqual([]);
    } finally {
      await fresh.close();
    }
  });

  test('switches Translation Pair (zh-TW ↔ en / zh-CN) across Translate quick switcher, Settings, and non-Chinese Selection Lookup', async () => {
    const worker = context.serviceWorkers()[0];
    const previous = await worker.evaluate(async () => {
      const { mbt_settings_v1: settings } = await chrome.storage.local.get('mbt_settings_v1');
      const originalFetch = globalThis.fetch;
      Object.assign(globalThis, {
        restorePairE2E: () => {
          globalThis.fetch = originalFetch;
        }
      });
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('translate.googleapis.com')) {
          const parsed = new URL(url);
          const tl = (parsed.searchParams.get('tl') || '').toLowerCase();
          if (tl === 'zh-cn') {
            return Response.json([[['半导体研究推动全球创新。']]]);
          }
          if (tl === 'zh-tw') {
            return Response.json([[['半導體研究推動全球創新。']]]);
          }
          return Response.json([[['Translated English output.']]]);
        }
        return originalFetch(input, init);
      };
      await chrome.storage.local.set({
        mbt_settings_v1: {
          ...settings,
          sourceLang: 'zh-TW',
          targetLang: 'en',
          pageOnlineConsent: true,
          pageTranslationMode: 'google_first',
          pageTranslationCacheEnabled: false
        }
      });
      return settings;
    });

    const panel = await context.newPage();
    const page = await context.newPage();
    try {
      // 1. Verify Side Panel Translate quick switcher, swap button, auto-swap, and Settings sync.
      await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
      await panel.locator('#top-tab-translate').click();

      const quickSrc = panel.locator('#sel-translate-source-lang');
      const quickTgt = panel.locator('#sel-translate-target-lang');
      const swapBtn = panel.locator('#btn-translate-swap-langs');
      const settingsSrc = panel.locator('#sel-source-lang');
      const settingsTgt = panel.locator('#sel-target-lang');

      await expect(quickSrc).toHaveValue('zh-TW');
      await expect(quickTgt).toHaveValue('en');

      // Swap zh-TW -> en to en -> zh-TW
      await swapBtn.click();
      await expect(quickSrc).toHaveValue('en');
      await expect(quickTgt).toHaveValue('zh-TW');
      await expect(settingsSrc).toHaveValue('en');
      await expect(settingsTgt).toHaveValue('zh-TW');

      // Duplicate non-auto selection triggers auto-swap (target -> 'en' swaps source back to 'zh-TW')
      await quickTgt.selectOption('en');
      await expect(quickSrc).toHaveValue('zh-TW');
      await expect(quickTgt).toHaveValue('en');
      await expect(settingsSrc).toHaveValue('zh-TW');
      await expect(settingsTgt).toHaveValue('en');

      // 2. Non-Chinese webpage selection is suppressed when sourceLang is zh-TW.
      await page.goto(`${server.baseUrl}/en-fixture.html`, { waitUntil: 'domcontentloaded' });
      await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached', timeout: 10_000 });
      const trigger = page.locator('#mbt-web-learning-host .mbt-selection-trigger');
      const lookupPopup = page.locator('#mbt-web-learning-host .mbt-lookup');
      const card = page.locator('#mbt-web-learning-host .mbt-tr-card');

      const selectElement = async (selector: string) => {
        await page.locator(selector).evaluate((el) => {
          const sel = window.getSelection()!;
          sel.removeAllRanges();
          sel.selectAllChildren(el);
          const rect = el.getBoundingClientRect();
          document.dispatchEvent(
            new MouseEvent('mouseup', {
              bubbles: true,
              clientX: rect.left + Math.min(rect.width, 80),
              clientY: rect.top + rect.height / 2
            })
          );
        });
      };

      await selectElement('#en-passage');
      await page.waitForTimeout(200);
      await expect(trigger).toBeHidden();

      // 3. Switch to en -> zh-TW via Translate quick switcher: English selection works, noise suppressed, Alt+Hover still Chinese-only.
      await swapBtn.click();
      await expect(quickSrc).toHaveValue('en');
      await expect(quickTgt).toHaveValue('zh-TW');

      for (const noisy of ['#en-url', '#en-number', '#en-single']) {
        await selectElement(noisy);
        await page.waitForTimeout(150);
        await expect(trigger, `noisy selection ${noisy}`).toBeHidden();
      }

      // Alt+Hover over English text must NOT open LookupPopup.
      const enBox = await page.locator('#en-passage').boundingBox();
      await page.keyboard.down('Alt');
      await page.mouse.move(enBox!.x + 20, enBox!.y + enBox!.height / 2);
      await page.waitForTimeout(200);
      await expect(lookupPopup).toBeHidden();
      await page.keyboard.up('Alt');

      // Valid English passage opens TranslationCard with lang="zh-Hant", no Chinese annotations or Sentence Analysis.
      await selectElement('#en-passage');
      await expect(trigger).toBeVisible({ timeout: 5_000 });
      await trigger.click();
      await expect(card).toBeVisible({ timeout: 5_000 });
      await expect(card.locator('.mbt-tr-source')).toContainText('Semiconductor research drives global innovation.');
      await expect(card.locator('.mbt-tr-source [data-pinyin]')).toHaveCount(0);
      await expect(card.locator('.mbt-tr-source [data-han-viet]')).toHaveCount(0);
      await expect(card.locator('.mbt-tr-output')).toHaveAttribute('lang', 'zh-Hant');
      await expect(card.locator('.mbt-tr-output')).toContainText('半導體研究推動全球創新。');
      await expect(card.locator('.mbt-tr-analysis li')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(card).toBeHidden();

      // 4. Switch target to zh-CN -> Settings syncs, TranslationCard outputs Simplified Chinese with lang="zh-Hans".
      await quickTgt.selectOption('zh-CN');
      await expect(settingsSrc).toHaveValue('en');
      await expect(settingsTgt).toHaveValue('zh-CN');

      await selectElement('#en-passage');
      await expect(trigger).toBeVisible({ timeout: 5_000 });
      await trigger.click();
      await expect(card).toBeVisible({ timeout: 5_000 });
      await expect(card.locator('.mbt-tr-output')).toHaveAttribute('lang', 'zh-Hans');
      await expect(card.locator('.mbt-tr-output')).toContainText('半导体研究推动全球创新。');
      await page.keyboard.press('Escape');

      expect(remoteRequests).toEqual([]);
    } finally {
      await page.close();
      await panel.close();
      await worker.evaluate(async (settings) => {
        (globalThis as typeof globalThis & { restorePairE2E?: () => void }).restorePairE2E?.();
        if (settings) await chrome.storage.local.set({ mbt_settings_v1: settings });
        else await chrome.storage.local.remove('mbt_settings_v1');
      }, previous);
    }
  });
});

test.describe('v2.3 UX Polish E2E Suite', () => {
  test('auto-opens guide.html once on fresh install and exposes 4-tab Gemini Translate Side Panel', async () => {
    const hosted = await launchHostedFixture([], { closeGuideTab: false });
    try {
      expect(await hosted.guideTabOpened).toBe(true);
      const guideUrl = `chrome-extension://${hosted.extensionId}/guide.html`;
      await expect
        .poll(() => hosted.context.pages().filter((p) => p.url() === guideUrl).length)
        .toBe(1);

      const panel = await hosted.context.newPage();
      await panel.goto(`chrome-extension://${hosted.extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded'
      });

      // 4-tab Side Panel without Dictionary tab
      await expect(panel.locator('.top-tab')).toHaveCount(4);
      await expect(panel.locator('#top-tab-dictionary')).toHaveCount(0);

      // Top consent banner visible before approval with Gemini Translate copy
      const topBanner = panel.locator('#gemini-consent-top-banner');
      const settingsRow = panel.locator('#gemini-consent-settings-row');
      await expect(topBanner).toBeVisible();
      await expect(panel.locator('#btn-allow-gemini-translate')).toContainText('Gemini Translate');
      await expect(settingsRow).toBeHidden();

      // Grant via top banner -> moves beneath Settings
      await panel.locator('#btn-allow-gemini-translate').click();
      await expect(topBanner).toBeHidden();
      await panel.locator('#top-tab-settings').click();
      await expect(settingsRow).toBeVisible();
      await expect(panel.locator('#unified-online-consent')).toBeChecked();

      // Study/cache checkboxes removed while Clear Cache remains
      await expect(panel.locator('#chk-page-translation-include-study')).toHaveCount(0);
      await expect(panel.locator('#chk-page-translation-cache')).toHaveCount(0);
      await expect(panel.locator('#btn-clear-translation-cache')).toBeAttached();
      await expect(panel.locator('#sel-page-translation-mode option[value="ai_first"]')).toHaveText('Gemini Translate');

      await panel.close();
    } finally {
      await hosted.close();
    }
  });

  test('copies single-line Chinese without newlines or Pinyin under active Reading Mode', async () => {
    const targetSentence = '妳必須接受你很可愛很漂亮這件事';
    const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="UTF-8" /></head>
      <body style="font-size:20px;padding:24px"><p id="copy-target">${targetSentence}</p></body></html>`;
    const server = await startFixtureServer(html);
    const ext = await launchExtensionContext({ preGrantOrigins: ['http://127.0.0.1/*'] });
    try {
      await ext.context.grantPermissions(['clipboard-read', 'clipboard-write'], {
        origin: server.baseUrl
      });
      const worker = ext.context.serviceWorkers()[0];
      await expect
        .poll(() =>
          worker.evaluate(async () =>
            (await chrome.scripting.getRegisteredContentScripts({ ids: ['mbt-web-learning'] })).length
          )
        )
        .toBe(1);
      const page = await ext.context.newPage();
      await page.goto(`${server.baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached', timeout: 10_000 });

      for (const mode of ['pinyin', 'both', 'pinyin_char'] as const) {
        await worker.evaluate(async (readingMode) => {
          const { mbt_settings_v1: s } = await chrome.storage.local.get('mbt_settings_v1');
          await chrome.storage.local.set({
            mbt_settings_v1: { ...s, siteReadingModes: { '127.0.0.1': readingMode } }
          });
        }, mode);
        await expect(page.locator('#copy-target ruby[data-mbt-reading="1"]').first()).toBeVisible({
          timeout: 10_000
        });
        await page.locator('#copy-target').evaluate((el) => {
          const sel = window.getSelection()!;
          sel.removeAllRanges();
          sel.selectAllChildren(el);
        });
        await page.keyboard.press('Control+c');
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toBe(targetSentence);
      }
      await page.close();
    } finally {
      await ext.close();
      await server.close();
    }
  });

  test('Threads-like DOM saves clean 我愛你 contextSentence to Vocabulary without sibling button text', async () => {
    const threadsHtml = `<!doctype html><html lang="zh-Hant"><head><meta charset="UTF-8" /></head>
      <body style="font-family:system-ui;padding:24px">
        <article>
          <div>
            <span id="post-text">我愛你</span>
            <button type="button">Translate</button>
            <button type="button">Like 3.8K</button>
            <button type="button">Reply 2</button>
            <button type="button">Repost 590</button>
            <button type="button">Share 2K</button>
            <button type="button">Save</button>
            <button type="button">Follow</button>
          </div>
        </article>
      </body></html>`;
    const server = await startFixtureServer(threadsHtml);
    const ext = await launchExtensionContext({ preGrantOrigins: ['http://127.0.0.1/*'] });
    try {
      const worker = ext.context.serviceWorkers()[0];
      await expect
        .poll(() =>
          worker.evaluate(async () =>
            (await chrome.scripting.getRegisteredContentScripts({ ids: ['mbt-web-learning'] })).length
          )
        )
        .toBe(1);
      const page = await ext.context.newPage();
      await page.goto(`${server.baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached', timeout: 10_000 });

      await page.locator('#post-text').evaluate((el) => {
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.selectAllChildren(el);
        const rect = el.getBoundingClientRect();
        document.dispatchEvent(
          new MouseEvent('mouseup', {
            bubbles: true,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2
          })
        );
      });
      await page.locator('.mbt-selection-trigger').click();
      const lookup = page.locator('#mbt-web-learning-host .mbt-lookup');
      await expect(lookup).toBeVisible({ timeout: 10_000 });
      await expect(lookup.locator('.mbt-lookup-result')).toContainText('wǒ', { timeout: 10_000 });
      await expect(lookup.locator('.mbt-lookup-details')).toHaveCount(0);
      await lookup.locator('.mbt-lookup-save-vocab').click();
      await expect(lookup.locator('.mbt-lookup-save-vocab')).toHaveAttribute('aria-pressed', 'true');

      const panel = await ext.context.newPage();
      await panel.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
      await panel.locator('#top-tab-vocabulary').click();
      const card = panel.locator('#vocab-list .vocab-card').first();
      await expect(card).toBeVisible();
      await expect(card.locator('.vocab-details-btn')).toHaveCount(0);
      const stored = await panel.evaluate(async () => {
        const res = await chrome.runtime.sendMessage({ type: 'VOCABULARY_LIST' });
        return res?.items ?? [];
      });
      expect(stored.length).toBeGreaterThanOrEqual(1);
      expect(stored[0].contextSentence).toBe('我愛你');
      await panel.close();
      await page.close();
    } finally {
      await ext.close();
      await server.close();
    }
  });

  test('TranslationCard before consent shows Gemini Translate select + inline consent and syncs Side Panel on trusted click', async () => {
    const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="UTF-8" /></head>
      <body style="font-size:20px;padding:24px"><p id="sel-target">台灣的半導體產業發展非常迅速。</p></body></html>`;
    const server = await startFixtureServer(html);
    const hosted = await launchHostedFixture(['http://127.0.0.1/*']);
    try {
      const worker = hosted.context.serviceWorkers()[0];
      await worker.evaluate(async () => {
        const { mbt_settings_v1: s } = await chrome.storage.local.get('mbt_settings_v1');
        await chrome.storage.local.set({
          mbt_settings_v1: {
            ...s,
            uiLocale: 'vi',
            sourceLang: 'zh-TW',
            targetLang: 'vi',
            pageTranslationMode: 'ai_first',
            pageHostedConsent: false,
            pageOnlineConsent: false,
            captionOnlineConsent: false
          }
        });
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (input, init) => {
          if (String(input).startsWith('https://fixture.workers.dev/v1/ai/translate')) {
            return Response.json({
              ok: true,
              translatedText: 'Ngành bán dẫn Đài Loan phát triển rất nhanh.'
            });
          }
          if (String(input).startsWith('chrome-extension:')) return originalFetch(input, init);
          throw new Error('Unexpected fetch');
        };
      });
      await expect
        .poll(() =>
          worker.evaluate(async () =>
            (await chrome.scripting.getRegisteredContentScripts({ ids: ['mbt-web-learning'] })).length
          )
        )
        .toBe(1);

      const page = await hosted.context.newPage();
      await page.goto(`${server.baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await page.locator('#mbt-web-learning-host').waitFor({ state: 'attached', timeout: 10_000 });
      await page.locator('#sel-target').evaluate((el) => {
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.selectAllChildren(el);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 120, clientY: 40 }));
      });
      await page.locator('.mbt-selection-trigger').click();
      const card = page.locator('#mbt-web-learning-host .mbt-tr-card');
      await expect(card).toBeVisible();
      // Selection trigger stays hidden while the card is open for the same text
      await expect(page.locator('#mbt-web-learning-host .mbt-selection-trigger')).toBeHidden();
      await expect(card.locator('.mbt-tr-mode-select')).toHaveValue('ai_first');
      await expect(card.locator('.mbt-tr-consent')).toBeVisible();
      await expect(card.locator('.mbt-tr-error')).toBeHidden();
      const allowBtn = card.locator('.mbt-tr-allow-consent');
      await expect(allowBtn).toHaveText('Cho phép Gemini Translate');

      // Real trusted click grants unified consent and immediately translates
      await allowBtn.click();
      await expect(card.locator('.mbt-tr-output')).toContainText('Ngành bán dẫn Đài Loan phát triển rất nhanh.');
      await expect(card.locator('.mbt-tr-copy')).toHaveText('Sao chép');

      // Side Panel syncs unified consent state
      const panel = await hosted.context.newPage();
      await panel.goto(`chrome-extension://${hosted.extensionId}/sidepanel.html`);
      await expect(panel.locator('#gemini-consent-top-banner')).toBeHidden();
      await panel.locator('#top-tab-settings').click();
      await expect(panel.locator('#gemini-consent-settings-row')).toBeVisible();
      await expect(panel.locator('#unified-online-consent')).toBeChecked();
      await panel.close();
      await page.close();
    } finally {
      await hosted.close();
      await server.close();
    }
  });

  test('silent NotebookLM export for captions & vocabulary, Quizlet/Anki TSV copy, and collapsed backup', async () => {
    const ext = await launchExtensionContext();
    try {
      const nbUrl = 'https://notebook.google.com/notebook/e2e-test-123';

      const panel = await ext.context.newPage();
      await panel.addInitScript(() => {
        Object.assign(window, { __copiedText: '' });
        const origWrite = navigator.clipboard?.writeText?.bind(navigator.clipboard);
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              (window as typeof window & { __copiedText: string }).__copiedText = text;
              if (origWrite) await origWrite(text).catch(() => {});
            }
          }
        });
      });
      await panel.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
      await panel.evaluate(async (url) => {
        const { mbt_settings_v1: s } = await chrome.storage.local.get('mbt_settings_v1');
        await chrome.storage.local.set({
          mbt_settings_v1: {
            ...s,
            uiLocale: 'en',
            defaultNotebookUrl: url,
            vocabNotebookUrl: url
          },
          mbt_active_session_v1: {
            id: 'e2e-cap',
            meetingCode: 'e2e-cap',
            title: 'E2E Meeting',
            startedAt: 1000,
            updatedAt: 2000,
            segments: [
              {
                id: 'seg-1',
                meetingCode: 'e2e-cap',
                sourceText: '今天討論產品進度。',
                translatedText: 'Today we discuss product progress.',
                speaker: 'Host',
                status: 'done',
                timestamp: 1000,
                isFinal: true
              }
            ]
          }
        });
        await chrome.runtime.sendMessage({
          type: 'VOCABULARY_SAVE',
          item: {
            word: '顶美',
            simplified: '顶美',
            pinyin: 'dǐng měi',
            hanViet: 'đỉnh mỹ',
            meaning: 'Top-tier\tbeauty\nline2',
            contextSentence: '然后他们管这种叫“顶美”'
          }
        });
      }, nbUrl);
      await panel.reload();

      // 1. Vocabulary tab: collapsed backup, Quizlet/Anki 2-column TSV, silent NotebookLM export
      await panel.locator('#top-tab-vocabulary').click();
      await expect(panel.locator('#vocab-backup-details')).not.toHaveJSProperty('open', true);
      await panel.locator('#btn-vocab-copy-flashcards').click();
      await expect
        .poll(() => panel.evaluate(() => (window as typeof window & { __copiedText: string }).__copiedText))
        .toContain('顶美 (dǐng měi)\tTop-tier beauty line2');
      const tsv = await panel.evaluate(() => (window as typeof window & { __copiedText: string }).__copiedText);
      expect(tsv.split('\n')).toHaveLength(1);
      expect(tsv.split('\t')).toHaveLength(2);

      // Pre-create a Playwright-attached tab before chrome.tabs.create fires so Playwright's
      // route mock is already attached and no real request can leave the browser before interception.
      const runSilentExport = async (
        triggerClick: () => Promise<void>,
        statusLocator: ReturnType<typeof panel.locator>,
        expectedText: string
      ) => {
        const nbPage = await ext.context.newPage();
        await nbPage.route('https://notebook.google.com/**', async (route) => {
          await route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html><body>
              <h1>E2E Notebook</h1>
              <div role="dialog">
                <textarea id="nb-ta" style="width:300px;height:140px"></textarea>
                <button id="nb-insert" type="button">Insert</button>
              </div>
              <script>
                document.getElementById('nb-insert').addEventListener('click', () => {
                  window.__insertedText = document.getElementById('nb-ta').value;
                });
              </script>
            </body></html>`
          });
        });
        await nbPage.goto('about:blank');
        const worker = ext.context.serviceWorkers()[0];
        await worker.evaluate(async (targetUrl) => {
          const allTabs = await chrome.tabs.query({});
          const blankTab = allTabs.filter((t) => t.url === 'about:blank' && t.id != null).pop();
          const origCreate = chrome.tabs.create.bind(chrome.tabs);
          Object.assign(globalThis, { __restoreTabsCreate: () => { chrome.tabs.create = origCreate; } });
          chrome.tabs.create = (async (props: chrome.tabs.CreateProperties) => {
            if (props.url === targetUrl && blankTab?.id != null) {
              return chrome.tabs.update(blankTab.id, { url: targetUrl, active: true });
            }
            return origCreate(props);
          }) as typeof chrome.tabs.create;
        }, nbUrl);

        try {
          await triggerClick();
          await nbPage.waitForURL(nbUrl, { waitUntil: 'domcontentloaded' });
          await expect(statusLocator).toContainText(/NotebookLM|vocabulary|caption|source|added|pasted/i, {
            timeout: 15_000
          });
          await expect(nbPage.locator('#mbt-notebooklm-helper-host')).toHaveCount(0);
          await expect
            .poll(() =>
              nbPage.evaluate(() => (window as typeof window & { __insertedText?: string }).__insertedText ?? ''),
              { timeout: 15_000 }
            )
            .toContain(expectedText);
        } finally {
          await worker.evaluate(() => (globalThis as typeof globalThis & { __restoreTabsCreate?: () => void }).__restoreTabsCreate?.());
          await nbPage.close();
        }
      };

      await runSilentExport(
        () => panel.locator('#btn-vocab-send-notebooklm').click(),
        panel.locator('#vocab-status-notice'),
        '顶美'
      );

      // 2. Captions NotebookLM export: silent paste + Side Panel status
      await panel.locator('#top-tab-live').click();
      await panel.locator('[data-tab="export"]').click();
      await runSilentExport(
        () => panel.locator('#btn-send-notebooklm').click(),
        panel.locator('#export-status'),
        '今天討論產品進度。'
      );
      await panel.close();
    } finally {
      await ext.close();
    }
  });

  test('interactive 5-step guide.html runs end-to-end and saves 顶美 to real Vocabulary', async () => {
    const ext = await launchExtensionContext({ closeGuideTab: false });
    try {
      expect(await ext.guideTabOpened).toBe(true);
      const guideUrl = `chrome-extension://${ext.extensionId}/guide.html`;
      const guide = ext.context.pages().find((p) => p.url() === guideUrl) ?? (await ext.context.newPage());
      if (guide.url() !== guideUrl) await guide.goto(guideUrl);

      // Step 1: live states visible
      await expect(guide.locator('#guide-step-1')).toBeVisible();
      await expect(guide.locator('#guide-site-access-badge')).toBeVisible();
      await expect(guide.locator('#guide-consent-badge')).toBeVisible();

      // Step 2: default Pinyin on 顶美 sentence, selection reveals floating icon -> card + live shortcut strip
      await guide.locator('#guide-btn-next').click();
      await expect(guide.locator('#guide-step-2')).toBeVisible();
      await expect(guide.locator('#guide-pill-py')).toHaveAttribute('aria-pressed', 'true');
      await expect(guide.locator('#guide-sample-sentence')).toContainText('dǐng měi');
      await guide.locator('#guide-sample-sentence').evaluate((el) => {
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.selectAllChildren(el);
        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      await expect(guide.locator('#guide-floating-icon')).toBeVisible();
      await guide.locator('#guide-floating-icon').click();
      await expect(guide.locator('#guide-gemini-card')).toBeVisible();
      await expect(guide.locator('#guide-gemini-card')).toContainText('顶美');

      await guide.keyboard.down('Alt');
      await guide.keyboard.down('Shift');
      await expect(guide.locator('[data-keycap="alt"].active').first()).toBeVisible();
      await expect(guide.locator('[data-keycap="shift"].active').first()).toBeVisible();
      await guide.keyboard.up('Shift');
      await guide.keyboard.up('Alt');

      // Step 3: save 顶美 to real Vocabulary and confirm in Side Panel
      await guide.locator('#guide-btn-next').click();
      await expect(guide.locator('#guide-step-3')).toBeVisible();
      await guide.locator('#guide-step3-save-dingmei').click();
      await expect(guide.locator('#guide-step3-save-badge')).toContainText(/Saved|Đã lưu|已儲存/);

      const panel = await ext.context.newPage();
      await panel.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
      await panel.locator('#top-tab-vocabulary').click();
      await expect(panel.locator('#vocab-list .vocab-card')).toContainText('顶美');
      await panel.close();

      // Step 4 & Step 5 + Finish banner
      await guide.locator('#guide-btn-next').click();
      await expect(guide.locator('#guide-step-4')).toBeVisible();
      await guide.locator('#guide-btn-next').click();
      await expect(guide.locator('#guide-step-5')).toBeVisible();
      await guide.locator('#guide-btn-next').click();
      await expect(guide.locator('#guide-complete-banner')).toBeVisible();
    } finally {
      await ext.close();
    }
  });
});
