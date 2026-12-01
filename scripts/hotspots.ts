#!/usr/bin/env node
// hotspots.ts — find the ~1% of items that carry most of a measure, by applying the 80/20 cut in rounds.
//
// Performance work in general form: measure, fix the largest consumer, measure again. Each round keeps the
// smallest set of heaviest items that holds 80% of what the previous round kept, until about 1% of the items
// remain or a cut stops shrinking the set. If the first cut keeps more than half the items, the measure is
// flat: no few items dominate it, and fixing them one by one will not move it. Design: docs/hotspots/design.md.
//
//   node scripts/hotspots.ts [churn|fixes|lines] [--since <date>] [--max-files N] [-- <git pathspec>...]
//   node scripts/hotspots.ts --input <file|-> [--sep <s>]      # `key number` lines, or a .cpuprofile
//   common: [--depth N | --leaf] [--share 0.8] [--target 0.01] [--top 20] [--json]

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs as parseFlags } from 'node:util';

export interface Item { key: string; weight: number }
export interface Round { kept: number; itemShare: number; weightShare: number }
/** `stopped` is the cut that was refused because it was no more concentrated than equal weights. */
export interface Cut { items: number; total: number; rounds: Round[]; stopped?: Round; flat: boolean; focus: Item[] }

export const DEFAULT_SHARE = 0.8;
export const DEFAULT_TARGET = 0.01;
const FLAT_SHARE = 0.5;
const EPSILON = 1e-9;

const sum = (list: Item[]): number => list.reduce((total, item) => total + item.weight, 0);
const heaviestFirst = (a: Item, b: Item): number => b.weight - a.weight || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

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

function fraction(name: string, value: number): void {
  if (!(value > 0 && value < 1)) throw new Error(`${name} must be between 0 and 1`);
}

export function cutRounds(input: Item[], share = DEFAULT_SHARE, target = DEFAULT_TARGET): Cut {
  fraction('share', share);
  fraction('target', target);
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

/** One item per `key number` line (folded stacks, `path<TAB>ms`, …); blank and `#` lines are skipped. */
export function parseWeights(text: string): Item[] {
  return text.split('\n').flatMap((line, index) => {
    if (!line.trim() || line.trimStart().startsWith('#')) return [];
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
  for (const item of items) totals.set(keyOf(item.key), (totals.get(keyOf(item.key)) ?? 0) + item.weight);
  return [...totals].map(([key, weight]) => ({ key, weight }));
}

// ── Input: .cpuprofile (node --cpu-prof, Chrome DevTools) ───────────────────────────────────────────

interface CallFrame { functionName: string; url: string; lineNumber: number }
interface ProfileNode { id: number; callFrame: CallFrame; hitCount?: number; children?: number[] }
interface Profile { nodes: ProfileNode[]; samples?: number[]; timeDeltas?: number[] }
export interface Measured { items: Item[]; notes: string[] }

const ROOT_FRAME = '(root)';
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
    path = inCwd.startsWith('..') || isAbsolute(inCwd) ? fileURLToPath(url) : inCwd;
  }
  return `${name} ${path.replaceAll(';', '_')}:${lineNumber + 1}`;
}

/** Self time per node: sample time deltas when recorded, otherwise hit counts. */
function selfWeights(profile: Profile, notes: string[]): { self: Map<number, number>; unit: string } {
  const self = new Map<number, number>();
  const { samples, timeDeltas } = profile;
  if (samples?.length && timeDeltas?.length === samples.length) {
    samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + timeDeltas[i] / MICROSECONDS_PER_MS));
    return { self, unit: 'ms' };
  }
  notes.push('the profile has no sample timings: weights are sample counts, not ms');
  for (const node of profile.nodes) self.set(node.id, node.hitCount ?? 0);
  return { self, unit: 'samples' };
}

/** Items are call stacks (root first, `;`-separated) weighted by self time; `(idle)` is excluded. */
export function readCpuProfile(text: string, cwd: string): Measured {
  const profile = parseProfile(text);
  const notes: string[] = [];
  const byId = new Map(profile.nodes.map(node => [node.id, node]));
  const parent = new Map<number, number>();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const stack = (id: number): string[] => {
    const frames: string[] = [];
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
      const node = byId.get(at);
      if (node && !(node.callFrame.functionName === ROOT_FRAME && !parent.has(at))) frames.unshift(frameLabel(node.callFrame, cwd));
    }
    return frames;
  };
  let idle = 0;
  const totals = new Map<string, number>();
  const { self, unit } = selfWeights(profile, notes);
  for (const [id, weight] of self) {
    const frames = stack(id);
    if (frames.at(-1) === IDLE_FRAME) { idle += weight; continue; }
    if (weight > 0 && frames.length) totals.set(frames.join(';'), (totals.get(frames.join(';')) ?? 0) + weight);
  }
  if (idle > 0) notes.push(`excluded ${idle.toFixed(1)} ${unit} of ${IDLE_FRAME} (time not spent working)`);
  return { items: [...totals].map(([key, weight]) => ({ key, weight })), notes };
}

