/**
 * `vkb fixture new <dir>` — build a throwaway corpus to run vkb against.
 *
 * Nothing about the on-disk layout is decided here: the config and directories come from
 * `scaffoldWorkingDirectory`, labels from `saveSourceLabels`, the source registration from
 * lib/corpus/Source.ts, the working copy from the real mirror, and cards from `emptyCardDocument`.
 * Only content (names, prose, hostile payloads) is spelled out. Paths whose owning module resolves
 * them against this process's working directory are joined here, since the fixture's does not exist yet.
 *
 * Real OOXML comes from the `office-xml` skill; when it is unreachable those documents degrade to
 * plain text under the same extension, and the run says so.
 */
import { createHash } from 'crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'fs';
import { homedir } from 'os';
import {
  basename,
  dirname,
  join,
  parse as parsePath,
  sep
} from 'path';
import { CONFIG }                                            from '../Config';
import type { Event }                                        from '../corpus/Changelog';
import type { Manifest, ManifestRecord }                     from '../corpus/Manifest';
import { mirror }                                            from '../corpus/Mirror';
import { writeLegacyPrivateSourceRoot, writePrivateSources } from '../corpus/Source';
import {
  saveSourceLabels,
  type LabelMode,
  type SourceLabel,
  type SourceLabels
} from '../corpus/SourceLabels';
import { CARD_FILE_EXTENSION }                                     from '../knowledge/card/CardFiles';
import { emptyCardDocument, type CardDocument }                    from '../knowledge/card/CardSchema';
import { resolvePath }                                             from '../platform/CorpusConfig';
import { EXTRACTION_TEXT_BASENAME }                                from '../platform/ExtractionLayout';
import { toPosixPath }                                             from '../platform/Platform';
import { EXTRACTION_DIRECTORY_BASENAME, scaffoldWorkingDirectory } from './Init';

export type DocumentFormat = 'docx' | 'pptx' | 'xlsx' | 'pdf' | 'txt';
export type ConfigShape = 'sources' | 'legacy-source-root';
export type LabelsPreset = 'none' | 'empty' | 'blacklist' | 'whitelist';
export type CardsPreset = 'none' | 'stub' | 'prose';
export type HostileTrait = 'crlf' | 'nonlatin' | 'xss' | 'case-mismatch' | 'long-names' | 'duplicate-titles';

const DOCUMENT_FORMATS: readonly DocumentFormat[] = ['docx', 'pptx', 'xlsx', 'pdf', 'txt'];
const CONFIG_SHAPES: readonly ConfigShape[] = ['sources', 'legacy-source-root'];
const LABELS_PRESETS: readonly LabelsPreset[] = ['none', 'empty', 'blacklist', 'whitelist'];
const CARDS_PRESETS: readonly CardsPreset[] = ['none', 'stub', 'prose'];
const HOSTILE_TRAITS: readonly HostileTrait[] = ['crlf', 'nonlatin', 'xss', 'case-mismatch', 'long-names', 'duplicate-titles'];

export interface FixtureOptions {
  /** Container directory. It gets `work/` (the working directory), `source/` and `vkbhome/`. */
  targetDirectory: string;
  documentCount:   number;
  folderCount:     number;
  formats:         DocumentFormat[];
  configShape:     ConfigShape;
  labels:          LabelsPreset;
  cards:           CardsPreset;
  /** Length of the filler Purpose paragraph, in characters. 0 means ordinary prose. */
  cardBodySize:    number;
  hostile:         HostileTrait[];
  /** Inclusive date range the documents are spread across, as `YYYY-MM-DD:YYYY-MM-DD`. */
  dateRangeStart:  string;
  dateRangeEnd:    string;
  /** Give the files a filesystem mtime that deliberately disagrees with their embedded dates. */
  skewMtime:       boolean;
  seed:            number;
  /** Overwrite an existing target directory instead of refusing. */
  force:           boolean;
}

export const FIXTURE_DEFAULTS: Omit<FixtureOptions, 'targetDirectory'> = {
  documentCount:  2,
  folderCount:    1,
  formats:        ['txt'],
  configShape:    'sources',
  labels:         'empty',
  cards:          'prose',
  cardBodySize:   0,
  hostile:        [],
  dateRangeStart: '2019-03-14',
  dateRangeEnd:   '2026-07-10',
  skewMtime:      false,
  seed:           1,
  force:          false,
};

export const FIXTURE_USAGE = `Usage: vkb fixture new <dir> [options]

Build a throwaway corpus at <dir>: <dir>/work is the vkb working directory, <dir>/source is the
tree it mirrors, <dir>/vkbhome is the private source registry (so ~/.vkb is never touched).

  --docs N                 documents in total (default ${FIXTURE_DEFAULTS.documentCount})
  --folders N              folders to spread them across (default ${FIXTURE_DEFAULTS.folderCount})
  --formats a,b            ${DOCUMENT_FORMATS.join(',')} — cycled per document (default ${FIXTURE_DEFAULTS.formats.join(',')})
  --config-shape S         ${CONFIG_SHAPES.join(' | ')} (default ${FIXTURE_DEFAULTS.configShape})
  --labels S               ${LABELS_PRESETS.join(' | ')} (default ${FIXTURE_DEFAULTS.labels})
  --cards S                ${CARDS_PRESETS.join(' | ')} (default ${FIXTURE_DEFAULTS.cards})
  --card-body-size N       filler characters in each card's Purpose (default ${FIXTURE_DEFAULTS.cardBodySize} — ordinary prose)
  --hostile a,b            ${HOSTILE_TRAITS.join(',')}
  --dates FROM:TO          YYYY-MM-DD:YYYY-MM-DD (default ${FIXTURE_DEFAULTS.dateRangeStart}:${FIXTURE_DEFAULTS.dateRangeEnd})
  --skew-mtime             give files an mtime that disagrees with their embedded dates
  --seed N                 deterministic generation (default ${FIXTURE_DEFAULTS.seed})
  --force                  replace <dir> — only when it is empty or holds nothing but a previous
                           fixture's work/, source/ and vkbhome/`;

