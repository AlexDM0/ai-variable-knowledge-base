/**
 * One document, one folder: `_extracted/<relpath>/` (extension kept, so `a.pptx` and `a.pdf` are two
 * folders) holding `text.txt`, `meta.json`, one `previous.v<N>.txt`, `full.txt`, `pictures/` and
 * `pages/`. The only module that knows this layout; `ExtractionLayout.spec.ts` guards that. The
 * Python scripts and the batch workflow spell the same basenames, pinned by a spec.
 */
import {
  lstatSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync
} from 'fs';
import { rm }                             from 'fs/promises';
import { join, relative }                 from 'path';
import { EXTRACTED, KB }                  from './Paths';
import { resolveInsideRoot, toPosixPath } from './Platform';

/** The tree's boundary (prune root, "anything extracted?"). Never join onto it; use the functions below. */
export const EXTRACTION_ROOT = EXTRACTED;

export const EXTRACTION_TEXT_BASENAME = 'text.txt';
export const EXTRACTION_SIDECAR_BASENAME = 'meta.json';
/** The join of the mechanical text and the picture descriptions. */
export const FULL_TEXT_BASENAME = 'full.txt';
export const PICTURES_DIRECTORY_BASENAME = 'pictures';
export const PAGES_DIRECTORY_BASENAME = 'pages';

/**
 * The one archived predecessor. The version is named rather than implied, because a failed
 * extraction can leave a gap and it is not always `current − 1`.
 */
export const PREVIOUS_EXTRACTION_PATTERN = /^previous\.v(\d+)\.txt$/;

export function previousExtractionBasenameFor(version: number): string {
  return `previous.v${version}.txt`;
}

/** Total: where the folder would be for any path, extracted or not. */
export function extractionFolderFor(relativeDocumentPath: string): string {
  return join(EXTRACTED, ...toPosixPath(relativeDocumentPath).split('/'));
}

/** Null when the path would leave the extraction tree (checked on the real path too): for deletes and writes. */
export function containedExtractionFolderFor(relativeDocumentPath: string): string | null {
  if (!EXTRACTED) return null;
  return resolveInsideRoot(EXTRACTED, toPosixPath(relativeDocumentPath));
}

/**
 * The folder as spelled on disk, or null when it escapes the tree, is absent, or is not a directory
 * (a symlink included). Resolved segment by segment against each listing, because the folder may be
 * spelled in another Unicode composition than the NFC path asked for, which ext4 and NTFS keep apart.
 */
export function existingExtractionFolderFor(relativeDocumentPath: string, options: ExtractionFolderLookup = {}): string | null {
  // Containment of the given spelling first, so no listing walk starts on `../../etc`.
  if (containedExtractionFolderFor(relativeDocumentPath) === null) return null;
  const segments = toPosixPath(relativeDocumentPath).split('/').filter((segment) => segment.length > 0);
  if (!segments.length) return null;
  let directory = EXTRACTED;
  for (const segment of segments) {
    const spelledOnDisk = entrySpellingOf(directory, segment, options.exactSpelling === true);
    if (spelledOnDisk === null) return null;
    directory = join(directory, spelledOnDisk);
  }
  const contained = resolveInsideRoot(EXTRACTED, relative(EXTRACTED, directory));
  if (contained === null) return null;
  return lstatSync(contained, { throwIfNoEntry: false })?.isDirectory() === true ? contained : null;
}

/**
 * Exact spelling first, then the entry that composes to the same name: a filesystem may hold both
 * spellings as two directories, and composed-first would hit the neighbour. An unreadable parent
 * falls back to a direct `lstat`. `exactSpellingOnly` takes neither fallback.
 */
function entrySpellingOf(directory: string, segment: string, exactSpellingOnly = false): string | null {
  let entryNames: string[];
  try {
    entryNames = readdirSync(directory);
  } catch {
    if (exactSpellingOnly) return null;
    return lstatSync(join(directory, segment), { throwIfNoEntry: false }) ? segment : null;
  }
  if (entryNames.includes(segment)) return segment;
  if (exactSpellingOnly) return null;
  const composedSegment = segment.normalize('NFC');
  return entryNames.find((entryName) => entryName.normalize('NFC') === composedSegment) ?? null;
}

