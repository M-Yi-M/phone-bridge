#!/usr/bin/env node
/**
 * Automated static code review scanner for phone-bridge (Electron + TS + React + .NET C#).
 * Zero external dependencies — pure Node.js ESM.
 *
 * Usage:
 *   node scripts/code-review-scan.mjs [options]
 *
 * Options:
 *   --staged                 Scan only git staged files
 *   --diff <baseRef>         Scan files changed relative to <baseRef>...HEAD (falls back to default scope)
 *   --markdown <filepath>    Write a GitHub-flavored Markdown report to <filepath>
 *   --target-dir <dir>       Override project root directory (useful for tests)
 *   --help, -h               Show usage help
 *
 * Exit codes:
 *   0  No error-level findings (warnings are allowed)
 *   1  One or more error-level findings, or invalid CLI usage
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

export const LARGE_BINARY_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MB

const DEFAULT_SCAN_DIRS = ['src', 'bridge-ble', 'scripts', '.github', '.githooks'];
const SKIPPED_DIR_NAMES = new Set([
  'node_modules',
  'dist',
  'bin',
  'obj',
  '.git',
  '.vite',
  'coverage'
]);
const SKIPPED_REL_PREFIXES = [
  'resources/ble-bridge/',
  'resources/uxplay/',
  'bridge-ble/bin/',
  'bridge-ble/obj/'
];

const BINARY_EXTENSIONS = new Set([
  '.exe', '.dll', '.pdb', '.so', '.dylib', '.node', '.lib', '.a', '.o',
  '.zip', '.7z', '.tar', '.gz', '.bz2', '.xz', '.rar', '.nupkg', '.msi', '.dmg', '.pkg',
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp', '.tiff', '.psd',
  '.mp4', '.mov', '.avi', '.mkv', '.mp3', '.wav', '.flac', '.ogg',
  '.pdf', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.sqlite', '.db'
]);

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.cs']);
const JS_TS_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const TS_EXTENSIONS = new Set(['.ts', '.tsx']);

// Build secret detection patterns without embedding literal example secrets in source
const SECRET_PATTERNS = [
  {
    name: 'GitHub Classic Personal Access Token',
    regex: new RegExp('\\b' + 'ghp_' + '[A-Za-z0-9]{20,}\\b')
  },
  {
    name: 'GitHub Fine-Grained Personal Access Token',
    regex: new RegExp('\\b' + 'github_pat_' + '[A-Za-z0-9_]{20,}\\b')
  },
  {
    name: 'GitHub OAuth / App Token',
    regex: new RegExp('\\b' + 'gh[ousr]_' + '[A-Za-z0-9]{20,}\\b')
  },
  {
    name: 'Anthropic API Key',
    regex: new RegExp('\\b' + 'sk-' + 'ant-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])')
  },
  {
    name: 'OpenAI / Generic API Secret Key',
    regex: new RegExp('\\b' + 'sk-' + '(?:proj-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{20,})(?![A-Za-z0-9_-])')
  },
  {
    name: 'AWS Access Key ID',
    regex: new RegExp('\\b' + 'AKIA' + '[0-9A-Z]{16}\\b')
  },
  {
    name: 'PEM Private Key',
    regex: new RegExp('-----BEGIN ' + '(?:[A-Z0-9 ]+ )?' + 'PRIVATE KEY-----')
  }
];

const LOCAL_PATH_PATTERNS = [
  {
    label: 'Windows user directory path',
    regex: /[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)[^\\\s/"'`<>|]+(?:\\{1,2}|\/)/i
  },
  {
    label: 'Hardcoded Antigravity workspace path',
    regex: /[A-Za-z]:(?:\\{1,2}|\/)Antigravity(?:\\{1,2}|\/)/i
  },
  {
    label: 'macOS user directory path',
    regex: /(?:^|[\s"'`(=:])\/Users\/[A-Za-z0-9._-]+\//
  },
  {
    label: 'Linux home directory path',
    regex: /(?:^|[\s"'`(=:])\/home\/[A-Za-z0-9._-]+\//
  }
];

function toPosixPath(p) {
  return p.split(path.sep).join('/');
}

function isTestFile(relPath) {
  return (
    /(^|\/)__tests__\//i.test(relPath) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/i.test(relPath) ||
    /Tests?\.cs$/i.test(relPath)
  );
}

function isScannerSelf(relPath) {
  return relPath === 'scripts/code-review-scan.mjs';
}

function isMarkdownDoc(relPath) {
  return /\.mdx?$/i.test(relPath);
}

function isSkippedRelativePath(relPath) {
  const normalized = relPath.replace(/^\.\//, '');
  if (SKIPPED_REL_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return true;
  }
  const segments = normalized.split('/');
  return segments.some((seg) => SKIPPED_DIR_NAMES.has(seg));
}

function isLikelyBinary(relPath, buffer) {
  const ext = path.extname(relPath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) {
    return true;
  }
  const sampleLen = Math.min(buffer.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

/**
 * Strip comments and string literals from JS/TS/C# source while preserving exact line breaks.
 * Single/double-quoted strings terminate at unescaped newlines so regex literals on one line
 * cannot desynchronize subsequent lines.
 */
