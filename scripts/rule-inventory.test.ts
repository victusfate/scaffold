import assert from 'node:assert/strict';
import { extract, problems, render } from './rule-inventory.ts';
import type { Mapping } from './rule-inventory.ts';

const text = [
  '# Rules',
  '',
  'Agents must run the tests before claiming done. This sentence is only context? No, it binds too.',
  'A plain sentence with no binding word at all here.',
  '',
  '- **Never force-push** a shared branch;',
  '  merge the remote into yours instead.',
  '',
  '```',
  'never extracted from code fences, even when long enough',
  '```',
  '| Table | never | extracted as rules from rows |',
].join('\n');
const rules = extract('AGENTS.md', text);
assert.deepEqual(rules.map(r => [r.line, r.text]), [
  [3, 'Agents must run the tests before claiming done.'],
  [3, 'This sentence is only context?'],
  [6, '- **Never force-push** a shared branch; merge the remote into yours instead.'],
]);
assert.equal(extract('x.md', text)[0].id, rules[0].id, 'the id depends on the text, not the file');
assert.notEqual(extract('x.md', text.replace('run the tests', 'run all tests'))[0].id, rules[0].id, 'rewording changes the id');

const mapping: Mapping = { baseline: { unclassified: 1 }, rules: { [rules[0].id]: { by: 'scripts/check.ts' }, [rules[1].id]: { by: 'judgment' } } };
const exists = (p: string) => p === 'scripts/check.ts';
assert.deepEqual(problems(rules, mapping, exists), []);
assert.match(render(rules, mapping), /3 binding sentences: \*\*1 enforced by a check\*\*, 1 judgment, 1 unclassified/);

// A new unclassified rule, a vanished check and a stale id each fail with the fix in the message.
assert.match(problems(rules, { ...mapping, baseline: { unclassified: 0 } }, exists)[0], /Map each new rule/);
assert.match(problems(rules, mapping, () => false)[0], /does not exist; point it at the check/);
assert.match(problems(rules, { ...mapping, rules: { ...mapping.rules, deadbeef: { by: 'judgment' } } }, exists)[0], /deadbeef matches no rule/);
console.log('rule-inventory.test: ok');
