import { createHash } from 'crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
  utimesSync,
  type Dirent
} from 'fs';
import { join } from 'path';

import { OPERATING_SYSTEM_METADATA_FILE_NAMES } from '../constants/WorkingDirectoryFiles';

export interface MirrorStats {
  changed:      number; // files/dirs created or updated in the copy
  deleted:      number; // files/dirs removed from the copy (gone from source)
  // Relative to the copy root, directories with a trailing "/". A deleted directory is one entry here.
  changedPaths: string[];
  deletedPaths: string[];
  /** Files that could not be read or written this run; the run continues and the copy keeps its last version. */
  problems:     { path: string; reason: string }[];
  dryRun:       boolean;
}

// Never copied, and also protected from deletion on the copy side.
export const EXCLUDED_NAMES = new Set([...OPERATING_SYSTEM_METADATA_FILE_NAMES, '.git', '.vkb', '.venv']);

function isExcluded(name: string): boolean {
  return EXCLUDED_NAMES.has(name) || name.startsWith('~$') || name.startsWith('.~lock.');
}

/** Would the pipeline ever treat a file of this name as a document? Mirrors `py/sync.py`'s skip rules. */
export function couldBeIndexedAsDocument(name: string): boolean {
  return !isExcluded(name) && !name.startsWith('.');
}

/**
 * Decided by content, never by timestamp: a re-export that preserves mtime must still be copied.
 * Differing sizes settle it without a read; otherwise both files are hashed. On a files-on-demand
 * cloud source the read downloads the file, and one that will not come down is reported.
 */
type CopyDecision = 'up-to-date' | 'copy' | 'source-unreadable';

function compareWithSource(sourcePath: string, sourceSize: number, copyPath: string): CopyDecision {
  let copyStats;
  try {
    copyStats = statSync(copyPath);
  } catch {
    return 'copy'; // not there yet — and if the source cannot be read either, the copy says so
  }
  if (copyStats.size !== sourceSize) return 'copy';
  // Unreadable is not evidence of change: the copy stays and the file is reported. The source is
  // checked first so two unreadable files never compare equal as null === null.
  const sourceDigest = digestOf(sourcePath);
  if (sourceDigest === null) return 'source-unreadable';
  return sourceDigest === digestOf(copyPath) ? 'up-to-date' : 'copy';
}

// Chunked, so a very large file does not need its size in heap.
const DIGEST_CHUNK_BYTES = 1 << 16;

function digestOf(filePath: string): string | null {
  let fileDescriptor: number | null = null;
  try {
    fileDescriptor = openSync(filePath, 'r');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(DIGEST_CHUNK_BYTES);
    for (;;) {
      const bytesRead = readSync(fileDescriptor, buffer, 0, DIGEST_CHUNK_BYTES, null);
      if (bytesRead <= 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    if (fileDescriptor !== null) closeSync(fileDescriptor);
  }
}

/** Number of files and directories at and below a path, so the deletion count is honest. */
function countEntries(path: string): number {
  let entries: Dirent[];
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    return 1; // a file, or something unreadable: counts as one entry
  }
  let total = 1;
  for (const entry of entries) total += entry.isDirectory() ? countEntries(join(path, entry.name)) : 1;
  return total;
}

function mirrorDirectory(sourceDirectory: string, copyDirectory: string, relativePrefix: string, stats: MirrorStats, dryRun: boolean): void {
  // An unlistable directory skips the deletion pass too: "could not read" must never empty the copy.
  let entries: Dirent[];
  try {
    entries = readdirSync(sourceDirectory, { withFileTypes: true });
  } catch (error) {
    stats.problems.push({ path: relativePrefix || '(source root)', reason: (error as Error).message });
    return;
  }
  // Symlinks are skipped so the copy stays a self-contained snapshot that cannot point back into the source.
  const sourceEntries = entries.filter((entry) => !isExcluded(entry.name) && !entry.isSymbolicLink());
  const sourceNames = new Set(sourceEntries.map((entry) => entry.name));

  // 1. Delete whatever the source no longer has — the copy is a mirror, not an accumulation.
  const copyEntries = existsSync(copyDirectory) ? readdirSync(copyDirectory, { withFileTypes: true }) : [];
  for (const copyEntry of copyEntries) {
    if (sourceNames.has(copyEntry.name) || isExcluded(copyEntry.name)) continue;
    const copyPath = join(copyDirectory, copyEntry.name);
    stats.deleted += countEntries(copyPath);
    stats.deletedPaths.push(`${relativePrefix}${copyEntry.name}${copyEntry.isDirectory() ? '/' : ''}`);
    if (!dryRun) rmSync(copyPath, { recursive: true, force: true });
  }

  // 2. Create/update everything the source has.
  for (const sourceEntry of sourceEntries) {
    const sourcePath = join(sourceDirectory, sourceEntry.name);
    const copyPath = join(copyDirectory, sourceEntry.name);
    if (sourceEntry.isDirectory()) {
      if (!existsSync(copyPath)) {
        stats.changed++;
        stats.changedPaths.push(`${relativePrefix}${sourceEntry.name}/`);
        if (!dryRun) mkdirSync(copyPath, { recursive: true });
      }
      // A dry run must still descend, otherwise it reports only the top level of a new subtree.
      mirrorDirectory(sourcePath, copyPath, `${relativePrefix}${sourceEntry.name}/`, stats, dryRun);
      continue;
    }
    if (!sourceEntry.isFile()) continue; // sockets, devices, fifos: nothing to mirror
    const relativePath = `${relativePrefix}${sourceEntry.name}`;
    const sourceStats = statSync(sourcePath);
    const decision = compareWithSource(sourcePath, sourceStats.size, copyPath);
    if (decision === 'up-to-date') continue;
    if (decision === 'source-unreadable') {
      stats.problems.push({ path: relativePath, reason: 'could not be read from the source this run' });
      continue;
    }
    stats.changed++;
    stats.changedPaths.push(relativePath);
    if (dryRun) continue;
    try {
      mkdirSync(copyDirectory, { recursive: true });
      copyFileSync(sourcePath, copyPath);
      utimesSync(copyPath, sourceStats.atime, sourceStats.mtime);
    } catch (error) {
      // One file that will not copy must not cost the rest their sync.
      stats.changed--;
      stats.changedPaths.pop();
      stats.problems.push({ path: relativePath, reason: (error as Error).message });
    }
  }
}

/**
 * One-way mirror source → copy, deletions included. The source is only ever read. Native rather
 * than rsync/robocopy for identical semantics on every platform.
 */
export async function mirror(source: string, copy: string, options: { dryRun?: boolean } = {}): Promise<MirrorStats> {
  if (!existsSync(source)) throw new Error(`source does not exist: ${source}`);
  const dryRun = Boolean(options.dryRun);
  const stats: MirrorStats = {
    changed: 0, deleted: 0, changedPaths: [], deletedPaths: [], problems: [], dryRun 
  };
  if (!dryRun) mkdirSync(copy, { recursive: true });
  mirrorDirectory(source, copy, '', stats, dryRun);
  return stats;
}
