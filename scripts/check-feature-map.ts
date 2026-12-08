#!/usr/bin/env node
// check-feature-map.ts — keep qa/features.md, the user-facing feature map, usable by agents.
//
// /qa keeps one row per user-facing feature (feature, entry point, probe, expected) so agents share the owner's
// vocabulary and replay saved probes before exploring. This fails when the table is malformed, a row is
// missing a cell, a feature name repeats, or a probe cell names a script under qa/probes/ that does not exist.
// No map yet passes: /qa creates it on its first run.
//
//   node scripts/check-feature-map.ts [path]   (default qa/features.md)

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HEADER = ['Feature', 'Entry point', 'Probe', 'Expected'];
const PROBE_SCRIPT = /qa\/probes\/[\w./-]+/g;

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());

/** Errors for a feature map; `exists` resolves a repo-relative path. */
export function checkMap(text: string, exists: (path: string) => boolean): string[] {
  const rows = text.split('\n').filter(l => l.trim().startsWith('|'));
  if (!rows.length || cells(rows[0]).join('|') !== HEADER.join('|'))
    return [`the first table must have the header | ${HEADER.join(' | ')} |`];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const row of rows.slice(2)) {
    const [feature, ...rest] = cells(row);
    if (rest.length !== HEADER.length - 1 || [feature, ...rest].some(c => !c)) {
      errors.push(`row "${row.trim()}" needs all ${HEADER.length} cells filled`);
      continue;
    }
    if (seen.has(feature.toLowerCase())) errors.push(`feature "${feature}" is listed twice; keep one row per feature`);
    seen.add(feature.toLowerCase());
    for (const script of rest[1].match(PROBE_SCRIPT) ?? [])
      if (!exists(script)) errors.push(`feature "${feature}" points at ${script}, which does not exist; save the probe there or fix the cell`);
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2] ?? 'qa/features.md';
  if (!existsSync(path)) {
    console.log(`check-feature-map: OK (no ${path} yet)`);
    process.exit(0);
  }
  const root = join(dirname(path), '..');
  const errors = checkMap(readFileSync(path, 'utf8'), p => existsSync(join(root, p)));
  for (const e of errors) console.error(`check-feature-map: ${path}: ${e}`);
  if (errors.length) process.exit(1);
  console.log(`check-feature-map: OK (${path})`);
}
