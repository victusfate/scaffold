import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cutRounds, defaultSep, group, parseWeights, readCpuProfile, readGit, type Item } from './hotspots.ts';

const items = (weights: number[]): Item[] => weights.map((weight, i) => ({ key: `k${String(i).padStart(3, '0')}`, weight }));

// ── Slice 1: cut rounds ─────────────────────────────────────────────────────────────────────────────
{
  // One heavy item among 200: round 1 keeps it alone (0.5% ≤ the 1% target of 2 items), then stop.
  const cut = cutRounds(items([1000, ...Array<number>(199).fill(1)]));
  assert.equal(cut.items, 200);
  assert.equal(cut.total, 1199);
  assert.equal(cut.rounds.length, 1);
  assert.deepEqual(cut.focus.map(i => i.key), ['k000']);
  assert.equal(cut.flat, false);
}
{
  // Steep geometric weights: each round keeps fewer, until at most ceil(1% of 300) = 3 items remain.
  const cut = cutRounds(items(Array.from({ length: 300 }, (_, i) => 0.7 ** i)));
  assert.ok(cut.rounds.length >= 2, 'recurses past one round');
  for (let r = 1; r < cut.rounds.length; r++) assert.ok(cut.rounds[r].kept < cut.rounds[r - 1].kept);
  assert.ok(cut.focus.length <= 3);
  assert.equal(cut.rounds.at(-1)!.kept, cut.focus.length);
  assert.ok(cut.rounds[0].weightShare >= 0.8);
  assert.ok(Math.abs(cut.rounds[0].itemShare - cut.rounds[0].kept / 300) < 1e-12);
}
{
  // Gentle geometric weights: the top items end up nearly equal, so rounds stop when a cut keeps them all,
  // above the 1% target. Stopping there is correct: nothing among them dominates.
  const cut = cutRounds(items(Array.from({ length: 300 }, (_, i) => 0.97 ** i)));
  assert.ok(cut.focus.length > 3);
  assert.equal(cutRounds(cut.focus).rounds.length, 0);
}
{
  // Uniform weights: the first cut keeps 80% of items, so the measure is flat, and the next cut runs anyway.
  const cut = cutRounds(items(Array<number>(10).fill(5)));
  assert.equal(cut.rounds[0].kept, 8);
  assert.equal(cut.flat, true);
}
{
  // Two equal items: no cut shrinks the set, so there are no rounds, the focus is both, and it is flat.
  const cut = cutRounds(items([3, 3]));
  assert.deepEqual(cut.rounds, []);
  assert.equal(cut.focus.length, 2);
  assert.equal(cut.flat, true);
}
{
  // 90/10 over two items is concentrated: one item of two is not more than half.
  const cut = cutRounds(items([9, 1]));
  assert.equal(cut.flat, false);
  assert.deepEqual(cut.focus.map(i => i.key), ['k000']);
}
{
  // Zero-weight items count toward the item total (they are the part that does not matter).
  const cut = cutRounds([{ key: 'a', weight: 10 }, ...Array.from({ length: 99 }, (_, i) => ({ key: `z${i}`, weight: 0 }))]);
  assert.equal(cut.items, 100);
  assert.equal(cut.rounds[0].kept, 1);
  assert.equal(cut.rounds[0].itemShare, 0.01);
}
{
  // Ties break by key, so the result is the same whatever the input order.
  const a = cutRounds([{ key: 'b', weight: 5 }, { key: 'a', weight: 5 }, { key: 'c', weight: 1 }], 0.5);
  const b = cutRounds([{ key: 'c', weight: 1 }, { key: 'a', weight: 5 }, { key: 'b', weight: 5 }], 0.5);
  assert.deepEqual(a, b);
  assert.deepEqual(a.focus.map(i => i.key), ['a']);
}
{
  // A zero measure has nothing to cut.
  const cut = cutRounds(items([0, 0, 0]));
  assert.equal(cut.total, 0);
  assert.deepEqual(cut.rounds, []);
  assert.deepEqual(cut.focus, []);
  assert.equal(cut.flat, false);
}
assert.throws(() => cutRounds(items([1]), 1), /share/);
assert.throws(() => cutRounds(items([1]), 0.8, 0), /target/);

