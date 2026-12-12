#!/usr/bin/env node
// Expand globs to literal paths and print one `rm -rf '<path>' ...` line, so the delete an
// agent runs names literal paths only. Harnesses that prompt for `rm` built from shell
// variables (Claude Code does, even with permissions skipped) then never stop for it.
// Usage: node scripts/expand-rm.ts --root '<dir or glob>' [--root ...] '<glob>' [...]
// Refuses (exit 1, prints nothing to stdout): no roots, a glob with no match, or any match
// that is not strictly below a root.
import { globSync } from 'node:fs';
import path from 'node:path';

const slash = (p: string): string => p.replaceAll('\\', '/');
// Git Bash style /c/x → C:/x on Windows, so globs written for either shell resolve.
const native = (p: string): string =>
  process.platform === 'win32' ? p.replace(/^\/([a-z])\//i, (_, d: string) => `${d.toUpperCase()}:/`) : p;
const abs = (p: string): string => slash(path.resolve(native(p)));
const expand = (g: string): string[] => globSync(slash(native(g))).map(abs);
const key = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);

export function expandRm(globs: string[], roots: string[]): string[] {
  if (!roots.length) throw new Error('give at least one --root');
  if (!globs.length) throw new Error('give at least one glob');
  const rootDirs = roots.flatMap((r) => (/[*?[{]/.test(r) ? expand(r) : [abs(r)])).map((r) => key(r.replace(/\/$/, '')));
  const hits = new Set<string>();
  for (const g of globs) {
    const found = expand(g);
    if (!found.length) throw new Error(`no match for ${g}`);
    for (const p of found) {
      if (!rootDirs.some((r) => key(p).startsWith(`${r}/`))) throw new Error(`refusing ${p}: not strictly below a --root`);
      hits.add(p);
    }
  }
  return [...hits];
}

const quote = (p: string): string => `'${p.replaceAll("'", `'\\''`)}'`;
// Print Git Bash paths on Windows (agents run the line in a POSIX shell).
const shellPath = (p: string): string =>
  process.platform === 'win32' ? p.replace(/^([A-Z]):\//i, (_, d: string) => `/${d.toLowerCase()}/`) : p;

export function rmLine(paths: string[]): string {
  return `rm -rf ${paths.map((p) => quote(shellPath(p))).join(' ')}`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const roots: string[] = [];
  const globs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root') roots.push(args[++i] ?? '');
    else globs.push(args[i]);
  }
  try {
    console.log(rmLine(expandRm(globs, roots.filter(Boolean))));
  } catch (error) {
    console.error(`expand-rm: ${(error as Error).message}`);
    process.exit(1);
  }
}
