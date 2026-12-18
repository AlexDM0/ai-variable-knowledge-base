/**
 * `index/pictures.json`: where every picture key is placed and whether anything has described it.
 * A derived cache, never a source of truth — the folders are, and win any disagreement. Rebuilt whole
 * with no fingerprint; only the stages already rewriting the corpus rebuild it, and readers never do.
 */
import { readExtractionSidecar }                                             from '../content/extraction/ExtractionMeta';
import type { PictureKind }                                                  from '../content/extraction/ExtractionMeta';
import { isReadableDescription, listDescriptions, pictureRecordsOf }         from '../content/extraction/PictureStore';
import { documentPathOfWalkedFolder, loadManifest, walkedExtractionScopeOf } from '../corpus/Manifest';
import { writeFileAtomically }                                               from '../platform/AtomicFile';
import { walkExtractionFolders }                                             from '../platform/ExtractionLayout';
import { PICTURE_INDEX_FILE }                                                from '../platform/Paths';

/** A file of any other version is treated as absent: a v1 file's missing `unsound` must not read as sound. */
const PICTURE_INDEX_VERSION = 2;

/**
 * The corpus-wide furniture rule, inherited from the per-document rule in `py/extract.py`. The
 * largest coverage seen anywhere is compared, so a picture that is the whole of one slide is never
 * furniture; unmeasured coverage is unknown, not small.
 */
const CORPUS_WIDE_FURNITURE_DOCUMENTS = 3;
const CORPUS_WIDE_FURNITURE_COVERAGE = 0.06;

export interface PictureIndexEntry {
  /** Document paths, not folders, so the extraction layout is not spelled into the file. */
  folders:             string[];
  documentCount:       number;
  /** The stored blob behind the key, or null for a placement the documents hold no bytes for. */
  bytesSha256:         string | null;
  /** `raster`, `vector`, or both where one key is stated two ways across documents. */
  kinds:               PictureKind[];
  /** The smallest and largest coverage stated anywhere; null when nothing measured any placement. */
  coverage:            { min: number; max: number } | null;
  /** The same bytes recur widely and are small wherever measured. */
  furnitureCorpusWide: boolean;
  described:           boolean;
  /** Any verdict from `vkb picture verify`, sound or not. */
  verified:            boolean;
  /** A checker rejected the description; such a key goes back to a describer. */
  unsound:             boolean;
}

export interface PictureIndex {
  version: number;
  /** In key order so two rebuilds write byte-identical files. */
  entries: Record<string, PictureIndexEntry>;
}

interface PictureIndexBuildResult {
  index:          PictureIndex;
  keyCount:       number;
  documentCount:  number;
  describedCount: number;
  verifiedCount:  number;
}

/**
 * Rebuild from the extraction folder of every document the corpus still has. A description whose key
 * the sidecar no longer names contributes nothing; pruning it is the join's job, not this stage's.
 */
export async function ensurePictureIndex(): Promise<PictureIndexBuildResult> {
  const entries = new Map<string, MutablePictureIndexEntry>();
  // Deleted documents' folders may be held until `vkb new --done`; indexing them would list their
  // pictures as work and block the very checkpoint that releases the hold.
  const extractionScope = walkedExtractionScopeOf(await loadManifest());
  const folders = walkExtractionFolders().flatMap(({ relativeDocumentPath: walkedDocumentPath, folder }) => {
    const relativeDocumentPath = documentPathOfWalkedFolder(extractionScope, walkedDocumentPath);
    return relativeDocumentPath === null ? [] : [{ relativeDocumentPath, folder }];
  });
  for (const { relativeDocumentPath, folder } of folders) {
    const sidecar = await readExtractionSidecar(relativeDocumentPath);
    const records = pictureRecordsOf(sidecar);
    if (!records.length) continue;
    const descriptionsHere = await descriptionsByKey(folder);
    for (const record of records) {
      const entry = entries.get(record.key) ?? emptyEntry();
      if (!entry.folders.includes(relativeDocumentPath)) entry.folders.push(relativeDocumentPath);
      // The first non-null wins: one key is one picture, so disagreeing bytes are an extractor defect.
      if (entry.bytesSha256 === null) entry.bytesSha256 = record.bytesSha256;
      if (!entry.kinds.includes(record.kind)) entry.kinds.push(record.kind);
      if (record.coverage !== null) {
        entry.smallestCoverage = entry.smallestCoverage === null ? record.coverage : Math.min(entry.smallestCoverage, record.coverage);
        entry.largestCoverage = entry.largestCoverage === null ? record.coverage : Math.max(entry.largestCoverage, record.coverage);
      }
      const described = descriptionsHere.get(record.key);
      if (described) {
        entry.described = true;
        if (described.verified) entry.verified = true;
        if (described.unsound) entry.unsound = true;
        if (described.writtenByANewerVkb) entry.hasACopyANewerVkbWrote = true;
      }
      entries.set(record.key, entry);
    }
  }

  const index: PictureIndex = { version: PICTURE_INDEX_VERSION, entries: {} };
  let describedCount = 0;
  let verifiedCount = 0;
  for (const key of [...entries.keys()].sort()) {
    const entry = entries.get(key)!;
    if (entry.described) describedCount++;
    if (entry.verified) verifiedCount++;
    index.entries[key] = {
      folders:       [...entry.folders].sort(),
      documentCount: entry.folders.length,
      bytesSha256:   entry.bytesSha256,
      kinds:         [...entry.kinds].sort(),
      coverage:      entry.smallestCoverage === null || entry.largestCoverage === null
        ? null
        : { min: entry.smallestCoverage, max: entry.largestCoverage },
      furnitureCorpusWide: isFurnitureCorpusWide(entry),
      described:           entry.described,
      verified:            entry.verified,
      // Never for a key with a copy a newer vkb wrote: `vkb picture fill` refuses such a key, so it
      // would be stranded on the describe list.
      unsound:             entry.unsound && !entry.hasACopyANewerVkbWrote,
    };
  }

  await writePictureIndex(index);
  return {
    index,
    keyCount:      Object.keys(index.entries).length,
    documentCount: folders.length,
    describedCount,
    verifiedCount,
  };
}

