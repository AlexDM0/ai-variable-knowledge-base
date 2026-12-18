/** The one walk of the summaries tree: sorted, and skipping dot-entries such as editor backups. */
import { readdir }        from 'fs/promises';
import { join, relative } from 'path';
import { KB, SUMMARIES }  from '../../platform/Paths';
import { toPosixPath }    from '../../platform/Platform';

export const CARD_FILE_EXTENSION = '.json';

/** A directory that cannot be read yields nothing: a corpus with no summaries folder yet is normal. */
export async function* walkCards(directory: string = SUMMARIES): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((first, second) => (first.name < second.name ? -1 : first.name > second.name ? 1 : 0));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) yield* walkCards(entryPath);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(CARD_FILE_EXTENSION)) yield entryPath;
  }
}

/** Card path relative to the KB directory, the spelling every finding uses. */
export function cardPathOf(absoluteCardPath: string): string {
  return toPosixPath(relative(KB, absoluteCardPath));
}
