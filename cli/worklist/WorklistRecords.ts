// The worklist rows and the published `vkb new --json` document (`schemaVersion: 4`) both renderings walk.
import { existsSync }                     from 'fs';
import { extname, join, relative }        from 'path';
import {
  extractionAbsolutePathFor,
  extractionExists,
  knowledgeBaseRelativeExtractionPathFor,
  knowledgeBaseRelativeFullTextPathFor,
} from '../../lib/content/extraction/ExtractionFiles';
import { EXTRACTABLE_EXTENSIONS, readExtractionSidecar }               from '../../lib/content/extraction/ExtractionMeta';
import { imageReadPermissionOf, imageReadingFactsOf, isImageDocument } from '../../lib/content/extraction/ImageReading';
import { cropPathOf, eligiblePictureKeysOf, pictureLabelOf }           from '../../lib/content/extraction/PictureStore';
import { detectPossibleMoves, type Event }                             from '../../lib/corpus/Changelog';
import { versionByDocument, type Manifest }                            from '../../lib/corpus/Manifest';
import { allowedDocuments, type SourceLabels }                         from '../../lib/corpus/SourceLabels';
import { ADOPTED_SOURCE_VERSION, cardPathFor, type CardSummary }       from '../../lib/knowledge/card/Card';
import type { UnreadableCards }                                        from '../../lib/knowledge/card/MissingCards';
import { readPictureIndex, type PictureIndexEntry }                    from '../../lib/pipeline/PictureIndex';
import { EXTRACTION_ROOT, extractionFolderFor }                        from '../../lib/platform/ExtractionLayout';
import {
  BATCH_WORKFLOW_SCRIPT,
  DOCS,
  KB,
  WORK_ROOT,
  categoryOf,
  configuredPictureCoverageFloor,
  documentAbsolutePathFor,
} from '../../lib/platform/Paths';
import { toPosixPath } from '../../lib/platform/Platform';
import type {
  CardNeedingProseRecord,
  CardState,
  ChangedDocumentRecord,
  ImageAwaitingReadDecision,
  ImageNeedingARead,
  PictureNeedingWork,
  WorklistDocument
} from '../../lib/ui/Contracts';
import { NO_EXTRACTION_FACTS, extractionFactsFor, imageReadFactsFor } from './DocumentRowFacts';

export type {
  CardState,
  ChangedDocumentRecord,
  ImageAwaitingReadDecision,
  ImageNeedingARead,
  PictureNeedingWork
} from '../../lib/ui/Contracts';

// Exported so `vkb batch prepare` decides a card's stage from the same words a worklist row publishes.
export function cardStateOf(card: CardSummary | undefined, manifestVersion: number | undefined, changedInWindow: boolean): CardState {
  if (!card) return 'none';
  // A stub is named before adoption: an adopted scaffold is still a card nobody has written.
  if (card.isStub) return 'stub';
  if (card.sourceVersion === ADOPTED_SOURCE_VERSION) return 'adopted';
  if (isCardStale(card, manifestVersion, changedInWindow)) return 'stale';
  return 'current';
}

/** One row, built once for both listings. A deleted document keeps its card fields and real card state. */
export async function documentRecordOf(row: {
  documentPath:      string;
  card:              CardSummary | undefined;
  manifestVersion:   number | undefined;
  eventType:         Event['type'] | null;
  oldPath:           string | null;
  version:           number | null;
  changedInWindow:   boolean;
  hasExtraction:     boolean;
  missingCardReason: string | null;
  diffSummary:       string | null;
  sourceLabels:      SourceLabels;
}): Promise<ChangedDocumentRecord> {
  return {
    documentPath:           row.documentPath,
    absolutePath:           documentAbsolutePathFor(row.documentPath),
    // A document in the corpus root belongs to no folder.
    category:               categoryOf(row.documentPath),
    eventType:              row.eventType,
    oldPath:                row.oldPath,
    version:                row.version,
    manifestVersion:        row.manifestVersion ?? null,
    changedInWindow:        row.changedInWindow,
    hasExtraction:          row.hasExtraction,
    extractionPath:         row.hasExtraction ? knowledgeBaseRelativeExtractionPathFor(row.documentPath) : null,
    extractionAbsolutePath: row.hasExtraction ? extractionAbsolutePathFor(row.documentPath) : null,
    fullTextPath:           row.hasExtraction ? knowledgeBaseRelativeFullTextPathFor(row.documentPath) : null,
    cardState:              cardStateOf(row.card, row.manifestVersion, row.changedInWindow),
    cardPath:               row.card?.cardPath ?? null,
    cardAbsolutePath:       row.card?.absolutePath ?? null,
    cardSourceVersion:      cardSourceVersionOf(row.card),
    missingCardReason:      row.missingCardReason,
    diffSummary:            row.diffSummary,
    imageRead:              row.eventType === 'deleted' ? null : await imageReadFactsFor(row.documentPath, row.sourceLabels),
    extraction:             row.hasExtraction ? await extractionFactsFor(row.documentPath) : NO_EXTRACTION_FACTS,
  };
}

