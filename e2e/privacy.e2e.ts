import { expect, test } from '@playwright/test';
import { launchExtensionContext, launchHostedFixture } from './helpers';

test('upgrade keeps study choices and revoking Duno stops an in-flight translation', async () => {
  const ext = await launchHostedFixture();
  try {
    const worker = ext.context.serviceWorkers()[0];
    const permissions: string[] | undefined = await worker.evaluate(() => chrome.runtime.getManifest().host_permissions);
    expect(permissions?.filter(origin => origin.includes('workers.dev'))).toEqual([
      'https://fixture.workers.dev/*'
    ]);
    await worker.evaluate(async () => {
      const local = chrome.storage.local;
      await local.remove([
        'mbt_shared_readings_v21',
        'mbt_gemma4_clean_v10',
        'mbt_overlay_size_v2'
      ]);
      await local.set({
        mbt_settings_v1: {
          uiLocale: 'en',
          sourceLang: 'zh-TW',
          targetLang: 'en',
          hidePinyinThreshold: 150,
          geminiApiKey: 'synthetic-legacy-a',
          groqApiKey: 'synthetic-legacy-b',
          siteReadingModes: { 'example.org': 'off' },
          pageTranslationMode: 'ai_first',
          hostedAiBaseUrl: 'https://stale.workers.dev',
          pageOnlineConsent: true
        },
        mbt_known_words_v1: ['銀行']
      });
      const calls = { hosted: 0, other: 0, aborted: 0 };
      Object.assign(globalThis, { calls });
      const original = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        if (String(input).startsWith('chrome-extension:')) return original(input, init);
        if (!String(input).startsWith('https://fixture.workers.dev/')) {
          calls.other++;
          return new Response('', { status: 503 });
        }
        const headers = Object.fromEntries(new Headers(init?.headers));
        if (JSON.stringify([String(input), headers, init?.body]).includes('synthetic-legacy-')) {
          calls.other++;
          return new Response('', { status: 400 });
        }
        calls.hosted++;
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            calls.aborted++;
            reject(new DOMException('Cancelled', 'AbortError'));
          });
        });
      };
    });
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-settings').click();
    await page.reload();
    await page.locator('#top-tab-settings').click();
    await expect(page.locator('#hosted-unavailable')).toBeHidden();
    await expect(page.locator('#sel-page-translation-mode option[value="ai_first"]')).toBeEnabled();
    const consent = page.locator('#page-hosted-consent');
    await expect(consent).not.toBeChecked();
    await expect(page.locator('#caption-online-consent')).not.toBeChecked();
    const state = () =>
      worker.evaluate(async () => {
        const data = await chrome.storage.local.get(['mbt_settings_v1', 'mbt_known_words_v1']);
        return {
          dormant: data.mbt_settings_v1.geminiApiKey === 'synthetic-legacy-a' &&
            data.mbt_settings_v1.groqApiKey === 'synthetic-legacy-b' &&
            !data.mbt_settings_v1.geminiKeys,
          words: data.mbt_known_words_v1,
          mode: data.mbt_settings_v1.siteReadingModes['example.org'],
          threshold: data.mbt_settings_v1.hidePinyinThreshold,
          hosted: data.mbt_settings_v1.pageHostedConsent
        };
      });
    const counts = () =>
      worker.evaluate(
        () => (globalThis as typeof globalThis & { calls: Record<string, number> }).calls
      );
    await expect.poll(state).toMatchObject({ words: ['銀行'], mode: 'off', threshold: 150 });
    expect(await counts()).toEqual({ hosted: 0, other: 0, aborted: 0 });
    await consent.check();
    await expect.poll(state).toMatchObject({ hosted: true });
    await page.locator('#top-tab-translate').click();
    await page.fill('#inp-translate-source', '今天的天氣很好。');
    await page.locator('#btn-translate-local').click();
    await expect.poll(counts).toMatchObject({ hosted: 1 });
    await page.locator('#top-tab-settings').click();
    await consent.uncheck();
    await expect.poll(state).toMatchObject({ hosted: false, dormant: true });
    await expect.poll(counts, { timeout: 2500 }).toEqual({ hosted: 1, other: 0, aborted: 1 });
    await page.locator('#top-tab-translate').click();
    await expect(page.locator('#translate-loading-row')).toBeHidden();
    await expect(page.locator('#translate-result-card')).toBeHidden();
    expect(await counts()).toEqual({ hosted: 1, other: 0, aborted: 1 });
  } finally {
    await ext.close();
  }
});

