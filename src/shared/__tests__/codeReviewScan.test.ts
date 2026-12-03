import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const SCANNER_SCRIPT = path.join(REPO_ROOT, 'scripts', 'code-review-scan.mjs');
const INSTALL_HOOKS_SCRIPT = path.join(REPO_ROOT, 'scripts', 'install-hooks.mjs');

const tempDirs: string[] = [];

function createTempProject(prefix = 'phonebridge-scan-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFixture(rootDir: string, relPath: string, content: string | Buffer): void {
  const fullPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
}

function writeCleanBaseProject(rootDir: string): void {
  writeFixture(
    rootDir,
    'package.json',
    JSON.stringify({ name: 'fixture-app', version: '0.0.1' }, null, 2)
  );
  writeFixture(
    rootDir,
    'tsconfig.main.json',
    JSON.stringify(
      {
        compilerOptions: { target: 'ES2022', outDir: 'dist' },
        include: ['src/main/**/*.ts', 'src/shared/**/*.ts'],
        exclude: ['src/**/*.test.ts', 'src/**/__tests__/**']
      },
      null,
      2
    )
  );
  writeFixture(
    rootDir,
    'src/main/index.ts',
    [
      'export function createWindowOptions() {',
      '  return {',
      '    webPreferences: {',
      '      contextIsolation: true,',
      '      nodeIntegration: false',
      '    }',
      '  };',
      '}',
      ''
    ].join('\n')
  );
  writeFixture(
    rootDir,
    'bridge-ble/Services/Sample.cs',
    [
      'public class Sample {',
      '  public void Run() {',
      '    try { DoWork(); }',
      '    catch',
      '    {',
      '      // keep subject fallback',
      '    }',
      '  }',
      '}',
      ''
    ].join('\n')
  );
}

function runScannerCli(args: string[], cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [SCANNER_SCRIPT, ...args], {
    cwd,
    encoding: 'utf8'
  });
}

