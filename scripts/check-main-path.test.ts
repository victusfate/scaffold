import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drift, hostedPrJobs, jobNames, localErrors, requiredErrors, MAX_COMMITS, MAX_DAYS } from './check-main-path.ts';

const DAY = 86_400;
const now = 1_800_000_000;

// Drift: nothing unmerged passes; work older than the limit, or too many commits, fails with the reason.
const at = (daysAgo: number | null, commitsAhead: number) =>
  ({ oldestUnmergedEpoch: daysAgo === null ? null : now - daysAgo * DAY, commitsAhead, nowEpoch: now });
assert.deepEqual(drift(at(null, 0)), []);
assert.deepEqual(drift(at(1, 3)), []);
assert.match(drift(at(MAX_DAYS + 9, 3))[0], /11\.0 days old that is not on main/);
assert.match(drift(at(1, MAX_COMMITS + 1))[0], /commits ahead of main/);
assert.equal(drift(at(11, 2834)).length, 2);
assert.deepEqual(drift(at(5, 3), { maxDays: 7, maxCommits: MAX_COMMITS }), []);

// Job names: a job's `name:` is its check-run name; without one, the job id is.
const quality = [
  'name: Quality Gate', 'on:', '  pull_request:', 'jobs:',
  '  mechanical:', '    name: Mechanical checks', '    runs-on: ubuntu-latest', '    steps:', '      - name: Not a job name',
  '  shellcheck:', '    runs-on: ubuntu-latest',
].join('\n');
assert.deepEqual(jobNames(quality), ['Mechanical checks', 'shellcheck']);
assert.deepEqual(jobNames('name: x\non: push\n'), []);

// Required checks: a context no job emits blocks every PR, the renamed-workflow case.
assert.deepEqual(requiredErrors(['Mechanical checks'], ['Mechanical checks', 'shellcheck']), []);
const stale = requiredErrors(['ci', 'quality', 'Mechanical checks'], ['Mechanical checks']);
assert.equal(stale.length, 2);
assert.match(stale[0], /required check "ci" is emitted by no workflow job/);
// A matrix job reports one check per leg, `<job> (<values>)`.
assert.deepEqual(requiredErrors(['loop (ubuntu-latest)'], ['loop']), []);
assert.equal(requiredErrors(['looper (x)'], ['loop']).length, 1);

// Hosted PR jobs come only from workflows that run on pull requests.
const dir = mkdtempSync(join(tmpdir(), 'main-path-'));
try {
  mkdirSync(join(dir, 'wf'));
  writeFileSync(join(dir, 'wf', 'quality.yml'), quality);
  writeFileSync(join(dir, 'wf', 'release.yml'), 'name: Release\non:\n  push:\njobs:\n  tag:\n    runs-on: ubuntu-latest\n');
  assert.deepEqual(hostedPrJobs(join(dir, 'wf')), ['Mechanical checks', 'shellcheck']);
  assert.deepEqual(hostedPrJobs(join(dir, 'missing')), []);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// Local coverage: every hosted PR job needs a named local equivalent.
assert.deepEqual(localErrors(['Mechanical checks'], { 'Mechanical checks': 'preflight: mechanical' }), []);
assert.match(localErrors(['Mechanical checks', 'Security scan'], { 'Mechanical checks': 'x' })[0], /"Security scan" has no local equivalent/);
