// `vkb new`: the review window, the state-derived work, and the `--done` checkpoint gate. Both renderings
// of the window are drawn from `collectWindowRows`, so they cannot describe a document two ways.
import { extname }                                                        from 'path';
import { extractionExists }                                               from '../../lib/content/extraction/ExtractionFiles';
import { EXTRACTABLE_EXTENSIONS }                                         from '../../lib/content/extraction/ExtractionMeta';
import { eventsSinceReview, lastReviewed, markReviewed }                  from '../../lib/corpus/Changelog';
import { loadManifest, versionByDocument, type Manifest }                 from '../../lib/corpus/Manifest';
import { mergeEventsPerDocument, type PendingDocument }                   from '../../lib/corpus/PendingDocuments';
import { loadSourceLabels, type SourceLabels }                            from '../../lib/corpus/SourceLabels';
import { collectCards, type CardSummary }                                 from '../../lib/knowledge/card/Card';
import { collectMissingCards, findUnreadableCards, type UnreadableCards } from '../../lib/knowledge/card/MissingCards';
import { lintCards }                                                      from '../../lib/knowledge/lint/Lint';
import { BATCH_WORKFLOW_SCRIPT, SUMMARIES, requireConfig }                from '../../lib/platform/Paths';
import { installBatchWorkflowScript, type BatchWorkflowScriptOutcome }    from '../../lib/tooling/BatchWorkflowScript';
import type { CheckpointResponse, WorklistDocument }                      from '../../lib/ui/Contracts';
import type { ArgumentParser }                                            from '../arguments/ArgumentParser';
import { reportLintFindings }                                             from '../lint/FindingsReport';
import { reportGlossaryCandidates, reportPossibleMoves }                  from '../status/CorpusNotices';
import { imageReadFactsFor, type ImageReadFacts }                         from './DocumentRowFacts';
import {
  buildWorklistDocument,
  collectCardsNeedingProse,
  collectImageWork,
  collectPictureWork,
  diffSummaryFor,
  documentRecordOf,
  documentsNeedingACardRecords,
  isCardStale,
  printWorklistAsJson,
  reasonForMissingCard,
  wholeCorpusRecords,
  type CardNeedingProse,
  type ChangedDocumentRecord,
  type ImageAwaitingReadDecision,
  type ImageNeedingARead,
  type PictureNeedingWork,
} from './WorklistRecords';