/** The stored index, or null for every way of not having a usable one. Readers never write. */
export async function readPictureIndex(): Promise<PictureIndex | null> {
  if (!PICTURE_INDEX_FILE) return null;
  const file = Bun.file(PICTURE_INDEX_FILE);
  if (!(await file.exists())) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const candidate = parsed as Partial<PictureIndex>;
  if (candidate.version !== PICTURE_INDEX_VERSION) return null;
  const { entries } = candidate;
  if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) return null;
  return candidate as PictureIndex;
}

/** The entry for one key, or null when no document places it. */
export async function pictureIndexEntryFor(key: string): Promise<PictureIndexEntry | null> {
  const index = await readPictureIndex();
  if (!index) return null;
  return Object.hasOwn(index.entries, key) ? (index.entries[key] ?? null) : null;
}

/**
 * Keyed on the bytes rather than the key: a wordmark cropped two ways is two keys and one ornament.
 * A key with no bytes is never furniture by this rule.
 */
function isFurnitureCorpusWide(entry: MutablePictureIndexEntry): boolean {
  if (entry.bytesSha256 === null) return false;
  if (entry.folders.length < CORPUS_WIDE_FURNITURE_DOCUMENTS) return false;
  if (entry.largestCoverage === null) return false;
  return entry.largestCoverage <= CORPUS_WIDE_FURNITURE_COVERAGE;
}

interface MutablePictureIndexEntry {
  folders:                string[];
  bytesSha256:            string | null;
  kinds:                  PictureKind[];
  smallestCoverage:       number | null;
  largestCoverage:        number | null;
  described:              boolean;
  verified:               boolean;
  unsound:                boolean;
  /** Overrides `unsound` for the whole key. */
  hasACopyANewerVkbWrote: boolean;
}

function emptyEntry(): MutablePictureIndexEntry {
  return {
    folders:                [],
    bytesSha256:            null,
    kinds:                  [],
    smallestCoverage:       null,
    largestCoverage:        null,
    described:              false,
    verified:               false,
    unsound:                false,
    hasACopyANewerVkbWrote: false,
  };
}

/**
 * A description a newer vkb wrote counts as described and verified but not unsound: this vkb cannot
 * read it, and every other answer would queue work that could only write over it.
 */
interface DescribedKeyFacts {
  verified:           boolean;
  unsound:            boolean;
  writtenByANewerVkb: boolean;
}

async function descriptionsByKey(extractionFolder: string): Promise<Map<string, DescribedKeyFacts>> {
  const byKey = new Map<string, DescribedKeyFacts>();
  for (const stored of await listDescriptions(extractionFolder)) {
    if (!isReadableDescription(stored)) {
      byKey.set(stored.key, { verified: true, unsound: false, writtenByANewerVkb: true });
      continue;
    }
    byKey.set(stored.key, { verified: stored.verified !== null, unsound: stored.verified?.sound === false, writtenByANewerVkb: false });
  }
  return byKey;
}

/** Atomic, because readers treat an unparseable file as absent and would silently lose keys. */
async function writePictureIndex(index: PictureIndex): Promise<void> {
  // Empty outside a working directory; `writeFileAtomically` creates a missing parent directory.
  if (!PICTURE_INDEX_FILE) return;
  await writeFileAtomically(PICTURE_INDEX_FILE, `${JSON.stringify(index, null, 1)}\n`);
}
