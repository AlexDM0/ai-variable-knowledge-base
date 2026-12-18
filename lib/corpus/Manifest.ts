/** Read-only access to `<kb_dir>/manifest.json`; only py/sync.py writes it. */
import { extractionFolderIdentityOf } from '../platform/ExtractionLayout';
import { MANIFEST }                   from '../platform/Paths';

export interface ManifestRecord {
  path:        string;
  sha256:      string;
  size:        number;
  mtime:       string;
  version:     number;
  status?:     string; // "deleted" once the document disappeared from the source
  deleted_at?: string;
  history?:    { version: number; sha256: string; seen: string; summarized: boolean }[];
}

export interface Manifest {
  files:      Record<string, ManifestRecord>;
  last_sync?: string;
}

/**
 * Every active document's first path segment. A root mount over a corpus organised under these would
 * have the next mirror delete every mount directory the new source lacks.
 */
export function mountsInUseBy(manifest: Manifest): string[] {
  const mounts = new Set<string>();
  for (const record of Object.values(manifest.files)) {
    if (record.status === 'deleted') continue;
    const firstSeparator = record.path.indexOf('/');
    if (firstSeparator > 0) mounts.add(record.path.slice(0, firstSeparator));
  }
  return [...mounts].sort();
}

export async function loadManifest(): Promise<Manifest> {
  return (await Bun.file(MANIFEST)
    .json()
    .catch(() => ({ files: {} }))) as Manifest;
}

/**
 * The record for one corpus-relative path, compared NFC. When a deleted and a live record share a
 * composed name (py/sync.py keys by exact bytes), the live one is the answer.
 */
export function findManifestRecord(manifest: Manifest, relativeDocumentPath: string): ManifestRecord | undefined {
  const normalizedPath = relativeDocumentPath.normalize('NFC');
  const direct = manifest.files[normalizedPath];
  if (direct && direct.status !== 'deleted') return direct;
  const sameName = Object.entries(manifest.files).filter(([key]) => key.normalize('NFC') === normalizedPath).map(([, record]) => record);
  return sameName.find((record) => record.status !== 'deleted') ?? direct ?? sameName[0];
}

/** Every document the source still has, as [corpus-relative path, record], sorted by path. */
export function activeDocuments(manifest: Manifest): [string, ManifestRecord][] {
  return Object.entries(manifest.files)
    .filter(([, record]) => record.status !== 'deleted')
    .sort(([left], [right]) => left.localeCompare(right));
}

/**
 * Documents the source no longer has, keyed by NFC path. A name a live document also has, in either
 * composition, is not deleted.
 */
export function deletedDocumentsOf(manifest: Manifest): Set<string> {
  const liveDocuments = new Set(activeDocuments(manifest).map(([relativePath]) => relativePath.normalize('NFC')));
  return new Set(
    Object.entries(manifest.files)
      .filter(([, record]) => record.status === 'deleted')
      .map(([relativePath]) => relativePath.normalize('NFC'))
      .filter((relativePath) => !liveDocuments.has(relativePath)),
  );
}

/**
 * The deleted records sharing a composed name with a live one, in the manifest's exact spelling:
 * depending on the filesystem their extraction folder is separate or is the live document's, which
 * the caller must ask the filesystem.
 */
export function deletedSpellingsOfLiveDocuments(manifest: Manifest): string[] {
  const liveSpellings = new Set(activeDocuments(manifest).map(([relativePath]) => relativePath));
  const liveDocuments = new Set([...liveSpellings].map((relativePath) => relativePath.normalize('NFC')));
  return Object.entries(manifest.files)
    .filter(([relativePath, record]) => record.status === 'deleted' && !liveSpellings.has(relativePath) && liveDocuments.has(relativePath.normalize('NFC')))
    .map(([relativePath]) => relativePath)
    .sort();
}

/** Current version per NFC path, deleted documents included; a live record wins over a deleted one of the same name. */
export function versionByDocument(manifest: Manifest): Map<string, number> {
  const versions = new Map<string, number>();
  const entries = Object.entries(manifest.files);
  for (const [relativePath, record] of entries) if (record.status === 'deleted') versions.set(relativePath.normalize('NFC'), record.version);
  for (const [relativePath, record] of entries) if (record.status !== 'deleted') versions.set(relativePath.normalize('NFC'), record.version);
  return versions;
}

/** What a walk of the extraction tree may index or list, decided by the manifest and the filesystem together. */
export interface WalkedExtractionScope {
  /** A card resting on a deleted document stays out of the index even when its name maps to a live folder below. */
  deletedDocuments:          Set<string>;
  /** A composed name a walk may report, mapped to the live record — as the manifest spells it — whose folder it is. */
  liveDocumentOfFolderNamed: Map<string, string>;
}

