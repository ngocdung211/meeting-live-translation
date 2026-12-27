import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const checkOnly = process.argv.includes('--check');
const docsDir = path.join(rootDir, 'docs');

const requiredFiles = [
  path.join(rootDir, 'public/dictionary/entries.json.gz'),
  ...['index.html', 'mobile.css', 'manifest.webmanifest', 'sw.js'].map((file) =>
    path.join(rootDir, 'src/mobile', file)
  ),
  ...[180, 192, 512].map((size) => path.join(rootDir, 'public/icons', `icon${size}.png`))
];
for (const file of requiredFiles) {
  if (!fs.existsSync(file)) {
    throw new Error(`Missing mobile PWA asset: ${file}`);
  }
}

if (!checkOnly) {
  // Clean only PWA build outputs so non-PWA docs (e.g. architecture.md) remain intact
  for (const target of ['dictionary', 'icons', 'index.html', 'mobile.css', 'mobile.js', 'manifest.webmanifest', 'sw.js', '.nojekyll']) {
    fs.rmSync(path.join(docsDir, target), { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(docsDir, 'icons'), { recursive: true });
  fs.mkdirSync(path.join(docsDir, 'dictionary'), { recursive: true });

  // Copy static PWA shell files, offline dictionary & app icons
  fs.copyFileSync(
    path.join(rootDir, 'public/dictionary/entries.json.gz'),
    path.join(docsDir, 'dictionary/entries.json.gz')
  );
  for (const file of ['index.html', 'mobile.css', 'manifest.webmanifest', 'sw.js']) {
    fs.copyFileSync(path.join(rootDir, 'src/mobile', file), path.join(docsDir, file));
  }
  for (const size of [180, 192, 512]) {
    fs.copyFileSync(
      path.join(rootDir, 'public/icons', `icon${size}.png`),
      path.join(docsDir, 'icons', `icon${size}.png`)
    );
  }
  fs.writeFileSync(path.join(docsDir, '.nojekyll'), '');
}

await esbuild.build({
  entryPoints: ['src/mobile/index.ts'],
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['safari16', 'chrome116'],
  ...(checkOnly ? { write: false } : { outfile: 'docs/mobile.js' })
});

console.log(
  checkOnly
    ? '✅ Mobile PWA check completed (no files written to docs/)'
    : '✅ Mobile PWA built -> docs/ (ready for GitHub Pages)'
);