class FixtureArgumentError extends Error {}

function requireMember<T extends string>(value: string, allowed: readonly T[], optionName: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new FixtureArgumentError(`--${optionName} must be one of: ${allowed.join(', ')} (got "${value}")`);
  }
  return value as T;
}

/** Plain decimal digits only: `Number()` accepts `"0x10"`, `""` and `"1e3"`. */
const DECIMAL_DIGITS = /^\d+$/;

function requireCount(value: string, optionName: string): number {
  if (!DECIMAL_DIGITS.test(value)) throw new FixtureArgumentError(`--${optionName} must be a non-negative whole number written in decimal digits (got "${value}")`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new FixtureArgumentError(`--${optionName} is larger than this command can count to (got "${value}")`);
  return parsed;
}

function requirePositiveCount(value: string, optionName: string): number {
  const parsed = requireCount(value, optionName);
  if (parsed < 1) throw new FixtureArgumentError(`--${optionName} must be at least 1 (got "${value}")`);
  return parsed;
}

/**
 * A calendar date, not merely a date-shaped string: it must round-trip unchanged, because
 * JavaScriptCore rolls `2020-02-30` over into March and `2020-99-99` parses to `NaN`.
 */
function requireCalendarDateMilliseconds(value: string, optionName: string): number {
  const milliseconds = Date.parse(`${value}T00:00:00Z`);
  const roundTripped = Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString().slice(0, 10) : '';
  if (!ISO_DATE.test(value) || roundTripped !== value) throw new FixtureArgumentError(`--${optionName} needs a real calendar date as YYYY-MM-DD (got "${value}")`);
  return milliseconds;
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseFixtureArguments(commandArguments: string[]): FixtureOptions {
  const positionals: string[] = [];
  const options: FixtureOptions = { ...FIXTURE_DEFAULTS, targetDirectory: '' };

  for (let index = 0; index < commandArguments.length; index++) {
    const argument = commandArguments[index]!;
    if (!argument.startsWith('--')) {
      positionals.push(argument);
      continue;
    }
    const equalsIndex = argument.indexOf('=');
    const optionName = (equalsIndex < 0 ? argument : argument.slice(0, equalsIndex)).slice(2);
    const inlineValue = equalsIndex < 0 ? undefined : argument.slice(equalsIndex + 1);
    const takeValue = (): string => {
      if (inlineValue !== undefined) return inlineValue;
      const next = commandArguments[++index];
      if (next === undefined) throw new FixtureArgumentError(`--${optionName} needs a value`);
      return next;
    };

    switch (optionName) {
      case 'docs': options.documentCount = requireCount(takeValue(), 'docs'); break;
      case 'folders': options.folderCount = requirePositiveCount(takeValue(), 'folders'); break;
      case 'formats': options.formats = splitList(takeValue()).map((entry) => requireMember(entry, DOCUMENT_FORMATS, 'formats')); break;
      case 'config-shape': options.configShape = requireMember(takeValue(), CONFIG_SHAPES, 'config-shape'); break;
      case 'labels': options.labels = requireMember(takeValue(), LABELS_PRESETS, 'labels'); break;
      case 'cards': options.cards = requireMember(takeValue(), CARDS_PRESETS, 'cards'); break;
      case 'card-body-size': options.cardBodySize = requireCount(takeValue(), 'card-body-size'); break;
      case 'hostile': options.hostile = splitList(takeValue()).map((entry) => requireMember(entry, HOSTILE_TRAITS, 'hostile')); break;
      case 'dates': {
        const [start, end, ...rest] = takeValue().split(':');
        if (!start || !end || rest.length) throw new FixtureArgumentError('--dates must read YYYY-MM-DD:YYYY-MM-DD');
        const startMilliseconds = requireCalendarDateMilliseconds(start, 'dates');
        const endMilliseconds = requireCalendarDateMilliseconds(end, 'dates');
        if (startMilliseconds > endMilliseconds) throw new FixtureArgumentError('--dates starts after it ends');
        options.dateRangeStart = start;
        options.dateRangeEnd = end;
        break;
      }
      case 'skew-mtime': options.skewMtime = true; break;
      case 'seed': options.seed = requireCount(takeValue(), 'seed'); break;
      case 'force': options.force = true; break;
      default: throw new FixtureArgumentError(`Unknown option: --${optionName}`);
    }
  }

  if (!options.formats.length) throw new FixtureArgumentError('--formats needs at least one format');
  // A blacklist ignores the last folder, so over one folder it would equal `--labels empty`.
  if (options.labels === 'blacklist' && options.folderCount < 2) {
    throw new FixtureArgumentError('--labels blacklist needs --folders 2 or more; over a single folder it would produce exactly --labels empty');
  }
  if (positionals.length !== 1 || !positionals[0]) throw new FixtureArgumentError('`vkb fixture new` needs exactly one target directory');
  options.targetDirectory = positionals[0];
  return options;
}

/** Mulberry32: a small 32-bit PRNG, stable across engines, so `--seed` is deterministic. */
export function createSeededRandom(seed: number): () => number {
  let state = (seed + 0x6d2b79f5) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const ORDINAL_NAMES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'] as const;

/**
 * No entry may contain `,` or `|`: the office-xml `xlsx` argument splits cells and rows on them with
 * no escape.
 */
export const BODY_VOCABULARY = [
  'treasury forecast for the programme',
  'governance notes about the approval meeting',
  'programme summary for the steering group',
  'budget held at EUR 1.2M',
  'security review still open',
  'three phases ending in 2027-Q1',
] as const;

const DAY_IN_MILLISECONDS = 86_400_000;

/** The date each document is stamped with: the range's poles first, then evenly spread between. */
function documentDateOf(index: number, count: number, startDate: string, endDate: string): string {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (count <= 1) return startDate;
  const spread = Math.round(startMs + ((endMs - startMs) * index) / (count - 1));
  return new Date(Math.round(spread / DAY_IN_MILLISECONDS) * DAY_IN_MILLISECONDS).toISOString().slice(0, 10);
}

export interface PlannedDocument {
  /** Corpus-relative POSIX path, e.g. `Finance/one.pdf`. */
  relativePath: string;
  folder:       string;
  /** File name without its extension. */
  stem:         string;
  format:       DocumentFormat;
  /** `YYYY-MM-DD` — the document's own date, embedded in OOXML core properties where possible. */
  date:         string;
  /** Epoch seconds for the file's mtime; equal to the date unless `--skew-mtime` is set. */
  mtimeSeconds: number;
  bodyText:     string;
  /** The `**Source:**` spelling the card uses — differs from `relativePath` under `case-mismatch`. */
  citedPath:    string;
  cardTitle:    string;
}

/** A 200-character stem — long enough to trip path-length assumptions, short of any real limit. */
const LONG_NAME_STEM = 'a-deliberately-long-document-name-'.repeat(6).slice(0, 200);
const NON_LATIN_STEM = 'ünïcodé — naïve ✓';
export const XSS_FOLDER_NAME = '<img src=x onerror=window.__XSS_CATEGORY=1>';
export const XSS_CARD_TITLE_PAYLOAD = '<img src=x onerror="window.__cardTitleXss=1">';
export const XSS_CORPUS_NAME = 'Q&A "Archive" <script>window.__XSS_NAME=1</script>';

function folderNamesOf(folderCount: number): string[] {
  if (folderCount === 1) return ['Finance'];
  return Array.from({ length: folderCount }, (_unused, folderIndex) => `Folder ${folderIndex}`);
}

/** Everything about the corpus that is decided before a single byte is written. */
export function planDocuments(options: FixtureOptions): PlannedDocument[] {
  const random = createSeededRandom(options.seed);
  const folderNames = folderNamesOf(options.folderCount);
  const hostile = new Set(options.hostile);
  const useOrdinalNames = options.documentCount <= ORDINAL_NAMES.length;

  const planned: PlannedDocument[] = [];
  for (let index = 0; index < options.documentCount; index++) {
    const format = options.formats[index % options.formats.length]!;
    let folder = folderNames[index % folderNames.length]!;
    let stem = useOrdinalNames ? ORDINAL_NAMES[index]! : `document-${index}`;

    // Each hostile trait lands on one document, wrapping when the corpus is smaller than the list.
    if (hostile.has('nonlatin') && index === 0 % options.documentCount) stem = NON_LATIN_STEM;
    if (hostile.has('long-names') && index === 1 % options.documentCount) stem = LONG_NAME_STEM;
    if (hostile.has('xss') && index === 2 % options.documentCount) folder = XSS_FOLDER_NAME;

    const relativePath = `${folder}/${stem}.${format}`;
    const date = documentDateOf(index, options.documentCount, options.dateRangeStart, options.dateRangeEnd);
    const dateSeconds = Math.floor(Date.parse(`${date}T12:00:00Z`) / 1000);
    // The file claims to predate the content it holds.
    const mtimeSeconds = options.skewMtime ? dateSeconds - 400 * 86_400 : dateSeconds;

    // `case-mismatch`: the card cites a capitalized spelling of a lower-case file.
    const citedPath = hostile.has('case-mismatch') && index === 3 % options.documentCount ? `${folder}/${stem.charAt(0).toUpperCase()}${stem.slice(1)}.${format}` : relativePath;

    let cardTitle = `${stem} (${folder})`;
    if (hostile.has('duplicate-titles') && index < 2) cardTitle = 'Programme report';
    if (hostile.has('xss') && index === 0) cardTitle = `${cardTitle} ${XSS_CARD_TITLE_PAYLOAD}`;

    planned.push({
      relativePath,
      folder,
      stem,
      format,
      date,
      mtimeSeconds,
      bodyText: `${stem} — ${BODY_VOCABULARY[Math.floor(random() * BODY_VOCABULARY.length)]!}`,
      citedPath,
      cardTitle,
    });
  }
  return planned;
}

export interface FixtureCard {
  title:         string;
  sourceVersion: number;
  source:        string;
  date:          string;
  purpose:       string;
  keyPoints:     string;
}

/** Build a card document; an unfilled scaffold is one whose prose is empty. */
export function buildFixtureCard(content: FixtureCard): CardDocument {
  const card = emptyCardDocument();
  card.sourceVersion = content.sourceVersion;
  card.title = content.title;
  card.sources = [content.source];
  card.date = { text: content.date };
  card.status = { text: 'current', value: 'current' };
  card.confidential = { text: 'no', value: false, markers: [] };
  card.purpose = content.purpose;
  card.keyPoints = content.keyPoints;
  return card;
}

const OOXML_FORMATS = new Set<DocumentFormat>(['docx', 'pptx', 'xlsx']);

/** Overridable for a test or a machine that keeps its skills elsewhere. */
export function officeXmlScriptPath(): string {
  return CONFIG.officeXmlScriptOverride ?? join(homedir(), '.claude', 'skills', 'office-xml', 'scripts', 'office_xml.py');
}

export function officeXmlArgumentsFor(document: PlannedDocument, outputPath: string): string[] {
  const timestamp = `${document.date}T09:00:00`;
  const shared = ['--created', timestamp, '--modified', timestamp, '--title', document.stem, '--author', 'vkb fixture', '--no-verify'];
  switch (document.format) {
    case 'docx':
      return ['docx', outputPath, `h1:${document.stem}`, document.bodyText, ...shared];
    case 'pptx':
      // Three slides, so the extraction has a real `=== Slide N ===` universe to cite.
      return ['pptx', outputPath, `${document.stem}|${document.bodyText}`, `Key points|${document.bodyText}`, 'Decisions|The board approved the forecast.', ...shared];
    default:
      // One positional per sheet: the skill reads each positional as a whole `Sheet|row|row`.
      return ['xlsx', outputPath, `Sheet1|Term,Meaning|${document.stem},${document.bodyText}`, ...shared];
  }
}

/** 1980-01-01 00:00:00, the earliest DOS date/time a ZIP entry can express. */
const FIXED_ZIP_DATE = 0x0021;
const FIXED_ZIP_TIME = 0x0000;

const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY_SIGNATURE = 0x02014b50;
const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;

const ZIP64_SATURATED_UINT16 = 0xffff;
const ZIP64_SATURATED_UINT32 = 0xffffffff;

// Extra-field blocks holding a second copy of the timestamps (and, in the Unix ones, the builder's
// uid/gid), which flattening the DOS fields alone would leave in place.
const EXTENDED_TIMESTAMP_FIELD_ID = 0x5455;
const INFO_ZIP_UNIX_FIELD_ID = 0x5855;
const UNIX_UID_GID_FIELD_ID = 0x7875;
const NTFS_TIMESTAMP_FIELD_ID = 0x000a;

const FIXED_UNIX_SECONDS = 315_532_800;
const FIXED_WINDOWS_FILETIME = 119_600_064_000_000_000n;
const NTFS_FILE_TIMES_TAG = 0x0001;

/**
 * Flatten one header's extra-field area in place. Every block keeps its declared length, so no
 * offset recorded in the central directory moves.
 */
function normalizeExtraFieldArea(view: DataView, extraFieldStart: number, extraFieldLength: number): void {
  const extraFieldEnd = extraFieldStart + extraFieldLength;
  let blockStart = extraFieldStart;
  while (blockStart + 4 <= extraFieldEnd) {
    const fieldId = view.getUint16(blockStart, true);
    const dataSize = view.getUint16(blockStart + 2, true);
    const dataStart = blockStart + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > extraFieldEnd) return;

    switch (fieldId) {
      case EXTENDED_TIMESTAMP_FIELD_ID: {
        // A flags byte, then up to three 4-byte Unix times: modification, access, creation.
        for (let timeOffset = dataStart + 1; timeOffset + 4 <= dataEnd; timeOffset += 4) {
          view.setUint32(timeOffset, FIXED_UNIX_SECONDS, true);
        }
        break;
      }
      case INFO_ZIP_UNIX_FIELD_ID: {
        // Access time, modification time, then an optional uid/gid pair.
        if (dataSize >= 8) {
          view.setUint32(dataStart, FIXED_UNIX_SECONDS, true);
          view.setUint32(dataStart + 4, FIXED_UNIX_SECONDS, true);
        }
        for (let byteOffset = dataStart + 8; byteOffset < dataEnd; byteOffset++) view.setUint8(byteOffset, 0);
        break;
      }
      case UNIX_UID_GID_FIELD_ID: {
        // A version byte, then a length-prefixed uid and a length-prefixed gid.
        let cursor = dataStart + 1;
        for (let field = 0; field < 2 && cursor < dataEnd; field++) {
          const fieldSize = view.getUint8(cursor);
          cursor += 1;
          for (let byteIndex = 0; byteIndex < fieldSize && cursor + byteIndex < dataEnd; byteIndex++) view.setUint8(cursor + byteIndex, 0);
          cursor += fieldSize;
        }
        break;
      }
      case NTFS_TIMESTAMP_FIELD_ID: {
        // Four reserved bytes, then tagged sub-blocks; only tag 1 holds the three FILETIMEs.
        let subBlockStart = dataStart + 4;
        while (subBlockStart + 4 <= dataEnd) {
          const subBlockTag = view.getUint16(subBlockStart, true);
          const subBlockSize = view.getUint16(subBlockStart + 2, true);
          const subBlockEnd = subBlockStart + 4 + subBlockSize;
          if (subBlockEnd > dataEnd) break;
          if (subBlockTag === NTFS_FILE_TIMES_TAG) {
            for (let timeOffset = subBlockStart + 4; timeOffset + 8 <= subBlockEnd; timeOffset += 8) {
              view.setBigUint64(timeOffset, FIXED_WINDOWS_FILETIME, true);
            }
          }
          subBlockStart = subBlockEnd;
        }
        break;
      }
      default:
        break;
    }
    blockStart = dataEnd;
  }
}

/**
 * The offset of the real end-of-central-directory record, or -1. The comment length must account for
 * exactly the bytes after it, which rejects a decoy `PK\x05\x06` inside an archive comment.
 */
function findEndOfCentralDirectory(view: DataView, byteLength: number): number {
  for (let offset = byteLength - 22; offset >= 0; offset--) {
    if (view.getUint32(offset, true) !== END_OF_CENTRAL_DIRECTORY_SIGNATURE) continue;
    if (view.getUint16(offset + 20, true) === byteLength - (offset + 22)) return offset;
  }
  return -1;
}

/**
 * Rewrite an OOXML package's per-entry timestamps to a fixed value, in place, so `--seed` yields
 * identical bytes. The headers are reached through the central directory, never by scanning for
 * signatures, which a compressed stream can contain by chance. ZIP64 packages are left alone.
 */
export function normalizeArchiveTimestamps(filePath: string): boolean {
  const bytes = readFileSync(filePath);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 22) return false;
  const endOfCentralDirectoryOffset = findEndOfCentralDirectory(view, bytes.byteLength);
  if (endOfCentralDirectoryOffset < 0) return false;

  const entriesOnThisDisk = view.getUint16(endOfCentralDirectoryOffset + 8, true);
  const entryCount = view.getUint16(endOfCentralDirectoryOffset + 10, true);
  const centralDirectorySize = view.getUint32(endOfCentralDirectoryOffset + 12, true);
  let entryOffset = view.getUint32(endOfCentralDirectoryOffset + 16, true);
  // ZIP64 saturates whichever field overflowed; the entry count saturates long before the offset.
  if (entriesOnThisDisk === ZIP64_SATURATED_UINT16 || entryCount === ZIP64_SATURATED_UINT16) return false;
  if (centralDirectorySize === ZIP64_SATURATED_UINT32 || entryOffset === ZIP64_SATURATED_UINT32) return false;

  for (let entryIndex = 0; entryIndex < entryCount; entryIndex++) {
    if (entryOffset + 46 > bytes.byteLength || view.getUint32(entryOffset, true) !== CENTRAL_DIRECTORY_ENTRY_SIGNATURE) return false;
    view.setUint16(entryOffset + 12, FIXED_ZIP_TIME, true);
    view.setUint16(entryOffset + 14, FIXED_ZIP_DATE, true);
    const nameLength = view.getUint16(entryOffset + 28, true);
    const extraFieldLength = view.getUint16(entryOffset + 30, true);
    const commentLength = view.getUint16(entryOffset + 32, true);
    if (entryOffset + 46 + nameLength + extraFieldLength > bytes.byteLength) return false;
    normalizeExtraFieldArea(view, entryOffset + 46 + nameLength, extraFieldLength);

    const localHeaderOffset = view.getUint32(entryOffset + 42, true);
    // A CRC covers only file data, so a bad header offset would corrupt a stream invisibly.
    if (localHeaderOffset + 30 <= bytes.byteLength && view.getUint32(localHeaderOffset, true) === LOCAL_FILE_HEADER_SIGNATURE) {
      view.setUint16(localHeaderOffset + 10, FIXED_ZIP_TIME, true);
      view.setUint16(localHeaderOffset + 12, FIXED_ZIP_DATE, true);
      const localNameLength = view.getUint16(localHeaderOffset + 26, true);
      const localExtraFieldLength = view.getUint16(localHeaderOffset + 28, true);
      if (localHeaderOffset + 30 + localNameLength + localExtraFieldLength <= bytes.byteLength) {
        normalizeExtraFieldArea(view, localHeaderOffset + 30 + localNameLength, localExtraFieldLength);
      }
    }
    entryOffset += 46 + nameLength + extraFieldLength + commentLength;
  }
  writeFileSync(filePath, bytes);
  return true;
}

/** Why OOXML documents fell back to plain text; each cause needs a different repair. */
export type OfficeDegradationCause = 'script-missing' | 'runner-missing' | 'script-failed';

interface OfficeDocumentOutcome {
  failedOutputPaths: string[];
  cause:             OfficeDegradationCause | null;
}

/**
 * Write the OOXML documents through the office-xml skill, `concurrency` at a time (the cost is
 * process start-up, so it parallelizes). Returns the paths it could not write and why.
 */
async function writeOfficeDocuments(documents: { document: PlannedDocument; outputPath: string }[], concurrency = 8): Promise<OfficeDocumentOutcome> {
  if (!documents.length) return { failedOutputPaths: [], cause: null };
  const scriptPath = officeXmlScriptPath();
  if (!existsSync(scriptPath)) return { failedOutputPaths: documents.map((entry) => entry.outputPath), cause: 'script-missing' };
  const failedOutputPaths: string[] = [];
  let runnerIsMissing = false;
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, documents.length) }, async () => {
    for (;;) {
      const entry = documents[nextIndex++];
      if (!entry) return;
      try {
        const child = Bun.spawn(['uv', 'run', '--quiet', scriptPath, ...officeXmlArgumentsFor(entry.document, entry.outputPath)], { stdout: 'ignore', stderr: 'ignore' });
        if ((await child.exited) !== 0) failedOutputPaths.push(entry.outputPath);
      } catch {
        runnerIsMissing = true;
        failedOutputPaths.push(entry.outputPath);
      }
    }
  });
  await Promise.all(workers);
  if (!failedOutputPaths.length) return { failedOutputPaths, cause: null };
  return { failedOutputPaths, cause: runnerIsMissing ? 'runner-missing' : 'script-failed' };
}

