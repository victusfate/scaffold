#!/usr/bin/env node
// hotspots.ts — find the ~1% of items that carry most of a measure, by applying the 80/20 cut in rounds.
//
// Performance work in general form: measure, fix the largest consumer, measure again. Each round keeps the
// smallest set of heaviest items that holds 80% of what the previous round kept, until about 1% of the items
// remain or the next cut is no more concentrated than equal weights. If the first cut keeps more than half the
// items, the measure is flat: no few items dominate it, and fixing them one by one will not move it.
// Design: docs/hotspots/design.md.
//
//   node scripts/hotspots.ts [churn|fixes|lines] [--since <date>] [--max-files N] [-- <git pathspec>...]
//   node scripts/hotspots.ts --input <file|-> [--sep <s>]      # `key number` lines, or a .cpuprofile
//   common: [--depth N | --leaf] [--share 0.8] [--target 0.01] [--top 20] [--json]

import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs as parseFlags } from 'node:util';

export interface Item { key: string; weight: number }
export interface Round { kept: number; itemShare: number; weightShare: number }
/** `stopped` is the cut that was refused because it was no more concentrated than equal weights. */
export interface Cut { items: number; total: number; rounds: Round[]; stopped?: Round; flat: boolean; focus: Item[] }
export interface Measured { items: Item[]; notes: string[] }

const DEFAULT_SHARE = 0.8;
const DEFAULT_TARGET = 0.01;
const FLAT_SHARE = 0.5;
const EPSILON = 1e-9;

const sum = (list: Item[]): number => list.reduce((total, item) => total + item.weight, 0);
const toItems = (totals: Map<string, number>): Item[] => [...totals].map(([key, weight]) => ({ key, weight }));
const PERCENT = 100;
const percent = (share: number): string => `${(share * PERCENT).toFixed(1)}%`;
const SHARE_WIDTH = percent(1).length;
const amount = (weight: number): string => Number.isInteger(weight) ? String(weight) : weight.toFixed(1);
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;
function byKey(a: Item, b: Item): number {
  if (a.key < b.key) return -1;
  return a.key > b.key ? 1 : 0;
}
const heaviestFirst = (a: Item, b: Item): number => b.weight - a.weight || byKey(a, b);

/** The smallest heaviest-first prefix of `sorted` that holds at least `share` of its weight. */
function cut(sorted: Item[], share: number): Item[] {
  const goal = sum(sorted) * share * (1 - EPSILON);
  let held = 0;
  for (let i = 0; i < sorted.length; i++) {
    held += sorted[i].weight;
    if (held >= goal) return sorted.slice(0, i + 1);
  }
  return sorted;
}

/** More than half the items are needed to hold the share: no few items dominate. */
const isFlat = (items: number, firstKept: number): boolean => items > 1 && firstKept / items > FLAT_SHARE;

function assertFraction(name: string, value: number): void {
  if (!(value > 0 && value < 1)) throw new Error(`${name} must be between 0 and 1`);
}

export function cutRounds(input: Item[], share = DEFAULT_SHARE, target = DEFAULT_TARGET): Cut {
  assertFraction('share', share);
  assertFraction('target', target);
  const all = [...input].sort(heaviestFirst);
  const total = sum(all);
  if (total <= 0) return { items: all.length, total, rounds: [], flat: false, focus: [] };
  const goal = Math.max(1, Math.ceil(all.length * target));
  const rounds: Round[] = [];
  const round = (list: Item[]): Round => ({ kept: list.length, itemShare: list.length / all.length, weightShare: sum(list) / total });
  let kept = all;
  let stopped: Round | undefined;
  while (kept.length > goal) {
    const next = cut(kept, share);
    // Equal weights need `share` of the items to hold `share` of the weight; a cut no better than that picks
    // among similar items by key order, so recursion ends here and the refused cut is the reason.
    if (next.length >= kept.length * share * (1 - EPSILON)) { stopped = round(next); break; }
    kept = next;
    rounds.push(round(kept));
  }
  const first = rounds[0] ?? stopped;
  return { items: all.length, total, rounds, stopped, flat: first !== undefined && isFlat(all.length, first.kept), focus: kept };
}

// ── Input: `key number` lines and grouping ──────────────────────────────────────────────────────────

const WEIGHT_LINE = /^(.*\S)\s+(\S+)\s*$/;
// `# note` and a bare `#` are comments; `#build 12` is a key that starts with #.
const COMMENT = /^\s*#(\s|$)/;

