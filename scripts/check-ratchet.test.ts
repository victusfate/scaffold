import assert from 'node:assert/strict';
import { compare, countPragmas, countSuppressions, isCounted } from './check-ratchet.ts';

assert.equal(countSuppressions({ 'a.ts': { complexity: { count: 2 }, 'max-params': { count: 1 } }, 'b.ts': { complexity: { count: 3 } } }), 6);
assert.equal(countSuppressions({}), 0);

// Excuse-type pragmas count; magic-number rationale and prose that merely mentions a pragma do not.
const source = [
  '// quality-override: parameter-discipline — internal helper',
  '  # quality-ok: file-length — one cohesive unit',
  '// quality-ok: silent-catch — probing for an optional binary',
  '<!-- quality-ok: skill-length — one workflow -->',
  '// quality-ok: magic-number — seconds in a day',
  '// which honors `quality-ok:` pragmas',
  'const s = "// quality-override: x — y";',
].join('\n');
assert.equal(countPragmas(source), 4);

assert.ok(isCounted('scripts/check-ratchet.ts'));
assert.ok(isCounted('skills/validate.md'));
for (const skipped of ['scripts/check-ratchet.test.ts', 'scripts/test-mechanical-check.sh', 'docs/x/design.md', '.agent/queue/queue.md']) {
  assert.ok(!isCounted(skipped), skipped);
}

const base = { eslintSuppressions: 5, overrides: 2 };
assert.deepEqual(compare(base, base), { errors: [], lowered: null });
// A rise fails and says how to fix it rather than how to silence it.
const rose = compare(base, { eslintSuppressions: 6, overrides: 2 });
assert.equal(rose.errors.length, 1);
assert.match(rose.errors[0], /eslintSuppressions rose from 5 to 6\. Fix the code/);
// A fall reports the lower baseline so it can be committed.
assert.deepEqual(compare(base, { eslintSuppressions: 3, overrides: 2 }).lowered, { eslintSuppressions: 3, overrides: 2 });
// A rise in one count is not hidden by a fall in the other.
assert.equal(compare(base, { eslintSuppressions: 1, overrides: 3 }).errors.length, 1);