/** The version a card records, or null; `"adopted"` arrives as `ADOPTED_SOURCE_VERSION` (0), so comparisons fail closed. */
function cardSourceVersionOf(card: CardSummary | undefined): number | null {
  return card?.sourceVersion ?? null;
}

/** The two image groups, from one walk, derived from state so neither can be checkpointed away. */
export async function collectImageWork(
  manifest: Manifest,
  sourceLabels: SourceLabels,
): Promise<{ awaitingReadDecision: ImageAwaitingReadDecision[]; needingARead: ImageNeedingARead[] }> {
  const awaitingReadDecision: ImageAwaitingReadDecision[] = [];
  const needingARead: ImageNeedingARead[] = [];
  // `allowedDocuments`, so an image already labelled `ignored` is never re-asked.
  for (const [documentPath] of allowedDocuments(manifest, sourceLabels)) {
    if (!isImageDocument(documentPath)) continue;
    const permission = imageReadPermissionOf(sourceLabels, documentPath);
    if (!permission.permitted) {
      awaitingReadDecision.push({
        documentPath,
        absolutePath:     documentAbsolutePathFor(documentPath),
        category:         categoryOf(documentPath),
        labelRoute:       permission.route,
        labelVia:         permission.via,
        labelDescription: permission.description,
      });
      continue;
    }
    const readingState = (await imageReadingFactsOf(documentPath)).state;
    if (readingState === 'current') continue;
    needingARead.push({
      documentPath, absolutePath: documentAbsolutePathFor(documentPath), category: categoryOf(documentPath), readingState
    });
  }
  return { awaitingReadDecision, needingARead };
}


/**
 * The two picture collections, from one read of `index/pictures.json` and one sidecar per folder.
 * `awaitingDescription`: undescribed keys eligible in at least one placement, plus keys whose description
 * was judged unsound. `awaitingVerification`: described keys with no verdict, unfiltered, since a
 * description is spliced wherever its key appears. `indexReadable` false means the lists say nothing.
 */
export async function collectPictureWork(): Promise<{
  indexReadable:        boolean;
  awaitingDescription:  PictureNeedingWork[];
  awaitingVerification: PictureNeedingWork[];
}> {
  const awaitingDescription: PictureNeedingWork[] = [];
  const awaitingVerification: PictureNeedingWork[] = [];
  const index = await readPictureIndex();
  if (!index) return { indexReadable: false, awaitingDescription, awaitingVerification };

  const floor = configuredPictureCoverageFloor();
  // One sidecar read per folder, however many of its keys await work.
  const eligibleKeysByDocument = new Map<string, Set<string>>();
  const eligibleKeysOf = async (documentPath: string): Promise<Set<string>> => {
    const already = eligibleKeysByDocument.get(documentPath);
    if (already) return already;
    const eligible = eligiblePictureKeysOf(await readExtractionSidecar(documentPath), floor);
    eligibleKeysByDocument.set(documentPath, eligible);
    return eligible;
  };

  for (const key of Object.keys(index.entries).sort()) {
    const entry = index.entries[key]!;
    if (entry.described) {
      if (entry.unsound) awaitingDescription.push(await pictureRowOf(key, entry));
      else if (!entry.verified) awaitingVerification.push(await pictureRowOf(key, entry));
      continue;
    }
    if (entry.furnitureCorpusWide) continue;
    let eligibleSomewhere = false;
    for (const documentPath of entry.folders) {
      if ((await eligibleKeysOf(documentPath)).has(key)) {
        eligibleSomewhere = true;
        break;
      }
    }
    if (eligibleSomewhere) awaitingDescription.push(await pictureRowOf(key, entry));
  }
  return { indexReadable: true, awaitingDescription, awaitingVerification };
}

