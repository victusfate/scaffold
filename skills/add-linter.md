## Purpose

Add linter configs and GitHub Actions workflows for languages detected in the
current repo. One prompt per language; the user decides which to adopt.

## When invoked

- Explicitly by the user (`/add-linter`)
- After `/sync-scaffold` emits the "hint: languages detected without scaffold
  linter config" message

## Step 1 — detect languages

Run detect-only against the current repo (`.`):

```bash
node tools/linter-setup/run --detect-only --into .
```

Parse the JSON array `[{ language, state }]`. `state` is one of `none`, `foreign`,
`scaffold`, or `stale`.

Partition results:
- `state: "scaffold"` → current scaffold config; skip silently
- `state: "none"` → no linter config found; offer a **fresh add**
- `state: "foreign"` → config exists but lacks the scaffold marker; offer a **merge**
- `state: "stale"` → scaffold config whose template has since changed; offer a
  **re-merge** (pull the updated thresholds, keep the user's customizations)

If all languages are `"scaffold"` (or no languages detected), report:
> All detected languages already have scaffold linter configuration. Nothing to do.

and stop.

## Step 2 — prompt once per actionable language

Ask about each language with state `none`, `foreign`, or `stale` exactly once, as
one group (one `AskUserQuestion` call) with multi-select so the user can confirm
all, some, or none. Present each language as an option:
- **state `none`**: "Add [Linter] for [language]? (config + workflow)"
  - description: "Writes [configFile] and .github/workflows/[workflowFile]"
- **state `foreign`**: "Merge scaffold thresholds into your [language] config?"
  - description: "Proposes a merge of [configFile] (your rules kept + scaffold
    thresholds added); you approve a diff before anything is written"
- **state `stale`**: "Re-merge updated scaffold thresholds for [language]?"
  - description: "Scaffold's template changed since you adopted it; proposes a diff
    that layers the new thresholds onto your current [configFile]"

If the user confirms none, stop without writing anything.

## Step 3 — emit confirmed languages

Pass the confirmed language list as JSON to the linter-setup CLI:

```bash
echo '["js","python"]' | node tools/linter-setup/run --into .
```

Use `--scaffold-root` if needed for non-standard paths. The CLI is deterministic:
- `none` → writes the config (marker hash-stamped) + workflow
- `foreign`/`stale` → writes the template to `[configFile].scaffold-new` (sidecar);
  the existing config is left untouched
- `scaffold` → skipped

When a config is **adopted** (written fresh, or already current), the CLI also
adds the linter's npm packages to the repo's `package.json` `devDependencies`
so the starter runs locally. This is idempotent: it adds only names missing from
both `dependencies` and `devDependencies` and never changes existing versions. A
`sidecar` (foreign/stale) does **not** inject deps, because the consumer hasn't
adopted the config yet (add them when you apply the merge in Step 4). With no
`package.json`, the CLI reports the `npm i -D …` one-liner instead of creating
one. Remind the user to run `npm install` after deps are added.

For the JS/TS variants the CLI also adds `lint` and `lint:fix` scripts to
`package.json` `scripts` (idempotently; a script name the consumer already
defines is left untouched). The TS `lint:fix` is **`eslint . --fix && tsc
--noEmit`**: type-aware autofix can rewrite code in ways tsc rejects, so the
fix is only trusted once the type-checker still passes. Never run a bare
`eslint . --fix` on a type-aware config without that gate.

## Step 4 — merge step (state `foreign` and `stale` only)

The CLI never edits an existing config; you perform the merge. For each
language that produced a sidecar:

1. Read the existing `[configFile]` and the `[configFile].scaffold-new` sidecar.
2. Build a proposed merged config:
   - keep every rule the user already set,
   - add scaffold thresholds the user lacks,
   - on a **direct conflict** (user value vs. scaffold value, or user-disabled vs.
     scaffold-enforced) **keep the user's value** and record the conflict.
   - carry the scaffold marker line from the sidecar (it holds the `sha256:` stamp)
     into the merged config so future detection reports `scaffold`, not `stale`.
3. Present the proposal as a diff against the existing config, with a conflict list:
   ```
   CONFLICT max-len:    you=120, scaffold=100  -> kept 120
   CONFLICT no-console: you=off, scaffold=error -> kept off
   ```
