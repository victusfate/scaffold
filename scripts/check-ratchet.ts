#!/usr/bin/env node
// check-ratchet.ts — grandfathered exceptions may only shrink.
//
// Agents copy what they see in the codebase: a suppressed lint error or an override pragma reads as an accepted
// convention. This check counts both and fails when either count rises above the committed baseline:
//   - eslintSuppressions: the summed counts in eslint-suppressions.json (ESLint's bulk suppressions);
//   - overrides: `quality-override:` / `quality-ok:` pragmas at the start of a comment line in tracked source,
//     except `quality-ok: magic-number`, which names a constant's meaning rather than excusing a violation.
// Test files and docs/ are skipped: tests carry pragmas as fixtures, and design records quote them.
// When a count falls, the check lowers the baseline file and fails once, so the lower number gets committed
// and the ratchet tightens (the same contract as ESLint's unpruned suppressions).
//
//   node scripts/check-ratchet.ts            check against .quality-baseline.json
//   node scripts/check-ratchet.ts --write    write today's counts as the baseline (first run in a repo)

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TEST_FILE } from './check-tests-fail-on-base.ts';

const BASELINE = '.quality-baseline.json';
const SUPPRESSIONS = 'eslint-suppressions.json';
const PRAGMA = /^\s*(?:\/\/|#|<!--)\s*quality-(?:override|ok):\s*(\S[^—]*?)\s*—/;
const NOT_SOURCE = /^docs\/|^\.agent\//;

export type Counts = { eslintSuppressions: number; overrides: number };

type Suppressions = Record<string, Record<string, { count: number }>>;

export function countSuppressions(json: Suppressions): number {
  return Object.values(json).flatMap(rules => Object.values(rules)).reduce((sum, rule) => sum + rule.count, 0);
}

/** Override pragmas in one file's text; magic-number rationale is not counted. */
export function countPragmas(text: string): number {
  return text.split('\n').filter(line => {
    const criterion = PRAGMA.exec(line)?.[1];
    return criterion !== undefined && criterion.trim() !== 'magic-number';
  }).length;
}

export function isCounted(path: string): boolean {
  return !TEST_FILE.test(path) && !NOT_SOURCE.test(path);
}

export function compare(baseline: Counts, current: Counts): { errors: string[]; lowered: Counts | null } {
  const errors: string[] = [];
  const lowered = { ...baseline };
  let fell = false;
  for (const key of Object.keys(baseline) as (keyof Counts)[]) {
    if (current[key] > baseline[key]) {
      errors.push(`${key} rose from ${baseline[key]} to ${current[key]}. Fix the code the new exception covers instead of ` +
        `suppressing it. If the exception is genuinely right, raise ${key} in ${BASELINE} in the same PR and say why in its body.`);
    } else if (current[key] < baseline[key]) {
      lowered[key] = current[key];
      fell = true;
    }
  }
  return { errors, lowered: fell ? lowered : null };
}

function measure(): Counts {
  const eslintSuppressions = existsSync(SUPPRESSIONS) ? countSuppressions(JSON.parse(readFileSync(SUPPRESSIONS, 'utf8')) as Suppressions) : 0;
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(f => f && isCounted(f) && existsSync(f));
  const overrides = files.reduce((sum, f) => sum + countPragmas(readFileSync(f, 'utf8')), 0);
  return { eslintSuppressions, overrides };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const current = measure();
  const write = (counts: Counts) => writeFileSync(BASELINE, JSON.stringify(counts, null, 2) + '\n');
  const writeFlag = process.argv.includes('--write');
  if (writeFlag || !existsSync(BASELINE)) {
    if (!writeFlag) console.log(`check-ratchet: no ${BASELINE}; writing today's counts as the baseline`);
    write(current);
    console.log(`check-ratchet: baseline ${JSON.stringify(current)}`);
    process.exit(0);
  }
  const { errors, lowered } = compare(JSON.parse(readFileSync(BASELINE, 'utf8')) as Counts, current);
  for (const e of errors) console.error(`check-ratchet: ${e}`);
  if (errors.length) process.exit(1);
  if (lowered) {
    write(lowered);
    console.error(`check-ratchet: exceptions fell, so ${BASELINE} is now ${JSON.stringify(lowered)}; commit it to lock in the gain`);
    process.exit(1);
  }
  console.log(`check-ratchet: OK ${JSON.stringify(current)}`);
}
