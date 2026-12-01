# Plan: hotspots

From [prd.md](prd.md). Each slice runs RED → GREEN → REFACTOR and ends in a commit.
Tests: `scripts/hotspots.test.ts`, picked up by `npm run test:node`.

| # | Slice | Behaviors | Status |
|---|---|---|---|
| 1 | Cut rounds | heaviest-first cut at the share; rounds to `ceil(1%)`; stop when a cut does not shrink; ties by key; zero-weight items count; flat when round 1 keeps ≥ 50% | todo |
| 2 | Grouping + `key number` input | parse lines (comments, blanks, bad number → error with line); `--sep`; `--depth N`; `--leaf` | todo |
| 3 | `.cpuprofile` | stacks from parent links; self ms from samples/timeDeltas, hitCount fallback; `(root)` dropped; `(idle)` excluded with a note; `;` in names replaced | todo |
| 4 | Git sources | `churn`, `fixes`, `lines` over tracked files; pathspec; `--since`; bulk-commit skip; lockfile exclusion; shallow-clone and no-fix notes | todo |
| 5 | CLI + output | text report and `--json`; `--top`; usage errors exit 1 | todo |
| 6 | Skill + registration | `skills/hotspots.md`, harness wrappers, RESOLVER row, manifest, `docs/skills.md` | todo |