function stripCommentsAndStrings(source, { isCSharp = false } = {}) {
  const out = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      out.push(' ', ' ');
      i += 2;
      while (i < len && source[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          out.push(' ', ' ');
          i += 2;
          break;
        }
        out.push(source[i] === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }

    // C# verbatim string @"..."
    if (isCSharp && ch === '@' && next === '"') {
      out.push(' ', ' ');
      i += 2;
      while (i < len) {
        if (source[i] === '"') {
          if (source[i + 1] === '"') {
            out.push(' ', ' ');
            i += 2;
            continue;
          }
          out.push(' ');
          i++;
          break;
        }
        out.push(source[i] === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }

    // Double or single quoted string
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out.push(' ');
      i++;
      while (i < len && source[i] !== '\n') {
        if (source[i] === '\\' && i + 1 < len) {
          out.push(' ', source[i + 1] === '\n' ? '\n' : ' ');
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          out.push(' ');
          i++;
          break;
        }
        out.push(' ');
        i++;
      }
      continue;
    }

    // JS/TS template literal `...`
    if (!isCSharp && ch === '`') {
      out.push(' ');
      i++;
      while (i < len) {
        if (source[i] === '\\' && i + 1 < len) {
          out.push(' ', source[i + 1] === '\n' ? '\n' : ' ');
          i += 2;
          continue;
        }
        if (source[i] === '`') {
          out.push(' ');
          i++;
          break;
        }
        out.push(source[i] === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }

    out.push(ch);
    i++;
  }

  return out.join('');
}

/**
 * Extract real JS/TS comments (ignoring string and template literals) with their 1-based line numbers.
 */
function extractJsTsComments(source) {
  const comments = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k++) {
      if (source[i] === '\n') line++;
      i++;
    }
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '/' && next === '/') {
      const startLine = line;
      advance(2);
      const start = i;
      while (i < len && source[i] !== '\n') advance(1);
      comments.push({ line: startLine, text: source.slice(start, i) });
      continue;
    }

    if (ch === '/' && next === '*') {
      const startLine = line;
      advance(2);
      const start = i;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        advance(1);
      }
      const text = source.slice(start, i);
      if (i < len) advance(2);
      comments.push({ line: startLine, text });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      advance(1);
      while (i < len && source[i] !== '\n') {
        if (source[i] === '\\' && i + 1 < len) {
          advance(2);
          continue;
        }
        if (source[i] === quote) {
          advance(1);
          break;
        }
        advance(1);
      }
      continue;
    }

    if (ch === '`') {
      advance(1);
      while (i < len) {
        if (source[i] === '\\' && i + 1 < len) {
          advance(2);
          continue;
        }
        if (source[i] === '`') {
          advance(1);
          break;
        }
        advance(1);
      }
      continue;
    }

    advance(1);
  }

  return comments;
}

/**
 * Find empty catch blocks that contain neither statements nor comments inside `{ ... }`.
 * Intentional comments like `// keep subject fallback` inside the catch body are NOT flagged.
 */