/** One index entry as a worklist row, with the crop resolved where one was cut. */
async function pictureRowOf(key: string, entry: PictureIndexEntry): Promise<PictureNeedingWork> {
  // Every folder, in order: the floor is per placement, so the crop may sit in any of them.
  const cropAbsolutePath = await firstExistingCropAmong(entry.folders, key);
  return {
    key,
    label:           pictureLabelOf(key),
    kind:            entry.kinds[0] ?? null,
    largestCoverage: entry.coverage?.max ?? null,
    documentCount:   entry.documentCount,
    folders:         entry.folders,
    cropPath:        cropAbsolutePath === null ? null : toPosixPath(relative(KB, cropAbsolutePath)),
  };
}

/** The first folder holding a crop for `key`, or null: a path nothing wrote is one a describer cannot open. */
async function firstExistingCropAmong(folders: readonly string[], key: string): Promise<string | null> {
  for (const documentPath of folders) {
    const cropPath = cropPathOf(extractionFolderFor(documentPath), key);
    if (await Bun.file(cropPath).exists()) return cropPath;
  }
  return null;
}

/** One document whose card exists but is not a finished reading of it. */
export interface CardNeedingProse {
  documentPath: string;
  state:        string;
  cardPath:     string; // relative to the KB directory — the path to actually open
}

/**
 * Every in-scope document whose card still needs a reader — an unfilled scaffold, an adopted card, or one
 * behind its document — derived from state on every run, so it cannot be checkpointed away.
 */
export function collectCardsNeedingProse(manifest: Manifest, cardByDocument: Map<string, CardSummary>, sourceLabels: SourceLabels): CardNeedingProse[] {
  const versionOfDocument = versionByDocument(manifest);
  const needingProse: CardNeedingProse[] = [];
  // Until the next sync the manifest still holds documents the labels ignore.
  for (const [documentPath] of allowedDocuments(manifest, sourceLabels)) {
    const normalizedPath = documentPath.normalize('NFC');
    const card = cardByDocument.get(normalizedPath);
    // A missing card is a different problem, reported elsewhere.
    if (!card) continue;
    const manifestVersion = versionOfDocument.get(normalizedPath);
    // An unfilled scaffold is named first, whatever its stamp says.
    const state = card.isStub
      ? 'card stub — the scaffolded card\'s prose was never written'
      : card.sourceVersion === ADOPTED_SOURCE_VERSION
        ? 'card adopted by `vkb card move` — its prose still describes the document it came from'
        : card.sourceVersion !== null && manifestVersion !== undefined && card.sourceVersion < manifestVersion
          ? `card stale — written against v${card.sourceVersion}, the document is at v${manifestVersion}`
          : null;
    if (!state) continue;
    // Listed all the same, with the reason nobody can write it yet.
    const missingExtraction = reasonForMissingExtraction(documentPath);
    needingProse.push({ documentPath, state: missingExtraction ? `${state}; ${missingExtraction}` : state, cardPath: card.cardPath });
  }
  return needingProse;
}

/**
 * Why a document has no extraction to write its card from, or null when it has one: `image-not-read`
 * (nothing extracts an image), `no-extractor` (the orchestrator reads the document itself), or
 * `extraction-missing-or-failed` (write no card; the next sync retries).
 */
export type MissingExtractionCause = 'image-not-read' | 'no-extractor' | 'extraction-missing-or-failed';

