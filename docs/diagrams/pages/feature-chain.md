[← Scaffold at a glance](system-map.md)

# Feature chain

How a feature idea becomes a reviewed, tested PR. The owner decides intent and authorizes merges; the agent does the rest.

```mermaid
flowchart LR
  n_design["Design"] --> n_prd["PRD"]
  n_prd["PRD"] --> n_tdd["TDD slices"]
  n_tdd["TDD slices"] --> n_refine["Refine"]
  n_refine["Refine"] --> n_qa["QA"]
  n_qa["QA"] --> n_review["Owner review"]
  classDef lane0 fill:#bfdbfe,stroke:#1d4ed8,color:#1f2937
  classDef lane1 fill:#bbf7d0,stroke:#15803d,color:#1f2937
  classDef lane2 fill:#ddd6fe,stroke:#6d28d9,color:#1f2937
  class n_design,n_prd lane0
  class n_tdd,n_refine,n_qa lane1
  class n_review lane2
```

- [Design](#design): Agree on what to build and why, one question at a time.
- [PRD](#prd): Turn the design into user stories and testing decisions, without re-interviewing.
- [TDD slices](#tdd-slices): Build in thin vertical slices: failing test, minimal code, refactor, commit.
- [Refine](#refine): Two independent reviewers (correctness, structure) report; one pass applies every fix.
- [QA](#qa): Run the real app, drive the changed entry points the way a user would, and fix what breaks.
- [Owner review](#owner-review): Give the owner a summary, then stop for review or, for a queued task, open its PR; merge only with authority.

## Design

Agree on what to build and why, one question at a time.

Details: [/co-plan skill](../../../skills/co-plan.md)

- The agent explores the code first and only asks what the code can't answer, each time with a recommended answer.
- Resumes at the first missing artifact in `docs/<slug>/`, or at the first incomplete slice when plan.md exists; a supplied document is placed as design.md.
- Output: design.md
  - Decisions with rationale, canonical vocabulary, edge cases.
  - Then /design-review patches structural gaps.

## PRD

Turn the design into user stories and testing decisions, without re-interviewing.

- Cross-checks the design against the codebase and confirms with the owner which modules need tests.

## TDD slices

Build in thin vertical slices: failing test, minimal code, refactor, commit.

Details: [TDD](tdd.md)

- Granularity is confirmed once with the owner; after that, an interface change is surfaced only if it departs from plan.md, and a large fix is always surfaced.

**Where it breaks**

- Writing all tests first verifies imagined behavior; one test at a time keeps them honest.

## Refine

Two independent reviewers (correctness, structure) report; one pass applies every fix.

Details: [Review gates](review-gates.md)

- A test weakened to pass counts as a defect, not a fix.

## QA

Run the real app, drive the changed entry points the way a user would, and fix what breaks.

Details: [QA](qa.md)

- Skipped, with the reason recorded, when the change has no runtime entry point.

## Owner review

Give the owner a summary, then stop for review or, for a queued task, open its PR; merge only with authority.

Details: [PR workflow](pr-workflow.md)

- Merging needs explicit owner authorization; a PR is not approval. Without it, a queued task keeps its ready PR and the next task waits.

## Detailed flow

![Feature chain, detailed](../generated/feature-chain.svg)

## Code walkthrough

The chain itself is prose: skills/feature-chain.md tells the agent which skill to run next, and no script detects the entry point, writes design.md, prd.md or plan.md, or moves between phases. Code appears in three places: scripts/queue-model.ts carries a queued task's "chain" mode and architecture mode into the worker prompt, the commit hook and scripts/check-quality-mechanical.sh gate the commits and the refine step, and the queue delivery code plus CI and scripts/check-handoff.ts guard the final review and merge.

Each excerpt is read from the repo when this page is built. The explanations were written by an agent; `npm test` fails when the lines they explain change.

### Design: code

#### Architecture modes and the guidance text for each

*Carries out the step.* Defines the three modes: builder-led, collaborative and model-led, with collaborative as the default. parseArchitecture throws on any other value. architectureGuidance returns the sentence for the mode and appends that validation, security and compatibility checks stay mandatory and release authority is unchanged.

```ts
export const ARCHITECTURE_MODES = ['builder-led', 'collaborative', 'model-led'] as const;
export type ArchitectureMode = typeof ARCHITECTURE_MODES[number];
export const DEFAULT_ARCHITECTURE: ArchitectureMode = 'collaborative';

/** The task dial allocates architectural contribution, never validation or release authority. */
export function parseArchitecture(value: string): ArchitectureMode {
  if (!(ARCHITECTURE_MODES as readonly string[]).includes(value)) {
    throw new Error(`architecture: expected ${ARCHITECTURE_MODES.join('|')}; got ${value}`);
  }
  return value as ArchitectureMode;
}

const ARCHITECTURE_GUIDANCE: Record<ArchitectureMode, string> = {
  'builder-led': "Follow the builder's supplied architecture; surface risks and conflicts with executable contracts before changing it.",
  collaborative: 'Propose architectural tradeoffs; ask only unresolved product or risk questions, using source and executable contracts as evidence.',
  'model-led': 'Own architectural investigation, decisions and checks; the builder focuses on UX and product intent. Resolve technical design without requiring the builder to act as architect.',
};

export function architectureGuidance(mode: ArchitectureMode): string {
  return ARCHITECTURE_GUIDANCE[parseArchitecture(mode)]
    + ' In every mode, validation, security and compatibility checks remain mandatory; release authority is unchanged.';
}
```

[`scripts/queue-model.ts:44-65`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L44-L65)

**Why it matters.** skills/feature-chain.md names this file as the source for how much of the technical design the agent owns versus asks the builder. It keeps the mode from being read as permission to skip checks or to merge.

#### taskBlock: the prompt block a queue worker receives

*Carries out the step.* Builds the text a worker gets for one task. The first line says "mode: chain" with the phase order, or "mode: direct". It then adds the architecture mode and its guidance, the docs/&lt;slug&gt;/ folder, the acceptance text, files, contracts and validate command when set, and wraps it all in a queue_task tag.

```ts
/** The prompt block a worker receives for a task (tick/claim). */
export function taskBlock(t: Task): string {
  const spec = [
    t.mode === 'chain' ? 'mode: chain (design→prd→plan→tdd→refine, autonomous, no questions)' : 'mode: direct',
    `architecture: ${t.architecture}`,
    architectureGuidance(t.architecture),
    t.slug ? `slug: docs/${t.slug}/` : '',
    t.accept ? `accept: ${t.accept}` : '',
    t.files.length ? `files: ${t.files.join(', ')}` : '',
    t.contracts.length ? `contracts: ${t.contracts.join(', ')}` : '',
    t.validate ? `validate: ${t.validate}` : '',
  ].filter(Boolean).join('\n');
  return `<queue_task id="${t.id}">\n${t.title}\n${spec}\n</queue_task>`;
}
```

[`scripts/queue-model.ts:863-876`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L863-L876)

**Why it matters.** This is how a queued task starts the chain and tells the worker which docs/&lt;slug&gt;/ folder to look in for existing artifacts. The worker still has to follow the skill text; this code only delivers the instruction.

**Methods and helpers used here**

<details>
<summary><code>architectureGuidance</code> · function · scripts/queue-model.ts:62</summary>

Takes an architecture mode (builder-led, collaborative or model-led) and returns the instruction text for that mode followed by a sentence saying validation, security and compatibility checks stay mandatory. It throws an Error if the value is not one of the three modes.

```ts
export function architectureGuidance(mode: ArchitectureMode): string {
  return ARCHITECTURE_GUIDANCE[parseArchitecture(mode)]
    + ' In every mode, validation, security and compatibility checks remain mandatory; release authority is unchanged.';
}
```

[`scripts/queue-model.ts:62-65`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L62-L65)

</details>

<details>
<summary><code>Task</code> · interface · scripts/queue-model.ts:67</summary>

One queue task: its id, title, status (pending, active, done or failed), mode, architecture setting, held flag, banked elapsed seconds, slug, dependency ids, files, contracts, tags, validate command, acceptance text, note, failure count, and the claim fields owner, branch, worktree and startedAt. It is the record stored in the queue and passed to every task operation.

```ts
export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  mode: TaskMode;
  architecture: ArchitectureMode;
  held: boolean;
  /** Cumulative agent seconds banked across all work sessions on this task. */
  elapsedSecs: number;
  slug: string | null;
  dependsOn: string[];
  files: string[];
  /** Authoritative executable schemas, migrations and tests. References, never a prose classification. */
  contracts: string[];
  /** Free-form labels for grouping and filtering (`group:speed`, `owner-report`); `list --tag` filters on them. */
  tags: string[];
  validate: string | null;
  accept: string | null;
  note: string | null;
  failures: number;
  owner: string | null;
  branch: string | null;
  worktree: string | null;
  startedAt: string | null;
```

[`scripts/queue-model.ts:67-90`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L67-L90) (first 24 lines shown)

</details>

### PRD: code

No code here: The agent runs /to-prd: it reads design.md and the codebase, confirms with the owner which modules need tests, writes prd.md and commits it, with no script involved.

### TDD slices: code

#### pre-commit hook: mechanical check, typecheck, skill routing gate

*Enforces the rule.* Runs on every git commit once core.hooksPath points at .githooks. It runs the mechanical quality check on the staged files, then tsc --noEmit if a tsconfig.json exists, then check-resolvable.ts and the skills-doc freshness check. The script runs under set -eu, so the first failing step aborts the commit.

```bash
if [ -f scripts/check-quality-mechanical.sh ]; then
  bash scripts/check-quality-mechanical.sh --staged
fi

if [ -f tsconfig.json ]; then
  if [ -x node_modules/.bin/tsc ]; then
    node_modules/.bin/tsc --noEmit
  else
    echo "pre-commit: tsconfig.json present but tsc not installed — skipping (install deps, e.g. npm ci)" >&2
  fi
fi

if [ -f scripts/check-ratchet.ts ]; then node scripts/check-ratchet.ts; fi
if [ -f scripts/check-feature-map.ts ]; then node scripts/check-feature-map.ts; fi
```

[`.githooks/pre-commit:30-43`](https://github.com/victusfate/scaffold/blob/main/.githooks/pre-commit#L30-L43)

**Why it matters.** The TDD phase commits per slice, and the refiner fixes are committed after it. With the hook enabled each of those commits must pass the mechanical check and the typecheck; nothing checks the red/green order or tdd-log.md.

**Methods and helpers used here**

<details>
<summary><code>staged</code> · shell function · .githooks/pre-commit:19</summary>

Prints the NUL-separated paths of files staged in the git index as added, copied, modified or renamed, limited to the pathspecs passed as arguments. It changes nothing; the output is meant to be piped to xargs -0.

Comment in the source: Linters read the working-tree copy, so a partially staged file is checked as edited.

```bash
staged() { git diff --cached --name-only --diff-filter=ACMR -z -- "$@"; }
```

[`.githooks/pre-commit:19`](https://github.com/victusfate/scaffold/blob/main/.githooks/pre-commit#L19)

</details>

### Refine: code

#### package.json: what "the full suite" runs

*Carries out the step.* npm test chains four scripts. test:node runs every *.test.ts under scripts/, tools/ and lib/ with node --test. test:tools runs each tool's own test file, test:shell runs every scripts/test-*.sh, and test:checks runs the repo checks. test:integration is separate and is not part of npm test.

```json
    "test": "npm run test:node && npm run test:tools && npm run test:shell && npm run test:checks",
    "test:node": "node --test --test-concurrency=1 'scripts/**/*.test.ts' 'tools/**/*.test.ts' 'lib/**/*.test.ts'",
    "test:tools": "tools/hoist-skill/test && tools/sync/test && node tools/linter-setup/test && node tools/dependency-watch/test",
    "test:shell": "for f in scripts/test-*.sh; do [ \"$f\" = scripts/test-read-once.sh ] || bash \"$f\" || exit 1; done",
    "test:checks": "node scripts/check-resolvable.ts --strict && node scripts/update-skills-doc.ts --check && node scripts/check-agents-detail.ts && node scripts/check-handoff.ts && node scripts/check-main-path.ts local && node scripts/check-guidelines.ts && node scripts/check-ratchet.ts && node scripts/rule-inventory.ts --check && node scripts/render-explorer-pages.ts --check && node scripts/render-diagrams.ts --check && node scripts/render-c4.ts --check",
    "test:integration": "RUN_INTEGRATION=1 tools/hoist-skill/test-integration && RUN_INTEGRATION=1 tools/sync/test-integration && RUN_INTEGRATION=1 tools/linter-setup/test-integration",
```

[`package.json:9-14`](https://github.com/victusfate/scaffold/blob/main/package.json#L9-L14)

**Why it matters.** Refine starts only "when the full test suite passes". These scripts define that suite for this repo.

#### check_file: the 500-line file length check

*Enforces the rule.* Counts the lines in the file with wc -l. If the count is over MAX_LINES (500) and the file has no "quality-ok: file-length" pragma, it emits a Readability/major violation with the file name. Each emit adds one to VIOLATIONS, which makes the script exit non-zero at the end.

```bash
  # File length. A `quality-ok: file-length — <reason>` pragma anywhere in the file
  # (by convention on the first non-shebang line) blesses a genuinely cohesive file
  # that reads as one unit and would only be fragmented by a split. Like the
  # magic-number pragma, the keyword is the gate; the required reason is enforced at
  # review time, not parsed here. Commented-out-code has no such escape hatch.
  local count
  count=$(wc -l < "$file")
  if [ "$count" -gt "$MAX_LINES" ] \
     && ! grep -Eq '(#|//)[[:space:]]*quality-ok:[[:space:]]*file-length' "$file"; then
    emit "${file}:${MAX_LINES} [Readability/major] file is ${count} lines — exceeds ${MAX_LINES}-line limit; split it at a cohesive seam into modules. Do not strip comments or cram lines to fit. Only a file that is genuinely one unit with no seam takes 'quality-ok: file-length — <reason>'"
  fi
```

[`scripts/check-quality-mechanical.sh:63-73`](https://github.com/victusfate/scaffold/blob/main/scripts/check-quality-mechanical.sh#L63-L73)

**Why it matters.** /code-refiner must end with every rubric score at 10/10, and mechanical violations cannot be overridden. This is one of the three rubric rules a script decides rather than the reviewer agents.

**Methods and helpers used here**

<details>
<summary><code>emit</code> · shell function · scripts/check-quality-mechanical.sh:16</summary>

Prints its first argument, a violation message, to stdout and adds one to the global VIOLATIONS counter. The script exits 1 at the end when that counter is above zero.

```bash
emit() { echo "$1"; VIOLATIONS=$((VIOLATIONS + 1)); }
```

[`scripts/check-quality-mechanical.sh:16`](https://github.com/victusfate/scaffold/blob/main/scripts/check-quality-mechanical.sh#L16)

</details>

#### Quality Gate workflow: mechanical checks on all tracked source (ready PRs; drafts skip)

*Enforces the rule.* On every pull request the job lists all tracked js, mjs, ts, tsx, sh, py, rb and go files with git ls-files. It passes the whole list to check-quality-mechanical.sh. Any violation makes the script exit 1, which fails the job.

```yaml
    if: ${{ !github.event.pull_request.draft }}
    name: Mechanical checks
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5
        with:
          persist-credentials: false
      - name: Run mechanical quality checks (all files)
        run: |
          mapfile -t FILES < <(git ls-files | grep -E '\.(js|mjs|ts|tsx|sh|py|rb|go)$' || true)
          [ ${#FILES[@]} -gt 0 ] && bash scripts/check-quality-mechanical.sh "${FILES[@]}"
```

[`.github/workflows/quality.yml:14-24`](https://github.com/victusfate/scaffold/blob/main/.github/workflows/quality.yml#L14-L24)

**Why it matters.** Re-runs the mechanical rubric rules on the PR. If the refiner pass left a mechanical violation, this job fails even though the agents reported 10/10.

### QA: code

#### test-qa-skill.sh: feature-chain must run /qa and report it

*Test that pins it.* Greps skills/qa.md for the "QA found" summary line. Then it greps skills/feature-chain.md for "/qa" and for "QA". finish prints the totals and returns non-zero if any assertion failed.

```bash
has "$S" 'QA found'                             "one-line summary for PR body"
has skills/feature-chain.md '/qa'               "feature-chain runs /qa"
has skills/feature-chain.md 'QA'                "feature-chain Phase 4 summary reports QA"

finish
```

[`scripts/test-qa-skill.sh:25-29`](https://github.com/victusfate/scaffold/blob/main/scripts/test-qa-skill.sh#L25-L29)

**Why it matters.** The QA phase is done by the agent driving the real app. This test only keeps the chain wired to /qa and the QA line in the final summary; without it an edit could drop the step unnoticed.

**Methods and helpers used here**

<details>
<summary><code>has</code> · shell function · scripts/lib/skill-test.sh:11</summary>

Takes a file, an extended regular expression and a label, and greps the file case-insensitively for the pattern. It prints the label with a check mark and increments PASS on a match, or prints it with a cross and increments FAIL otherwise, including when the file cannot be read.

Comment in the source: has &lt;file&gt; &lt;extended-regex&gt; &lt;label&gt; — case-insensitive grep assertion.

```bash
has() { grep -qiE "$2" "$1" && ok "$3" || fail "$3"; }
```

[`scripts/lib/skill-test.sh:11`](https://github.com/victusfate/scaffold/blob/main/scripts/lib/skill-test.sh#L11)

</details>

<details>
<summary><code>finish</code> · shell function · scripts/lib/skill-test.sh:16</summary>

Prints a blank line and then the '&lt;PASS&gt; passed, &lt;FAIL&gt; failed.' totals from the global counters. Its exit status is 0 when FAIL is zero and non-zero otherwise, so a test script ending with it fails if any assertion failed.

```bash
finish() { echo ""; echo "$PASS passed, $FAIL failed."; [ "$FAIL" -eq 0 ]; }
```

[`scripts/lib/skill-test.sh:16`](https://github.com/victusfate/scaffold/blob/main/scripts/lib/skill-test.sh#L16)

</details>

### Owner review: code

#### CI job "verify": npm test on every PR to main

*Enforces the rule.* On a pull request to main the job checks out the code, installs the Node version named in .node-version, runs npm ci, and then runs npm test. A failing test fails the job.

```yaml
  verify:
    runs-on: ubuntu-latest
    env:
      FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true
    steps:
      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5
        with:
          persist-credentials: false
      - uses: actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5
        with:
          node-version-file: .node-version
      - run: npm ci
      - run: npm test
```

[`.github/workflows/ci.yml:12-24`](https://github.com/victusfate/scaffold/blob/main/.github/workflows/ci.yml#L12-L24)

**Why it matters.** When the agent has merge authority it must validate the PR first. This job is the hosted run of the full suite on that PR.

#### selectDelivery and deliveryAllows: one task per delivery cycle

*Enforces the rule.* selectDelivery records a task id as the current delivery task, unless the queue is in batch mode or one is already recorded. deliveryAllows then answers whether a task may be claimed: always in batch mode, otherwise only when no task is selected or the task is the selected one.

```ts
/** Persist the current cycle independently of task status and archive lifetime. */
export function selectDelivery(q: Queue, id: string): Queue {
  return q.config.deliveryMode === 'batch' || q.config.deliveryTask ? q
    : setConfig(q, { deliveryTask: id, deliveryAccepted: false });
}

/** Admission gate shared by selectors and explicit claim surfaces. */
export function deliveryAllows(q: Queue, id: string): boolean {
  if (q.config.deliveryMode === 'batch') return true;
  const selected = q.config.deliveryTask || q.tasks.find(t => t.status === 'active')?.id;
  return !selected || selected === id;
}
```

[`scripts/queue-model.ts:750-761`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L750-L761)

**Why it matters.** For a queued chain task the review phase "gates the next independent task" until its PR cycle ends. This is that gate: other tasks are not eligible while one delivery is open.

**Methods and helpers used here**

<details>
<summary><code>Queue</code> · interface · scripts/queue-model.ts:121</summary>

The whole work queue in memory: a config object (run status, intervals, failure and lease limits, parallelism, delivery state, the next id counter) plus the ordered list of tasks, where list order is priority. It is what load returns, what save persists, and what every queue operation takes and returns.

```ts
export interface Queue {
  config: QueueConfig;
  tasks: Task[];
}
```

[`scripts/queue-model.ts:121-124`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L121-L124)

</details>

<details>
<summary><code>setConfig</code> · function · scripts/queue-model.ts:498</summary>

Takes a queue and a partial config and returns a new queue with those config values overriding the existing ones and the same tasks. Nothing is validated or saved.

```ts
export function setConfig(q: Queue, patch: Partial<QueueConfig>): Queue {
  return { config: { ...q.config, ...patch }, tasks: q.tasks };
}
```

[`scripts/queue-model.ts:498-500`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L498-L500)

</details>

#### Dispatch guard: DELIVERY PENDING

*Enforces the rule.* Before dispatching, if the queue is not in batch mode, a delivery task is recorded and nothing else is actionable, it prints DELIVERY PENDING with the task id and returns the DELIVERY exit code. Otherwise it returns with no block.

```ts
  if (q.config.deliveryMode !== 'batch' && q.config.deliveryTask && !nextActionable(q)) {
    console.log(`queue: DELIVERY PENDING — ${q.config.deliveryTask}; finish its PR/merge cycle and fresh branch, then advance`);
    return { queue: q, blocked: EXIT.DELIVERY };
  }
  return { queue: q, blocked: null };
}
```

[`scripts/queue.ts:120-125`](https://github.com/victusfate/scaffold/blob/main/scripts/queue.ts#L120-L125)

**Why it matters.** A finished chain task without merge authority leaves its PR waiting for the owner. This message is what a drain loop sees instead of the next task.

**Methods and helpers used here**

<details>
<summary><code>EXIT</code> · const · scripts/queue.ts:78</summary>

The exit codes the queue's loop commands return so a driver can decide what to do next: DISPATCHED 0, IDLE 3, PAUSED 4 (usage window), STOPPED 5, CONFLICT 6 (expired lease still active) and DELIVERY 7 (a delivery cycle is pending).

Comment in the source: Exit codes for the loop entry points (tick, ready, signal) so a driver can branch its next cadence without parsing text: 0 = work dispatched/wanted → continue; 3 = idle → back off to a long fallback; 4 = paused for a usage window → slow-poll; 5 = stopped → halt; 6 = ownership conflict → stop and report. A bare `return 1` stays the usage/error code.

```ts
const EXIT = { DISPATCHED: 0, IDLE: 3, PAUSED: 4, STOPPED: 5, CONFLICT: 6, DELIVERY: 7 } as const;
```

[`scripts/queue.ts:78`](https://github.com/victusfate/scaffold/blob/main/scripts/queue.ts#L78)

</details>

<details>
<summary><code>log</code> · function · scripts/queue-io.ts:377</summary>

Appends one line, '- &lt;ISO timestamp&gt; &lt;message&gt;', to log.md beside the queue file. Returns nothing.

```ts
export function log(msg: string): void {
  appendFileSync(sidecar('log.md'), `- ${now()} ${msg}\n`);
}
```

[`scripts/queue-io.ts:377-379`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-io.ts#L377-L379)

</details>

<details>
<summary><code>nextActionable</code> · function · scripts/queue-model.ts:817</summary>

Takes a queue and returns the one task to work on now: the first active task the delivery cycle permits, otherwise the first eligible pending task in list order. Returns null when the queue is stopped or no such task exists.

Comment in the source: The single task a serial worker should act on now: resume an active task if one exists, else the topmost eligible pending task. Null if stopped or drained.

```ts
export function nextActionable(q: Queue): Task | null {
  if (q.config.status === 'stopped') return null;
  return q.tasks.find(t => t.status === 'active' && deliveryAllows(q, t.id))
    ?? q.tasks.find(t => isEligible(t, q))
    ?? null;
}
```

[`scripts/queue-model.ts:817-822`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L817-L822)

</details>

#### queue advance: close the delivery cycle after the merge

*Enforces the rule.* cmdAdvance refuses unless the id is the selected delivery task, that task is done and accepted, no task is active, --pr looks like a pull request URL and --branch is not empty. On success it clears deliveryTask and deliveryAccepted, saves the queue and logs the PR and the fresh branch. Its own comment says it records what the root vouches for and does not check the remote.

```ts
/**
 * `queue advance <id> --pr <url> --branch <fresh>` — an audited attestation, not a
 * remote check: the queue verifies its own state (selected task completed and
 * accepted, no active claims) and records the PR and fresh branch the root vouches for.
 */
export function cmdAdvance(q: Queue, id: string, pr: string, branch: string): number {
  const task = q.tasks.find(t => t.id === id);
  if (!id || q.config.deliveryTask !== id || !q.config.deliveryAccepted || (task && task.status !== 'done')
      || q.tasks.some(t => t.status === 'active')
      || !MERGED_PR_URL.test(pr) || !branch.trim()) {
    console.error('advance: requires selected completed task, no active claims, --pr <merged-pr-url> and --branch <fresh-working-branch>');
    return 1;
  }
  const advanced = setConfig(q, { deliveryTask: '', deliveryAccepted: false });
  save(advanced);
  log(`advance ${id}: root attests authorized validated merge ${pr}; fresh branch ${branch}`);
  console.log(`delivery acknowledged for ${id}; external merge/validation evidence is root-owned${drainKick(advanced)}`);
  return 0;
}
```

[`scripts/queue-delivery.ts:9-27`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-delivery.ts#L9-L27)

**Why it matters.** The chain ends with "confirm the merge and cut a fresh branch before the next task". This command is the only way to reopen dispatch, and it makes the orchestrator name the merged PR and the new branch.

**Methods and helpers used here**

<details>
<summary><code>MERGED_PR_URL</code> · const · scripts/queue-delivery.ts:7</summary>

A regular expression matching an https URL with no whitespace that ends in /pull/&lt;number&gt;. cmdAdvance rejects a --pr value that does not match it; it checks only the shape, not that the PR is merged.

```ts
const MERGED_PR_URL = /^https:\/\/[^\s]+\/pull\/\d+$/;
```

[`scripts/queue-delivery.ts:7`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-delivery.ts#L7)

</details>

<details>
<summary><code>save</code> · function · scripts/queue-io.ts:296</summary>

Takes a queue and, under the queue lock, writes it to the SQLite store and rewrites the queue.md view in one transaction; lane files of tasks that ended or were removed are deleted after the commit. Throws a QueueIntegrityError and saves nothing if queue.md was edited since the store last rendered it, and throws if the lock stays held for 60 seconds.

Comment in the source: Persist `q` to the store, then re-render the view — one transaction.

```ts
export function save(q: Queue): void {
  withLock(() => openStore((db, defer) => renderView(db, defer, persistQueue(db, defer, q))));
}
```

[`scripts/queue-io.ts:296-298`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-io.ts#L296-L298)

</details>

<details>
<summary><code>log</code> · function · scripts/queue-io.ts:377</summary>

Appends one line, '- &lt;ISO timestamp&gt; &lt;message&gt;', to log.md beside the queue file. Returns nothing.

```ts
export function log(msg: string): void {
  appendFileSync(sidecar('log.md'), `- ${now()} ${msg}\n`);
}
```

[`scripts/queue-io.ts:377-379`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-io.ts#L377-L379)

</details>

<details>
<summary><code>Queue</code> · interface · scripts/queue-model.ts:121</summary>

The whole work queue in memory: a config object (run status, intervals, failure and lease limits, parallelism, delivery state, the next id counter) plus the ordered list of tasks, where list order is priority. It is what load returns, what save persists, and what every queue operation takes and returns.

```ts
export interface Queue {
  config: QueueConfig;
  tasks: Task[];
}
```

[`scripts/queue-model.ts:121-124`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L121-L124)

</details>

<details>
<summary><code>setConfig</code> · function · scripts/queue-model.ts:498</summary>

Takes a queue and a partial config and returns a new queue with those config values overriding the existing ones and the same tasks. Nothing is validated or saved.

```ts
export function setConfig(q: Queue, patch: Partial<QueueConfig>): Queue {
  return { config: { ...q.config, ...patch }, tasks: q.tasks };
}
```

[`scripts/queue-model.ts:498-500`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-model.ts#L498-L500)

</details>

<details>
<summary><code>drainKick</code> · function · scripts/queue-gates.ts:60</summary>

Takes a queue and returns a string to append to command output: a newline, the DRAIN-WANTED marker with the count of eligible tasks, and a hint to run tick, when the queue is running, has no active task and has at least one eligible task. Returns an empty string otherwise.

Comment in the source: Emit the stable DRAIN-WANTED marker (plus a human hint) when a mutation leaves a running queue drainable with no driver attached. This is a machine signal — a Monitor on the queue file, a cron, or an agent keys on `queue: DRAIN-WANTED` to (re)start the drain — not just prose a human has to be watching to notice. Empty string when a driver is already active, nothing is eligible, or the queue is stopped/paused (an operator halt is not a stalled drain).

```ts
export function drainKick(q: Queue): string {
  const sig = drainSignal(q);
  return sig ? `\n${sig}  → start now: \`node scripts/queue.ts tick\` (or the loop)` : '';
}
```

[`scripts/queue-gates.ts:60-63`](https://github.com/victusfate/scaffold/blob/main/scripts/queue-gates.ts#L60-L63)

</details>

#### check-handoff.ts --pre-merge: no handoff file on the head to merge

*Enforces the rule.* preMerge returns an error when .pause/handoff.md still exists, with the git rm command that clears it. The CLI block below it picks preMerge when --pre-merge is passed, prints each error, and exits 1 if there is one.

```ts
/** Errors when a handoff would ride a merge into main. */
export function preMerge(path: string): string[] {
  return existsSync(path) ? [`handoffs live only on branches; clear it before merging to main: git rm ${path} && git commit -m "chore: clear handoff before merge"`] : [];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const mergeMode = args.includes('--pre-merge');
  const path = args.find(a => a !== '--pre-merge') ?? '.pause/handoff.md';
  const errors = mergeMode ? preMerge(path) : existsSync(path) ? check(readFileSync(path, 'utf8')) : [];
  for (const e of errors) console.error(`check-handoff: ${path}: ${e}`);
  if (errors.length) process.exit(1);
  console.log(`check-handoff: OK (${existsSync(path) ? path : `no ${path}`})`);
}
```

[`scripts/check-handoff.ts:49-62`](https://github.com/victusfate/scaffold/blob/main/scripts/check-handoff.ts#L49-L62)

**Why it matters.** A merge to main must not carry a session handoff file. The orchestrator runs this on the head it merges; without it a later /resume on main could act on a stale handoff.

**Methods and helpers used here**

<details>
<summary><code>check</code> · function · scripts/check-handoff.ts:28</summary>

Takes the text of a handoff and an optional line limit (default 80) and returns a list of error strings, empty when the handoff passes. It reports a missing '## State' heading, any bullet under that heading with no [verified: ...] or [unverified] tag, any line whose verified tag contains shell syntax or a fetch command, any line with a correction marker, and a line count over the limit. It reads nothing but its argument and has no side effects.

```ts
export function check(text: string, maxLines = MAX_LINES): string[] {
  const lines = text.replace(/\n$/, '').split('\n');
  const errors: string[] = [];
  let inState = false;
  let sawState = false;
  lines.forEach((line, i) => {
    const n = i + 1;
    if (/^#{1,6} /.test(line)) {
      inState = /^## State\s*$/.test(line);
      sawState ||= inState;
    } else if (inState && /^\s*[-*] /.test(line) && !TAG.test(line)) {
      errors.push(`State bullet at line ${n} needs [verified: <cmd>] or [unverified]: ${line.trim()}`);
    }
    if (UNSAFE_TAG.test(line)) errors.push(`line ${n}: a [verified: …] tag is evidence, not a command to replay; cite a repo check or file:line: ${line.trim()}`);
    if (CLASH.test(line)) errors.push(`line ${n} keeps a correction beside the old fact; rewrite the fact in place: ${line.trim()}`);
  });
  if (!sawState) errors.unshift("no '## State' section: list the facts the next session relies on, each tagged [verified: <cmd>] or [unverified]");
  if (lines.length > maxLines) errors.push(`handoff is ${lines.length} lines, over the ${maxLines}-line limit; keep current state, drop history (git keeps it)`);
  return errors;
}
```

[`scripts/check-handoff.ts:28-47`](https://github.com/victusfate/scaffold/blob/main/scripts/check-handoff.ts#L28-L47)

</details>

## Checked against the source

The feature-chain spec and diagram agree with skills/feature-chain.md and skills/tdd.md on phases, order, gates and merge authority; nothing is contradicted or unsupported. Eight claims are true but rest on files outside the spec's sources (skills/co-plan.md, skills/to-prd.md, skills/code-refiner.md, skills/design-review.md, docs/agents-detail.md). The main omissions are the no-pause-between-phases rule, the architectural contribution mode, and the design feedback loop being absent from the spec.

| Confirmed | Partly | Not found | Contradicted | In the source, not shown in the flow | Code excerpts |
|---:|---:|---:|---:|---:|---:|
| 38 | 2 | 0 | 0 | 7 | 12 |

An agent judged each claim against the source; each quote is found in its file when this page is built.

### Design: checks

<details>
<summary>12 confirmed, with the supporting line</summary>

- **Confirmed**: Agree on what to build and why, one question at a time.
  > \*\*Ask one question at a time.\*\* Wait for feedback before continuing. Provide your recommended answer with each question.
  >
  > [`skills/co-plan.md:10`](https://github.com/victusfate/scaffold/blob/main/skills/co-plan.md#L10)

  The sources only say Phase 1 runs /co-plan and that the grill resolves what to build; the one-question rule is in skills/co-plan.md, which would need adding to sources.

- **Confirmed**: The agent explores the code first and only asks what the code can't answer, each time with a recommended answer.
  > If a question can be answered by exploring the codebase, explore it instead of asking.
  >
  > [`skills/co-plan.md:12`](https://github.com/victusfate/scaffold/blob/main/skills/co-plan.md#L12)

  Stated only in skills/co-plan.md, which would need adding to sources.

- **Confirmed**: Resumes at the first missing artifact in `docs/<slug>/`, or at the first incomplete slice when plan.md exists; a supplied document is placed as design.md.
  > \| \`plan.md\` exists \| Resume Phase 3 at first incomplete slice \|
  >
  > [`skills/feature-chain.md:28`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L28)

- **Confirmed**: Output: design.md
  > Run \`/co-plan\`; it owns the interview, the design-tree resolution, and
  >
  > [`skills/feature-chain.md:52`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L52)

- **Confirmed**: Decisions with rationale, canonical vocabulary, edge cases.
  > Read \`design.md\` for unresolved decisions, fuzzy vocabulary, or missing edge cases.
  >
  > [`skills/feature-chain.md:45`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L45)

  The sources name decisions, vocabulary and edge cases; 'with rationale' comes from the design.md template in skills/co-plan.md, which is not in sources.

- **Confirmed**: Then /design-review patches structural gaps.
  > \2. Run \`/design-review\` in auto-fix mode to patch structural gaps.
  >
  > [`skills/feature-chain.md:43`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L43)

- **Confirmed**: Design agreed (payload: design.md)
  > \*\*When \`design.md\` is committed:\*\* run \`/design-review\` in auto-fix mode (it
  >
  > [`skills/feature-chain.md:59`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L59)

- **Confirmed** (from the diagram): Check docs/slug/ for existing artifacts
  > Check \`./docs/&lt;feature-slug&gt;/\` for existing artifacts and detect whether a document was supplied externally
  >
  > [`skills/feature-chain.md:23`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L23)

- **Confirmed** (from the diagram): Stop anytime: stop · pause · just answer
  > If the user says "stop", "pause", or "just answer", stop the chain immediately.
  >
  > [`skills/feature-chain.md:133`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L133)

- **Confirmed** (from the diagram): Commit design.md, then /design-review auto-fix mode
  > \*\*When \`design.md\` is committed:\*\* run \`/design-review\` in auto-fix mode (it
  >
  > [`skills/feature-chain.md:59`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L59)

- **Confirmed** (from the diagram): Legend slug: short kebab-case name of the feature's docs folder
  > Feature-slug rule: kebab-case, drop articles, keep it under \~30 chars.
  >
  > [`docs/agents-detail.md:653`](https://github.com/victusfate/scaffold/blob/main/docs/agents-detail.md#L653)

  The sources use the slug as the docs folder name but never say kebab-case; that rule is in docs/agents-detail.md, which would need adding to sources.

- **Confirmed** (from the diagram): Legend vocabulary: agreed precise meaning for each term in the design
  > \*\*Sharpen fuzzy language.\*\* When the user uses vague or overloaded terms, propose a precise canonical term:
  >
  > [`skills/co-plan.md:16`](https://github.com/victusfate/scaffold/blob/main/skills/co-plan.md#L16)

  The sources mention vocabulary terms without defining them; the canonical-term rule is in skills/co-plan.md, which would need adding to sources.

</details>

### PRD: checks

<details>
<summary>5 confirmed, with the supporting line</summary>

- **Confirmed**: Turn the design into user stories and testing decisions, without re-interviewing.
  > testing-decisions step (including its user confirmations). Do not re-interview
  >
  > [`skills/feature-chain.md:68`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L68)

  Testing decisions and no re-interview are in the source; 'user stories' is stated only in the PRD template in skills/to-prd.md, which is not in sources.

- **Confirmed**: Cross-checks the design against the codebase and confirms with the owner which modules need tests.
  > It cross-references the codebase, catches conflicts with existing code, identifies modules already in place
  >
  > [`skills/feature-chain.md:40`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L40)

- **Confirmed**: Stories and tests named (payload: prd.md)
  > \*\*When \`prd.md\` is committed:\*\* proceed immediately to Phase 3.
  >
  > [`skills/feature-chain.md:71`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L71)

- **Confirmed**: PRD: Product requirements document: the problem, the solution and the user stories.
  > The problem from the user's perspective.
  >
  > [`skills/to-prd.md:24`](https://github.com/victusfate/scaffold/blob/main/skills/to-prd.md#L24)

  The PRD sections (Problem Statement, Solution, User Stories) are defined only in skills/to-prd.md, which would need adding to sources.

- **Confirmed** (from the diagram): Write prd.md, commit docs PRD
  > Commit \`prd.md\` with message \`docs(&lt;slug&gt;): PRD\`. Then automatically proceed to \`/tdd\` without waiting for permission.
  >
  > [`skills/to-prd.md:63`](https://github.com/victusfate/scaffold/blob/main/skills/to-prd.md#L63)

  The sources say only that prd.md is committed; the commit message is in skills/to-prd.md, which would need adding to sources.

</details>

### TDD slices: checks

- **Partly**: Writing all tests first verifies imagined behavior; one test at a time keeps them honest.
  > Tests written in bulk verify imagined behavior and become insensitive to real changes.
  >
  > [`skills/tdd.md:20`](https://github.com/victusfate/scaffold/blob/main/skills/tdd.md#L20)

  The source states the failure of bulk-written tests and the one-test-at-a-time rule, but 'keeps them honest' is the page's own rationale for the rule.

- **Partly** (from the diagram): Legend TDD: Test-Driven Development: failing test first, then code, then clean up
  > Never write code that would violate the rubric; REFACTOR is a confirmation pass, not a correction pass.
  >
  > [`skills/tdd.md:54`](https://github.com/victusfate/scaffold/blob/main/skills/tdd.md#L54)

  Dictionary-style definition, but 'then clean up' differs from the source, which makes REFACTOR a confirmation pass and not a correction pass.

<details>
<summary>7 confirmed, with the supporting line</summary>

- **Confirmed**: Build in thin vertical slices: failing test, minimal code, refactor, commit.
  > one-time granularity confirmation), the RED → GREEN → REFACTOR loop, per-slice
  >
  > [`skills/feature-chain.md:78`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L78)

- **Confirmed**: Granularity is confirmed once with the owner; after that, an interface change is surfaced only if it departs from plan.md, and a large fix is always surfaced.
  > Granularity was confirmed once at plan time; surface an interface change to the user only if it departs from \`plan.md\`.
  >
  > [`skills/tdd.md:25`](https://github.com/victusfate/scaffold/blob/main/skills/tdd.md#L25)

- **Confirmed**: All slices green (payload: commits)
  > \*\*When all slices are complete and the full test suite passes:\*\* run
  >
  > [`skills/feature-chain.md:81`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L81)

- **Confirmed**: Vertical slice: A piece of a feature that cuts through every layer: data, logic, UI and tests.
  > (each cuts through all layers: data → logic → UI → tests)
  >
  > [`skills/tdd.md:5`](https://github.com/victusfate/scaffold/blob/main/skills/tdd.md#L5)

- **Confirmed** (from the diagram): Commits + tdd-log.md
  > commits, and \`tdd-log.md\`.
  >
  > [`skills/feature-chain.md:79`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L79)

- **Confirmed** (from the diagram): Premise fails? revise design / PRD, then resume
  > Design Validity criteria as evidence arrives; revise the originating design/PRD
  >
  > [`skills/feature-chain.md:7`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L7)

- **Confirmed** (from the diagram): Legend RED / GREEN / REFACTOR: test fails / test passes / confirm quality scores
  > REFACTOR: Confirm quality scores — only after GREEN, never while RED
  >
  > [`skills/tdd.md:38`](https://github.com/victusfate/scaffold/blob/main/skills/tdd.md#L38)

</details>

### Refine: checks

<details>
<summary>4 confirmed, with the supporting line</summary>

- **Confirmed**: Two independent reviewers (correctness, structure) report; one pass applies every fix.
  > It reviews the diff on two parallel isolated tracks — correctness + test-integrity (\`validate\`) and structural quality (\`simplify\`)
  >
  > [`skills/tdd.md:125`](https://github.com/victusfate/scaffold/blob/main/skills/tdd.md#L125)

- **Confirmed**: A test weakened to pass counts as a defect, not a fix.
  > \- A test weakened to reach green is a defect, not a fix (per \`validate\`).
  >
  > [`skills/code-refiner.md:96`](https://github.com/victusfate/scaffold/blob/main/skills/code-refiner.md#L96)

  The sources only say tests can be weakened during GREEN and the correctness track catches it; the defect-not-a-fix wording is in skills/code-refiner.md, which would need adding to sources.

- **Confirmed**: Fixes applied, re-verified (payload: commits)
  > \*\*Commit the refiner's fixes\*\* (\`refactor(&lt;feature-slug&gt;): code-refiner fixes\`,
  >
  > [`skills/feature-chain.md:89`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L89)

- **Confirmed** (from the diagram): Legend auto-fix mode: the review applies its own fixes instead of asking first
  > \*\*Auto-fix\*\* (called from the chain): Apply fixes to \`design.md\` directly, then continue without pausing.
  >
  > [`skills/design-review.md:3`](https://github.com/victusfate/scaffold/blob/main/skills/design-review.md#L3)

  The sources name auto-fix mode but define it only in skills/design-review.md (and skills/simplify.md), which would need adding to sources.

</details>

### QA: checks

<details>
<summary>4 confirmed, with the supporting line</summary>

- **Confirmed**: Run the real app, drive the changed entry points the way a user would, and fix what breaks.
  > app, drives the changed entry points, fixes in-tier issues with a regression test
  >
  > [`skills/feature-chain.md:92`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L92)

- **Confirmed**: Skipped, with the reason recorded, when the change has no runtime entry point.
  > when the change has no runtime entry point, and record the reason for Phase 4.
  >
  > [`skills/feature-chain.md:95`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L95)

- **Confirmed**: Entry points work (payload: qa-report.md)
  > each, and writes \`docs/&lt;feature-slug&gt;/qa-report.md\`. This is the reachability check from AGENTS.md
  >
  > [`skills/feature-chain.md:93`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L93)

- **Confirmed** (from the diagram): Legend entry point: where a user reaches it: page, API endpoint, CLI command, job
  > user-facing entry point (UI route, API endpoint, CLI command, job). It starts the
  >
  > [`skills/feature-chain.md:91`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L91)

</details>

### Owner review: checks

<details>
<summary>6 confirmed, with the supporting line</summary>

- **Confirmed**: Give the owner a summary, then stop for review or, for a queued task, open its PR; merge only with authority.
  > Create/update its PR, validate locally and on the host, and merge only when explicit session or standing project authorization exists.
  >
  > [`skills/feature-chain.md:103`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L103)

- **Confirmed**: Merging needs explicit owner authorization; a PR is not approval. Without it, a queued task keeps its ready PR and the next task waits.
  > Without merge authority, preserve the ready PR and gate the next independent task.
  >
  > [`skills/feature-chain.md:103`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L103)

  The source words the authority as 'explicit session or standing project authorization' and says not to infer it from permission to create a PR; 'a PR is not approval' is AGENTS.md wording.

- **Confirmed** (from the diagram): Summary: built, tests, QA, deviations
  > \#\#\# Decisions that deviated from the plan
  >
  > [`skills/feature-chain.md:121`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L121)

- **Confirmed** (from the diagram): Merge authority already given?
  > Wait here unless existing session or standing project policy already authorizes the validated merge.
  >
  > [`skills/feature-chain.md:127`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L127)

- **Confirmed** (from the diagram): No → stop: please review before merging (queued task: PR kept ready)
  > When merge authority is absent, prompt: \*\*"All tests pass. Please review the generated source before merging."\*\*
  >
  > [`skills/feature-chain.md:125`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L125)

- **Confirmed** (from the diagram): Yes → PR, validate, merge
  > Create/update its PR, validate locally and on the host, and merge only when explicit session or standing project authorization exists.
  >
  > [`skills/feature-chain.md:103`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L103)

</details>

## In the source, not shown in the flow

- The chain does not pause for permission between phases; only the phase skills pause, and the chain stops only at the end.
  > Run the full feature chain end-to-end. \*\*Do not pause for permission between phases.\*\*
  >
  > [`skills/feature-chain.md:3`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L3)

- The task's architectural contribution mode is honored before any phase, defaulting to collaborative when none is supplied.
  > Honor the task's architectural contribution mode from the queue, or the builder's
  >
  > [`skills/feature-chain.md:16`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L16)

- The slug is stated before the first file is written so the user can correct it.
  > State the slug before writing the first file so the user can correct it.
  >
  > [`skills/feature-chain.md:34`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L34)

- A supplied document is always treated as a design doc and grilled only on its open questions before the PRD phase.
  > \4. \*\*Grill on ambiguity.\*\* Read \`design.md\` for unresolved decisions, fuzzy vocabulary, or missing edge cases.
  >
  > [`skills/feature-chain.md:45`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L45)

- A feature that adds a tool, script, skill or bin command must resolve its home and descriptor contract at design time.
  > \- \*\*Callable units — decide at design time.\*\* If the feature adds a tool,
  >
  > [`skills/feature-chain.md:55`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L55)

- The design feedback loop (revise design/PRD and the remaining plan when a premise fails, return to the owner for unresolved intent) is in the diagram but not in the explorer spec.
  > Continue within authorized scope; return to the owner for unresolved intent or
  >
  > [`skills/feature-chain.md:9`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L9)

- QA fixes each in-tier issue with a regression test; the flow says only that it fixes what breaks.
  > app, drives the changed entry points, fixes in-tier issues with a regression test
  >
  > [`skills/feature-chain.md:92`](https://github.com/victusfate/scaffold/blob/main/skills/feature-chain.md#L92)

## Glossary

- **PRD**: Product requirements document: the problem, the solution and the user stories.
- **Vertical slice**: A piece of a feature that cuts through every layer: data, logic, UI and tests.

## Ask your LLM

Copy this block into your own assistant to ask about anything on this page.

```text
The reader wants to understand scaffold's feature chain: how an AI agent takes a
feature from idea to reviewed PR.
Read this page:
https://github.com/victusfate/scaffold/blob/main/docs/diagrams/pages/feature-chain.md
Scaffold: https://github.com/victusfate/scaffold

Questions worth asking:
- What makes a design question worth asking the owner instead of deciding?
```
