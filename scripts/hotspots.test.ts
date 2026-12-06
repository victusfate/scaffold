import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cutRounds, defaultSep, group, parseArgs, parseWeights, readCpuProfile, readGit, report, type Item } from './hotspots.ts';

const SCRIPT = join(import.meta.dirname, 'hotspots.ts');
const GIT_IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
// A cwd and file URLs that are absolute on this platform (a bare /work has no drive on Windows).
const WORK = resolve('/work');
const work = (path: string): string => pathToFileURL(join(WORK, path)).href;
const asMap = (list: Item[]) => Object.fromEntries(list.map(i => [i.key, i.weight]));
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
  // Tiers of 3 × 1000, 27 × 100 and 270 × 1: rounds narrow until the 3 heaviest (1% of 300) remain.
  const tiers = [...Array<number>(3).fill(1000), ...Array<number>(27).fill(100), ...Array<number>(270).fill(1)];
  const cut = cutRounds(items(tiers));
  assert.ok(cut.rounds.length >= 2, 'recurses past one round');
  for (let r = 1; r < cut.rounds.length; r++) assert.ok(cut.rounds[r].kept < cut.rounds[r - 1].kept);
  assert.deepEqual(cut.focus.map(i => i.key), ['k000', 'k001', 'k002']);
  assert.equal(cut.stopped, undefined);
  assert.equal(cut.rounds.at(-1)!.kept, cut.focus.length);
  assert.ok(cut.rounds[0].weightShare >= 0.8);
  assert.ok(Math.abs(cut.rounds[0].itemShare - cut.rounds[0].kept / 300) < 1e-12);
}
{
  // Gentle geometric weights: the top items end up nearly equal, so rounds stop above the 1% target when the
  // next cut is no more concentrated than equal weights. Stopping there is correct: nothing among them dominates.
  const cut = cutRounds(items(Array.from({ length: 300 }, (_, i) => 0.97 ** i)));
  assert.ok(cut.focus.length > 3);
  assert.ok(cut.stopped && cut.stopped.kept >= cut.focus.length * 0.8);
  assert.equal(cutRounds(cut.focus).rounds.length, 0);
}
{
  // Uniform weights: the first cut would keep 80% of items, so it is refused, nothing is picked by key order,
  // and the measure is flat.
  const cut = cutRounds(items(Array<number>(10).fill(5)));
  assert.deepEqual(cut.rounds, []);
  assert.equal(cut.stopped?.kept, 8);
  assert.equal(cut.focus.length, 10);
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
  const small = Array.from({ length: 8 }, (_, i) => ({ key: `s${i}`, weight: 1 }));
  const a = cutRounds([{ key: 'b', weight: 50 }, { key: 'a', weight: 50 }, ...small], 0.4);
  const b = cutRounds([...small].reverse().concat([{ key: 'a', weight: 50 }, { key: 'b', weight: 50 }]), 0.4);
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
  assert.deepEqual(parseWeights('#\n# comment 5\n#build 12'), [{ key: '#build', weight: 12 }]);
  assert.throws(() => parseWeights('ok 1\nnokey'), /line 2/);
  assert.throws(() => parseWeights('x -1'), /line 1/);
  assert.throws(() => parseWeights('x NaN'), /line 1/);
  assert.equal(defaultSep(parsed), ';');
  assert.equal(defaultSep([{ key: 'a/b.ts', weight: 1 }]), '/');
}
{
  const files: Item[] = [{ key: 'a/b/c.ts', weight: 1 }, { key: 'a/b/d.ts', weight: 2 }, { key: 'a/e.ts', weight: 4 }, { key: 'f.ts', weight: 8 }];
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
      { id: 2, callFrame: frame('main', work('src/app.js'), 0), children: [3, 6] },
      { id: 3, callFrame: frame('lex', work('src/lex.js'), 39) },
      { id: 4, callFrame: frame('(idle)') },
      { id: 5, callFrame: frame('(garbage collector)') },
      { id: 6, callFrame: frame('a;b', 'node:internal/x', 9) },
    ],
    // Sample i lasts until sample i+1, and the last until endTime: 1000, 1000, 500, 4000, 250, 250 µs.
    startTime: 0, endTime: 7000,
    samples: [3, 3, 2, 4, 5, 6],
    timeDeltas: [0, 1000, 1000, 500, 4000, 250],
  };
  const { items: stacks, notes } = readCpuProfile(JSON.stringify(profile), WORK);
  assert.deepEqual(asMap(stacks), {
    'main src/app.js:1;lex src/lex.js:40': 2,
    'main src/app.js:1': 0.5,
    '(garbage collector)': 0.25,
    'main src/app.js:1;a_b node:internal/x:10': 0.25,
  });
  assert.ok(notes.some(n => /excluded 4\.0 ms of \(idle\)/.test(n)), notes.join('\n'));

  // No samples: fall back to hit counts and say the unit changed.
  const counts = readCpuProfile(JSON.stringify({ nodes: [
    { id: 1, callFrame: frame('(root)'), children: [2] },
    { id: 2, callFrame: frame('work', work('w.js'), 0), hitCount: 7 },
  ] }), WORK);
  assert.deepEqual(counts.items, [{ key: 'work w.js:1', weight: 7 }]);
  assert.ok(counts.notes.some(n => /hit counts/.test(n)));

  // Samples whose timings do not line up count one per sample, never a silent zero.
  const two = { nodes: [{ id: 1, callFrame: frame('(root)'), children: [2] }, { id: 2, callFrame: frame('work', work('w.js'), 0) }] };
  const mismatched = readCpuProfile(JSON.stringify({ ...two, samples: [2, 2], timeDeltas: [1] }), WORK);
  assert.deepEqual(mismatched.items, [{ key: 'work w.js:1', weight: 2 }]);
  assert.ok(mismatched.notes.some(n => /do not match/.test(n)));
  // Samples without timings count one per sample; samples on the root node are excluded with a note.
  const untimed = readCpuProfile(JSON.stringify({ ...two, samples: [2, 1, 2] }), WORK);
  assert.deepEqual(untimed.items, [{ key: 'work w.js:1', weight: 2 }]);
  assert.ok(untimed.notes.some(n => /no sample timings/.test(n)), untimed.notes.join('\n'));
  assert.ok(untimed.notes.some(n => /excluded 1\.0 samples sampled at the root/.test(n)), untimed.notes.join('\n'));
  // Neither samples nor hit counts: the measure is unknown, so refuse rather than report zero.
  assert.throws(() => readCpuProfile(JSON.stringify(two), WORK), /unknown/);
  // A cycle in children is malformed input, not an endless walk.
  const cyclic = { nodes: [{ id: 1, callFrame: frame('a'), children: [2] }, { id: 2, callFrame: frame('b'), children: [1] }], samples: [1], timeDeltas: [5] };
  assert.throws(() => readCpuProfile(JSON.stringify(cyclic), WORK), /cycle/);

  assert.throws(() => readCpuProfile('{"nodes": 3}', WORK), /cpuprofile/);
  assert.throws(() => readCpuProfile('not json', WORK), /cpuprofile/);
}

