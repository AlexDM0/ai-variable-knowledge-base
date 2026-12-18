/**
 * Source labels: which documents the pipeline may look at (scope), and how much a person trusts each
 * (reliability), two independent axes over the same keys in `.vkb/labels.json`. Absence means
 * "allow everything, fully reliable", and every read path degrades to that rather than failing.
 * Nothing here opens a card: the sweep that deletes an ignored document's artifacts is
 * `lib/corpus/label/LabelEnforcement.ts`, which resolves through this module.
 */
import { createHash }              from 'crypto';
import { mkdir, readdir, rename }  from 'fs/promises';
import { basename, dirname, join } from 'path';

import { DOCS, WORK_ROOT }                                     from '../platform/Paths';
import { activeDocuments, type Manifest, type ManifestRecord } from './Manifest';
import { LabelKeyUtil }                                        from './util/LabelKeyUtil';

/** What a label says about a document: feed it to the pipeline, or pretend it is not there. */
export type SourceLabel = 'data' | 'ignored';

/** `blacklist` (default) allows anything unlabeled; `whitelist` ignores it. */
export type LabelMode = 'blacklist' | 'whitelist';

/** `opt-out` (default) reads an unrated document as 1; `opt-in` reads it as 0. */
export type ReliabilityMode = 'opt-out' | 'opt-in';

/**
 * Scope and reliability in one record. The reliability fields are required so every constructor must
 * say what it means; only the reader tolerates their absence.
 */
export interface SourceLabels {
  mode:            LabelMode;
  /** Corpus-relative POSIX paths (NFC-normalized, no leading or trailing slash) → label. */
  labels:          Record<string, SourceLabel>;
  reliabilityMode: ReliabilityMode;
  /** The same keys as `labels`, naming a file or a folder → a finite number in [0, 1]. */
  reliability:     Record<string, number>;
}

/** Outside the knowledge base, so labels survive it being wiped. Empty outside a working directory. */
export const LABELS_FILE = WORK_ROOT ? join(WORK_ROOT, '.vkb', 'labels.json') : '';

export const DEFAULT_SOURCE_LABELS: SourceLabels = {
  mode: 'blacklist', labels: {}, reliabilityMode: 'opt-out', reliability: {}
};

/** A fresh copy of the default, since callers own (and edit) the object they are handed. */
function defaultSourceLabels(): SourceLabels {
  return {
    mode: DEFAULT_SOURCE_LABELS.mode, labels: {}, reliabilityMode: DEFAULT_SOURCE_LABELS.reliabilityMode, reliability: {}
  };
}

/** The labels keyed by their normalized spelling. */
export type NormalizedLabelIndex = Map<string, SourceLabel>;

/** The ratings keyed by their normalized spelling — the same keys, the other value. */
export type NormalizedReliabilityIndex = Map<string, number>;

/**
 * Indexes memoized per record (resolution is asked per document), keyed on the record object so a
 * spread that changes only the mode reuses it. Safe only because no caller edits a record in place:
 * to change labels, replace the record. The labels and reliability records are distinct objects, so
 * one map serves both axes.
 */
const memoizedNormalizedIndexes = new WeakMap<object, Map<string, unknown>>();

/** One walk for both axes, so reliability cannot resolve a path differently from scope. */
function normalizedIndexOf<Value>(record: Record<string, Value>): Map<string, Value> {
  const memoizedIndex = memoizedNormalizedIndexes.get(record);
  if (memoizedIndex) return memoizedIndex as Map<string, Value>;
  const index = new Map<string, Value>();
  for (const [key, value] of Object.entries(record)) {
    const normalizedKey = LabelKeyUtil.normalizeLabelKey(key);
    if (normalizedKey) index.set(normalizedKey, value);
  }
  memoizedNormalizedIndexes.set(record, index as Map<string, unknown>);
  return index;
}

/**
 * The one place a labels record becomes an index — exported so it stays the one place. A key
 * normalizing to nothing is dropped, and on a collision the last spelling wins.
 */
export function normalizedLabelIndex(sourceLabels: SourceLabels): NormalizedLabelIndex {
  return normalizedIndexOf(sourceLabels.labels);
}

