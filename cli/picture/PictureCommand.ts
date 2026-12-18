/**
 * `vkb picture fill | verify | packet`. The unit of work is the picture key: one description, written
 * once, stored in every folder that places it. `index/pictures.json` is a cache, so every key is
 * confirmed against each folder's own sidecar before writing. The describer never writes a verdict
 * and the verifier never a description; `packet` writes nothing.
 */
import { relative } from 'path';

import { extractionAbsolutePathFor } from '../../lib/content/extraction/ExtractionFiles';
import { readExtractionSidecar }     from '../../lib/content/extraction/ExtractionMeta';
import { unitTextOfExtraction }      from '../../lib/content/extraction/FullText';
import {
  PICTURE_DESCRIPTION_KINDS,
  PICTURE_DESCRIPTION_SCHEMA_VERSION,
  PICTURE_DESCRIPTION_SOURCES,
  contentOfDescriptionForComparison,
  cropPathOf,
  descriptionPathOf,
  isPictureKey,
  isReadableDescription,
  pictureRecordsOf,
  readDescription,
  readStoredDescription,
  validateDescriptionPatch,
  writeDescription,
  type AuthoredPictureDescription,
  type NewerPictureDescription,
  type PictureDescription,
  type PlacedPictureRecord,
  type StoredPictureDescription,
} from '../../lib/content/extraction/PictureStore';
import { pictureIndexEntryFor, readPictureIndex } from '../../lib/pipeline/PictureIndex';
import type { PictureIndexEntry }                 from '../../lib/pipeline/PictureIndex';
import { extractionFolderFor }                    from '../../lib/platform/ExtractionLayout';
import { KB, requireConfig }                      from '../../lib/platform/Paths';
import { toPosixPath }                            from '../../lib/platform/Platform';
import type { ArgumentParser }                    from '../arguments/ArgumentParser';

interface PictureSubcommandUsage {
  readonly usage: string;
  readonly note?: string;
}

/** The subcommands `vkb picture` accepts; the dispatch guard and its refusal read this table. */
const PICTURE_SUBCOMMAND_USAGE = {
  fill:   { usage: 'vkb picture fill "<key>" [--replace]', note: '(the description you wrote, as JSON on stdin)' },
  verify: { usage: 'vkb picture verify "<key>"', note: '(the verifying pass\'s verdict, as JSON on stdin)' },
  packet: { usage: 'vkb picture packet "<key>" ["<key>" …]', note: '(the crop, the record and each placement\'s text)' },
} as const;

type PictureSubcommand = keyof typeof PICTURE_SUBCOMMAND_USAGE;

export const PICTURE_SUBCOMMANDS = Object.keys(PICTURE_SUBCOMMAND_USAGE) as readonly PictureSubcommand[];

function isPictureSubcommand(candidate: string | undefined): candidate is PictureSubcommand {
  return PICTURE_SUBCOMMANDS.includes(candidate as PictureSubcommand);
}

const NOTE_COLUMN_WIDTH = Math.max(
  ...Object.values(PICTURE_SUBCOMMAND_USAGE)
    .map((entry): PictureSubcommandUsage => entry)
    .filter((entry) => entry.note !== undefined)
    .map((entry) => entry.usage.length),
);

const PICTURE_USAGE = PICTURE_SUBCOMMANDS.map((name, index) => {
  const entry: PictureSubcommandUsage = PICTURE_SUBCOMMAND_USAGE[name];
  const line = `${index === 0 ? 'Usage: ' : '       '}${entry.usage}`;
  return entry.note ? `${line.padEnd(line.length - entry.usage.length + NOTE_COLUMN_WIDTH + 1)}${entry.note}` : line;
}).join('\n');

/**
 * A description serves every placement of a key, so it must not describe the picture's role on one
 * slide. On the packet because the packet is what an agent reads.
 */