test('Translate recovers from hosted 502 and quota exhaustion only with separate Google permission', async () => {
  const ext = await launchHostedFixture();
  try {
    const worker = ext.context.serviceWorkers()[0];
    await worker.evaluate(async () => {
      const local = chrome.storage.local;
      const { mbt_settings_v1 } = await local.get('mbt_settings_v1');
      await local.set({ mbt_settings_v1: {
        ...mbt_settings_v1, uiLocale: 'en', sourceLang: 'zh-TW', targetLang: 'en',
        pageTranslationMode: 'ai_first', pageHostedConsent: true,
        pageConsentOrigin: 'https://fixture.workers.dev', pageOnlineConsent: false
      } });
      const original = globalThis.fetch;
      const attempts: string[] = [];
      Object.assign(globalThis, { attempts });
      const statuses = [502, 502, 429];
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url.startsWith('chrome-extension:')) return original(input, init);
        if (url === 'https://fixture.workers.dev/v1/ai/translate') {
          const status = statuses.shift() ?? 500;
          attempts.push('hosted-' + status);
          return Response.json({ ok: false, code: status === 429 ? 'BUDGET_EXCEEDED' : 'UPSTREAM_ERROR' }, { status });
        }
        if (url.startsWith('https://translate.googleapis.com/')) {
          attempts.push('google');
          return Response.json([[['A sunny day.']]]);
        }
        attempts.push('unexpected');
        throw new Error('Unexpected network request');
      };
    });
    const attempts = () => worker.evaluate(() =>
      (globalThis as typeof globalThis & { attempts: string[] }).attempts);
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-translate').click();
    const input = page.locator('#inp-translate-source');
    const translate = page.locator('#btn-translate-local');
    await input.fill('晴天。');
    await translate.click();
    await expect(page.locator('#translate-error-box:visible, #translate-download-prompt:visible').first()).toBeVisible();
    await expect(input).toHaveValue('晴天。');
    await expect(page.locator('#translate-result-card')).toBeHidden();
    expect(await attempts()).toEqual(['hosted-502']);
    await page.locator('#top-tab-settings').click();
    const consent = page.locator('#page-online-consent');
    await expect(consent).not.toBeChecked();
    await consent.check();
    await expect.poll(() => worker.evaluate(async () =>
      (await chrome.storage.local.get('mbt_settings_v1')).mbt_settings_v1.pageOnlineConsent)).toBe(true);
    await page.locator('#top-tab-translate').click();
    for (const text of ['今天是晴天。', '天氣晴朗。']) {
      await input.fill(text);
      await translate.click();
      await expect(page.locator('#translate-output-text')).toHaveText('A sunny day.');
      await expect(page.locator('#lbl-translate-provider')).toContainText('Google Translate');
    }
    expect(await attempts()).toEqual(['hosted-502', 'hosted-502', 'google', 'hosted-429', 'google']);
  } finally {
    await ext.close();
  }
});

for (const deadline of [5000, 12000]) {
  test(`hosted timeout at ${deadline} ms shows an authorized fallback in Translate`, async () => {
    const ext = await launchHostedFixture();
    try {
      const worker = ext.context.serviceWorkers()[0];
      await worker.evaluate(async (ms) => {
        const local = chrome.storage.local;
        const { mbt_settings_v1 } = await local.get('mbt_settings_v1');
        await local.set({
          mbt_settings_v1: {
            ...mbt_settings_v1,
            sourceLang: 'zh-TW',
            targetLang: 'en',
            pageTranslationMode: 'ai_first',
            pageHostedConsent: true,
            pageConsentOrigin: 'https://fixture.workers.dev',
            pageOnlineConsent: true,
            hostedAiBaseUrl: 'https://stale.workers.dev'
          }
        });
        const original = globalThis.fetch;
        const events: string[] = [];
        Object.assign(globalThis, { events });
        globalThis.fetch = async (input, init) => {
          if (String(input).startsWith('chrome-extension:')) return original(input, init);
          if (String(input).startsWith('https://translate.googleapis.com/')) {
            events.push('fallback');
            return Response.json([[['A sunny day.']]]);
          }
          events.push('waiting');
          const pending = new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              events.push('aborted');
              reject(new DOMException('Cancelled', 'AbortError'));
            });
          });
          if (ms === 5000) return pending;
          return { ok: true, json: () => pending } as Response;
        };
      }, deadline);
      const page = await ext.context.newPage();
      await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
      await page.locator('#top-tab-translate').click();
      await page.fill('#inp-translate-source', '晴天。');
      const start = Date.now();
      await page.locator('#btn-translate-local').click();
      await expect(page.locator('#btn-translate-cancel')).toBeVisible();
      await expect(page.locator('#translate-output-text')).toHaveText('A sunny day.', {
        timeout: deadline + 3000
      });
      expect(Date.now() - start).toBeGreaterThanOrEqual(deadline - 100);
      await expect(page.locator('#lbl-translate-provider')).toContainText('Google Translate');
      expect(
        await worker.evaluate(() => (globalThis as typeof globalThis & { events: string[] }).events)
      ).toEqual(['waiting', 'aborted', 'fallback']);
    } finally {
      await ext.close();
    }
  });
}

