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

// 4. Chrome Web Store manifest & locale description guardrails
const manifestPath = path.join(rootDir, 'public/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
for (const blanket of ['http://*/*', 'https://*/*', '<all_urls>']) {
  if ((manifest.host_permissions ?? []).includes(blanket)) {
    errors.push(`public/manifest.json: blanket origin "${blanket}" must stay in optional_host_permissions, not host_permissions`);
  }
  if (!(manifest.optional_host_permissions ?? []).includes(blanket) && blanket !== '<all_urls>') {
    errors.push(`public/manifest.json: optional_host_permissions missing "${blanket}"`);
  }
}
const localesDir = path.join(rootDir, 'public/_locales');
if (fs.existsSync(localesDir)) {
  const localeMaps = new Map();
  for (const entry of fs.readdirSync(localesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const msgFile = path.join(localesDir, entry.name, 'messages.json');
    if (!fs.existsSync(msgFile)) continue;
    const messages = JSON.parse(fs.readFileSync(msgFile, 'utf8'));
    localeMaps.set(entry.name, messages);
    const desc = messages.extDesc?.message ?? '';
    if (!desc || desc.length > 132) {
      errors.push(`public/_locales/${entry.name}/messages.json: extDesc must be 1..132 chars (got ${desc.length})`);
    }
  }
  const baseMessages = localeMaps.get('en');
  if (baseMessages) {
    const baseKeys = Object.keys(baseMessages).sort();
    for (const [locale, messages] of localeMaps.entries()) {
      const keys = Object.keys(messages).sort();
      const missing = baseKeys.filter((k) => !keys.includes(k));
      const extra = keys.filter((k) => !baseKeys.includes(k));
      if (missing.length > 0 || extra.length > 0) {
        errors.push(
          `public/_locales/${locale}/messages.json: key mismatch vs en (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'})`
        );
      }
      for (const [key, entry] of Object.entries(messages)) {
        if (typeof entry?.message !== 'string' || !entry.message.trim()) {
          errors.push(`public/_locales/${locale}/messages.json: key "${key}" has empty message`);
        }
      }
    }
  }
}

// 5. Verify relative file links and #L line anchors in docs/architecture.md
const archPath = path.join(rootDir, 'docs/architecture.md');
if (fs.existsSync(archPath)) {
  const archDir = path.dirname(archPath);
  const archContent = fs.readFileSync(archPath, 'utf8');
  const lineCache = new Map();
  const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
  for (const match of archContent.matchAll(linkRe)) {
    const rawTarget = match[1].trim();
    if (/^(?:https?:|mailto:|#)/i.test(rawTarget)) continue;
    const [relPath, hash = ''] = rawTarget.split('#');
    if (!relPath) continue;
    const resolved = path.resolve(archDir, relPath);
    if (!fs.existsSync(resolved)) {
      errors.push(`docs/architecture.md: broken link target "${rawTarget}"`);
      continue;
    }
    const lineMatch = hash.match(/^L(\d+)(?:-L(\d+))?$/);
    if (lineMatch) {
      let totalLines = lineCache.get(resolved);
      if (totalLines === undefined) {
        totalLines = fs.readFileSync(resolved, 'utf8').split(/\r?\n/).length;
        lineCache.set(resolved, totalLines);
      }
      const start = Number(lineMatch[1]);
      const end = lineMatch[2] ? Number(lineMatch[2]) : start;
      if (start < 1 || end < start || end > totalLines) {
        errors.push(`docs/architecture.md: out-of-range anchor "${rawTarget}" (file has ${totalLines} lines)`);
      }
    }
  }
}

// 6. Prevent hardcoded 'vi' target fallbacks in generalized multilingual coordinators/routers (ADR-0007)
const multilingualGuardFiles = [
  'src/shared/page-translation.ts',
  'src/shared/local-translator-host.ts',
  'src/background/page-translator-coordinator.ts',
  'src/background/message-router.ts'
];
const viFallbackRe = /\btargetLang(?:uage)?\s*(?:=|\|\||\?\?)\s*'vi'/;
for (const rel of multilingualGuardFiles) {
  const full = path.join(rootDir, rel);
  if (!fs.existsSync(full)) continue;
  const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
  lines.forEach((line, idx) => {
    if (viFallbackRe.test(line)) {
      errors.push(`${rel}:${idx + 1}: avoid hardcoded 'vi' target fallback in generalized multilingual module (use 'en' or explicit target)`);
    }
  });
}

if (errors.length > 0) {
  console.error('❌ Guardrails failed:\n' + errors.map((e) => `  - ${e}`).join('\n'));
  process.exit(1);
}

console.log('✅ Guardrails passed');