/** One item per `key number` line (folded stacks, `path<TAB>ms`, …); blank and comment lines are skipped. */
export function parseWeights(text: string): Item[] {
  return text.split('\n').flatMap((line, index) => {
    if (!line.trim() || COMMENT.test(line)) return [];
    const match = WEIGHT_LINE.exec(line);
    const weight = match ? Number(match[2]) : NaN;
    if (!match || !Number.isFinite(weight) || weight < 0) throw new Error(`line ${index + 1}: expected "<key> <non-negative number>"`);
    return [{ key: match[1], weight }];
  });
}

/** Call stacks are `;`-separated (folded format); anything else is treated as a path. */
export const defaultSep = (items: Item[]): string => items.some(item => item.key.includes(';')) ? ';' : '/';

export interface Grouping { sep: string; depth?: number; leaf?: boolean }

/** Sum items by full key, by the first `depth` segments, or by the last segment (`leaf`). */
export function group(items: Item[], { sep, depth, leaf }: Grouping): Item[] {
  if (depth !== undefined && leaf) throw new Error('group by depth or leaf, not both');
  if (depth !== undefined && !(Number.isInteger(depth) && depth >= 1)) throw new Error('depth must be a whole number of 1 or more');
  const keyOf = (key: string): string => {
    const segments = key.split(sep);
    if (leaf) return segments.at(-1)!;
    return depth === undefined ? key : segments.slice(0, depth).join(sep);
  };
  const totals = new Map<string, number>();
  for (const item of items) {
    const key = keyOf(item.key);
    totals.set(key, (totals.get(key) ?? 0) + item.weight);
  }
  return toItems(totals);
}

function groupingLabel({ sep, depth, leaf }: Grouping): string {
  if (leaf) return `last segment of "${sep}"`;
  if (depth !== undefined) return `first ${plural(depth, 'segment')} of "${sep}"`;
  return 'full key';
}

// ── Input: .cpuprofile (node --cpu-prof, Chrome DevTools) ───────────────────────────────────────────

interface CallFrame { functionName: string; url: string; lineNumber: number }
interface ProfileNode { id: number; callFrame: CallFrame; hitCount?: number; children?: number[] }
interface Profile { nodes: ProfileNode[]; startTime?: number; endTime?: number; samples?: number[]; timeDeltas?: number[] }

const IDLE_FRAME = '(idle)';
const MICROSECONDS_PER_MS = 1000;

function parseProfile(text: string): Profile {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('not a .cpuprofile: invalid JSON'); }
  if (!value || typeof value !== 'object' || !Array.isArray((value as Profile).nodes)) throw new Error('not a .cpuprofile: no nodes array');
  return value as Profile;
}

function frameLabel({ functionName, url, lineNumber }: CallFrame, cwd: string): string {
  const name = (functionName || '(anonymous)').replaceAll(';', '_');
  if (!url) return name;
  let path = url;
  if (url.startsWith('file://')) {
    const inCwd = relative(cwd, fileURLToPath(url));
    path = inCwd.startsWith('..') || isAbsolute(inCwd) ? fileURLToPath(url) : inCwd.split(sep).join('/');
  }
  return `${name} ${path.replaceAll(';', '_')}:${lineNumber + 1}`;
}

/** Sample i lasts until sample i+1 (DevTools' rule): `timeDeltas[i + 1]`, and the last one until `endTime`. */
function sampleDurations({ startTime, endTime, timeDeltas }: Profile & { timeDeltas: number[] }): number[] {
  const lastAt = (startTime ?? 0) + timeDeltas.reduce((total, delta) => total + delta, 0);
  return timeDeltas.map((_, i) => i + 1 < timeDeltas.length ? timeDeltas[i + 1] : Math.max(0, (endTime ?? lastAt) - lastAt));
}

interface Weights { self: Map<number, number>; unit: string }

function countSamples(samples: number[], weightOf: (i: number) => number): Map<number, number> {
  const self = new Map<number, number>();
  samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + weightOf(i)));
  return self;
}

/** Self time per node: sample durations when recorded, else one per sample, else hit counts. */
function selfWeights(profile: Profile, notes: string[]): Weights {
  const { samples, timeDeltas } = profile;
  if (samples?.length && timeDeltas?.length === samples.length) {
    const durations = sampleDurations({ ...profile, timeDeltas });
    return { self: countSamples(samples, i => durations[i] / MICROSECONDS_PER_MS), unit: 'ms' };
  }
  if (samples?.length) {
    notes.push(`${timeDeltas ? 'timeDeltas do not match samples' : 'the profile has no sample timings'}: weights are sample counts, not ms`);
    return { self: countSamples(samples, () => 1), unit: 'samples' };
  }
  if (!profile.nodes.some(node => node.hitCount !== undefined)) throw new Error('not a .cpuprofile: no samples or hit counts, so the measure is unknown');
  notes.push('the profile has no samples: weights are hit counts, not ms');
  return { self: new Map(profile.nodes.map(node => [node.id, node.hitCount ?? 0])), unit: 'samples' };
}

