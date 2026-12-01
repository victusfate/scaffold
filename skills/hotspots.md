## Purpose

Find the ~1% of a project that carries most of a measure, so improvement work goes where it moves the result.
`scripts/hotspots.ts` applies the 80/20 cut in rounds: the smallest set of heaviest items holding 80% of the
measure, then 80% of that, until about 1% of the items remain or the rest weigh about the same. This is how
performance work goes: profile, fix the largest consumer, profile again. The script does the counting. You
explain why each item is heavy and what would make it lighter.

Design and vocabulary: [docs/hotspots/design.md](../docs/hotspots/design.md).

## Usage

```
/hotspots [churn | fixes | lines | profile <command> | <weights file>] [improve]
```

Identify is the default and is read-only. `improve` runs the whack-a-mole loop below, but only when the
owner asks for changes. The script arrives with `/sync-scaffold`. If `scripts/hotspots.ts` is missing, the
skill was hoisted on its own: sync, or ask the owner.

## 1. Name the measure

Take the measure from the owner's words. If they named none and asked where to focus, use `churn`. Ask once
only when two measures fit and would give different answers.

| The owner wants to shrink | Command |
|---|---|
| Effort spent changing code | `node scripts/hotspots.ts churn` |
| Defects | `node scripts/hotspots.ts fixes` |
| Code to read and maintain | `node scripts/hotspots.ts lines` |
| CPU time of a Node program | `node --cpu-prof --cpu-prof-dir=<scratch> <entry>`, then `node scripts/hotspots.ts --input <scratch>/<file>.cpuprofile --leaf` |
| CPU time of a Python program | `py-spy record --format raw -o <scratch>/stacks.txt -- python <entry>`, then `--input <scratch>/stacks.txt --leaf` |
| CPU time of a native program on Linux | `perf record -g <entry>`, then `perf script \| stackcollapse-perf.pl > <scratch>/stacks.txt` (FlameGraph scripts), then `--input <scratch>/stacks.txt --leaf` |
| Anything else (test, CI or build durations, bundle bytes) | Write `key number` lines and pass `--input <file>` (or `-` for stdin) |

- **Git measures:** `--since <date>` sets the window, and a pathspec after `--` narrows or excludes paths,
  for example `-- . ':!docs/generated'`. Exclude generated output, or it wins on churn without saying
  anything about the code.
- **Profilers:** py-spy and perf must already be installed; installing one is a change to ask the owner about.
  Profile a run that represents the slow case the owner cares about, not a toy input.

## 2. Run it and read the result

Read the `note:` lines first. They state what the numbers cover.

- **`shallow clone`:** churn and fixes undercount. Run `git fetch --unshallow` if the network allows, or
  report the result as partial.
- **`unknown, not zero`:** this repo's commit subjects don't mark fixes, so the `fixes` measure says nothing.
  Report that and switch to `churn`.
- **`skipped N commit(s)`:** bulk commits were left out. Raise `--max-files` if those commits were real work.

Then read the shape of the result:

- **Concentrated** (no `flat` line): the focus set is the answer.
  - Show the value tree. For files, re-run with `--depth 1`, then `--depth 2`, to go from area to file. For
    stacks, `--depth N` gives inclusive time of call paths and `--leaf` gives self time per function.
  - Read each focus item before saying why it is heavy.
- **`flat`:** no few items dominate. Say so plainly and do not present the focus list as a priority list.
  - Try a coarser grouping (`--depth 1`) or another measure. A flat profile usually needs a design change
    (less work overall, caching, a different algorithm), not item-by-item fixes.
- **`stop:`** the remaining items weigh about the same. Treat them as one group, not a ranked list.

## 3. Report

```
Measure: <what X is>, command: <exact command>
Coverage: <the notes, in plain words>
Concentration: 80% of X in <N>% of items; the focus set is <K> items holding <P>% (or: flat)
Focus:
  <weight>  <share>  <item>: <why it is heavy, from reading it>
Recommendation: <the one change that would most reduce the top item, and how to tell if it worked>
```

For churn and fixes, recommend the change that removes the *reason* for touching the file. Examples: a
registration list every new file must edit, or a module that mixes unrelated concerns. Editing the hot file
again is not a fix.

## 4. Improve: the whack-a-mole loop

Run this only when the owner asks for changes. Each change goes through the repo's normal flow (tests, and
`/feature-chain` when non-trivial). Create queue tasks only when the owner asks for them.

1. Save a baseline: the same command with `--json`, written to the scratch directory.
2. Take the top focus item. State why it is heavy and what you expect the change to save.
3. Make the change and keep the tests green.
4. Measure again with the identical command and compare the total and the item's weight with the baseline.
   - For timings, run at least three times before and after and compare medians, because one run is noise.
   - Churn and fixes only move as new commits land, so check the structural change by its effect over the
     next weeks, not with an immediate re-run.
5. Report before and after, then repeat with the new top item.

Stop when:
- the result turns `flat`;
- the top item's share falls below the threshold the owner set;
- a change saves less than you predicted twice in a row, which means the model of the cost is wrong:
  investigate before guessing again;
- the time box ends.

Gaming the measure is not improvement. These don't count:
- splitting a hot file so its churn spreads out;
- excluding paths so the result looks concentrated;
- deleting or skipping tests to cut a duration;
- shrinking a profile's input instead of the program's work.