test('offline first use keeps built-in word lookup available without a key', async () => {
  const ext = await launchExtensionContext();
  try {
    await ext.context.setOffline(true);
    const panel = await ext.context.newPage();
    await panel.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await panel.locator('#quick-skip').click();
    await expect(panel.locator('#quick-word')).toBeHidden();
    await panel.locator('#quick-start summary').click();
    await panel.locator('#quick-word').click();
    await expect(panel.locator('#dict-details-container')).toContainText('qián lì');
    const reading = panel.locator('.dict-hanviet-reading');
    await expect(reading).toBeHidden();
    await expect(panel.locator('.dict-char-preview').first()).not.toContainText('tiềm');
    await panel.locator('.dict-hanviet-box summary').click();
    await expect(reading).toBeVisible();
    await expect(reading).toHaveText('tiềm lực');
    await panel.locator('#top-tab-translate').click();
    await panel.locator('#btn-translate-remote').click();
    const configured = await panel.evaluate(() => chrome.runtime.getManifest().host_permissions
      ?.some((origin: string) => origin.endsWith('.workers.dev/*')));
    if (!configured) {
      const label = panel.locator('label[for="caption-online-consent"]');
      await expect(label).toContainText('Google Translate');
      await expect(label).not.toContainText(/Duno|Gemini/);
      await expect(panel.locator('#hosted-unavailable')).toBeVisible();
      await expect(panel.locator('#page-hosted-consent')).toBeDisabled();
      await expect(panel.locator('#sel-translation-mode')).toHaveValue('google_free');
      await expect(panel.locator('#sel-page-translation-mode option[value="ai_first"]')).toBeDisabled();
      await expect(panel.locator('#page-online-consent')).toBeEnabled();
    }
    await expect(panel.locator('#page-hosted-consent')).toBeVisible();
    await expect(panel.locator('#page-hosted-consent')).not.toBeChecked();
    await expect(panel.locator('#page-online-consent')).not.toBeChecked();
    expect(ext.remoteRequests).toEqual([]);
  } finally {
    await ext.close();
  }
});

test('a stalled language pack can be cancelled without losing the passage', async () => {
  const ext = await launchExtensionContext();
  try {
    const page = await ext.context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(window, 'Translator', {
        value: {
          availability: async () => 'downloadable',
          create: ({ signal }: { signal: AbortSignal }) =>
            new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
        }
      });
    });
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-translate').click();
    await page.fill('#inp-translate-source', '晴天。');
    await page.locator('#btn-translate-local').click();
    const download = page.locator('#btn-translate-download');
    await download.click();
    await expect(download).toBeDisabled();
    await expect(page.locator('#lbl-translate-loading')).toContainText(/Cancel|Huỷ|取消/i, {
      timeout: 15000
    });
    await page.locator('#btn-translate-cancel').click();
    await expect(page.locator('#inp-translate-source')).toHaveValue('晴天。');
    await expect(download).toBeEnabled();
    await expect(page.locator('#translate-loading-row')).toBeHidden();
    expect(ext.remoteRequests).toEqual([]);
  } finally {
    await ext.close();
  }
});

test('a failed vocabulary refresh after import never claims the list is empty', async () => {
  const ext = await launchExtensionContext({ locale: 'zh-TW' });
  try {
    await ext.context.setOffline(true);
    const page = await ext.context.newPage();
    await page.setViewportSize({ width: 340, height: 720 });
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-vocabulary').click();
    const empty = page.locator('#vocab-empty-state');
    const count = page.locator('#vocab-count-badge');
    await expect(empty).toBeVisible();
    await expect(count).toHaveText('0');
    await page.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      let failed = true;
      window.addEventListener('restore-reads', () => { failed = false; });
      Object.assign(chrome.runtime, {
        sendMessage(message: { type: string }) {
          if (failed && message.type === 'VOCABULARY_LIST') return Promise.resolve({ ok: false });
          return send(message);
        }
      });
    });
    const choose = page.waitForEvent('filechooser');
    await page.locator('#btn-vocab-import-choose').click();
    await (await choose).setFiles({
      name: 'study.csv', mimeType: 'text/csv',
      buffer: Buffer.from('word,pinyin,meaning\n學習,xué xí,study')
    });
    await page.locator('#btn-vocab-import-confirm').click();
    const status = page.locator('#vocab-load-status');
    await expect(status).toContainText('無法載入已儲存的字詞');
    await expect(empty).toBeHidden();
    await expect(count).toBeHidden();
    await expect(page.locator('#btn-vocab-retry')).toHaveText('再試一次');
    await page.locator('#btn-ui-lang').click();
    await expect(status).toContainText('Không thể tải từ đã lưu');
    await expect(page.locator('#btn-vocab-retry')).toHaveText('Thử lại');
    await expect(empty).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new Event('restore-reads')));
    await page.locator('#btn-vocab-retry').click();
    await expect(page.locator('.vocab-card')).toContainText('學習');
    await expect(count).toHaveText('1');
    await expect(count).toBeVisible();
    await expect(status).toBeHidden();
    expect(ext.remoteRequests).toEqual([]);
  } finally {
    await ext.close();
  }
});