// ── Slice 2: `key number` input and grouping ────────────────────────────────────────────────────────
{
  const parsed = parseWeights('a/b.ts 10\n# a comment\n\nmain;parse;lex 2.5\ntokenize src/lex.ts:40\t3\n');
  assert.deepEqual(parsed, [
    { key: 'a/b.ts', weight: 10 }, { key: 'main;parse;lex', weight: 2.5 }, { key: 'tokenize src/lex.ts:40', weight: 3 },
  ]);
  assert.throws(() => parseWeights('ok 1\nnokey'), /line 2/);
  assert.throws(() => parseWeights('x -1'), /line 1/);
  assert.throws(() => parseWeights('x NaN'), /line 1/);
  assert.equal(defaultSep(parsed), ';');
  assert.equal(defaultSep([{ key: 'a/b.ts', weight: 1 }]), '/');
}
{
  const files: Item[] = [{ key: 'a/b/c.ts', weight: 1 }, { key: 'a/b/d.ts', weight: 2 }, { key: 'a/e.ts', weight: 4 }, { key: 'f.ts', weight: 8 }];
  const asMap = (list: Item[]) => Object.fromEntries(list.map(i => [i.key, i.weight]));
  assert.deepEqual(asMap(group(files, { sep: '/' })), asMap(files));
  assert.deepEqual(asMap(group(files, { sep: '/', depth: 1 })), { a: 7, 'f.ts': 8 });
  assert.deepEqual(asMap(group(files, { sep: '/', depth: 2 })), { 'a/b': 3, 'a/e.ts': 4, 'f.ts': 8 });
  assert.deepEqual(asMap(group(files, { sep: '/', leaf: true })), { 'c.ts': 1, 'd.ts': 2, 'e.ts': 4, 'f.ts': 8 });
  // The same function under different callers merges into its total self time.
  assert.deepEqual(asMap(group([{ key: 'm;x', weight: 1 }, { key: 'n;x', weight: 2 }], { sep: ';', leaf: true })), { x: 3 });
  // Duplicate keys sum even without grouping.
  assert.deepEqual(group([{ key: 'k', weight: 1 }, { key: 'k', weight: 2 }], { sep: '/' }), [{ key: 'k', weight: 3 }]);
  assert.throws(() => group(files, { sep: '/', depth: 0 }), /depth/);
  assert.throws(() => group(files, { sep: '/', depth: 1, leaf: true }), /depth or leaf/);
}

// ── Slice 3: .cpuprofile ────────────────────────────────────────────────────────────────────────────
{
  const frame = (functionName: string, url = '', lineNumber = -1) => ({ functionName, url, lineNumber, scriptId: '0', columnNumber: 0 });
  const profile = {
    nodes: [
      { id: 1, callFrame: frame('(root)'), children: [2, 4, 5] },
      { id: 2, callFrame: frame('main', 'file:///work/src/app.js', 0), children: [3, 6] },
      { id: 3, callFrame: frame('lex', 'file:///work/src/lex.js', 39) },
      { id: 4, callFrame: frame('(idle)') },
      { id: 5, callFrame: frame('(garbage collector)') },
      { id: 6, callFrame: frame('a;b', 'node:internal/x', 9) },
    ],
    startTime: 0, endTime: 7000,
    samples: [3, 3, 2, 4, 5, 6],
    timeDeltas: [1000, 1000, 500, 4000, 250, 250],
  };
  const { items: stacks, notes } = readCpuProfile(JSON.stringify(profile), '/work');
  assert.deepEqual(Object.fromEntries(stacks.map(i => [i.key, i.weight])), {
    'main src/app.js:1;lex src/lex.js:40': 2,
    'main src/app.js:1': 0.5,
    '(garbage collector)': 0.25,
    'main src/app.js:1;a_b node:internal/x:10': 0.25,
  });
  assert.ok(notes.some(n => /excluded 4\.0 ms of \(idle\)/.test(n)), notes.join('\n'));

  // No sample timings: fall back to hit counts and say the unit changed.
  const counts = readCpuProfile(JSON.stringify({ nodes: [
    { id: 1, callFrame: frame('(root)'), children: [2] },
    { id: 2, callFrame: frame('work', 'file:///work/w.js', 0), hitCount: 7 },
  ] }), '/work');
  assert.deepEqual(counts.items, [{ key: 'work w.js:1', weight: 7 }]);
  assert.ok(counts.notes.some(n => /sample counts/.test(n)));

  assert.throws(() => readCpuProfile('{"nodes": 3}', '/work'), /cpuprofile/);
  assert.throws(() => readCpuProfile('not json', '/work'), /cpuprofile/);
}