/**
 * What py/extract.py would have produced, including the `=== Slide N ===` markers so a card citing
 * "slide 2" resolves under `vkb lint`.
 */
function extractionTextFor(document: PlannedDocument): string {
  if (document.format === 'pptx') {
    return [
      '=== Slide 1 ===',
      document.bodyText,
      '',
      '=== Slide 2 ===',
      `Key points: ${document.bodyText}`,
      '',
      '=== Slide 3 ===',
      'The board approved the forecast.',
      '',
    ].join('\n');
  }
  if (document.format === 'xlsx') {
    return ['=== Sheet: Sheet1 ===', 'Term\tMeaning', `${document.stem}\t${document.bodyText}`, ''].join('\n');
  }
  return `${document.bodyText}\n`;
}

/**
 * `none` writes no labels file. A blacklist ignores the last folder, so it needs at least two
 * (`parseFixtureArguments` refuses one).
 */
export function sourceLabelsFor(preset: LabelsPreset, folderNames: string[]): SourceLabels | null {
  if (preset === 'none') return null;
  const mode: LabelMode = preset === 'whitelist' ? 'whitelist' : 'blacklist';
  const labels: Record<string, SourceLabel> = {};
  if (preset === 'blacklist' && folderNames.length > 1) labels[folderNames[folderNames.length - 1]!] = 'ignored';
  if (preset === 'whitelist') labels[folderNames[0]!] = 'data';
  // No preset rates anything: a fixture is in the untouched reliability state.
  return {
    mode, labels, reliabilityMode: 'opt-out', reliability: {}
  };
}