// ── Input: git (churn, fixes, lines over tracked files) ─────────────────────────────────────────────

export type GitMeasure = 'churn' | 'fixes' | 'lines';
export interface GitOptions { root: string; since?: string; maxFiles: number; pathspec: string[] }

export const DEFAULT_MAX_FILES = 50;
// Lockfiles change with every dependency bump and would dominate churn without saying anything about the code.
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|go\.sum|mix\.lock|pubspec\.lock|Podfile\.lock|flake\.lock)$/;
const FIX_SUBJECT = /^(fix|hotfix|revert)\b/i;
const GIT_BUFFER = 1 << 30;

const git = (root: string, args: string[]): string =>
  execFileSync('git', ['-C', root, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: GIT_BUFFER });

function trackedFiles({ root, pathspec }: GitOptions, notes: string[]): string[] {
  const all = git(root, ['ls-files', '-z', '--', ...pathspec]).split('\0').filter(Boolean);
  const kept = all.filter(file => !LOCKFILE.test(file));
  if (kept.length < all.length) notes.push(`excluded ${all.length - kept.length} lockfile(s)`);
  return kept;
}

function lineCounts(root: string, files: string[], notes: string[]): Item[] {
  let binary = 0;
  const items = files.flatMap(file => {
    let content: Buffer;
    try { content = readFileSync(join(root, file)); } catch { return []; }
    if (content.includes(0)) { binary++; return []; }
    const text = content.toString('utf8');
    return [{ key: file, weight: text.split('\n').length - (text.endsWith('\n') || !text ? 1 : 0) }];
  });
  if (binary) notes.push(`${binary} binary file(s) are not items`);
  return items;
}

function commitCounts(measure: GitMeasure, opts: GitOptions, files: string[], notes: string[]): Item[] {
  const counts = new Map(files.map(file => [file, 0]));
  const window = opts.since ? [`--since=${opts.since}`] : [];
  const log = git(opts.root, ['log', '--no-merges', '--format=%x00%s', '--name-only', ...window, '--', ...opts.pathspec]);
  let counted = 0, skipped = 0;
  for (const record of log.split('\0').slice(1)) {
    const [subject, ...rest] = record.split('\n');
    const touched = rest.filter(Boolean);
    if (touched.length > opts.maxFiles) { skipped++; continue; }
    if (measure === 'fixes' && !FIX_SUBJECT.test(subject)) continue;
    counted++;
    for (const file of touched) if (counts.has(file)) counts.set(file, counts.get(file)! + 1);
  }
  notes.push(...historyNotes(measure, opts, counted, skipped));
  return [...counts].map(([key, weight]) => ({ key, weight }));
}

/** What the commit counts cover, and every way they could undercount. */
function historyNotes(measure: GitMeasure, opts: GitOptions, counted: number, skipped: number): string[] {
  const notes = [`counted ${counted} ${measure === 'fixes' ? 'fix ' : ''}commit(s)${opts.since ? ` since ${opts.since}` : ''}`];
  if (skipped) notes.push(`skipped ${skipped} commit(s) touching more than ${opts.maxFiles} files (bulk changes; --max-files)`);
  if (measure === 'fixes' && !counted) notes.push('no commit subject starts with fix, hotfix or revert in this window: the fixes measure is unknown, not zero');
  if (git(opts.root, ['rev-parse', '--is-shallow-repository']).trim() === 'true')
    notes.push('shallow clone: history is truncated, so churn and fixes undercount (git fetch --unshallow)');
  return notes;
}

