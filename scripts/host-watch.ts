// host-watch.ts — read-only host watcher for the orchestrator. Samples the host every interval and prints one line
// per CHANGE in an actionable condition: `ALERT <message>` when it starts, `CLEARED <key>` when it ends. Prints nothing
// while all is well, so an orchestrator can run it under its harness's background monitor and react to each line.
// It never stops, kills or deletes anything: what to do about an alert is the orchestrator's call.
//
//   node scripts/host-watch.ts          # watch until stopped
//   node scripts/host-watch.ts --once   # one sample; print the active alerts and exit
//
// Slots come from .agent/topology.json. Everything else is optional, in CONSUMER-OWNED .agent/host-watch.json
// (HOST_WATCH_FILE overrides the path; relative paths resolve from the repo root, `~` from the home directory):
//   ram_free_gib, disk_free_gib      alert below these (defaults: the queue reserves, 4 and 20)
//   processes: { pattern, max_gib, orphan_minutes }
//                                    heavy processes (regex on name and command line): alert when one is over max_gib,
//                                    or runs longer than orphan_minutes outside the repo and every slot worktree
//   lanes_root, slot_worktrees: { <slot id>: <dir name> }, keep_worktrees: [<dir name>]
//                                    alert on worktree dirs under lanes_root that no slot owns, and on slot ids that
//                                    are not in the topology (a watch config that drifted from the topology)
//   slot_log: "<path with {slot}>", stale_minutes
//                                    alert when a slot's log exists but has not changed for stale_minutes
//   lock_dir, lock_minutes           alert on entries in lock_dir older than lock_minutes
//   idle: { cpu_percent, gpu_percent, minutes }
//                                    alert when CPU and GPU stay under both for that long (slots may be starved)
//   dumps: { root, name, hours }     alert on directories called <name> under root older than hours
//   hook: "<command>"                project checks: each stdout line `key<TAB>message` is an active alert
//   interval_seconds                 sample period (default 60)

import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectHostStatus } from './queue-host-status.ts';
import { loadTopology } from './topology.ts';

const GIB = 1024 ** 3;
const KIB = 1024;
const SECOND_MS = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTE_MS = SECONDS_PER_MINUTE * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const COMMAND_TIMEOUT_MS = 20_000;
const MAX_BUFFER = 16 * 1024 * 1024;
const COMMAND_SNIPPET = 140;
const DUMP_SCAN_DEPTH = 4;
const DEFAULT_INTERVAL_SECONDS = 60;
const DEFAULT_RAM_FREE_GIB = 4;
const DEFAULT_DISK_FREE_GIB = 20;
const DEFAULT_STALE_MINUTES = 30;
const DEFAULT_LOCK_MINUTES = 20;

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface WatchConfig {
  ram_free_gib?: number;
  disk_free_gib?: number;
  processes?: { pattern: string; max_gib?: number; orphan_minutes?: number };
  lanes_root?: string;
  slot_worktrees?: Record<string, string>;
  keep_worktrees?: string[];
  slot_log?: string;
  stale_minutes?: number;
  lock_dir?: string;
  lock_minutes?: number;
  idle?: { cpu_percent: number; gpu_percent: number; minutes: number };
  dumps?: { root: string; name: string; hours: number };
  hook?: string;
  interval_seconds?: number;
}

export interface Proc { pid: number; name: string; rssBytes: number; ageMinutes: number; command: string }
export interface Aged { name: string; ageMinutes: number }

/** One sample of everything the checks read; gathered by sampleHost, built by hand in tests. */
export interface Sample {
  ramFreeBytes: number;
  diskFreeBytes: number | null;
  cpuPercent: number | null;
  gpuPercent: number | null;
  processes: Proc[];
  worktreeDirs: string[];
  slotLogAgeMinutes: Record<string, number>;
  locks: Aged[];
  dumps: Aged[];
  hook: Record<string, string>;
}

export interface WatchState { idleMinutes: number }

const gib = (bytes: number): string => `${(bytes / GIB).toFixed(1)} GB`;
const normal = (path: string): string => path.replaceAll('\\', '/').toLowerCase();

/** Everything one evaluation reads. `state` carries the idle count from sample to sample. */
export interface WatchContext {
  sample: Sample;
  config: WatchConfig;
  slotIds: string[];
  state: WatchState;
  intervalMinutes: number;
  repoRoot?: string;
}

type Alert = [key: string, message: string];
type Check = (context: WatchContext) => Alert[];

const when = (on: boolean, key: string, message: string): Alert[] => (on ? [[key, message]] : []);

const headroom: Check = ({ sample, config }) => [
  ...when(sample.ramFreeBytes < (config.ram_free_gib ?? DEFAULT_RAM_FREE_GIB) * GIB, 'ram',
    `RAM low: ${gib(sample.ramFreeBytes)} free`),
  ...when(sample.diskFreeBytes !== null && sample.diskFreeBytes < (config.disk_free_gib ?? DEFAULT_DISK_FREE_GIB) * GIB,
    'disk', `disk low: ${gib(sample.diskFreeBytes ?? 0)} free`),
];