/** Guarded by `lib/corpus/label/LabelKeyAgreement.spec.ts` like `normalizedLabelIndex`. */
export function normalizedReliabilityIndex(sourceLabels: SourceLabels): NormalizedReliabilityIndex {
  return normalizedIndexOf(sourceLabels.reliability);
}

/**
 * The key as written in the file that decides `documentPath`'s exact entry, or null. Keeps the last
 * match, as the index's `Map.set` does; `find` would take the first and move the wrong spelling.
 */
export function storedLabelKeyFor<Value>(record: Record<string, Value>, documentPath: string): string | null {
  const wantedKey = LabelKeyUtil.normalizeLabelKey(documentPath);
  if (!wantedKey) return null;
  let storedKey: string | null = null;
  for (const key of Object.keys(record)) {
    if (LabelKeyUtil.normalizeLabelKey(key) === wantedKey) storedKey = key;
  }
  return storedKey;
}

/** Presence is `!== undefined`: a rating of 0 is a decision, and a falsy check would walk past it. */
function nearestAncestorEntry<Value>(index: Map<string, Value>, normalizedPath: string): { value: Value; path: string } | undefined {
  const segments = normalizedPath.split('/');
  for (let ancestorDepth = segments.length - 1; ancestorDepth > 0; ancestorDepth--) {
    const ancestorPath = segments.slice(0, ancestorDepth).join('/');
    const ancestorValue = index.get(ancestorPath);
    if (ancestorValue !== undefined) return { value: ancestorValue, path: ancestorPath };
  }
  return undefined;
}

/** A value from one of the two indexes, plus which of the three routes produced it. */
interface ResolvedEntry<Value> {
  value:   Value;
  route:   LabelResolutionRoute;
  viaPath: string | null;
}

/** Exact entry, else deepest entered ancestor, else the fallback. One implementation for both axes. */
function resolveFromIndex<Value>(index: Map<string, Value>, fallback: Value, documentPath: string): ResolvedEntry<Value> {
  const normalizedPath = LabelKeyUtil.normalizeLabelKey(documentPath);
  const exact = index.get(normalizedPath);
  if (exact !== undefined) return { value: exact, route: 'exact', viaPath: null };
  const ancestor = nearestAncestorEntry(index, normalizedPath);
  if (ancestor) return { value: ancestor.value, route: 'inherited', viaPath: ancestor.path };
  return { value: fallback, route: 'default', viaPath: null };
}

/** Only `exact` counts as consent to read an image; see `imageReadPermissionOf`. */
export type LabelResolutionRoute = 'exact' | 'inherited' | 'default';

/** A label plus how it was arrived at. `viaPath` is set for `inherited` alone. */
export interface ResolvedSourceLabel {
  label:   SourceLabel;
  route:   LabelResolutionRoute;
  viaPath: string | null;
}

/**
 * Exact entry, else deepest labeled ancestor, else the mode default. Exported so the sweep resolves
 * against one prepared index through the rule itself rather than a copy.
 */
export function resolveLabelFromIndex(labelIndex: NormalizedLabelIndex, mode: LabelMode, documentPath: string): ResolvedSourceLabel {
  const { value, route, viaPath } = resolveFromIndex(labelIndex, mode === 'whitelist' ? 'ignored' : 'data', documentPath);
  return { label: value, route, viaPath };
}

/** The label and the route that produced it — the form `vkb new` and `vkb extract fill` need. */
export function resolveSourceLabel(sourceLabels: SourceLabels, documentPath: string): ResolvedSourceLabel {
  return resolveLabelFromIndex(normalizedLabelIndex(sourceLabels), sourceLabels.mode, documentPath);
}

export function effectiveLabelOf(sourceLabels: SourceLabels, documentPath: string): SourceLabel {
  return resolveLabelFromIndex(normalizedLabelIndex(sourceLabels), sourceLabels.mode, documentPath).label;
}

export function isDocumentAllowed(sourceLabels: SourceLabels, documentPath: string): boolean {
  return effectiveLabelOf(sourceLabels, documentPath) === 'data';
}