export async function newCommand(commandArguments: ArgumentParser): Promise<void> {
  const { flag } = commandArguments;
  requireConfig();
  // The checkpoint is an action, not a listing: nothing for --json to describe.
  if (flag('done') && flag('json')) {
    console.error('--json describes the worklist; `vkb new --done` sets the checkpoint and has no JSON form.');
    process.exit(1);
  }
  // Refused rather than ignored: the human table is deliberately scoped to the review window.
  if (flag('all') && !flag('json')) {
    console.error('--all widens `vkb new --json` to the whole corpus; the human listing stays scoped to the review window. Add --json.');
    process.exit(1);
  }
  if (flag('done')) {
    const checkpoint = await checkpointWorklist({ force: flag('force') });
    if (!checkpoint.checkpointSet) {
      // Three groups, each under a heading that counts exactly the rows beneath it.
      reportLintFindings(checkpoint.cardCount, checkpoint.lintErrors);
      if (checkpoint.unprocessedDocuments.length) {
        console.log(`\n${checkpoint.unprocessedDocuments.length} pending document(s) nothing describes yet:`);
        for (const unprocessed of checkpoint.unprocessedDocuments) console.log(`ERROR    ${unprocessed.documentPath}: ${unprocessed.reason}`);
      }
      const pictureFindingLines = pictureFindingLinesOf(checkpoint);
      if (pictureFindingLines.length) {
        console.log(`\nPicture work: ${pictureFindingLines.length} finding(s).`);
        for (const line of pictureFindingLines) console.log(line);
      }
      console.error('\nCheckpoint NOT set: fix the errors above (or re-run with --force).');
      console.error(
        '  `vkb new` lists what is left (including work from before the last checkpoint, and every picture);' +
          ' `vkb lint` shows every card finding, warnings included.',
      );
      process.exit(1);
    }
    console.log(`Checkpoint set: ${checkpoint.timestamp} (${checkpoint.reviewedEventCount} event(s) marked as reviewed).`);
    return;
  }
  // Refreshed here because this command always runs immediately before a fan-out; silent when idempotent.
  const batchScriptOutcome = await installBatchWorkflowScript();
  // Read once for both renderings; an unreadable cache is reported on stderr so stdout stays JSON or the table.
  const pictureWork = await collectPictureWork();
  if (!pictureWork.indexReadable) {
    console.error('  ! index/pictures.json could not be read, so the picture work below is not listed — run `vkb index` to rebuild it.');
  }
  if (flag('json')) {
    printWorklistAsJson(await worklistDocument({ includeAllDocuments: flag('all'), pictureWork }));
    return;
  }
  // For the human listing alone: reading it up front too printed changelog warnings twice.
  const events = await eventsSinceReview();
  const sinceTimestamp = await lastReviewed();
  console.log(sinceTimestamp ? `Since last review (${sinceTimestamp}):` : 'No review checkpoint yet — everything since the start:');
  const state = await loadWorklistState();
  const pendingByPath = mergeEventsPerDocument(events);
  const rows = await collectWindowRows(pendingByPath, state);
  if (!events.length) {
    console.log('  Nothing changed in this window. ✔');
  } else {
    const linesByCategory = new Map<string, string[]>();
    for (const {
      documentPath, pending, card, manifestVersion, record,
    } of rows) {
      const status: string[] = [];
      if (pending.type !== 'deleted') {
        // An image's text is authored, so the vocabulary is its read state rather than "extraction ✔/✘".
        status.push(record.imageRead ? describeImageReadState(record.imageRead) : record.hasExtraction ? 'extraction ✔' : 'extraction ✘');
        status.push(
          record.missingCardReason ??
            (card?.isStub
              ? 'card stub'
              : card && isCardStale(card, manifestVersion, pending.changedInWindow)
                ? 'card stale'
                : 'card ✔'),
        );
        if (record.diffSummary) status.push(`diff: ${record.diffSummary}`);
      }
      const { category } = record;
      const lines = linesByCategory.get(category) ?? [];
      lines.push(
        `  [${pending.type.toUpperCase()}] ${pending.oldPath ? `${pending.oldPath} → ` : ''}${documentPath}` +
          `${pending.version && pending.version > 1 ? ` (v${pending.version})` : ''}${status.length ? `  — ${status.join(', ')}` : ''}`,
      );
      // The card's real path: a colliding basename puts the card at a disambiguated location.
      if (card) lines.push(`        card: ${card.cardPath}`);
      linesByCategory.set(category, lines);
    }
    for (const [category, lines] of [...linesByCategory.entries()].sort()) {
      console.log(`\n${category}:`);
      for (const line of lines) console.log(line);
    }
    // Scoped to the pending documents, so the scan stays cheap enough to repeat every run.
    await reportGlossaryCandidates([...pendingByPath.entries()].filter(([, pending]) => pending.type !== 'deleted').map(([documentPath]) => documentPath));
    reportPossibleMoves(events, state.manifest);
  }

  const documentsNeedingACard = await documentsNeedingACardRecords(state.documentsNeedingACard, { ...state, changedDocuments: rows.map((row) => row.record) });
  const cardsNeedingProse = collectCardsNeedingProse(state.manifest, state.cardByDocument, state.sourceLabels);
  const { awaitingReadDecision: imagesAwaitingReadDecision, needingARead: imagesNeedingARead } = await collectImageWork(state.manifest, state.sourceLabels);
  const { awaitingDescription: picturesAwaitingDescription, awaitingVerification: picturesAwaitingVerification } = pictureWork;
  const unreadableCardPaths = state.unreadableCards.cardPaths;
  reportImagesAwaitingReadDecision(imagesAwaitingReadDecision);
  reportImagesNeedingARead(imagesNeedingARead);
  reportPicturesAwaitingDescription(picturesAwaitingDescription);
  reportPicturesAwaitingVerification(picturesAwaitingVerification);
  reportUnreadableCards(unreadableCardPaths);
  reportDocumentsNeedingACard(documentsNeedingACard);
  reportCardsNeedingProse(cardsNeedingProse);

  // A new uncarded document is a row in both groups; this counts the overlap so they are not added up.
  const alsoChangedInWindow = documentsNeedingACard.filter((row) => row.eventType !== null).length;
  const pendingSummary = [
    events.length ? `${pendingByPath.size} document(s) changed in this window` : '',
    imagesNeedingARead.length ? `${imagesNeedingARead.length} image(s) still need a read` : '',
    picturesAwaitingDescription.length ? `${picturesAwaitingDescription.length} picture(s) still need describing` : '',
    picturesAwaitingVerification.length ? `${picturesAwaitingVerification.length} picture description(s) still need checking` : '',
    unreadableCardPaths.length ? `${unreadableCardPaths.length} card(s) cannot be read` : '',
    documentsNeedingACard.length
      ? `${documentsNeedingACard.length} document(s) still need a card` +
        (alsoChangedInWindow ? ` (${alsoChangedInWindow} of them among those changed in this window)` : '')
      : '',
    cardsNeedingProse.length ? `${cardsNeedingProse.length} card(s) still need prose` : '',
  ].filter(Boolean);
  if (pendingSummary.length) console.log(`\n${pendingSummary.join('; ')}. After processing (cards/index updated): \`vkb new --done\`.`);
  reportBatchWorkflowScript(batchScriptOutcome, pendingSummary.length > 0);
}

