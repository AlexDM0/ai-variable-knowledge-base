/**
 * `vkb card new | fill | packet | move`. `card fill`'s stdin patch is the one way an agent writes a
 * card, so a malformed patch is refused here with a field path.
 */
import { existsSync } from 'fs';
import {
  extname,
  isAbsolute,
  join,
  relative
} from 'path';
import { extractionAbsolutePathFor, extractionExists } from '../../lib/content/extraction/ExtractionFiles';
import { EXTRACTABLE_EXTENSIONS }                      from '../../lib/content/extraction/ExtractionMeta';
import { isImageDocument }                             from '../../lib/content/extraction/ImageReading';
import { findManifestRecord, loadManifest }            from '../../lib/corpus/Manifest';
import {
  checkScaffoldPreconditions,
  migrateCardForRename,
  scaffoldCard,
  stampCardAsAdopted
} from '../../lib/knowledge/card/Card';
import { loadCard, saveCard } from '../../lib/knowledge/card/CardIo';
import {
  isStubCard,
  normalizeLanguageTag,
  RETIRED_CARD_FIELDS,
  validateCardDocument,
  type CardDocument
} from '../../lib/knowledge/card/CardSchema';
import {
  CORPUS_CONFIG,
  DOCS,
  KB,
  WORK_ROOT,
  requireConfig
} from '../../lib/platform/Paths';
import { toPosixPath }               from '../../lib/platform/Platform';
import type { ArgumentParser }       from '../arguments/ArgumentParser';
import { requireCorpusRelativePath } from '../arguments/CorpusPathArgument';

interface CardSubcommandUsage {
  /** The string a refusal about this subcommand alone quotes. */
  readonly usage: string;
  /** Only in the combined listing. */
  readonly note?: string;
}

/**
 * The subcommands `vkb card` accepts. Load-bearing: the dispatch guard, the refusal listing and each
 * branch's usage all read this table, so the completion drift check cannot pass on a stale list.
 */
const CARD_SUBCOMMAND_USAGE = {
  new:    { usage: 'vkb card new "<relpath under the working copy>"' },
  fill:   { usage: 'vkb card fill "<card path>"', note: '(the written fields as JSON on stdin)' },
  packet: {
    usage: 'vkb card packet "<card path>"',
    note:  '(everything needed to write the card, in one read; --part N continues it)',
  },
  move: { usage: 'vkb card move "<old relpath>" "<new relpath>"' },
} as const;

/**
 * What `vkb card verify` and `vkb batch prepare verify` answer: a card is a search signal, so nothing
 * verifies it. Still recognised, so a script is told why rather than shown the listing.
 */
export const CARDS_ARE_NOT_VERIFIED =
  'Cards are not verified: a card is a search signal that ranks documents in `vkb search`, never a source to check or to cite.';

type CardSubcommand = keyof typeof CARD_SUBCOMMAND_USAGE;

export const CARD_SUBCOMMANDS = Object.keys(CARD_SUBCOMMAND_USAGE) as readonly CardSubcommand[];

function isCardSubcommand(candidate: string | undefined): candidate is CardSubcommand {
  return CARD_SUBCOMMANDS.includes(candidate as CardSubcommand);
}

/** The column notes start at: one past the longest usage that has a note (`move` has none). */
const NOTE_COLUMN_WIDTH = Math.max(
  ...Object.values(CARD_SUBCOMMAND_USAGE)
    .map((entry): CardSubcommandUsage => entry)
    .filter((entry) => entry.note !== undefined)
    .map((entry) => entry.usage.length),
);

/** The listing printed for an unplaceable word, and by `vkb card new` with no document. */
const CARD_USAGE = CARD_SUBCOMMANDS.map((name, index) => {
  // Widened: `as const` gives the note-less entry a type without a `note` key.
  const entry: CardSubcommandUsage = CARD_SUBCOMMAND_USAGE[name];
  const line = `${index === 0 ? 'Usage: ' : '       '}${entry.usage}`;
  return entry.note ? `${line.padEnd(line.length - entry.usage.length + NOTE_COLUMN_WIDTH + 1)}${entry.note}` : line;
}).join('\n');

