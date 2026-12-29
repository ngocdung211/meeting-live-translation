import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const rootDir = process.cwd();

function collectJsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJsFiles(fullPath));
    } else if (entry.name.endsWith('.js')) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('Build profiles: production vs development', () => {
  it('produces a production-only dist/ and ZIP without generativelanguage.googleapis.com host permission or direct-key runtime path', () => {
    execSync('node scripts/build.mjs', { cwd: rootDir, stdio: 'pipe' });

    const prodManifest = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'dist', 'manifest.json'), 'utf8')
    ) as { host_permissions: string[] };

    expect(prodManifest.host_permissions).not.toContain('https://generativelanguage.googleapis.com/*');
    expect(prodManifest.host_permissions).not.toContain('https://api.groq.com/*');
    expect(prodManifest.host_permissions).not.toContain('https://*.workers.dev/*');
    expect(prodManifest.host_permissions).toContain('https://meet.google.com/*');
    expect(prodManifest.host_permissions).toContain('https://translate.googleapis.com/*');

    const prodSidePanelHtml = fs.readFileSync(path.join(rootDir, 'dist', 'sidepanel.html'), 'utf8');
    expect(prodSidePanelHtml).not.toContain('id="ai-settings"');
    expect(prodSidePanelHtml).not.toContain('id="inp-api-key"');
    expect(prodSidePanelHtml).not.toContain('id="sel-live-model"');
    expect(prodSidePanelHtml).not.toMatch(/gemma|api[ -]key|gemini-vault-notice|sel-fallback-model/i);

    const jsFiles = collectJsFiles(path.join(rootDir, 'dist'));
    expect(jsFiles.length).toBeGreaterThan(0);
    for (const file of jsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('generativelanguage.googleapis.com/v1beta');
      expect(content).not.toMatch(/gemma-4-31b-it|inp-api-key|btn-save-key|Add key/);
      expect(content.includes('TEST_GEMINI_KEY'), path.basename(file)).toBe(false);
      expect(/Add your key|Gemini Remote Fallback|Verify your key|Google AI Studio billing|console\.groq\.com\/keys|(?:Gemini|Groq) API Key/i.test(content), path.basename(file)).toBe(false);
    }
  });

  it('produces an isolated dist-dev/ artifact with generativelanguage.googleapis.com host permission for local development', () => {
    execSync('node scripts/build.mjs --profile=development', { cwd: rootDir, stdio: 'pipe' });

    const devManifest = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'dist-dev', 'manifest.json'), 'utf8')
    ) as { host_permissions: string[] };

    expect(devManifest.host_permissions).toContain('https://generativelanguage.googleapis.com/*');
    expect(devManifest.host_permissions).toContain('https://api.groq.com/*');
    expect(devManifest.host_permissions).toContain('https://*.workers.dev/*');
    const devSidePanelHtml = fs.readFileSync(path.join(rootDir, 'dist-dev', 'sidepanel.html'), 'utf8');
    expect(devSidePanelHtml).toContain('id="ai-settings"');
    expect(devSidePanelHtml).toContain('id="inp-api-key"');

    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(
      fs.existsSync(path.join(rootDir, 'release', `meeting-live-translation-v${pkg.version}-dev.zip`))
    ).toBe(true);
  });
});
