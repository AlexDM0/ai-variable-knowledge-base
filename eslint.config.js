import base from '@reliquary/eslint-config';

// The shipped workflow script is pinned by literal string matching in lib/ProcessBatchWorkflow.spec.ts,
// so it is not linted or reformatted. `.claude/` holds other sessions' worktrees.
export default [
  ...base,
  { ignores: ['**/*.js', '.venv/**', 'node_modules/**', '.claude/**'] },
  {
    // Test-only helpers may import devDependencies; lib/ImportDirection.spec.ts fails any shipped
    // module that imports `lib/tooling/dev/`.
    files: ['lib/tooling/dev/**/*.ts'],
    rules: { 'import/no-extraneous-dependencies': ['error', { devDependencies: true }] },
  },
];