test('offline vocabulary survives export, deletion, reimport and reopening', async () => {
  const ext = await launchExtensionContext();
  try {
    await ext.context.setOffline(true);
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-settings').click();
    const mode = page.locator('#sel-page-translation-mode');
    await mode.selectOption('local_only');
    await expect(mode).toBeEnabled();
    await page.locator('#top-tab-vocabulary').click();
    const cards = page.locator('#vocab-list .vocab-card');
    const importFile = async (name: string, mimeType: string, buffer: Buffer) => {
      const choose = page.waitForEvent('filechooser');
      await page.locator('#btn-vocab-import-choose').click();
      await (await choose).setFiles({ name, mimeType, buffer });
      await page.locator('#btn-vocab-import-confirm').click();
      await expect(cards).toHaveCount(1);
      await expect(cards).toContainText('學習');
    };
    const csv = 'word,traditional,simplified,pinyin,hanViet,meaning,contextSentence\n' +
      '學習,學習,学习,xué xí,học tập,học tập,我每天學習。';
    await importFile('study.csv', 'text/csv', Buffer.from(csv));
    await page.setViewportSize({ width: 340, height: 720 });
    await page.reload();
    await page.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      let first = true;
      Object.assign(chrome.runtime, {
        sendMessage(message: { type: string }) {
          if (first && message.type === 'VOCABULARY_LIST') {
            first = false;
            return new Promise((_, reject) =>
              window.addEventListener('fail-read', () => reject(new Error('fixture')), { once: true }));
          }
          return send(message);
        }
      });
    });
    await page.locator('#top-tab-vocabulary').click();
    await expect(page.locator('#vocab-empty-state')).toBeHidden();
    await expect(page.locator('#vocab-count-badge')).toBeHidden();
    const status = page.locator('#vocab-load-status');
    await expect(status).toHaveText('Loading saved words…');
    await expect(page.locator('#vocab-list')).toHaveAttribute('aria-busy', 'true');
    await page.evaluate(() => window.dispatchEvent(new Event('fail-read')));
    await expect(status).toHaveText('Couldn’t load your saved words.');
    await expect(page.locator('#vocab-list')).toHaveAttribute('aria-busy', 'false');
    const retry = page.locator('#btn-vocab-retry');
    await expect(retry).toBeVisible();
    await expect(page.locator('#vocab-empty-state')).toBeHidden();
    await retry.click();
    await expect(cards).toContainText('學習');
    await expect(status).toBeHidden();
    await expect(retry).toBeHidden();
    await expect(page.locator('#vocab-count-badge')).toHaveText('1');
    await expect(cards.locator('.vocab-hanviet')).toHaveCount(0);
    for (const format of ['json', 'csv']) {
      const downloading = page.waitForEvent('download');
      await page.locator('#btn-vocab-export-' + format).click();
      const stream = await (await downloading).createReadStream();
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk);
      const data = Buffer.concat(chunks);
      expect(data.toString()).toContain('我每天學習。');
      await cards.locator('.vocab-remove-btn').click();
      await expect(cards).toHaveCount(0);
      await importFile('study.' + format, format === 'json' ? 'application/json' : 'text/csv', data);
      await page.reload();
      await page.locator('#top-tab-vocabulary').click();
      await expect(cards).toHaveCount(1);
      await expect(cards).toContainText('xué xí');
    }
    await page.locator('#top-tab-settings').click();
    await page.locator('.reading-tabs button[data-view="card"]').click();
    await expect(mode).toHaveValue('local_only');
    await page.locator('#view-py').uncheck();
    await page.locator('#view-hv').check();
    await expect(page.locator('#view-hv')).toBeChecked();
    await page.locator('#top-tab-vocabulary').click();
    await expect(cards.locator('.vocab-hanviet')).toContainText('học tập');
    await expect(cards.locator('.vocab-pinyin')).toHaveCount(0);
    await page.reload();
    await page.locator('#top-tab-vocabulary').click();
    await expect(cards.locator('.vocab-hanviet')).toContainText('học tập');
    await expect(cards.locator('.vocab-pinyin')).toHaveCount(0);
    expect(ext.remoteRequests).toEqual([]);
  } finally {
    await ext.close();
  }
});

