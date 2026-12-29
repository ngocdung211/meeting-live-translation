// Exercise the real old extension and the extracted candidate in one disposable profile.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';

const baseline = '06670e17814b25b696c0942605578c4d2ed0bbc9';
const zip = path.resolve('release/meeting-live-translation-v2.2.0.zip');
const root = mkdtempSync(path.join(tmpdir(), 'duno-upgrade-'));
const dist = path.join(root, 'dist');
const profile = path.join(root, 'profile');
const preferences = {
  pinyinColor: '#127456', zhFontSize: 29, hidePinyinThreshold: 300,
  hideNativeCaptions: false, siteReadingModes: { 'example.org': 'off' }, cardHanViet: true
};
let extensionId;
let originalRecord;
async function check(phase) {
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, offline: true,
    args: ['--disable-extensions-except=' + dist, '--load-extension=' + dist]
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    extensionId ??= id;
    expect(id).toBe(extensionId);
    const version = await worker.evaluate(() => chrome.runtime.getManifest().version);
    expect(version).toBe(phase === 0 ? '2.1.0' : '2.2.0');
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/sidepanel.html`);
    await page.locator('#top-tab-vocabulary').click();
    if (!phase) {
      const csv = 'word,traditional,simplified,pinyin,hanViet,meaning,contextSentence\n' +
        '學習,學習,学习,xué xí,học tập,học tập,我每天學習。';
      const choose = page.waitForEvent('filechooser');
      await page.locator('#btn-vocab-import-choose').click();
      await (await choose).setFiles({ name: 'sample.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
      await page.locator('#btn-vocab-import-confirm').click();
    }
    const cards = page.locator('#vocab-list .vocab-card');
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText('學習');
    const downloading = page.waitForEvent('download');
    await page.locator('#btn-vocab-export-json').click();
    const stream = await (await downloading).createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const { items } = JSON.parse(Buffer.concat(chunks).toString());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      word: '學習', traditional: '學習', simplified: '学习', pinyin: 'xué xí',
      hanViet: 'học tập', meaning: 'học tập', contextSentence: '我每天學習。'
    });
    originalRecord ??= items[0];
    expect(items[0]).toEqual(originalRecord);
    if (!phase) {
      await worker.evaluate(async prefs => {
        const local = chrome.storage.local;
        const previous = (await local.get('mbt_settings_v1')).mbt_settings_v1;
        await local.set({ mbt_settings_v1: { ...previous, ...prefs }, mbt_known_words_v1: ['銀行'] });
      }, preferences);
    }
    await page.locator('#top-tab-settings').click();
    await expect(page.locator('#inp-pinyin-color')).toHaveValue(preferences.pinyinColor);
    await expect(page.locator('#inp-hide-pinyin')).toHaveValue('300');
    await expect(page.locator('#chk-hide-native')).not.toBeChecked();
    const state = await worker.evaluate(async keys => {
      const data = await chrome.storage.local.get(['mbt_settings_v1', 'mbt_known_words_v1']);
      const settings = data.mbt_settings_v1;
      return {
        prefs: Object.fromEntries(keys.map(key => [key, settings[key]])),
        known: data.mbt_known_words_v1,
        consent: [settings.captionOnlineConsent, settings.pageHostedConsent, settings.pageOnlineConsent]
          .some(Boolean)
      };
    }, Object.keys(preferences));
    expect(state).toEqual({ prefs: preferences, known: ['銀行'], consent: false });
    console.log({ phase, version, browser: context.browser().version(), preserved: true });
  } finally {
    await context.close();
  }
}

try {
  const archive = path.join(root, 'baseline.tar');
  execFileSync('git', ['archive', '--output=' + archive, baseline, 'public', 'src', 'scripts/build.mjs', 'package.json']);
  execFileSync('tar', ['-xf', archive], { cwd: root });
  symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'), 'dir');
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root });
  await check(0);
  renameSync(dist, path.join(root, 'previous'));
  execFileSync('unzip', ['-q', zip, '-d', dist]);
  await check(1);
  await check(2);
  await check(3);

  const clean = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, offline: true,
    args: ['--disable-extensions-except=' + dist, '--load-extension=' + dist]
  });
  try {
    const worker = clean.serviceWorkers()[0] ?? await clean.waitForEvent('serviceworker');
    const page = await clean.newPage();
    await page.goto(new URL('sidepanel.html', worker.url()).href);
    await page.locator('#quick-word').click();
    await expect(page.locator('#dict-details-container')).toContainText('qián lì');
    console.log('Clean extracted ZIP offline lookup passed');
  } finally {
    await clean.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
