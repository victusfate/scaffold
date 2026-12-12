#!/usr/bin/env node

import { evaluate, parseHook, transitions, type Sample, type WatchConfig } from './host-watch.ts';

let passed = 0;
let failed = 0;

function assert(label: string, condition: boolean, detail = ''): void {
  if (condition) { console.error(`  pass  ${label}`); passed++; }
  else { console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); failed++; }
}

const GIB = 1024 ** 3;
const REPO = '/work/repo';
const quiet = (): Sample => ({
  ramFreeBytes: 30 * GIB, diskFreeBytes: 200 * GIB, cpuPercent: 80, gpuPercent: 60, processes: [],
  worktreeDirs: [], slotLogAgeMinutes: {}, locks: [], dumps: [], hook: {},
});
const config: WatchConfig = {
  ram_free_gib: 8, disk_free_gib: 60,
  processes: { pattern: 'editor', max_gib: 14, orphan_minutes: 20 },
  lanes_root: '/work/lanes', slot_worktrees: { 'worker-1': 'lane-a', 'worker-2': 'lane-b' }, keep_worktrees: ['kept'],
  stale_minutes: 30, lock_minutes: 20, idle: { cpu_percent: 30, gpu_percent: 10, minutes: 3 },
  dumps: { root: '/work/scratch', name: 'frames', hours: 6 },
};
const slots = ['worker-1', 'worker-2'];
const check = (sample: Sample, state = { idleMinutes: 0 }): Map<string, string> =>
  evaluate({ sample, config, slotIds: slots, state, intervalMinutes: 1, repoRoot: REPO });

assert('a healthy host raises nothing', check(quiet()).size === 0, JSON.stringify([...check(quiet())]));

{
  const alerts = check({ ...quiet(), ramFreeBytes: 5 * GIB, diskFreeBytes: 40 * GIB });
  assert('low RAM and disk alert', alerts.has('ram') && alerts.has('disk'), JSON.stringify([...alerts]));
}

{
  const editor = { name: 'editor.exe', rssBytes: 20 * GIB, ageMinutes: 45 };
  const alerts = check({ ...quiet(), processes: [
    { ...editor, pid: 1, command: 'C:\\Work\\Lanes\\lane-a\\Game.uproject' },
    { ...editor, pid: 2, command: '/work/repo/Game.uproject', rssBytes: 2 * GIB },
    { ...editor, pid: 3, command: '/elsewhere/Game.uproject', rssBytes: 2 * GIB },
    { ...editor, pid: 4, command: '/elsewhere/Game.uproject', rssBytes: 2 * GIB, ageMinutes: 5 },
  ] });
  assert('a process over budget alerts by PID', alerts.has('big-1') && !alerts.has('big-2'));
  assert('a slot worktree or the repo is a home (paths compared case- and slash-insensitively)',
    !alerts.has('orphan-1') && !alerts.has('orphan-2'));
  assert('an old process outside every home is an orphan; a young one is not',
    alerts.has('orphan-3') && !alerts.has('orphan-4'));
}

{
  const alerts = evaluate({ sample: { ...quiet(), worktreeDirs: ['lane-a', 'kept', 'old-lane'] },
    config: { ...config, slot_worktrees: { 'worker-1': 'lane-a', 'retired-9': 'old-lane' } },
    slotIds: slots, state: { idleMinutes: 0 }, intervalMinutes: 1, repoRoot: REPO });
  assert('owned and kept worktrees are not stray', !alerts.has('stray-worktrees'), JSON.stringify([...alerts]));
  assert('a watched slot missing from the topology is drift', alerts.get('topology-drift')?.includes('retired-9') === true);
}

{
  const alerts = check({ ...quiet(), worktreeDirs: ['lane-a', 'scratchy'] });
  assert('an unowned worktree dir alerts', alerts.get('stray-worktrees')?.includes('scratchy') === true);
}

{
  const alerts = check({ ...quiet(), slotLogAgeMinutes: { 'worker-1': 45, 'worker-2': 3 },
    locks: [{ name: 'exclusive-1', ageMinutes: 25 }, { name: 'shared-2', ageMinutes: 2 }],
    dumps: [{ name: '/work/scratch/a/frames', ageMinutes: 7 * 60 }, { name: '/work/scratch/b/frames', ageMinutes: 30 }] });
  assert('a quiet slot log is stale', alerts.has('stale-worker-1') && !alerts.has('stale-worker-2'));
  assert('only old lock entries alert', alerts.get('lockwait')?.includes('exclusive-1') === true
    && !alerts.get('lockwait')?.includes('shared-2'));
  assert('only old dump folders count', alerts.get('dumps')?.startsWith('1 frames/') === true);
}

{
  const state = { idleMinutes: 0 };
  const idle = { ...quiet(), cpuPercent: 5, gpuPercent: 1 };
  const ticks = [check(idle, state), check(idle, state), check(idle, state)];
  assert('idle alerts only after the configured minutes', !ticks[1].has('idle') && ticks[2].has('idle'));
  assert('one busy sample resets the idle count', !check(quiet(), state).has('idle') && state.idleMinutes === 0);
}

{
  const hook = parseHook('engine\tengine manifest is missing\nnot an alert line\n\tno key\n');
  assert('hook lines become keyed alerts', Object.keys(hook).length === 1 && hook.engine === 'engine manifest is missing');
  assert('hook alerts are namespaced', check({ ...quiet(), hook }).get('hook-engine') === 'engine manifest is missing');
}

{
  const before = new Map([['ram', 'RAM low'], ['disk', 'disk low']]);
  const after = new Map([['disk', 'disk low'], ['idle', 'host underused']]);
  const lines = transitions(before, after);
  assert('transitions print new alerts and cleared keys only',
    JSON.stringify(lines) === JSON.stringify(['ALERT host underused', 'CLEARED ram']), JSON.stringify(lines));
  assert('no change prints nothing', transitions(after, new Map(after)).length === 0);
}

console.error(`\nhost-watch: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
