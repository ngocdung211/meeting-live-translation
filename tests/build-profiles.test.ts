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
    expect(prodManifest.host_permissions).toContain('https://duno-ai-worker.caikhoa19.workers.dev/*');
    expect(prodManifest.host_permissions).not.toContain('https://*.workers.dev/*');
    expect(fs.readFileSync('dist/sidepanel.html','utf8')).not.toContain('id="inp-api-key"');
    expect(prodManifest.host_permissions).toContain('https://meet.google.com/*');
    expect(prodManifest.host_permissions).toContain('https://translate.googleapis.com/*');

    const jsFiles = collectJsFiles(path.join(rootDir, 'dist'));
    expect(jsFiles.length).toBeGreaterThan(0);
    for (const file of jsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('generativelanguage.googleapis.com/v1beta');
      if (file.includes('sidepanel') || file.includes(`${path.sep}chunks${path.sep}`)) {
        expect(content).not.toContain('TEST_GEMINI_KEY');
      }
    }
  });

  it('produces an isolated dist-dev/ artifact with generativelanguage.googleapis.com host permission for local development', () => {
    execSync('node scripts/build.mjs --profile=development', { cwd: rootDir, stdio: 'pipe' });

    const devManifest = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'dist-dev', 'manifest.json'), 'utf8')
    ) as { host_permissions: string[] };

    expect(devManifest.host_permissions).toContain('https://generativelanguage.googleapis.com/*');
    expect(devManifest.host_permissions).not.toContain('https://*.workers.dev/*');

    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(
      fs.existsSync(path.join(rootDir, 'release', `meeting-live-translation-v${pkg.version}-dev.zip`))
    ).toBe(true);
  });
});