const processes: Check = ({ sample, config, repoRoot = REPO_ROOT }) => {
  const lanesRoot = config.lanes_root ? normal(config.lanes_root) : null;
  const homes = [normal(repoRoot), ...Object.values(config.slot_worktrees ?? {})
    .map(dir => (lanesRoot ? `${lanesRoot}/${normal(dir)}` : normal(dir)))];
  const { max_gib: maxGib, orphan_minutes: orphanMinutes } = config.processes ?? {};
  return sample.processes.flatMap(proc => {
    const label = `${proc.name} PID ${proc.pid}`;
    const homeless = !homes.some(home => normal(proc.command).includes(home));
    return [
      ...when(maxGib !== undefined && proc.rssBytes > maxGib * GIB, `big-${proc.pid}`, `${label} at ${gib(proc.rssBytes)}`),
      ...when(orphanMinutes !== undefined && homeless && proc.ageMinutes > orphanMinutes, `orphan-${proc.pid}`,
        `${label} runs outside the repo and every slot worktree, ${Math.round(proc.ageMinutes)} min: `
        + proc.command.slice(0, COMMAND_SNIPPET)),
    ];
  });
};

const worktrees: Check = ({ sample, config, slotIds }) => {
  const unknownSlots = Object.keys(config.slot_worktrees ?? {}).filter(id => !slotIds.includes(id));
  const owned = new Set([...Object.values(config.slot_worktrees ?? {}), ...(config.keep_worktrees ?? [])]);
  const stray = sample.worktreeDirs.filter(dir => !owned.has(dir));
  return [
    ...when(unknownSlots.length > 0, 'topology-drift',
      `host-watch slot_worktrees names slots not in .agent/topology.json: ${unknownSlots.join(', ')}`),
    ...when(stray.length > 0, 'stray-worktrees',
      `worktrees no topology slot owns: ${stray.join(', ')} (reap once merged or their commits are kept)`),
  ];
};

const progress: Check = ({ sample, config }) => {
  const waits = sample.locks.filter(lock => lock.ageMinutes > (config.lock_minutes ?? DEFAULT_LOCK_MINUTES));
  return [
    ...Object.entries(sample.slotLogAgeMinutes).flatMap(([slot, age]) => when(
      age > (config.stale_minutes ?? DEFAULT_STALE_MINUTES), `stale-${slot}`, `slot ${slot}: log unchanged for ${Math.round(age)} min`)),
    ...when(waits.length > 0, 'lockwait',
      `lock entries held too long: ${waits.map(lock => `${lock.name} ${Math.round(lock.ageMinutes)} min`).join('; ')}`),
  ];
};

const idle: Check = ({ sample, config, state, intervalMinutes }) => {
  if (!config.idle) return [];
  const quiet = sample.cpuPercent !== null && sample.cpuPercent < config.idle.cpu_percent
    && (sample.gpuPercent === null || sample.gpuPercent < config.idle.gpu_percent);
  state.idleMinutes = quiet ? state.idleMinutes + intervalMinutes : 0;
  return when(state.idleMinutes >= config.idle.minutes, 'idle',
    `host underused for ${config.idle.minutes} min: CPU ${sample.cpuPercent}%, GPU ${sample.gpuPercent ?? 'n/a'}%`);
};

const dumps: Check = ({ sample, config }) => {
  if (!config.dumps) return [];
  const old = sample.dumps.filter(dump => dump.ageMinutes > config.dumps!.hours * HOUR_MS / MINUTE_MS);
  return when(old.length > 0, 'dumps', `${old.length} ${config.dumps.name}/ folders older than ${config.dumps.hours} h`);
};

const hook: Check = ({ sample }) => Object.entries(sample.hook).map(([key, message]) => [`hook-${key}`, message]);

const CHECKS: Check[] = [headroom, processes, worktrees, progress, idle, dumps, hook];

/** The active alerts (key -> message) for one sample. Pure apart from advancing `state`'s idle count. */
export function evaluate(context: WatchContext): Map<string, string> {
  return new Map(CHECKS.flatMap(check => check(context)));
}

/** Lines to print for the change from one alert set to the next. */
export function transitions(previous: Map<string, string>, next: Map<string, string>): string[] {
  return [
    ...[...next].filter(([key]) => !previous.has(key)).map(([, message]) => `ALERT ${message}`),
    ...[...previous.keys()].filter(key => !next.has(key)).map(key => `CLEARED ${key}`),
  ];
}

/** Hook stdout -> alerts: one `key<TAB>message` per line; other lines are ignored. */
export function parseHook(stdout: string): Record<string, string> {
  const alerts: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    if (tab > 0) alerts[line.slice(0, tab).trim()] = line.slice(tab + 1).trim();
  }
  return alerts;
}

function run(file: string, args: string[], shell = false): Promise<string> {
  return new Promise(done => execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER, shell }, (_error, stdout) => done(stdout ?? '')));
}