/** What both renderings of the worklist read, loaded once. */
interface WorklistState {
  cardByDocument:        Map<string, CardSummary>;
  manifest:              Manifest;
  versionOfDocument:     Map<string, number>;
  // Loaded once for every row rather than re-read per document.
  sourceLabels:          SourceLabels;
  documentsNeedingACard: string[];
  unreadableCards:       UnreadableCards;
}

async function loadWorklistState(): Promise<WorklistState> {
  const cardByDocument = await collectCards();
  const manifest = await loadManifest();
  const sourceLabels = await loadSourceLabels();
  const { documentsNeedingACard, unreadableCards } = await collectMissingCards(manifest, cardByDocument, sourceLabels);
  return {
    cardByDocument, manifest, versionOfDocument: versionByDocument(manifest), sourceLabels, documentsNeedingACard, unreadableCards,
  };
}

interface WindowRow {
  documentPath:    string;
  pending:         PendingDocument;
  card:            CardSummary | undefined;
  manifestVersion: number | undefined;
  record:          ChangedDocumentRecord;
}

/** Every document the review window names, as the published `vkb new --json` row, built once for both renderings. */
async function collectWindowRows(pendingByPath: Map<string, PendingDocument>, state: WorklistState): Promise<WindowRow[]> {
  const rows: WindowRow[] = [];
  for (const [documentPath, pending] of pendingByPath) {
    const normalizedPath = documentPath.normalize('NFC');
    const card = state.cardByDocument.get(normalizedPath);
    const manifestVersion = state.versionOfDocument.get(normalizedPath);
    const hasExtraction = pending.type !== 'deleted' && (await extractionExists(documentPath));
    // Best-effort: no archived extraction means no summary.
    const diffSummary = pending.type !== 'deleted' && pending.changedInWindow ? await diffSummaryFor(documentPath) : null;
    const missingCardReason =
      pending.type !== 'deleted' && !card ? await reasonForMissingCard(documentPath, hasExtraction, state.sourceLabels, state.unreadableCards) : null;
    const record = await documentRecordOf({
      documentPath,
      card,
      manifestVersion,
      eventType:       pending.type,
      oldPath:         pending.oldPath ?? null,
      version:         pending.version ?? null,
      changedInWindow: pending.changedInWindow,
      hasExtraction,
      missingCardReason,
      diffSummary,
      sourceLabels:    state.sourceLabels,
    });
    rows.push({
      documentPath, pending, card, manifestVersion, record,
    });
  }
  return rows;
}

