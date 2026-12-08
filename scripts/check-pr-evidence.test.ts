import assert from 'node:assert/strict';
import { checkEvidence, evidenceSection } from './check-pr-evidence.ts';

const body = (evidence: string) => `## Summary\n- x\n\n## Evidence\n${evidence}\n\n## Test plan\n- [ ] y\n`;
const ui = ['src/ui/**'];

// Artifacts of each kind pass.
for (const artifact of ['![home page](https://example.com/shot.png)', '[QA report](qa/report.md)',
  '| QA-001 | high | browser | Save stays disabled | verified | abc123 |', '```\n$ npm test\n218 passed\n```']) {
  assert.deepEqual(checkEvidence(body(artifact), ['src/ui/a.tsx'], ui), [], artifact);
}

// Missing, empty and placeholder-only sections fail with the fix in the message.
assert.match(checkEvidence('## Summary\n- x\n', [], [])[0], /no "## Evidence" section/);
assert.match(checkEvidence(body(''), [], [])[0], /holds no artifact/);
assert.match(checkEvidence(body('<screenshots, recording, /qa table>'), [], [])[0], /holds no artifact/);
assert.match(checkEvidence(body('<!-- fill me -->\nlooks good'), [], [])[0], /holds no artifact/);

// N/A needs a reason, and is refused when the diff touches a user-facing path.
assert.deepEqual(checkEvidence(body('N/A — internal refactor with no behaviour change'), ['scripts/x.ts'], ui), []);
assert.match(checkEvidence(body('N/A'), ['scripts/x.ts'], ui)[0], /holds no artifact/);
assert.match(checkEvidence(body('N/A — no visible change at all'), ['src/ui/page.tsx'], ui)[0], /user-facing src\/ui\/page\.tsx/);

// The section ends at the next heading, or at the end of the body.
assert.equal(evidenceSection('## Evidence\n[a](b)'), '[a](b)');
assert.equal(evidenceSection(body('[a](b)')), '[a](b)');
console.log('check-pr-evidence.test: ok');