/** `activeDocuments`, minus everything the labels ignore. The index is built once for the sweep. */
export function allowedDocuments(manifest: Manifest, sourceLabels: SourceLabels): [string, ManifestRecord][] {
  const labelIndex = normalizedLabelIndex(sourceLabels);
  return activeDocuments(manifest).filter(([relativePath]) => resolveLabelFromIndex(labelIndex, sourceLabels.mode, relativePath).label === 'data');
}

/** A rating plus how it was arrived at. `viaPath` is set for `inherited` alone, as for a label. */
export interface ResolvedReliability {
  reliability: number;
  route:       LabelResolutionRoute;
  viaPath:     string | null;
}

/** An unrated document under `opt-out` is fully reliable; under `opt-in` it is at the bottom. */
function reliabilityDefaultOf(reliabilityMode: ReliabilityMode): number {
  return reliabilityMode === 'opt-in' ? 0 : 1;
}

/** The label rule over the ratings; exported so a ranking can prepare the index once. */
export function resolveReliabilityFromIndex(
  index: NormalizedReliabilityIndex,
  reliabilityMode: ReliabilityMode,
  documentPath: string,
): ResolvedReliability {
  const { value, route, viaPath } = resolveFromIndex(index, reliabilityDefaultOf(reliabilityMode), documentPath);
  return { reliability: value, route, viaPath };
}

/** The rating and the route that produced it — the form a screen showing *why* needs. */
export function resolveReliability(sourceLabels: SourceLabels, documentPath: string): ResolvedReliability {
  return resolveReliabilityFromIndex(normalizedReliabilityIndex(sourceLabels), sourceLabels.reliabilityMode, documentPath);
}

export function effectiveReliabilityOf(sourceLabels: SourceLabels, documentPath: string): number {
  return resolveReliability(sourceLabels, documentPath).reliability;
}

/**
 * Whether human-readable output should show ratings at all: `opt-in`, or any rating that resolves.
 * Counted over the normalized index so an unreachable key does not count.
 */
export function reliabilityIsInUse(sourceLabels: SourceLabels): boolean {
  return sourceLabels.reliabilityMode === 'opt-in' || normalizedReliabilityIndex(sourceLabels).size > 0;
}

/** Five glyphs, which is what makes a column of ratings readable at a glance. */
const RELIABILITY_STAR_COUNT = 5;

/**
 * `★★★½☆ (0.7)`: stars rounded to half steps, the number exactly as stored. Shipped contract:
 * `lib/ui/web/ReliabilityStars.ts` spells this rule again and is held to it by a spec.
 */
export function describeReliability(reliability: number): string {
  const halfStepCount = Math.round(Math.min(Math.max(reliability, 0), 1) * 10);
  const fullStarCount = Math.floor(halfStepCount / 2);
  const halfStarCount = halfStepCount % 2;
  const stars = '★'.repeat(fullStarCount) + '½'.repeat(halfStarCount) + '☆'.repeat(RELIABILITY_STAR_COUNT - fullStarCount - halfStarCount);
  return `${stars} (${reliability})`;
}

/**
 * A digest of what the labels file means, recorded in the index so an index built under other
 * labels announces itself. Normalized first, so layout and composition do not count as changes.
 * All four fields are hashed: a rating-only edit rebuilds the index, the cheap direction.
 */
export function sourceLabelsFingerprint(sourceLabels: SourceLabels): string {
  // Built through `normalizedLabelIndex`, so dropped keys and collisions are hashed exactly as resolved.
  const canonicalForm = JSON.stringify({
    mode:            sourceLabels.mode,
    labels:          canonicalEntriesOf(normalizedLabelIndex(sourceLabels)),
    reliabilityMode: sourceLabels.reliabilityMode,
    reliability:     canonicalEntriesOf(normalizedReliabilityIndex(sourceLabels)),
  });
  return createHash('sha256').update(canonicalForm).digest('hex').slice(0, 16);
}

