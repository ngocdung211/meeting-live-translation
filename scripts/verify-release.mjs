import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SECRET_PATTERN = /AIza[0-9A-Za-z_-]{20,}/;
const TEXT_EXTENSIONS = new Set(['.js', '.json', '.html', '.css', '.txt', '.md']);

function walkFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

export function verifyReleaseArtifacts({ distDir, zipPath, expectedVersion }) {
  const errors = [];

  const manifestPath = path.join(distDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    errors.push(`Missing manifest.json at ${manifestPath}`);
  } else {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (manifest.version !== expectedVersion) {
        errors.push(
          `Manifest version mismatch: expected ${expectedVersion}, got ${manifest.version}`
        );
      }
    } catch (err) {
      errors.push(`Invalid manifest.json: ${err.message}`);
    }
  }

  if (!fs.existsSync(zipPath)) {
    errors.push(`Missing release ZIP at ${zipPath}`);
  } else {
    const stat = fs.statSync(zipPath);
    if (stat.size === 0) {
      errors.push(`Release ZIP is empty: ${zipPath}`);
    }
  }

  for (const filePath of walkFiles(distDir)) {
    const ext = path.extname(filePath).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const content = fs.readFileSync(filePath, 'utf8');
    if (SECRET_PATTERN.test(content)) {
      errors.push(`Potential secret (Gemini API key pattern) found in ${filePath}`);
    }
  }

  return { ok: errors.length === 0, errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rootDir = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const distDir = path.join(rootDir, 'dist');
  const zipPath = path.join(rootDir, 'release', `${pkg.name}-v${pkg.version}.zip`);

  const result = verifyReleaseArtifacts({
    distDir,
    zipPath,
    expectedVersion: pkg.version
  });

  if (!result.ok) {
    console.error('❌ Release artifact verification failed:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`✅ Release artifacts verified (${pkg.name} v${pkg.version})`);
}