// ── Slice 4: git sources ────────────────────────────────────────────────────────────────────────────
{
  const root = mkdtempSync(join(tmpdir(), 'hotspots-'));
  const run = (args: string[], date = '2026-07-01T00:00:00Z') => execFileSync('git', ['-C', root, ...args], {
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }, stdio: 'pipe', encoding: 'utf8' });
  const commit = (subject: string, files: Record<string, string | null>, date?: string) => {
    for (const [file, content] of Object.entries(files)) {
      if (content === null) run(['rm', '-q', file], date);
      else { writeFileSync(join(root, file), content); run(['add', file], date); }
    }
    run(['commit', '-q', '-m', subject], date);
  };
  try {
    run(['init', '-q']);
    const january = '2026-01-15T00:00:00Z';
    commit('feat: init', { 'a.ts': 'a\n', 'b.ts': 'b\n', 'c.ts': 'c\n' }, january);
    commit('chore: deps', { 'package-lock.json': '{}\n', 'img.bin': 'x\0y' }, january);
    commit('fix: a', { 'a.ts': 'a\n2\n', 'package-lock.json': '{"v":2}\n' });
    commit('fix(b): b', { 'a.ts': 'a\n2\n3\n', 'b.ts': 'b\n2' });
    commit('chore: bulk reformat', { 'a.ts': 'a \n2\n3\n', 'b.ts': 'b \n2', 'c.ts': 'c \n', 'img.bin': 'x\0z' });
    commit('Revert "something"', { 'a.ts': 'a\n2\n3\n' });
    commit('feat: d', { 'd.ts': 'd\n' });
    commit('chore: drop d', { 'd.ts': null });
    const opts = { root, maxFiles: 3, pathspec: [] as string[] };
    const asMap = (list: Item[]) => Object.fromEntries(list.map(i => [i.key, i.weight]));

    // Churn: commits per tracked file. The 4-file commit is skipped, lockfiles are excluded, and the deleted
    // d.ts is not an item. Untouched tracked files would still be items with weight 0.
    const churn = readGit('churn', opts);
    assert.deepEqual(asMap(churn.items), { 'a.ts': 4, 'b.ts': 2, 'c.ts': 1, 'img.bin': 1 });
    assert.ok(churn.notes.some(n => /skipped 1 commit/.test(n)), churn.notes.join('\n'));
    assert.ok(churn.notes.some(n => /excluded 1 lockfile/.test(n)));

    // Fixes: only commits whose subject starts with fix, hotfix or revert.
    assert.deepEqual(asMap(readGit('fixes', opts).items), { 'a.ts': 3, 'b.ts': 1, 'c.ts': 0, 'img.bin': 0 });

    // Window and pathspec narrow the same way git does.
    assert.deepEqual(asMap(readGit('churn', { ...opts, since: '2026-06-01' }).items), { 'a.ts': 3, 'b.ts': 1, 'c.ts': 0, 'img.bin': 0 });
    assert.deepEqual(Object.keys(asMap(readGit('churn', { ...opts, pathspec: [':!c.ts'] }).items)).sort(), ['a.ts', 'b.ts', 'img.bin']);

    // Lines: binary files are not items, and say so.
    const lines = readGit('lines', opts);
    assert.deepEqual(asMap(lines.items), { 'a.ts': 3, 'b.ts': 2, 'c.ts': 1 });
    assert.ok(lines.notes.some(n => /1 binary/.test(n)));

    // No fix-style subjects in the window: unknown, not zero.
    const none = readGit('fixes', { ...opts, since: '2026-12-01' });
    assert.ok(none.notes.some(n => /unknown, not zero/.test(n)), none.notes.join('\n'));

    // A shallow clone undercounts history and says so.
    const shallow = join(root, 'shallow');
    execFileSync('git', ['clone', '-q', '--depth', '1', `file://${root}`, shallow], { stdio: 'pipe' });
    assert.ok(readGit('churn', { ...opts, root: shallow }).notes.some(n => /shallow clone/.test(n)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
