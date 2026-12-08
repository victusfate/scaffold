import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, isTestFile, runnerFor } from './check-tests-fail-on-base.ts';

assert.equal(runnerFor('scripts/a.test.ts')?.args('x')[0], '--test');
assert.equal(runnerFor('pkg/test_parse.py')?.command, 'pytest');
assert.equal(runnerFor('scripts/test-hook.sh'), null);
assert.ok(isTestFile('scripts/test-hook.sh') && isTestFile('a_test.py') && !isTestFile('scripts/a.ts'));

// A throwaway repo: main has add(); the branch adds subtract() with one real test and one vacuous test.
const repo = mkdtempSync(join(tmpdir(), 'fail-on-base-test-'));
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const write = (path: string, text: string) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text); };
try {
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
  write('src/math.mjs', 'export const add = (a, b) => a + b;\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  git('switch', '-qc', 'feat');
  write('src/math.mjs', 'export const add = (a, b) => a + b;\nexport const subtract = (a, b) => a - b;\n');
  write('src/subtract.test.mjs', "import assert from 'node:assert';\nimport { subtract } from './math.mjs';\nassert.equal(subtract(3, 1), 2);\n");
  write('src/vacuous.test.mjs', "import assert from 'node:assert';\nassert.ok(true);\n");
  write('src/pinned.test.mjs', "// test-locks-behavior: pins add() before a refactor\nimport assert from 'node:assert';\nimport { add } from './math.mjs';\nassert.equal(add(1, 1), 2);\n");
  write('scripts/test-x.sh', 'true\n');
  git('add', '-A'); git('commit', '-qm', 'feat');
  const report = check(repo, 'main');
  assert.deepEqual(report.passedOnBase, ['src/vacuous.test.mjs']);
  assert.deepEqual(report.optedOut, ['src/pinned.test.mjs']);
  assert.deepEqual(report.notChecked, ['scripts/test-x.sh']);
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1, 'the temporary worktree is removed');
} finally {
  rmSync(repo, { recursive: true, force: true });
}
console.log('check-tests-fail-on-base.test: ok');
