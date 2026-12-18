/**
 * Whether a manifest-deleted document's bytes are still in the working copy under another name — asked
 * before `vkb sync` destroys what the deleted document left. In `whitelist` mode a renamed document
 * whose only `data` label is exact resolves to `ignored`, so `py/sync.py` classifies a deletion of a
 * document that never left. A survivor is:
 *
 * - at another (NFC-compared) name, never the deleted path itself;
 * - not explicitly ignored — only the mode default's verdict counts, since an `ignored` label is the
 *   owner's decision and a survivor under one could never be released;
 * - at a path no written card reads. Liveness is deliberately not the release test: `vkb card move`
 *   needs the old card through the sync that admits the new path;
 * - matched by SHA-256, with the recorded size as pre-filter; a record without a size is not guarded.
 */
import { statSync } from 'fs';
import { join }     from 'path';

import { DOCS }          from '../platform/Paths';
import type { Manifest } from './Manifest';
import {
  normalizedLabelIndex,
  partitionDocumentsByLabel,
  resolveLabelFromIndex,
  type SourceLabels
} from './SourceLabels';
import { LabelKeyUtil } from './util/LabelKeyUtil';

/** One deleted document whose content this run found somewhere else in the working copy. */
export interface SurvivingDeletedContent {
  /** The deleted document, spelled exactly as the caller named it. */
  deletedDocumentPath:   string;
  /** Where the same bytes are now, as a corpus-relative POSIX path. */
  survivingDocumentPath: string;
}

/** A deletion about to be swept, with what the manifest recorded about the content it held. */
interface DeletionToGuard {
  documentPath: string;
  sha256:       string;
  /** The recorded size, which is the pre-filter. A record without one is not a deletion this guards. */
  size:         number;
}

/** The walk of the working copy: `partitionDocumentsByLabel`'s shape, so the real one fits. */
export type DocumentWalk = (sourceLabels: SourceLabels, documentsRoot: string) => Promise<{ ignoredPaths: string[]; allowedPaths: string[] }>;

export interface DeletedContentQuestion {
  manifest:                   Manifest;
  /** Each survivor comes back under the spelling it was asked about. */
  deletedDocumentPaths:       readonly string[];
  /** Composed paths named by a card that is not an unfilled scaffold. */
  documentsACardAlreadyReads: ReadonlySet<string>;
  sourceLabels:               SourceLabels;
  documentsRoot?:             string;
  /** Injectable so a test can count the reads: the guarantee is that nothing is read when nothing is guarded. */
  walkDocuments?:             DocumentWalk;
}

/**
 * Where each named deleted document's content still is. Nothing at all is read when there is nothing
 * to guard, which every steady-state sync depends on. Otherwise the working copy is walked once, each
 * document `stat`ed, and only same-size documents hashed.
 */
export async function deletedContentStillInTheWorkingCopy(question: DeletedContentQuestion): Promise<SurvivingDeletedContent[]> {
  const {
    manifest, deletedDocumentPaths, documentsACardAlreadyReads, sourceLabels, documentsRoot = DOCS,
    walkDocuments = partitionDocumentsByLabel,
  } = question;
  if (!deletedDocumentPaths.length) return [];
  const deletions = deletionsToGuard(manifest, deletedDocumentPaths);
  if (!deletions.length) return [];

  const deletionsBySize = new Map<number, DeletionToGuard[]>();
  for (const deletion of deletions) deletionsBySize.set(deletion.size, [...(deletionsBySize.get(deletion.size) ?? []), deletion]);

  const deletedNames = new Set(deletions.map((deletion) => deletion.documentPath.normalize('NFC')));
  const { ignoredPaths, allowedPaths } = await walkDocuments(sourceLabels, documentsRoot);
  // One prepared index rather than `resolveSourceLabel` per path, which would rebuild it per document.
  const labelIndex = normalizedLabelIndex(sourceLabels);
  const ignoredByTheModeDefaultAlone = ignoredPaths.filter(
    (ignoredPath) => resolveLabelFromIndex(labelIndex, sourceLabels.mode, ignoredPath).route === 'default',
  );
  const survivorByDeletedPath = new Map<string, string>();
  for (const walkedPath of [...ignoredByTheModeDefaultAlone, ...allowedPaths].sort(LabelKeyUtil.compareByCodePoint)) {
    if (survivorByDeletedPath.size === deletions.length) break;
    const walkedName = walkedPath.normalize('NFC');
    if (deletedNames.has(walkedName) || documentsACardAlreadyReads.has(walkedName)) continue;
    const unanswered = (deletionsBySize.get(sizeOnDisk(documentsRoot, walkedPath) ?? -1) ?? []).filter(
      (deletion) => !survivorByDeletedPath.has(deletion.documentPath),
    );
    if (!unanswered.length) continue;
    const digest = await digestOfDocument(documentsRoot, walkedPath);
    if (digest === null) continue;
    for (const deletion of unanswered) if (deletion.sha256 === digest) survivorByDeletedPath.set(deletion.documentPath, walkedPath);
  }
  return [...survivorByDeletedPath.entries()]
    .map(([deletedDocumentPath, survivingDocumentPath]) => ({ deletedDocumentPath, survivingDocumentPath }))
    .sort((left, right) => LabelKeyUtil.compareByCodePoint(left.deletedDocumentPath, right.deletedDocumentPath));
}

/**
 * Drops names with no deleted record and records without a size. Looked up by exact spelling
 * (py/sync.py's key) and then composed (what `deletedDocumentsOf` hands over).
 */
function deletionsToGuard(manifest: Manifest, deletedDocumentPaths: readonly string[]): DeletionToGuard[] {
  const deletedRecordByName = new Map<string, { sha256?: string; size?: number }>();
  for (const [relativePath, record] of Object.entries(manifest.files)) {
    if (record.status !== 'deleted') continue;
    deletedRecordByName.set(relativePath, record);
    const composedName = relativePath.normalize('NFC');
    if (!deletedRecordByName.has(composedName)) deletedRecordByName.set(composedName, record);
  }
  const deletions: DeletionToGuard[] = [];
  for (const documentPath of deletedDocumentPaths) {
    const record = deletedRecordByName.get(documentPath) ?? deletedRecordByName.get(documentPath.normalize('NFC'));
    if (!record?.sha256 || typeof record.size !== 'number') continue;
    deletions.push({ documentPath, sha256: record.sha256, size: record.size });
  }
  return deletions;
}

function sizeOnDisk(documentsRoot: string, relativeDocumentPath: string): number | null {
  try {
    return statSync(join(documentsRoot, relativeDocumentPath)).size;
  } catch {
    return null;
  }
}

/**
 * Null when unreadable, which the caller reads as "not a survivor" — no evidence of a misclassified
 * deletion. Reachable when a decomposed on-disk name is opened by its composed spelling.
 */
async function digestOfDocument(documentsRoot: string, relativeDocumentPath: string): Promise<string | null> {
  try {
    const hasher = new Bun.CryptoHasher('sha256');
    for await (const chunk of Bun.file(join(documentsRoot, relativeDocumentPath)).stream()) hasher.update(chunk);
    return hasher.digest('hex');
  } catch {
    return null;
  }
}