/** What `worklistDocument` accepts: `--all`, and a picture read its caller has already paid for. */
interface WorklistDocumentOptions {
  includeAllDocuments?: boolean;
  pictureWork?:         Awaited<ReturnType<typeof collectPictureWork>>;
}

/**
 * The `vkb new --json` document as data, for `GET /api/worklist`. Writes nothing, unlike the command,
 * so `batchWorkflowScriptPath` names the file `vkb new` installs.
 */
export async function worklistDocument(options: WorklistDocumentOptions = {}): Promise<WorklistDocument> {
  const events = await eventsSinceReview();
  const sinceTimestamp = await lastReviewed();
  const state = await loadWorklistState();
  const changedDocuments = (await collectWindowRows(mergeEventsPerDocument(events), state)).map((row) => row.record);
  const documentsNeedingACard = await documentsNeedingACardRecords(state.documentsNeedingACard, { ...state, changedDocuments });
  const cardsNeedingProse = collectCardsNeedingProse(state.manifest, state.cardByDocument, state.sourceLabels);
  const { awaitingReadDecision, needingARead } = await collectImageWork(state.manifest, state.sourceLabels);
  // `indexReadable` is read only by the gate; the command already reported it on stderr.
  const { awaitingDescription, awaitingVerification } = options.pictureWork ?? await collectPictureWork();
  const allDocuments = options.includeAllDocuments
    ? await wholeCorpusRecords({
      manifest:          state.manifest,
      sourceLabels:      state.sourceLabels,
      cardByDocument:    state.cardByDocument,
      versionOfDocument: state.versionOfDocument,
      changedDocuments,
      unreadableCards:   state.unreadableCards,
    })
    : null;
  return await buildWorklistDocument({
    sinceTimestamp,
    cardByDocument:               state.cardByDocument,
    versionOfDocument:            state.versionOfDocument,
    changedDocuments,
    documentsNeedingACard,
    cardsNeedingProse,
    imagesAwaitingReadDecision:   awaitingReadDecision,
    imagesNeedingARead:           needingARead,
    picturesAwaitingDescription:  awaitingDescription,
    picturesAwaitingVerification: awaitingVerification,
    events,
    manifest:                     state.manifest,
    allDocuments,
  });
}

/**
 * `vkb new --done`: set the review checkpoint behind the gate — the corpus-wide card lint, pending
 * documents nothing describes, and the picture work. A held gate is an answer (`checkpointSet: false`),
 * not a refusal. `force` is `--force`.
 */
export async function checkpointWorklist(options: { force?: boolean } = {}): Promise<CheckpointResponse> {
  const events = await eventsSinceReview();
  if (!options.force) {
    // The lint runs over every card, so no `--done --force` can hide a stub for good; the window decides the rest.
    const pendingByPath = mergeEventsPerDocument(events);
    const pendingDocuments = new Set(
      [...pendingByPath.entries()].filter(([, pending]) => pending.type !== 'deleted').map(([documentPath]) => documentPath.normalize('NFC')),
    );
    const { cardCount, findings } = await lintCards(SUMMARIES, { pendingDocuments });
    const lintErrors = findings.filter((finding) => finding.severity === 'error');
    // Derived from state rather than the event window, so only `--force` can checkpoint over it.
    const {
      indexReadable:        pictureIndexReadable,
      awaitingDescription:  picturesAwaitingDescription,
      awaitingVerification: picturesAwaitingVerification,
    } = await collectPictureWork();
    // Lint only sees cards that exist; a pending document with no card or extraction would otherwise pass.
    const unprocessedDocuments = await findUnprocessedDocuments(pendingDocuments);
    if (
      lintErrors.length ||
      unprocessedDocuments.length ||
      !pictureIndexReadable ||
      picturesAwaitingDescription.length ||
      picturesAwaitingVerification.length
    ) {
      return {
        checkpointSet: false,
        cardCount,
        lintErrors,
        unprocessedDocuments,
        pictureIndexReadable,
        picturesAwaitingDescription,
        picturesAwaitingVerification,
      };
    }
  }
  const timestamp = await markReviewed();
  return { checkpointSet: true, timestamp, reviewedEventCount: events.length };
}