/**
 * The rule every walker of `_extracted/` applies. On a case- or composition-folding filesystem a
 * folder's on-disk spelling can be a deleted record's while the directory (same device and inode) is
 * a live document's; such a folder is indexed under the live record.
 */
export function walkedExtractionScopeOf(manifest: Manifest): WalkedExtractionScope {
  const deletedDocuments = deletedDocumentsOf(manifest);
  const liveDocumentOfFolderNamed = new Map<string, string>();
  const deletedFolders = [...deletedDocuments]
    .map((documentPath) => ({ documentPath, identity: extractionFolderIdentityOf(documentPath) }))
    .filter((deletedFolder): deletedFolder is { documentPath: string; identity: string } => deletedFolder.identity !== null);
  if (deletedFolders.length) {
    const liveDocumentByIdentity = new Map<string, string>();
    for (const [livePath] of activeDocuments(manifest)) {
      const identity = extractionFolderIdentityOf(livePath);
      if (identity !== null && !liveDocumentByIdentity.has(identity)) liveDocumentByIdentity.set(identity, livePath);
    }
    for (const { documentPath, identity } of deletedFolders) {
      const livePath = liveDocumentByIdentity.get(identity);
      if (livePath !== undefined) liveDocumentOfFolderNamed.set(documentPath, livePath);
    }
  }
  return { deletedDocuments, liveDocumentOfFolderNamed };
}

/**
 * The path to index a walked folder under, or null to skip it. Composes first, since a folder made
 * from a decomposed path is spelled decomposed on disk.
 */
export function documentPathOfWalkedFolder(scope: WalkedExtractionScope, walkedDocumentPath: string): string | null {
  const walkedName = walkedDocumentPath.normalize('NFC');
  const liveDocumentPath = scope.liveDocumentOfFolderNamed.get(walkedName);
  if (liveDocumentPath !== undefined) return liveDocumentPath;
  return scope.deletedDocuments.has(walkedName) ? null : walkedDocumentPath;
}

/** What `py/sync.py` reports about one document, as far as `documentsNowHoldingAnotherDocument` reads it. */
export interface ClassifiedDocumentEvent {
  type:      string;
  path:      string;
  old_path?: string | undefined;
}

/** A path that now holds a different document from the one it held before this run. */
export interface ReplacedDocumentPath {
  /** The path as the live record spells it now. */
  documentPath: string;
  /** Where the document now at that path came from: the old path of a rename, or null for a new record. */
  arrivedFrom:  string | null;
}

/**
 * Paths whose live document is a different document from the one a card there could describe,
 * which a version comparison cannot see: a rename onto a deleted record's path, or a new record whose
 * name another record had in the other Unicode composition. Only when the bytes differ.
 */
export function documentsNowHoldingAnotherDocument(
  manifestBeforeRun: Manifest,
  manifestAfterRun: Manifest,
  events: readonly ClassifiedDocumentEvent[],
): ReplacedDocumentPath[] {
  const replaced: ReplacedDocumentPath[] = [];
  // A record renamed away this run took its document and card with it, so it occupies no path.
  const renamedAwayThisRun = new Set(events.filter((event) => event.type === 'renamed' && event.old_path).map((event) => event.old_path!));
  for (const event of events) {
    if (event.type !== 'renamed' && event.type !== 'new') continue;
    const landingRecord = manifestAfterRun.files[event.path];
    if (!landingRecord || landingRecord.status === 'deleted') continue;
    const landingName = event.path.normalize('NFC');
    const earlierRecords = Object.entries(manifestBeforeRun.files)
      .filter(([relativePath]) => relativePath.normalize('NFC') === landingName)
      .filter(([relativePath, record]) =>
        event.type === 'renamed'
          ? relativePath !== event.old_path && record.status === 'deleted'
          // The same spelling is py/sync.py's resurrection, handled by the version.
          : relativePath !== event.path && !renamedAwayThisRun.has(relativePath) && isGoneAfterRun(manifestAfterRun, relativePath),
      )
      .map(([, record]) => record);
    if (!earlierRecords.length) continue;
    if (earlierRecords.some((record) => record.sha256 === landingRecord.sha256)) continue;
    replaced.push({ documentPath: event.path, arrivedFrom: event.type === 'renamed' ? (event.old_path ?? null) : null });
  }
  return replaced;
}

/** Whether a path holds no live record once the run is over — deleted, or moved away by a rename. */
function isGoneAfterRun(manifestAfterRun: Manifest, relativePath: string): boolean {
  const record = manifestAfterRun.files[relativePath];
  return !record || record.status === 'deleted';
}
