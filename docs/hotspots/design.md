# Design: hotspots

Find the few items that carry most of a measure, by applying the 80/20 cut again and again until about 1% of
the items remain. This is the same move as performance work: profile, fix the largest consumer, measure again,
and fix the next one. The tool does the counting and the agent does the fixing.

Origin: the owner asked on 2026-12-01 for "a skill that uses a new hotspots tool/script to help identify the 20%
that drives 80% of X recursively to identify the 1% of a project to focus on improving", and added that "its
related to performance optimization where you play whack a mole with the largest time consumers".

## Vocabulary

| Term | Meaning |
|---|---|
| **measure** | The X the owner wants to shrink, as a non-negative number per item: commits, fix commits, lines, CPU ms, or any `key number` list. |
| **item** | One key and its weight: a file path, a call stack, a function, a CI stage. |
| **segment** | One part of a key, split on the separator (`/` for paths, `;` for stacks). |
| **grouping** | How items combine before cutting: the full key (default), the first N segments (`--depth N`, inclusive time of a path or call prefix), or the last segment (`--leaf`, self time per function). |
| **cut** | The smallest set of heaviest items whose weights sum to at least the share (default 80%) of the current set's weight. |
| **round** | One cut, applied to what the previous round kept, accepted only if it is more concentrated than equal weights. |
| **focus set** | What the last round kept: the ~1% to work on. |
| **flat** | The first cut keeps more than half the items: the measure has no Pareto concentration, so fixing a few items will not move it. |

## Decisions

Owner-stated: D1 (recursive 80/20 down to ~1%) and D2 (performance whack-a-mole is the model). D3 onward are
the agent's choices, recorded so the owner can overrule them.

1. **D1 Recursive cut down to ~1%.** Rounds stop when the kept set is at most `ceil(1% of items)` (minimum 1),
   or when the next cut is no more concentrated than equal weights, meaning it would keep at least the share
   (80%) of its items. That refused cut is reported as `stop`. Without this rule, a flat set was cut down to
   items chosen by key order, which the first implementation did (round 11 kept 4 of 30 equal items).
2. **D2 Whack-a-mole loop.** The skill measures, works on the heaviest item, measures again with the same
   command, and reports total and item weight before and after.
3. **D3 One algorithm, many measures.** The cut runs over weighted keys, and every source becomes keys and
   weights. Built-in sources: `churn` (commits per tracked file), `fixes` (commits whose subject starts with
   `fix`, `hotfix` or `revert`), `lines` (line count per tracked file). `--input <file|->` reads any
   `key number` lines, which covers folded call stacks from py-spy, perf or async-profiler, and test or CI
   durations. A `.cpuprofile` (Node `--cpu-prof`, Chrome DevTools) is read directly into stacks of self ms,
   since scaffold's own language would otherwise have no profiler path.
4. **D4 Per-round facts, no blended score.** The output lists each round's item count, share of items and
   share of the measure. It never combines measures with weights. A combined score would hide a judgment in
   arbitrary coefficients.
5. **D5 Flat is a result.** The output says `flat` when the first cut keeps more than half the items. The skill
   then recommends a coarser grouping or a different measure, not a list of fixes.
6. **D6 Unknown is not zero.** A shallow clone, skipped bulk commits, excluded lockfiles, idle profile time
   and an empty `fixes` match are reported as notes. Untouched tracked files count as items with weight 0,
   because they are the 80% that do not matter.
7. **D7 Deterministic defaults.** Ties break by key. Commits touching more than 50 files (bulk reformat,
   generated output) are skipped and counted, and `--max-files` changes the limit. Common lockfiles are
   excluded from git sources. Git pathspecs after `--` narrow or exclude anything else.
8. **D8 Read-only.** The script and the identify step change nothing. Fixes go through the repo's normal
   flow, and queue tasks are created only when the owner asks.

## Not in v1

- Import fan-in. It measures blast radius, not something that adds up, so it is not a measure to cut.
- Rigor-log stages. The log is empty until gates record into it. `--input` can read stage minutes later.
- A built-in before/after diff. The skill compares two `--json` runs. Make it a flag if that comparison
  proves error-prone.

## Example

```
$ node scripts/hotspots.ts --input profile.cpuprofile --leaf
hotspots: cpuprofile profile.cpuprofile, grouped by leaf segment
items 412, total 5230.0
round 1: 61 items (14.8%) hold 80.1% of the measure
round 2: 9 items (2.2%) hold 64.5%
round 3: 3 items (0.7%) hold 52.0%
focus (3 items, 52.0% of the measure):
  1612.0  30.8%  tokenize src/lex.ts:40
  ...
```
