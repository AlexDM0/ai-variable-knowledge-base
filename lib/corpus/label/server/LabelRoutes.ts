/**
 * The label feature's three routes — state, preview, commit — mounted by `lib/ui/server/OpenServer.ts`
 * under `/api/labels/`, which applies session, origin and content-type checks first.
 *
 * Every toggle in the page is browser-local staging; enforcement runs once, at commit, against the
 * final state, so "ignore this folder, keep four files in it" never deletes and re-asks for cards.
 * A commit must quote a preview's fingerprint and the labels version it was staged against, and the
 * version is checked again inside the gate immediately before the save, so a second tab or a sync
 * cannot be written over. Progress goes to the gate's ticket, not down the commit's own response.
 * Every refusal is an `HttpError`; anything unforeseen is logged and answered with a fixed sentence,
 * since its message may quote a path.
 */
import { readdir } from 'fs/promises';
import { join }    from 'path';

import { imageReadingFactsOf, isImageDocument } from '../../../content/extraction/ImageReading';
import { collectCards }                         from '../../../knowledge/card/Card';
import { CORPUS_CONFIG, DOCS, HAS_CONFIG }      from '../../../platform/Paths';
import { loadManifest }                         from '../../Manifest';
import {
  isSkippableDocumentName,
  ignoredDocumentPathsUnder,
  isDocumentAllowed,
  loadSourceLabels,
  normalizedLabelIndex,
  normalizedReliabilityIndex,
  resolveReliabilityFromIndex,
  saveSourceLabels,
  type NormalizedLabelIndex,
  type NormalizedReliabilityIndex,
  type SourceLabel,
  type SourceLabels,
} from '../../SourceLabels';
import { LabelKeyUtil }      from '../../util/LabelKeyUtil';
import { applySourceLabels } from '../LabelEnforcement';
import type {
  LabelCommitPipeline,
  LabelCommitResponse,
  LabelCommitStageReport,
  LabelEnforcementSummary,
  LabelPreviewResponse,
  LabelsChangedOnDiskRefusal,
  LabelStateResponse,
  LabelTreeNode
} from '../LabelPayloads';

/** `finish` is called exactly once on every path out of a granted commit, or no operation could start again. */
export type LabelCommitGateTicket =
  | {
    granted: true;
    reportProgress(report: LabelCommitStageReport): void;
    /** Writes past the registry's console capture: these failures quote paths owed only to the terminal. */
    writeToTerminal(...values: unknown[]): void;
    finish(outcome: { ok: true; summary: string } | { ok: false; error: string }): void;
  }
  | { granted: false; runningOperationName: string };

/**
 * May a commit start? In production, `vkb open`'s corpus-wide operation registry. A second operation
 * is refused, not queued: the preview the user saw would describe a corpus that no longer exists.
 */
export interface LabelCommitGate {
  begin(): LabelCommitGateTicket;
}

export interface LabelRoutesOptions {
  /**
   * What a commit runs after the labels are saved and enforced. Required, so a caller cannot forget
   * the rebuild and leave search answering from withdrawn documents; supplied by the command so this
   * layer does not import `lib/pipeline/`. A rejection is reported as a failure, never escapes.
   */
  runPipeline: LabelCommitPipeline;
  /** Asked before a commit changes anything; see `LabelCommitGate`. */
  commitGate:  LabelCommitGate;
}

/** The three handlers, as the server mounts them. Every one answers with a `Response` and never throws. */
export interface LabelRoutes {
  /** `GET /api/labels/state`. */
  state(request: Request): Promise<Response>;
  /** `POST /api/labels/preview`. */
  preview(request: Request): Promise<Response>;
  /** `POST /api/labels/commit`. */
  commit(request: Request): Promise<Response>;
}

