import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const srcDir = path.join(rootDir, 'src');
const userscriptDir = path.join(srcDir, 'userscript');
const allowedOpenccT2cnFile = path.resolve(srcDir, 'shared/chinese-script.ts');
const errors = [];

function walkTsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(full);
    }
  }
  return results;
}

function parseUserscriptMetadata(source) {
  const match = source.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
  if (!match) return null;
  const meta = new Map();
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    const field = line.match(/^\/\/\s+@([\w-]+)\s+(.+)$/);
    if (!field) continue;
    const key = field[1];
    const value = field[2].trim();
    if (!meta.has(key)) meta.set(key, []);
    meta.get(key).push(value);
  }
  return meta;
}

function checkUserscriptMetadata(filePath, required) {
  const rel = path.relative(rootDir, filePath);
  const content = fs.readFileSync(filePath, 'utf8');
  const meta = parseUserscriptMetadata(content);
  if (!meta) {
    errors.push(`${rel}: missing // ==UserScript== metadata block`);
    return;
  }
  for (const [key, expectedValues] of Object.entries(required)) {
    const actual = meta.get(key) ?? [];
    for (const val of expectedValues) {
      if (!actual.includes(val)) {
        errors.push(`${rel}: metadata @${key} missing required value "${val}" (got: ${actual.join(', ') || 'none'})`);
      }
    }
  }
}

// 1. Single OpenCC t2cn source under src/
for (const file of walkTsFiles(srcDir)) {
  if (path.resolve(file) === allowedOpenccT2cnFile) continue;
  const content = fs.readFileSync(file, 'utf8');
  if (/['"]opencc-js\/t2cn['"]/.test(content)) {
    errors.push(`${path.relative(rootDir, file)}: must import OpenCC t2cn helpers from src/shared/chinese-script.ts`);
  }
}

// 2. Trusted Types safety in src/userscript/ (Meta/Threads forbids raw HTML sinks)
const forbiddenHtmlSinkRe = /\.(?:innerHTML|outerHTML)\b|\binsertAdjacentHTML\b/;
for (const file of walkTsFiles(userscriptDir)) {
  const content = fs.readFileSync(file, 'utf8');
  const match = content.match(forbiddenHtmlSinkRe);
  if (match) {
    errors.push(`${path.relative(rootDir, file)}: forbidden HTML sink "${match[0]}" (breaks Trusted Types on Threads)`);
  }
}

// 3. Userscript metadata contract in build script and built output (if present)
const requiredMeta = {
  'inject-into': ['content'],
  'run-at': ['document-end'],
  grant: ['GM.getValue', 'GM.setValue', 'GM.xmlHttpRequest'],
  match: ['https://*.threads.com/*', 'https://*.threads.net/*']
};
checkUserscriptMetadata(path.join(rootDir, 'scripts/build-userscript.mjs'), requiredMeta);
const builtUserscript = path.join(rootDir, 'docs/threads-pinyin.user.js');
if (fs.existsSync(builtUserscript)) {
  checkUserscriptMetadata(builtUserscript, requiredMeta);
}

if (errors.length > 0) {
  console.error('❌ Guardrails failed:\n' + errors.map((e) => `  - ${e}`).join('\n'));
  process.exit(1);
}

console.log('✅ Guardrails passed');
