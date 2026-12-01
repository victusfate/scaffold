import assert from 'node:assert/strict';
import { cutRounds, type Item } from './hotspots.ts';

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