export function missingExtractionCauseOf(documentPath: string): MissingExtractionCause | null {
  if (existsSync(extractionAbsolutePathFor(documentPath))) return null;
  if (isImageDocument(documentPath)) return 'image-not-read';
  if (!EXTRACTABLE_EXTENSIONS.has(extname(documentPath).toLowerCase())) return 'no-extractor';
  return 'extraction-missing-or-failed';
}

/** The sentence for a card that needs prose but has no extraction, or null; shared with `vkb batch prepare create`. */
export function reasonForMissingExtraction(documentPath: string): string | null {
  const cause = missingExtractionCauseOf(documentPath);
  if (cause === null) return null;
  if (cause === 'image-not-read') return `extraction ✘ — no reading of this image is stored yet; read it, then \`vkb extract fill "${documentPath}"\``;
  if (cause === 'no-extractor') {
    return (
      'extraction ✘ — no extractor for this file type, so no batch agent is given it: the orchestrator reads the document ' +
      `itself in ${toPosixPath(relative(WORK_ROOT, DOCS))}/ and fills its card with \`vkb card fill\``
    );
  }
  return 'extraction ✘ — its extraction is missing or failed: report it to the user and write no card; the next `vkb sync` retries the extraction';
}

/** Every allowed document as a row. The glossary scan is left out: `vkb glossary scan --pending --json` answers it. */
export async function wholeCorpusRecords(corpus: CorpusRecordState): Promise<ChangedDocumentRecord[]> {
  const recordByPath = windowRecordsByPath(corpus.changedDocuments);
  const records: ChangedDocumentRecord[] = [];
  for (const [documentPath] of allowedDocuments(corpus.manifest, corpus.sourceLabels)) {
    records.push(await stateDerivedRecordOf(documentPath, corpus, recordByPath));
  }
  return records.sort((left, right) => left.documentPath.localeCompare(right.documentPath));
}

/** The `documentsNeedingACard` rows, in the same shape `changed` and `allDocuments` publish. */
export async function documentsNeedingACardRecords(documentPaths: readonly string[], corpus: CorpusRecordState): Promise<ChangedDocumentRecord[]> {
  const recordByPath = windowRecordsByPath(corpus.changedDocuments);
  const records: ChangedDocumentRecord[] = [];
  for (const documentPath of documentPaths) records.push(await stateDerivedRecordOf(documentPath, corpus, recordByPath));
  return records;
}

/** What the state-derived rows are built from: the corpus as it was loaded once, and the window's rows to reuse. */
export interface CorpusRecordState {
  manifest:          Manifest;
  sourceLabels:      SourceLabels;
  cardByDocument:    Map<string, CardSummary>;
  versionOfDocument: Map<string, number>;
  changedDocuments:  ChangedDocumentRecord[];
  /** What `reasonForMissingCard` needs to say whether a scaffold could happen at all. */
  unreadableCards:   UnreadableCards;
}

function windowRecordsByPath(changedDocuments: readonly ChangedDocumentRecord[]): Map<string, ChangedDocumentRecord> {
  return new Map(changedDocuments.map((record) => [record.documentPath.normalize('NFC'), record]));
}

/** One document's row from state alone, or the review window's row for it when it changed there. */
async function stateDerivedRecordOf(
  documentPath: string,
  corpus: CorpusRecordState,
  recordByPath: Map<string, ChangedDocumentRecord>,
): Promise<ChangedDocumentRecord> {
  const normalizedPath = documentPath.normalize('NFC');
  const alreadyBuilt = recordByPath.get(normalizedPath);
  if (alreadyBuilt) return alreadyBuilt;
  const card = corpus.cardByDocument.get(normalizedPath);
  const hasExtraction = await extractionExists(documentPath);
  return await documentRecordOf({
    documentPath,
    card,
    manifestVersion:   corpus.versionOfDocument.get(normalizedPath),
    eventType:         null,
    oldPath:           null,
    version:           null,
    changedInWindow:   false,
    hasExtraction,
    missingCardReason: card ? null : await reasonForMissingCard(documentPath, hasExtraction, corpus.sourceLabels, corpus.unreadableCards),
    diffSummary:       null,
    sourceLabels:      corpus.sourceLabels,
  });
}