function findEmptyCatchBlocks(source, { isCSharp = false } = {}) {
  const results = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  const isIdentChar = (c) => c !== undefined && /[A-Za-z0-9_$]/.test(c);

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k++) {
      if (source[i] === '\n') line++;
      i++;
    }
  };

  const skipWhitespaceAndComments = (pos) => {
    let p = pos;
    while (p < len) {
      const c = source[p];
      const n = source[p + 1];
      if (/\s/.test(c)) {
        p++;
        continue;
      }
      if (c === '/' && n === '/') {
        p += 2;
        while (p < len && source[p] !== '\n') p++;
        continue;
      }
      if (c === '/' && n === '*') {
        p += 2;
        while (p < len && !(source[p] === '*' && source[p + 1] === '/')) p++;
        p = Math.min(len, p + 2);
        continue;
      }
      break;
    }
    return p;
  };

  const skipBalancedParens = (pos) => {
    if (source[pos] !== '(') return pos;
    let p = pos + 1;
    let depth = 1;
    while (p < len && depth > 0) {
      const c = source[p];
      const n = source[p + 1];
      if (c === '/' && n === '/') {
        p += 2;
        while (p < len && source[p] !== '\n') p++;
        continue;
      }
      if (c === '/' && n === '*') {
        p += 2;
        while (p < len && !(source[p] === '*' && source[p + 1] === '/')) p++;
        p = Math.min(len, p + 2);
        continue;
      }
      if (c === '"' || c === "'") {
        const q = c;
        p++;
        while (p < len && source[p] !== '\n') {
          if (source[p] === '\\') {
            p += 2;
            continue;
          }
          if (source[p] === q) {
            p++;
            break;
          }
          p++;
        }
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')') depth--;
      p++;
    }
    return p;
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Skip comments
    if (ch === '/' && next === '/') {
      advance(2);
      while (i < len && source[i] !== '\n') advance(1);
      continue;
    }
    if (ch === '/' && next === '*') {
      advance(2);
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          advance(2);
          break;
        }
        advance(1);
      }
      continue;
    }

    // Skip C# verbatim strings
    if (isCSharp && ch === '@' && next === '"') {
      advance(2);
      while (i < len) {
        if (source[i] === '"') {
          if (source[i + 1] === '"') {
            advance(2);
            continue;
          }
          advance(1);
          break;
        }
        advance(1);
      }
      continue;
    }

    // Skip quoted strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      advance(1);
      while (i < len && source[i] !== '\n') {
        if (source[i] === '\\' && i + 1 < len) {
          advance(2);
          continue;
        }
        if (source[i] === quote) {
          advance(1);
          break;
        }
        advance(1);
      }
      continue;
    }

    // Skip JS/TS template literals
    if (!isCSharp && ch === '`') {
      advance(1);
      while (i < len) {
        if (source[i] === '\\' && i + 1 < len) {
          advance(2);
          continue;
        }
        if (source[i] === '`') {
          advance(1);
          break;
        }
        advance(1);
      }
      continue;
    }

    // Detect `catch` keyword
    if (
      ch === 'c' &&
      source.slice(i, i + 5) === 'catch' &&
      !isIdentChar(source[i - 1]) &&
      !isIdentChar(source[i + 5])
    ) {
      const catchLine = line;
      let p = skipWhitespaceAndComments(i + 5);

      // Optional parameter clause: catch (err) / catch (Exception ex)
      if (source[p] === '(') {
        p = skipBalancedParens(p);
        p = skipWhitespaceAndComments(p);
      }

      // Optional C# exception filter: when (...)
      if (
        isCSharp &&
        source.slice(p, p + 4) === 'when' &&
        !isIdentChar(source[p + 4])
      ) {
        p = skipWhitespaceAndComments(p + 4);
        if (source[p] === '(') {
          p = skipBalancedParens(p);
          p = skipWhitespaceAndComments(p);
        }
      }

      // Check block body `{ ... }` — strictly whitespace only means no statements AND no comments
      if (source[p] === '{') {
        let bodyPos = p + 1;
        while (bodyPos < len && /\s/.test(source[bodyPos])) {
          bodyPos++;
        }
        if (source[bodyPos] === '}') {
          results.push(catchLine);
        }
      }

      advance(5);
      continue;
    }

    advance(1);
  }

  return results;
}

