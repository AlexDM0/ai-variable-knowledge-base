// Not in `ArgumentParser.ts`: `DOCS` resolves a working directory at module load, and the parser must not.
import { DOCS }              from '../../lib/platform/Paths';
import { resolveInsideRoot } from '../../lib/platform/Platform';

/** Refuse a path that escapes the working copy, since paths derived from it are written and cleaned up. Returns it unchanged. */
export function requireCorpusRelativePath(documentPath: string): string {
  if (resolveInsideRoot(DOCS, documentPath) === null) {
    console.error(`Not a path inside the working copy: ${documentPath}`);
    console.error('  Give a path relative to the working copy, e.g. "Category/Document.pptx".');
    process.exit(1);
  }
  return documentPath;
}
