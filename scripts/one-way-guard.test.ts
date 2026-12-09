import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { commands, decide } from './one-way-guard.ts';

const cwd = '/work/repo';
const verdict = (command: string) => decide('Bash', { command }, cwd)?.decision ?? 'allow';

assert.deepEqual(commands(`git add -A && git commit -m "a; b" | cat`), [['git', 'add', '-A'], ['git', 'commit', '-m', 'a; b'], ['cat']]);

const table: [string, 'allow' | 'ask' | 'deny'][] = [
  // Force-push and pushes to main are refused outright.
  ['git push --force', 'deny'],
  ['git push -f origin feat', 'deny'],
  ['git push --force-with-lease origin feat', 'deny'],
  ['git push origin +feat', 'deny'],
  ['git push origin main', 'deny'],
  ['git push origin HEAD:main', 'deny'],
  ['git push origin HEAD:refs/heads/master', 'deny'],
  ['cd x && git -C sub push --force', 'deny'],
  ['GIT_TRACE=1 git push -f', 'deny'],
  // Ordinary pushes, including the documented branch push, pass.
  ['git push -u origin feat/x', 'allow'],
  ['git push --follow-tags origin feat', 'allow'],
  ['git push', 'allow'],
  ['git push origin maintenance', 'allow'],
  // Remote-branch deletes and local discards need a person.
  ['git push origin --delete old', 'ask'],
  ['git push origin :old', 'ask'],
  ['git reset --hard origin/main', 'ask'],
  ['git reset --soft HEAD~1', 'allow'],
  ['git clean -fdx', 'ask'],
  ['git branch -D old', 'ask'],
  ['git branch -d merged', 'allow'],
  // Recursive deletes inside the project or /tmp pass; anything reaching out asks.
  ['rm -rf dist node_modules/.cache', 'allow'],
  ['rm -rf /tmp/claude-0/s/x/scratch', 'allow'],
  ['rm -f ../notes.txt', 'allow'],
  ['rm --force ../notes.txt', 'allow'],
  ['rm -rf ../other', 'ask'],
  ['rm -rf ~', 'ask'],
  ['rm -rf /', 'ask'],
  ['rm -rf "$HOME/x"', 'ask'],
  ['rm -r .', 'ask'],
  ['sudo rm -rf /etc', 'ask'],
  // GitHub deletes.
  ['gh api -X DELETE repos/o/r/git/refs/heads/x', 'ask'],
  ['gh api --method=DELETE repos/o/r', 'ask'],
  ['gh api repos/o/r/pulls', 'allow'],
  ['gh api -X POST repos/o/r/issues', 'allow'],
  ['gh repo delete o/r', 'ask'],
  ['gh release delete v1', 'ask'],
  // Unrelated commands pass.
  ['npm test && git status', 'allow'],
  ['echo "git push --force"', 'allow'],
];
for (const [command, expected] of table) assert.equal(verdict(command), expected, command);

// MCP tools that send, publish or delete ask; reads pass; other tools pass.
assert.equal(decide('mcp__Gmail__send_message', {}, cwd)?.decision, 'ask');
assert.equal(decide('mcp__claude-artifacts__publish_files', {}, cwd)?.decision, 'ask');
assert.equal(decide('mcp__Google_Drive__trash_file', {}, cwd)?.decision, 'ask');
assert.equal(decide('mcp__Gmail__search_threads', {}, cwd), null);
assert.equal(decide('Read', {}, cwd), null);

// The CLI prints a PreToolUse decision, and nothing when the call is allowed.
const run = (event: object) => execFileSync('node', ['scripts/one-way-guard.ts'], { input: JSON.stringify(event), encoding: 'utf8' });
const out = JSON.parse(run({ tool_name: 'Bash', tool_input: { command: 'git push --force' }, cwd })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
assert.match(out.hookSpecificOutput.permissionDecisionReason, /Merge the remote/);
assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd }), '');
// Skip-permissions mode drops the asks (the person chose not to be prompted) but keeps the hard denies.
const bypass = { cwd, permission_mode: 'bypassPermissions' };
assert.equal(run({ ...bypass, tool_name: 'Bash', tool_input: { command: 'git reset --hard' } }), '');
const decision = (event: object) => (JSON.parse(run(event)) as typeof out).hookSpecificOutput.permissionDecision;
assert.equal(decision({ ...bypass, tool_name: 'Bash', tool_input: { command: 'git push origin main' } }), 'deny');
assert.equal(decision({ cwd, tool_name: 'Bash', tool_input: { command: 'git reset --hard' } }), 'ask');
console.log('one-way-guard.test: ok');
