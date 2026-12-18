/** Reaching a source and putting it into the working copy. Each switch on `kind` must handle every kind. */
import {
  closeSync,
  fstatSync,
  openSync,
  readdirSync,
  type Dirent
} from 'fs';
import { join, resolve }                                      from 'path';
import { mountDirectoryOf }                                   from '../platform/CorpusConfig';
import { DOCS }                                               from '../platform/Paths';
import { couldBeIndexedAsDocument, mirror, type MirrorStats } from './Mirror';
import { mirrorOrgchartFile, orgchartCopyDirectoryOf }        from './Orgchart';
import type { SourceEntry }                                   from './Source';

/** A source's paths as the rest of the corpus spells them: prefixed with its mount. */
export function withMountPrefix(mount: string, paths: string[]): string[] {
  return mount ? paths.map((path) => `${mount}/${path}`) : paths;
}

/**
 * Where a source's copy lives. An org chart never goes into the working copy: `py/sync.py` would
 * scan it as a document.
 */
export function mountDirectoryFor(source: SourceEntry): string {
  switch (source.kind) {
    case 'folder':
      return mountDirectoryOf(source.mount, DOCS);
    case 'orgchart':
      return orgchartCopyDirectoryOf(source.mount);
    default: {
      const unhandled: never = source;
      throw new Error(`unsupported source kind: ${(unhandled as { kind: string }).kind}`);
    }
  }
}

/**
 * Populate one source's copy at `mountDirectory`, which must be `mountDirectoryFor(source)`. For an
 * org chart the returned paths are not documents, so callers fold them into the change set only for
 * a folder source.
 */
export async function mirrorSource(source: SourceEntry, mountDirectory: string, options: { dryRun: boolean }): Promise<MirrorStats> {
  switch (source.kind) {
    case 'folder':
      return await mirror(source.path, mountDirectory, { dryRun: options.dryRun });
    case 'orgchart': {
      if (resolve(mountDirectory) !== resolve(orgchartCopyDirectoryOf(source.mount))) {
        throw new Error(`the org chart at mount "${source.mount}" is copied into mountDirectoryFor(source), never into ${mountDirectory}`);
      }
      return await mirrorOrgchartFile(source.path, mountDirectory, options);
    }
    default: {
      const unhandled: never = source;
      throw new Error(`unsupported source kind: ${(unhandled as { kind: string }).kind}`);
    }
  }
}

/**
 * Uses `couldBeIndexedAsDocument` so a leftover like `~$report.docx` cannot make an emptied mount
 * read as populated and disable the empty-mount guard.
 */
export function holdsIndexableDocument(directory: string): boolean {
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!couldBeIndexedAsDocument(entry.name)) continue;
    if (entry.isDirectory() ? holdsIndexableDocument(join(directory, entry.name)) : true) return true;
  }
  return false;
}

/**
 * An unreachable source is skipped, never mirrored. Must fail to compile for a new kind rather than
 * default to false, which would silently skip that source.
 */
export function sourceIsReachable(source: SourceEntry): boolean {
  switch (source.kind) {
    case 'folder':
      // Listable, not merely present: a folder the OS will `stat` but not open is unreachable.
      try {
        readdirSync(source.path);
        return true;
      } catch {
        return false;
      }
    case 'orgchart': {
      let descriptor: number;
      try {
        descriptor = openSync(source.path, 'r');
      } catch {
        return false;
      }
      try {
        return fstatSync(descriptor).isFile();
      } catch {
        return false;
      } finally {
        closeSync(descriptor);
      }
    }
    default: {
      const unhandled: never = source;
      throw new Error(`unsupported source kind: ${(unhandled as { kind: string }).kind}`);
    }
  }
}