const DESCRIBER_GROUND_RULE =
  'Describe the PICTURE, never its role in the document: this one description is spliced at every ' +
  'placement of this key, in this document and in every other document that holds it.';

/** Said instead of "no document places this key" when the index cannot be read at all. */
const UNREADABLE_PICTURE_INDEX = 'The picture index is missing or was written by another vkb version';

const UNANCHORED_UNIT_TEXT_LIMIT = 4_000;

export async function pictureCommand(commandArguments: ArgumentParser): Promise<void> {
  const { positionals, rejectExtraPositionals } = commandArguments;
  requireConfig();
  const [subcommand, ...keyArguments] = positionals();
  if (!isPictureSubcommand(subcommand)) {
    console.error(PICTURE_USAGE);
    console.error('\n  A key is the 64-character sha256 a sidecar\'s pictureRecords state; `vkb new` lists the ones awaiting work.');
    process.exit(1);
  }
  if (subcommand === 'packet') {
    commandArguments.rejectUnknownOptions(['json'], PICTURE_SUBCOMMAND_USAGE.packet.usage);
    await picturePacketCommand(commandArguments, keyArguments);
    return;
  }
  rejectExtraPositionals(2, PICTURE_SUBCOMMAND_USAGE[subcommand].usage);
  commandArguments.rejectUnknownOptions(subcommand === 'fill' ? ['replace', 'json'] : ['json'], PICTURE_SUBCOMMAND_USAGE[subcommand].usage);
  if (subcommand === 'fill') {
    await pictureFillCommand(commandArguments, keyArguments[0]);
    return;
  }
  await pictureVerifyCommand(commandArguments, keyArguments[0]);
}


interface PlacingDocument {
  documentPath: string;
  folder:       string;
  existing:     StoredPictureDescription | null;
}

/**
 * The documents placing this key, confirmed against their sidecars; exits rather than returning none,
 * telling a key nothing places (a typo) from a stale index (one `vkb index` away).
 */
async function placingDocumentsOf(key: string, action: string): Promise<PlacingDocument[]> {
  if (!isPictureKey(key)) {
    console.error(`Not a picture key: "${key}".`);
    console.error('  A key is 64 lower-case hex characters — the `sha256` of a sidecar\'s pictureRecords entry.');
    process.exit(1);
  }
  const entry = await pictureIndexEntryFor(key);
  if (!entry) {
    // Null for both a key nothing places and an unreadable index; only the second is asked again here.
    if (!(await readPictureIndex())) {
      console.error(`${UNREADABLE_PICTURE_INDEX}, so ${key} cannot be looked up — nothing was ${action}.`);
      console.error('  Run `vkb index` to rebuild it from what is on disk, then run this command again.');
      process.exit(1);
    }
    console.error(`No document in this corpus places the picture ${key} — nothing was written.`);
    console.error('  The picture index is rebuilt by `vkb sync` and `vkb index`; run one if this picture is new.');
    process.exit(1);
  }
  const placing: PlacingDocument[] = [];
  for (const documentPath of entry.folders) {
    const sidecar = await readExtractionSidecar(documentPath);
    if (!pictureRecordsOf(sidecar).some((record) => record.key === key)) continue;
    const folder = extractionFolderFor(documentPath);
    placing.push({ documentPath, folder, existing: await readStoredDescription(folder, key) });
  }
  if (!placing.length) {
    console.error(`The picture index names ${entry.folders.length} document(s) for ${key}, and none of their sidecars states it — nothing was ${action}.`);
    console.error('  The index is a cache and the folders are the truth: run `vkb index` to rebuild it from what is on disk.');
    process.exit(1);
  }
  refuseCopiesANewerVkbWrote(placing, key, action);
  return placing;
}

/**
 * Exit 1 when any copy was written by a newer vkb: retryable after upgrading, and this build could
 * only write a shorter description over it.
 */