/** Items are tracked files: commits that touched each (churn), fix commits (fixes), or line counts (lines). */
export function readGit(measure: GitMeasure, opts: GitOptions): Measured {
  const notes: string[] = [];
  const files = trackedFiles(opts, notes);
  const items = measure === 'lines' ? lineCounts(opts.root, files, notes) : commitCounts(measure, opts, files, notes);
  return { items, notes };
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────────────

export interface Options {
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

function whole(name: string, text: string | undefined, fallback?: number): number | undefined {
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} must be a whole number of 1 or more`);
  return value;
}

type Flags = ReturnType<typeof parseFlags<{ options: typeof FLAGS; allowPositionals: true }>>['values'];

function checkCombination(values: Flags, positionals: string[], pathspec: string[]): void {
  if (positionals.length > 1 || (positionals[0] && !MEASURES.includes(positionals[0] as GitMeasure)))
    throw new Error(`measure must be one of ${MEASURES.join(', ')} (or use --input)`);
  if (values.input === undefined) return;
  if (positionals.length) throw new Error('give either a git measure or --input, not both');
  if (values.since !== undefined || values['max-files'] !== undefined || pathspec.length)
    throw new Error('--since, --max-files and a pathspec apply to git measures only');
}

const fractionFlag = (name: string, text: string | undefined, fallback: number): number => {
  const value = text === undefined ? fallback : Number(text);
  fraction(name, value);
  return value;
};

/** Parse the command line; throws a usage error naming the bad argument. */
export function parseArgs(argv: string[]): Options {
  const split = argv.indexOf('--');
  const pathspec = split < 0 ? [] : argv.slice(split + 1);
  const { values, positionals } = parseFlags({ args: split < 0 ? argv : argv.slice(0, split), options: FLAGS, allowPositionals: true });
  checkCombination(values, positionals, pathspec);
  return {
    measure: values.input === undefined ? (positionals[0] as GitMeasure | undefined) ?? 'churn' : undefined,
    since: values.since, maxFiles: whole('max-files', values['max-files'], DEFAULT_MAX_FILES)!, pathspec,
    input: values.input, sep: values.sep, depth: whole('depth', values.depth), leaf: values.leaf ?? false,
    share: fractionFlag('share', values.share, DEFAULT_SHARE), target: fractionFlag('target', values.target, DEFAULT_TARGET),
    top: whole('top', values.top, DEFAULT_TOP)!, json: values.json ?? false,
  };
}

export interface Source { source: string; grouping: string; notes: string[] }

const PERCENT = 100;
const percent = (share: number): string => `${(share * PERCENT).toFixed(1)}%`;
const amount = (weight: number): string => Number.isInteger(weight) ? String(weight) : weight.toFixed(1);
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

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
  const held = cut.focus.reduce((total, item) => total + item.weight, 0) / cut.total;
  lines.push(`focus (${plural(cut.focus.length, 'item')}, ${percent(held)} of the measure):`);
  const width = Math.max(...cut.focus.slice(0, top).map(item => amount(item.weight).length));
  for (const item of cut.focus.slice(0, top))
    lines.push(`  ${amount(item.weight).padStart(width)}  ${percent(item.weight / cut.total).padStart('100.0%'.length)}  ${item.key}`);
  if (cut.focus.length > top) lines.push(`  ... and ${cut.focus.length - top} more (--top)`);
  return lines.join('\n');
}

const GIT_SOURCES: Record<GitMeasure, string> = {
  churn: 'commits per tracked file', fixes: 'fix commits per tracked file', lines: 'lines per tracked file',
};

function measure(options: Options, cwd: string): Measured & { source: string } {
  if (options.measure) return { ...readGit(options.measure, { root: cwd, ...options }), source: `${options.measure} (${GIT_SOURCES[options.measure]})` };
  const text = readFileSync(options.input === '-' ? 0 : options.input!, 'utf8');
  if (options.input!.endsWith('.cpuprofile')) return { ...readCpuProfile(text, cwd), source: `${options.input} (self time per call stack)` };
  return { items: parseWeights(text), notes: [], source: options.input === '-' ? 'stdin' : options.input! };
}

export function main(argv: string[], cwd = process.cwd()): string {
  const options = parseArgs(argv);
  const { items, notes, source } = measure(options, cwd);
  const sep = options.sep ?? (options.input?.endsWith('.cpuprofile') ? ';' : defaultSep(items));
  const grouping = options.leaf ? `last segment of "${sep}"` : options.depth ? `first ${plural(options.depth, 'segment')} of "${sep}"` : 'full key';
  const cut = cutRounds(group(items, { sep, depth: options.depth, leaf: options.leaf }), options.share, options.target);
  if (options.json) return JSON.stringify({ source, grouping, notes, ...cut }, null, 2);
  return report({ source, grouping, notes }, cut, options.top);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { console.log(main(process.argv.slice(2))); }
  catch (error) { console.error(`hotspots: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
}
