import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
let rawHooksDir;
try {
  rawHooksDir = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).trim();
} catch {
  // Not inside a git checkout (e.g. packaged source install); skip quietly.
  process.exit(0);
}

if (!rawHooksDir) {
  process.exit(0);
}

const hooksDir = path.resolve(rootDir, rawHooksDir);
fs.mkdirSync(hooksDir, { recursive: true });
const preCommitPath = path.join(hooksDir, 'pre-commit');

const hookScript = `#!/bin/sh
set -e
if [ ! -d node_modules ]; then
  echo "⚠️ Skipping pre-commit checks (node_modules absent in worktree)"
  exit 0
fi
npm run typecheck
npm run check:guardrails
npm run build:userscript:check
`;

fs.writeFileSync(preCommitPath, hookScript, { mode: 0o755 });
fs.chmodSync(preCommitPath, 0o755);
console.log(`✅ Installed git pre-commit hook -> ${path.relative(rootDir, preCommitPath) || preCommitPath}`);