function refuseCopiesANewerVkbWrote(placing: readonly PlacingDocument[], key: string, action: string): void {
  const newer = placing.filter((document) => document.existing !== null && !isReadableDescription(document.existing));
  if (!newer.length) return;
  const versions = [...new Set(newer.map((document) => (document.existing as NewerPictureDescription).schemaVersion))].sort();
  console.error(
    `${newer.length} stored copy/copies of ${key} state schema version ${versions.join(', ')}, and this vkb writes ` +
      `version ${PICTURE_DESCRIPTION_SCHEMA_VERSION} — nothing was ${action}.`,
  );
  console.error('  A newer vkb wrote them. Reading one as absent would overwrite somebody\'s description with a shorter one.');
  for (const document of newer) console.error(`  ${document.documentPath}`);
  console.error('\n  Upgrade vkb, or remove the file if you are certain it is not wanted.');
  process.exit(1);
}

function readableCopiesOf(placing: readonly PlacingDocument[]): PictureDescription[] {
  return placing
    .map((document) => document.existing)
    .filter((existing): existing is PictureDescription => existing !== null && isReadableDescription(existing));
}

function authoredContentOf(description: PictureDescription): string {
  return JSON.stringify([description.kind, description.description, description.text, description.describedFrom]);
}

/**
 * Exit 2 when the stored copies disagree. Both writers check: a verify packet is built from one copy,
 * so a verdict must never be stamped onto a different reading.
 */
function refuseDisagreeingCopies(placing: readonly PlacingDocument[], key: string): void {
  const existingDescriptions = readableCopiesOf(placing);
  if (new Set(existingDescriptions.map(authoredContentOf)).size <= 1) return;
  console.error(`The ${existingDescriptions.length} stored copies of ${key} do not say the same thing — nothing was written.`);
  console.error('  Every copy of a key is one description by construction, so two readings mean two describers were handed one picture.');
  for (const document of placing) {
    const { existing } = document;
    if (existing === null || !isReadableDescription(existing)) continue;
    console.error(`  ${document.documentPath}: [${existing.kind}] ${firstLineOf(existing.description)}`);
  }
  console.error('\n  Look at the crop, decide which reading is right, and re-run `vkb picture fill` with --replace to write it over all of them.');
  // Exit 2 means a person must settle it; a fan-out may retry a 1, never a 2.
  process.exit(2);
}

/**
 * Exit 1 when `fill` is handed the exact words a check judged NOT sound — they would keep the
 * rejection and loop on the describe list. A person who disagrees records a verdict with `verify`.
 */
function refuseTheWordsACheckRejected(placing: readonly PlacingDocument[], key: string, authored: AuthoredPictureDescription): void {
  const authoredWords = contentOfDescriptionForComparison(authored);
  const rejectedWordsResent = readableCopiesOf(placing).some(
    (existing) => existing.verified?.sound === false && contentOfDescriptionForComparison(existing) === authoredWords,
  );
  if (!rejectedWordsResent) return;
  console.error(`These are the words a check judged NOT sound for ${key} — nothing was written.`);
  console.error(`  Re-read the crop and write a fresh description; \`vkb picture packet "${key}"\` shows what did not hold.`);
  console.error(`  A person who disagrees with the checker records their own verdict with \`vkb picture verify "${key}"\`.`);
  process.exit(1);
}

function displayPathOf(absolutePath: string): string {
  return toPosixPath(relative(KB, absolutePath));
}

/** `fill` and `verify` both answer `--json` with this shape. */
function reportAsJson(key: string, documentPaths: string[], droppedVerification: boolean): void {
  console.log(JSON.stringify({ key, folders: documentPaths, dropped_verification: droppedVerification }, null, 1));
}


/**
 * `vkb picture fill "<key>"` — store a description in every folder that places the key. Refuses
 * disagreeing copies (exit 2; `--replace` is a person settling them) and rejected words (exit 1).
 * Drops `verified` when the words change; the decision is made once for the key, so every copy stays
 * byte-identical. `describedAt` is stamped here, never sent.
 */