/** The worklist document on standard output, and nothing else there: `vkb new --json`. */
export function printWorklistAsJson(worklistDocument: WorklistDocument): void {
  console.log(JSON.stringify(worklistDocument, null, 1));
}

/** The published `schemaVersion: 4` document, printed by `vkb new --json` and served by `vkb open`. */
export async function buildWorklistDocument(worklist: {
  sinceTimestamp:               string | null;
  cardByDocument:               Map<string, CardSummary>;
  versionOfDocument:            Map<string, number>;
  changedDocuments:             ChangedDocumentRecord[];
  documentsNeedingACard:        ChangedDocumentRecord[];
  cardsNeedingProse:            CardNeedingProse[];
  imagesAwaitingReadDecision:   ImageAwaitingReadDecision[];
  imagesNeedingARead:           ImageNeedingARead[];
  picturesAwaitingDescription:  PictureNeedingWork[];
  picturesAwaitingVerification: PictureNeedingWork[];
  events:                       Event[];
  // For the possible-move pairs alone: the window says what happened, the manifest what still stands.
  manifest:                     Manifest;
  allDocuments:                 ChangedDocumentRecord[] | null;
}): Promise<WorklistDocument> {
  const cardsNeedingProse: CardNeedingProseRecord[] = [];
  for (const entry of worklist.cardsNeedingProse) {
    const normalizedPath = entry.documentPath.normalize('NFC');
    const card = worklist.cardByDocument.get(normalizedPath);
    const manifestVersion = worklist.versionOfDocument.get(normalizedPath);
    const hasExtraction = await extractionExists(entry.documentPath);
    cardsNeedingProse.push({
      documentPath:           entry.documentPath,
      absolutePath:           documentAbsolutePathFor(entry.documentPath),
      category:               categoryOf(entry.documentPath),
      // Derived from state, so "changed in this window" plays no part.
      cardState:              cardStateOf(card, manifestVersion, false),
      stateDescription:       entry.state,
      cardPath:               entry.cardPath,
      cardAbsolutePath:       card?.absolutePath ?? join(KB, entry.cardPath),
      cardSourceVersion:      cardSourceVersionOf(card),
      manifestVersion:        manifestVersion ?? null,
      hasExtraction,
      extractionPath:         hasExtraction ? knowledgeBaseRelativeExtractionPathFor(entry.documentPath) : null,
      extractionAbsolutePath: hasExtraction ? extractionAbsolutePathFor(entry.documentPath) : null,
      fullTextPath:           hasExtraction ? knowledgeBaseRelativeFullTextPathFor(entry.documentPath) : null,
    });
  }

  return {
    schemaVersion:                4,
    since:                        worklist.sinceTimestamp,
    workRoot:                     WORK_ROOT,
    documentsDirectory:           DOCS,
    knowledgeBaseDirectory:       KB,
    extractedDirectory:           EXTRACTION_ROOT,
    batchWorkflowScriptPath:      BATCH_WORKFLOW_SCRIPT,
    changed:                      worklist.changedDocuments,
    documentsNeedingACard:        worklist.documentsNeedingACard,
    cardsNeedingProse,
    imagesAwaitingReadDecision:   worklist.imagesAwaitingReadDecision,
    imagesNeedingARead:           worklist.imagesNeedingARead,
    picturesAwaitingDescription:  worklist.picturesAwaitingDescription,
    picturesAwaitingVerification: worklist.picturesAwaitingVerification,
    allDocuments:                 worklist.allDocuments,
    possibleMoves:                detectPossibleMoves(worklist.events, worklist.manifest).map((possibleMove) => ({ oldPath: possibleMove.oldPath, newPath: possibleMove.newPath })),
  };
}

/**
 * Why a document shows `card ✘`, when knowable from state. While any card will not load, nothing
 * scaffolds anywhere, so every scaffold-bound remedy leads with that block.
 */
