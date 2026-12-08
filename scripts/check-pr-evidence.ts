#!/usr/bin/env node
// check-pr-evidence.ts — a PR body shows its proof, so review reads evidence instead of every diff line.
//
// The body needs a `## Evidence` section holding at least one artifact: an image or link (screenshot, recording,
// QA report, state diagram), a table row (the /qa results table), or a fenced block (command output). A change
// with nothing to show may say `N/A — <reason>` instead, unless the diff touches a user-facing path listed in
// .agent/evidence-paths.txt (one glob per line, `#` comments): those changes must show the behaviour.
//
//   node scripts/check-pr-evidence.ts <body.md> [--base main]

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const PATHS_FILE = '.agent/evidence-paths.txt';
const ARTIFACT = /!?\[[^\]]*\]\([^)]+\)|^\s*\|.*\|\s*$|^```/m;
const NOT_APPLICABLE = /^\s*N\/A\s+[—-]\s+\S+(\s+\S+){2,}/m;

export function evidenceSection(body: string): string | null {
  const match = /^## Evidence[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body);
  return match ? match[1].replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*<[^>\n]*>\s*$/gm, '').trim() : null;
}

export function checkEvidence(body: string, changed: string[], userFacing: string[]): string[] {
  const section = evidenceSection(body);
  if (section === null) return ['no "## Evidence" section: add screenshots, a recording, the /qa results table or command output that shows the change working'];
  if (ARTIFACT.test(section)) return [];
  if (NOT_APPLICABLE.test(section)) {
    const touched = changed.filter(f => userFacing.some(glob => matchesGlob(f, glob)));
    return touched.length ? [`"N/A" is not enough: the diff changes user-facing ${touched.slice(0, 3).join(', ')}; ` +
      'run /qa and attach what a user would see'] : [];
  }
  return ['the Evidence section holds no artifact: link or embed a screenshot, recording or report, paste the /qa table or ' +
    'command output, or write "N/A — <reason>" for a change with no observable behaviour'];
}

function userFacingGlobs(): string[] {
  if (!existsSync(PATHS_FILE)) return [];
  return readFileSync(PATHS_FILE, 'utf8').split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals: [bodyPath] } = parseArgs({ allowPositionals: true, options: { base: { type: 'string', default: 'main' } } });
  if (!bodyPath) {
    console.error('usage: check-pr-evidence.ts <body.md> [--base main]');
    process.exit(2);
  }
  const changed = execFileSync('git', ['diff', '--name-only', `${values.base}...HEAD`], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const errors = checkEvidence(readFileSync(bodyPath, 'utf8'), changed, userFacingGlobs());
  for (const e of errors) console.error(`check-pr-evidence: ${e}`);
  if (errors.length) process.exit(1);
  console.log('check-pr-evidence: OK');
}