async function pictureFillCommand(commandArguments: ArgumentParser, keyArgument: string | undefined): Promise<void> {
  const { flag } = commandArguments;
  if (!keyArgument) {
    console.error(`Usage: ${PICTURE_SUBCOMMAND_USAGE.fill.usage}`);
    console.error(
      `         { "kind": ${PICTURE_DESCRIPTION_KINDS.join('|')},\n` +
        '           "description": "what the picture shows and what it says",\n' +
        '           "text": "the words legible in it, verbatim — \'\' when it carries none",\n' +
        `           "describedFrom": ${PICTURE_DESCRIPTION_SOURCES.join('|')} }`,
    );
    process.exit(1);
  }
  const key = keyArgument.trim().toLowerCase();
  const patch = await readPatchFromStandardInput('the description you wrote');
  const { description: authored, problems, ignored } = validateDescriptionPatch(patch);
  if (!authored) {
    console.error(`That description of ${key} is not usable — nothing was written:`);
    for (const problem of problems) console.error(`  ${problem.location}: ${problem.message}`);
    process.exit(1);
  }

  const placing = await placingDocumentsOf(key, 'written');
  if (!flag('replace')) refuseDisagreeingCopies(placing, key);
  refuseTheWordsACheckRejected(placing, key, authored);

  // The verdict survives only if every stored copy already said exactly these words.
  const existingDescriptions = readableCopiesOf(placing);
  const everyCopySaysThis =
    existingDescriptions.length > 0 &&
    existingDescriptions.every((existing) => contentOfDescriptionForComparison(existing) === contentOfDescriptionForComparison(authored));
  const keptVerification = everyCopySaysThis
    ? existingDescriptions.find((existing) => existing.verified !== null)?.verified ?? null
    : null;
  const droppedVerification = !everyCopySaysThis && existingDescriptions.some((existing) => existing.verified !== null);

  const description: PictureDescription = {
    schemaVersion: PICTURE_DESCRIPTION_SCHEMA_VERSION,
    key,
    kind:          authored.kind,
    description:   authored.description,
    text:          authored.text,
    describedFrom: authored.describedFrom,
    describedAt:   new Date().toISOString(),
    verified:      keptVerification,
  };
  const written: string[] = [];
  for (const document of placing) {
    await writeDescription(document.folder, description);
    written.push(document.documentPath);
  }

  if (flag('json')) {
    reportAsJson(key, written, droppedVerification);
    return;
  }
  console.log(`Description stored for ${key}  [${authored.kind}, from the ${authored.describedFrom}]`);
  for (const documentPath of written) console.log(`  ${displayPathOf(descriptionPathOf(extractionFolderFor(documentPath), key))}  — ${documentPath}`);
  if (ignored.length) console.log(`  Ignored (stamped by this command, not yours to write): ${ignored.join(', ')}`);
  if (droppedVerification) {
    console.log(
      '  ⚠ the verification was dropped from every copy: the description or the legible text changed,' +
        ' so the verdict no longer describes what is stored.',
    );
    console.log(`    Re-verify it: \`vkb picture verify "${key}"\`.`);
  }
}


/**
 * `vkb picture verify "<key>"` — the only writer of `verified`. Refuses a key nobody described and
 * copies that disagree (exit 2, with no `--replace`), and writes into every folder that places the key.
 */
