/**
 * Copies a pack's documents into it from the working copy (the bytes `pack.json` versions), named by
 * the position the prompts give them. The folder ignores itself in git, because the raw corpus is
 * kept out of version control.
 */
import { mkdirSync }          from 'fs';
import { basename, join }     from 'path';
import { DOCS }               from '../../platform/Paths';
import { toPosixPath }        from '../../platform/Platform';
import type { DocumentFacts } from './Facts';

export const PACK_SOURCES_DIRECTORY_NAME = 'Sources';

// `*` alone would ignore the .gitignore too and leave the directory untracked, so it re-includes itself.
const SOURCES_GITIGNORE = '# Copies of the corpus documents this pack covers — derived, and kept out of git\n# for the same reason the working copy is.\n*\n!.gitignore\n';

export interface CopiedSource {
  documentPath: string;
  /** Pack-relative path of the copy, e.g. `Sources/03 - Roadmap.pptx`. */
  packPath:     string;
  sizeBytes:    number;
}

export interface PackSourcesResult {
  copied:             CopiedSource[];
  /** Documents whose file the working copy does not hold — named, never silently dropped. */
  missing:            string[];
  totalBytes:         number;
  packPathByDocument: Map<string, string>;
}

export function packSourceFileName(position: number, documentPath: string): string {
  return `${String(position).padStart(2, '0')} - ${basename(toPosixPath(documentPath))}`;
}

/** A document with no working-copy file is reported in `missing` rather than thrown on. */
export async function copyPackSources(facts: DocumentFacts[], packDirectory: string, firstPosition = 1): Promise<PackSourcesResult> {
  const sourcesDirectory = join(packDirectory, PACK_SOURCES_DIRECTORY_NAME);
  mkdirSync(sourcesDirectory, { recursive: true });
  await Bun.write(join(sourcesDirectory, '.gitignore'), SOURCES_GITIGNORE);

  const copied: CopiedSource[] = [];
  const missing: string[] = [];
  const packPathByDocument = new Map<string, string>();
  let totalBytes = 0;

  for (const [index, entry] of facts.entries()) {
    const documentPath = entry.document.path;
    const workingCopy = Bun.file(join(DOCS, documentPath));
    if (!(await workingCopy.exists())) {
      missing.push(documentPath);
      continue;
    }
    const fileName = packSourceFileName(firstPosition + index, documentPath);
    // Copied as a file, never decoded as text: these are Office binaries.
    await Bun.write(join(sourcesDirectory, fileName), workingCopy);
    const packPath = `${PACK_SOURCES_DIRECTORY_NAME}/${fileName}`;
    copied.push({ documentPath, packPath, sizeBytes: workingCopy.size });
    packPathByDocument.set(documentPath.normalize('NFC'), packPath);
    totalBytes += workingCopy.size;
  }

  return {
    copied, missing, totalBytes, packPathByDocument 
  };
}