/** An absolute card path, or exit having said why; shared by `card fill` and `card packet`. */
function resolveExistingCardPath(cardPathArgument: string): string {
  const absoluteCardPath = isAbsolute(cardPathArgument) ? cardPathArgument : join(KB, cardPathArgument);
  if (existsSync(absoluteCardPath)) return absoluteCardPath;
  console.error(`No card at ${absoluteCardPath}`);
  // A kb dir prefixed by hand onto an already-resolved path doubles the segment; say so when that is it.
  const kbDirectoryPrefix = `${CORPUS_CONFIG.kb_dir}/`;
  const strippedArgument = toPosixPath(cardPathArgument).startsWith(kbDirectoryPrefix)
    ? toPosixPath(cardPathArgument).slice(kbDirectoryPrefix.length)
    : null;
  if (strippedArgument && existsSync(join(KB, strippedArgument))) {
    console.error(`  Card paths are relative to the knowledge base — did you mean "${strippedArgument}"?`);
  }
  console.error('  `vkb new` prints the path of every card that needs prose; `vkb card new "<relpath>"` scaffolds a missing one.');
  process.exit(1);
}

/** `JSON.parse` accepts `null`, `5` and `[]`, so anything but an object is refused here. */
async function readJsonObjectFromStandardInput(whatIsExpected: string): Promise<Record<string, unknown>> {
  const text = await new Response(Bun.stdin.stream()).text();
  if (!text.trim()) {
    console.error(`Nothing on stdin. Pipe ${whatIsExpected} as a JSON object.`);
    process.exit(1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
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

/**
 * The two retired fields that never held prose, each with where its answer comes from now; every
 * other retired field is reported as prose that belongs elsewhere. A `Map`, because an object literal
 * would also answer for `constructor` and `toString`.
 */
const REASON_A_RETIRED_FIELD_IS_NO_LONGER_STORED = new Map<string, string>([
  ['type', 'the kind of document is worked out from the path wherever a card is shown.'],
  ['scaffold', 'whether a card is still an unfilled scaffold is read off its prose.'],
]);

/** Reported per field; the no-op half names the object form, the only way to replace unconditionally. */
function outcomeOfANormalizedField(field: string, theCardAlreadySaysIt: boolean, objectForm: string): string {
  return theCardAlreadySaysIt
    ? `${field} left as it stood — the card already says it; send ${objectForm} to replace`
    : `${field} stored in the schema's object shape`;
}

/**
 * Whether the stored text already says the sent string on token boundaries (Unicode-aware). A coarser
 * date the text states counts as said; `{"text": …}` replaces unconditionally.
 */
const ALPHANUMERIC_CHARACTER = /[\p{L}\p{N}]/u;

function textStatesTheString(storedText: string, sentText: string): boolean {
  if (sentText === '') return false;
  for (let occursAt = storedText.indexOf(sentText); occursAt !== -1; occursAt = storedText.indexOf(sentText, occursAt + 1)) {
    const characterBefore = storedText[occursAt - 1];
    const characterAfter = storedText[occursAt + sentText.length];
    const opensOnABoundary = characterBefore === undefined || !ALPHANUMERIC_CHARACTER.test(characterBefore);
    const closesOnABoundary = characterAfter === undefined || !ALPHANUMERIC_CHARACTER.test(characterAfter);
    if (opensOnABoundary && closesOnABoundary) return true;
  }
  return false;
}

/**
 * The highest manifest version among the card's sources, or null (having printed why) if any source
 * does not resolve.
 */
async function currentSourceVersionOfCard(card: CardDocument, commandLabel: string): Promise<number | null> {
  const manifest = await loadManifest();
  const unresolvedSources = card.sources.filter((source) => {
    const record = findManifestRecord(manifest, source);
    return record === undefined || record.status === 'deleted';
  });
  if (unresolvedSources.length || card.sources.length === 0) {
    console.error(`${commandLabel}: this card cannot be stamped current — nothing was written.`);
    for (const source of unresolvedSources) console.error(`  not an active document in the manifest: ${source}`);
    if (card.sources.length === 0) console.error('  the card names no source document.');
    return null;
  }
  return Math.max(...card.sources.map((source) => findManifestRecord(manifest, source)!.version));
}

/**
 * Sources a restamp would claim were re-read but that have no extraction (an image's extraction is
 * its reading). A format vkb never extracts does not count, or its card could never be cleared.
 */
async function sourcesThatShouldHaveAnExtractionAndDoNot(card: CardDocument): Promise<string[]> {
  const missing: string[] = [];
  for (const source of card.sources) {
    const hasAnExtractor = EXTRACTABLE_EXTENSIONS.has(extname(source).toLowerCase()) || isImageDocument(source);
    if (hasAnExtractor && !(await extractionExists(source))) missing.push(source);
  }
  return missing;
}

/**
 * `vkb card fill "<card path>"` — write the authored fields and nothing else. Derived fields
 * (`sources`, `sourceVersion`, `confidential.markers`) are ignored if sent; the merged card is
 * validated before anything is written. A named field is replaced whole (`confidential` merges); an
 * omitted one is left alone. `--restamp` sets the version to the manifest's current one.
 */
async function cardFillCommand(commandArguments: ArgumentParser, cardPathArgument: string | undefined): Promise<void> {
  const { flag } = commandArguments;
  requireConfig();
  if (!cardPathArgument) {
    console.error('Usage: vkb card fill "<card path>" [--restamp]   — the fields you wrote, as a JSON object on stdin');
    console.error('       The card path is the one `vkb new` prints; relative to the knowledge base or absolute.');
    console.error('       --restamp records that you re-read the card against the document as it is now.');
    process.exit(1);
  }
  const absoluteCardPath = resolveExistingCardPath(cardPathArgument);
  const patch = await readJsonObjectFromStandardInput('the fields you wrote');

  // Refused in one line rather than the loader's stack trace.
  const card = await loadCard(absoluteCardPath).catch(() => null);
  if (!card) {
    console.error(
      `The card at ${toPosixPath(relative(KB, absoluteCardPath))} does not load, so there is nothing to fill — ` +
        '`vkb lint` reports it as `card-unreadable` and names what it refuses. Repair that file; never write a second card beside it.',
    );
    process.exit(1);
  }
  // Kept for `--restamp`'s question: did the re-read change either prose field?
  const storedPurpose = card.purpose;
  const storedKeyPoints = card.keyPoints;
  // Everything else is derived, and accepting it would let a patch restamp a card unread.
  const authoredFields = [
    'title',
    // Authored: a file's properties date the file, not the document.
    'date',
    // Prefilled by detection, which loses on a deck of product names.
    'language',
    'purpose',
    'keyPoints',
    // `null` withdraws an estimate; omitting the field leaves it alone.
    'quality',
    'status',
  ] as const;
  // `date` and `status` often arrive as bare strings, which are unambiguous, so they are normalised.
  // A bare string the stored text already states (`textStatesTheString`) is a no-op, so a reader's
  // reasoning beside a date survives; `''` never counts, being the way to withdraw a date.
  const normalizedShapes: string[] = [];
  if (typeof patch['date'] === 'string') {
    const dateText = patch['date'].trim();
    const storedDateText = card.date.text.trim();
    const theCardAlreadySaysIt = storedDateText === dateText || textStatesTheString(storedDateText, dateText);
    if (theCardAlreadySaysIt) delete patch['date'];
    else patch['date'] = { text: dateText };
    normalizedShapes.push(outcomeOfANormalizedField('date', theCardAlreadySaysIt, '{"text": …}'));
  }
  if (typeof patch['status'] === 'string') {
    const statusText = patch['status'].trim();
    // Otherwise a no-op patch would overwrite the reader-facing `text`.
    const theCardAlreadySaysIt = card.status.value === statusText;
    if (theCardAlreadySaysIt) delete patch['status'];
    else patch['status'] = { text: statusText, value: statusText };
    normalizedShapes.push(outcomeOfANormalizedField('status', theCardAlreadySaysIt, '{"text": …, "value": …}'));
  }
  // Normalised before validation, which trims and ignores case and so would accept `"  NL  "` as sent.
  if (typeof patch['language'] === 'string') patch['language'] = normalizeLanguageTag(patch['language']);

  const ignored: string[] = [];
  const retiredFieldsThatHeldProse: string[] = [];
  const retiredFieldsNowWorkedOut: { field: string; reason: string }[] = [];
  // Merged, not replaced: `markers` is derived, and a patch holding only `text` must keep `value`.
  if (patch['confidential'] !== undefined) {
    const requested = patch['confidential'];
    if (requested === null || typeof requested !== 'object' || Array.isArray(requested)) {
      console.error('confidential: must be an object holding "text" and/or "value" — nothing was written.');
      process.exit(1);
    }
    const requestedConfidential = requested as Record<string, unknown>;
    const confidentialField = card.confidential as unknown as Record<string, unknown>;
    if (requestedConfidential['text'] !== undefined) confidentialField['text'] = requestedConfidential['text'];
    if (requestedConfidential['value'] !== undefined) confidentialField['value'] = requestedConfidential['value'];
    if (requestedConfidential['markers'] !== undefined) ignored.push('confidential.markers');
    delete patch['confidential'];
  }
  for (const [key, value] of Object.entries(patch)) {
    if ((authoredFields as readonly string[]).includes(key)) {
      (card as unknown as Record<string, unknown>)[key] = value;
      continue;
    }
    const reasonItIsNoLongerStored = REASON_A_RETIRED_FIELD_IS_NO_LONGER_STORED.get(key);
    if (reasonItIsNoLongerStored) retiredFieldsNowWorkedOut.push({ field: key, reason: reasonItIsNoLongerStored });
    else if ((RETIRED_CARD_FIELDS as readonly string[]).includes(key)) retiredFieldsThatHeldProse.push(key);
    else ignored.push(key);
  }

  if (flag('restamp')) {
    const stampedVersion = await currentSourceVersionOfCard(card, '--restamp');
    if (stampedVersion === null) process.exit(1);
    const sourcesWithoutAnExtraction = await sourcesThatShouldHaveAnExtractionAndDoNot(card);
    if (sourcesWithoutAnExtraction.length) {
      console.error('--restamp: nothing this card could have been re-read against exists yet — nothing was written.');
      for (const source of sourcesWithoutAnExtraction) {
        const remedy = isImageDocument(source)
          ? 'an image\'s extraction is its reading, written with `vkb extract fill`'
          : `run \`vkb extract "${source}"\` (or \`vkb sync\`)`;
        console.error(`  no extraction of ${source}: ${remedy}.`);
      }
      process.exit(1);
    }
    card.sourceVersion = stampedVersion;
  }

  const problems = validateCardDocument(card);
  if (problems.length) {
    console.error(`That patch would make ${toPosixPath(relative(KB, absoluteCardPath))} invalid — nothing was written:`);
    for (const problem of problems) console.error(`  ${problem.location || '(card)'}: ${problem.message}`);
    process.exit(1);
  }

  await saveCard(absoluteCardPath, card);
  console.log(`Filled ${toPosixPath(relative(KB, absoluteCardPath))}`);
  if (flag('restamp')) console.log(`  Stamped against source version v${String(card.sourceVersion)} — the version the document is at now.`);
  // A warning, not a refusal: a real re-read may change neither field, but it also looks like `echo '{}'`.
  if (flag('restamp') && card.purpose === storedPurpose && card.keyPoints === storedKeyPoints) {
    console.error(
      '  --restamp: this fill changed neither purpose nor keyPoints, so the stamp records a re-read that found nothing to change in either.',
    );
  }
  if (ignored.length) {
    console.log(`  Ignored (derived from the manifest and the document, not yours to write): ${ignored.join(', ')}`);
    if (ignored.includes('sourceVersion')) console.log('    To move the version forward once you have re-read the card, use --restamp.');
  }
  if (retiredFieldsThatHeldProse.length) {
    console.log(`  Ignored (no longer part of a card, which is a search signal that nothing verifies): ${retiredFieldsThatHeldProse.join(', ')}`);
    console.log('    The people and decisions that matter belong in keyPoints, with their anchors; what a picture');
    console.log('    shows is written once per picture with `vkb picture fill` and reaches you in the joined text.');
  }
  for (const { field, reason } of retiredFieldsNowWorkedOut) {
    console.log(`  Ignored (no card stores it): ${field} — ${reason}`);
  }
  if (normalizedShapes.length) {
    console.log(`  Sent as a bare string: ${normalizedShapes.join(', ')}.`);
  }
  if (isStubCard(card)) console.log('  Still a stub: Purpose and Key points both have to say something.');
}

export async function cardCommand(commandArguments: ArgumentParser): Promise<void> {
  const { positionals, rejectExtraPositionals } = commandArguments;
  const [subcommand, documentPath, secondDocumentPath] = positionals();
  // Before the guard and the working-directory check, so a withdrawn command is not answered as a typo.
  if (subcommand === 'verify') {
    console.error(CARDS_ARE_NOT_VERIFIED);
    process.exit(1);
  }
  requireConfig();
  if (!isCardSubcommand(subcommand)) {
    // Extra positionals first, so an unquoted path with a space is reported as such.
    rejectExtraPositionals(2, CARD_SUBCOMMAND_USAGE.new.usage);
    console.error(CARD_USAGE);
    process.exit(1);
  }
  if (subcommand === 'move') {
    rejectExtraPositionals(3, CARD_SUBCOMMAND_USAGE.move.usage);
    await cardMoveCommand(documentPath, secondDocumentPath);
    return;
  }
  if (subcommand === 'fill') {
    rejectExtraPositionals(2, CARD_SUBCOMMAND_USAGE.fill.usage);
    await cardFillCommand(commandArguments, documentPath);
    return;
  }
  if (subcommand === 'packet') {
    rejectExtraPositionals(2, CARD_SUBCOMMAND_USAGE.packet.usage);
    commandArguments.rejectUnknownOptions(['part'], CARD_SUBCOMMAND_USAGE.packet.usage);
    if (!documentPath) {
      console.error(`Usage: ${CARD_SUBCOMMAND_USAGE.packet.usage}`);
      console.error('       The card path is the one `vkb new` prints; relative to the knowledge base or absolute.');
      process.exit(1);
    }
    const requestedPart = Number(commandArguments.option('part') ?? '1');
    if (!Number.isInteger(requestedPart) || requestedPart < 1) {
      console.error('--part takes a whole number from 1: the packet is cut into parts no tool result can refuse.');
      process.exit(1);
    }
    const { printCardPacket } = await import('./CardPacket');
    await printCardPacket(resolveExistingCardPath(documentPath), requestedPart);
    return;
  }
  if (subcommand !== 'new') {
    // Unreachable while the table is {new, fill, packet, move}: a fifth entry without a branch fails to compile.
    const unhandledSubcommand: never = subcommand;
    throw new Error(`unhandled card subcommand: ${String(unhandledSubcommand)}`);
  }
  rejectExtraPositionals(2, CARD_SUBCOMMAND_USAGE.new.usage);
  if (!documentPath) {
    console.error(CARD_USAGE);
    process.exit(1);
  }
  requireCorpusRelativePath(documentPath);
  const preconditions = await checkScaffoldPreconditions(documentPath);
  if ('reason' in preconditions) {
    console.error(`Cannot scaffold a card: ${preconditions.reason}`);
    console.error(`  ${preconditions.hint}`);
    process.exit(1);
  }
  const result = await scaffoldCard(documentPath, { sourceVersion: preconditions.record.version });
  console.log(`Card scaffolded: ${result.relativeCardPath}`);
  console.log(`  Source:       ${toPosixPath(documentPath)}  (stamped against source version v${result.sourceVersion})`);
  console.log(`  Title:        ${result.prefilled.title}  (the filename stem — rename it in the card if the document calls itself something else)`);
  console.log(`  Confidential: ${result.prefilled.confidential}`);
  // Printed either way: a prefilled code is a guess to confirm, an empty one a field to fill.
  console.log(
    result.prefilled.language
      ? `  Language:     ${result.prefilled.language}  (detected from the extracted text — correct it if it is wrong)`
      : '  Language:     left empty — detection could not judge this document; set it if you can',
  );
  console.log('  Date:         left empty — a card\'s date is one the document itself gives, not the file\'s timestamp');
  // A format with no extractor never gets an extraction, so its card is written from the document itself.
  const hasExtraction = await extractionExists(documentPath);
  const isExtractable = EXTRACTABLE_EXTENSIONS.has(extname(documentPath).toLowerCase());
  console.log(
    hasExtraction
      ? `\nThe prose sections are still placeholders — read ${toPosixPath(relative(WORK_ROOT, extractionAbsolutePathFor(documentPath)))} and write them yourself.`
      : isExtractable
        ? '\nThe prose sections are still placeholders. This document has no extraction yet (see the output of `vkb sync`) —' +
          '\nfix that first: there is nothing to write the card from until it exists.'
        : '\nThe prose sections are still placeholders. vkb has no extractor for this file type, so there will never be an' +
          `\nextraction: read the document itself at ${toPosixPath(relative(WORK_ROOT, join(DOCS, documentPath)))} and write them from that.`,
  );
}

/**
 * Adopt a card for a document that moved and changed, which sync cannot detect. Rewrites the source,
 * moves the card, and stamps it adopted — never current — so `vkb new` and lint keep asking for a re-read.
 */
async function cardMoveCommand(oldDocumentPath: string | undefined, newDocumentPath: string | undefined): Promise<void> {
  if (!oldDocumentPath || !newDocumentPath) {
    console.error(`Usage: ${CARD_SUBCOMMAND_USAGE.move.usage}`);
    process.exit(1);
  }
  requireCorpusRelativePath(oldDocumentPath);
  requireCorpusRelativePath(newDocumentPath);
  const record = findManifestRecord(await loadManifest(), newDocumentPath);
  if (!record || record.status === 'deleted') {
    console.error(`Not an active document in the manifest: ${newDocumentPath}`);
    console.error('  The second argument is the path the document has now. Run `vkb sync` first.');
    process.exit(1);
  }
  const migration = await migrateCardForRename(oldDocumentPath, newDocumentPath);
  if (!migration) {
    console.error(`No card names ${oldDocumentPath} as its source — nothing to move.`);
    process.exit(1);
  }
  await stampCardAsAdopted(migration.absoluteCardPath);
  console.log(`Card adopted for ${newDocumentPath}: ${migration.cardPath}`);
  if (migration.movedFrom) console.log(`  moved from ${migration.movedFrom}`);
  if (migration.replacedStub) console.log('  replaced the unfilled scaffold that sync had written there');
  // Either a written card or another document's scaffold of the same name; they need opposite answers.
  if (migration.blockedBy)
    console.log(
      `  left where it is: another card already sits at the location this one would move to (${migration.blockedBy}) —` +
        '\n  a written card, or the unfilled scaffold of a different document that shares this card\'s name and category.' +
        '\n  They were matched by card name and category, not by source. A written card is yours to reconcile with this one:' +
        '\n  read both and decide which survives. Another document\'s scaffold belongs to that document and stays; this card' +
        '\n  names its new document all the same, wherever it sits.',
    );
  const cardPathForFollowUp = migration.cardPath;
  console.log(
    `\nThe card's prose still describes ${oldDocumentPath}. It is marked adopted, so it reports as \`card stale\`,` +
      '\n`vkb lint` raises `card-adopted`, and `vkb new --done` refuses until you:' +
      `\n  1. re-read it against ${toPosixPath(relative(WORK_ROOT, extractionAbsolutePathFor(newDocumentPath)))} and correct purpose,` +
      '\n     keyPoints, date and status. `vkb diff` cannot help here — the new path has no archived extraction of its own,' +
      '\n     so compare against the old document\'s extraction by hand, and re-check every anchor the card cites;' +
      `\n  2. write the corrections back with \`vkb card fill "${cardPathForFollowUp}" --restamp\`, which records that you` +
      `\n     re-read the card against the document as it is now (v${record.version}).`,
  );
}
