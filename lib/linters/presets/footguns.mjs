// Opt-in ESLint preset: ban APIs that need nuance to use well in product code.
//
// Agents reliably misuse APIs whose correct use depends on judgment: effects that should be derived state or an
// event handler, and imperative timers that race with rendering and teardown. This preset bans them everywhere
// except the folders you list in `allow` (framework internals, a scheduler module), so product code reaches for
// the approved wrapper instead. Each message names that alternative.
//
// Usage: add footguns({ allow: ['src/framework/**'] }) as the last entry of your flat config array.
//
// It uses no-restricted-imports/-globals/-properties, not no-restricted-syntax, so it never overrides the
// destructuring-wall rule the templates set.

const EFFECT = 'useEffect needs judgment agents get wrong. Derive the value during render, handle it in the event ' +
  'that causes it, or use the data/subscription hook from the allowed framework folder.';
const TIMER = 'Imperative timers race with rendering and teardown. Use the scheduling or animation helper from the ' +
  'allowed framework folder, which owns cancellation.';
const TIMERS = ['setTimeout', 'setInterval', 'requestAnimationFrame'];

export function footguns({ allow = [] } = {}) {
  return {
    files: ['**/*.{js,mjs,cjs,jsx,ts,tsx}'],
    ignores: allow,
    rules: {
      'no-restricted-imports': ['error', { paths: [{ name: 'react', importNames: ['useEffect', 'useLayoutEffect'], message: EFFECT }] }],
      'no-restricted-globals': ['error', ...TIMERS.map(name => ({ name, message: TIMER }))],
      'no-restricted-properties': ['error',
        ...['React', 'react'].flatMap(object => ['useEffect', 'useLayoutEffect'].map(property => ({ object, property, message: EFFECT }))),
        ...['window', 'globalThis'].flatMap(object => TIMERS.map(property => ({ object, property, message: TIMER }))),
      ],
    },
  };
}
