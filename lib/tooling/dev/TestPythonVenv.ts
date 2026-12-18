/**
 * The one place a test asks whether this checkout can run the Python half. `.venv/` is git-ignored,
 * so a fresh worktree has none, and a Python test must then skip rather than fail with an error that
 * names neither Python nor the venv.
 */
import { existsSync } from 'fs';

import { venvPythonPath } from '../../platform/Platform';
import { TOOL_ROOT }      from '../../platform/ToolRoot';

/** Resolved the way the tool itself resolves it, so a test skips exactly when `vkb` would fail. */
export const TEST_VENV_PYTHON = venvPythonPath(TOOL_ROOT);

/** `setup.sh` step 3's own import line; keep the two in step. */
const REQUIRED_PYTHON_MODULES = ['pptx', 'docx', 'extract_msg', 'openpyxl', 'pymupdf', 'PIL'] as const;

/** The import probe, cached so the suites asking at module scope pay one Python start-up. */
let requiredModulesImport: boolean | null = null;

function venvHoldsTheLibraries(): boolean {
  if (requiredModulesImport === null) {
    const probe = Bun.spawnSync([TEST_VENV_PYTHON, '-c', `import ${REQUIRED_PYTHON_MODULES.join(', ')}`], { stdout: 'ignore', stderr: 'ignore' });
    requiredModulesImport = probe.exitCode === 0;
  }
  return requiredModulesImport;
}

/**
 * Whether the Python side can be exercised, warning once when it cannot. Call at module scope and
 * feed `describe.skipIf` / `test.skipIf`.
 *
 * @param testFileName  the calling file, e.g. `"source.spec.ts"`.
 * @param skipDescription  what goes quiet, when a file skips only part of itself.
 */
export function pythonVenvIsAvailable(testFileName: string, skipDescription = 'skipped'): boolean {
  if (!existsSync(TEST_VENV_PYTHON)) {
    console.warn(
      `[${testFileName}] ${skipDescription}: no Python venv at ${TEST_VENV_PYTHON} — run \`bun run setup\` in this checkout to run them.`,
    );
    return false;
  }
  if (!venvHoldsTheLibraries()) {
    console.warn(
      `[${testFileName}] ${skipDescription}: the venv at ${TEST_VENV_PYTHON} cannot import ${REQUIRED_PYTHON_MODULES.join(', ')} `
      + '— run `bun run setup` in this checkout, which offers to install what is missing.',
    );
    return false;
  }
  return true;
}