test('failed pack setup keeps a direct local retry and the original text', async () => {
  const ext = await launchExtensionContext();
  try {
    const page = await ext.context.newPage();
    await page.addInitScript(() => {
      let attempts = 0;
      Object.defineProperty(window, 'Translator', {
        value: {
          availability: async () => 'downloadable',
          create: async () => {
            if (++attempts === 1) throw new DOMException('Unavailable', 'NotSupportedError');
            return { translate: async () => 'Pack ready.', destroy() {} };
          }
        }
      });
    });
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-translate').click();
    await page.setViewportSize({ width: 320, height: 720 });
    await page.fill('#inp-translate-source', '潛力。');
    await page.locator('#btn-translate-local').click();
    const preview = page.locator('#offline-reading');
    const word = preview.locator('button').filter({ hasText: '潛力' });
    await expect(word).toContainText('qián lì');
    await word.press('Enter');
    await expect(preview.locator('[role=status]')).toContainText(/potential/i);
    await expect(page.locator('#translate-result-card')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.fill('#inp-translate-source', '晴天。');
    await expect(preview).toBeHidden();
    await expect(preview).not.toContainText('潛力');
    await page.locator('#btn-translate-local').click();
    const download = page.locator('#btn-translate-download');
    await download.click();
    await expect(page.locator('#translate-error-box')).toBeVisible();
    await expect(preview).toBeVisible();
    await expect(page.locator('#inp-translate-source')).toHaveValue('晴天。');
    await expect(page.locator('#lbl-local-translator-status')).toHaveText('Download failed');
    await expect(download).toHaveText('Retry download');
    const settings = page.locator('#btn-translate-open-settings');
    await expect(settings).toBeVisible();
    await settings.click();
    await expect(page.locator('#page-online-consent')).not.toBeChecked();
    await page.locator('#sel-page-translation-mode').selectOption('local_only');
    await expect(page.locator('#sel-page-translation-mode')).toBeEnabled();
    await page.locator('#top-tab-translate').click();
    await expect(settings).toBeHidden();
    await expect(page.locator('#inp-translate-source')).toHaveValue('晴天。');
    await expect(download).toBeVisible();
    await download.click();
    await expect(page.locator('#translate-output-text')).toHaveText('Pack ready.');
    await expect(preview).toBeHidden();
    expect(ext.remoteRequests).toEqual([]);
  } finally {
    await ext.close();
  }
});

test('Traditional Chinese first use localizes the language pair, study settings and empty vocabulary', async () => {
  const ext = await launchExtensionContext({ locale: 'zh-TW' });
  const { context } = ext;
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const panel = await context.newPage();
    await panel.setViewportSize({ width: 340, height: 720 });
    await panel.goto(new URL('sidepanel.html', worker.url()).href);
    await expect(panel.locator('#lbl-lang-pair')).toHaveText('繁體中文 → 英文');
    await panel.locator('#quick-word').click();
    const result = panel.locator('#dict-details-container');
    await expect(result).toContainText('qián lì');
    await expect(result).toContainText('英文釋義');
    await expect(result).toContainText('potential');
    await expect(result).toContainText('同義詞');
    await expect(result).toContainText('漢越音');
    await result.locator('.dict-char-summary').first().click();
    await expect(result).toContainText('筆畫數');
    await expect(result).not.toContainText(/Speak|Traditional|Simplified|Character breakdown|Noun/);
    expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBe(340);
    await panel.locator('#top-tab-vocabulary').click();
    await expect(panel.locator('#vocab-empty-state')).toContainText('尚未儲存');
    await expect(panel.locator('#known-settings summary')).toHaveText('已學會的字詞');
    await panel.locator('#top-tab-settings').click();
    await expect(panel.locator('#sel-source-lang option:checked')).toHaveText('繁體中文');
    await expect(panel.locator('label[for="inp-meeting-context"]')).toHaveText('會議主題與術語');
    await expect(panel.locator('#inp-meeting-context')).toHaveAttribute('placeholder', /專業術語（選填）/);
    await expect(panel.locator('#sel-sentences-per-block option')).toHaveText(['1 句', '2 句（建議）', '3 句', '4 句']);
    for (const id of ['sel-hide-pinyin-preset', 'sel-hide-lookup-preset']) {
      await expect(panel.locator(`#${id} option:checked`)).toHaveText('全部顯示');
    }
    await expect(panel.locator('[data-i18n="privacyGroup"]').first()).toHaveText('隱私權與資料');
    await expect(panel.locator('[data-i18n="secSiteAccess"]').first()).toHaveText('網站存取權限');
    await expect(panel.locator('[data-i18n="btnRevokeAllSites"]').first()).toHaveText('撤銷所有授權');
    await expect(panel.locator('#top-panel-settings')).not.toContainText(/Hard word|Hide familiar|Advanced settings/);
    expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBe(340);

    await worker.evaluate(() => {
      const original = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        if (String(input).startsWith('chrome-extension:')) return original(input, init);
        return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
      };
    });
    const mode = panel.locator('#sel-page-translation-mode');
    await mode.selectOption('google_first');
    await panel.locator('#page-online-consent').check();
    await expect(mode).toBeEnabled();
    await panel.locator('#top-tab-translate').click();
    await panel.fill('#inp-translate-source', '晴天。');
    await panel.locator('#btn-translate-local').click();
    await expect(panel.locator('#translate-error-text')).toContainText('翻譯服務忙碌中');
    await expect(panel.locator('#btn-translate-error-retry')).toHaveText('再試一次');
    await expect(panel.locator('#inp-translate-source')).toHaveValue('晴天。');
    expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBe(340);
  } finally {
    await ext.close();
  }
});

test('a saved endpoint cannot redirect a production translation', async () => {
  const ext = await launchExtensionContext();
  try {
    const worker = ext.context.serviceWorkers()[0];
    await worker.evaluate(async () => {
      const local = chrome.storage.local;
      const { mbt_settings_v1 } = await local.get('mbt_settings_v1');
      await local.set({ mbt_settings_v1: {
        ...mbt_settings_v1, pageHostedConsent: true, pageOnlineConsent: false,
        hostedAiBaseUrl: 'https://stale.workers.dev', pageTranslationMode: 'ai_first'
      } });
      const original = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        if (String(input).startsWith('chrome-extension:')) return original(input, init);
        if (String(input).startsWith('https://stale.workers.dev/')) {
          await local.set({ staleEndpointAttempt: true });
        }
        return new Response('', { status: 503 });
      };
    });
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-translate').click();
    await page.fill('#inp-translate-source', '晴天。');
    await page.locator('#btn-translate-local').click();
    await expect(page.locator('#translate-error-box:visible,#translate-download-prompt:visible,#translate-result-card:visible').first()).toBeVisible();
    expect(await worker.evaluate(async () =>
      (await chrome.storage.local.get('staleEndpointAttempt')).staleEndpointAttempt
    )).toBeUndefined();
  } finally {
    await ext.close();
  }
});

