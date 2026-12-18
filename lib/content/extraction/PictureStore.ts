/**
 * One picture, one file: an agent's description in `pictures/<key>.json`, and the folder-level
 * operations over that directory. The key is `pictureRecords[].sha256`, not the stored bytes. Every
 * copy of a key is byte-identical by construction, so nothing ever asks which copy is newest.
 */
import { readdir } from 'fs/promises';
import { join }    from 'path';

import { writeFileAtomically }                                           from '../../platform/AtomicFile';
import { PICTURES_DIRECTORY_BASENAME }                                   from '../../platform/ExtractionLayout';
import { readPictureRecord }                                             from './ExtractionMeta';
import type { ExtractionSidecar, ExtractionUnit, ResolvedPictureRecord } from './ExtractionMeta';
import { FenceLineUtil }                                                 from './util/FenceLineUtil';

/** A newer version is somebody else's file. */
export const PICTURE_DESCRIPTION_SCHEMA_VERSION = 1;

/**
 * The definition of record for what a picture may be called; the describer's prompt restates it and
 * `lib/ProcessBatchWorkflow.spec.ts` holds that copy against this one. `logo` and `decoration` let a
 * describer overrule the furniture rules.
 */
export const PICTURE_DESCRIPTION_KINDS = [
  'chart',
  'diagram',
  'screenshot',
  'photo',
  'table',
  'map',
  'other',
  'logo',
  'decoration',
] as const;
export type PictureDescriptionKind = (typeof PICTURE_DESCRIPTION_KINDS)[number];

/** Which file the describer looked at: the crop is what the page shows, the bytes are a fallback. */
export const PICTURE_DESCRIPTION_SOURCES = ['crop', 'bytes'] as const;
export type PictureDescriptionSource = (typeof PICTURE_DESCRIPTION_SOURCES)[number];

/** Written only by `vkb picture verify`. An absent record means unknown, not unsound. */
export interface PictureDescriptionVerification {
  sound:      boolean;
  unresolved: string[];
  verifiedAt: string;
}

export interface PictureDescription {
  schemaVersion: number;
  /** Repeated inside the file so a copied file still says it. */
  key:           string;
  kind:          PictureDescriptionKind;
  /** What the picture shows and says; never its role in the document. */
  description:   string;
  /** The words legible in the picture, verbatim; `''` is a real answer. */
  text:          string;
  describedFrom: PictureDescriptionSource;
  /** Displayed only; a clock decides nothing. */
  describedAt:   string;
  verified:      PictureDescriptionVerification | null;
}

/**
 * A description file written by a newer schema. Unlike absent, it must not be overwritten: it holds
 * somebody's reading with fields this vkb does not know. `'newer'` is never a `PictureDescriptionKind`.
 */
export interface NewerPictureDescription {
  kind:          'newer';
  key:           string;
  schemaVersion: number;
}

export type StoredPictureDescription = PictureDescription | NewerPictureDescription;

export function isReadableDescription(stored: StoredPictureDescription): stored is PictureDescription {
  return stored.kind !== 'newer';
}

export interface AuthoredPictureDescription {
  kind:          PictureDescriptionKind;
  description:   string;
  text:          string;
  describedFrom: PictureDescriptionSource;
}

export interface PictureDescriptionPatchProblem {
  location: string;
  message:  string;
}

/** Reported and ignored. `verified` especially: a describer must never sign off its own reading. */
const DERIVED_DESCRIPTION_KEYS = new Set(['schemaVersion', 'key', 'describedAt', 'verified']);

const AUTHORED_DESCRIPTION_KEYS = ['kind', 'description', 'text', 'describedFrom'];

