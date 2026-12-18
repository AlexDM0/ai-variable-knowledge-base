/**
 * `vkb batch prepare <describe|verify-pictures|create>` — the fan-out's scripts with every packet in
 * the agent's opening prompt, plus a `<stage>.workflow.js` driver that runs them all (each group
 * script stays runnable alone). Stages run describe → verify-pictures → create; cards are never
 * verified, so `verify` is refused with `CARDS_ARE_NOT_VERIFIED`. Writes only under `.vkb/batches/`,
 * and reads the worklist through `vkb new`'s own collection functions.
 */
import { mkdir, readdir, rm }                                                                            from 'fs/promises';
import { join, relative }                                                                                from 'path';
import { extractionExists, knowledgeBaseRelativeExtractionPathFor, knowledgeBaseRelativeSidecarPathFor } from '../../lib/content/extraction/ExtractionFiles';
import { pictureLabelOf, readDescription }                                                               from '../../lib/content/extraction/PictureStore';
import { eventsSinceReview }                                                                             from '../../lib/corpus/Changelog';
import { loadManifest, versionByDocument }                                                               from '../../lib/corpus/Manifest';
import { mergeEventsPerDocument }                                                                        from '../../lib/corpus/PendingDocuments';
import { allowedDocuments, loadSourceLabels }                                                            from '../../lib/corpus/SourceLabels';
import { collectCards, type CardSummary }                                                                from '../../lib/knowledge/card/Card';
import { collectMissingCards, type MissingCards }                                                        from '../../lib/knowledge/card/MissingCards';
import { readPictureIndex, type PictureIndex, type PictureIndexEntry }                                   from '../../lib/pipeline/PictureIndex';
import { extractionFolderFor }                                                                           from '../../lib/platform/ExtractionLayout';
import {
  BATCHES,
  CORPUS_CONFIG,
  GLOSSARY_FILE,
  KB,
  WORK_ROOT,
  requireConfig,
} from '../../lib/platform/Paths';
import { toPosixPath }                                      from '../../lib/platform/Platform';
import { BATCH_WORKFLOW_SCRIPT_SOURCE }                     from '../../lib/platform/ToolRoot';
import { PreparedBatches }                                  from '../../lib/tooling/PreparedBatches';
import { NEXT_STEPS_AFTER_A_BATCH, buildBatchDriverScript } from '../../lib/tooling/batch/BatchDriverScript';
import {
  EMBEDDED_PACKET_LIMIT_BYTES,
  GENERATED_SCRIPT_BYTE_BUDGET,
  batchDateStamp,
  batchIdFor,
  buildGeneratedBatchWorkflowScript,
  groupDocumentsIntoScripts,
  groupPicturesIntoScripts,
  isPictureBatchStage,
  type BatchStage,
  type GeneratedBatchCorpusFacts,
  type GeneratedBatchDocument,
  type GeneratedBatchPicture,
} from '../../lib/tooling/batch/GeneratedBatchWorkflow';
import type { ArgumentParser }    from '../arguments/ArgumentParser';
import { CARDS_ARE_NOT_VERIFIED } from '../card/CardCommand';
import {
  assembleCardPacketParts,
  buildCardPacketShared,
  composeCardPacket,
  type CardPacketShared,
} from '../card/CardPacket';
import { buildPicturePacketSection } from '../picture/PictureCommand';
import { extractionFactsFor }        from '../worklist/DocumentRowFacts';
import {
  cardStateOf,
  collectCardsNeedingProse,
  collectImageWork,
  collectPictureWork,
  isCardStale,
  missingExtractionCauseOf,
  reasonForMissingCard,
  reasonForMissingExtraction,
  type MissingExtractionCause,
  type PictureNeedingWork,
} from '../worklist/WorklistRecords';

const USAGE = 'vkb batch prepare <describe|verify-pictures|create> [--group-size N] [--only "<relpath>|<key>"] [--json]';

const BATCH_STAGES = ['describe', 'verify-pictures', 'create'] as const;

function isBatchStage(candidate: string | undefined): candidate is BatchStage {
  return (BATCH_STAGES as readonly string[]).includes(candidate as string);
}

/** Documents per generated script, unless `GENERATED_SCRIPT_BYTE_BUDGET` closes the group first. */
const DEFAULT_GROUP_SIZE = 20;

/**
 * Pictures per script: one agent per `PICTURES_PER_DESCRIBER` keys, so 320 is sixteen agents — the
 * runtime's concurrency ceiling. The byte budget still closes a group sooner.
 */
const DEFAULT_PICTURE_GROUP_SIZE = 320;

interface BatchCandidate {
  documentPath: string;
  card:         CardSummary;
  cardState:    'stub' | 'adopted' | 'stale' | 'current';
  changed:      boolean;
  reason:       string;
}

interface SkippedDocument {
  documentPath: string;
  reason:       string;
  /** Decides the printed next step; never published, since the reason already says it in words. */
  cause:        'no-card' | MissingExtractionCause;
}

/** A packet built but not embedded, because embedding would have meant cutting it. */
interface OversizedPacket {
  documentPath: string;
  bytes:        number;
}

interface PreparedDocument {
  document:       GeneratedBatchDocument;
  packetBytes:    number;
  /** Null when the packet is embedded. */
  fallbackReason: string | null;
}

const OVERSIZED_PACKET_REASON = `packet over ${EMBEDDED_PACKET_LIMIT_BYTES} bytes — fetched at run time, never truncated`;

/**
 * A card holding prose is never embedded: every agent of the batch can read a script and no deny
 * rule covers it. See `cardHoldsAuthoredProse`.
 */
