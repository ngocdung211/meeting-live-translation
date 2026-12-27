import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const hooksDir = path.join(rootDir, '.git/hooks');
const preCommitPath = path.join(hooksDir, 'pre-commit');

if (!fs.existsSync(hooksDir)) {
  throw new Error(`Git hooks directory not found: ${hooksDir}`);
}

const hookScript = `#!/bin/sh
set -e
npm run typecheck
npm run check:guardrails
npm run build:userscript:check
`;

fs.writeFileSync(preCommitPath, hookScript, { mode: 0o755 });
fs.chmodSync(preCommitPath, 0o755);
console.log(`✅ Installed git pre-commit hook -> ${path.relative(rootDir, preCommitPath)}`);
