/**
 * The summary card as data, schema v3. Markdown is rendered from it on demand
 * (`lib/knowledge/card/CardRender.ts`).
 *
 * `status` and `confidential` keep the author's words (`text`) beside the value code keys on, so a
 * typed enum never deletes what a person wrote.
 */

/**
 * Bumped only for a change an older reader could misread — a field it requires going missing — never
 * for removing a field it validates only when present.
 */
export const CARD_SCHEMA_VERSION = 3;

/**
 * Names this build drops unjudged on load and never writes on save.
 *
 * An explicit list, never "every undeclared key": an older build would otherwise strip a field a
 * newer one added. Must be disjoint from `CardDocument`'s fields (pinned by `lib/knowledge/card/CardIo.spec.ts`).
 */
export const RETIRED_CARD_FIELDS = [
  'people',
  'decisions',
  'changelog',
  'preamble',
  'extraSections',
  'sectionOrder',
  'trailer',
  'verified',
  'images',
  'scaffold',
  'type',
] as const;

/** The same rule one level down: delete `subfield` from `field`. A card is never nested deeper. */
export const RETIRED_CARD_SUBFIELDS = [
  { field: 'date', subfield: 'value' },
  { field: 'date', subfield: 'origin' },
] as const;

/**
 * The manifest version the card was written against (a whole number from 1), `"adopted"` for a card
 * `vkb card move` re-pointed and nobody has re-read, or null for a card never stamped.
 */
export type CardSourceVersion = number | 'adopted' | null;

/** The date the document gives itself, in the reader's words; empty when it gives none. */
export interface CardDateField {
  text: string;
}

export interface CardConfidentialField {
  text:    string;
  value:   boolean;
  /** Confidentiality markers found in the *filename*, per the `confidential_markers` config. */
  markers: string[];
}

/** The values `status.value` may hold — exported so a prompt or a packet lists exactly what the validator accepts. */
export const CARD_STATUS_VALUES = ['current', 'archived', 'draft', 'duplicate', 'unknown'] as const;
export type CardStatusValue = (typeof CARD_STATUS_VALUES)[number];

export interface CardStatusField {
  text:  string;
  value: CardStatusValue;
}

/**
 * The reading agent's estimate of the document as evidence. Stored and deliberately read by
 * nothing — not indexed, not ranked, not linted. Distinct from a person's `reliability` rating.
 */
export interface CardQualityEstimate {
  /** 0..1, of the document itself — not of the extraction's fidelity, not of the topic's importance. */
  estimate: number;
  /** Markdown, stored losslessly: what the estimate rests on. */
  basis:    string;
}

export interface CardDocument {
  schemaVersion: number;
  sourceVersion: CardSourceVersion;
  title:         string;
  /** Corpus-relative document paths, POSIX-separated, NFC-normalized. */
  sources:       string[];
  /** A language tag; empty means the corpus's `content_language` applies. Authored, detection only prefills it. */
  language:      string;
  date:          CardDateField;
  status:        CardStatusField;
  confidential:  CardConfidentialField;
  /** Markdown prose: what this document is for. */
  purpose:       string;
  /**
   * Markdown, stored losslessly rather than as an array of points: lead-in paragraphs and nested
   * bullets carry meaning a flat list destroys.
   */
  keyPoints:     string;
  /** Null when nobody estimated the document. */
  quality:       CardQualityEstimate | null;
}

/** Not restricted to the shipped language packs: a reader may say a document is German. */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/**
 * Case- and whitespace-insensitive: `normalizeLanguageTag` corrects `"NL"` anyway, and refusing it
 * would make the card unreadable and silently absent from search.
 */
export function isLanguageTag(value: string): boolean {
  const trimmed = value.trim();
  return trimmed === '' || LANGUAGE_TAG.test(trimmed);
}

/** Trimmed, primary subtag lower-cased. */
export function normalizeLanguageTag(value: string): string {
  const trimmed = value.trim();
  const [primary = '', ...rest] = trimmed.split('-');
  return rest.length ? [primary.toLowerCase(), ...rest].join('-') : primary.toLowerCase();
}

/** A validation failure, located by field path (`status.value`, `quality.estimate`). */
export interface CardValidationProblem {
  location: string;
  message:  string;
}

/** The empty card every constructor starts from, so a new field never arrives as `undefined`. */
export function emptyCardDocument(): CardDocument {
  return {
    schemaVersion: CARD_SCHEMA_VERSION,
    sourceVersion: null,
    title:         '',
    sources:       [],
    language:      '',
    date:          { text: '' },
    status:        { text: '', value: 'unknown' },
    confidential:  { text: '', value: false, markers: [] },
    purpose:       '',
    keyPoints:     '',
    // Null, not a number: an estimate nobody made must not read as a middling one.
    quality:       null,
  };
}

export function isStubCard(card: CardDocument): boolean {
  if (!card.purpose.trim()) return true;
  if (!card.keyPoints.trim()) return true;
  return false;
}

/**
 * The legacy `[image: <id>]` citation, still present in cards written before `images` was retired;
 * stripped so its English words never reach the index. Kept as a source string because a shared `/g`
 * regex carries `lastIndex` between calls.
 */
const IMAGE_CITATION_SOURCE = '\\[image:\\s*[a-z0-9][a-z0-9-]*\\s*\\]';

/** The prose with legacy image citations removed and every other character left in place. */
export function withoutImageReferences(text: string): string {
  return text.replace(new RegExp(IMAGE_CITATION_SOURCE, 'g'), '');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((element) => typeof element === 'string');
}

