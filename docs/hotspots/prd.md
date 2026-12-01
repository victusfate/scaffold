# PRD: hotspots

Decisions and vocabulary: [design.md](design.md). Slices: [plan.md](plan.md).

## Problem

Agents spread improvement effort evenly or by guess. Scaffold has no tool that says where a measure
concentrates, so "focus on what matters" stays a judgment call. In performance work the equivalent mistake
is optimizing code that is not the largest time consumer.

## Solution

- `scripts/hotspots.ts` applies the 80/20 cut in rounds until about 1% of items remain, over any measure:
  git churn, fix commits, line counts, a `.cpuprofile`, or `key number` lines (folded stacks, durations).
- `/hotspots` names the measure with the owner, runs the script, reads the focus set or the flat verdict, and
  when asked runs the whack-a-mole loop: fix the heaviest item, measure again, report before and after.
- The script and skill ship to consumer repos through the scaffold manifest.

## User stories

1. An owner asks where change effort concentrates and gets the ~1% of files, with the round-by-round cut.
2. An owner with a slow program gets the few functions that take most CPU time, from a profile they already
   have or one the agent records.
3. When the measure is spread out, the owner is told it is flat, not handed a misleading top list.
4. After a fix, the same command shows whether the total and the targeted item went down.
5. Results are deterministic for the same input, and every gap in the data is printed as a note.

## Testing

Unit tests over the cut, grouping, parsing and the `.cpuprofile` reader, with inline fixtures. The git
sources run against a temporary repository built in the test. The CLI runs end to end on scaffold itself.

## Out of scope

Recording profiles, import fan-in, blended scores, editing code, creating queue tasks.
