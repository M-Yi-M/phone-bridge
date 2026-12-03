#!/usr/bin/env node
/**
 * Configure local Git hooks to use `.githooks/` for automated pre-commit and pre-push reviews.
 * Zero external dependencies — pure Node.js ESM.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const HOOK_FILES = ['pre-commit', 'pre-push'];

export function installHooks(options = {}) {
  const targetDir = path.resolve(options.targetDir || DEFAULT_REPO_ROOT);
  const hooksDir = path.join(targetDir, '.githooks');

  if (!fs.existsSync(hooksDir) || !fs.statSync(hooksDir).isDirectory()) {
    throw new Error(`Hooks directory not found: ${hooksDir}`);
  }

  // Verify this is a Git repository
  execFileSync('git', ['rev-parse', '--git-dir'], {
    cwd: targetDir,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  // Point Git to .githooks inside the repository
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], {
    cwd: targetDir,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const installed = [];
  for (const hookName of HOOK_FILES) {
    const hookPath = path.join(hooksDir, hookName);
    if (!fs.existsSync(hookPath)) {
      continue;
    }
    if (process.platform !== 'win32') {
      fs.chmodSync(hookPath, 0o755);
    }
    installed.push(hookName);
  }

  return {
    targetDir,
    hooksPath: '.githooks',
    installed
  };
}

function parseArgs(argv) {
  let targetDir = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target-dir') {
      targetDir = argv[i + 1] ?? null;
      i++;
    } else if (arg.startsWith('--target-dir=')) {
      targetDir = arg.slice('--target-dir='.length);
    }
  }
  return { targetDir };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return (
      path.resolve(fileURLToPath(import.meta.url)).toLowerCase() ===
      path.resolve(process.argv[1]).toLowerCase()
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    const { targetDir } = parseArgs(process.argv.slice(2));
    const result = installHooks({ targetDir });

    console.log('[hooks:install] Git hooks configured successfully.');
    console.log(`  Repository : ${result.targetDir}`);
    console.log(`  hooksPath  : ${result.hooksPath}`);
    console.log(`  Active     : ${result.installed.join(', ') || '(none found)'}`);
    console.log('');
    console.log('What runs automatically:');
    console.log('  - pre-commit : node scripts/code-review-scan.mjs --staged');
    console.log('  - pre-push   : node scripts/code-review-scan.mjs && npm run typecheck && npm test');
    console.log('');
    console.log('Useful commands:');
    console.log('  - Run manual scan  : npm run review');
    console.log('  - Scan staged only : npm run review:staged');
    console.log('  - Disable hooks    : git config --unset core.hooksPath');
    console.log('  - One-time bypass  : git commit --no-verify');
  } catch (err) {
    console.error(`[hooks:install] Failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