/** Never throws: every branch that gives up warns and falls back, so a typo cannot stop `vkb search`. */
export async function loadSourceLabels(labelsFilePath: string = LABELS_FILE): Promise<SourceLabels> {
  if (!labelsFilePath) return defaultSourceLabels();
  const labelsFile = Bun.file(labelsFilePath);
  if (!(await labelsFile.exists())) return defaultSourceLabels();

  let parsedContents: unknown;
  try {
    parsedContents = await labelsFile.json();
  } catch {
    console.error(`Warning: ${labelsFilePath} is not valid JSON — treating every document as allowed for this run.`);
    return defaultSourceLabels();
  }
  if (typeof parsedContents !== 'object' || parsedContents === null || Array.isArray(parsedContents)) {
    console.error(`Warning: ${labelsFilePath} does not hold a JSON object — treating every document as allowed for this run.`);
    return defaultSourceLabels();
  }

  const rawLabelsFile = parsedContents as { mode?: unknown; labels?: unknown; reliabilityMode?: unknown; reliability?: unknown };
  let { mode } = DEFAULT_SOURCE_LABELS;
  if (rawLabelsFile.mode === 'blacklist' || rawLabelsFile.mode === 'whitelist') {
    ({ mode } = rawLabelsFile);
  } else if (rawLabelsFile.mode !== undefined) {
    console.error(`Warning: ${labelsFilePath} has an unknown mode ${JSON.stringify(rawLabelsFile.mode)} — reading it as "blacklist".`);
  }

  // Absent reliability keys mean `opt-out` with no ratings, so an older file ranks as before.
  let { reliabilityMode } = DEFAULT_SOURCE_LABELS;
  if (rawLabelsFile.reliabilityMode === 'opt-out' || rawLabelsFile.reliabilityMode === 'opt-in') {
    ({ reliabilityMode } = rawLabelsFile);
  } else if (rawLabelsFile.reliabilityMode !== undefined) {
    console.error(
      `Warning: ${labelsFilePath} has an unknown reliability mode ${JSON.stringify(rawLabelsFile.reliabilityMode)} — reading it as "opt-out".`,
    );
  }

  return {
    mode,
    labels:      readLabelEntries(rawLabelsFile.labels, labelsFilePath),
    reliabilityMode,
    reliability: readReliabilityEntries(rawLabelsFile.reliability, labelsFilePath),
  };
}

function readLabelEntries(rawLabels: unknown, labelsFilePath: string): Record<string, SourceLabel> {
  if (rawLabels === undefined) return {};
  if (typeof rawLabels !== 'object' || rawLabels === null || Array.isArray(rawLabels)) {
    console.error(`Warning: ${labelsFilePath} has a "labels" value that is not an object — ignoring it.`);
    return {};
  }
  const acceptedEntries: [string, SourceLabel][] = [];
  for (const [key, value] of Object.entries(rawLabels as Record<string, unknown>)) {
    const normalizedKey = LabelKeyUtil.normalizeLabelKey(key);
    if (!normalizedKey) {
      console.error(`Warning: ${labelsFilePath} has an entry with an empty path — dropping it.`);
      continue;
    }
    if (value !== 'data' && value !== 'ignored') {
      console.error(`Warning: ${labelsFilePath} labels "${normalizedKey}" as ${JSON.stringify(value)}, which is neither "data" nor "ignored" — dropping it.`);
      continue;
    }
    acceptedEntries.push([normalizedKey, value]);
  }
  // `Object.fromEntries`, never `labels[key] = value`: a folder may be called "__proto__".
  return Object.fromEntries(acceptedEntries);
}

/** A rating outside [0, 1] is dropped with a warning naming the path, never clamped. */
function readReliabilityEntries(rawReliability: unknown, labelsFilePath: string): Record<string, number> {
  if (rawReliability === undefined) return {};
  if (typeof rawReliability !== 'object' || rawReliability === null || Array.isArray(rawReliability)) {
    console.error(`Warning: ${labelsFilePath} has a "reliability" value that is not an object — ignoring it.`);
    return {};
  }
  const acceptedEntries: [string, number][] = [];
  for (const [key, value] of Object.entries(rawReliability as Record<string, unknown>)) {
    const normalizedKey = LabelKeyUtil.normalizeLabelKey(key);
    if (!normalizedKey) {
      console.error(`Warning: ${labelsFilePath} has a rating with an empty path — dropping it.`);
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      console.error(`Warning: ${labelsFilePath} rates "${normalizedKey}" as ${JSON.stringify(value)}, which is not a number from 0 to 1 — dropping it.`);
      continue;
    }
    acceptedEntries.push([normalizedKey, value]);
  }
  return Object.fromEntries(acceptedEntries);
}