const CARD_PROSE_REASON =
  'the stored card holds authored prose, which is never written under .vkb/batches/ — its agent fetches the packet with `vkb card packet` at run time';

/** `packetBytes` is null on `verify-pictures`, which builds no packet (a zero would read as an empty one). */
interface PreparedPicture {
  picture:     GeneratedBatchPicture;
  packetBytes: number | null;
}

interface PreparedScript {
  file:          string;
  path:          string;
  /** Items rather than documents on a picture stage; the driver's field keeps the older name. */
  documentCount: number;
  scriptBytes:   number;
  overBudget:    boolean;
}

export async function batchCommand(commandArguments: ArgumentParser): Promise<void> {
  const {
    positionals, option, optionValues, flag, rejectExtraPositionals, rejectUnknownOptions
  } = commandArguments;
  requireConfig();
  rejectUnknownOptions(['group-size', 'only', 'json'], USAGE);
  const [subcommand, stageWord] = positionals();
  if (subcommand !== 'prepare') {
    console.error(subcommand ? `Unknown \`vkb batch\` subcommand: ${subcommand}.` : '`vkb batch` needs a subcommand.');
    console.error(`  Usage: ${USAGE}`);
    process.exit(1);
  }
  rejectExtraPositionals(2, USAGE);
  if (stageWord === 'verify') {
    // Told why there is no card verify stage, rather than that it mistyped.
    console.error(CARDS_ARE_NOT_VERIFIED);
    console.error(`  Usage: ${USAGE}`);
    process.exit(1);
  }
  if (!isBatchStage(stageWord)) {
    console.error(
      stageWord
        ? `Unknown stage: ${stageWord}. The stages are ${BATCH_STAGES.map((name) => `\`${name}\``).join(', ')}.`
        : '`vkb batch prepare` needs a stage.',
    );
    console.error(
      '  In the order a session runs them: `describe` writes what the pictures show, `verify-pictures` checks those\n' +
        '  descriptions against the crops, and `create` writes the cards, which reach those descriptions in the joined text.',
    );
    console.error(`  Usage: ${USAGE}`);
    process.exit(1);
  }
  const stage: BatchStage = stageWord;
  const groupSize = readGroupSize(option('group-size'), stage);
  const asJson = flag('json');
  if (isPictureBatchStage(stage)) {
    await preparePictureBatch(stage, groupSize, optionValues('only'), asJson);
    return;
  }

  const manifest = await loadManifest();
  const cardByDocument = await collectCards();
  const sourceLabels = await loadSourceLabels();
  const versionOfDocument = versionByDocument(manifest);
  const allowedDocumentPaths = new Set([...allowedDocuments(manifest, sourceLabels)].map(([documentPath]) => documentPath.normalize('NFC')));
  const missingCards = await collectMissingCards(manifest, cardByDocument, sourceLabels);

  const skipped: SkippedDocument[] = [];
  const candidates = await collectCreateCandidates({
    manifest, cardByDocument, sourceLabels, versionOfDocument, allowedDocumentPaths, missingCards, skipped
  });

  // Undecided images are listed and never prepared: reading one needs a person's yes.
  const { awaitingReadDecision } = await collectImageWork(manifest, sourceLabels);

  const selected = applyOnlyFilter(candidates, optionValues('only'));

  if (!selected.length) {
    // Earlier batches are swept on this path too, so no stale driver stays runnable.
    const removedBatchDirectories = await PreparedBatches.removeOtherBatchesOfStage(BATCHES, stage, null);
    reportNothingToPrepare({
      stage,
      asJson,
      skipped,
      imagesAwaitingReadDecision: awaitingReadDecision.map((image) => image.documentPath),
      removedBatchDirectories,
    });
    return;
  }

  // The corpus-wide half, built once for the whole batch.
  const shared = await buildCardPacketShared();
  const prepared: PreparedDocument[] = [];
  const oversizedPackets: OversizedPacket[] = [];
  for (const candidate of selected) {
    prepared.push(await prepareDocument(candidate, shared, oversizedPackets));
  }
  const documents = prepared.map((entry) => entry.document);

  // Read before the id: the shipped script holds the prompts, so it is part of a batch's identity.
  const scriptTemplate = await Bun.file(BATCH_WORKFLOW_SCRIPT_SOURCE).text();
  // Also part of the id, since it reaches every agent's first message.
  const corpus: GeneratedBatchCorpusFacts = {
    workingDirectory: WORK_ROOT,
    contentLanguage:  CORPUS_CONFIG.content_language,
    glossaryPath:     toPosixPath(relative(WORK_ROOT, GLOSSARY_FILE)),
    shared,
  };
  const batchId = batchIdFor({
    stage, documents, groupSize, scriptTemplate, shared: corpus.shared
  }, batchDateStamp(new Date()));
  const batchDirectory = join(BATCHES, batchId);
  await mkdir(batchDirectory, { recursive: true });
  const removedBatchDirectories = await PreparedBatches.removeOtherBatchesOfStage(BATCHES, stage, batchId);

  const groups = groupDocumentsIntoScripts({
    scriptTemplate, stage, batchId, corpus, documents, groupSize
  });

  const scripts: PreparedScript[] = [];
  const documentToScript = new Map<string, string>();
  for (const [groupIndex, group] of groups.entries()) {
    const file = `${stage}-${groupIndex + 1}.workflow.js`;
    const scriptPath = join(batchDirectory, file);
    const scriptText = buildGeneratedBatchWorkflowScript({
      scriptTemplate,
      stage,
      batchId,
      scriptNumber: groupIndex + 1,
      scriptCount:  groups.length,
      batch:        {
        ...corpus,
        // One script is one group, already sized for the runtime's concurrency cap.
        groupSize: group.items.length,
        documents: group.items,
      },
    });
    await Bun.write(scriptPath, scriptText);
    scripts.push({
      file,
      path:          scriptPath,
      documentCount: group.items.length,
      // The file as written, not the grouping's over-estimate.
      scriptBytes:   Buffer.byteLength(scriptText, 'utf8'),
      overBudget:    group.aloneOverBudget,
    });
    for (const document of group.items) documentToScript.set(document.relpath, file);
  }

  // Written last: it names the scripts by absolute path, which the runner opens without resolving.
  const driver = { file: `${stage}.workflow.js`, path: join(batchDirectory, `${stage}.workflow.js`) };
  await Bun.write(driver.path, buildBatchDriverScript({
    stage,
    batchId,
    scripts: scripts.map((script) => ({ file: script.file, path: script.path, documentCount: script.documentCount })),
  }));
  // The driver is a `*.workflow.js` this run wrote, so it must be kept by the sweep.
  await removeScriptsThisRunDidNotWrite(batchDirectory, new Set([...scripts.map((script) => script.file), driver.file]));

  const manifestDocument = {
    // `vkb update` step 4f sweeps earlier batches by this number.
    schemaVersion:             PreparedBatches.manifestSchemaVersion,
    batchId,
    stage,
    generatedAt:               new Date().toISOString(),
    workingDirectory:          WORK_ROOT,
    groupSize,
    embeddedPacketLimitBytes:  EMBEDDED_PACKET_LIMIT_BYTES,
    generatedScriptByteBudget: GENERATED_SCRIPT_BYTE_BUDGET,
    scripts,
    // Beside `scripts`, which remain the way to re-run one group.
    driver,
    documents:                 prepared.map(({ document, packetBytes, fallbackReason }) => ({
      relpath:        document.relpath,
      cardPath:       document.cardPath,
      script:         documentToScript.get(document.relpath) ?? null,
      // Stated for every document, embedded or not.
      packetBytes,
      packetEmbedded: document.packetParts !== undefined,
      // Null when embedded; otherwise which of the two reasons (size, card prose) left it to be fetched.
      fallbackReason,
    })),
    // Empty on a card stage and stated anyway, so `--json` has one shape.
    pictures:                   [],
    oversizedPackets:           oversizedPackets.map((oversized) => ({ ...oversized })),
    scriptsOverBudget:          scripts.filter((script) => script.overBudget).map((script) => ({ file: script.file, scriptBytes: script.scriptBytes })),
    removedBatchDirectories,
    skipped:                    skipped.map((entry) => ({ documentPath: entry.documentPath, reason: entry.reason })),
    imagesAwaitingReadDecision: awaitingReadDecision.map((image) => image.documentPath),
    nextSteps:                  nextStepsFor(stage, skipped),
  };
  await Bun.write(join(batchDirectory, 'manifest.json'), `${JSON.stringify(manifestDocument, null, 1)}\n`);

  if (asJson) {
    console.log(JSON.stringify({ ...manifestDocument, batchDirectory }, null, 1));
    return;
  }
  reportPreparedBatch({
    stage,
    batchId,
    batchDirectory,
    scripts,
    driver,
    documents,
    oversizedPackets,
    cardProseFetchCount:             prepared.filter((entry) => cardProseKeptOutOf(entry)).length,
    removedBatchDirectories,
    skipped,
    imagesAwaitingReadDecisionCount: awaitingReadDecision.length,
  });
}

function cardProseKeptOutOf(entry: PreparedDocument): boolean {
  return entry.fallbackReason?.includes(CARD_PROSE_REASON) ?? false;
}

function readGroupSize(written: string | undefined, stage: BatchStage): number {
  if (written === undefined) return isPictureBatchStage(stage) ? DEFAULT_PICTURE_GROUP_SIZE : DEFAULT_GROUP_SIZE;
  const size = Number(written);
  if (!Number.isInteger(size) || size < 1) {
    console.error(
      `--group-size takes a whole number of ${isPictureBatchStage(stage) ? 'pictures' : 'documents'} per script, at least 1; ` +
        `got ${JSON.stringify(written)}.`,
    );
    process.exit(1);
  }
  return size;
}

/**
 * Every card still needing a reader: the worklist's cards needing prose, plus cards behind a document
 * changed in the review window. What cannot be prepared goes to `skipped` with `vkb new`'s reason —
 * documents with no card (corpus-wide, as readmitted folders carry no event) and documents with no
 * extraction.
 */
async function collectCreateCandidates(collection: {
  manifest:             Awaited<ReturnType<typeof loadManifest>>;
  cardByDocument:       Map<string, CardSummary>;
  sourceLabels:         Awaited<ReturnType<typeof loadSourceLabels>>;
  versionOfDocument:    Map<string, number>;
  allowedDocumentPaths: Set<string>;
  missingCards:         MissingCards;
  skipped:              SkippedDocument[];
}): Promise<BatchCandidate[]> {
  const {
    manifest, cardByDocument, sourceLabels, versionOfDocument, allowedDocumentPaths, missingCards, skipped
  } = collection;
  const events = await eventsSinceReview();
  const pendingByPath = mergeEventsPerDocument(events);
  const changedInWindow = new Set(
    [...pendingByPath.entries()].filter(([, pending]) => pending.type !== 'deleted' && pending.changedInWindow).map(([documentPath]) => documentPath.normalize('NFC')),
  );

  const candidateByPath = new Map<string, BatchCandidate>();
  for (const entry of collectCardsNeedingProse(manifest, cardByDocument, sourceLabels)) {
    const normalizedPath = entry.documentPath.normalize('NFC');
    const card = cardByDocument.get(normalizedPath);
    if (!card) continue;
    candidateByPath.set(normalizedPath, {
      documentPath: entry.documentPath,
      card,
      cardState:    stateOfCard(card, versionOfDocument.get(normalizedPath), changedInWindow.has(normalizedPath)),
      changed:      documentHasMovedOn(card, versionOfDocument.get(normalizedPath), changedInWindow.has(normalizedPath)),
      reason:       entry.state,
    });
  }

  for (const [documentPath, pending] of pendingByPath) {
    const normalizedPath = documentPath.normalize('NFC');
    if (pending.type === 'deleted' || candidateByPath.has(normalizedPath)) continue;
    if (!allowedDocumentPaths.has(normalizedPath)) continue;
    const card = cardByDocument.get(normalizedPath);
    if (!card) {
      // An agent could not tell a missing card file from a wrong path; the orchestrator scaffolds and prepares again.
      skipped.push({
        documentPath,
        reason: await reasonForMissingCard(documentPath, await extractionExists(documentPath), sourceLabels, missingCards.unreadableCards),
        cause:  'no-card',
      });
      continue;
    }
    if (!card.isStub && !isCardStale(card, versionOfDocument.get(normalizedPath), pending.changedInWindow)) continue;
    candidateByPath.set(normalizedPath, {
      documentPath,
      card,
      cardState: stateOfCard(card, versionOfDocument.get(normalizedPath), pending.changedInWindow),
      changed:   documentHasMovedOn(card, versionOfDocument.get(normalizedPath), pending.changedInWindow),
      reason:    'the document changed in this review window and its card has not been re-read',
    });
  }

  for (const [normalizedPath, candidate] of candidateByPath) {
    const cause = missingExtractionCauseOf(candidate.documentPath);
    if (cause === null) continue;
    candidateByPath.delete(normalizedPath);
    skipped.push({ documentPath: candidate.documentPath, reason: reasonForMissingExtraction(candidate.documentPath) ?? '', cause });
  }

  const alreadySkipped = new Set(skipped.map((entry) => entry.documentPath.normalize('NFC')));
  for (const documentPath of missingCards.documentsNeedingACard) {
    if (alreadySkipped.has(documentPath.normalize('NFC'))) continue;
    skipped.push({
      documentPath,
      reason: await reasonForMissingCard(documentPath, await extractionExists(documentPath), sourceLabels, missingCards.unreadableCards),
      cause:  'no-card',
    });
  }

  return [...candidateByPath.values()].sort((left, right) => left.documentPath.localeCompare(right.documentPath));
}

/**
 * Whether the document moved on since the card was stamped, which decides `--restamp`. Not merely
 * "changed in the window": a v1 stub whose document reached v3 before the checkpoint still needs it.
 */
function documentHasMovedOn(card: CardSummary, manifestVersion: number | undefined, changedInWindow: boolean): boolean {
  if (changedInWindow) return true;
  return card.sourceVersion !== null && manifestVersion !== undefined && card.sourceVersion < manifestVersion;
}

function stateOfCard(card: CardSummary, manifestVersion: number | undefined, changedInWindow: boolean): 'stub' | 'adopted' | 'stale' | 'current' {
  const state = cardStateOf(card, manifestVersion, changedInWindow);
  return state === 'none' ? 'stub' : state;
}

/** `--only` as a scope: a path naming nothing is refused. */
function applyOnlyFilter(candidates: BatchCandidate[], only: string[]): BatchCandidate[] {
  if (!only.length) return candidates;
  const wanted = new Set(only.map((relativePath) => relativePath.normalize('NFC')));
  const selected = candidates.filter((candidate) => wanted.has(candidate.documentPath.normalize('NFC')));
  const unmatched = [...wanted].filter((relativePath) => !selected.some((candidate) => candidate.documentPath.normalize('NFC') === relativePath));
  if (unmatched.length) {
    console.error(`--only names ${unmatched.length} document(s) this batch has no pending work for: ${unmatched.join(', ')}.`);
    console.error('  A path that is not in the worklist is a typo or work that is already done; `vkb new` says which.');
    process.exit(1);
  }
  return selected;
}

/**
 * One candidate with its packet parts assembled once. The composed text is measured, since that is
 * what a prompt carries; the parts are embedded, since the script composes them again.
 */
async function prepareDocument(
  candidate: BatchCandidate,
  shared: CardPacketShared,
  oversizedPackets: OversizedPacket[],
): Promise<PreparedDocument> {
  const facts = await extractionFactsFor(candidate.documentPath);
  const { parts, cardHoldsAuthoredProse } = await assembleCardPacketParts(candidate.card.absolutePath);
  const packetBytes = Buffer.byteLength(
    composeCardPacket(parts, shared, { includeExtraction: true, includeEndOfPacket: true }),
    'utf8',
  );
  const packetFits = packetBytes <= EMBEDDED_PACKET_LIMIT_BYTES;
  if (!packetFits) oversizedPackets.push({ documentPath: candidate.documentPath, bytes: packetBytes });
  const fallbackReasons = [...(packetFits ? [] : [OVERSIZED_PACKET_REASON]), ...(cardHoldsAuthoredProse ? [CARD_PROSE_REASON] : [])];

  const document: GeneratedBatchDocument = {
    relpath:        candidate.documentPath,
    cardPath:       candidate.card.cardPath,
    extractionPath: knowledgeBaseRelativeExtractionPathFor(candidate.documentPath),
    metaPath:       facts.metaPath ?? knowledgeBaseRelativeSidecarPathFor(candidate.documentPath),
    cardState:      candidate.cardState,
    changed:        candidate.changed,
  };

  // Never truncated, and never card prose in a script: an oversized packet, or one whose card holds
  // authored prose, is fetched by its own writer instead. A document embeds every part or none.
  if (!fallbackReasons.length) document.packetParts = parts;
  return { document, packetBytes, fallbackReason: fallbackReasons.length ? fallbackReasons.join('; ') : null };
}


/**
 * The two picture stages. The item is the key, never the document, so one picture in three decks
 * goes to one agent; `--only` names keys.
 */
async function preparePictureBatch(stage: BatchStage, groupSize: number, only: readonly string[], asJson: boolean): Promise<void> {
  const { awaitingDescription, awaitingVerification } = await collectPictureWork();
  // One read of `index/pictures.json` for the whole batch, never one per key. Read before `--only`,
  // whose refusal tells a rejected key from a typo.
  const pictureIndex = await readPictureIndex();
  const candidates = applyOnlyFilterToPictures(stage, stage === 'describe' ? awaitingDescription : awaitingVerification, only, pictureIndex);

  if (!candidates.length) {
    // Earlier batches of this stage are swept on this path too, so no stale driver stays runnable.
    const removedBatchDirectories = await PreparedBatches.removeOtherBatchesOfStage(BATCHES, stage, null);
    reportNothingToPrepare({
      stage, asJson, skipped: [], imagesAwaitingReadDecision: [], removedBatchDirectories
    });
    return;
  }

  const oversizedPackets: OversizedPacket[] = [];
  const prepared: PreparedPicture[] = [];
  // `Object.hasOwn`: `entries` is parsed JSON, so `constructor` would answer with a function.
  const indexEntryFor = (key: string): PictureIndexEntry | undefined =>
    (pictureIndex && Object.hasOwn(pictureIndex.entries, key) ? pictureIndex.entries[key] : undefined);
  for (const candidate of candidates) {
    prepared.push(await preparePicture(candidate, indexEntryFor(candidate.key), stage, oversizedPackets));
  }
  const pictures = prepared.map((entry) => entry.picture);

  // Read before the id: the shipped script holds the prompts.
  const scriptTemplate = await Bun.file(BATCH_WORKFLOW_SCRIPT_SOURCE).text();
  // Empty rather than absent, so the script gets one shape on both paths.
  const corpus: GeneratedBatchCorpusFacts = {
    workingDirectory: WORK_ROOT,
    contentLanguage:  CORPUS_CONFIG.content_language,
    glossaryPath:     toPosixPath(relative(WORK_ROOT, GLOSSARY_FILE)),
    shared:           { fieldContract: '', conventions: null },
  };
  const batchId = batchIdFor({
    stage, documents: [], pictures, groupSize, scriptTemplate, shared: corpus.shared
  }, batchDateStamp(new Date()));
  const batchDirectory = join(BATCHES, batchId);
  await mkdir(batchDirectory, { recursive: true });
  const removedBatchDirectories = await PreparedBatches.removeOtherBatchesOfStage(BATCHES, stage, batchId);

  const groups = groupPicturesIntoScripts({
    scriptTemplate, stage, batchId, corpus, pictures, groupSize
  });

  const scripts: PreparedScript[] = [];
  const pictureToScript = new Map<string, string>();
  for (const [groupIndex, group] of groups.entries()) {
    const file = `${stage}-${groupIndex + 1}.workflow.js`;
    const scriptPath = join(batchDirectory, file);
    const scriptText = buildGeneratedBatchWorkflowScript({
      scriptTemplate,
      stage,
      batchId,
      scriptNumber: groupIndex + 1,
      scriptCount:  groups.length,
      batch:        {
        ...corpus,
        groupSize: group.items.length,
        documents: [],
        pictures:  group.items,
      },
    });
    await Bun.write(scriptPath, scriptText);
    scripts.push({
      file,
      path:          scriptPath,
      documentCount: group.items.length,
      scriptBytes:   Buffer.byteLength(scriptText, 'utf8'),
      overBudget:    group.aloneOverBudget,
    });
    for (const picture of group.items) pictureToScript.set(picture.key, file);
  }

  const driver = { file: `${stage}.workflow.js`, path: join(batchDirectory, `${stage}.workflow.js`) };
  await Bun.write(driver.path, buildBatchDriverScript({
    stage,
    batchId,
    scripts: scripts.map((script) => ({ file: script.file, path: script.path, documentCount: script.documentCount })),
  }));
  await removeScriptsThisRunDidNotWrite(batchDirectory, new Set([...scripts.map((script) => script.file), driver.file]));

  const manifestDocument = {
    schemaVersion:             PreparedBatches.manifestSchemaVersion,
    batchId,
    stage,
    generatedAt:               new Date().toISOString(),
    workingDirectory:          WORK_ROOT,
    groupSize,
    embeddedPacketLimitBytes:  EMBEDDED_PACKET_LIMIT_BYTES,
    generatedScriptByteBudget: GENERATED_SCRIPT_BYTE_BUDGET,
    scripts,
    driver,
    // Empty on a picture stage and stated anyway, so `--json` has one shape.
    documents:                 [],
    pictures:                  prepared.map(({ picture, packetBytes }) => ({
      key:            picture.key,
      label:          picture.label,
      documentCount:  picture.documentCount,
      folders:        picture.folders,
      cropPath:       picture.cropPath,
      script:         pictureToScript.get(picture.key) ?? null,
      // Null on `verify-pictures`, which builds no packet; `fallbackReason` stays null there too.
      packetBytes,
      packetEmbedded: picture.packet !== undefined,
      fallbackReason: stage === 'describe' && picture.packet === undefined
        ? `packet over ${EMBEDDED_PACKET_LIMIT_BYTES} bytes — fetched at run time, never truncated`
        : null,
    })),
    oversizedPackets:           oversizedPackets.map((oversized) => ({ ...oversized })),
    scriptsOverBudget:          scripts.filter((script) => script.overBudget).map((script) => ({ file: script.file, scriptBytes: script.scriptBytes })),
    removedBatchDirectories,
    skipped:                    [],
    imagesAwaitingReadDecision: [],
    nextSteps:                  nextStepsFor(stage),
  };
  await Bun.write(join(batchDirectory, 'manifest.json'), `${JSON.stringify(manifestDocument, null, 1)}\n`);

  if (asJson) {
    console.log(JSON.stringify({ ...manifestDocument, batchDirectory }, null, 1));
    return;
  }
  reportPreparedPictureBatch({
    stage, batchId, batchDirectory, scripts, driver, pictures, oversizedPackets, removedBatchDirectories
  });
}

/**
 * One picture with its packet, or the fetch prompt when over the limit. Only the describe stage has
 * a packet: the verifier's prompt is the crop and the description, so placement text would only
 * consume the script's byte budget.
 */
async function preparePicture(
  candidate: PictureNeedingWork,
  indexEntry: PictureIndexEntry | undefined,
  stage: BatchStage,
  oversizedPackets: OversizedPacket[],
): Promise<PreparedPicture> {
  const picture: GeneratedBatchPicture = {
    key:           candidate.key,
    label:         candidate.label,
    kind:          candidate.kind,
    documentCount: candidate.documentCount,
    folders:       candidate.folders,
    // Absolute: the agent cannot `Read` a knowledge-base-relative path.
    cropPath:      candidate.cropPath === null ? null : join(KB, candidate.cropPath),
  };

  let packetBytes: number | null = null;
  if (stage === 'describe') {
    // The command's own builder, so the agent reads exactly what `vkb picture packet` prints.
    const section = await buildPicturePacketSection(candidate.key, indexEntry);
    packetBytes = Buffer.byteLength(section.printed, 'utf8');
    if (packetBytes <= EMBEDDED_PACKET_LIMIT_BYTES) picture.packet = section.printed;
    else oversizedPackets.push({ documentPath: candidate.key, bytes: packetBytes });
  }
  if (stage === 'verify-pictures') {
    // Every copy of a key is byte-identical, so the first folder that holds one answers.
    for (const documentPath of candidate.folders) {
      const stored = await readDescription(extractionFolderFor(documentPath), candidate.key);
      if (!stored) continue;
      picture.description = {
        kind:          stored.kind,
        description:   stored.description,
        text:          stored.text,
        describedFrom: stored.describedFrom,
        describedAt:   stored.describedAt,
      };
      break;
    }
  }
  return { picture, packetBytes };
}

/**
 * `--only` over keys, as a scope. On `verify-pictures` a key judged NOT sound is refused as describe
 * work, not as a typo or finished work.
 */
function applyOnlyFilterToPictures(
  stage: BatchStage,
  candidates: readonly PictureNeedingWork[],
  only: readonly string[],
  pictureIndex: PictureIndex | null,
): PictureNeedingWork[] {
  if (!only.length) return [...candidates];
  const wanted = new Set(only.map((written) => written.trim().toLowerCase()));
  const selected = candidates.filter((candidate) => wanted.has(candidate.key) || wanted.has(candidate.label));
  const unmatched = [...wanted].filter(
    (written) => !selected.some((candidate) => candidate.key === written || candidate.label === written),
  );
  if (!unmatched.length) return selected;
  const judgedUnsound = stage === 'verify-pictures' ? unmatched.filter((written) => namesAKeyJudgedUnsound(written, pictureIndex)) : [];
  const otherwiseUnmatched = unmatched.filter((written) => !judgedUnsound.includes(written));
  if (judgedUnsound.length) {
    console.error(`--only names ${judgedUnsound.length} picture(s) a check already judged NOT sound: ${judgedUnsound.join(', ')}.`);
    console.error('  A rejected description is on the describe list, not this one: `vkb batch prepare describe --only "<key>"` prepares it.');
  }
  if (otherwiseUnmatched.length) {
    console.error(`--only names ${otherwiseUnmatched.length} picture(s) this stage has no pending work for: ${otherwiseUnmatched.join(', ')}.`);
    console.error('  A key or label that is not in the worklist is a typo or work that is already done; `vkb new` says which.');
  }
  process.exit(1);
}

function namesAKeyJudgedUnsound(written: string, pictureIndex: PictureIndex | null): boolean {
  if (!pictureIndex) return false;
  return Object.entries(pictureIndex.entries).some(
    ([key, entry]) => entry.unsound && (key === written || pictureLabelOf(key) === written),
  );
}

/**
 * Delete scripts an earlier prepare of this same batch left: the id is content-addressed, so this
 * makes a re-prepare an overwrite rather than a merge. Only `*.workflow.js`, only in this directory.
 */
async function removeScriptsThisRunDidNotWrite(batchDirectory: string, written: Set<string>): Promise<void> {
  for (const entry of await readdir(batchDirectory)) {
    if (!entry.endsWith('.workflow.js') || written.has(entry)) continue;
    await rm(join(batchDirectory, entry), { force: true });
  }
}

/**
 * Run the driver first, then its own next steps (imported, so both name the same ones). After a
 * checking run this is the list for one that rejected nothing; only the driver's summary knows otherwise.
 */
const RUN_THE_DRIVER_STEP = 'run the generated driver with the Workflow tool';

/** One step per skip cause present, in a fixed order, since the causes have different remedies. */
function settleSkippedDocumentsSteps(skipped: readonly SkippedDocument[]): string[] {
  const causes = new Set(skipped.map((entry) => entry.cause));
  const steps: string[] = [];
  if (causes.has('no-card')) {
    steps.push(
      'settle every skipped document with no card as its reason says — most often `vkb sync`, which scaffolds its card — ' +
        'then `vkb batch prepare create --json` again',
    );
  }
  if (causes.has('extraction-missing-or-failed')) {
    steps.push('report every document skipped for a missing or failed extraction to the user, and write no card for it — the next `vkb sync` retries the extraction');
  }
  if (causes.has('no-extractor')) {
    steps.push(
      'fill the card of every document skipped for having no extractor yourself, reading the document itself where its reason says, ' +
        'with `vkb card fill` — no batch agent is given one',
    );
  }
  if (causes.has('image-not-read')) {
    steps.push('settle every image skipped for having no stored reading as its reason says, before anybody writes its card');
  }
  return steps;
}

function nextStepsFor(stage: BatchStage, skipped: readonly SkippedDocument[] = []): string[] {
  // `vkb index` between stages: they select on `index/pictures.json`'s flags, which `vkb picture fill`
  // does not move.
  if (stage === 'describe') return [RUN_THE_DRIVER_STEP, 'vkb index', 'vkb batch prepare verify-pictures --json'];
  // Again before the cards, since checked descriptions change the join a card agent reads. A run with
  // an unsound verdict goes back to describe instead, which only the driver can know.
  if (stage === 'verify-pictures') return [RUN_THE_DRIVER_STEP, 'vkb index', 'vkb batch prepare create --json'];
  // A create run is the last stage: the card lint and the checkpoint follow.
  return [RUN_THE_DRIVER_STEP, ...settleSkippedDocumentsSteps(skipped), ...NEXT_STEPS_AFTER_A_BATCH];
}

function nothingToPrepareSentenceFor(stage: BatchStage, skippedDocumentCount: number): string {
  if (stage === 'describe') {
    return 'No picture needs describing: every one this corpus offers a reader already has a description. Nothing was written.';
  }
  if (stage === 'verify-pictures') {
    return 'No stored picture description is missing a second opinion. Nothing was written.';
  }
  // Not said of a corpus with skipped documents, where it would be false.
  if (skippedDocumentCount) {
    return 'No card is ready to write: every card on disk is a finished reading of its document, and the documents below have none to write into. Nothing was written.';
  }
  return 'No card needs writing: every active document\'s card is a finished reading of the version on disk. Nothing was written.';
}

function reportNothingToPrepare(report: {
  stage:                      BatchStage;
  asJson:                     boolean;
  skipped:                    SkippedDocument[];
  imagesAwaitingReadDecision: string[];
  removedBatchDirectories:    string[];
}): void {
  const {
    stage, asJson, skipped, imagesAwaitingReadDecision, removedBatchDirectories
  } = report;
  if (asJson) {
    console.log(JSON.stringify({
      schemaVersion:     PreparedBatches.manifestSchemaVersion,
      stage,
      batchId:           null,
      batchDirectory:    null,
      scripts:           [],
      // Null rather than omitted, so `--json` has one shape on both paths.
      driver:            null,
      documents:         [],
      pictures:          [],
      oversizedPackets:  [],
      scriptsOverBudget: [],
      removedBatchDirectories,
      skipped:           skipped.map((entry) => ({ documentPath: entry.documentPath, reason: entry.reason })),
      imagesAwaitingReadDecision,
      nextSteps:         nextStepsFor(stage, skipped).slice(1),
    }, null, 1));
    return;
  }
  console.log(nothingToPrepareSentenceFor(stage, skipped.length));
  reportRemovedBatches(stage, removedBatchDirectories);
  reportSkipped(skipped, imagesAwaitingReadDecision.length);
}

/** The batches this run superseded, naming the stage the sweep was scoped to. */
function reportRemovedBatches(stage: BatchStage, removedBatchDirectories: string[]): void {
  if (!removedBatchDirectories.length) return;
  console.log(`\n  ${removedBatchDirectories.length} superseded ${stage} batch(es) removed from .vkb/batches/ — their packets described a corpus that has moved on:`);
  for (const removed of removedBatchDirectories) console.log(`    ${removed}`);
}

function reportPreparedPictureBatch(report: {
  stage:                   BatchStage;
  batchId:                 string;
  batchDirectory:          string;
  scripts:                 PreparedScript[];
  driver:                  { file: string; path: string };
  pictures:                GeneratedBatchPicture[];
  oversizedPackets:        OversizedPacket[];
  removedBatchDirectories: string[];
}): void {
  const {
    stage, batchId, batchDirectory, scripts, driver, pictures, oversizedPackets, removedBatchDirectories
  } = report;
  const embeddedCount = pictures.filter((picture) => picture.packet !== undefined).length;
  const withoutACrop = pictures.filter((picture) => picture.cropPath === null);
  console.log(
    `Batch ${batchId}: ${pictures.length} picture(s) in ${scripts.length} script(s), ` +
      // The checking stage carries no packet by design, so "0 of 40 embedded" would mislead.
      (stage === 'describe'
        ? `${embeddedCount} with the packet already in the agent's prompt.`
        : 'each with its stored description already in the agent\'s prompt.'),
  );
  for (const script of scripts) console.log(`  ${script.path}   ${script.documentCount} picture(s)`);
  for (const oversized of oversizedPackets) {
    console.log(
      `  ! ${oversized.documentPath}: its packet is ${oversized.bytes.toLocaleString('en')} bytes, over the ` +
        `${EMBEDDED_PACKET_LIMIT_BYTES.toLocaleString('en')}-byte embedding limit. It is NOT truncated — that agent runs ` +
        '`vkb picture packet` itself, exactly as it did before this command existed.',
    );
  }
  for (const script of scripts.filter((candidate) => candidate.overBudget)) {
    console.log(
      `  ! ${script.file} carries one picture and still weighs ${script.scriptBytes.toLocaleString('en')} bytes, over the ` +
        `${GENERATED_SCRIPT_BYTE_BUDGET.toLocaleString('en')}-byte script budget. There is no smaller group to split it into; ` +
        'run that script directly (`Workflow({ scriptPath })`) before the driver.',
    );
  }
  if (withoutACrop.length) {
    console.log(
      `\n  ${withoutACrop.length} picture(s) have no crop on disk. Their agents are told so and report them rather than` +
        '\n  describing from anything else — `vkb sync` cuts a crop for every picture this worklist offers, so a missing one' +
        '\n  means the run that should have cut it has not happened yet.',
    );
  }
  reportRemovedBatches(stage, removedBatchDirectories);
  console.log(`\n  Manifest: ${join(batchDirectory, 'manifest.json')}`);
  console.log('  Run the whole batch with one call — the driver starts every script above and merges what they return:');
  console.log(`    Workflow({ scriptPath: "${driver.path}" })`);
  console.log('  A single script above is still a `scriptPath` of its own — that is how one group is redone after a fix.');
  for (const step of nextStepsFor(stage).slice(1)) console.log(`  Then: ${step}`);
  // Human output only: `--json` keeps the clean-run list, since only the driver knows the verdicts.
  if (stage === 'verify-pictures') {
    console.log('  If any verdict comes back unsound, the driver\'s summary sends you back through `vkb batch prepare describe --json` instead.');
  }
}

