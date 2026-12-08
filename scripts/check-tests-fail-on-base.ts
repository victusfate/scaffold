#!/usr/bin/env node
// check-tests-fail-on-base.ts — a new test must fail on the code it claims to cover.
//
// A test written alongside a change should fail before the change and pass after it. One that already passes
// on the merge base proves nothing about the change: it is vacuous or tests something else. This copies the
// test files added or changed since the merge base into a temporary worktree of that base and runs each one.
// Passing there is reported. A refactor test that deliberately locks in existing behaviour opts out with a
// `// test-locks-behavior: <reason>` (or `#`) comment line. Runners: node --test (*.test.ts/js/mjs) and pytest (test_*.py,
// *_test.py); any other test file is listed as not checked, never counted as a pass.
//
//   node scripts/check-tests-fail-on-base.ts [--base main]

import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const LOCKS_BEHAVIOR = /^\s*(?:\/\/|#)\s*test-locks-behavior:\s*\S/m;
// quality-ok: magic-number — ten minutes for one test file before it counts as failing on the base
const TEST_TIMEOUT_MS = 600_000;

export type Runner = { command: string; args: (file: string) => string[] } | null;

export function runnerFor(path: string): Runner {
  if (/\.test\.(ts|js|mjs)$/.test(path)) return { command: process.execPath, args: file => ['--test', file] };
  if (/(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(path)) return { command: 'pytest', args: file => ['-q', file] };
  return null;
}

/** One definition of a test file, shared with check-ratchet.ts. */
export const TEST_FILE = /\.test\.[a-z]+$|(^|\/)test_[^/]*\.py$|_test\.py$|(^|\/)test-[^/]*\.sh$/;

export function isTestFile(path: string): boolean {
  return TEST_FILE.test(path);
}

export interface Report { passedOnBase: string[]; notChecked: string[]; optedOut: string[] }

export function check(repo: string, base: string): Report {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const mergeBase = git('merge-base', base, 'HEAD');
  const changed = git('diff', '--name-only', '--diff-filter=AM', mergeBase, 'HEAD').split('\n').filter(f => f && isTestFile(f));
  const report: Report = { passedOnBase: [], notChecked: [], optedOut: [] };
  if (!changed.length) return report;
  const tree = mkdtempSync(join(tmpdir(), 'fail-on-base-'));
  git('worktree', 'add', '--detach', '--quiet', tree, mergeBase);
  try {
    if (existsSync(join(repo, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(tree, 'node_modules'));
    for (const file of changed) {
      const runner = runnerFor(file);
      if (LOCKS_BEHAVIOR.test(readFileSync(join(repo, file), 'utf8'))) report.optedOut.push(file);
      else if (!runner) report.notChecked.push(file);
      else {
        mkdirSync(dirname(join(tree, file)), { recursive: true });
        copyFileSync(join(repo, file), join(tree, file));
        // Under a parent `node --test`, NODE_TEST_CONTEXT makes the child report upward and exit 0; run it standalone.
        const env = { ...process.env, NODE_TEST_CONTEXT: undefined };
        const run = spawnSync(runner.command, runner.args(file), { cwd: tree, env, stdio: 'ignore', timeout: TEST_TIMEOUT_MS });
        if (run.status === 0) report.passedOnBase.push(file);
      }
    }
  } finally {
    git('worktree', 'remove', '--force', tree);
    rmSync(tree, { recursive: true, force: true });
  }
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: { base } } = parseArgs({ options: { base: { type: 'string', default: 'main' } } });
  const report = check(process.cwd(), base);
  for (const f of report.notChecked) console.log(`check-tests-fail-on-base: not checked (no runner): ${f}`);
  for (const f of report.optedOut) console.log(`check-tests-fail-on-base: locks existing behaviour by its own note: ${f}`);
  for (const f of report.passedOnBase) {
    console.error(`check-tests-fail-on-base: ${f} already passes on ${base}, so it proves nothing about this change. ` +
      'Make it assert the new behaviour, or add "test-locks-behavior: <reason>" if it deliberately pins existing behaviour.');
  }
  if (report.passedOnBase.length) process.exit(1);
  console.log('check-tests-fail-on-base: OK');
}