/** Frame labels from the root's child down to `id`; the parentless root itself is not a frame. */
function stackOf(id: number, byId: Map<number, ProfileNode>, parent: Map<number, number>, cwd: string): string[] {
  const frames: string[] = [];
  const seen = new Set<number>();
  for (let at = id; parent.has(at); at = parent.get(at)!) {
    if (seen.has(at)) throw new Error('not a .cpuprofile: a cycle in nodes');
    seen.add(at);
    frames.unshift(frameLabel(byId.get(at)!.callFrame, cwd));
  }
  return frames;
}

/** Items are call stacks (root first, `;`-separated) weighted by self time; `(idle)` is excluded. */
export function readCpuProfile(text: string, cwd: string): Measured {
  const profile = parseProfile(text);
  const notes: string[] = [];
  const byId = new Map(profile.nodes.map(node => [node.id, node]));
  const parent = new Map<number, number>();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const { self, unit } = selfWeights(profile, notes);
  let idle = 0, atRoot = 0;
  const items: Item[] = [];
  for (const [id, weight] of self) {
    if (!byId.has(id)) continue;
    const frames = stackOf(id, byId, parent, cwd);
    if (!frames.length) atRoot += weight;
    else if (frames.at(-1) === IDLE_FRAME) idle += weight;
    else if (weight > 0) items.push({ key: frames.join(';'), weight });
  }
  notes.push(...exclusionNotes(idle, atRoot, unit));
  return { items, notes };
}

function exclusionNotes(idle: number, atRoot: number, unit: string): string[] {
  const notes: string[] = [];
  if (idle > 0) notes.push(`excluded ${idle.toFixed(1)} ${unit} of ${IDLE_FRAME} (time not spent working)`);
  if (atRoot > 0) notes.push(`excluded ${atRoot.toFixed(1)} ${unit} sampled at the root node (no function to name)`);
  return notes;
}

// ── Input: git (churn, fixes, lines over tracked files) ─────────────────────────────────────────────

type GitMeasure = 'churn' | 'fixes' | 'lines';
interface GitOptions { cwd: string; since?: string; maxFiles: number; pathspec: string[] }
/** GitOptions plus the repository's top directory, which `git log` paths are relative to. */
interface GitRun extends GitOptions { top: string }

const DEFAULT_MAX_FILES = 50;
// Lockfiles change with every dependency bump and would dominate churn without saying anything about the code.
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|go\.sum|mix\.lock|pubspec\.lock|Podfile\.lock|flake\.lock)$/;
const FIX_SUBJECT = /^(fix|hotfix|revert)\b/i;
const SUBJECT_MARK = '\x1e';
const GIT_BUFFER = 1 << 30;

const git = (cwd: string, args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: GIT_BUFFER });

/** Tracked files matching the pathspec (relative to `cwd`), named from the repository root like `git log`. */
function trackedFiles({ cwd, pathspec }: GitOptions, notes: string[]): string[] {
  const all = git(cwd, ['ls-files', '-z', '--full-name', '--', ...pathspec]).split('\0').filter(Boolean);
  const kept = all.filter(file => !LOCKFILE.test(file));
  if (kept.length < all.length) notes.push(`excluded ${all.length - kept.length} lockfile(s)`);
  return kept;
}

function lineCounts(top: string, files: string[], notes: string[]): Item[] {
  let binary = 0, unreadable = 0;
  const items = files.flatMap(file => {
    let content: Buffer;
    try { content = readFileSync(join(top, file)); } catch { unreadable++; return []; } // counted and reported in a note below
    if (content.includes(0)) { binary++; return []; }
    const text = content.toString('utf8');
    return [{ key: file, weight: text.split('\n').length - (text.endsWith('\n') || !text ? 1 : 0) }];
  });
  if (binary) notes.push(`${binary} binary file(s) are not items`);
  if (unreadable) notes.push(`${unreadable} tracked path(s) could not be read as files (submodules, directory links, deleted files) and are not items`);
  return items;
}