async function pictureVerifyCommand(commandArguments: ArgumentParser, keyArgument: string | undefined): Promise<void> {
  const { flag } = commandArguments;
  if (!keyArgument) {
    console.error(`Usage: ${PICTURE_SUBCOMMAND_USAGE.verify.usage}`);
    console.error('         { "sound": true, "unresolved": ["what the pass could not settle"] }');
    process.exit(1);
  }
  const key = keyArgument.trim().toLowerCase();
  const verdict = await readPatchFromStandardInput('the verdict you reached');
  const { sound } = verdict;
  if (typeof sound !== 'boolean') {
    console.error('`sound` is required and is a boolean: true when the description holds up against the picture, false when it does not.');
    process.exit(1);
  }
  const statedUnresolved = verdict['unresolved'];
  if (statedUnresolved !== undefined && (!Array.isArray(statedUnresolved) || statedUnresolved.some((entry) => typeof entry !== 'string'))) {
    console.error('`unresolved` is a list of strings — what the pass could not settle, in your own words. Omit it when there is nothing.');
    process.exit(1);
  }
  const unresolved = (statedUnresolved as string[] | undefined) ?? [];

  const placing = await placingDocumentsOf(key, 'recorded');
  const described = readableCopiesOf(placing);
  if (!described.length) {
    console.error(`Nothing has described ${key} yet, so there is no reading to verify — nothing was recorded.`);
    console.error(`  Describe it first: \`vkb picture packet "${key}"\`, then \`vkb picture fill "${key}"\`.`);
    process.exit(1);
  }
  refuseDisagreeingCopies(placing, key);

  // The copies agree by the check above; one is taken whole so the bytes stay identical.
  const verified: PictureDescription = { ...described[0]!, verified: { sound, unresolved, verifiedAt: new Date().toISOString() } };
  const written: string[] = [];
  for (const document of placing) {
    await writeDescription(document.folder, verified);
    written.push(document.documentPath);
  }

  if (flag('json')) {
    // Present though false, so `--json` has one shape on both paths.
    reportAsJson(key, written, false);
    return;
  }
  console.log(`Verdict recorded for ${key}: ${sound ? 'sound' : 'NOT sound'}${unresolved.length ? `, ${unresolved.length} thing(s) unresolved` : ''}.`);
  for (const documentPath of written) console.log(`  ${documentPath}`);
  const suppliedADescription = placing.filter((document) => document.existing === null).length;
  if (suppliedADescription) {
    console.log(`  ${suppliedADescription} of them held no description and now hold the same one — every copy of a key is one description.`);
  }
  if (!sound) console.log('  The join keeps an unsound block so a reader can see what was rejected, and the index leaves it out.');
}


interface PicturePlacementReport {
  documentPath:      string;
  anchor:            string | null;
  unitText:          string;
  /** True when the document has no anchors and the text was cut to `UNANCHORED_UNIT_TEXT_LIMIT`. */
  unitTextTruncated: boolean;
}

/** One key's half of the packet, in both printed forms. */
export interface PicturePacketSection {
  key:     string;
  /** False when no document places the key — the command's one non-zero exit. */
  placed:  boolean;
  asJson:  Record<string, unknown>;
  /** The human form, without the separators between keys. */
  printed: string;
}

/**
 * One key's packet section — the unit text is for legibility only. Also embedded by
 * `cli/batch/BatchCommand.ts`, so a batch prompt is the same characters the command prints.
 * `resolvedEntry` only saves re-reading the index per key. A key judged NOT sound carries the
 * rejected reading and the checker's notes, read from the folders.
 */
