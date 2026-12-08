#!/usr/bin/env node
// second-model-review.ts — send a reviewer brief to a different model family, read-only.
//
// Models from one family share blind spots, so a second family catches different defects. The brief (the same
// prompt the skill's own reviewer gets) is read from a file and piped to the other family's CLI on stdin; the
// review text is printed to stdout. The caller's family picks the other one: claude → codex, codex → claude.
// SCAFFOLD_SECOND_MODEL_CMD overrides the command (whitespace-separated argv; the brief arrives on stdin).
// With no second CLI installed it exits 3 and says so, so the skill reports a one-model review honestly.
//
//   node scripts/second-model-review.ts <brief.md> [--caller claude|codex]

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const UNAVAILABLE = 3;
// quality-ok: magic-number — a full review by a second model can take many minutes; stop it after 20
const REVIEW_TIMEOUT_MS = 1_200_000;
// quality-ok: magic-number — large diffs embed in the brief; allow 64 MiB of review output
const MAX_OUTPUT = 64 * 1024 * 1024;
const STDERR_TAIL_CHARS = 500;

const COMMANDS: Record<string, string[]> = {
  codex: ['codex', 'exec', '--sandbox', 'read-only', '--ephemeral', '-'],
  claude: ['claude', '-p', '--permission-mode', 'plan'],
};

export function secondCommand(caller: string, override = process.env.SCAFFOLD_SECOND_MODEL_CMD): string[] {
  if (override?.trim()) return override.trim().split(/\s+/);
  return caller === 'codex' ? COMMANDS.claude : COMMANDS.codex;
}

function onPath(command: string): boolean {
  const probe = process.platform === 'win32' ? spawnSync('where', [command]) : spawnSync('sh', ['-c', 'command -v "$1"', 'sh', command]);
  return probe.status === 0;
}

export function review(brief: string, argv: string[]): { status: number; text: string } {
  if (!onPath(argv[0])) return { status: UNAVAILABLE, text: `second-model review not run: ${argv[0]} is not installed` };
  const run = spawnSync(argv[0], argv.slice(1), { input: brief, encoding: 'utf8', timeout: REVIEW_TIMEOUT_MS, maxBuffer: MAX_OUTPUT });
  if (run.error) return { status: 1, text: `second-model review failed: ${run.error.message}` };
  if (run.status !== 0) return { status: 1, text: `second-model review failed (${argv[0]} exit ${run.status}): ${run.stderr.trim().slice(-STDERR_TAIL_CHARS)}` };
  return { status: 0, text: run.stdout };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals: [briefPath] } = parseArgs({ allowPositionals: true, options: { caller: { type: 'string', default: 'claude' } } });
  if (!briefPath) {
    console.error('usage: second-model-review.ts <brief.md> [--caller claude|codex]');
    process.exit(2);
  }
  const result = review(readFileSync(briefPath, 'utf8'), secondCommand(values.caller));
  (result.status === 0 ? process.stdout : process.stderr).write(result.text.endsWith('\n') ? result.text : `${result.text}\n`);
  process.exit(result.status);
}
