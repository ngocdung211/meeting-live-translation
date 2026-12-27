import * as esbuild from 'esbuild';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const releaseDir = path.join(rootDir, 'release');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(path.join(distDir, 'icons'), { recursive: true });

// Copy static files, icons, dictionaries & i18n locales
fs.copyFileSync(path.join(rootDir, 'public/manifest.json'), path.join(distDir, 'manifest.json'));
if (fs.existsSync(path.join(rootDir, 'public/_locales'))) {
  fs.cpSync(path.join(rootDir, 'public/_locales'), path.join(distDir, '_locales'), {
    recursive: true
  });
}
fs.cpSync(path.join(rootDir, 'public/dictionary'), path.join(distDir, 'dictionary'), { recursive: true });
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
fs.copyFileSync(
  path.join(rootDir, 'src/sidepanel/mic-permission.html'),
  path.join(distDir, 'mic-permission.html')
);
fs.copyFileSync(
  path.join(rootDir, 'src/offscreen/offscreen.html'),
  path.join(distDir, 'offscreen.html')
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
    splitting: true,
    format: 'esm',
    target: 'chrome120',
    outdir: 'dist',
    entryNames: 'sidepanel',
    chunkNames: 'chunks/[name]-[hash]'
  }),
  esbuild.build({
    entryPoints: ['src/sidepanel/mic-permission.ts'],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'chrome120',
    outfile: 'dist/mic-permission.js'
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
    entryPoints: ['src/content-teams/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    outfile: 'dist/content-teams.js'
  }),
  esbuild.build({
    entryPoints: ['src/content-zoom/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    outfile: 'dist/content-zoom.js'
  }),
  esbuild.build({
    entryPoints: ['src/content-youtube/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    outfile: 'dist/content-youtube.js'
  }),
  esbuild.build({
    entryPoints: ['src/content-notebooklm/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    outfile: 'dist/content-notebooklm.js'
  }),
  esbuild.build({
    entryPoints: ['src/content-web/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    outfile: 'dist/content-web.js'
  }),
  esbuild.build({
    entryPoints: ['src/offscreen/offscreen.ts'],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'chrome120',
    outfile: 'dist/offscreen.js'
  })
]);

// Also package ready-to-upload Chrome Web Store ZIP archive
fs.mkdirSync(releaseDir, { recursive: true });
const { version } = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
const zipName = `meeting-live-translation-v${version}.zip`;
const zipPath = path.join(releaseDir, zipName);
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
execSync(`cd "${distDir}" && zip -r -q "${zipPath}" .`);

console.log(`✅ Build & Release ZIP completed -> dist/ and release/${zipName}`);
