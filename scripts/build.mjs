import * as esbuild from 'esbuild';
import { deflateRawSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const profileArg = process.argv.find((arg) => arg.startsWith('--profile='));
const profile = (profileArg ? profileArg.split('=')[1] : process.env.BUILD_PROFILE) || 'production';
if (profile !== 'production' && profile !== 'development') {
  throw new Error(`Unsupported build profile "${profile}". Expected "production" or "development".`);
}
const isDev = profile === 'development';

// Only a public Worker origin belongs in a client build. Reject credentials, paths and queries.
const hostedOrigin = process.env.DUNO_WORKER_ORIGIN || '';
if (hostedOrigin && !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev$/.test(hostedOrigin)) {
  throw new Error('DUNO_WORKER_ORIGIN must be a bare HTTPS workers.dev origin.');
}

const rootDir = process.cwd();
const outDirName = isDev ? 'dist-dev' : 'dist';
const distDir = path.join(rootDir, outDirName);
const releaseDir = path.join(rootDir, 'release');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(path.join(distDir, 'icons'), { recursive: true });

// Copy & transform manifest for target profile
const baseManifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/manifest.json'), 'utf8'));
const hostPermissions = new Set(baseManifest.host_permissions || []);
if (hostedOrigin) hostPermissions.add(hostedOrigin + '/*');
else if (isDev) hostPermissions.add('https://*.workers.dev/*');
if (isDev) {
  hostPermissions.add('https://generativelanguage.googleapis.com/*');
} else {
  hostPermissions.delete('https://generativelanguage.googleapis.com/*');
  hostPermissions.delete('https://api.groq.com/*');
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
const sidePanelHtmlPath = path.join(rootDir, 'src/sidepanel/sidepanel.html');
let sidePanelHtml = fs.readFileSync(sidePanelHtmlPath, 'utf8');
if (!isDev) {
  const aiSettingsBlock = /\s*<details id="ai-settings">[\s\S]*?<\/details>/;
  if (!aiSettingsBlock.test(sidePanelHtml)) {
    throw new Error('Production packaging could not remove the development-only AI settings UI.');
  }
  const meetingContextBlock = /<div class="sub-box">\s*<label class="sr-only" for="inp-meeting-context"[\s\S]*?<\/label>\s*<input[\s\S]*?id="inp-meeting-context"[\s\S]*?\/>[\s\S]*?<\/div>\s*<\/div>/;
  const meetingContext = sidePanelHtml.match(meetingContextBlock)?.[0];
  if (!meetingContext) {
    throw new Error('Production packaging could not preserve the optional meeting context setting.');
  }
  const safeMeetingContext = meetingContext
    .replace(/\s*<div class="model-hint"[\s\S]*?<\/div>/, '')
    .replace(/<label class="sr-only"/, '<label class="row-label"');
  sidePanelHtml = sidePanelHtml
    .replace(aiSettingsBlock, `\n${safeMeetingContext}`)
    .replace(/\s*<p id="gemini-vault-notice"[\s\S]*?<\/p>/, '');
}
fs.writeFileSync(path.join(distDir, 'sidepanel.html'), sidePanelHtml);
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

const define = {
  __DUNO_WORKER_ORIGIN__: JSON.stringify(hostedOrigin),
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

// Package the extension with a small ZIP writer so Windows builds do not depend on a
// separately installed `zip` executable. Entries are UTF-8 and deflated at level 9.
function createZip(directory) {
  const files = [];
  function collect(current, prefix = '') {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      const archivePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) collect(fullPath, archivePath);
      else if (entry.isFile()) files.push({ fullPath, archivePath });
    }
  }
  collect(directory);

  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const file of files) {
    const name = Buffer.from(file.archivePath, 'utf8');
    const source = fs.readFileSync(file.fullPath);
    const compressed = deflateRawSync(source, { level: 9 });
    const crc = crc32(source);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(source.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(source.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, name);
    localOffset += local.length + name.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Also package ready-to-upload Chrome Web Store ZIP archive
fs.mkdirSync(releaseDir, { recursive: true });
const { version } = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
const zipName = isDev
  ? `meeting-live-translation-v${version}-dev.zip`
  : `meeting-live-translation-v${version}.zip`;
const zipPath = path.join(releaseDir, zipName);
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
fs.writeFileSync(zipPath, createZip(distDir));

console.log(`✅ Build & Release ZIP (${profile}) completed -> ${outDirName}/ and release/${zipName}`);
