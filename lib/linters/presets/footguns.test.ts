import assert from 'node:assert/strict';
import { ESLint } from 'eslint';
import { footguns } from './footguns.mjs';

const lint = async (code: string, filePath: string) => {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [{ languageOptions: { sourceType: 'module', globals: { window: 'readonly' } } }, footguns({ allow: ['src/framework/**'] })],
  });
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.map(m => m.ruleId);
};

const banned = [
  "import { useEffect } from 'react'; useEffect(() => {});",
  "import React from 'react'; React.useEffect(() => {});",
  'setTimeout(() => {}, 10);',
  'window.requestAnimationFrame(() => {});',
  'globalThis.setInterval(() => {}, 5);',
];
for (const code of banned) {
  assert.equal((await lint(code, 'src/app/page.js')).length, 1, code);
  assert.deepEqual(await lint(code, 'src/framework/scheduler.js'), [], `allowed folder: ${code}`);
}
assert.deepEqual(await lint("import { useState } from 'react'; const t = clearTimeout;", 'src/app/page.js'), []);
console.log('footguns.test: ok');