// ── Slice 4: git sources ────────────────────────────────────────────────────────────────────────────
{
  const root = mkdtempSync(join(tmpdir(), 'hotspots-'));
  const run = (args: string[], date = '2026-07-01T00:00:00Z') => execFileSync('git', ['-C', root, ...args], {
    env: { ...process.env, ...GIT_IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, stdio: 'pipe', encoding: 'utf8' });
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
    const opts = { cwd: root, maxFiles: 3, pathspec: [] as string[] };

    // Churn: commits per tracked file. The 4-file commit is skipped, lockfiles are excluded, and the deleted
    // d.ts is not an item. Untouched tracked files would still be items with weight 0.
    const churn = readGit('churn', opts);
    assert.deepEqual(asMap(churn.items), { 'a.ts': 4, 'b.ts': 2, 'c.ts': 1, 'img.bin': 1 });
    assert.ok(churn.notes.some(n => /skipped 1 commit/.test(n)), churn.notes.join('\n'));
    assert.ok(churn.notes.some(n => /excluded 1 lockfile/.test(n)));

    // Fixes: only commits whose subject starts with fix, hotfix or revert; the skipped bulk commit was not a fix.
    const fixes = readGit('fixes', opts);
    assert.deepEqual(asMap(fixes.items), { 'a.ts': 3, 'b.ts': 1, 'c.ts': 0, 'img.bin': 0 });
    assert.ok(!fixes.notes.some(n => /skipped/.test(n)), fixes.notes.join('\n'));

    // A bulk commit is judged by every file it touched, even when the pathspec selects one of them.
    assert.deepEqual(asMap(readGit('churn', { ...opts, pathspec: ['a.ts'] }).items), { 'a.ts': 4 });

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
    assert.ok(readGit('churn', { ...opts, cwd: shallow }).notes.some(n => /shallow clone/.test(n)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
{
  // Paths git would quote, and runs from a subdirectory, still match their commits.
  const root = mkdtempSync(join(tmpdir(), 'hotspots-paths-'));
  const git = (args: string[], cwd = root) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, ...GIT_IDENTITY } });
  try {
    git(['init', '-q']);
    mkdirSync(join(root, 'sub'));
    // Windows file names cannot hold " or a tab; those quoted-path cases run everywhere else.
    const files = ['sub/x.ts', ...(process.platform === 'win32' ? [] : ['a"b.ts', 't\tab.ts']), 'ü.ts'];
    for (const file of files) writeFileSync(join(root, file), 'x\n');
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'feat: add']);
    const opts = { maxFiles: 50, pathspec: [] as string[] };
    assert.deepEqual(asMap(readGit('churn', { ...opts, cwd: root }).items), Object.fromEntries(files.map(file => [file, 1])));
    assert.deepEqual(asMap(readGit('churn', { ...opts, cwd: join(root, 'sub') }).items), { 'sub/x.ts': 1 });
    assert.deepEqual(asMap(readGit('lines', { ...opts, cwd: join(root, 'sub') }).items), { 'sub/x.ts': 1 });
    // A tracked path that cannot be read is reported, not silently dropped.
    rmSync(join(root, 'ü.ts'));
    assert.ok(readGit('lines', { ...opts, cwd: root }).notes.some(n => /1 tracked path\(s\) could not be read/.test(n)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ── Slice 5: CLI ────────────────────────────────────────────────────────────────────────────────────
{
  assert.deepEqual(parseArgs([]), { measure: 'churn', since: undefined, maxFiles: 50, pathspec: [], input: undefined, sep: undefined,
    depth: undefined, leaf: false, share: 0.8, target: 0.01, top: 20, json: false });
  const parsed = parseArgs(['fixes', '--since', '90 days ago', '--max-files', '10', '--depth', '2', '--json', '--', 'src', ':!src/gen']);
  assert.equal(parsed.measure, 'fixes');
  assert.equal(parsed.since, '90 days ago');
  assert.equal(parsed.maxFiles, 10);
  assert.equal(parsed.depth, 2);
  assert.equal(parsed.json, true);
  assert.deepEqual(parsed.pathspec, ['src', ':!src/gen']);
  const input = parseArgs(['--input', 'p.txt', '--sep', ';', '--leaf', '--share', '0.9', '--target', '0.05', '--top', '5']);
  assert.equal(input.measure, undefined);
  assert.equal(input.input, 'p.txt');
  assert.deepEqual([input.sep, input.leaf, input.share, input.target, input.top], [';', true, 0.9, 0.05, 5]);
  assert.throws(() => parseArgs(['speed']), /measure/);
  assert.throws(() => parseArgs(['churn', '--input', 'p.txt']), /either/);
  assert.throws(() => parseArgs(['--input', 'p.txt', '--since', 'x']), /git/);
  assert.throws(() => parseArgs(['--input', 'p.txt', '--', 'src']), /git/);
  assert.throws(() => parseArgs(['--top', '0']), /top/);
  assert.throws(() => parseArgs(['--bogus']), /bogus/);
}
{
  // The report states the source, every note, each round, and the focus set with weights and shares.
  const cut = cutRounds([{ key: 'big.ts', weight: 90 }, ...Array.from({ length: 99 }, (_, i) => ({ key: `f${i}.ts`, weight: 0.1 }))]);
  const text = report({ source: 'churn (commits per tracked file)', grouping: 'full key', notes: ['counted 5 commit(s)'] }, cut, 20);
  assert.match(text, /^hotspots: churn \(commits per tracked file\), grouped by full key$/m);
  assert.match(text, /^ {2}note: counted 5 commit\(s\)$/m);
  assert.match(text, /^items 100, total 99\.9$/m);
  assert.match(text, /^round 1: 1 item \(1\.0%\) holds 90\.1% of the measure$/m);
  assert.match(text, /^focus \(1 item, 90\.1% of the measure\):$/m);
  assert.match(text, /^ +90 +90\.1% {2}big\.ts$/m);
  assert.doesNotMatch(text, /flat/);

  const flat = report({ source: 's', grouping: 'g', notes: [] }, cutRounds(Array.from({ length: 30 }, (_, i) => ({ key: `k${i}`, weight: 1 }))), 5);
  assert.match(flat, /^stop: the next cut would keep 24 of 30 items/m);
  assert.match(flat, /^flat: /m);
  assert.match(flat, /and 25 more \(--top\)/);
  assert.match(report({ source: 's', grouping: 'g', notes: [] }, cutRounds([{ key: 'a', weight: 0 }]), 5), /nothing to cut/);
}
{
  // End to end: folded stacks on stdin, per-function self time, JSON out.
  const folded = 'main;parse;lex 70\nmain;parse 10\nmain;render 10\nmain;render;lex 10\n';
  const out = execFileSync(process.execPath, [SCRIPT, '--input', '-', '--leaf', '--json'], { input: folded, encoding: 'utf8' });
  const json = JSON.parse(out) as { grouping: string; total: number; focus: Item[] };
  assert.equal(json.total, 100);
  assert.match(json.grouping, /last segment/);
  assert.deepEqual(json.focus, [{ key: 'lex', weight: 80 }]);
  // A usage error exits 1 with the reason on stderr.
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, 'speed'], { stdio: 'pipe' }),
    (error: { status: number; stderr: Buffer }) => error.status === 1 && /measure/.test(error.stderr.toString()));
}
{
  // The CLI runs from a path with a space in it.
  const dir = mkdtempSync(join(tmpdir(), 'hotspots cli '));
  try {
    copyFileSync(SCRIPT, join(dir, 'h.ts'));
    const out = execFileSync(process.execPath, [join(dir, 'h.ts'), '--input', '-'], { input: 'a 3\nb 1\n', encoding: 'utf8' });
    assert.match(out, /^hotspots: stdin/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
