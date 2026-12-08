# Verification first: design

Source plan, approved by the owner on 2026-12-08 ("this plan looks fantastic - implement it"):
<https://claude.ai/artifact/6eyV9cwRBRamohPL6UAWsF>. It applies two talks to scaffold: Nate Herk, "SpaceX
Engineer Explains: The New Rules of Building With AI", and Lauren Tan, "All Code Is Slop (Except Mine)".

## Problem

Scaffold states deterministic-first principles but enforces many of them only in prose, keeps grandfathered
exceptions that agents copy, and reviews diffs rather than evidence. Checking work, not producing it, is the
bottleneck.

## Decisions

| Id | Decision | Owner's words |
|----|----------|---------------|
| D1 | The one-way-door guard blocks force-push and pushes to main, and asks for deletes, sends and publishes. | Plan recommendation, approved |
| D2 | Keep "comments explain why"; ratchet override pragmas instead of banning comments. | Plan recommendation, approved |
| D3 | The feature map lives at `qa/features.md` in each repo, created by `/qa`. | Plan recommendation, approved |
| D4 | Second-model review is opt-in (`--second-model`), and on by default only at `--effort max`. | Plan recommendation, approved |
| D5 | The byte budget for `docs/agents-detail.md` is set after the rule inventory, not before. | Plan recommendation, approved |

## Shipped in Phase 1 and small items

1.2 exception ratchet (`scripts/check-ratchet.ts`), 1.3 check messages that name the fix, 1.4 mechanical rubric
tags that name their enforcer, 1.1 one-way-door guard (`.githooks/pre-push`, `scripts/one-way-guard.ts`), 3.2
PR evidence (`scripts/check-pr-evidence.ts`), 4.1 property tests in `/tdd`, 4.4 formal methods note in
`/investigate`, 5.1 loop preflight gate (`agent-loop start --preflight`).

## Remaining features

### 3.3 New tests must fail on the old code

- `scripts/check-tests-fail-on-base.ts [--base main]` lists test files added or changed since the merge base,
  builds a temporary worktree at the merge base, copies those test files in, and runs each with its runner.
- A test that passes there proves nothing about the change and is reported. A test file can opt out with a
  `// test-locks-behavior: <reason>` comment line for refactors that lock in existing behaviour.
- Runners: `node --test` for `*.test.{ts,js,mjs}`, `pytest` for `test_*.py` / `*_test.py`. Other files are
  reported as "not checked", never as a pass.
- Called from `/validate` phase 1 (diff scope) and `/create-pr`'s gate.

### 4.2 Second-model review

- `/validate` and `/code-refiner` accept `--second-model`. The reviewer brief is sent, unchanged, to a second
  model family through an installed CLI (`codex exec` first; any harness in `.agent/topology.json` whose family
  differs). Findings merge, tagged with the model that found them; a finding both raise ranks higher.
- No second CLI installed: the skill says so in its report and continues with one model. Never claim it ran.

### 3.1 Feature map and replayable probes

- `/qa` maintains `qa/features.md`: one row per user-facing feature (feature, entry point, probe, expected).
- A probe run twice becomes a script in `qa/probes/<feature>.<ext>` that exits non-zero on failure.
- `/qa` replays existing probes before exploring; a failing replay is a finding like any other.
- `scripts/check-feature-map.ts` checks the map's table shape and that every listed probe script exists.

### 4.3 Footgun presets

- `/add-linter` offers an opt-in `footguns` preset for JS/TS: `no-restricted-syntax` / `no-restricted-globals`
  bans on `useEffect`, `setTimeout`, `setInterval` and `requestAnimationFrame` outside configured framework
  folders. Each message names the approved alternative. Off by default; each repo decides.

### 2.1 Rule inventory

- `scripts/rule-inventory.ts` extracts each binding sentence (must, never, only, always, refuse) from
  `AGENTS.md`, `docs/agents-detail.md` and the rubric, and joins it to `.agent/rule-enforcement.json`, a
  hand-kept map from rule id to enforcing check or `judgment`.
- It writes `docs/rule-inventory.md` and, with `--check`, fails when the generated file is stale, when a mapped
  check no longer exists, or when the unmapped count rises above the committed baseline.
- Moving each mechanizable rule into a check, and deleting its prose, are follow-up PRs. D5 is set from the
  inventory's numbers.
- First run (2026-12-08): 228 binding sentences; 13 enforced by a check, 3 judgment, 212 unclassified (the
  baseline). `docs/agents-detail.md` holds 166 of them in 78.6 KB. D5 stays open for the owner: the
  recommendation is to freeze its byte size as a ratchet once the first classification pass has moved the
  mechanizable rules into checks, since that pass is what shrinks it.

## Out of scope

A blanket comment ban (D2), a verification token-share target (nothing measures it yet), and agent release
fuzzing (revisit after 3.1 has held for a few weeks).