/** Commits as [subject, files], from `git log -z`: a subject token starts with SUBJECT_MARK, files follow. */
function commits(top: string, since: string | undefined): [string, string[]][] {
  const window = since ? [`--since=${since}`] : [];
  const out: [string, string[]][] = [];
  for (const token of git(top, ['log', '--no-merges', '-z', `--format=${SUBJECT_MARK}%s`, '--name-only', ...window]).split('\0')) {
    if (token.startsWith(SUBJECT_MARK)) out.push([token.slice(1), []]);
    else if (token && out.length) {
      const files = out.at(-1)![1];
      // -z ends the subject with NUL, but git still puts a newline before the first file name.
      files.push(files.length ? token : token.replace(/^\n/, ''));
    }
  }
  return out;
}

/**
 * Commits per tracked file. Bulk commits are judged by every file they touched, not only files the pathspec
 * selects, and in `fixes` only fix commits count toward the skipped total.
 */
function commitCounts(measure: GitMeasure, opts: GitRun, files: string[], notes: string[]): Item[] {
  const counts = new Map(files.map(file => [file, 0]));
  let counted = 0, skipped = 0;
  for (const [subject, touched] of commits(opts.top, opts.since)) {
    if (measure === 'fixes' && !FIX_SUBJECT.test(subject)) continue;
    const relevant = touched.filter(file => counts.has(file));
    if (!relevant.length) continue;
    if (touched.length > opts.maxFiles) { skipped++; continue; }
    counted++;
    for (const file of relevant) counts.set(file, counts.get(file)! + 1);
  }
  notes.push(...historyNotes(measure, opts, counted, skipped));
  return toItems(counts);
}

/** What the commit counts cover, and every way they could undercount. */
function historyNotes(measure: GitMeasure, opts: GitRun, counted: number, skipped: number): string[] {
  const notes = [`counted ${counted} ${measure === 'fixes' ? 'fix ' : ''}commit(s)${opts.since ? ` since ${opts.since}` : ''}`];
  if (skipped) notes.push(`skipped ${skipped} commit(s) touching more than ${opts.maxFiles} files (bulk changes; --max-files)`);
  if (measure === 'fixes' && !counted) notes.push('no commit subject starts with fix, hotfix or revert in this window: the fixes measure is unknown, not zero');
  if (git(opts.top, ['rev-parse', '--is-shallow-repository']).trim() === 'true')
    notes.push('shallow clone: history is truncated, so churn and fixes undercount (git fetch --unshallow)');
  return notes;
}