/**
 * Structural checks only; whether anchors resolve is `vkb lint`'s question. Keys this function does
 * not name are not judged, so a card carrying a malformed retired field still loads.
 */
export function validateCardDocument(value: unknown): CardValidationProblem[] {
  const problems: CardValidationProblem[] = [];
  const report = (location: string, message: string): void => {
    problems.push({ location, message });
  };

  if (!isPlainObject(value)) {
    report('', 'a card must be a JSON object');
    return problems;
  }

  if (typeof value['schemaVersion'] !== 'number') report('schemaVersion', 'missing; every card states the schema it was written against');
  // Refused rather than stamped: loading stamps the current version onto whatever passes here.
  else if (!Number.isInteger(value['schemaVersion']) || value['schemaVersion'] < 1) {
    report('schemaVersion', `must be a whole number from 1 to ${CARD_SCHEMA_VERSION}, the card schema a vkb wrote it against; got ${value['schemaVersion']}`);
  } else if (value['schemaVersion'] > CARD_SCHEMA_VERSION) {
    report(
      'schemaVersion',
      `this card is schema v${value['schemaVersion']}, but this vkb only understands up to v${CARD_SCHEMA_VERSION} — ` +
        'upgrade vkb rather than editing the card',
    );
  }

  // A whole number, not merely a number: the in-memory sentinel for "adopted" is 0, so a stored 0
  // would read as adopted to the worklist and as nothing to the lint. Refusing it makes it
  // `card-unreadable`, which blocks the checkpoint.
  const { sourceVersion } = value;
  const isManifestVersion = typeof sourceVersion === 'number' && Number.isInteger(sourceVersion) && sourceVersion >= 1;
  if (sourceVersion !== null && sourceVersion !== 'adopted' && !isManifestVersion) {
    report(
      'sourceVersion',
      'must be the manifest version the card was written against (a whole number from 1), "adopted" for a card ' +
        '`vkb card move` adopted and nobody has re-read, or null for a card never stamped',
    );
  }

  if (typeof value['title'] !== 'string' || !value['title'].trim()) report('title', 'a card names the document it describes');
  if (!isStringArray(value['sources'])) report('sources', 'must be an array of corpus-relative document paths');
  else if (value['sources'].length === 0) report('sources', 'a card rests on at least one document — it is a reading OF something');

  for (const proseField of ['purpose', 'keyPoints'] as const) {
    if (typeof value[proseField] !== 'string') report(proseField, 'must be a string');
  }
  // Validated only when present, so cards written before the field existed stay readable.
  if (value['language'] !== undefined) {
    if (typeof value['language'] !== 'string') report('language', 'must be a string');
    else if (!isLanguageTag(value['language'])) {
      report('language', 'must be a language code such as "nl" or "en" (BCP-47), or empty when the card states none');
    }
  }
  validateQualityField(value['quality'], problems);

  validateDateField(value['date'], 'date', problems);
  validateStatusField(value['status'], problems);
  validateConfidentialField(value['confidential'], problems);

  return problems;
}

/**
 * No grammar: a date is whatever the document says. `text` must be a string because the renderer
 * trims it.
 */
function validateDateField(field: unknown, location: string, problems: CardValidationProblem[]): void {
  if (!isPlainObject(field)) {
    problems.push({ location, message: 'must be an object with `text`' });
    return;
  }
  if (typeof field['text'] !== 'string') problems.push({ location: `${location}.text`, message: 'must be a string' });
}

/**
 * Absent and null both mean nobody estimated the document. A stated estimate must be finite and in
 * [0, 1] — a number outside it is a different scale, not a stronger opinion.
 */
function validateQualityField(field: unknown, problems: CardValidationProblem[]): void {
  if (field === undefined || field === null) return;
  if (!isPlainObject(field)) {
    problems.push({ location: 'quality', message: 'must be an object with `estimate` and `basis`, or null when nobody has estimated this document' });
    return;
  }
  const { estimate } = field;
  if (typeof estimate !== 'number' || !Number.isFinite(estimate) || estimate < 0 || estimate > 1) {
    problems.push({
      location: 'quality.estimate',
      message:  'must be a number from 0 to 1 — how good this document is as evidence, in your estimate',
    });
  }
  // A string because the renderer trims it.
  if (typeof field['basis'] !== 'string') {
    problems.push({ location: 'quality.basis', message: 'must say what the estimate rests on — a bare number is an assertion' });
  }
}

function validateStatusField(field: unknown, problems: CardValidationProblem[]): void {
  if (!isPlainObject(field)) {
    problems.push({ location: 'status', message: 'must be an object with `text` and `value`' });
    return;
  }
  if (!CARD_STATUS_VALUES.includes(field['value'] as CardStatusValue)) {
    problems.push({ location: 'status.value', message: `must be one of ${CARD_STATUS_VALUES.join(', ')}` });
  }
  // A string because the renderer trims it.
  if (typeof field['text'] !== 'string') problems.push({ location: 'status.text', message: 'must be a string' });
}

function validateConfidentialField(field: unknown, problems: CardValidationProblem[]): void {
  if (!isPlainObject(field)) {
    problems.push({ location: 'confidential', message: 'must be an object with `text`, `value` and `markers`' });
    return;
  }
  if (typeof field['value'] !== 'boolean') problems.push({ location: 'confidential.value', message: 'must be a boolean' });
  if (!isStringArray(field['markers'])) problems.push({ location: 'confidential.markers', message: 'must be an array of strings' });
  if (typeof field['text'] !== 'string') problems.push({ location: 'confidential.text', message: 'must be a string' });
}