/**
 * Every entry in canonical spelling, sorted by code point. An entry agreeing with its ancestor or the
 * mode default is never pruned: it is a decision about that path, and the ancestor may change later.
 * Only spellings of the same path collapse, keeping the one resolution already used.
 */
function canonicalEntriesOf<Value>(index: Map<string, Value>): [string, Value][] {
  return [...index].sort(([left], [right]) => LabelKeyUtil.compareByCodePoint(left, right));
}

/**
 * Temp file and rename in the same directory, so an interrupted write never leaves a half file that
 * would read as "allow everything". All four keys are always written.
 */
export async function saveSourceLabels(sourceLabels: SourceLabels, labelsFilePath: string = LABELS_FILE): Promise<void> {
  if (!labelsFilePath) throw new Error('No vkb working directory found, so there is nowhere to write source labels.');
  const contents = JSON.stringify({
    mode:            sourceLabels.mode,
    labels:          Object.fromEntries(canonicalEntriesOf(normalizedLabelIndex(sourceLabels))),
    reliabilityMode: sourceLabels.reliabilityMode,
    reliability:     Object.fromEntries(canonicalEntriesOf(normalizedReliabilityIndex(sourceLabels))),
  }, null, 2) + '\n';
  const containingDirectory = dirname(labelsFilePath);
  await mkdir(containingDirectory, { recursive: true });
  const temporaryPath = join(containingDirectory, `.${basename(labelsFilePath)}.${process.pid}.tmp`);
  await Bun.write(temporaryPath, contents);
  await rename(temporaryPath, labelsFilePath);
}

/** One per record that said something about a renamed document, so a label and a rating report apart. */
export type LabelMigration =
  | {
    record:                 'label';
    oldPath:                string;
    newPath:                string;
    label:                  SourceLabel;
    /** Set when the new path already carried an exact label of its own; nothing was moved. */
    blockedByExistingLabel: SourceLabel | null;
  }
  | {
    record:                       'reliability';
    oldPath:                      string;
    newPath:                      string;
    reliability:                  number;
    /** Set when the new path already carried an exact rating of its own; nothing was moved. */
    blockedByExistingReliability: number | null;
  };

/** What `migrateLabelsForRenames` did, and the labels it left on disk for the caller to go on with. */
export interface LabelsAfterMigration {
  migrations:   LabelMigration[];
  /** What it saved, or — when nothing moved — what it read, immediately before it would have saved. */
  sourceLabels: SourceLabels;
}

/** One exact entry moved, or refused because the destination already had one of its own. */
interface ExactEntryMove<Value> {
  /** The record to go on with: a new object when the entry moved, the one handed in when not. */
  record:    Record<string, Value>;
  value:     Value;
  blockedBy: Value | null;
}

/**
 * Found by `storedLabelKeyFor`'s last-spelling-wins walk, and the record is replaced rather than
 * edited so the memoized index of the original stays true.
 */
function moveExactEntry<Value>(record: Record<string, Value>, oldPath: string, newPath: string): ExactEntryMove<Value> | null {
  const oldKey = LabelKeyUtil.normalizeLabelKey(oldPath);
  const newKey = LabelKeyUtil.normalizeLabelKey(newPath);
  if (!oldKey || !newKey || oldKey === newKey) return null;
  const storedKey = storedLabelKeyFor(record, oldPath);
  if (storedKey === null) return null;
  const value = record[storedKey]!;
  const existingKeyAtNewPath = storedLabelKeyFor(record, newPath);
  if (existingKeyAtNewPath !== null) return { record, value, blockedBy: record[existingKeyAtNewPath]! };
  // `Object.fromEntries` because a folder may be named "__proto__".
  const movedEntries = Object.entries(record).filter(([key]) => key !== storedKey);
  movedEntries.push([newKey, value]);
  return { record: Object.fromEntries(movedEntries), value, blockedBy: null };
}