/** Reports every defect at once rather than the first. */
export function validateDescriptionPatch(patch: Record<string, unknown>): {
  description: AuthoredPictureDescription | null;
  problems:    PictureDescriptionPatchProblem[];
  ignored:     string[];
} {
  const problems: PictureDescriptionPatchProblem[] = [];
  const ignored: string[] = [];
  for (const key of Object.keys(patch)) {
    if (DERIVED_DESCRIPTION_KEYS.has(key)) ignored.push(key);
    else if (!AUTHORED_DESCRIPTION_KEYS.includes(key)) {
      problems.push({
        location: key,
        message:  `not a field of a picture description — the authored fields are ${AUTHORED_DESCRIPTION_KEYS.join(', ')}`,
      });
    }
  }

  const { kind } = patch;
  if (typeof kind !== 'string' || !(PICTURE_DESCRIPTION_KINDS as readonly string[]).includes(kind)) {
    problems.push({
      location: 'kind',
      message:  `must be one of ${PICTURE_DESCRIPTION_KINDS.join(' | ')} — "logo" and "decoration" say the picture is furniture the rules missed`,
    });
  }

  const { description } = patch;
  if (typeof description !== 'string' || !description.trim()) {
    problems.push({
      location: 'description',
      message:
        description === undefined
          ? 'required — what the picture shows and what it says, for a reader and for a future embedding'
          : 'must say what the picture shows; a description of nothing is a file nothing can rest on',
    });
  }

  // Empty is the honest answer for a picture carrying no words.
  const { text } = patch;
  if (typeof text !== 'string') {
    problems.push({ location: 'text', message: 'must be the words legible in the picture, verbatim — empty when it carries none' });
  }

  for (const [location, authored] of [['description', description], ['text', text]] as const) {
    if (typeof authored !== 'string') continue;
    const forged = authored.split('\n').find((line) => FenceLineUtil.isFenceLine(line));
    if (forged === undefined) continue;
    problems.push({
      location,
      message:
        `line ${JSON.stringify(forged)} is a \`[[vkb:\` fence line, and the join writes those — a body line that is one ` +
        'closes the block early for a reader of `full.txt`, forges a verdict, and is stripped again before the digest sees it',
    });
  }

  const { describedFrom } = patch;
  if (typeof describedFrom !== 'string' || !(PICTURE_DESCRIPTION_SOURCES as readonly string[]).includes(describedFrom)) {
    problems.push({
      location: 'describedFrom',
      message:  `must be ${PICTURE_DESCRIPTION_SOURCES.join(' or ')} — which file you actually looked at, since the two are not equally good evidence`,
    });
  }

  if (problems.length) return { description: null, problems, ignored };
  return {
    description: {
      kind:          kind as PictureDescriptionKind,
      description:   description as string,
      text:          text as string,
      describedFrom: describedFrom as PictureDescriptionSource,
    },
    problems,
    ignored,
  };
}

/**
 * What a verification stands on: the prose and the legible text. `kind`, `describedFrom` and
 * `describedAt` are not checked by a verifier, so changing them keeps the verdict.
 */
export function contentOfDescriptionForComparison(description: Pick<PictureDescription, 'description' | 'text'>): string {
  return JSON.stringify([description.description, description.text]);
}

/** Twelve hex characters: unique within one document, which is the label's only scope. */
export const PICTURE_LABEL_LENGTH = 12;

/** `[picture: ab12c3d4e5f6]`. */
export function pictureLabelOf(key: string): string {
  return key.slice(0, PICTURE_LABEL_LENGTH);
}

/** Reported, never resolved. */
export interface PictureLabelCollision {
  label: string;
  keys:  string[];
}

/**
 * Every label one document offers, with collisions reported beside it rather than silently resolved.
 * The first key seen keeps the label.
 */
export interface PictureLabels {
  labels:     ReadonlyMap<string, string>;
  collisions: readonly PictureLabelCollision[];
}

export function pictureLabelsOf(sidecar: ExtractionSidecar | null): PictureLabels {
  const labels = new Map<string, string>();
  const keysByLabel = new Map<string, string[]>();
  for (const record of pictureRecordsOf(sidecar)) {
    const label = pictureLabelOf(record.key);
    const keysForLabel = keysByLabel.get(label) ?? [];
    if (!keysForLabel.includes(record.key)) keysForLabel.push(record.key);
    keysByLabel.set(label, keysForLabel);
    if (!labels.has(label)) labels.set(label, record.key);
  }
  const collisions = [...keysByLabel.entries()]
    .filter(([, keys]) => keys.length > 1)
    .map(([label, keys]) => ({ label, keys }));
  return { labels, collisions };
}

