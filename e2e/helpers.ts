import { chromium, type BrowserContext } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const DIST_DIR = path.resolve(process.cwd(), 'dist');

export function isAllowedLocalUrl(rawUrl: string): boolean {
  return (
    rawUrl.startsWith('http://127.0.0.1:') ||
    rawUrl.startsWith('http://localhost:') ||
    rawUrl.startsWith('chrome-extension://') ||
    rawUrl.startsWith('data:') ||
    rawUrl.startsWith('blob:') ||
    rawUrl === 'about:blank'
  );
}

export interface FixtureServer {
  baseUrl: string;
  close: () => Promise<void>;
}

export async function startFixtureServer(
  mainHtml: string,
  routes: Record<string, string> = {}
): Promise<FixtureServer> {
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    const body = routes[reqPath] ?? mainHtml;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind local fixture HTTP server');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

export interface ExtensionTestContext {
  context: BrowserContext;
  extensionId: string;
  userDataDir: string;
  remoteRequests: string[];
  close: () => Promise<void>;
}

/**
 * Launches headless Chromium (`channel: 'chromium'`) with the built unpacked extension
 * and blocks/records any unexpected remote network requests.
 */
export async function launchExtensionContext(
  options: { distDir?: string; prefix?: string } = {}
): Promise<ExtensionTestContext> {
  const distDir = options.distDir ?? DIST_DIR;
  if (!fs.existsSync(path.join(distDir, 'manifest.json'))) {
    throw new Error(`Built extension missing at ${distDir}. Run npm run build first.`);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), options.prefix ?? 'mbt-ext-e2e-'));
  const remoteRequests: string[] = [];

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`
    ]
  });

  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (!isAllowedLocalUrl(url)) {
      remoteRequests.push(url);
      await route.abort();
      return;
    }
    await route.continue();
  });

  context.on('request', (req) => {
    const url = req.url();
    if (!isAllowedLocalUrl(url)) {
      remoteRequests.push(url);
    }
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) {
    sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const extensionId = new URL(sw.url()).host;

  return {
    context,
    extensionId,
    userDataDir,
    remoteRequests,
    close: async () => {
      await context.close();
      if (fs.existsSync(userDataDir)) {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      }
    }
  };
}

export function buildTeamsCaptionFixtureHtml(speaker: string, text: string): string {
  return `<!doctype html><html><body>
    <div data-tid="closed-captions-renderer">
      <div data-tid="closed-caption-renderer-wrapper">
        <span data-tid="author">${speaker}</span>
        <span data-tid="closed-caption-text">${text}</span>
      </div>
    </div>
  </body></html>`;
}

export function buildZoomCaptionFixtureHtml(speaker: string, text: string): string {
  return `<!doctype html><html><body>
    <div class="live-transcription-subtitle__box">
      <span class="live-transcription-subtitle__speaker">${speaker}</span>
      <span class="live-transcription-subtitle__text">${text}</span>
    </div>
  </body></html>`;
}