test('failed privacy writes restore saved consent and warn before retry', async () => {
  const ext = await launchHostedFixture();
  try {
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-settings').click();
    const caption = page.locator('#caption-online-consent');
    const google = page.locator('#page-online-consent');
    const duno = page.locator('#page-hosted-consent');
    const mode = page.locator('#sel-page-translation-mode');
    const error = page.locator('#consent-save-error');
    for (const field of [caption, google, duno]) await field.check();
    await expect.poll(() => page.evaluate(async () => {
      const { mbt_settings_v1: s } = await chrome.storage.local.get('mbt_settings_v1');
      return [s.captionOnlineConsent, s.pageOnlineConsent, s.pageHostedConsent];
    })).toEqual([true, true, true]);
    await page.evaluate(() => {
      const local = chrome.storage.local;
      const save = local.set.bind(local);
      let failures = 4;
      local.set = (async (items: Record<string, unknown>) => {
        if (items.mbt_settings_v1 && failures-- > 0) throw new Error('Synthetic storage failure');
        await save(items);
      }) as typeof local.set;
    });
    for (const field of [caption, google, duno]) {
      await field.click();
      await expect(error).toBeVisible();
      await expect(field).toBeChecked();
    }
    await mode.selectOption('local_only');
    await expect(mode).toHaveValue('auto_local');
    for (const field of [caption, google, duno]) await expect(field).toBeChecked();
    await mode.selectOption('local_only');
    await expect(error).toBeHidden();
    await page.reload();
    await page.locator('#top-tab-settings').click();
    await expect(mode).toHaveValue('local_only');
    for (const field of [caption, google, duno]) await expect(field).not.toBeChecked();
  } finally {
    await ext.close();
  }
});

test('archived summary needs confirmation and stays separate from the live meeting', async () => {
  const ext = await launchHostedFixture();
  try {
    const worker = ext.context.serviceWorkers()[0];
    await worker.evaluate(async () => {
      const meeting = (id: string) => ({
        id, meetingCode: id, title: id, startedAt: 1000, updatedAt: 2000,
        segments: [{
          id, meetingCode: id, sourceText: id + ' example', translatedText: '',
          speaker: 'Host', status: 'local', timestamp: 1000, isFinal: true
        }]
      });
      await chrome.storage.local.set({
        mbt_settings_v1: { uiLocale: 'en' },
        mbt_active_session_v1: meeting('current'),
        mbt_session_archive_v1: [meeting('current'), meeting('previous')]
      });
      const sent: string[] = [];
      Object.assign(globalThis, { sent });
      const original = globalThis.fetch;
      globalThis.fetch = async (url, init) => {
        if (String(url).startsWith('chrome-extension:')) return original(url, init);
        sent.push(JSON.parse(String(init?.body)).text);
        return Response.json({ ok: true, translatedText: 'Previous summary' });
      };
    });
    const requests = () => worker.evaluate(() => (globalThis as any).sent);
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    const select = page.locator('#sel-export-session');
    const output = page.locator('#summary-output');
    const generate = page.locator('#btn-generate-summary');
    await page.locator('[data-tab="export"]').click();
    await select.selectOption('previous');
    let disclosure = '';
    page.once('dialog', dialog => {
      disclosure = dialog.message();
      return dialog.dismiss();
    });
    await generate.click();
    expect(disclosure).toContain('including captions kept on this device');
    expect(disclosure).toContain('Google reviewers');
    expect(await requests()).toEqual([]);
    page.once('dialog', dialog => dialog.accept());
    await generate.click();
    await expect(output).toHaveText('Previous summary');
    expect(await requests()).toEqual(['previous example']);
    expect(await worker.evaluate(async () =>
      (await chrome.storage.local.get('mbt_active_session_v1')).mbt_active_session_v1.id
    )).toBe('current');
    await select.selectOption('live');
    await expect(output).toBeHidden();
    await page.reload();
    await page.locator('[data-tab="export"]').click();
    await select.selectOption('previous');
    await expect(output).toBeVisible();
    await expect(output).toHaveText('Previous summary');
    await page.locator('#top-tab-settings').click();
    await page.locator('#sel-page-translation-mode').selectOption('local_only');
    await expect(page.locator('#sel-page-translation-mode')).toBeEnabled();
    await page.locator('#top-tab-live').click();
    await page.locator('[data-tab="export"]').click();
    await generate.click();
    await expect(output).toContainText('privacy settings');
    expect(await requests()).toEqual(['previous example']);
  } finally {
    await ext.close();
  }
});