/** One picture record flattened out of its unit, carrying that unit's anchor. */
export interface PlacedPictureRecord extends Omit<ResolvedPictureRecord, 'sha256'> {
  /** `sha256` renamed, so it is never confused with `bytesSha256`: this one names the file. */
  key:    string;
  anchor: string | null;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function isPictureKey(candidate: string): boolean {
  return SHA256_HEX.test(candidate);
}

/**
 * Every picture record the sidecar states, in document order and not deduplicated: one key may be
 * placed on several units.
 */
export function pictureRecordsOf(sidecar: ExtractionSidecar | null): PlacedPictureRecord[] {
  if (!sidecar || !Array.isArray(sidecar.units)) return [];
  const records: PlacedPictureRecord[] = [];
  for (const unit of sidecar.units) {
    for (const record of unit.pictureRecords ?? []) {
      // Through `readPictureRecord`, the one place a v12 record becomes a v13 one.
      const { sha256, ...resolved } = readPictureRecord(record);
      if (!sha256) continue;
      records.push({ ...resolved, key: sha256, anchor: unit.anchor });
    }
  }
  return records;
}

/** Furniture and below-floor are different facts, so a reader of `vkb new` is told which. */
export type PictureDescribeEligibility = 'eligible' | 'furniture' | 'below-floor';

/**
 * The listing rule. It is duplicated in `py/pictures.py` and the two must agree, or a key is listed
 * whose crop was never cut; `PictureStore.pythonAgreement.spec.ts` holds them together. An unmeasured
 * coverage is never below the floor. `layoutRiskPriority` is read raw, not through
 * `layoutRiskPriorityOf`, whose pre-v5 reading would exempt every flagged unit.
 */
export function describeEligibilityOf(
  record: Pick<PlacedPictureRecord, 'furniture' | 'coverage'>,
  unit: Pick<ExtractionUnit, 'layoutRiskPriority'> | null,
  floor: number,
): PictureDescribeEligibility {
  if (record.furniture) return 'furniture';
  if (typeof record.coverage === 'number' && record.coverage < floor && unit?.layoutRiskPriority !== 'high') return 'below-floor';
  return 'eligible';
}

/**
 * Keys with at least one eligible placement: eligibility belongs to a placement, a description to a
 * key.
 */
export function eligiblePictureKeysOf(sidecar: ExtractionSidecar | null, floor: number): Set<string> {
  const eligible = new Set<string>();
  if (!sidecar || !Array.isArray(sidecar.units)) return eligible;
  for (const unit of sidecar.units) {
    for (const stated of unit.pictureRecords ?? []) {
      const record = readPictureRecord(stated);
      if (!record.sha256) continue;
      if (describeEligibilityOf(record, unit, floor) === 'eligible') eligible.add(record.sha256);
    }
  }
  return eligible;
}

export function picturesDirectoryOf(extractionFolder: string): string {
  return join(extractionFolder, PICTURES_DIRECTORY_BASENAME);
}

export function descriptionPathOf(extractionFolder: string, key: string): string {
  return join(picturesDirectoryOf(extractionFolder), `${key}.json`);
}

/** Whether or not one has been cut. */
export function cropPathOf(extractionFolder: string, key: string): string {
  return join(picturesDirectoryOf(extractionFolder), `${key}.png`);
}

/**
 * The description, a marker that a newer vkb wrote one, or null for every other state (absent,
 * unreadable, older): those all warrant the same action, describing the picture.
 */
export async function readStoredDescription(extractionFolder: string, key: string): Promise<StoredPictureDescription | null> {
  const file = Bun.file(descriptionPathOf(extractionFolder, key));
  if (!(await file.exists())) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return null;
  }
  return asStoredDescription(parsed, key);
}

/**
 * Narrowed to what this vkb can read. Writers use `readStoredDescription` instead, so they never
 * overwrite a newer file.
 */
export async function readDescription(extractionFolder: string, key: string): Promise<PictureDescription | null> {
  const stored = await readStoredDescription(extractionFolder, key);
  return stored !== null && isReadableDescription(stored) ? stored : null;
}