/** The only names `vkb fixture new` creates inside its target; anything else was not its own. */
const FIXTURE_DIRECTORY_NAMES: readonly string[] = ['source', 'vkbhome', 'work'];

/** Paths nearer the root than this (e.g. `/Users/someone`) are never a throwaway corpus. */
const MINIMUM_TARGET_PATH_COMPONENTS = 3;

function pathComponentsOf(absolutePath: string): string[] {
  return absolutePath.slice(parsePath(absolutePath).root.length).split(sep).filter((component) => component.length > 0);
}

/**
 * Resolve the target and refuse every path where replacing it would destroy something this command
 * did not create: the root, home, the current directory, near-root paths, and any directory holding
 * more than a previous fixture's `work/`, `source/` and `vkbhome/`.
 */
export function resolveFixtureTarget(requestedTargetDirectory: string, force: boolean): string {
  const requestedPath = resolvePath(requestedTargetDirectory);
  // Resolve the parent's symlinks but never the target's: following a symlinked target would delete
  // its destination.
  const parentDirectory = dirname(requestedPath);
  const resolvedParentDirectory = existsSync(parentDirectory) ? realpathSync(parentDirectory) : parentDirectory;
  const targetDirectory = requestedPath === parentDirectory ? requestedPath : join(resolvedParentDirectory, basename(requestedPath));

  const refuse = (reason: string): never => {
    throw new FixtureArgumentError(`Refusing to build a fixture at ${targetDirectory}: ${reason}`);
  };

  if (targetDirectory === parsePath(targetDirectory).root) refuse('that is the filesystem root.');
  if (targetDirectory === realpathSafely(homedir())) refuse('that is your home directory.');
  if (targetDirectory === realpathSafely(process.cwd())) refuse('that is the directory this command was run from.');
  if (pathComponentsOf(targetDirectory).length < MINIMUM_TARGET_PATH_COMPONENTS) {
    refuse(`a path this near the root (fewer than ${MINIMUM_TARGET_PATH_COMPONENTS} components) is never a throwaway corpus.`);
  }

  if (!existsSync(targetDirectory)) return targetDirectory;
  if (!lstatSync(targetDirectory).isDirectory()) refuse('it exists and is not a directory.');
  if (!force) throw new FixtureArgumentError(`${targetDirectory} already exists — pass --force to replace it.`);
  const foreignNames = readdirSync(targetDirectory).filter((name) => !FIXTURE_DIRECTORY_NAMES.includes(name));
  if (foreignNames.length) {
    refuse(
      `--force only replaces a previous fixture, and this directory holds ${foreignNames.sort().map((name) => `"${name}"`).join(', ')}, ` +
        'which `vkb fixture new` never wrote. Delete it yourself if that is really what you want.',
    );
  }
  return targetDirectory;
}