/** How to fan pending work out; `unavailable` is printed whatever the worklist says, since no fan-out is possible. */
function reportBatchWorkflowScript(outcome: BatchWorkflowScriptOutcome, hasPendingWork: boolean): void {
  if (outcome === 'unavailable') {
    console.warn('\n  ! This checkout ships no skill/process-batch.workflow.js, so there is no batch fan-out script to run.');
    return;
  }
  if (!hasPendingWork) return;
  console.log('  Fan out with `vkb batch prepare <stage> --json`, then run the one driver it writes: a single');
  console.log('  `Workflow({ scriptPath })` on its `driver` path, with no args. Every packet is already in its agent\'s');
  console.log('  prompt, so no agent spends a turn fetching one.');
  console.log('  The stages run in order — `describe`, `verify-pictures`, `create` — because a description is spliced');
  console.log('  into the joined text a card agent reads.');
  console.log(`  Fallback, for a batch you assemble yourself: ${BATCH_WORKFLOW_SCRIPT}`);
}

/** The status token an image row carries in place of "extraction ✔/✘". */
function describeImageReadState(facts: ImageReadFacts): string {
  if (!facts.readPermitted) return `read ✘ (awaiting a read decision — ${facts.labelDescription})`;
  if (facts.readingState === 'none') return 'read ✘ (permitted, nobody has read it yet)';
  if (facts.readingState === 'stale') return 'read stale (the image changed since it was read)';
  return `read ✔ (${facts.shape}, legibility ${facts.legibility})`;
}

/** Print the images whose read decision is open; a line saying so when there are none. */
function reportImagesAwaitingReadDecision(awaiting: ImageAwaitingReadDecision[]): void {
  if (!awaiting.length) return;
  console.log(`\nImages awaiting a read decision (whole corpus, checkpoint ignored) — ${awaiting.length}:`);
  for (const image of awaiting) {
    console.log(`  ${image.documentPath}`);
    console.log(`      resolves to ${image.labelDescription} — nobody has chosen this file, so nothing may read it`);
  }
  console.log(
    '  An image\'s text is authored rather than extracted, so reading one takes a yes about *this file*: a folder marked' +
      '\n  `data` says its documents are evidence, not that this picture is worth a read. Settle each on the Labels' +
      '\n  tab of `vkb open` — mark it `data` to have it read, `ignored` to leave it out. Never edit .vkb/labels.json by hand.',
  );
}

/** Print the images somebody has permitted and nobody has read; silent when there are none. */
function reportImagesNeedingARead(needingARead: ImageNeedingARead[]): void {
  if (!needingARead.length) return;
  console.log(`\nImages needing a read (whole corpus, checkpoint ignored) — ${needingARead.length}:`);
  for (const image of needingARead) {
    console.log(`  ${image.documentPath}`);
    console.log(
      image.readingState === 'none'
        ? '      labelled `data` on its own path, so it may be read — but nothing has read it yet'
        : '      the image changed since it was read, so its stored reading describes bytes that are gone',
    );
    console.log(`      read it, then store what you wrote: \`vkb extract fill "${image.documentPath}"\``);
  }
}

// The same picture in four decks is one description, so the documents are listed rather than counted.
const PICTURE_DOCUMENTS_LISTED = 3;