/** Atomic, because a half-written file reads as no description at all. */
export async function writeDescription(extractionFolder: string, description: PictureDescription): Promise<string> {
  const path = descriptionPathOf(extractionFolder, description.key);
  await writeFileAtomically(path, descriptionFileContents(description));
  return path;
}

/**
 * A fixed field order, not the object's own, so copies of one key are byte-identical and `fill`
 * never sees two copies disagree over key order.
 */
export function descriptionFileContents(description: PictureDescription): string {
  const ordered = {
    schemaVersion: description.schemaVersion,
    key:           description.key,
    kind:          description.kind,
    description:   description.description,
    text:          description.text,
    describedFrom: description.describedFrom,
    describedAt:   description.describedAt,
    verified:      description.verified
      ? {
        sound:      description.verified.sound,
        unresolved: description.verified.unresolved,
        verifiedAt: description.verified.verifiedAt,
      }
      : null,
  };
  return `${JSON.stringify(ordered, null, 1)}\n`;
}

/** Every description in the folder, including keys the sidecar no longer names; reports, never prunes. */
export async function listDescriptions(extractionFolder: string): Promise<StoredPictureDescription[]> {
  let entries: string[];
  try {
    entries = await readdir(picturesDirectoryOf(extractionFolder));
  } catch {
    return [];
  }
  const descriptions: StoredPictureDescription[] = [];
  for (const entry of entries.sort()) {
    if (!entry.endsWith('.json')) continue;
    const key = entry.slice(0, -'.json'.length);
    if (!isPictureKey(key)) continue;
    const description = await readStoredDescription(extractionFolder, key);
    if (description) descriptions.push(description);
  }
  return descriptions;
}

/** The descriptions for the keys the sidecar states; an undescribed record is absent from the map. */
export async function descriptionsOf(
  sidecar: ExtractionSidecar | null,
  extractionFolder: string,
): Promise<Map<string, StoredPictureDescription>> {
  const found = new Map<string, StoredPictureDescription>();
  for (const record of pictureRecordsOf(sidecar)) {
    if (found.has(record.key)) continue;
    const description = await readStoredDescription(extractionFolder, record.key);
    if (description) found.set(record.key, description);
  }
  return found;
}

/** Null unless the stated key matches the file's own name: a mis-copied file must not spread. */
function asStoredDescription(parsed: unknown, key: string): StoredPictureDescription | null {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const stated = parsed as Record<string, unknown>;
  const statedVersion = stated['schemaVersion'];
  if (statedVersion !== PICTURE_DESCRIPTION_SCHEMA_VERSION) {
    // A higher version is kept as `newer`; anything else is nothing to act on.
    if (typeof statedVersion === 'number' && statedVersion > PICTURE_DESCRIPTION_SCHEMA_VERSION && stated['key'] === key) {
      return { kind: 'newer', key, schemaVersion: statedVersion };
    }
    return null;
  }
  if (stated['key'] !== key) return null;
  const {
    describedAt, describedFrom, description, kind, text, verified
  } = stated;
  if (typeof kind !== 'string' || !(PICTURE_DESCRIPTION_KINDS as readonly string[]).includes(kind)) return null;
  if (typeof describedFrom !== 'string' || !(PICTURE_DESCRIPTION_SOURCES as readonly string[]).includes(describedFrom)) return null;
  if (typeof description !== 'string' || typeof text !== 'string') return null;
  if (typeof describedAt !== 'string') return null;
  return {
    schemaVersion: PICTURE_DESCRIPTION_SCHEMA_VERSION,
    key,
    kind:          kind as PictureDescriptionKind,
    description,
    text,
    describedFrom: describedFrom as PictureDescriptionSource,
    describedAt,
    verified:      asStoredVerification(verified),
  };
}

function asStoredVerification(stated: unknown): PictureDescriptionVerification | null {
  if (typeof stated !== 'object' || stated === null || Array.isArray(stated)) return null;
  const verification = stated as Record<string, unknown>;
  const { sound, unresolved, verifiedAt } = verification;
  if (typeof sound !== 'boolean') return null;
  if (typeof verifiedAt !== 'string') return null;
  return {
    sound,
    unresolved: Array.isArray(unresolved) ? unresolved.filter((entry): entry is string => typeof entry === 'string') : [],
    verifiedAt,
  };
}