function realpathSafely(path: string): string {
  return existsSync(path) ? realpathSync(path) : path;
}

/** Same modes regardless of the build's `umask`, so two builds of one seed agree. */
function normalizeFileModes(root: string, directoryMode: number, fileMode: number, skipPath?: string): void {
  if (!existsSync(root)) return;
  const walk = (directory: string): void => {
    chmodSync(directory, directoryMode);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = join(directory, entry.name);
      if (entryPath === skipPath) continue;
      if (entry.isDirectory()) walk(entryPath);
      else if (entry.isFile()) chmodSync(entryPath, fileMode);
    }
  };
  walk(root);
}

export interface FixtureResult {
  targetDirectory:      string;
  workRoot:             string;
  sourceRoot:           string;
  privateRoot:          string;
  projectId:            string;
  documentCount:        number;
  cardCount:            number;
  degradedFormats:      DocumentFormat[];
  degradationCause:     OfficeDegradationCause | null;
  /** Archives whose per-entry timestamps could not be flattened; the fixture is then not byte-reproducible. */
  unnormalizedArchives: string[];
}

function writeFileWithMtime(filePath: string, contents: string | Uint8Array, mtimeSeconds: number): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, contents);
  utimesSync(filePath, mtimeSeconds, mtimeSeconds);
}