function pictureRowLines(picture: PictureNeedingWork): string[] {
  const coverage = picture.largestCoverage === null ? 'coverage unmeasured' : `${(picture.largestCoverage * 100).toFixed(1)}% of its unit at most`;
  const shown = picture.folders.slice(0, PICTURE_DOCUMENTS_LISTED);
  const remaining = picture.folders.length - shown.length;
  return [
    `  ${picture.label}  (${picture.kind ?? 'unknown'}, ${coverage}, in ${picture.documentCount} document(s))`,
    `      ${shown.join(', ')}${remaining > 0 ? `, and ${remaining} more` : ''}`,
    picture.cropPath ? `      crop: ${picture.cropPath}` : '      no crop was cut for it — `vkb sync` cuts one for every picture this listing offers',
  ];
}

/** Print the pictures nobody has described, or whose description a checker rejected; silent when there are none. */
function reportPicturesAwaitingDescription(awaiting: PictureNeedingWork[]): void {
  if (!awaiting.length) return;
  console.log(`\nPictures awaiting a description (whole corpus, checkpoint ignored) — ${awaiting.length}:`);
  for (const picture of awaiting) for (const line of pictureRowLines(picture)) console.log(line);
  console.log(
    '  A picture carries no text layer, so the only way its content reaches the corpus is for somebody to look at the' +
      '\n  crop and write down what it shows. One key is one description, stored in every folder that places it:' +
      '\n  `vkb picture packet "<key>"`, then `vkb picture fill "<key>"`. Fan the batch out with' +
      '\n  `vkb batch prepare describe --json` rather than describing them one at a time.' +
      '\n  A picture whose description a checker judged NOT sound is listed here too; its packet shows what did not hold.',
  );
}

/** Print the descriptions nobody has checked; silent when there are none. */
function reportPicturesAwaitingVerification(awaiting: PictureNeedingWork[]): void {
  if (!awaiting.length) return;
  console.log(`\nPicture descriptions awaiting a check (whole corpus, checkpoint ignored) — ${awaiting.length}:`);
  for (const picture of awaiting) for (const line of pictureRowLines(picture)) console.log(line);
  console.log(
    '  A description is a claim about pixels, and it is checked against them by an agent that did not write it — the rule' +
      '\n  every authored reading in this corpus follows. `vkb batch prepare verify-pictures --json` prepares that pass;' +
      '\n  `vkb picture verify "<key>"` records one verdict.',
  );
}

/**
 * The picture half of a refused checkpoint, one ERROR line per refused state. Fails closed on an
 * unreadable picture cache, whose empty lists say nothing about the corpus.
 */
function pictureFindingLinesOf(refusal: Extract<CheckpointResponse, { checkpointSet: false }>): string[] {
  const lines: string[] = [];
  if (!refusal.pictureIndexReadable) {
    lines.push(
      'ERROR    the picture index could not be read, so what is described is unknown — run `vkb index` ' +
        '(it rebuilds `index/pictures.json` whole; the folders are the truth and nothing is lost).',
    );
  }
  if (refusal.picturesAwaitingDescription.length) {
    lines.push(
      `ERROR    ${refusal.picturesAwaitingDescription.length} picture(s) awaiting a description — undescribed, or judged unsound — ` +
        'run `vkb batch prepare describe --json`, ' +
        'or `vkb new` to see them (raise `picture_coverage_floor` to offer fewer).',
    );
  }
  if (refusal.picturesAwaitingVerification.length) {
    lines.push(
      `ERROR    ${refusal.picturesAwaitingVerification.length} picture description(s) nobody has checked — run ` +
        '`vkb batch prepare verify-pictures --json`. A description its own author signed off is not a second opinion.',
    );
  }
  return lines;
}

