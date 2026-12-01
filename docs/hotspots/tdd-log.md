# TDD log: hotspots

Tests: `node scripts/hotspots.test.ts` (also run by `npm run test:node`).

Each slice landed as one commit holding both test and code. The pre-commit hook runs type-aware ESLint,
which rejects a test that imports a module or export that does not exist yet. Each red run was observed
locally before the code was written.

| # | Slice | Red observed | Green | Notes |
|---|---|---|---|---|
| 1 | Cut rounds | `ERR_MODULE_NOT_FOUND` | 124562f | The first green failed a test: dropping zero-weight items before round 1 hid that round. Fixed by cutting over all items. A test that assumed gentle geometric weights reach 1% was wrong, because nearly equal items cannot be cut. It was restated as the stop rule. |
| 2–3 | `key number` input, grouping, `.cpuprofile` | missing export `defaultSep` | 97f316c | The idle note's unit follows the data: ms with sample timings, samples with hit counts only. |
| 4 | Git sources | missing export `readGit` | f50882f | Built a temporary repo with dated commits, a bulk commit, a lockfile, a binary file, a deleted file and a shallow clone. |
| 5 | CLI and report | missing export `parseArgs` | 1bf8e50 | Design flaw found by the report test: on a flat measure the rounds kept cutting equal items, and round 11 picked 4 of 30 by key order. A cut is now accepted only if it is more concentrated than equal weights. design.md D1 is updated. |
| 6 | Skill and registration | resolver manifest check failed on unlisted files | 27c183f | `check-resolvable --strict`, `update-skills-doc --check` and `check-guidelines` pass. |

## Live runs (2026-12-01, this repo, shallow clone of 50 commits)

- `node scripts/hotspots.ts`:
  - 684 tracked files, 446 touches; round 1 keeps 159 files (23.2%) holding 80%.
  - Round 7 is 6 files (0.9%) holding 21.5%: `AGENTS.md`, `.github/scaffold-files.txt`, `docs/agents-detail.md`,
    `package.json`, `.github/scaffold-internal.txt`, `README.md`.
  - The notes report the shallow clone and 6 skipped bulk commits.
- `node --cpu-prof scripts/check-resolvable.ts --strict`, then `--input <file>.cpuprofile --leaf`:
  - 38 functions, 85.6 ms; flat.
  - The top costs are TypeScript type stripping (`__require` in amaro), `spawnSync` and GC; 15.7 ms of idle
    time is excluded.
