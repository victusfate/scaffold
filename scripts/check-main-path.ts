#!/usr/bin/env node
// check-main-path.ts — work is complete only when it reaches main, and only main ships.
//
// Three silent ways the path to main breaks, each found in a consumer where a working branch went 11 days and
// thousands of commits without reaching main while releases shipped from the branch:
//   - drift: the working branch is too far ahead of origin/main (days since its oldest unmerged commit, or
//     commits ahead). Nobody notices because the branch keeps shipping and its own checks keep passing.
//   - required: branch protection or a ruleset requires a status-check context no workflow job emits (a
//     renamed or deleted job). Every PR then blocks forever, and draft PRs, which skip CI, hide it.
//   - local: a hosted PR job has no local equivalent in the project's local gate, so a local PASS no longer
//     means the PR passes. The map lives in .agent/local-gate.json: { "covers": { "<job name>": "<local step>" } }.
//
//   node scripts/check-main-path.ts drift [--max-days N] [--max-commits N] [--main origin/main]
//   node scripts/check-main-path.ts required [--branch main]     (needs gh; passes with a note when it can't read)
//   node scripts/check-main-path.ts local
//   node scripts/check-main-path.ts all

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

// quality-ok: magic-number — two days of unmerged work is the most a working branch should hold
export const MAX_DAYS = 2;
// quality-ok: magic-number — a batch larger than this is too big to review as one PR
export const MAX_COMMITS = 200;
const SECONDS_PER_DAY = 86_400;
const MS_PER_SECOND = 1_000;
const WORKFLOWS = '.github/workflows';
const LOCAL_GATE = '.agent/local-gate.json';

const run = (cmd: string, args: string[]): string =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

export interface Drift { oldestUnmergedEpoch: number | null; commitsAhead: number; nowEpoch: number }
export interface Limits { maxDays: number; maxCommits: number }

/** Fails when the working branch holds unmerged work older than maxDays or more than maxCommits commits. */
export function drift(d: Drift, limits: Limits = { maxDays: MAX_DAYS, maxCommits: MAX_COMMITS }): string[] {
  if (d.oldestUnmergedEpoch === null || d.commitsAhead === 0) return [];
  const days = (d.nowEpoch - d.oldestUnmergedEpoch) / SECONDS_PER_DAY;
  const errors: string[] = [];
  if (days > limits.maxDays) errors.push(`working branch holds work ${days.toFixed(1)} days old that is not on main (max ${limits.maxDays}): open or merge the PR to main`);
  if (d.commitsAhead > limits.maxCommits) errors.push(`working branch is ${d.commitsAhead} commits ahead of main (max ${limits.maxCommits}): merge to main in smaller batches`);
  return errors;
}

/** Check-run names a workflow's jobs report: the job's `name:` when set, else its id. A matrix job reports `<name> (<values>)`. */
export function jobNames(yaml: string): string[] {
  const names: string[] = [];
  const lines = yaml.split('\n');
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (start < 0) return names;
  let current: { id: string; name?: string } | null = null;
  const flush = () => { if (current) names.push(current.name ?? current.id); };
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const job = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (job) { flush(); current = { id: job[1] }; continue; }
    const name = /^ {4}name:\s*['"]?(.+?)['"]?\s*$/.exec(line);
    if (name && current && current.name === undefined) current.name = name[1];
  }
  flush();
  return names;
}

/** Jobs of workflows that run on pull requests: the hosted checks a PR to main gets. */
export function hostedPrJobs(dir = WORKFLOWS): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).flatMap((f) => {
    const yaml = readFileSync(join(dir, f), 'utf8');
    return /\bpull_request(_target)?\b/.test(yaml) ? jobNames(yaml) : [];
  });
}

export function requiredErrors(required: string[], emitted: string[]): string[] {
  const emits = (c: string) => emitted.some((j) => c === j || c.startsWith(`${j} (`));
  return required.filter((c) => !emits(c))
    .map((c) => `required check "${c}" is emitted by no workflow job: every PR to main blocks; require a job that exists (jobs: ${emitted.join(', ') || 'none'})`);
}

export function localErrors(hosted: string[], covers: Record<string, string>): string[] {
  return hosted.filter((j) => !covers[j])
    .map((j) => `hosted job "${j}" has no local equivalent in ${LOCAL_GATE}: a local PASS no longer means the PR passes`);
}

function readRequired(branch: string): string[] | null {
  try {
    const repo = run('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
    const contexts = new Set<string>();
    try {
      run('gh', ['api', `repos/${repo}/branches/${branch}/protection/required_status_checks`, '--jq', '.contexts[]'])
        .split('\n').filter(Boolean).forEach((c) => contexts.add(c));
    } catch { /* quality-ok: silent-catch — no classic protection on the branch is a valid state */ }
    run('gh', ['api', `repos/${repo}/rules/branches/${branch}`, '--jq',
      '.[] | select(.type=="required_status_checks") | .parameters.required_status_checks[].context'])
      .split('\n').filter(Boolean).forEach((c) => contexts.add(c));
    return [...contexts];
  } catch { return null; } // quality-ok: silent-catch — gh missing or unauthenticated; reported as a note
}

type Options = { 'max-days'?: string; 'max-commits'?: string; main?: string; branch?: string };

function driftErrors(v: Options): string[] {
  const range = `${v.main ?? 'origin/main'}..HEAD`;
  const oldest = run('git', ['log', '--reverse', '--format=%ct', range]).split('\n')[0];
  return drift({ oldestUnmergedEpoch: oldest ? Number(oldest) : null, commitsAhead: Number(run('git', ['rev-list', '--count', range])),
    nowEpoch: Math.floor(Date.now() / MS_PER_SECOND) },
  { maxDays: Number(v['max-days'] ?? MAX_DAYS), maxCommits: Number(v['max-commits'] ?? MAX_COMMITS) });
}

function requiredCheckErrors(v: Options): string[] {
  const required = readRequired(v.branch ?? 'main');
  if (required !== null) return requiredErrors(required, hostedPrJobs());
  console.log('note: could not read branch protection (gh missing or no access); required-check names not verified');
  return [];
}

function localGateErrors(): string[] {
  const gate = existsSync(LOCAL_GATE) ? JSON.parse(readFileSync(LOCAL_GATE, 'utf8')) as { covers?: Record<string, string> } : {};
  return localErrors(hostedPrJobs(), gate.covers ?? {});
}

const MODES: Record<string, (v: Options) => string[]> = { drift: driftErrors, required: requiredCheckErrors, local: localGateErrors };

function main(): number {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    'max-days': { type: 'string' }, 'max-commits': { type: 'string' }, main: { type: 'string' }, branch: { type: 'string' } } });
  const mode = positionals[0] ?? 'all';
  const checks = mode === 'all' ? Object.values(MODES) : [MODES[mode]];
  if (!checks[0]) { console.error(`unknown mode ${mode}: drift | required | local | all`); return 2; }
  const errors = checks.flatMap((c) => c(values));
  errors.forEach((e) => console.error(`FAIL: ${e}`));
  if (!errors.length) console.log(`PASS: main path (${mode})`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