test('changing the target language retires the old pack and translation but keeps the passage', async () => {
  const ext = await launchExtensionContext();
  try {
    // Playwright opens the panel document in a tab. Route local work to that
    // document so both language probes and translation use the same test API.
    await ext.context.serviceWorkers()[0].evaluate(() => {
      const contexts = chrome.runtime.getContexts.bind(chrome.runtime);
      Object.assign(chrome.runtime, {
        getContexts: (filter: chrome.runtime.ContextFilter) =>
          filter.contextTypes?.includes(chrome.runtime.ContextType.SIDE_PANEL)
            ? contexts({ documentUrls: [chrome.runtime.getURL('sidepanel.html')] })
            : contexts(filter)
      });
    });
    const page = await ext.context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(window, 'Translator', {
        value: {
          availability: async ({ targetLanguage }: { targetLanguage: string }) =>
            targetLanguage === 'en' ? 'downloadable' : 'available',
          create: async ({ targetLanguage, signal }: { targetLanguage: string; signal: AbortSignal }) => {
            if (targetLanguage === 'en') {
              document.body.dataset.pack = 'running';
              await new Promise((_, reject) => signal.addEventListener('abort', () => {
                document.body.dataset.pack = 'cancelled';
                reject(signal.reason);
              }));
            }
            return { translate: async () => 'Trời nắng.', destroy() {} };
          }
        }
      });
    });
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-translate').click();
    const input = page.locator('#inp-translate-source');
    const translate = page.locator('#btn-translate-local');
    const target = page.locator('#sel-translate-target-lang');
    await input.fill('晴天。');
    await translate.click();
    await page.locator('#btn-translate-download').click();
    await expect(page.locator('body')).toHaveAttribute('data-pack', 'running');
    await target.selectOption('vi');
    await expect(page.locator('body')).toHaveAttribute('data-pack', 'cancelled');
    await expect(page.locator('#translate-download-prompt')).toBeHidden();
    await expect(translate).toBeEnabled();
    await expect(page.locator('#sel-target-lang')).toHaveValue('vi');
    await translate.click();
    await expect(page.locator('#translate-output-text')).toHaveText('Trời nắng.');
    await target.selectOption('en');
    await expect(page.locator('#translate-result-card')).toBeHidden();
    await expect(input).toHaveValue('晴天。');
    expect(ext.remoteRequests).toEqual([]);
  } finally {
    await ext.close();
  }
});

test('Duno toolbar action opens the installed side panel', async () => {
  const { chromium } = await import('@playwright/test');
  const { DIST_DIR } = await import('./helpers');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', locale: 'en-US',
    args: ['--enable-unsafe-extension-debugging', '--disable-extensions-except=' + DIST_DIR,
      '--load-extension=' + DIST_DIR]
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    const page = context.pages()[0];
    await page.route(/^https?:/, route => route.fulfill({ contentType: 'text/html', body: '<p>晴天。</p>' }));
    await page.goto('http://127.0.0.1/');
    await expect.poll(() => worker.evaluate(async () => (await chrome.sidePanel.getPanelBehavior()).openPanelOnActionClick)).toBe(true);
    const browser = await context.browser()!.newBrowserCDPSession();
    const tabs = await browser.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    const tab = tabs.targetInfos.find(t => t.url === page.url())!;
    await browser.send('Extensions.triggerAction', { id, targetId: tab.targetId });
    await expect.poll(() => worker.evaluate(async () =>
      (await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.SIDE_PANEL] }))
        .map(item => item.documentUrl)
    )).toEqual([`chrome-extension://${id}/sidepanel.html`]);
    const title = await worker.evaluate(() => chrome.action.getTitle({}));
    expect(title).toMatch(/^Duno/);
    expect(title).toBe(await worker.evaluate(() => chrome.runtime.getManifest().name));
  } finally {
    await context.close();
  }
});