/** Items are tracked files: commits that touched each (churn), fix commits (fixes), or line counts (lines). */
export function readGit(measure: GitMeasure, opts: GitOptions): Measured {
  const notes: string[] = [];
  const run: GitRun = { ...opts, top: git(opts.cwd, ['rev-parse', '--show-toplevel']).trim() };
  const files = trackedFiles(run, notes);
  const items = measure === 'lines' ? lineCounts(run.top, files, notes) : commitCounts(measure, run, files, notes);
  return { items, notes };
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────────────

interface Options {
  measure?: GitMeasure; since?: string; maxFiles: number; pathspec: string[]; input?: string; sep?: string;
  depth?: number; leaf: boolean; share: number; target: number; top: number; json: boolean;
}

const MEASURES: GitMeasure[] = ['churn', 'fixes', 'lines'];
const DEFAULT_TOP = 20;
const FLAGS = {
  since: { type: 'string' }, 'max-files': { type: 'string' }, input: { type: 'string' }, sep: { type: 'string' },
  depth: { type: 'string' }, leaf: { type: 'boolean' }, share: { type: 'string' }, target: { type: 'string' },
  top: { type: 'string' }, json: { type: 'boolean' },
} as const;
type Flags = ReturnType<typeof parseFlags<{ options: typeof FLAGS; allowPositionals: true }>>['values'];

function parseWhole(name: string, text: string): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} must be a whole number of 1 or more`);
  return value;
}

function checkCombination(values: Flags, positionals: string[], pathspec: string[]): void {
  if (positionals.length > 1 || (positionals[0] && !MEASURES.includes(positionals[0] as GitMeasure)))
    throw new Error(`measure must be one of ${MEASURES.join(', ')} (or use --input)`);
  if (values.input === undefined) return;
  if (positionals.length) throw new Error('give either a git measure or --input, not both');
  if (values.since !== undefined || values['max-files'] !== undefined || pathspec.length)
    throw new Error('--since, --max-files and a pathspec apply to git measures only');
}

/** Numeric flags with their defaults; ranges are checked where the values are used (cutRounds, group). */
function numbers(values: Flags): Pick<Options, 'maxFiles' | 'depth' | 'share' | 'target' | 'top'> {
  return {
    maxFiles: parseWhole('max-files', values['max-files'] ?? String(DEFAULT_MAX_FILES)),
    depth: values.depth === undefined ? undefined : Number(values.depth),
    share: Number(values.share ?? DEFAULT_SHARE), target: Number(values.target ?? DEFAULT_TARGET),
    top: parseWhole('top', values.top ?? String(DEFAULT_TOP)),
  };
}

/** Parse the command line; throws a usage error naming the bad argument. */
export function parseArgs(argv: string[]): Options {
  const split = argv.indexOf('--');
  const pathspec = split < 0 ? [] : argv.slice(split + 1);
  const { values, positionals } = parseFlags({ args: split < 0 ? argv : argv.slice(0, split), options: FLAGS, allowPositionals: true });
  checkCombination(values, positionals, pathspec);
  return {
    measure: values.input === undefined ? (positionals[0] as GitMeasure | undefined) ?? 'churn' : undefined,
    since: values.since, pathspec, input: values.input, sep: values.sep, leaf: values.leaf ?? false,
    json: values.json ?? false, ...numbers(values),
  };
}

export interface Source { source: string; grouping: string; notes: string[] }

/** The text report: where the numbers came from, each round, and the focus set. */
export function report({ source, grouping, notes }: Source, cut: Cut, top: number): string {
  const lines = [`hotspots: ${source}, grouped by ${grouping}`, ...notes.map(note => `  note: ${note}`),
    `items ${cut.items}, total ${amount(cut.total)}`];
  if (cut.total <= 0) return [...lines, 'the measure is zero for every item: nothing to cut'].join('\n');
  cut.rounds.forEach((round, i) => lines.push(`round ${i + 1}: ${plural(round.kept, 'item')} (${percent(round.itemShare)}) `
    + `${round.kept === 1 ? 'holds' : 'hold'} ${percent(round.weightShare)} of the measure`));
  if (cut.stopped) lines.push(`stop: the next cut would keep ${cut.stopped.kept} of ${cut.focus.length} items, `
    + 'no more concentrated than equal weights');
  if (cut.flat) lines.push('flat: the first cut keeps more than half the items, so no few items dominate this measure. '
    + 'Try a coarser grouping (--depth) or a different measure before fixing items one by one.');
  lines.push(`focus (${plural(cut.focus.length, 'item')}, ${percent(sum(cut.focus) / cut.total)} of the measure):`);
  const shown = cut.focus.slice(0, top);
  const width = Math.max(...shown.map(item => amount(item.weight).length));
  for (const item of shown) lines.push(`  ${amount(item.weight).padStart(width)}  ${percent(item.weight / cut.total).padStart(SHARE_WIDTH)}  ${item.key}`);
  if (cut.focus.length > top) lines.push(`  ... and ${cut.focus.length - top} more (--top)`);
  return lines.join('\n');
}

const GIT_SOURCES: Record<GitMeasure, string> = {
  churn: 'commits per tracked file', fixes: 'fix commits per tracked file', lines: 'lines per tracked file',
};

/** Read the chosen source; `sep` is set where the source fixes it (stacks in a .cpuprofile). */
function measure(options: Options, cwd: string): Measured & { source: string; sep?: string } {
  const { measure: gitMeasure, input, since, maxFiles, pathspec } = options;
  if (gitMeasure) return { ...readGit(gitMeasure, { cwd, since, maxFiles, pathspec }), source: `${gitMeasure} (${GIT_SOURCES[gitMeasure]})` };
  const path = input!;
  const text = readFileSync(path === '-' ? 0 : path, 'utf8');
  if (path.endsWith('.cpuprofile')) return { ...readCpuProfile(text, cwd), source: `${path} (self time per call stack)`, sep: ';' };
  return { items: parseWeights(text), notes: [], source: path === '-' ? 'stdin' : path };
}

function main(argv: string[], cwd = process.cwd()): string {
  const options = parseArgs(argv);
  const measured = measure(options, cwd);
  const grouping: Grouping = { sep: options.sep ?? measured.sep ?? defaultSep(measured.items), depth: options.depth, leaf: options.leaf };
  const cut = cutRounds(group(measured.items, grouping), options.share, options.target);
  const source: Source = { source: measured.source, grouping: groupingLabel(grouping), notes: measured.notes };
  return options.json ? JSON.stringify({ ...source, ...cut }, null, 2) : report(source, cut, options.top);
}

/** True when this file is the entry point; compares real paths so spaces and symlinks in the path work. */
function isEntryPoint(): boolean {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; } // no script path (a REPL or eval): imported, not run
}

if (isEntryPoint()) {
  try { console.log(main(process.argv.slice(2))); }
  catch (error) { console.error(`hotspots: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
}
