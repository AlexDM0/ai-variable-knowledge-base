/**
 * An absolute specifier for a module of the checkout under test, relative to `lib/`. Probe scripts
 * run from a temporary directory and import real modules through a constructed string:
 *
 * ```ts
 * `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`
 * ```
 *
 * `tsc` sees only a string there, and a stale path behind `describe.skipIf` surfaces as a skip rather
 * than a failure, so every such path goes through this one greppable function. The argument carries
 * the feature folder: `libraryModulePath('knowledge/search/Bm25.ts')`.
 *
 * `grep -a 'libraryModulePath('` finds one hundred and eighteen call sites —
 * one hundred and eighteen of them, across forty-four files — after subtracting the four occurrences
 * in this module and five prose mentions in CLAUDE.md files. `lib/tooling/dev/LibraryModule.spec.ts`
 * checks those numbers.
 */
import { join }                from 'path';
import { LIB_ROOT, TOOL_ROOT } from '../../platform/ToolRoot';

export function libraryModulePath(libraryRelativePath: string): string {
  return join(LIB_ROOT, libraryRelativePath);
}

/** The same, for a module of the command surface. The argument is a path relative to `cli/`. */
export function commandModulePath(commandRelativePath: string): string {
  return join(TOOL_ROOT, 'cli', commandRelativePath);
}
