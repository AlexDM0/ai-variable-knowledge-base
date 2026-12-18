/**
 * The one module that reads `process.env` (per machine and per run; the corpus's own settings are
 * `CORPUS_CONFIG`). Getters rather than a snapshot, so a test can reassign a variable in-process.
 */

export const CONFIG = {
  /** An override rather than a fallback: a wrong value masks a broken checkout walk. */
  get toolRootOverride(): string | undefined {
    return process.env['VKB_TOOL_ROOT'];
  },

  get workRootOverride(): string | undefined {
    return process.env['VKB_WORK_ROOT'];
  },

  /** Where the private per-project config (the source paths) lives; defaults to `~/.vkb`. */
  get privateHomeDirectory(): string | undefined {
    return process.env['VKB_HOME'];
  },

  get officeXmlScriptOverride(): string | undefined {
    return process.env['VKB_OFFICE_XML_SCRIPT'];
  },

  /** Used only to guess which completion script to generate when no shell is named. */
  get loginShell(): string | undefined {
    return process.env['SHELL'];
  },

  /** Turns the embedding suite's skips into failures, since a skip is invisible in a passing run. */
  get embeddingToolRequired(): boolean {
    return process.env['VKB_REQUIRE_EMBEDDING_TOOL'] === '1';
  },

  /** Process-wide "never render" for suites spawning a real `vkb sync`; it only ever adds skipping. */
  get testSkipRendering(): boolean {
    return process.env['VKB_TEST_SKIP_RENDERING'] === '1';
  },
} as const;
