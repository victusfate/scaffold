import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { review, secondCommand, UNAVAILABLE } from './second-model-review.ts';

// The other family is chosen from the caller's; an override wins.
assert.equal(secondCommand('claude', '')[0], 'codex');
assert.deepEqual(secondCommand('claude', '').slice(-2), ['--ephemeral', '-'], 'codex reads the brief from stdin, read-only');
assert.equal(secondCommand('codex', '')[0], 'claude');
assert.deepEqual(secondCommand('claude', ' fake-reviewer --flag '), ['fake-reviewer', '--flag']);

// Not installed: a distinct status and a plain statement, never an empty "pass".
const missing = review('brief', ['no-such-reviewer-cli-xyz']);
assert.equal(missing.status, UNAVAILABLE);
assert.match(missing.text, /not run: no-such-reviewer-cli-xyz is not installed/);

// A fake CLI receives the brief on stdin and its stdout is the review; a failing CLI is reported as a failure.
const dir = mkdtempSync(join(tmpdir(), 'second-model-'));
try {
  const fake = join(dir, 'fake-reviewer');
  writeFileSync(fake, '#!/bin/sh\nread line\necho "FINDING: $line"\n');
  chmodSync(fake, 0o755);
  assert.deepEqual(review('off-by-one in loop\n', [fake]), { status: 0, text: 'FINDING: off-by-one in loop\n' });
  const broken = join(dir, 'broken-reviewer');
  writeFileSync(broken, '#!/bin/sh\necho "quota exceeded" >&2\nexit 7\n');
  chmodSync(broken, 0o755);
  const failed = review('x', [broken]);
  assert.equal(failed.status, 1);
  assert.match(failed.text, /exit 7\): quota exceeded/);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log('second-model-review.test: ok');
