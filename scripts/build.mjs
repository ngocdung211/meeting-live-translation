import * as esbuild from 'esbuild';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const profileArg = process.argv.find((arg) => arg.startsWith('--profile='));
const profile = (profileArg ? profileArg.split('=')[1] : process.env.BUILD_PROFILE) || 'production';
if (profile !== 'production' && profile !== 'development') {
  throw new Error(`Unsupported build profile "${profile}". Expected "production" or "development".`);
}
const isDev = profile === 'development';

const rootDir = process.cwd();
const outDirName = isDev ? 'dist-dev' : 'dist';
const distDir = path.join(rootDir, outDirName);
const releaseDir = path.join(rootDir, 'release');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(path.join(distDir, 'icons'), { recursive: true });

// Copy & transform manifest for target profile
const baseManifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/manifest.json'), 'utf8'));
const hostPermissions = new Set(baseManifest.host_permissions || []);
if (!isDev) hostPermissions.add('https://duno-ai-worker.caikhoa19.workers.dev/*');
if (isDev) {
  hostPermissions.add('https://generativelanguage.googleapis.com/*');
} else {
  hostPermissions.delete('https://generativelanguage.googleapis.com/*');
}
baseManifest.host_permissions = [...hostPermissions];
fs.writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(baseManifest, null, 2) + '\n');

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

if (!isDev) {
  const panel = path.join(distDir, 'sidepanel.html');
  const html = fs.readFileSync(panel, 'utf8');
  fs.writeFileSync(panel, html.replace(/<div id="gemini-config-group"[\s\S]*?(?=<div id="advanced-ai-group")/, '<div id="model-warning" role="alert"></div>'));
}

const define = {
  __DEV_BUILD__: isDev ? 'true' : 'false'
};

await Promise.all([
  esbuild.build({
    entryPoints: ['src/background/index.ts'],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'chrome120',
    define,
    outfile: `${outDirName}/background.js`
  }),
  esbuild.build({
    entryPoints: ['src/sidepanel/index.ts'],
    bundle: true,
    minify: true,
    splitting: true,
    format: 'esm',
    target: 'chrome120',
    define,
    outdir: outDirName,
    entryNames: 'sidepanel',
    chunkNames: 'chunks/[name]-[hash]'
  }),
  esbuild.build({
    entryPoints: ['src/sidepanel/mic-permission.ts'],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'chrome120',
    define,
    outfile: `${outDirName}/mic-permission.js`
  }),
  esbuild.build({
    entryPoints: ['src/content-meet/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    define,
    outfile: `${outDirName}/content-meet.js`
  }),
  esbuild.build({
    entryPoints: ['src/content-teams/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    define,
    outfile: `${outDirName}/content-teams.js`
  }),
  esbuild.build({
    entryPoints: ['src/content-zoom/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    define,
    outfile: `${outDirName}/content-zoom.js`
  }),
  esbuild.build({
    entryPoints: ['src/content-youtube/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    define,
    outfile: `${outDirName}/content-youtube.js`
  }),
  esbuild.build({
    entryPoints: ['src/content-notebooklm/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    define,
    outfile: `${outDirName}/content-notebooklm.js`
  }),
  esbuild.build({
    entryPoints: ['src/content-web/index.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome120',
    define,
    outfile: `${outDirName}/content-web.js`
  }),
  esbuild.build({
    entryPoints: ['src/offscreen/offscreen.ts'],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'chrome120',
    define,
    outfile: `${outDirName}/offscreen.js`
  })
]);

// Also package ready-to-upload Chrome Web Store ZIP archive
fs.mkdirSync(releaseDir, { recursive: true });
const { version } = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
const zipName = isDev
  ? `meeting-live-translation-v${version}-dev.zip`
  : `meeting-live-translation-v${version}.zip`;
const zipPath = path.join(releaseDir, zipName);
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
execSync(`cd "${distDir}" && zip -r -q "${zipPath}" .`);

console.log(`✅ Build & Release ZIP (${profile}) completed -> ${outDirName}/ and release/${zipName}`);
