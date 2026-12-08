// scaffold-linter: js
import js from '@eslint/js';
import globals from 'globals';

const MAX_FILE_LINES = 500;
const MAX_COMPLEXITY = 10;
const MAX_PARAMS = 4;
const MAX_DESTRUCTURED = 8;

// Plain JS/ESM linting — no TypeScript parser. Use the `ts` variant
// (lint-ts.yml + typescript-eslint) for repos with .ts/.tsx sources.
export default [
  {
    ignores: [
      // scaffold-vendored tooling synced into consumer repos — and crucially
      // lib/linters/**, whose template configs would otherwise be discovered as
      // a second eslint root. Drop tools/** if you keep your own code there.
      'lib/linters/**',
      'tools/**',
      // Untracked local tooling (the security scanners' venv and ESLint stack).
      '.tooling/**',
      // Subagent worktrees (Claude Code isolation: worktree) are other checkouts of this repo.
      '.claude/worktrees/**',
      '**/*.scaffold-new',
      // Test fixtures and untrusted sample repos carry deliberate violations
      // (secrets, injection strings); they are data, not source. The mechanical
      // check's equivalent is a `.quality-ignore` line.
      '**/fixtures/**',
      // Common build output — safe defaults; adjust per repo in the tune step.
      'dist/**',
      'build/**',
      'coverage/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    // Node + browser globals so console/process/window aren't flagged no-undef.
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      // Honor the `_`-prefix convention for intentionally-unused args/vars/catch
      // bindings (e.g. `_ctx`, or `catch (_e)`).
      'no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      // Strict starter defaults: quality violations block from the first commit.
      'max-lines': ['error', { max: MAX_FILE_LINES }],
      'max-params': ['error', MAX_PARAMS],
      complexity: ['error', MAX_COMPLEXITY],
      // Rubric "no destructuring walls": a call site that unpacks more than MAX_DESTRUCTURED names from a call
      // (unpacking an options parameter with defaults is the recommended pattern, so it is not matched).
      'no-restricted-syntax': ['error', {
        selector: `VariableDeclarator[init.type=/^(CallExpression|AwaitExpression)$/] > ObjectPattern.id[properties.length>${MAX_DESTRUCTURED}]`,
        message: `More than ${MAX_DESTRUCTURED} names destructured at once: group them into an object the caller passes along, or split the hook or function that returns them.`,
      }],
      'no-magic-numbers': [
        'error',
        { ignore: [0, 1], ignoreArrayIndexes: true },
      ],
    },
  },
  {
    // Tests: a literal like `200` in a status assertion or a fixture value is
    // the spec itself, not a hidden constant — naming it adds indirection
    // without insight. Disable no-magic-numbers for test files only.
    files: [
      '**/*.{test,spec}.{js,mjs,cjs,jsx,ts,tsx,mts,cts}',
      '**/{test,tests,__tests__}/**',
    ],
    rules: { 'no-magic-numbers': 'off' },
  },
];