export async function reasonForMissingCard(
  documentPath: string,
  hasExtraction: boolean,
  sourceLabels: SourceLabels,
  unreadableCards: UnreadableCards,
): Promise<string> {
  const ownUnreadableCard = unreadableCards.cardPathByDocument.get(documentPath.normalize('NFC'));
  if (ownUnreadableCard) {
    return (
      `card ✘ (its card ${ownUnreadableCard} cannot be read — \`vkb lint\` reports it as \`card-unreadable\`; ` +
      'repair that file rather than scaffolding a second card beside it)'
    );
  }
  // An undecided image waits on a person's label, not on a scaffold.
  if (isImageDocument(documentPath)) {
    const permission = imageReadPermissionOf(sourceLabels, documentPath);
    if (!permission.permitted)
      return `card ✘ (awaiting a read decision — resolves to ${permission.description}; a person settles it on the Labels tab of \`vkb open\`)`;
  }
  const remedy = await remedyForMissingCard(documentPath, hasExtraction);
  if (!unreadableCards.cardPaths.length) return `card ✘ (${remedy})`;
  return `card ✘ (${scaffoldingBlockedBy(unreadableCards.cardPaths)}; after that: ${remedy})`;
}

/** The move that ends in a card, for a document with none and no unreadable card of its own. */
async function remedyForMissingCard(documentPath: string, hasExtraction: boolean): Promise<string> {
  if (isImageDocument(documentPath)) {
    if (!hasExtraction) return `read it, then \`vkb extract fill "${documentPath}"\`, then \`vkb card new "${documentPath}"\``;
    return `the reading is stored — scaffold the card with \`vkb card new "${documentPath}"\``;
  }
  // A format with no extractor never gets an extraction; its card is written from the document itself.
  if (!hasExtraction && !EXTRACTABLE_EXTENSIONS.has(extname(documentPath).toLowerCase()))
    return `no extractor for this file type — read the document itself in ${toPosixPath(relative(WORK_ROOT, DOCS))}/ and write its card with \`vkb card new "<relpath>"\``;
  if (!hasExtraction) return 'no extraction — nothing to write a card from yet; `vkb sync` extracts it and scaffolds the card, or says why it cannot';
  const canonicalCardPath = cardPathFor(documentPath);
  // A readable card here that does not name this document is a name collision from an older sync.
  if (await Bun.file(canonicalCardPath).exists()) {
    return `name collision: ${toPosixPath(relative(KB, canonicalCardPath))} describes another document — re-run \`vkb sync\`, which scaffolds under a distinct name`;
  }
  return 'no card scaffolded yet — run `vkb sync`';
}

/** How many unreadable cards a reason names before it counts the rest. */
const UNREADABLE_CARDS_NAMED = 3;

/** The clause every scaffold-bound remedy leads with while any card will not load. */
function scaffoldingBlockedBy(cardPaths: readonly string[]): string {
  const named = cardPaths.slice(0, UNREADABLE_CARDS_NAMED).join(', ');
  const remaining = cardPaths.length - UNREADABLE_CARDS_NAMED;
  const subject = cardPaths.length === 1
    ? `the unreadable card ${named} is`
    : `the ${cardPaths.length} unreadable cards ${named}${remaining > 0 ? ` and ${remaining} more` : ''} are`;
  return (
    `scaffolding is blocked until ${subject} repaired — \`vkb lint\` reports ${cardPaths.length === 1 ? 'it' : 'them'} as ` +
    '`card-unreadable`, and no card is scaffolded anywhere while one cannot be read'
  );
}

/**
 * One-line diff summary for a changed document, or null when no comparison could be made (no archived
 * extraction, or it could not be read).
 */
export async function diffSummaryFor(documentPath: string): Promise<string | null> {
  try {
    const { diffExtraction, summarizeDiff } = await import('../../lib/content/extraction/Diff');
    const diff = await diffExtraction(documentPath);
    return diff ? summarizeDiff(diff) : null;
  } catch {
    return null;
  }
}

/**
 * Whether the card is behind its document. An unstamped card is unknown, not stale, unless the document
 * changed in this batch, judged over the whole merged event chain.
 */
export function isCardStale(card: CardSummary, manifestVersion: number | undefined, changedInWindow: boolean): boolean {
  if (card.sourceVersion !== null) return manifestVersion !== undefined && card.sourceVersion < manifestVersion;
  return changedInWindow;
}
