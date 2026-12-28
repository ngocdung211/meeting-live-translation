import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs script
import { verifyReleaseArtifacts } from '../scripts/verify-release.mjs';

const tempDirs: string[] = [];

function createTempRelease(opts: {
  version?: string;
  jsContent?: string;
  createZip?: boolean;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mlt-release-test-'));
  tempDirs.push(dir);

  const distDir = path.join(dir, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(
    path.join(distDir, 'manifest.json'),
    JSON.stringify({ name: 'Duno', version: opts.version ?? '2.2.0' })
  );
  fs.writeFileSync(
    path.join(distDir, 'background.js'),
    opts.jsContent ?? 'console.log("ok");'
  );

  const zipPath = path.join(dir, 'release.zip');
  if (opts.createZip !== false) {
    fs.writeFileSync(zipPath, 'PK\x03\x04dummy-zip');
  }

  return { distDir, zipPath };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('verifyReleaseArtifacts', () => {
  it('passes when manifest version matches, zip exists, and no secrets are present', () => {
    const { distDir, zipPath } = createTempRelease({ version: '2.2.0' });
    const result = verifyReleaseArtifacts({
      distDir,
      zipPath,
      expectedVersion: '2.2.0'
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('fails when a Gemini API key pattern is found in dist/', () => {
    const { distDir, zipPath } = createTempRelease({
      jsContent: 'const key = "AIzaSyDummyKeyForTesting1234567890";'
    });
    const result = verifyReleaseArtifacts({
      distDir,
      zipPath,
      expectedVersion: '2.2.0'
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e: string) => e.includes('secret'))).toBe(true);
  });

  it('fails when manifest version does not match expectedVersion or zip is missing', () => {
    const { distDir, zipPath } = createTempRelease({
      version: '1.0.0',
      createZip: false
    });
    const result = verifyReleaseArtifacts({
      distDir,
      zipPath,
      expectedVersion: '2.2.0'
    });
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThanOrEqual(2);
  });
});