/** A refusal whose message is safe for the browser. `bodyFields` lets the page tell the two 412s apart. */
class HttpError extends Error {
  readonly status:     number;
  readonly bodyFields: Readonly<Record<string, unknown>>;
  constructor(status: number, message: string, bodyFields: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.status = status;
    this.bodyFields = bodyFields;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type':  'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

/** What the browser is told about a failure nobody foresaw, whose own message stays in the terminal. */
const INTERNAL_ERROR_SENTENCE = 'The label routes hit an internal error. See the terminal running `vkb open`.';

/** An `HttpError` is answered as meant; anything else is logged, and the browser gets a fixed sentence. */
async function answeredAsResponse(handler: () => Promise<Response>): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof HttpError) return jsonResponse({ ...error.bodyFields, error: error.message }, error.status);
    console.error('vkb open: the label routes hit an unexpected error while answering a request:', error);
    return jsonResponse({ error: INTERNAL_ERROR_SENTENCE }, 500);
  }
}

/** A refusal per request: the mounting server may run outside a working directory (the dev page harness). */
function assertWorkingDirectoryIsConfigured(): void {
  if (!HAS_CONFIG) throw new HttpError(503, 'No vkb working directory was found, so there are no source labels to read or change.');
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'The request body is not valid JSON.');
  }
}

/** Refused at the door rather than relying on the deletion guard one layer down. */
function reasonLabelPathIsUnacceptable(labelPath: string): string | null {
  if (labelPath.trim().length === 0) return 'it is empty';
  if (labelPath.includes('\0')) return 'it contains a NUL character';
  if (labelPath.startsWith('/') || labelPath.startsWith('\\')) return 'it is an absolute path';
  if (/^[A-Za-z]:[\\/]?/.test(labelPath)) return 'it names a Windows drive';
  // Both separators: a key written on Windows may use backslashes.
  if (labelPath.split(/[\\/]/).includes('..')) return 'it contains a ".." segment';
  return null;
}

/**
 * Every rejection is a 400. All four keys are required: defaulting the reliability half once let a
 * commit wipe the file's ratings. Unlike the file reader, an invalid entry refuses the whole request
 * rather than being dropped, since silently keeping a subset of what was staged loses a decision.
 */
export function parseStagedLabelsPayload(payload: unknown): SourceLabels {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new HttpError(400, 'The request body must be a JSON object with a mode, a labels map, a reliability mode and a reliability map.');
  }
  const body = payload as { mode?: unknown; labels?: unknown; reliabilityMode?: unknown; reliability?: unknown };
  if (body.mode !== 'blacklist' && body.mode !== 'whitelist') {
    throw new HttpError(400, `Unknown mode ${JSON.stringify(body.mode)} — expected "blacklist" or "whitelist".`);
  }
  if (body.reliabilityMode !== 'opt-out' && body.reliabilityMode !== 'opt-in') {
    throw new HttpError(400, `Unknown reliability mode ${JSON.stringify(body.reliabilityMode)} — expected "opt-out" or "opt-in".`);
  }
  const rawLabels = body.labels;
  if (typeof rawLabels !== 'object' || rawLabels === null || Array.isArray(rawLabels)) {
    throw new HttpError(400, 'The "labels" value must be a JSON object mapping corpus-relative paths to labels.');
  }
  const acceptedEntries: [string, SourceLabel][] = [];
  for (const [labelPath, labelValue] of Object.entries(rawLabels as Record<string, unknown>)) {
    const rejectionReason = reasonLabelPathIsUnacceptable(labelPath);
    if (rejectionReason) throw new HttpError(400, `Rejected the label path ${JSON.stringify(labelPath)}: ${rejectionReason}.`);
    if (labelValue !== 'data' && labelValue !== 'ignored') {
      throw new HttpError(400, `The label for ${JSON.stringify(labelPath)} is ${JSON.stringify(labelValue)} — expected "data" or "ignored".`);
    }
    acceptedEntries.push([labelPath.normalize('NFC'), labelValue]);
  }
  // `Object.fromEntries`, since a folder may be named "__proto__".
  return {
    mode:            body.mode,
    labels:          Object.fromEntries(acceptedEntries),
    reliabilityMode: body.reliabilityMode,
    reliability:     Object.fromEntries(parseStagedReliabilityEntries(body.reliability)),
  };
}

