/** The `--ignored-paths` arguments that tell `py/sync.py` and `py/extract.py` what to leave alone. */
import { randomUUID }                                                from 'crypto';
import { unlinkSync }                                                from 'fs';
import { tmpdir }                                                    from 'os';
import { join }                                                      from 'path';
import { LABELS_FILE, ignoredDocumentPathsUnder, type SourceLabels } from '../corpus/SourceLabels';

/**
 * The scripts resolve nothing about labels themselves; they are handed the finished list, in a file
 * because a command line cannot hold thousands of paths. MUST be called after the mirror has run, or
 * a document newly arrived inside an ignored folder is missing from the list and gets extracted.
 * `additionalIgnoredPaths` covers a dry run, which copies nothing for the walk to see.
 */
export async function ignoredPathsArgumentsFor(
  sourceLabels: SourceLabels,
  additionalIgnoredPaths: string[] = [],
): Promise<{ arguments: string[]; cleanUp: () => void }> {
  const noArguments = { arguments: [] as string[], cleanUp: () => {} };
  if (!(await Bun.file(LABELS_FILE).exists())) return noArguments;
  const ignoredPaths = [...new Set([...(await ignoredDocumentPathsUnder(sourceLabels)), ...additionalIgnoredPaths])].sort();
  if (!ignoredPaths.length) return noArguments;
  const listFile = join(tmpdir(), `vkb-ignored-${randomUUID()}.txt`);
  await Bun.write(listFile, ignoredPaths.join('\n') + '\n');
  const removeListFile = () => {
    try {
      unlinkSync(listFile);
    } catch {
      // A leftover temp file is harmless; failing the sync over it is not.
    }
  };
  // Also registered on exit: the list names every ignored document, and a failed sync must not leave it behind.
  process.once('exit', removeListFile);
  return {
    arguments: ['--ignored-paths', listFile],
    cleanUp:   () => {
      process.removeListener('exit', removeListFile);
      removeListFile();
    },
  };
}