export async function buildFixture(options: FixtureOptions): Promise<FixtureResult> {
  // Re-validated so nothing reaches the filesystem before an impossible date is caught.
  requireCalendarDateMilliseconds(options.dateRangeStart, 'dates');
  requireCalendarDateMilliseconds(options.dateRangeEnd, 'dates');

  // Absolute: the private config records these and they are read back from elsewhere.
  const targetDirectory = resolveFixtureTarget(options.targetDirectory, options.force);
  if (existsSync(targetDirectory)) rmSync(targetDirectory, { recursive: true, force: true });
  const workRoot = join(targetDirectory, 'work');
  const sourceRoot = join(targetDirectory, 'source');
  const privateRoot = join(targetDirectory, 'vkbhome');
  const hostile = new Set(options.hostile);
  const lineEnding = hostile.has('crlf') ? '\r\n' : '\n';
  const documents = planDocuments(options);

  // 1. The source tree, mirrored into the working copy below so a real `vkb sync` works on it.
  mkdirSync(sourceRoot, { recursive: true });
  const officeDocuments: { document: PlannedDocument; outputPath: string }[] = [];
  for (const document of documents) {
    const outputPath = join(sourceRoot, document.relativePath);
    if (OOXML_FORMATS.has(document.format)) {
      officeDocuments.push({ document, outputPath });
      continue;
    }
    // A placeholder: vkb reads the extraction, not the PDF bytes.
    writeFileWithMtime(outputPath, document.format === 'pdf' ? 'placeholder\n' : `${document.bodyText}\n`, document.mtimeSeconds);
  }
  const officeOutcome = await writeOfficeDocuments(officeDocuments);
  const officeFailures = new Set(officeOutcome.failedOutputPaths);
  const degradedFormats = new Set<DocumentFormat>();
  const unnormalizedArchives: string[] = [];
  for (const { document, outputPath } of officeDocuments) {
    if (officeFailures.has(outputPath)) {
      degradedFormats.add(document.format);
      // The directory may not exist if the skill never ran.
      writeFileWithMtime(outputPath, `${document.bodyText}\n`, document.mtimeSeconds);
      continue;
    }
    // Not fatal: the corpus is valid, merely not reproducible.
    if (!normalizeArchiveTimestamps(outputPath)) unnormalizedArchives.push(toPosixPath(document.relativePath));
    utimesSync(outputPath, document.mtimeSeconds, document.mtimeSeconds);
  }

  // 2. A real working directory from `vkb init`'s own scaffolding.
  const corpusName = hostile.has('xss') ? XSS_CORPUS_NAME : 'Fixture';
  const { config, projectId, knowledgeBaseDir } = scaffoldWorkingDirectory({ workRoot, corpusName });

  // 3. Register the source (both shapes come from lib/corpus/Source.ts).
  if (options.configShape === 'legacy-source-root') {
    writeLegacyPrivateSourceRoot(projectId, workRoot, sourceRoot, privateRoot);
  } else {
    writePrivateSources(projectId, workRoot, [{ kind: 'folder', path: sourceRoot, mount: '' }], privateRoot);
  }

  // 4. The working copy, produced by vkb's own mirror (which carries the mtimes over).
  const documentsRoot = join(workRoot, config.docs_dir!);
  await mirror(sourceRoot, documentsRoot);

  // 5. Labels, through the real writer.
  const sourceLabels = sourceLabelsFor(options.labels, folderNamesOf(options.folderCount));
  if (sourceLabels) await saveSourceLabels(sourceLabels, join(workRoot, '.vkb', 'labels.json'));

  // 6. Extractions and the manifest, typed as the readers' own `Manifest`.
  const extractedRoot = join(knowledgeBaseDir, EXTRACTION_DIRECTORY_BASENAME);
  const manifest: Manifest = { files: {}, last_sync: `${options.dateRangeEnd}T00:00:00` };
  for (const document of documents) {
    const extractionPath = join(extractedRoot, document.relativePath, EXTRACTION_TEXT_BASENAME);
    writeFileWithMtime(extractionPath, extractionTextFor(document).split('\n').join(lineEnding), document.mtimeSeconds);
    const bytes = readFileSync(join(documentsRoot, document.relativePath));
    const record: ManifestRecord = {
      path:    toPosixPath(document.relativePath),
      sha256:  createHash('sha256').update(bytes).digest('hex'),
      size:    bytes.byteLength,
      mtime:   new Date(document.mtimeSeconds * 1000).toISOString().replace(/\.\d+Z$/, ''),
      version: 1,
      history: [{
        version: 1, sha256: createHash('sha256').update(bytes).digest('hex'), seen: document.date, summarized: options.cards !== 'none' 
      }],
    };
    manifest.files[record.path] = record;
  }
  writeFileSync(join(knowledgeBaseDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  // The changelog the sync would have appended; without it the next sync reports every document as
  // an entry an interrupted sync never wrote.
  const changelogEvents: Event[] = documents.map((document) => ({
    ts:      `${document.date}T09:00:00.000Z`,
    type:    'new',
    path:    toPosixPath(document.relativePath),
    version: 1,
  }));
  writeFileSync(join(knowledgeBaseDir, 'changelog.jsonl'), changelogEvents.map((event) => JSON.stringify(event)).join('\n') + (changelogEvents.length ? '\n' : ''));

  // 7. Cards, built from the card schema.
  let cardCount = 0;
  if (options.cards !== 'none') {
    for (const document of documents) {
      const documentType = document.format === 'pptx' ? 'slide deck' : 'report';
      const filled = options.cards === 'prose';
      const card = buildFixtureCard({
        title:         document.cardTitle,
        sourceVersion: 1,
        source:        document.citedPath,
        date:          document.date,
        purpose:       filled ? (options.cardBodySize > 0 ? 'x'.repeat(options.cardBodySize) : `This ${documentType} sets out the ${document.bodyText}.`) : '',
        keyPoints:     filled
          ? [
            '- The forecast rose by twelve percent against the prior quarter.',
            '- The board asked for a revised schedule before the March meeting.',
            '- Sam Example chairs the programme board and owns the forecast.',
            '- The board approved the revised forecast and asked for a follow-up review.',
          ].join('\n')
          : '',
      });
      const serialized = `${JSON.stringify(card, null, 2)}\n`.split('\n').join(lineEnding);
      writeFileWithMtime(join(knowledgeBaseDir, config.summaries_dir!, `${document.folder}/${document.stem}${CARD_FILE_EXTENSION}`), serialized, document.mtimeSeconds);
      cardCount++;
    }
  }

  // 8. Last, because every earlier step writes: take the `umask` out. The private registry keeps
  //    `~/.vkb`'s real 0700/0600 shape.
  normalizeFileModes(targetDirectory, 0o755, 0o644, privateRoot);
  normalizeFileModes(privateRoot, 0o700, 0o600);

  return {
    targetDirectory,
    workRoot,
    sourceRoot,
    privateRoot,
    projectId,
    documentCount:    documents.length,
    cardCount,
    degradedFormats:  [...degradedFormats],
    degradationCause: officeOutcome.cause,
    unnormalizedArchives,
  };
}

/** Deliberately absent from `vkb --help` and shell completion: it is for vkb's own tests and repros. */
export async function runFixtureCommand(commandArguments: readonly string[]): Promise<void> {
  const subcommand = commandArguments[0];
  if (subcommand !== 'new') {
    console.error(subcommand ? `Unknown subcommand: "${subcommand}".` : '');
    console.error(FIXTURE_USAGE);
    process.exit(1);
  }
  let options: FixtureOptions;
  try {
    options = parseFixtureArguments(commandArguments.slice(1));
  } catch (error) {
    console.error(error instanceof FixtureArgumentError ? error.message : String(error));
    console.error(`\n${FIXTURE_USAGE}`);
    process.exit(1);
  }
  let result: FixtureResult;
  try {
    result = await buildFixture(options);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  console.log(`Fixture built: ${result.targetDirectory}`);
  console.log(`  work root:    ${result.workRoot}   (project id ${result.projectId})`);
  console.log(`  source tree:  ${result.sourceRoot}`);
  console.log(`  private root: ${result.privateRoot}   (VKB_HOME for this corpus)`);
  console.log(`  ${result.documentCount} document(s), ${result.cardCount} card(s).`);
  if (result.degradedFormats.length) {
    console.log(`  ⚠ ${result.degradedFormats.join(', ')} degraded to plain text.`);
    if (result.degradationCause === 'script-missing') {
      console.log(`    The office-xml skill was not found at ${officeXmlScriptPath()} (override with VKB_OFFICE_XML_SCRIPT).`);
    } else if (result.degradationCause === 'runner-missing') {
      console.log(`    The office-xml skill is at ${officeXmlScriptPath()}, but \`uv\` could not be launched to run it.`);
    } else {
      console.log('    The office-xml skill ran and exited non-zero for those documents. Re-run it by hand to see its error:');
      console.log(`      uv run ${officeXmlScriptPath()} <format> <output> …`);
    }
  }
  if (result.unnormalizedArchives.length) {
    console.log(`  ⚠ ${result.unnormalizedArchives.length} document(s) kept their per-entry zip timestamps, so this corpus is not byte-reproducible:`);
    for (const path of result.unnormalizedArchives) console.log(`      ${path}`);
  }
  console.log(`\nRun vkb against it with:  VKB_HOME=${result.privateRoot} vkb --help  (from ${result.workRoot})`);
}
