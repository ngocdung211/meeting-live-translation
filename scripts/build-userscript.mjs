import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const docsDir = path.join(rootDir, 'docs');
const outFile = path.join(docsDir, 'threads-pinyin.user.js');

const banner = `// ==UserScript==
// @name         Threads Pinyin & Live Translate (iOS Safari)
// @namespace    https://github.com/ngocdung211/meeting-live-translation
// @version      1.1.0
// @description  Hiện Pinyin tự động trên Threads và dịch cả câu (Google Translate / Gemini API) cho Safari iOS & trình duyệt desktop.
// @match        https://*.threads.net/*
// @match        https://threads.net/*
// @match        https://*.threads.com/*
// @match        https://threads.com/*
// @inject-into  content
// @run-at       document-end
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.xmlHttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      translate.googleapis.com
// @connect      clients5.google.com
// @connect      generativelanguage.googleapis.com
// ==/UserScript==
`;

const checkOnly = process.argv.includes('--check');

if (!checkOnly) {
  fs.mkdirSync(docsDir, { recursive: true });
}

await esbuild.build({
  entryPoints: ['src/userscript/index.ts'],
  bundle: true,
  minify: true,
  charset: 'utf8',
  format: 'iife',
  target: ['safari16', 'chrome116'],
  banner: { js: banner },
  ...(checkOnly ? { write: false } : { outfile: outFile })
});

if (checkOnly) {
  console.log('✅ Userscript check completed (no files written to docs/)');
} else {
  const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
  console.log(`✅ Userscript built -> docs/threads-pinyin.user.js (${sizeKb} KB)`);
}
