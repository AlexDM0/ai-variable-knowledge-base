/**
 * Every TypeScript source file under a directory — the one walk the whole-tree guards share, so no
 * guard carries a private scan. Covers `.ts` and `.tsx`; `.d.ts` and `.spec.ts` are the callers' to
 * exclude. Symlinks are never descended (a symlinked `.venv` or `skill/` is not the source under
 * test, and a loop would not terminate); known limit: a source directory that is itself a symlink is
 * not scanned. Nothing is filtered by `.gitignore`.
 */
import { readdirSync } from 'fs';
import { join }        from 'path';

export interface TypeScriptSourceFileWalkOptions {
  /** Bare entry names skipped at every depth, checked before the entry's type, so a file of that name is skipped too. */
  readonly excludedEntryNames?: ReadonlySet<string>;
}

const TYPESCRIPT_EXTENSIONS = ['.ts', '.tsx'];

/**
 * UTF-16 code-unit order, never `localeCompare`, whose host-dependent collation would make a guard's
 * failure list differ between machines.
 */
function byCodeUnitOrder(first: string, second: string): number {
  if (first < second) return -1;
  return first > second ? 1 : 0;
}

/**
 * Absolute paths of every `.ts` and `.tsx` file under `directory`, sorted by name at each level with
 * directories expanded in place (depth-first), so the result is stable across machines.
 */
export function typeScriptSourceFilesUnder(
  directory: string,
  options: TypeScriptSourceFileWalkOptions = {},
): string[] {
  const excludedEntryNames = options.excludedEntryNames ?? new Set<string>();
  const found: string[] = [];
  const entries = readdirSync(directory, { withFileTypes: true })
    .sort((first, second) => byCodeUnitOrder(first.name, second.name));
  for (const entry of entries) {
    if (excludedEntryNames.has(entry.name)) continue;
    const entryPath = join(directory, entry.name);
    // False for a symlink, which keeps the walk inside the source tree.
    if (entry.isDirectory()) {
      found.push(...typeScriptSourceFilesUnder(entryPath, options));
      continue;
    }
    if (TYPESCRIPT_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) found.push(entryPath);
  }
  return found;
}