/** Checked, never clamped or coerced: `"0.5"` and out-of-range values are refused. */
function parseStagedReliabilityEntries(rawReliability: unknown): [string, number][] {
  if (typeof rawReliability !== 'object' || rawReliability === null || Array.isArray(rawReliability)) {
    throw new HttpError(400, 'The "reliability" value must be a JSON object mapping corpus-relative paths to ratings from 0 to 1.');
  }
  const acceptedRatings: [string, number][] = [];
  for (const [ratingPath, ratingValue] of Object.entries(rawReliability as Record<string, unknown>)) {
    const rejectionReason = reasonLabelPathIsUnacceptable(ratingPath);
    if (rejectionReason) throw new HttpError(400, `Rejected the rating path ${JSON.stringify(ratingPath)}: ${rejectionReason}.`);
    if (typeof ratingValue !== 'number' || !Number.isFinite(ratingValue) || ratingValue < 0 || ratingValue > 1) {
      throw new HttpError(400, `The rating for ${JSON.stringify(ratingPath)} is ${JSON.stringify(ratingValue)} — expected a number from 0 to 1.`);
    }
    acceptedRatings.push([ratingPath.normalize('NFC'), ratingValue]);
  }
  return acceptedRatings;
}

/** Key order normalized, so the version and the fingerprint agree about what counts as the same state. */
function canonicalLabelsStateOf(sourceLabels: SourceLabels): unknown[] {
  const canonicalLabelEntries = Object.entries(sourceLabels.labels).sort(([leftPath], [rightPath]) => LabelKeyUtil.compareByCodePoint(leftPath, rightPath));
  const canonicalRatingEntries = Object.entries(sourceLabels.reliability)
    .sort(([leftPath], [rightPath]) => LabelKeyUtil.compareByCodePoint(leftPath, rightPath));
  return [sourceLabels.mode, canonicalLabelEntries, sourceLabels.reliabilityMode, canonicalRatingEntries];
}