export async function buildPicturePacketSection(
  keyArgument: string,
  resolvedEntry?: PictureIndexEntry,
): Promise<PicturePacketSection> {
  const key = keyArgument.trim().toLowerCase();
  const entry = isPictureKey(key) ? (resolvedEntry ?? await pictureIndexEntryFor(key)) : null;
  if (!entry) {
    // An unreadable index is told apart from a key it does not hold.
    const indexUnreadable = isPictureKey(key) && (await readPictureIndex()) === null;
    return {
      key,
      placed:  false,
      asJson:  { key, placed: false },
      printed: indexUnreadable
        ? `■ ${key}\n  ${UNREADABLE_PICTURE_INDEX}, so this picture cannot be looked up. Run \`vkb index\` to rebuild it.`
        : `■ ${key}\n  No document in this corpus places this picture. The index is rebuilt by \`vkb sync\` and \`vkb index\`.`,
    };
  }

  const placements: PicturePlacementReport[] = [];
  const placingDocumentPaths: string[] = [];
  let record: PlacedPictureRecord | null = null;
  for (const documentPath of entry.folders) {
    const sidecar = await readExtractionSidecar(documentPath);
    const recordsHere = pictureRecordsOf(sidecar).filter((candidate) => candidate.key === key);
    if (!recordsHere.length) continue;
    placingDocumentPaths.push(documentPath);
    record ??= recordsHere[0]!;
    const extractionText = await Bun.file(extractionAbsolutePathFor(documentPath)).text().catch(() => '');
    for (const placement of recordsHere) {
      placements.push({ documentPath, anchor: placement.anchor, ...unitTextOf(extractionText, placement.anchor) });
    }
  }

  // The crop is in the first placing folder; a key never listed for description may have none.
  const cropPath = entry.folders.length ? cropPathOf(extractionFolderFor(entry.folders[0]!), key) : null;
  const cropExists = cropPath !== null && (await Bun.file(cropPath).exists());
  const rejected = await rejectedReadingOf(placingDocumentPaths, key);

  const lines: string[] = [];
  lines.push(`■ ${key}`);
  lines.push(`  crop: ${cropExists ? displayPathOf(cropPath!) : '(no crop)'}`);
  lines.push(
    `  ${record?.kind ?? 'unknown'}${describeCoverage(record?.coverage ?? null)}, placed in ${entry.documentCount} document(s)` +
      `${describedStateOf(entry, rejected)}`,
  );
  lines.push(`  ${DESCRIBER_GROUND_RULE}`);
  if (rejected) lines.push(...rejectedReadingLines(rejected));
  for (const placement of placements) {
    lines.push('');
    lines.push(`  ${placement.documentPath} — ${placement.anchor ?? '(the whole document; it has no anchors)'}`);
    const unitText = placement.unitText.trim();
    lines.push(unitText ? indent(unitText) : '    (no text on this unit)');
    if (placement.unitTextTruncated) {
      lines.push(`    … cut at ${UNANCHORED_UNIT_TEXT_LIMIT} characters: the document is unpaginated, so this is its opening rather than the picture's own unit.`);
    }
  }

  return {
    key,
    placed: true,
    asJson: {
      key,
      placed:        true,
      kind:          record?.kind ?? null,
      coverage:      record?.coverage ?? null,
      cropPath:      cropExists ? displayPathOf(cropPath!) : null,
      described:     entry.described,
      verified:      entry.verified,
      documentCount: entry.documentCount,
      groundRule:    DESCRIBER_GROUND_RULE,
      rejected,
      placements,
    },
    printed: lines.join('\n'),
  };
}

interface RejectedReading {
  description: string;
  text:        string;
  unresolved:  string[];
}

/**
 * The first copy carrying `sound: false` in any placing folder, since the index ORs `unsound` across
 * folders; stopping at the first readable copy could miss it.
 */
async function rejectedReadingOf(placingDocumentPaths: readonly string[], key: string): Promise<RejectedReading | null> {
  for (const documentPath of placingDocumentPaths) {
    const stored = await readDescription(extractionFolderFor(documentPath), key);
    if (stored?.verified?.sound !== false) continue;
    return { description: stored.description, text: stored.text, unresolved: stored.verified.unresolved };
  }
  return null;
}

/** The rejection comes first, because it is what the describer acts on. */
function describedStateOf(entry: PictureIndexEntry, rejected: RejectedReading | null): string {
  if (rejected) return ', described and judged NOT sound';
  if (!entry.described) return '';
  return `, described${entry.verified ? ' and verified' : ', not yet verified'}`;
}