/**
 * The one guarded recursive delete of an extraction folder: contained over the real path, and never
 * through a symlink planted where the folder should be. Returns the removed folder, or null.
 */
export async function removeExtractionFolder(relativeDocumentPath: string, options: ExtractionFolderLookup = {}): Promise<string | null> {
  const folder = existingExtractionFolderFor(relativeDocumentPath, options);
  if (folder === null) return null;
  await rm(folder, { recursive: true, force: true });
  return folder;
}

export interface ExtractionFolderLookup {
  /**
   * Only the exact spelling, segment by segment. For sweeping a deleted record's spelling that a live
   * document shares once composed, where a composed match would delete the live folder.
   */
  exactSpelling?: boolean;
}

/**
 * Device and inode of the folder, or null. Asked of the filesystem because only it knows which names
 * it folds (case, composition). Bigints, because an NTFS file id exceeds 2^53.
 */
export function extractionFolderIdentityOf(relativeDocumentPath: string): string | null {
  const status = statSync(extractionFolderFor(relativeDocumentPath), { bigint: true, throwIfNoEntry: false });
  return status?.isDirectory() ? `${status.dev}:${status.ino}` : null;
}

/**
 * Archives `text.txt` as `previous.v<N>.txt` and drops the sidecar, keeping `pictures/` and `pages/`,
 * for a new document whose folder a case- or composition-folding filesystem shares with a deleted
 * one. Answers whether there was a text to archive.
 */
export function archiveExtractionText(relativeDocumentPath: string, versionItWasCurrentFor: number): boolean {
  const folder = existingExtractionFolderFor(relativeDocumentPath);
  if (folder === null) return false;
  const textFile = join(folder, EXTRACTION_TEXT_BASENAME);
  const hadText = lstatSync(textFile, { throwIfNoEntry: false })?.isFile() === true;
  if (hadText) {
    // One predecessor, never a series.
    for (const entryName of readdirSync(folder)) if (PREVIOUS_EXTRACTION_PATTERN.test(entryName)) unlinkSync(join(folder, entryName));
    renameSync(textFile, join(folder, previousExtractionBasenameFor(versionItWasCurrentFor)));
  }
  const sidecarFile = join(folder, EXTRACTION_SIDECAR_BASENAME);
  if (lstatSync(sidecarFile, { throwIfNoEntry: false })?.isFile() === true) unlinkSync(sidecarFile);
  return hadText;
}

/** Relative to the knowledge-base directory and "/"-separated, as written into cards and workflows. */
export function knowledgeBaseRelativeExtractionFolderFor(relativeDocumentPath: string): string {
  return toPosixPath(relative(KB, extractionFolderFor(relativeDocumentPath)));
}

export interface ExtractionFolderEntry {
  relativeDocumentPath: string;
  folder:               string;
}

/**
 * Every document folder, sorted by document path: a directory holding `text.txt` or `meta.json`
 * (a failed extraction can leave one without the other). Document folders are not descended into.
 * `root` is a parameter so a test can sweep a directory it built.
 */
export function walkExtractionFolders(root: string = EXTRACTED): ExtractionFolderEntry[] {
  const found: ExtractionFolderEntry[] = [];
  if (!root) return found;
  const walk = (directory: string): void => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      // No extraction directory yet, or an unreadable subdirectory: neither aborts the walk.
      return;
    }
    const holdsADocument = entries.some(
      (entry) => entry.isFile() && (entry.name === EXTRACTION_TEXT_BASENAME || entry.name === EXTRACTION_SIDECAR_BASENAME),
    );
    if (holdsADocument) {
      found.push({ relativeDocumentPath: toPosixPath(relative(root, directory)), folder: directory });
      return;
    }
    for (const entry of entries) if (entry.isDirectory()) walk(join(directory, entry.name));
  };
  walk(root);
  return found.sort((first, second) => {
    if (first.relativeDocumentPath < second.relativeDocumentPath) return -1;
    return first.relativeDocumentPath > second.relativeDocumentPath ? 1 : 0;
  });
}
