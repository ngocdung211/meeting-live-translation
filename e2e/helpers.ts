import { execFileSync } from 'node:child_process';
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
  options: { distDir?: string; prefix?: string; preGrantOrigins?: string[]; locale?: string } = {}
): Promise<ExtensionTestContext> {
  const sourceDistDir = options.distDir ?? DIST_DIR;
  if (!fs.existsSync(path.join(sourceDistDir, 'manifest.json'))) {
    throw new Error(`Built extension missing at ${sourceDistDir}. Run npm run build first.`);
  }

  // Optional test-only copy that pre-grants specified origins in host_permissions while leaving
  // content_scripts untouched so chrome.scripting.registerContentScripts is still exercised.
  let tempDistDir: string | null = null;
  let distDir = sourceDistDir;
  if (options.preGrantOrigins?.length) {
    tempDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbt-ext-dist-'));
    fs.cpSync(sourceDistDir, tempDistDir, { recursive: true });
    const manifestPath = path.join(tempDistDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      host_permissions?: string[];
    };
    const merged = new Set([...(manifest.host_permissions ?? []), ...options.preGrantOrigins]);
    manifest.host_permissions = Array.from(merged);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    distDir = tempDistDir;
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), options.prefix ?? 'mbt-ext-e2e-'));
  const remoteRequests: string[] = [];

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    locale: options.locale,
    args: [
      ...(options.locale ? ['--lang=' + options.locale] : []),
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
      if (tempDistDir && fs.existsSync(tempDistDir)) {
        fs.rmSync(tempDistDir, { recursive: true, force: true });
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

// Exercise the same production packaging path without replacing the release under test.
export async function launchHostedFixture(preGrantOrigins: string[] = []): Promise<ExtensionTestContext> {
  const root = fs.mkdtempSync(path.join(process.cwd(), '.duno-hosted-'));
  const distDir = path.join(root, 'dist');
  try {
    // A temp directory can live outside the workspace in a restricted Windows
    // runner where junction creation is denied. Copies keep this fixture fully
    // isolated while exercising the same production build entry point.
    for (const dir of ['src', 'public']) {
      fs.cpSync(path.resolve(dir), path.join(root, dir), { recursive: true });
    }
    execFileSync(process.execPath, [path.resolve('scripts/build.mjs'), '--profile=production'], {
      cwd: root,
      env: {
        ...process.env,
        NODE_PATH: path.resolve('node_modules'),
        DUNO_WORKER_ORIGIN: 'https://fixture.workers.dev'
      }
    });
    const ext = await launchExtensionContext({ distDir, preGrantOrigins });
    return {
      ...ext,
      async close() {
        try {
          await ext.close();
        } finally {
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    };
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
