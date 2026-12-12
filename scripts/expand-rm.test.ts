import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { expandRm, rmLine } from './expand-rm.ts';

const base = mkdtempSync(path.join(tmpdir(), 'expand-rm-')).replaceAll('\\', '/');
for (const d of ['lane-a/out/run1', 'lane-a/out/run2', 'lane-b/out/run1', 'keep']) mkdirSync(`${base}/${d}`, { recursive: true });
test.after(() => rmSync(base, { recursive: true, force: true }));

void test('expands a glob to the literal paths below a root', () => {
  assert.deepEqual(expandRm([`${base}/lane-a/out/run*`], [`${base}/lane-a/out`]).sort(), [`${base}/lane-a/out/run1`, `${base}/lane-a/out/run2`]);
});

void test('a root may itself be a glob', () => {
  assert.equal(expandRm([`${base}/*/out/run1`], [`${base}/*/out`]).length, 2);
});

void test('refuses a root itself, anything outside the roots, and empty matches', () => {
  assert.throws(() => expandRm([`${base}/lane-a/out`], [`${base}/lane-a/out`]), /not strictly below/);
  assert.throws(() => expandRm([`${base}/keep`], [`${base}/lane-a/out`]), /not strictly below/);
  assert.throws(() => expandRm([`${base}/lane-a/out/zz*`], [`${base}/lane-a/out`]), /no match/);
  assert.throws(() => expandRm([`${base}/keep`], []), /--root/);
});

void test('a root is matched on whole path segments', () => {
  mkdirSync(`${base}/lane-a/outside`, { recursive: true });
  assert.throws(() => expandRm([`${base}/lane-a/outside`], [`${base}/lane-a/out`]), /not strictly below/);
});

void test('prints one single-quoted rm line', () => {
  assert.equal(rmLine(['/x/a', "/x/it's"]), `rm -rf '/x/a' '/x/it'\\''s'`);
});
