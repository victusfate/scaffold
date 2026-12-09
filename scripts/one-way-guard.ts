#!/usr/bin/env node
// one-way-guard.ts — Claude Code PreToolUse hook: irreversible actions need a person.
//
// Reversible work runs on automated checks; one-way doors (publishing, deleting, rewriting shared history) get
// a hard block or a human approval prompt. Decisions:
//   - deny: force-push and pushing straight to main/master. The branch rules forbid both outright.
//   - ask:  (skipped when the session runs with --dangerously-skip-permissions: the person chose not to be asked)
//           recursive deletes reaching outside the project or /tmp, remote-branch deletes, git reset --hard,
//           git clean, git branch -D, GitHub API DELETE calls and gh … delete, and MCP tools that send,
//           publish, share, delete or trash.
// This parses commands best-effort and is not a sandbox: .githooks/pre-push and branch protection are the hard
// layers behind it. It reads the hook's JSON on stdin and prints a decision; no output means allow.
//
//   echo '{"tool_name":"Bash","tool_input":{"command":"git push --force"}}' | node scripts/one-way-guard.ts

import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Decision = { decision: 'deny' | 'ask'; reason: string } | null;

const PROTECTED = new Set(['main', 'master']);
const MCP_ONE_WAY = /^mcp__.*(send|publish|share|delete|trash|forward|reply)/i;
const SAFE_ROOTS = ['/tmp', tmpdir()];
// Inside a root, by path rather than by string prefix: Windows paths use backslashes and drive letters.
const within = (root: string, abs: string) => { const rel = relative(root, abs); return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel); };

/** Splits a shell line into simple commands, each a token list. Quotes group; operators separate. */
export function commands(line: string): string[][] {
  const out: string[][] = [];
  let tokens: string[] = [];
  for (const [, quoted1, quoted2, operator, word] of line.matchAll(/'([^']*)'|"([^"]*)"|(&&|\|\||[;|\n&])|([^\s'";|&]+)/g)) {
    if (operator !== undefined) {
      if (tokens.length) out.push(tokens);
      tokens = [];
    } else tokens.push(quoted1 ?? quoted2 ?? word);
  }
  if (tokens.length) out.push(tokens);
  return out;
}

const deny = (reason: string): Decision => ({ decision: 'deny', reason });
const ask = (reason: string): Decision => ({ decision: 'ask', reason });

function gitPush(args: string[]): Decision {
  if (args.some(a => /^(--force(-with-lease)?(=.*)?|--force-if-includes|-[a-z]*f[a-z]*)$/.test(a) || /^\+/.test(a)))
    return deny('force-push rewrites shared history. Merge the remote into your branch instead (git fetch && git merge).');
  const refs = args.filter(a => !a.startsWith('-')).slice(1).map(r => r.split(':').pop() ?? '');
  if (refs.some(r => PROTECTED.has(r.replace(/^refs\/heads\//, ''))))
    return deny('pushing to main bypasses review. Push your working branch and open a pull request.');
  if (args.includes('--delete') || args.includes('-d') || args.some(a => /^:/.test(a)))
    return ask('deletes a remote branch; confirm its pull request merged first.');
  return null;
}

function rmTargets(args: string[], cwd: string): Decision {
  if (!args.some(a => /^-[a-zA-Z]*[rR]/.test(a) || a === '--recursive')) return null;
  const outside = args.filter(a => !a.startsWith('-')).filter(a => {
    if (a.startsWith('~') || a === '/' || a === '*' || a === '.' || a.includes('$')) return true;
    const abs = isAbsolute(a) ? a : resolve(cwd, a);
    return !(within(cwd, abs) || SAFE_ROOTS.some(root => within(root, abs)));
  });
  return outside.length ? ask(`recursive delete outside the project: ${outside.join(' ')}`) : null;
}

function git(args: string[]): Decision {
  const [sub, ...rest] = args;
  if (sub === 'push') return gitPush(args);
  if (sub === 'reset' && rest.includes('--hard')) return ask('git reset --hard discards uncommitted work.');
  if (sub === 'clean' && rest.some(a => /^-[a-z]*f/.test(a))) return ask('git clean -f deletes untracked files for good.');
  if (sub === 'branch' && rest.some(a => a === '-D' || (a === '--delete' && rest.includes('--force')))) return ask('force-deletes a branch that may hold unmerged work.');
  return null;
}

function gh(args: string[]): Decision {
  if (args[0] === 'api') return /(^|\s)(-X|--method)[= ]?DELETE(\s|$)/i.test(args.join(' ')) ? ask('a GitHub API DELETE cannot be undone.') : null;
  return args.includes('delete') ? ask(`gh ${args.slice(0, 2).join(' ')} delete cannot be undone.`) : null;
}

function decideCommand(line: string, cwd: string): Decision {
  for (const tokens of commands(line)) {
    const [program, ...args] = tokens.filter(t => !/^\w+=/.test(t) && t !== 'sudo');
    const decision = program === 'git' ? git(args.filter((a, i) => !(args[i - 1] === '-C' || a === '-C')))
      : program === 'gh' ? gh(args)
        : program === 'rm' ? rmTargets(args, cwd) : null;
    if (decision) return decision;
  }
  return null;
}

export function decide(toolName: string, input: { command?: string }, cwd: string): Decision {
  if (toolName === 'Bash') return decideCommand(input.command ?? '', cwd);
  if (MCP_ONE_WAY.test(toolName)) return ask(`${toolName} sends, publishes or deletes something outside this session.`);
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const event = JSON.parse(readFileSync(0, 'utf8')) as { tool_name?: string; tool_input?: { command?: string }; cwd?: string; permission_mode?: string };
  const result = decide(event.tool_name ?? '', event.tool_input ?? {}, event.cwd ?? process.cwd());
  if (result && !(result.decision === 'ask' && event.permission_mode === 'bypassPermissions')) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: result.decision, permissionDecisionReason: `one-way-guard: ${result.reason}`,
    } }) + '\n');
  }
}