function collectDefaultFiles(targetDir) {
  const files = [];

  const walk = (absDir) => {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      const relPath = toPosixPath(path.relative(targetDir, absPath));
      if (isSkippedRelativePath(relPath)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(absPath);
      } else if (entry.isFile()) {
        files.push(relPath);
      }
    }
  };

  for (const dirName of DEFAULT_SCAN_DIRS) {
    const absDir = path.join(targetDir, dirName);
    if (fs.existsSync(absDir) && fs.statSync(absDir).isDirectory()) {
      walk(absDir);
    }
  }

  // Root-level tsconfig*.json and package.json
  try {
    const rootEntries = fs.readdirSync(targetDir, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (!entry.isFile()) continue;
      if (entry.name === 'package.json' || /^tsconfig(\..+)?\.json$/i.test(entry.name)) {
        files.push(entry.name);
      }
    }
  } catch {
    // ignore unreadable root
  }

  return Array.from(new Set(files)).sort();
}

function runGitCommand(args, cwd) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function collectStagedFiles(targetDir) {
  const stdout = runGitCommand(['diff', '--cached', '--name-only', '--diff-filter=ACMR'], targetDir);
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((p) => toPosixPath(p))
    .filter((relPath) => {
      const absPath = path.join(targetDir, relPath);
      return fs.existsSync(absPath) && fs.statSync(absPath).isFile();
    });
}

function collectDiffFiles(targetDir, baseRef) {
  const tryDiff = (range) => {
    const stdout = runGitCommand(['diff', '--name-only', '--diff-filter=ACMR', range], targetDir);
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((p) => toPosixPath(p))
      .filter((relPath) => {
        const absPath = path.join(targetDir, relPath);
        return fs.existsSync(absPath) && fs.statSync(absPath).isFile();
      });
  };

  try {
    return { files: tryDiff(`${baseRef}...HEAD`), fellBack: false };
  } catch {
    try {
      return { files: tryDiff(`${baseRef}..HEAD`), fellBack: false };
    } catch (err) {
      return {
        files: collectDefaultFiles(targetDir),
        fellBack: true,
        fallbackReason: `Git baseRef "${baseRef}" was unavailable (${err instanceof Error ? err.message.split('\n')[0] : 'git error'}); fell back to default full scan.`
      };
    }
  }
}

function isIgnoredByGit(targetDir, relPath) {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', relPath], {
      cwd: targetDir,
      stdio: ['ignore', 'ignore', 'ignore']
    });
    return true;
  } catch {
    return false;
  }
}

function checkTsconfigMainHygiene(targetDir) {
  const findings = [];
  const relPath = 'tsconfig.main.json';
  const absPath = path.join(targetDir, relPath);
  if (!fs.existsSync(absPath)) {
    return findings;
  }

  let raw;
  try {
    raw = fs.readFileSync(absPath, 'utf8');
  } catch (err) {
    findings.push({
      severity: 'error',
      rule: 'tsconfig-main-excludes-tests',
      file: relPath,
      line: 1,
      message: `Unable to read ${relPath}: ${err instanceof Error ? err.message : String(err)}`,
      remediation: 'Ensure tsconfig.main.json is readable valid JSON and excludes test files.'
    });
    return findings;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    findings.push({
      severity: 'error',
      rule: 'tsconfig-main-excludes-tests',
      file: relPath,
      line: 1,
      message: `${relPath} is not valid JSON (${err instanceof Error ? err.message : 'parse error'}).`,
      remediation: 'Fix JSON syntax in tsconfig.main.json and ensure exclude covers __tests__ and *.test.ts.'
    });
    return findings;
  }

  const excludeList = Array.isArray(parsed.exclude) ? parsed.exclude.map(String) : [];
  const excludesTestDir = excludeList.some((pattern) => /__tests__/i.test(pattern));
  const excludesTestFiles = excludeList.some((pattern) => /\.test\.(ts|\*)/i.test(pattern));

  if (!excludesTestDir || !excludesTestFiles) {
    const missing = [];
    if (!excludesTestDir) missing.push('__tests__');
    if (!excludesTestFiles) missing.push('*.test.ts');
    findings.push({
      severity: 'error',
      rule: 'tsconfig-main-excludes-tests',
      file: relPath,
      line: 1,
      message: `tsconfig.main.json "exclude" is missing test exclusion pattern(s): ${missing.join(', ')}.`,
      remediation: 'Add `"exclude": ["src/**/*.test.ts", "src/**/__tests__/**"]` to tsconfig.main.json so test files are never compiled into dist/.'
    });
  }

  return findings;
}