function gitInDir(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('code-review-scan CLI', () => {
  it('passes cleanly with exit code 0 on clean code and commented catch blocks', () => {
    const dir = createTempProject();
    writeCleanBaseProject(dir);
    writeFixture(
      dir,
      'src/renderer/app.ts',
      [
        '// @ts-ignore third-party runtime shim is attached globally',
        'export const ok = true;',
        '// debugger mentioned in a comment should not trigger',
        'export const note = "debugger; in a string should not trigger";',
        ''
      ].join('\n')
    );

    const mdReportPath = path.join(dir, 'reports', 'review-report.md');
    const res = runScannerCli(['--target-dir', dir, '--markdown', mdReportPath]);

    expect(res.status).toBe(0);
    expect(res.stdout).toContain('errors=0 warnings=0');
    expect(res.stdout).toContain('PASS (0 errors)');
    expect(fs.existsSync(mdReportPath)).toBe(true);

    const md = fs.readFileSync(mdReportPath, 'utf8');
    expect(md).toContain('## Automated Code Review Scan Report');
    expect(md).toContain('**PASSED (0 errors)**');
    expect(md).toContain('No issues detected.');
  });

  it('flags hardcoded developer local paths in source files but ignores test files', () => {
    const dir = createTempProject();
    writeCleanBaseProject(dir);

    const winUserPath = ['C:', 'Users', 'alice', 'projects', 'app'].join('\\');
    const antigravityPath = ['D:', 'Antigravity', 'phone-bridge'].join('\\');
    const macUserPath = ['', 'Users', 'bob', 'workspace', ''].join('/');

    writeFixture(
      dir,
      'src/shared/paths.ts',
      [
        `export const p1 = ${JSON.stringify(winUserPath)};`,
        `export const p2 = ${JSON.stringify(antigravityPath)};`,
        `export const p3 = ${JSON.stringify(macUserPath)};`,
        ''
      ].join('\n')
    );

    // Same local path inside a unit test should be ignored
    writeFixture(
      dir,
      'src/shared/__tests__/paths.test.ts',
      `export const sample = ${JSON.stringify(winUserPath)};\n`
    );

    const res = runScannerCli(['--target-dir', dir]);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('src/shared/paths.ts:1 (hardcoded-local-path)');
    expect(res.stdout).toContain('src/shared/paths.ts:2 (hardcoded-local-path)');
    expect(res.stdout).toContain('src/shared/paths.ts:3 (hardcoded-local-path)');
    expect(res.stdout).not.toContain('paths.test.ts');
  });

  it('flags hardcoded secrets and private keys without leaking raw secret values into reports', () => {
    const dir = createTempProject();
    writeCleanBaseProject(dir);

    const fakeGhp = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
    const fakeAnt = 'sk-' + 'ant-api03-1234567890abcdef1234567890';
    const fakeAws = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const fakePem = '-----BEGIN ' + 'RSA PRIVATE KEY-----';

    writeFixture(
      dir,
      'src/shared/secrets.ts',
      [
        `export const gh = "${fakeGhp}";`,
        `export const claude = "${fakeAnt}";`,
        `export const aws = "${fakeAws}";`,
        `export const key = "${fakePem}";`,
        ''
      ].join('\n')
    );

    const mdReportPath = path.join(dir, 'secret-report.md');
    const res = runScannerCli(['--target-dir', dir, '--markdown', mdReportPath]);

    expect(res.status).toBe(1);
    expect(res.stdout).toContain('errors=4');
    expect(res.stdout).toContain('src/shared/secrets.ts:1 (hardcoded-secret)');
    expect(res.stdout).toContain('src/shared/secrets.ts:2 (hardcoded-secret)');
    expect(res.stdout).toContain('src/shared/secrets.ts:3 (hardcoded-secret)');
    expect(res.stdout).toContain('src/shared/secrets.ts:4 (hardcoded-secret)');

    // Never leak raw secret strings into console output or Markdown reports
    const md = fs.readFileSync(mdReportPath, 'utf8');
    expect(res.stdout).not.toContain(fakeGhp);
    expect(res.stdout).not.toContain(fakeAnt);
    expect(md).not.toContain(fakeGhp);
    expect(md).not.toContain(fakeAnt);
    expect(md).toContain('### Errors (4)');
    expect(md).toContain('value redacted');
  });

  it('flags debugger statements and Electron security regressions as errors', () => {
    const dir = createTempProject();
    writeCleanBaseProject(dir);

    writeFixture(
      dir,
      'src/main/insecure.ts',
      [
        'export function openBadWindow() {',
        '  debugger;',
        '  return {',
        '    webPreferences: {',
        '      nodeIntegration: true,',
        '      contextIsolation: false',
        '    }',
        '  };',
        '}',
        ''
      ].join('\n')
    );

    const res = runScannerCli(['--target-dir', dir]);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('src/main/insecure.ts:2 (no-debugger)');
    expect(res.stdout).toContain('src/main/insecure.ts:5 (electron-security-node-integration)');
    expect(res.stdout).toContain('src/main/insecure.ts:6 (electron-security-context-isolation)');
  });

  it('reports warnings for @ts-ignore without reason, as any, and empty catch blocks while exiting 0', () => {
    const dir = createTempProject();
    writeCleanBaseProject(dir);

    writeFixture(
      dir,
      'src/renderer/hygiene.ts',
      [
        '// @ts-ignore',
        'export const value = ({} as any).foo;',
        'export function risky() {',
        '  try {',
        '    return value;',
        '  } catch {}',
        '}',
        ''
      ].join('\n')
    );
    writeFixture(
      dir,
      'bridge-ble/Services/EmptyCatch.cs',
      [
        'public class EmptyCatch {',
        '  public void Cleanup() {',
        '    try { Stop(); } catch { }',
        '  }',
        '}',
        ''
      ].join('\n')
    );

    const res = runScannerCli(['--target-dir', dir]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('errors=0 warnings=4');
    expect(res.stdout).toContain('src/renderer/hygiene.ts:1 (ts-ignore-without-reason)');
    expect(res.stdout).toContain('src/renderer/hygiene.ts:2 (no-as-any)');
    expect(res.stdout).toContain('src/renderer/hygiene.ts:6 (empty-catch-block)');
    expect(res.stdout).toContain('bridge-ble/Services/EmptyCatch.cs:3 (empty-catch-block)');
  });

  it('flags tsconfig.main.json when test files are not excluded', () => {
    const dir = createTempProject();
    writeCleanBaseProject(dir);
    writeFixture(
      dir,
      'tsconfig.main.json',
      JSON.stringify(
        {
          compilerOptions: { target: 'ES2022', outDir: 'dist' },
          include: ['src/main/**/*.ts', 'src/shared/**/*.ts']
        },
        null,
        2
      )
    );

    const res = runScannerCli(['--target-dir', dir]);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('tsconfig.main.json:1 (tsconfig-main-excludes-tests)');
  });

  it('supports --staged, large binary guard (> 5 MB), --diff fallback, and install-hooks', () => {
    const dir = createTempProject('phonebridge-git-');
    writeCleanBaseProject(dir);
    writeFixture(dir, '.githooks/pre-commit', '#!/usr/bin/env sh\nnode scripts/code-review-scan.mjs --staged\n');
    writeFixture(dir, '.githooks/pre-push', '#!/usr/bin/env sh\nnode scripts/code-review-scan.mjs\n');

    gitInDir(dir, ['init']);
    gitInDir(dir, ['config', 'user.email', 'test@example.com']);
    gitInDir(dir, ['config', 'user.name', 'Test User']);
    gitInDir(dir, ['add', '.']);
    gitInDir(dir, ['commit', '-m', 'initial clean commit']);

    // Verify install-hooks configures core.hooksPath cleanly
    const installRes = spawnSync(process.execPath, [INSTALL_HOOKS_SCRIPT, '--target-dir', dir], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    expect(installRes.status).toBe(0);
    expect(gitInDir(dir, ['config', '--get', 'core.hooksPath']).trim()).toBe('.githooks');

    // Stage a > 5 MB binary file and verify --staged blocks it as an error
    const largeBinary = Buffer.alloc(5 * 1024 * 1024 + 1024, 0);
    writeFixture(dir, 'resources/accident.bin', largeBinary);
    gitInDir(dir, ['add', 'resources/accident.bin']);

    const stagedRes = runScannerCli(['--target-dir', dir, '--staged']);
    expect(stagedRes.status).toBe(1);
    expect(stagedRes.stdout).toContain('resources/accident.bin:1 (large-binary-guard)');

    // Unstage and delete large binary so --diff fallback runs on a clean tree
    gitInDir(dir, ['reset', 'HEAD', 'resources/accident.bin']);
    fs.rmSync(path.join(dir, 'resources/accident.bin'));

    // Passing an unavailable baseRef should fall back gracefully to full scan and pass
    const diffFallbackRes = runScannerCli(['--target-dir', dir, '--diff', 'origin/nonexistent-branch-ref']);
    expect(diffFallbackRes.status).toBe(0);
    expect(diffFallbackRes.stdout).toContain('fell back to default full scan');
  });
});