function sha256HexOf(value: unknown): string {
  return new Bun.CryptoHasher('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * A digest of the record `loadSourceLabels` made, not the raw bytes, so the version names exactly the
 * read the page was handed. A missing file has the defaults' version.
 */
export function labelsVersionOf(labelsOnDisk: SourceLabels): string {
  return sha256HexOf(canonicalLabelsStateOf(labelsOnDisk));
}

/** The labels on disk and their version, from the one read — the only way this module asks for either. */
async function readLabelsOnDisk(): Promise<{ labelsOnDisk: SourceLabels; labelsVersion: string }> {
  const labelsOnDisk = await loadSourceLabels();
  return { labelsOnDisk, labelsVersion: labelsVersionOf(labelsOnDisk) };
}

/** A 412 `labelsChangedOnDisk` unless the labels on disk are still at the claimed version. */
async function labelsOnDiskAtClaimedVersion(claimedLabelsVersion: string): Promise<SourceLabels> {
  const { labelsOnDisk, labelsVersion } = await readLabelsOnDisk();
  if (labelsVersion !== claimedLabelsVersion) {
    const refusalFields: Omit<LabelsChangedOnDiskRefusal, 'error'> = { labelsChangedOnDisk: true };
    throw new HttpError(
      412,
      'The labels on disk changed after this state was read — another tab committed, or a sync moved a label — so nothing was changed. ' +
        'Read the labels again, re-apply what is still staged, and preview before committing.',
      refusalFields,
    );
  }
  return labelsOnDisk;
}

/**
 * Names one staged state plus the labels version it claims; the commit recomputes it and must match
 * a preview. A pure function of the payload — disk state would fail legitimate commits. All four
 * fields are hashed, since a commit saves both maps.
 */
export function computeStagedLabelsFingerprint(stagedLabels: SourceLabels, labelsVersion: string): string {
  return sha256HexOf([labelsVersion, ...canonicalLabelsStateOf(stagedLabels)]);
}

/** Absent (428) is distinct from wrong (412): never previewed versus previewed something else. */
function parseClaimedPreviewFingerprint(payload: unknown): string {
  const claimedFingerprint = (payload as { previewFingerprint?: unknown }).previewFingerprint;
  if (typeof claimedFingerprint !== 'string' || claimedFingerprint.length === 0) {
    throw new HttpError(
      428,
      'This commit named no preview. Call /api/labels/preview first and send its "stateFingerprint" back as "previewFingerprint", ' +
        'so that nothing is deleted without having been reported.',
    );
  }
  return claimedFingerprint;
}

/** Required: a request naming no version cannot tell whether the file under it moved. */
function parseClaimedLabelsVersion(payload: unknown): string {
  const claimedLabelsVersion = (payload as { labelsVersion?: unknown }).labelsVersion;
  if (typeof claimedLabelsVersion !== 'string' || claimedLabelsVersion.length === 0) {
    throw new HttpError(
      428,
      'This request named no labels version. Read /api/labels/state and send its "labelsVersion" back with the staged state, ' +
        'so that nothing saved since is overwritten without having been reported.',
    );
  }
  return claimedLabelsVersion;
}

/** The two prepared indexes and the two path sets the whole walk shares, gathered once. */
interface LabelTreeWalkContext {
  labelIndex:       NormalizedLabelIndex;
  reliabilityIndex: NormalizedReliabilityIndex;
  manifestPaths:    Set<string>;
  cardPaths:        Set<string>;
}

/** What a directory hands its children on both axes. */
interface InheritedTreeState {
  label:           SourceLabel;
  labelFrom:       string | null;
  reliability:     number;
  reliabilityFrom: string | null;
}

/**
 * Walked from the filesystem, not the manifest, so never-synced and already-ignored files are visible.
 * Each axis is carried down from the parent (equivalent to per-node resolution, which the spec checks).
 * A rating of 0 is a decision: presence is `!== null` and inheritance `??`, never a truthy test.
 */
async function buildLabelTree(
  absoluteDirectory: string,
  relativeDirectory: string,
  context: LabelTreeWalkContext,
  inherited: InheritedTreeState,
): Promise<LabelTreeNode[]> {
  let entries;
  try {
    entries = await readdir(absoluteDirectory, { withFileTypes: true });
  } catch {
    // One unreadable folder must not take the whole screen down.
    return [];
  }

  const directoryNodes: LabelTreeNode[] = [];
  const fileNodes: LabelTreeNode[] = [];
  for (const entry of entries) {
    const name = entry.name.normalize('NFC');
    const relativePath = relativeDirectory ? `${relativeDirectory}/${name}` : name;
    const explicitLabel = context.labelIndex.get(relativePath) ?? null;
    const effectiveLabel = explicitLabel ?? inherited.label;
    const decidingAncestor = explicitLabel ? null : inherited.labelFrom;
    const explicitReliability = context.reliabilityIndex.get(relativePath) ?? null;
    const effectiveReliability = explicitReliability ?? inherited.reliability;
    const decidingRatingAncestor = explicitReliability === null ? inherited.reliabilityFrom : null;

    if (entry.isDirectory()) {
      // Hidden directories are skipped, as sync.py does. A symlinked directory reports as a link, so is never followed.
      if (name.startsWith('.')) continue;
      directoryNodes.push({
        name,
        relativePath,
        isDirectory: true,
        children:    await buildLabelTree(join(absoluteDirectory, entry.name), relativePath, context, {
          label:           effectiveLabel,
          labelFrom:       explicitLabel ? relativePath : decidingAncestor,
          reliability:     effectiveReliability,
          reliabilityFrom: explicitReliability === null ? decidingRatingAncestor : relativePath,
        }),
        explicitLabel,
        effectiveLabel,
        inheritedFrom:            decidingAncestor,
        inManifest:               false,
        hasCard:                  false,
        isImage:                  false,
        readingState:             null,
        explicitReliability,
        effectiveReliability,
        reliabilityInheritedFrom: decidingRatingAncestor,
      });
      continue;
    }
    if (!entry.isFile() || isSkippableDocumentName(name)) continue;
    fileNodes.push({
      name,
      relativePath,
      isDirectory:              false,
      children:                 [],
      explicitLabel,
      effectiveLabel,
      inheritedFrom:            decidingAncestor,
      inManifest:               context.manifestPaths.has(relativePath),
      hasCard:                  context.cardPaths.has(relativePath),
      isImage:                  isImageDocument(relativePath),
      readingState:             null,
      explicitReliability,
      effectiveReliability,
      reliabilityInheritedFrom: decidingRatingAncestor,
    });
  }

  directoryNodes.sort((first, second) => compareNamesForDisplay(first.name, second.name));
  fileNodes.sort((first, second) => compareNamesForDisplay(first.name, second.name));
  return [...directoryNodes, ...fileNodes];
}

/**
 * Display only: numeric and in a named locale, so two people see one order. Stored orderings stay by
 * code point.
 */
const DISPLAY_NAME_COLLATOR = new Intl.Collator('en', { numeric: true });

/** Code point breaks collator ties (`v2` vs `v02`), which would otherwise follow the filesystem's listing order. */
export function compareNamesForDisplay(leftName: string, rightName: string): number {
  return DISPLAY_NAME_COLLATOR.compare(leftName, rightName) || LabelKeyUtil.compareByCodePoint(leftName, rightName);
}

/** Bounded, so a folder of thousands of pictures cannot exhaust file descriptors. */
const IMAGE_READING_BATCH_SIZE = 16;

/** A second pass after the walk, so the directory walk is not serialised behind sidecar IO. */
async function attachImageReadingStates(tree: LabelTreeNode[]): Promise<void> {
  const imageNodes: LabelTreeNode[] = [];
  const collectImageNodes = (nodes: LabelTreeNode[]): void => {
    for (const node of nodes) {
      if (node.isImage) imageNodes.push(node);
      if (node.children.length) collectImageNodes(node.children);
    }
  };
  collectImageNodes(tree);

  for (let batchStart = 0; batchStart < imageNodes.length; batchStart += IMAGE_READING_BATCH_SIZE) {
    await Promise.all(
      imageNodes.slice(batchStart, batchStart + IMAGE_READING_BATCH_SIZE).map(async (imageNode) => {
        try {
          imageNode.readingState = (await imageReadingFactsOf(imageNode.relativePath)).state;
        } catch {
          // An unparseable sidecar reads as "no reading", which sends the user to look at the image.
          imageNode.readingState = 'none';
        }
      }),
    );
  }
}

async function buildStateResponse(): Promise<LabelStateResponse> {
  // The labels and their version from one read, so the version names the file the tree was built from.
  const { labelsOnDisk: sourceLabels, labelsVersion } = await readLabelsOnDisk();
  const [manifest, cardsBySource] = await Promise.all([loadManifest(), collectCards()]);
  const manifestPaths = new Set(
    Object.entries(manifest.files)
      .filter(([, record]) => record.status !== 'deleted')
      .map(([relativePath]) => relativePath.normalize('NFC')),
  );
  const cardPaths = new Set([...cardsBySource.keys()].map((relativePath) => relativePath.normalize('NFC')));
  // The pipeline's own indexes, never a second build: the tree must be the one the pipeline acts on.
  const reliabilityIndex = normalizedReliabilityIndex(sourceLabels);
  const tree = await buildLabelTree(
    DOCS,
    '',
    {
      labelIndex: normalizedLabelIndex(sourceLabels), reliabilityIndex, manifestPaths, cardPaths
    },
    {
      label:           sourceLabels.mode === 'whitelist' ? 'ignored' : 'data',
      labelFrom:       null,
      // Asked of the resolver: the empty path has no entry and no ancestor, so this is the mode default.
      reliability:     resolveReliabilityFromIndex(reliabilityIndex, sourceLabels.reliabilityMode, '').reliability,
      reliabilityFrom: null,
    },
  );
  await attachImageReadingStates(tree);
  return {
    mode:              sourceLabels.mode,
    labels:            sourceLabels.labels,
    reliabilityMode:   sourceLabels.reliabilityMode,
    reliability:       sourceLabels.reliability,
    labelsVersion,
    tree,
    corpusName:        CORPUS_CONFIG.corpus_name ?? 'vkb',
    docsDirectoryName: CORPUS_CONFIG.docs_dir ?? 'Sources',
  };
}

/** Shared by preview and commit so the two cannot disagree; the labels on disk are the ones just version-checked. */
async function documentsRestoredBy(stagedLabels: SourceLabels, labelsOnDisk: SourceLabels): Promise<string[]> {
  const currentlyIgnoredPaths = await ignoredDocumentPathsUnder(labelsOnDisk);
  return currentlyIgnoredPaths.filter((documentPath) => isDocumentAllowed(stagedLabels, documentPath));
}

/** An unreadable documents folder would read as an empty corpus, so a commit is refused before anything is deleted. */
async function assertCommitPreconditionsHold(ticket: Extract<LabelCommitGateTicket, { granted: true }>): Promise<void> {
  try {
    await readdir(DOCS);
  } catch (error) {
    // Logged through the ticket, not forwarded: an fs error quotes the corpus's absolute path.
    ticket.writeToTerminal('vkb open: the corpus documents folder could not be read, so a label commit was refused:', error);
    throw new HttpError(
      503,
      'The corpus documents folder could not be read, so nothing was changed. See the terminal running `vkb open` for what went wrong.',
    );
  }
}

/** "1 card", "2 cards": the count and the noun, agreed. */
function countedNoun(count: number, singularNoun: string, pluralNoun: string): string {
  return `${count} ${count === 1 ? singularNoun : pluralNoun}`;
}

/** The one line a finished commit leaves on the operation panel. */
function describeFinishedCommit(summary: LabelEnforcementSummary, restoredDocuments: string[]): string {
  const removed = [
    countedNoun(summary.removedCards.length, 'card', 'cards'),
    countedNoun(summary.removedExtractions.length, 'extraction', 'extractions'),
    countedNoun(summary.removedRenderings.length, 'rendering', 'renderings'),
  ].join(', ');
  const restored = restoredDocuments.length === 0
    ? ''
    : `; ${countedNoun(restoredDocuments.length, 'document comes', 'documents come')} back with the next \`vkb sync\``;
  return `Labels saved and applied: removed ${removed}${restored}.`;
}

type LabelCommitOutcome = { ok: true; summary: string } | { ok: false; error: string };

/**
 * The commit after the gate grants it; `finish` is called once on every way out. The progress reporter
 * goes quiet once the commit is over, so a late report cannot show up as the next operation's step.
 */
async function runGrantedCommit(
  stagedLabels: SourceLabels,
  claimedLabelsVersion: string,
  ticket: Extract<LabelCommitGateTicket, { granted: true }>,
  runPipeline: LabelCommitPipeline,
): Promise<Response> {
  let commitIsOver = false;
  const reportStage = (report: LabelCommitStageReport): void => {
    if (commitIsOver) return;
    ticket.reportProgress({ stage: report.stage, completed: report.completed ?? null, total: report.total ?? null });
  };
  // What `finish` is told if something unforeseen throws.
  let outcome: LabelCommitOutcome = { ok: false, error: INTERNAL_ERROR_SENTENCE };
  try {
    // Preconditions before writes: the deletions below cannot be undone.
    await assertCommitPreconditionsHold(ticket);
    // Inside the granted section, so no other writer `vkb open` runs can land between this check and the save.
    const labelsBeingReplaced = await labelsOnDiskAtClaimedVersion(claimedLabelsVersion);
    // Read before the save overwrites the labels it is measured against.
    const restoredDocuments = await documentsRestoredBy(stagedLabels, labelsBeingReplaced);
    // Asked again with nothing between it and the save: a terminal `vkb sync` holds no lock this
    // process can see. Known limit: closing that window needs a lock both processes honour.
    await labelsOnDiskAtClaimedVersion(claimedLabelsVersion);
    // Enforced here rather than by `runPipeline`, so what is reported is a real sweep, not a prediction.
    reportStage({ stage: 'Saving the labels', completed: null, total: null });
    await saveSourceLabels(stagedLabels);
    // Read back: the writer canonicalises spellings, and the page must adopt the version as written.
    const { labelsOnDisk: savedLabels, labelsVersion: savedLabelsVersion } = await readLabelsOnDisk();
    reportStage({ stage: 'Removing the cards and extractions the labels withdrew', completed: null, total: null });
    const summary = await applySourceLabels(stagedLabels);
    let pipelineError: string | null = null;
    try {
      await runPipeline(reportStage);
    } catch (error) {
      // The labels stay saved; the failure is reported, not rolled back. Catching it keeps the server
      // alive, and the browser gets a sentence while the terminal gets the error, which quotes paths.
      ticket.writeToTerminal('The rebuild after a label commit failed:', error);
      pipelineError =
        'Your labels were saved and applied, but the rebuild that follows them failed. See the terminal running `vkb open` for the reason, then run `vkb index`.';
    }
    outcome = pipelineError === null
      ? { ok: true, summary: describeFinishedCommit(summary, restoredDocuments) }
      : { ok: false, error: pipelineError };
    const commitResponse: LabelCommitResponse = {
      summary,
      restoredDocuments,
      savedState:    savedLabels,
      labelsVersion: savedLabelsVersion,
      pipelineRan:   pipelineError === null,
      pipelineError,
    };
    return jsonResponse(commitResponse);
  } catch (error) {
    if (error instanceof HttpError) outcome = { ok: false, error: error.message };
    throw error;
  } finally {
    commitIsOver = true;
    ticket.finish(outcome);
  }
}

export function createLabelRoutes(options: LabelRoutesOptions): LabelRoutes {
  const { runPipeline, commitGate } = options;

  async function preview(request: Request): Promise<Response> {
    assertWorkingDirectoryIsConfigured();
    const requestPayload = await readJsonBody(request);
    const stagedLabels = parseStagedLabelsPayload(requestPayload);
    const claimedLabelsVersion = parseClaimedLabelsVersion(requestPayload);
    // Refused at the preview too, so a tab learns at its next edit that the labels moved.
    const labelsOnDisk = await labelsOnDiskAtClaimedVersion(claimedLabelsVersion);
    // Never writes: the page calls this on every edit.
    const summary = await applySourceLabels(stagedLabels, { dryRun: true });
    const previewResponse: LabelPreviewResponse = {
      ...summary,
      restoredDocuments:      await documentsRestoredBy(stagedLabels, labelsOnDisk),
      // The parsed payload, the state the summary was computed from.
      previewedState:         stagedLabels,
      previewedLabelsVersion: claimedLabelsVersion,
      stateFingerprint:       computeStagedLabelsFingerprint(stagedLabels, claimedLabelsVersion),
    };
    return jsonResponse(previewResponse);
  }

  async function commit(request: Request): Promise<Response> {
    assertWorkingDirectoryIsConfigured();
    const requestPayload = await readJsonBody(request);
    const stagedLabels = parseStagedLabelsPayload(requestPayload);
    // Enforced server-side: the page's disabled button is a courtesy, not a safety mechanism.
    const claimedFingerprint = parseClaimedPreviewFingerprint(requestPayload);
    const claimedLabelsVersion = parseClaimedLabelsVersion(requestPayload);
    if (claimedFingerprint !== computeStagedLabelsFingerprint(stagedLabels, claimedLabelsVersion)) {
      throw new HttpError(
        412,
        'This commit names a preview of a different set of labels, so nothing was changed. Preview the state you are about to commit and send that preview\'s fingerprint.',
      );
    }
    // Only a commit that would go ahead asks the gate, so a refused one never holds the slot.
    const ticket = commitGate.begin();
    if (!ticket.granted) {
      throw new HttpError(
        409,
        `Another operation is running (${ticket.runningOperationName}), so nothing was changed. Wait for it to finish, then commit again.`,
      );
    }
    // The version is checked inside the granted section, not here, where a sync could still change it.
    return await runGrantedCommit(stagedLabels, claimedLabelsVersion, ticket, runPipeline);
  }

  return {
    state: () => answeredAsResponse(async () => {
      assertWorkingDirectoryIsConfigured();
      return jsonResponse(await buildStateResponse());
    }),
    preview: (request) => answeredAsResponse(() => preview(request)),
    commit:  (request) => answeredAsResponse(() => commit(request)),
  };
}
