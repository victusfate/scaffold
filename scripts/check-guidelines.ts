#!/usr/bin/env node
// check-guidelines.ts — keep agent guideline text concise and consistent across model sizes.
//
// Every model that uses this harness reads AGENTS.md each turn and a skill per task, so duplicated or drifting
// text costs attention and can contradict itself (docs/agent-authoring-requirements.md, section 7). Fails on:
//   - a paragraph of MIN_PARAGRAPH+ characters that appears in two places (one home per rule). Fenced code is
//     exempt, and so is a paragraph carrying a `quality-override:` pragma that explains the repetition;
//   - "the root" for the orchestrator (the canonical term);
//   - a skill over SKILL_MAX_BYTES, unless it carries `quality-ok: skill-length — <reason>`.
//   - common process-safety restatements outside the canonical ownership section, or a missing policy pointer;
//   - a rubric `[mechanical: …]` tag that does not name a check this repo runs (mechanicalTagErrors).
// Nested skill references are checked too. AGENTS.md's size limit is scripts/check-agents-detail.ts.
//
//   node scripts/check-guidelines.ts [repo-root]

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// quality-ok: magic-number — long enough to be a rule, not a heading or a shared one-liner
export const MIN_PARAGRAPH = 120;
// quality-ok: magic-number — one skill read in full should stay a small share of a small model's window
export const SKILL_MAX_BYTES = 32_000;

const ROOT_TERM = /\bthe root(?:'s)?\b(?!\s+(?:cause|of|dir|directory|folder|checkout|path|commit))|\broot orchestrator\b/i;
const SKILL_PRAGMA = /quality-ok:\s*skill-length\s*—\s*\S/;
const PROCESS_HOME = 'AGENTS.md#session-and-process-ownership';
const PROCESS_POINTERS = new Set(['skills/loop.md', 'skills/pause.md', 'skills/save.md']);
// Common normative restatements; references and executable examples remain valid.
const PROCESS_RULES = [
  /\b(?:never|do not|must not|only)\b[^.!?]*\b(?:kill|pkill|killall|taskkill|terminate|signal|stop|wait)\b[^.!?]*\b(?:name|pattern|pid|pids|process|child|ownership)\b/i,
  /\b(?:wait|stop)\b[^.!?]*\brecorded\b[^.!?]*\b(?:pid|pids|identity|handle)\b/i,
  /\b(?:lanes?|subagents?)\b[^.!?]*\b(?:never|must not|do not)\b[^.!?]*\b(?:push|publish)\b/i,
  /\bonly (?:the )?orchestrator\b[^.!?]*\bpush(?:es)?\b/i,
  /\b(?:never|do not|must not)\b[^.!?]*\bforce[- ]push\b/i,
];

function processCopies(path: string, text: string): string[] {
  let canonical = false;
  const body = text.replace(/```[\s\S]*?```/g, '').split('\n').filter(line => {
    if (/^## /.test(line)) canonical = path === 'AGENTS.md' && line === '## Session and process ownership';
    return !canonical;
  }).join('\n');
  return body.split(/\n\s*\n/).map(p => p.replace(/`/g, '').replace(/\s+/g, ' '))
    .filter(p => PROCESS_RULES.some(rule => rule.test(p)));
}

function processErrors(path: string, text: string): string[] {
  const errors = processCopies(path, text).map(copy =>
    `${path}: process-safety rule outside ${PROCESS_HOME}; link to it instead: "${copy.slice(0, 80)}…"`);
  if (PROCESS_POINTERS.has(path) && !text.includes(PROCESS_HOME))
    errors.push(`${path} needs a process-safety pointer: link to ${PROCESS_HOME} rather than restating its rules`);
  return errors;
}

function paragraphs(text: string): string[] {
  return text.replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/)
    .map(p => p.replace(/\s+/g, ' ').trim()).filter(p => p.length >= MIN_PARAGRAPH && !p.includes('quality-override:'));
}

export function check(files: Map<string, string>, skillMax = SKILL_MAX_BYTES): string[] {
  const errors: string[] = [];
  const homes = new Map<string, string[]>();
  for (const [path, text] of files) {
    errors.push(...processErrors(path, text));
    for (const p of paragraphs(text)) homes.set(p, [...(homes.get(p) ?? []), path]);
    text.split('\n').forEach((line, i) => {
      if (ROOT_TERM.test(line)) errors.push(`${path}:${i + 1} says "the root"; the canonical term is "the orchestrator"`);
    });
    const bytes = Buffer.byteLength(text, 'utf8');
    if (path.startsWith('skills/') && bytes > skillMax && !SKILL_PRAGMA.test(text))
      errors.push(`${path} is ${bytes} bytes, over the ${skillMax}-byte skill budget; cut repetition, move detail to a referenced doc, or turn a mechanical rule into a check and delete its prose`);
  }
  for (const [p, paths] of homes)
    if (paths.length > 1) errors.push(`paragraph duplicated in ${paths.join(', ')}; keep one home and link to it: "${p.slice(0, 80)}…"`);
  return errors;
}

const MECHANICAL_TAG = /\[mechanical: ([^\]]*)\]/g;
const ESLINT_CONFIG = 'eslint.config.mjs';
export const RUBRIC = 'lib/code-quality-rubric.md';

/**
 * A rule tagged mechanical must name its enforcer, or a model still judges it while the tag claims otherwise:
 * `eslint <rule>` (enabled as an error in eslint.config.mjs) or `<script path> <token>` (the script exists and
 * contains the token). `read` returns a repo file's text, or null when it is missing.
 */
function enforcerMissing(tag: string, read: (path: string) => string | null): string | null {
  const [enforcer, token] = tag.trim().split(/\s+/);
  if (!token) return `no enforcer token after "${enforcer}"`;
  if (enforcer !== 'eslint') return (read(enforcer) ?? '').includes(token) ? null : `${enforcer} is missing or never mentions "${token}"`;
  const enabled = new RegExp(`['"]?${token}['"]?:\\s*\\[\\s*'error'`).test(read(ESLINT_CONFIG) ?? '');
  return enabled ? null : `ESLint rule ${token} is not enabled as an error in ${ESLINT_CONFIG}`;
}

export function mechanicalTagErrors(rubric: string, read: (path: string) => string | null): string[] {
  return [...rubric.matchAll(MECHANICAL_TAG)].flatMap(([, tag]) => {
    const problem = enforcerMissing(tag, read);
    return problem ? [`${RUBRIC}: [mechanical: ${tag}] — ${problem}; name a check this repo runs, as "eslint <rule>" or ` +
      `"<script path> <token>", or drop the tag so review owns the rule`] : [];
  });
}

export function guidelineFiles(root: string): Map<string, string> {
  const skillFiles = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? skillFiles(`${dir}/${entry.name}`)
      : entry.name.endsWith('.md') ? [`${dir}/${entry.name}`] : []);
  const paths = ['AGENTS.md', 'docs/agents-detail.md', ...skillFiles('skills').sort()];
  return new Map(paths.map(p => [p, readFileSync(join(root, p), 'utf8')]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = guidelineFiles(process.argv[2] ?? process.cwd());
  const root = process.argv[2] ?? process.cwd();
  const read = (p: string) => existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null;
  const rubric = read(RUBRIC);
  const errors = [...check(files), ...(rubric ? mechanicalTagErrors(rubric, read) : [])];
  for (const e of errors) console.error(`check-guidelines: ${e}`);
  if (errors.length) process.exit(1);
  console.log(`check-guidelines: OK (${files.size} files)`);
}