async function listProcesses(pattern: RegExp): Promise<Proc[]> {
  if (process.platform === 'win32') {
    const json = await run('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { '
      + '[pscustomobject]@{ pid = $_.ProcessId; name = $_.Name; rss = $_.WorkingSetSize; '
      + 'age = if ($_.CreationDate) { ((Get-Date) - $_.CreationDate).TotalMinutes } else { 0 }; cmd = "$($_.CommandLine)" } '
      + '} | ConvertTo-Json -Compress']);
    const rows = JSON.parse(json || '[]') as { pid: number; name: string; rss: number; age: number; cmd: string }[];
    return rows.filter(row => pattern.test(`${row.name} ${row.cmd}`))
      .map(row => ({ pid: row.pid, name: row.name, rssBytes: row.rss, ageMinutes: row.age, command: row.cmd }));
  }
  const out = await run('ps', ['-eo', 'pid=,rss=,etimes=,comm=,args=']);
  return out.split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)).filter(match => match !== null)
    .filter(match => pattern.test(`${match[4]} ${match[5]}`))
    .map(match => ({ pid: Number(match[1]), name: basename(match[4]), rssBytes: Number(match[2]) * KIB,
      ageMinutes: Number(match[3]) / SECONDS_PER_MINUTE, command: match[5] }));
}

function ageMinutes(path: string, now: number): number {
  return (now - statSync(path).mtimeMs) / MINUTE_MS;
}

function listDirs(path: string): string[] {
  return existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) : [];
}

function findDumps(root: string, name: string, now: number, depth = DUMP_SCAN_DEPTH): Aged[] {
  if (depth < 0) return [];
  return listDirs(root).flatMap(dir => dir === name ? [{ name: join(root, dir), ageMinutes: ageMinutes(join(root, dir), now) }]
    : findDumps(join(root, dir), name, now, depth - 1));
}

/** Resolve a config path: `~` is the home directory, relative paths start at the repo root. */
export function configPath(path: string, repoRoot = REPO_ROOT): string {
  if (path.startsWith('~')) return join(homedir(), path.slice(1));
  return isAbsolute(path) ? path : resolve(repoRoot, path);
}

function slotLogAges(template: string | undefined, slotIds: string[], now: number): Record<string, number> {
  const logs = template ? slotIds.map(slot => [slot, configPath(template.replaceAll('{slot}', slot))]) : [];
  return Object.fromEntries(logs.filter(([, log]) => existsSync(log)).map(([slot, log]) => [slot, ageMinutes(log, now)]));
}

function lockAges(lockDir: string | undefined, now: number): Aged[] {
  if (!lockDir) return [];
  const root = configPath(lockDir);
  return listDirs(root).map(name => ({ name, ageMinutes: ageMinutes(join(root, name), now) }));
}

const known = (metric: { available: boolean }, value: () => number): number | null => (metric.available ? value() : null);

async function sampleHost(config: WatchConfig, slotIds: string[]): Promise<Sample> {
  const now = Date.now();
  const status = await collectHostStatus(REPO_ROOT);
  const { cpu, gpu, disk } = status;
  return {
    ramFreeBytes: status.memory.availableBytes,
    diskFreeBytes: known(disk, () => (disk.available ? disk.availableBytes : 0)),
    cpuPercent: known(cpu, () => (cpu.available ? cpu.utilizationPercent : 0)),
    gpuPercent: known(gpu, () => (gpu.available ? gpu.utilizationPercent : 0)),
    processes: config.processes ? await listProcesses(new RegExp(config.processes.pattern, 'i')) : [],
    worktreeDirs: config.lanes_root ? listDirs(configPath(config.lanes_root)) : [],
    slotLogAgeMinutes: slotLogAges(config.slot_log, slotIds, now),
    locks: lockAges(config.lock_dir, now),
    dumps: config.dumps ? findDumps(configPath(config.dumps.root), config.dumps.name, now) : [],
    hook: config.hook ? parseHook(await run(config.hook, [], true)) : {},
  };
}

export function loadWatchConfig(path = process.env.HOST_WATCH_FILE ?? join(REPO_ROOT, '.agent', 'host-watch.json')): WatchConfig {
  if (!existsSync(path)) return {};
  const config = JSON.parse(readFileSync(path, 'utf8')) as WatchConfig;
  for (const key of ['lanes_root', 'lock_dir'] as const) if (config[key]) config[key] = configPath(config[key]!);
  return config;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = loadWatchConfig();
  const slotIds = loadTopology().slots.map(slot => slot.id);
  const intervalSeconds = config.interval_seconds ?? DEFAULT_INTERVAL_SECONDS;
  const state: WatchState = { idleMinutes: 0 };
  let previous = new Map<string, string>();
  for (;;) {
    const next = evaluate({ sample: await sampleHost(config, slotIds), config, slotIds, state,
      intervalMinutes: intervalSeconds / SECONDS_PER_MINUTE });
    for (const line of transitions(previous, next)) console.log(line);
    previous = next;
    if (process.argv.includes('--once')) break;
    await new Promise(done => setTimeout(done, intervalSeconds * SECOND_MS));
  }
}