function scanSingleFile(targetDir, relPath, { mode, largeBinaryThresholdBytes }) {
  const findings = [];
  const absPath = path.join(targetDir, relPath);
  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return findings;
  }
  if (!stat.isFile()) {
    return findings;
  }

  const ext = path.extname(relPath).toLowerCase();
  const isDiffOrStaged = mode === 'staged' || mode === 'diff';

  // Read small probe first for large files so we don't load huge binaries into memory
  let probeBuffer;
  try {
    if (stat.size > largeBinaryThresholdBytes) {
      const fd = fs.openSync(absPath, 'r');
      try {
        probeBuffer = Buffer.alloc(Math.min(stat.size, 8192));
        fs.readSync(fd, probeBuffer, 0, probeBuffer.length, 0);
      } finally {
        fs.closeSync(fd);
      }
    } else {
      probeBuffer = fs.readFileSync(absPath);
    }
  } catch {
    return findings;
  }

  const binary = isLikelyBinary(relPath, probeBuffer);

  // Rule 5: Large binary guard (> 5 MB on staged/diff files or unignored binaries)
  if (stat.size > largeBinaryThresholdBytes && binary) {
    const ignored = !isDiffOrStaged && isIgnoredByGit(targetDir, relPath);
    if (!ignored) {
      const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
      const limitMb = (largeBinaryThresholdBytes / (1024 * 1024)).toFixed(0);
      findings.push({
        severity: isDiffOrStaged ? 'error' : 'warning',
        rule: 'large-binary-guard',
        file: relPath,
        line: 1,
        message: `Large binary file detected (${sizeMb} MB exceeds ${limitMb} MB limit).`,
        remediation: 'Remove large binaries from Git tracking, add their path to .gitignore, and distribute them as build/release artifacts.'
      });
    }
  }

  if (binary) {
    return findings;
  }

  // Skip text content scanning for unusually huge non-binary files (> 5 MB)
  if (stat.size > largeBinaryThresholdBytes) {
    return findings;
  }

  const content = probeBuffer.toString('utf8');
  const rawLines = content.split(/\r?\n/);
  const selfScanner = isScannerSelf(relPath);
  const testFile = isTestFile(relPath);
  const mdDoc = isMarkdownDoc(relPath);

  // Rule 1: Hardcoded developer local paths (error) — skip tests, scanner itself, and Markdown docs
  if (!selfScanner && !testFile && !mdDoc) {
    for (let idx = 0; idx < rawLines.length; idx++) {
      const lineText = rawLines[idx];
      for (const pat of LOCAL_PATH_PATTERNS) {
        if (pat.regex.test(lineText)) {
          findings.push({
            severity: 'error',
            rule: 'hardcoded-local-path',
            file: relPath,
            line: idx + 1,
            message: `Hardcoded developer local path detected (${pat.label}).`,
            remediation: 'Replace machine-specific paths with relative paths, environment variables, or runtime path helpers (e.g. path.resolve / os.homedir).'
          });
          break;
        }
      }
    }
  }

  // Rule 2: Hardcoded secrets / private keys / tokens (error) — skip scanner itself
  if (!selfScanner) {
    for (let idx = 0; idx < rawLines.length; idx++) {
      const lineText = rawLines[idx];
      for (const secretPat of SECRET_PATTERNS) {
        if (secretPat.regex.test(lineText)) {
          findings.push({
            severity: 'error',
            rule: 'hardcoded-secret',
            file: relPath,
            line: idx + 1,
            message: `Potential hardcoded secret detected: ${secretPat.name} (value redacted).`,
            remediation: 'Remove the secret from source code immediately, revoke/rotate the credential, and load it from environment variables or CI Secrets.'
          });
          break;
        }
      }
    }
  }

  // Code-specific checks (JS/TS/C#)
  if (!selfScanner && CODE_EXTENSIONS.has(ext)) {
    const isCSharp = ext === '.cs';
    const isJsTs = JS_TS_EXTENSIONS.has(ext);
    const isTs = TS_EXTENSIONS.has(ext);
    const stripped = stripCommentsAndStrings(content, { isCSharp });
    const strippedLines = stripped.split(/\r?\n/);

    if (isJsTs) {
      // Rule 3a: debugger; statement (error)
      for (let idx = 0; idx < strippedLines.length; idx++) {
        if (/(?<!\.)\bdebugger\b(?!\s*:)/.test(strippedLines[idx])) {
          findings.push({
            severity: 'error',
            rule: 'no-debugger',
            file: relPath,
            line: idx + 1,
            message: 'Leftover `debugger` statement found.',
            remediation: 'Remove the `debugger` statement before committing.'
          });
        }
      }
    }

    if (isTs) {
      // Rule 3b: @ts-ignore without explanation (warning) — inspect real comments only
      for (const comment of extractJsTsComments(content)) {
        const commentLines = comment.text.split(/\r?\n/);
        for (let offset = 0; offset < commentLines.length; offset++) {
          const match = commentLines[offset].match(/^\s*\*?\s*@ts-ignore\b(.*)$/);
          if (match) {
            const reason = (match[1] ?? '').replace(/^[\s:;\-—–]+/, '').trim();
            if (reason.length < 4) {
              findings.push({
                severity: 'warning',
                rule: 'ts-ignore-without-reason',
                file: relPath,
                line: comment.line + offset,
                message: '`@ts-ignore` used without an explanation.',
                remediation: 'Fix the underlying type error, or switch to `@ts-expect-error <clear reason>` explaining why suppression is required.'
              });
            }
          }
        }
      }

      // Rule 3b: `as any` (warning)
      for (let idx = 0; idx < strippedLines.length; idx++) {
        if (/\bas\s+any\b/.test(strippedLines[idx])) {
          findings.push({
            severity: 'warning',
            rule: 'no-as-any',
            file: relPath,
            line: idx + 1,
            message: 'Unsafe type assertion `as any` detected.',
            remediation: 'Replace `as any` with a concrete interface/type or `unknown` followed by runtime narrowing.'
          });
        }
      }
    }

    // Rule 3c: Electron security regressions in src/main/**/*.ts (error)
    if (!testFile && /^src\/main\/.*\.ts$/i.test(relPath)) {
      for (let idx = 0; idx < strippedLines.length; idx++) {
        const lineText = strippedLines[idx];
        if (/\bnodeIntegration\s*:\s*true\b/.test(lineText)) {
          findings.push({
            severity: 'error',
            rule: 'electron-security-node-integration',
            file: relPath,
            line: idx + 1,
            message: 'Electron security regression: `nodeIntegration: true` detected in main process.',
            remediation: 'Set `nodeIntegration: false` and expose minimal safe IPC APIs via `preload.ts` and `contextBridge`.'
          });
        }
        if (/\bcontextIsolation\s*:\s*false\b/.test(lineText)) {
          findings.push({
            severity: 'error',
            rule: 'electron-security-context-isolation',
            file: relPath,
            line: idx + 1,
            message: 'Electron security regression: `contextIsolation: false` detected in main process.',
            remediation: 'Set `contextIsolation: true` in BrowserWindow `webPreferences` to isolate renderer and preload contexts.'
          });
        }
      }
    }

    // Rule 6: C# / TypeScript empty catch {} blocks without comment (warning)
    const emptyCatchLines = findEmptyCatchBlocks(content, { isCSharp });
    for (const catchLine of emptyCatchLines) {
      findings.push({
        severity: 'warning',
        rule: 'empty-catch-block',
        file: relPath,
        line: catchLine,
        message: 'Empty `catch` block without an explanatory comment.',
        remediation: 'Handle/log the error or add a brief comment inside the catch block explaining why ignoring it is intentional (e.g. `// ignore cleanup error`).'
      });
    }
  }

  return findings;
}

