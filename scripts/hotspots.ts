#!/usr/bin/env node
// hotspots.ts — find the ~1% of items that carry most of a measure, by applying the 80/20 cut in rounds.
//
// Performance work in general form: measure, fix the largest consumer, measure again. Each round keeps the
// smallest set of heaviest items that holds 80% of what the previous round kept, until about 1% of the items
// remain or a cut stops shrinking the set. If the first cut keeps more than half the items, the measure is
// flat: no few items dominate it, and fixing them one by one will not move it. Design: docs/hotspots/design.md.

export interface Item { key: string; weight: number }
export interface Round { kept: number; itemShare: number; weightShare: number }
export interface Cut { items: number; total: number; rounds: Round[]; flat: boolean; focus: Item[] }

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
  let kept = all;
  while (kept.length > goal) {
    const next = cut(kept, share);
    if (next.length >= kept.length) break;
    kept = next;
    rounds.push({ kept: kept.length, itemShare: kept.length / all.length, weightShare: sum(kept) / total });
  }
  return { items: all.length, total, rounds, flat: isFlat(all.length, rounds[0]?.kept ?? kept.length), focus: kept };
}