function reportPreparedBatch(report: {
  stage:                           BatchStage;
  batchId:                         string;
  batchDirectory:                  string;
  scripts:                         PreparedScript[];
  driver:                          { file: string; path: string };
  documents:                       GeneratedBatchDocument[];
  oversizedPackets:                OversizedPacket[];
  /** Left to fetch their packet because the stored card holds prose. */
  cardProseFetchCount:             number;
  removedBatchDirectories:         string[];
  skipped:                         SkippedDocument[];
  imagesAwaitingReadDecisionCount: number;
}): void {
  const {
    stage, batchId, batchDirectory, scripts, driver, documents, oversizedPackets, cardProseFetchCount, removedBatchDirectories, skipped
  } = report;
  const embeddedCount = documents.filter((document) => document.packetParts !== undefined).length;
  console.log(
    `Batch ${batchId}: ${documents.length} document(s) in ${scripts.length} script(s), ` +
      `${embeddedCount} with the packet already in the agent's prompt.`,
  );
  for (const script of scripts) console.log(`  ${script.path}   ${script.documentCount} document(s)`);
  for (const oversized of oversizedPackets) {
    console.log(
      `  ! ${oversized.documentPath}: its packet is ${oversized.bytes.toLocaleString('en')} bytes, over the ` +
        `${EMBEDDED_PACKET_LIMIT_BYTES.toLocaleString('en')}-byte embedding limit. It is NOT truncated — that agent fetches ` +
        'its own packet with `vkb card packet`, exactly as it did before this command existed.',
    );
  }
  if (cardProseFetchCount) {
    console.log(
      `  ${cardProseFetchCount} document(s) whose card already holds authored prose fetch their own packet at run time: ` +
        'card prose is never written into a batch script. The manifest names each one.',
    );
  }
  for (const script of scripts.filter((candidate) => candidate.overBudget)) {
    console.log(
      `  ! ${script.file} carries one document and still weighs ${script.scriptBytes.toLocaleString('en')} bytes, over the ` +
        `${GENERATED_SCRIPT_BYTE_BUDGET.toLocaleString('en')}-byte script budget. There is no smaller group to split it into; ` +
        'run that script directly (`Workflow({ scriptPath })`) before the driver, and if the runtime refuses to read it, ' +
        'prepare that document on its own with `--only` once its packet is smaller.',
    );
  }
  reportRemovedBatches(stage, removedBatchDirectories);
  reportSkipped(skipped, report.imagesAwaitingReadDecisionCount);
  console.log(`\n  Manifest: ${join(batchDirectory, 'manifest.json')}`);
  console.log('  Run the whole batch with one call — the driver starts every script above and merges what they return:');
  console.log(`    Workflow({ scriptPath: "${driver.path}" })`);
  console.log('  A single script above is still a `scriptPath` of its own — that is how one group is redone after a fix.');
  for (const step of nextStepsFor(stage).slice(1)) console.log(`  Then: ${step}`);
}

function reportSkipped(skipped: SkippedDocument[], imagesAwaitingReadDecisionCount: number): void {
  if (skipped.length) {
    // Not "pending": most are outside the review window; what they share is having no card.
    console.log(`\n  ${skipped.length} document(s) the worklist names could not be prepared, each for the reason given:`);
    for (const entry of skipped) console.log(`    ${entry.documentPath}: ${entry.reason}`);
    for (const step of settleSkippedDocumentsSteps(skipped)) console.log(`  ${step.charAt(0).toUpperCase()}${step.slice(1)}.`);
  }
  if (imagesAwaitingReadDecisionCount) {
    console.log(
      `\n  ${imagesAwaitingReadDecisionCount} image(s) are awaiting a read decision and are never prepared: reading one takes ` +
        'a person\'s yes about that file (the Labels tab of `vkb open`), and the answer may be `ignored`. `vkb new` lists them.',
    );
  }
}
