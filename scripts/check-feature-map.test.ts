import assert from 'node:assert/strict';
import { checkMap } from './check-feature-map.ts';

const exists = (p: string) => p === 'qa/probes/save-draft.mjs';
const map = (...rows: string[]) => ['# Features', '', '| Feature | Entry point | Probe | Expected |', '|---|---|---|---|', ...rows].join('\n');

assert.deepEqual(checkMap(map(
  '| Save a draft | /editor, Save | qa/probes/save-draft.mjs | listed under Drafts after reload |',
  '| Sign out | header menu | click Sign out, reload | login page shows |',
), exists), []);

assert.match(checkMap('| Name | Where |\n|---|---|', exists)[0], /header \| Feature \| Entry point \| Probe \| Expected \|/);
assert.match(checkMap(map('| Export |  | qa/probes/save-draft.mjs | csv downloads |'), exists)[0], /needs all 4 cells/);
assert.match(checkMap(map('| Export | menu | qa/probes/export.mjs | csv downloads |'), exists)[0], /qa\/probes\/export\.mjs, which does not exist/);
assert.match(checkMap(map(
  '| Sign out | menu | click | login |',
  '| sign out | header | click | login |',
), exists)[0], /listed twice/);
console.log('check-feature-map.test: ok');
