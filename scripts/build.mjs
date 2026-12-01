import * as esbuild from 'esbuild';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const releaseDir = path.join(rootDir, 'release');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(path.join(distDir, 'icons'), { recursive: true });

// Copy static files, icons & i18n locales
fs.copyFileSync(path.join(rootDir, 'public/manifest.json'), path.join(distDir, 'manifest.json'));
if (fs.existsSync(path.join(rootDir, 'public/_locales'))) {
  fs.cpSync(path.join(rootDir, 'public/_locales'), path.join(distDir, '_locales'), {
    recursive: true
  });
}
for (const size of [16, 32, 48, 128]) {
  fs.copyFileSync(
    path.join(rootDir, 'public/icons', `icon${size}.png`),
    path.join(distDir, 'icons', `icon${size}.png`)
  );
}
fs.copyFileSync(
  path.join(rootDir, 'src/sidepanel/sidepanel.html'),
  path.join(distDir, 'sidepanel.html')
);
fs.copyFileSync(
  path.join(rootDir, 'src/sidepanel/sidepanel.css'),
  path.join(distDir, 'sidepanel.css')
);

await Promise.all([
  esbuild.build({
    entryPoints: ['src/background/index.ts'],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'chrome120',
    outfile: 'dist/background.js'
  }),
  esbuild.build({
    entryPoints: ['src/sidepanel/index.ts'],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'chrome120',
    outfile: 'dist/sidepanel.js'
  }),
  esbuild.build({
    entryPoints: ['src/content-meet/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    outfile: 'dist/content-meet.js'
  }),
  esbuild.build({
    entryPoints: ['src/content-notebooklm/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    outfile: 'dist/content-notebooklm.js'
  })
]);

// Also package ready-to-upload Chrome Web Store ZIP archive
fs.mkdirSync(releaseDir, { recursive: true });
const zipPath = path.join(releaseDir, 'meeting-live-translation-v1.1.1.zip');
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
execSync(`cd "${distDir}" && zip -r -q "${zipPath}" .`);

console.log('✅ Build & Release ZIP completed -> dist/ and release/meeting-live-translation-v1.1.1.zip');