test('Google-only translation respects a rate limit across a manual retry', async () => {
  const ext = await launchExtensionContext();
  try {
    let worker = ext.context.serviceWorkers()[0];
    const intercept = () => worker.evaluate(() => {
      const original = globalThis.fetch;
      const observations: unknown[] = [];
      Object.assign(globalThis, { observations });
      globalThis.fetch = async (input, init) => {
        if (String(input).startsWith('chrome-extension:')) return original(input, init);
        const url = new URL(String(input));
        observations.push({
          host: url.hostname, credentials: init?.credentials, redirect: init?.redirect,
          onlySample: url.searchParams.get('q') === '晴天。'
        });
        return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
      };
    });
    await intercept();
    const calls = () => worker.evaluate(() => (globalThis as any).observations);
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-settings').click();
    const mode = page.locator('#sel-page-translation-mode');
    await mode.selectOption('google_first');
    const consent = page.locator('#page-online-consent');
    await consent.check();
    await expect(mode).toBeEnabled();
    await page.locator('#top-tab-translate').click();
    await page.fill('#inp-translate-source', '晴天。');
    expect(await calls()).toEqual([]);
    await page.locator('#btn-translate-local').click();
    const message = page.locator('#translate-error-text');
    await expect(message).toContainText('service is busy');
    await page.locator('#btn-translate-error-retry').click();
    await expect(page.locator('#translate-error-box')).toBeVisible();
    await expect(message).toContainText('service is busy');
    await expect(page.locator('#inp-translate-source')).toHaveValue('晴天。');
    expect(await calls()).toEqual([{
      host: 'translate.googleapis.com', credentials: 'omit', redirect: 'error', onlySample: true
    }]);

    expect(await worker.evaluate(async () => {
      const key = 'mbt_google_retry_at';
      const deadline = (await chrome.storage.session.get(key))[key];
      return Number.isFinite(deadline) && deadline > Date.now() &&
        (await chrome.storage.local.get(key))[key] === undefined;
    })).toBe(true);

    // Wake the worker with a local read before installing a new fetch interceptor.
    const cdp = await ext.context.newCDPSession(page);
    let stopped = false;
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      if (versions.some(v => v.scriptURL === worker.url() && v.runningStatus === 'stopped')) stopped = true;
    });
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await expect.poll(() => stopped).toBe(true);
    await page.evaluate(() => chrome.runtime.sendMessage({ type: 'GET_SESSION_ARCHIVE' }));
    worker = ext.context.serviceWorkers()[0];
    expect(await calls()).toBeUndefined();
    await intercept();
    await page.locator('#btn-translate-error-retry').click();
    await expect(page.locator('#translate-error-box')).toBeVisible();
    await expect(message).toContainText('service is busy');
    expect(await calls()).toEqual([]);
  } finally {
    await ext.close();
  }
});

test('revoking Google permission cancels an unknown word lookup without a mirror request', async () => {
  const ext = await launchExtensionContext();
  try {
    const worker = ext.context.serviceWorkers()[0];
    await worker.evaluate(() => {
      const original = globalThis.fetch;
      const events: string[] = [];
      Object.assign(globalThis, { events });
      globalThis.fetch = async (input, init) => {
        if (String(input).startsWith('chrome-extension:')) return original(input, init);
        events.push(new URL(String(input)).hostname);
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            events.push('aborted');
            reject(init.signal?.reason);
          });
        });
      };
    });
    const events = () => worker.evaluate(() => (globalThis as any).events);
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-settings').click();
    const consent = page.locator('#page-online-consent');
    await consent.check();
    await expect(consent).toBeEnabled();
    const lookup = page.evaluate(() => chrome.runtime.sendMessage({
      type: 'LOOKUP_WORD', word: '測試生詞甲乙丙'
    })).catch(() => null);
    await expect.poll(events).toEqual(['translate.googleapis.com']);
    await consent.uncheck();
    await expect.poll(events, { timeout: 3000 }).toEqual(['translate.googleapis.com', 'aborted']);
    expect((await lookup).ok).toBe(false);
    expect(await events()).toHaveLength(2);
  } finally {
    await ext.close();
  }
});

test('a changed hosted destination requires separate new page and caption permissions', async () => {
  const ext = await launchHostedFixture();
  try {
    const worker = ext.context.serviceWorkers()[0];
    await worker.evaluate(async () => {
      const local = chrome.storage.local;
      const { mbt_settings_v1 } = await local.get('mbt_settings_v1');
      await local.set({ mbt_settings_v1: {
        ...mbt_settings_v1, pageTranslationMode: 'ai_first', pageOnlineConsent: false,
        pageHostedConsent: true, pageConsentOrigin: 'https://previous.workers.dev',
        captionOnlineConsent: true, captionConsentOrigin: ''
      } });
      const original = globalThis.fetch;
      const hosts: string[] = [];
      Object.assign(globalThis, { hosts });
      globalThis.fetch = async (input, init) => {
        if (String(input).startsWith('chrome-extension:')) return original(input, init);
        hosts.push(new URL(String(input)).hostname);
        return Response.json({ ok: true, translatedText: 'A sunny day.' });
      };
    });
    const hosts = () => worker.evaluate(() => (globalThis as any).hosts);
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/sidepanel.html`);
    await page.locator('#top-tab-translate').click();
    await page.fill('#inp-translate-source', '晴天。');
    await page.locator('#btn-translate-local').click();
    await expect(page.locator('#translate-error-box:visible,#translate-download-prompt:visible,#translate-result-card:visible').first()).toBeVisible();
    expect(await hosts()).toEqual([]);
    await page.locator('#top-tab-settings').click();
    const hosted = page.locator('#page-hosted-consent');
    const caption = page.locator('#caption-online-consent');
    await expect(hosted).not.toBeChecked();
    await expect(caption).not.toBeChecked();
    await hosted.check();
    await expect(caption).toBeEnabled();
    await page.reload();
    await page.locator('#top-tab-settings').click();
    await expect(hosted).toBeChecked();
    await expect(caption).not.toBeChecked();
    await page.locator('#top-tab-translate').click();
    await page.fill('#inp-translate-source', '今天是晴天。');
    await page.locator('#btn-translate-local').click();
    await expect(page.locator('#translate-output-text')).toHaveText('A sunny day.');
    expect(await hosts()).toEqual(['fixture.workers.dev']);
  } finally {
    await ext.close();
  }
});