/**
 * Run the automated code review scan programmatically.
 */
export function runScan(options = {}) {
  const targetDir = path.resolve(options.targetDir || resolveDefaultTargetDir());
  const largeBinaryThresholdBytes =
    typeof options.largeBinaryThresholdBytes === 'number'
      ? options.largeBinaryThresholdBytes
      : LARGE_BINARY_THRESHOLD_BYTES;

  let mode = 'default';
  let baseRef = null;
  let files = [];
  let notes = [];

  if (options.staged) {
    mode = 'staged';
    try {
      files = collectStagedFiles(targetDir);
    } catch (err) {
      notes.push(
        `Could not read git staged files (${err instanceof Error ? err.message.split('\n')[0] : 'git error'}); scanned 0 staged files.`
      );
      files = [];
    }
  } else if (options.diff) {
    mode = 'diff';
    baseRef = options.diff;
    const diffResult = collectDiffFiles(targetDir, baseRef);
    files = diffResult.files;
    if (diffResult.fellBack && diffResult.fallbackReason) {
      mode = 'default';
      notes.push(diffResult.fallbackReason);
    }
  } else {
    files = collectDefaultFiles(targetDir);
  }

  const findings = [];

  // Rule 4: Build hygiene check in project root mode (or when tsconfig.main.json is in scope)
  if (mode === 'default' || files.includes('tsconfig.main.json')) {
    findings.push(...checkTsconfigMainHygiene(targetDir));
  }

  for (const relPath of files) {
    findings.push(
      ...scanSingleFile(targetDir, relPath, {
        mode,
        largeBinaryThresholdBytes
      })
    );
  }

  // Deterministic ordering: errors before warnings, then file, then line, then rule
  findings.sort((a, b) => {
    if (a.severity !== b.severity) {
      return a.severity === 'error' ? -1 : 1;
    }
    if (a.file !== b.file) {
      return a.file.localeCompare(b.file);
    }
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    return a.rule.localeCompare(b.rule);
  });

  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;

  return {
    targetDir,
    mode,
    baseRef,
    scannedFiles: files,
    findings,
    notes,
    summary: {
      filesScanned: files.length,
      errors: errorCount,
      warnings: warningCount,
      passed: errorCount === 0
    }
  };
}

function escapeMarkdownCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * Format a scan result into a clean GitHub-flavored Markdown report.
 */
export function formatMarkdownReport(result) {
  const { summary, findings, mode, baseRef, notes } = result;
  const statusLabel = summary.passed ? 'PASSED (0 errors)' : `FAILED (${summary.errors} error${summary.errors === 1 ? '' : 's'})`;
  const scopeLabel =
    mode === 'staged'
      ? 'Git staged files (`--staged`)'
      : mode === 'diff' && baseRef
        ? `Git diff vs \`${baseRef}\` (\`--diff\`)`
        : 'Repository source files (default)';

  const lines = [
    '## Automated Code Review Scan Report',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Status | **${statusLabel}** |`,
    `| Scope | ${scopeLabel} |`,
    `| Files Scanned | ${summary.filesScanned} |`,
    `| Errors | ${summary.errors} |`,
    `| Warnings | ${summary.warnings} |`,
    ''
  ];

  if (notes.length > 0) {
    lines.push('### Notes', '');
    for (const note of notes) {
      lines.push(`- ${note}`);
    }
    lines.push('');
  }

  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warning');

  if (findings.length === 0) {
    lines.push('No issues detected. All automated static review checks passed.');
    lines.push('');
    return lines.join('\n');
  }

  if (errors.length > 0) {
    lines.push(`### Errors (${errors.length})`, '');
    lines.push('| Location | Rule | Issue | Remediation |');
    lines.push('| --- | --- | --- | --- |');
    for (const f of errors) {
      lines.push(
        `| \`${escapeMarkdownCell(`${f.file}:${f.line}`)}\` | \`${escapeMarkdownCell(f.rule)}\` | ${escapeMarkdownCell(f.message)} | ${escapeMarkdownCell(f.remediation)} |`
      );
    }
    lines.push('');
  }

  if (warnings.length > 0) {
    lines.push(`### Warnings (${warnings.length})`, '');
    lines.push('| Location | Rule | Issue | Remediation |');
    lines.push('| --- | --- | --- | --- |');
    for (const f of warnings) {
      lines.push(
        `| \`${escapeMarkdownCell(`${f.file}:${f.line}`)}\` | \`${escapeMarkdownCell(f.rule)}\` | ${escapeMarkdownCell(f.message)} | ${escapeMarkdownCell(f.remediation)} |`
      );
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function parseCliArgs(argv) {
  const opts = {
    staged: false,
    diff: null,
    markdown: null,
    targetDir: null,
    help: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--staged') {
      opts.staged = true;
    } else if (arg === '--diff') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) {
        throw new Error('Option --diff requires a <baseRef> value.');
      }
      opts.diff = val;
      i++;
    } else if (arg.startsWith('--diff=')) {
      const val = arg.slice('--diff='.length);
      if (!val) throw new Error('Option --diff requires a <baseRef> value.');
      opts.diff = val;
    } else if (arg === '--markdown') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) {
        throw new Error('Option --markdown requires a <filepath> value.');
      }
      opts.markdown = val;
      i++;
    } else if (arg.startsWith('--markdown=')) {
      const val = arg.slice('--markdown='.length);
      if (!val) throw new Error('Option --markdown requires a <filepath> value.');
      opts.markdown = val;
    } else if (arg === '--target-dir') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) {
        throw new Error('Option --target-dir requires a <dir> value.');
      }
      opts.targetDir = val;
      i++;
    } else if (arg.startsWith('--target-dir=')) {
      const val = arg.slice('--target-dir='.length);
      if (!val) throw new Error('Option --target-dir requires a <dir> value.');
      opts.targetDir = val;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (opts.staged && opts.diff) {
    throw new Error('Options --staged and --diff cannot be used together.');
  }

  return opts;
}