/** The card files that will not load; named here too, since such a document is not listed as needing a card. */
function reportUnreadableCards(cardPaths: readonly string[]): void {
  if (!cardPaths.length) return;
  console.log(`\nCards that cannot be read (whole corpus) — ${cardPaths.length}:`);
  for (const cardPath of cardPaths) console.log(`  ${cardPath}`);
  console.log(
    '  `vkb lint` reports each as `card-unreadable`. Until every one is repaired no card is scaffolded anywhere — not by' +
      '\n  `vkb sync`, not by `vkb card new` — because vkb cannot tell which document an unreadable card describes.',
  );
}

/** The in-scope documents with no card, each with the reason, since the next command differs per reason. */
function reportDocumentsNeedingACard(rows: ChangedDocumentRecord[]): void {
  if (!rows.length) return;
  console.log(`\nDocuments needing a card (whole corpus, checkpoint ignored) — ${rows.length}:`);
  for (const row of rows) {
    console.log(`  ${row.documentPath}`);
    console.log(`      ${row.missingCardReason ?? 'card ✘'}`);
  }
}

/** Print the state-derived worklist: what still needs prose, whatever the checkpoint says. */
function reportCardsNeedingProse(needingProse: CardNeedingProse[]): void {
  if (!needingProse.length) {
    console.log('\nCards needing prose (whole corpus, checkpoint ignored): none ✔');
    return;
  }
  console.log(`\nCards needing prose (whole corpus, checkpoint ignored) — ${needingProse.length}:`);
  for (const entry of needingProse) {
    console.log(`  ${entry.documentPath}`);
    console.log(`      ${entry.state}`);
    console.log(`      card: ${entry.cardPath}`);
  }
}

interface UnprocessedDocument {
  documentPath: string;
  reason:       string;
}

/** Pending documents no card describes or with no extraction to describe them from, which `vkb lint` cannot see. */
async function findUnprocessedDocuments(pendingDocuments: Set<string>): Promise<UnprocessedDocument[]> {
  const cardByDocument = await collectCards();
  const sourceLabels = await loadSourceLabels();
  // Already the lint's `card-unreadable`; listing it again counted one broken file twice.
  const { cardPathByDocument: unreadableCardOfDocument } = await findUnreadableCards(
    cardByDocument,
    [...pendingDocuments].filter((documentPath) => !cardByDocument.has(documentPath)),
  );
  const unprocessed: UnprocessedDocument[] = [];
  for (const documentPath of [...pendingDocuments].sort()) {
    if (unreadableCardOfDocument.has(documentPath)) continue;
    // Null for anything that is not an image, so this doubles as the image test.
    const imageFacts = await imageReadFactsFor(documentPath, sourceLabels);
    if (imageFacts) {
      // An unconsented image waits on a person, not on the batch, and must not be asked for a card.
      if (!imageFacts.readPermitted) continue;
      if (imageFacts.readingState !== 'current') {
        unprocessed.push({
          documentPath,
          reason:
            imageFacts.readingState === 'none'
              ? `this image is labelled \`data\` on its own path, so it may be read — but nobody has: read it and store the reading with \`vkb extract fill "${documentPath}"\``
              : `the image changed since it was read, so its stored reading describes bytes that are gone — read it again and re-run \`vkb extract fill "${documentPath}"\``,
        });
        continue;
      }
      if (!cardByDocument.has(documentPath.normalize('NFC'))) {
        unprocessed.push({ documentPath, reason: 'no summary card names this image as its source — write one (`vkb card new "<relpath>"` scaffolds it)' });
      }
      continue;
    }
    // Only a format vkb extracts can have a failed extraction; other formats are held to the card rule alone.
    if (EXTRACTABLE_EXTENSIONS.has(extname(documentPath).toLowerCase()) && !(await extractionExists(documentPath))) {
      unprocessed.push({
        documentPath,
        reason: 'no extraction — the document could not be read (see the output of `vkb sync`); fix the cause, the next sync retries it',
      });
      continue;
    }
    if (!cardByDocument.has(documentPath.normalize('NFC'))) {
      unprocessed.push({ documentPath, reason: 'no summary card names this document as its source — write one (`vkb card new "<relpath>"` scaffolds it)' });
    }
  }
  return unprocessed;
}