/** The rejected words are labelled on every line, so an agent looking for text to write does not copy them. */
function rejectedReadingLines(rejected: RejectedReading): string[] {
  const legibleText = rejected.text.trim();
  return [
    '',
    '  REJECTED — a checker judged the stored description of this picture NOT sound.',
    '  The rejected description:',
    indent(rejected.description.trim()),
    '  The rejected legible text:',
    legibleText ? indent(legibleText) : '    (none)',
    '  What did not hold:',
    ...(rejected.unresolved.length
      ? rejected.unresolved.map((objection) => `    - ${objection.trim().split('\n').join('\n      ')}`)
      : ['    (the checker gave no reasons)']),
    '  Re-read the crop and write a fresh description — keep nothing of the rejected reading the crop does not show.',
  ];
}

async function picturePacketCommand(commandArguments: ArgumentParser, keyArguments: string[]): Promise<void> {
  const { flag } = commandArguments;
  if (!keyArguments.length) {
    console.error(`Usage: ${PICTURE_SUBCOMMAND_USAGE.packet.usage}`);
    console.error('       As many keys as you have: one call reads each document\'s sidecar and text once.');
    process.exit(1);
  }
  const wantsJson = flag('json');
  const sections: Record<string, unknown>[] = [];
  const printed: string[] = [];
  let anyKeyUnplaced = false;

  for (const keyArgument of keyArguments) {
    const section = await buildPicturePacketSection(keyArgument);
    if (!section.placed) anyKeyUnplaced = true;
    sections.push(section.asJson);
    printed.push(section.printed);
  }

  if (wantsJson) console.log(JSON.stringify({ schemaVersion: 1, pictures: sections }, null, 1));
  else console.log(printed.join('\n\n---\n\n'));
  // Non-zero when a key could not be placed, as `vkb context` does for a scope matching nothing.
  if (anyKeyUnplaced) process.exit(1);
}

/**
 * One unit's text, from the join's own split (`unitTextOfExtraction`), so a PDF page carries no
 * trailing `\f`. A document with no anchors gets its opening instead, flagged as cut.
 */
function unitTextOf(extractionText: string, anchor: string | null): { unitText: string; unitTextTruncated: boolean } {
  if (!extractionText) return { unitText: '', unitTextTruncated: false };
  const unitText = anchor === null ? null : unitTextOfExtraction(extractionText, anchor);
  if (unitText === null) {
    return {
      unitText:          extractionText.slice(0, UNANCHORED_UNIT_TEXT_LIMIT),
      unitTextTruncated: extractionText.length > UNANCHORED_UNIT_TEXT_LIMIT,
    };
  }
  return { unitText, unitTextTruncated: false };
}

/** Unmeasured coverage is said in words, not omitted, which would read as "too small". */
function describeCoverage(coverage: number | null): string {
  return coverage === null ? ', coverage unmeasured' : `, ${(coverage * 100).toFixed(1)}% of its unit`;
}

function indent(text: string): string {
  return text.split('\n').map((line) => `    ${line}`).join('\n');
}

function firstLineOf(text: string): string {
  return text.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? '';
}


/**
 * The JSON object on stdin, refusing nothing piped, non-JSON and non-objects. A deliberate copy of
 * `cli/card/CardCommand.ts`'s reader, to keep the card stack off this command's import path.
 */
async function readPatchFromStandardInput(whatIsExpected: string): Promise<Record<string, unknown>> {
  const patchText = await new Response(Bun.stdin.stream()).text();
  if (!patchText.trim()) {
    console.error(`Nothing on stdin. Pipe ${whatIsExpected} as a JSON object.`);
    process.exit(1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(patchText);
  } catch (error) {
    console.error(`That is not valid JSON: ${(error as Error).message}`);
    process.exit(1);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error(`That is valid JSON but not an object: pipe ${whatIsExpected} as \`{ … }\`, not ${Array.isArray(parsed) ? 'an array' : JSON.stringify(parsed)}.`);
    process.exit(1);
  }
  return parsed as Record<string, unknown>;
}