4. On approval: back up the original to `[configFile].bak` (do **not** overwrite an
   existing `.bak`; if one exists, surface it and ask), write the merged config to
   `[configFile]`, and remove the `.scaffold-new` sidecar.
5. If the user declines: leave the sidecar and original in place; nothing is marked.

## Step 5 — tune step (offered after every written/merged config)

For each language whose config was written (fresh add) or merged, offer an optional
tuning pass so the user can adapt opinionated defaults without fighting them:

1. Scan the repo's existing code for that language and propose preference-matched
   values (e.g. observed line length, indentation, common complexity ceilings).
   Phrase it as a concrete suggestion, not a blank prompt:
   > Your code already uses ~120-col lines. Set `max-len: 120`? Any other tweaks?
2. The user confirms, overrides in plain language, or declines.
3. Apply confirmed edits to `[configFile]`, show the diff, write on approval.
4. Declining keeps scaffold's defaults. Tuning never changes the marker stamp
   (staleness tracks the template, not the user's tuned values).
5. **Fixtures and sample repos.** The JS/TS templates already ignore `**/fixtures/**`.
   If the repo keeps untrusted samples or deliberate-violation fixtures elsewhere,
   add that path to the ESLint `ignores` and to a root `.quality-ignore` (exact
   path, `dir/` prefix or `*` glob, one per line). The mechanical check skips
   those paths. Never list hand-maintained source there.
6. **Multi-package TypeScript.** For an npm-workspaces repo, offer the opt-in
   template in `lib/linters/ts/workspaces/` (see its README). It has a shared
   `packages/tsconfig.json`, per-package coverage floors and root aggregate scripts.

7. **Footgun bans (JS/TS, opt-in).** Offer `lib/linters/presets/footguns.mjs`, which bans `useEffect`,
   `useLayoutEffect` and imperative timers (`setTimeout`, `setInterval`, `requestAnimationFrame`) outside the
   folders the user names as framework internals. APIs that need judgment to use well are where agents produce
   slop; product code then calls the approved wrapper. Ask which folders hold the wrappers, copy the preset in,
   and add `footguns({ allow: [...] })` last in the config. Off unless the user says yes.

## Step 6 — report results

For each language processed, report:

| Result | Message |
|--------|---------|
| `written` | "✓ [lang]: wrote [files]" |
| `deps` | "✓ [lang]: added [packages] to package.json devDependencies — run `npm install`" |
| `scripts` | "✓ [lang]: added [scripts] to package.json scripts (js/ts)" |
| `merged` | "✓ [lang]: merged into [file] (original kept as [file].bak)" |
| `tuned` | "✓ [lang]: applied [N] preference edits" |
| `skipped` | "— [lang]: already current (skipped)" |
| `declined` | "— [lang]: left unchanged" |

## Step 7 — commit prompt

Ask: "Commit the added linter files? (y/n)"

If yes:
```bash
git add <each written config, workflow file, package.json, package-lock.json>  # never *.bak / *.scaffold-new
git commit -m "feat: add scaffold linter config for [languages]"
```

If no, list the written files so the user can stage and commit them manually.

## Notes

- **Format-only languages** (zig, mojo): no config file, workflow only, so
  nothing to merge or tune. Present as "Add [zig fmt / mojo format] workflow?" and
  skip Steps 4–5 for them.
- **Shell**: Shellcheck is correctness-only (no rubric thresholds). It still
  participates in merge/tune (preserve the user's directives; tuning
  enables/disables specific checks).
- **Merge and tune are agent-driven, not tool features.** The
  `tools/linter-setup/run` CLI handles all clobber-safe logic: it only detects,
  emits, hash-stamps, and writes sidecars (all deterministic). Whoever runs this
  skill drives the user interaction and the diff/merge/tune reasoning. No LLM
  dependency is added to the tools; scaffold stays harness/LLM-agnostic.
- **Backups and sidecars are local artifacts.** Do not commit `[configFile].bak` or
  `[configFile].scaffold-new`; they exist only to make a merge reversible. Remove
  the sidecar after a merge; leave `.bak` until the user is satisfied.
- If `tools/linter-setup/run` is not available (consumer repo without scaffold
  tools), fall back to reading the language templates directly from
  `lib/linters/<lang>/` and copying them manually.