function resolveDefaultTargetDir() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'package.json'))) {
    return cwd;
  }
  return DEFAULT_REPO_ROOT;
}

function printHelp() {
  console.log(`Usage: node scripts/code-review-scan.mjs [options]

Options:
  --staged                 Scan only git staged files
  --diff <baseRef>         Scan files changed relative to <baseRef>...HEAD
  --markdown <filepath>    Write a GitHub-flavored Markdown report
  --target-dir <dir>       Override project root directory
  --help, -h               Show this help message
`);
}

function printConsoleReport(result) {
  const { summary, findings, notes, mode, baseRef } = result;
  const scopeDesc =
    mode === 'staged'
      ? 'staged'
      : mode === 'diff' && baseRef
        ? `diff:${baseRef}`
        : 'default';

  console.log(
    `[code-review-scan] scope=${scopeDesc} files=${summary.filesScanned} errors=${summary.errors} warnings=${summary.warnings}`
  );

  for (const note of notes) {
    console.log(`[code-review-scan] note: ${note}`);
  }

  for (const f of findings) {
    const tag = f.severity === 'error' ? 'ERROR' : 'WARN ';
    console.log(`  [${tag}] ${f.file}:${f.line} (${f.rule}) ${f.message}`);
    console.log(`          Fix: ${f.remediation}`);
  }

  if (summary.passed) {
    console.log('[code-review-scan] PASS (0 errors)');
  } else {
    console.error(`[code-review-scan] FAIL (${summary.errors} error${summary.errors === 1 ? '' : 's'})`);
  }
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
    const cli = parseCliArgs(process.argv.slice(2));
    if (cli.help) {
      printHelp();
      process.exit(0);
    }

    const result = runScan({
      staged: cli.staged,
      diff: cli.diff,
      targetDir: cli.targetDir
    });

    if (cli.markdown) {
      const mdPath = path.resolve(process.cwd(), cli.markdown);
      fs.mkdirSync(path.dirname(mdPath), { recursive: true });
      fs.writeFileSync(mdPath, formatMarkdownReport(result), 'utf8');
      console.log(`[code-review-scan] Markdown report written to ${mdPath}`);
    }

    printConsoleReport(result);
    process.exit(result.summary.passed ? 0 : 1);
  } catch (err) {
    console.error(`[code-review-scan] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