/**
 * Follow renamed documents with their exact label and rating, saving once if either moved. Without
 * this an orphaned entry falls through to the mode default: in `whitelist` the sweep would delete
 * the renamed document's card and extraction.
 *
 * Only exact entries move; an existing entry at the new path is reported, never overwritten. Known
 * limits: a renamed folder's own entry is orphaned, and in `whitelist` an exact-only `data` document
 * renamed resolves to `ignored` before any rename event exists, so it arrives as a deletion.
 *
 * Reads the file itself immediately before saving, so a label commit made while the sync ran is not
 * written over, and returns the record the caller must go on with.
 */
export async function migrateLabelsForRenames(
  renames: readonly { oldPath: string; newPath: string }[],
  labelsFilePath: string = LABELS_FILE,
): Promise<LabelsAfterMigration> {
  const labelsOnDisk = await loadSourceLabels(labelsFilePath);
  const migrations: LabelMigration[] = [];
  let { labels, reliability } = labelsOnDisk;
  // Tracked explicitly: a rating of 0 is a real value, so not a truthiness test over the blocked fields.
  let anythingMoved = false;
  for (const { oldPath, newPath } of renames) {
    const labelMove = moveExactEntry(labels, oldPath, newPath);
    if (labelMove) {
      labels = labelMove.record;
      if (labelMove.blockedBy === null) anythingMoved = true;
      migrations.push({
        record: 'label', oldPath, newPath, label: labelMove.value, blockedByExistingLabel: labelMove.blockedBy
      });
    }
    const reliabilityMove = moveExactEntry(reliability, oldPath, newPath);
    if (reliabilityMove) {
      reliability = reliabilityMove.record;
      if (reliabilityMove.blockedBy === null) anythingMoved = true;
      migrations.push({
        record: 'reliability', oldPath, newPath, reliability: reliabilityMove.value, blockedByExistingReliability: reliabilityMove.blockedBy
      });
    }
  }
  if (!anythingMoved) return { migrations, sourceLabels: labelsOnDisk };
  const migratedLabels: SourceLabels = { ...labelsOnDisk, labels, reliability };
  await saveSourceLabels(migratedLabels, labelsFilePath);
  return { migrations, sourceLabels: migratedLabels };
}

/** py/sync.py's skip rules, mirrored so both walks agree on what the corpus contains. */
const SKIPPED_DOCUMENT_NAMES = new Set(['.DS_Store']);

export function isSkippableDocumentName(name: string): boolean {
  return SKIPPED_DOCUMENT_NAMES.has(name) || name.startsWith('~$') || name.startsWith('.');
}

/**
 * Every document under `documentsRoot` by sync.py's rules: no lock files, dotfiles, hidden
 * directories or symlinks (which could read outside the working copy).
 */
async function* walkCorpusDocuments(documentsRoot: string, relativeDirectory = ''): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(join(documentsRoot, relativeDirectory), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) continue;
      yield* walkCorpusDocuments(documentsRoot, relativePath);
    } else if (entry.isFile() && !isSkippableDocumentName(entry.name)) {
      yield relativePath.normalize('NFC');
    }
  }
}

/** The documents on disk split by effective label, both sorted: one walk, so both halves agree. */
export async function partitionDocumentsByLabel(
  sourceLabels: SourceLabels,
  documentsRoot: string,
): Promise<{ ignoredPaths: string[]; allowedPaths: string[] }> {
  const labelIndex = normalizedLabelIndex(sourceLabels);
  const ignoredPaths: string[] = [];
  const allowedPaths: string[] = [];
  if (documentsRoot) {
    for await (const relativeDocumentPath of walkCorpusDocuments(documentsRoot)) {
      const { label } = resolveLabelFromIndex(labelIndex, sourceLabels.mode, relativeDocumentPath);
      (label === 'ignored' ? ignoredPaths : allowedPaths).push(relativeDocumentPath);
    }
  }
  return { ignoredPaths: ignoredPaths.sort(LabelKeyUtil.compareByCodePoint), allowedPaths: allowedPaths.sort(LabelKeyUtil.compareByCodePoint) };
}

/** Computed from the filesystem, not the manifest: sync must know on the first run that sees a document. */
export async function ignoredDocumentPathsUnder(sourceLabels: SourceLabels, documentsRoot: string = DOCS): Promise<string[]> {
  return (await partitionDocumentsByLabel(sourceLabels, documentsRoot)).ignoredPaths;
}
