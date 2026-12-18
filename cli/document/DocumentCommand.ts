/** The commands whose subject is one document: `vkb doc`, `vkb extract`, `vkb render` and `vkb diff`. */
import { extname, relative }                             from 'path';
import type { RenderResult }                             from '../../lib/content/Render';
import { EXTRACTABLE_EXTENSIONS, readExtractionSidecar } from '../../lib/content/extraction/ExtractionMeta';
import {
  IMAGE_EXTENSIONS,
  READING_LEGIBILITIES,
  READING_SHAPES,
  imageFingerprint,
  imageReadPermissionOf,
  isImageDocument,
  validateReadingPatch,
  workingCopyPathFor,
  writeImageReading,
} from '../../lib/content/extraction/ImageReading';
import { ImageHeaderUtil }                                       from '../../lib/content/extraction/util/ImageHeaderUtil';
import { readEvents, type Event }                                from '../../lib/corpus/Changelog';
import { findManifestRecord, loadManifest, type ManifestRecord } from '../../lib/corpus/Manifest';
import {
  allowedDocuments,
  describeReliability,
  isDocumentAllowed,
  loadSourceLabels,
  reliabilityIsInUse,
  resolveReliability,
  type ReliabilityMode,
  type ResolvedReliability,
  type SourceLabels,
} from '../../lib/corpus/SourceLabels';
import { collectCards, type CardSummary }  from '../../lib/knowledge/card/Card';
import { renderCardMarkdown }              from '../../lib/knowledge/card/CardRender';
import { buildIndex }                      from '../../lib/knowledge/search/Bm25';
import {
  changedTextPathsInOutput,
  extractableDocumentsAmong,
  extractedPathsInOutput,
  extractionOutputForDisplay,
  readExtractionOutputReportingProgress,
} from '../../lib/pipeline/ExtractPass';
import { ignoredPathsArgumentsFor } from '../../lib/pipeline/PythonScripts';
import {
  DOCS,
  KB,
  VENV_PY,
  WORK_ROOT,
  requireConfig
} from '../../lib/platform/Paths';
import { resolveInsideRoot, toPosixPath } from '../../lib/platform/Platform';
import { EXTRACT_PY }                     from '../../lib/platform/ToolRoot';
import {
  OperationRefusal,
  type DocumentFactsDocument,
  type DocumentWithCardJsonDocument,
  type OperationCompletion,
  type OperationProgressReporter
} from '../../lib/ui/Contracts';
import type { ArgumentParser }                    from '../arguments/ArgumentParser';
import { requireCorpusRelativePath }              from '../arguments/CorpusPathArgument';
import { imageReadFactsFor, type ImageReadFacts } from '../worklist/DocumentRowFacts';
import { reportEnrichment }                       from './EnrichmentReport';
import { clearProgressLine, writeProgressLine }   from './ProgressLine';

const DOC_USAGE = 'vkb doc "<relpath under the working copy>" [--card] [--json]';

/**
 * `vkb doc "<relpath>"` — the manifest record, history, rating and where the card is. Card prose can
 * mislead an agent, so the card is shown only on `--card` (rendered for a person) or `--card --json`
 * (as stored, `schemaVersion` 4); plain `--json` is `schemaVersion` 2.
 */
export async function docCommand(commandArguments: ArgumentParser): Promise<void> {
  const { flag, positional, rejectExtraPositionals } = commandArguments;
  requireConfig();
  rejectExtraPositionals(1, DOC_USAGE);
  const documentPath = positional();
  if (!documentPath) {
    console.error(`Usage: ${DOC_USAGE}`);
    process.exit(1);
  }
  const showsCard = flag('card');
  const state = await documentStateOf(requireCorpusRelativePath(documentPath).normalize('NFC'));
  const {
    normalizedPath, record, events, card, staleAgainstVersion, sourceLabels, imageRead, reliability,
  } = state;

  if (flag('json')) {
    const factsDocument = documentFactsDocumentOf(state);
    // `card.document` is a v3 card, hence 4; without it, 2. Overwritten in place to stay the first key.
    const printed = showsCard
      ? {
        ...factsDocument,
        schemaVersion: 4 as const,
        card:          card && factsDocument.card ? { ...factsDocument.card, document: card.document } : null,
      } satisfies DocumentWithCardJsonDocument
      : factsDocument;
    console.log(JSON.stringify(printed, null, 1));
    return;
  }

  if (record) {
    // The hash first, because a version rests on it; the mtime is information only.
    console.log(
      `Manifest: v${record.version}, ${record.size} bytes, sha256 ${record.sha256 ? `${record.sha256.slice(0, 12)}…` : '(none recorded)'}, mtime ${record.mtime}` +
        `${record.status === 'deleted' ? `, DELETED as of ${record.deleted_at}` : ''}`,
    );
  } else console.log('Not in manifest.');
  if (events.length) console.log(`History: ${events.map((event) => `${event.ts.slice(0, 10)} ${event.type}${event.version ? ` v${event.version}` : ''}`).join(' · ')}`);
  // Only on a corpus that rates anything.
  if (reliabilityIsInUse(sourceLabels)) console.log(`Reliability: ${describeReliabilityWithRoute(reliability, sourceLabels.reliabilityMode)}`);
  // Not a rating but a card field, so shown with the card, labelled as the agent's, first line only.
  if (showsCard && card?.document.quality) {
    const { basis, estimate } = card.document.quality;
    const firstBasisLine = basis.split('\n').map((line) => line.trim()).find((line) => line.length > 0);
    console.log(`Quality estimate: ${estimate} (the reader's estimate)${firstBasisLine ? ` — ${firstBasisLine}` : ''}`);
  }
  if (imageRead) printImageReadState(normalizedPath, imageRead);
  if (card) {
    // An adopted card reads as the sentinel 0 here, and is named as adopted rather than as "v0".
    if (staleAgainstVersion !== null) {
      console.log(
        card.document.sourceVersion === 'adopted'
          ? `\n⚠ This card was adopted by \`vkb card move\` and has not been re-read against this document yet; the document is at v${staleAgainstVersion}.`
          : `\n⚠ This card was written against v${card.sourceVersion}; the document is at v${staleAgainstVersion} (see \`vkb diff\`).`,
      );
    }
    if (showsCard) {
      console.log(`\n— ${card.cardPath} —\n`);
      console.log(renderCardMarkdown(card.document));
      console.log(`  (\`vkb doc "${normalizedPath}" --card --json\` prints the card as stored.)`);
    } else {
      console.log(`\nCard: ${card.cardPath}`);
      // `vkb open` rather than `--card`: agents run this view and must not be pointed at the prose.
      console.log('  Not printed: an agent reaches a card only through `vkb search`. A person reads it in `vkb open`.');
    }
  } else console.log('No summary card found.');
}

interface DocumentState {
  normalizedPath:      string;
  record:              ManifestRecord | undefined;
  events:              Event[];
  /** The summary, not the stored card: the printed stale warning needs `sourceVersion` as a number. */
  card:                CardSummary | undefined;
  staleAgainstVersion: number | null;
  sourceLabels:        SourceLabels;
  imageRead:           ImageReadFacts | null;
  reliability:         ResolvedReliability;
}

async function documentStateOf(normalizedPath: string): Promise<DocumentState> {
  const record = findManifestRecord(await loadManifest(), normalizedPath);
  const events = (await readEvents()).filter((event) => event.path.normalize('NFC') === normalizedPath || event.old_path?.normalize('NFC') === normalizedPath);
  const card = (await collectCards()).get(normalizedPath);
  const staleAgainstVersion = record && card && card.sourceVersion !== null && card.sourceVersion < record.version ? record.version : null;
  // Only for an image; null otherwise, so "not an image" differs from "an image nobody has read".
  const sourceLabels = await loadSourceLabels();
  const imageRead = await imageReadFactsFor(normalizedPath, sourceLabels);
  // Resolved with its route: inherited and rated-on-this-file are different answers.
  const reliability = resolveReliability(sourceLabels, normalizedPath);
  return {
    normalizedPath, record, events, card, staleAgainstVersion, sourceLabels, imageRead, reliability,
  };
}

function documentFactsDocumentOf(state: DocumentState): DocumentFactsDocument {
  const { card } = state;
  return {
    schemaVersion: 2,
    documentPath:  state.normalizedPath,
    manifest:      state.record ?? null,
    history:       state.events,
    imageRead:     state.imageRead,
    // Unconditional: a consumer cannot ask whether the corpus uses ratings, and `route` names a default.
    reliability:   state.reliability,
    card:          card ? { path: card.cardPath, absolutePath: card.absolutePath, staleAgainstVersion: state.staleAgainstVersion } : null,
  };
}

/**
 * `vkb doc --json` as data, for `GET /api/documents`. A path leaving the working copy is a 400; an
 * unknown path is not a refusal.
 */
export async function documentFacts(documentPath: string): Promise<DocumentFactsDocument> {
  const normalizedPath = documentPath.normalize('NFC');
  if (resolveInsideRoot(DOCS, normalizedPath) === null) {
    throw new OperationRefusal(400, `Not a path inside the working copy: ${documentPath}. Give a path relative to the working copy, e.g. "Category/Document.pptx".`);
  }
  return documentFactsDocumentOf(await documentStateOf(normalizedPath));
}

/**
 * A rating and where it came from — this document, a folder above, or which mode default, since
 * "unrated" means five stars under `opt-out` and none under `opt-in`.
 */
function describeReliabilityWithRoute(resolved: ResolvedReliability, reliabilityMode: ReliabilityMode): string {
  const rating = describeReliability(resolved.reliability);
  switch (resolved.route) {
    case 'exact':
      return `${rating}, rated on this document`;
    case 'inherited':
      return `${rating}, inherited from "${resolved.viaPath}"`;
    case 'default':
      return `${rating}, by the ${reliabilityMode} default (unrated)`;
  }
}

/** An image's extracted text is a reading, not a measurement, and must say so. */
function printImageReadState(documentPath: string, facts: ImageReadFacts): void {
  if (!facts.readPermitted) {
    console.log(`\nImage: no reading — resolves to ${facts.labelDescription}, and only a label on this file itself permits a read.`);
    console.log('  A person settles it on the Labels tab of `vkb open`. An agent reports it and stops; never edit .vkb/labels.json.');
    return;
  }
  if (facts.readingState === 'none') {
    console.log('\nImage: labelled `data` on its own path, so it may be read — but nothing has read it yet.');
    console.log(`  Read it, then store what you wrote: \`vkb extract fill "${documentPath}"\`.`);
    return;
  }
  console.log(
    `\nImage: its extracted text is an AUTHORED READING${facts.readingState === 'stale' ? ' of bytes this image no longer has' : ''}` +
      ` — ${facts.shape}, legibility ${facts.legibility}.`,
  );
  console.log(
    facts.readingState === 'stale'
      ? `  The picture changed under it. Read it again and re-run \`vkb extract fill "${documentPath}"\`.`
      : '  Somebody wrote it by looking at the picture; nothing measured it. A claim of the form "value X belongs to item Y"' +
        '\n  is checked against the image itself, never against this text — the two are the same file.',
  );
}

// Per anchor, so a rewritten deck does not scroll the session away; --json is complete.
const LINES_PER_ANCHOR = 25;


const RENUMBERED_ANCHORS_SHOWN = 12;

// The list is capped, but the count above it never is.
const CHANGED_TEXT_PATHS_SHOWN = 25;

const EXTRACT_USAGE = 'vkb extract "<relpath>" | --all [--no-render]';
const EXTRACT_FILL_USAGE = 'vkb extract fill "<relpath>"   — the reading you wrote, as a JSON object on stdin';

/**
 * `vkb extract fill "<relpath>"` — store a reading of an image nobody can extract. It needs an exact
 * `data` label on the image's own path (an inherited one does not count); derived fields, including
 * `extractorVersion: null`, are stamped here and ignored if sent; the patch is validated whole.
 */
async function extractFillCommand(commandArguments: ArgumentParser, documentArgument: string | undefined): Promise<void> {
  const { rejectExtraPositionals } = commandArguments;
  requireConfig();
  if (!documentArgument) {
    console.error(`Usage: ${EXTRACT_FILL_USAGE}`);
    console.error(`         { "text": "…", "shape": ${READING_SHAPES.join('|')}, "legibility": ${READING_LEGIBILITIES.join('|')}, "method": "…" }`);
    console.error('       The relpath is the document\'s path under the working copy, as `vkb new` prints it.');
    process.exit(1);
  }
  rejectExtraPositionals(2, EXTRACT_FILL_USAGE);
  const documentPath = requireCorpusRelativePath(documentArgument);
  if (!isImageDocument(documentPath)) {
    console.error(`\`vkb extract fill\` stores a reading of an image; ${extname(documentPath) || 'this file'} is not one.`);
    console.error(`  Images: ${[...IMAGE_EXTENSIONS].sort().join(', ')}.`);
    console.error(
      EXTRACTABLE_EXTENSIONS.has(extname(documentPath).toLowerCase())
        ? `  vkb extracts a ${extname(documentPath)} itself — \`vkb extract "${documentPath}"\` re-runs it.`
        : `  No extractor handles a ${extname(documentPath) || 'file without an extension'}, and a reading is not a hatch for that:` +
          `\n  write the card from the document itself, in ${toPosixPath(relative(WORK_ROOT, DOCS))}/.`,
    );
    process.exit(1);
  }

  const manifest = await loadManifest();
  const record = findManifestRecord(manifest, documentPath);
  // Against the manifest, not the disk: an extraction no document owns would be swept yet indexed meanwhile.
  if (!record || record.status === 'deleted') {
    console.error(`Not an active document in this corpus: ${documentPath}`);
    console.error('  Run `vkb sync` first if it is new, or check the path with `vkb status`.');
    process.exit(1);
  }

  const permission = imageReadPermissionOf(await loadSourceLabels(), documentPath);
  if (!permission.permitted) {
    console.error(`No permission to read ${documentPath} — nothing was written.`);
    console.error(`  ${permission.refusal}`);
    console.error('\n  This is a person\'s decision, taken on the Labels tab of `vkb open`, which writes the exact entry that grants it.');
    console.error('  Never edit .vkb/labels.json to bring an image into scope. If you are an agent in a batch: report this and move on.');
    process.exit(1);
  }

  const imagePath = workingCopyPathFor(documentPath);
  if (imagePath === null || !(await Bun.file(imagePath).exists())) {
    console.error(`The manifest lists ${documentPath} but the working copy has no such file.`);
    console.error('  Run `vkb sync` — a reading has to be stamped against the bytes it was made from.');
    process.exit(1);
  }

  const patchText = await new Response(Bun.stdin.stream()).text();
  if (!patchText.trim()) {
    console.error('Nothing on stdin. Pipe the reading you wrote as a JSON object.');
    console.error(`  Usage: ${EXTRACT_FILL_USAGE}`);
    process.exit(1);
  }
  let patch: Record<string, unknown>;
  try {
    patch = JSON.parse(patchText) as Record<string, unknown>;
  } catch (error) {
    console.error(`That is not valid JSON: ${(error as Error).message}`);
    process.exit(1);
  }
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    console.error('Stdin must hold a JSON object holding the fields you wrote — nothing was written.');
    process.exit(1);
  }

  const { authored, problems, ignored } = validateReadingPatch(patch);
  if (!authored) {
    console.error(`That reading of ${documentPath} is not usable — nothing was written:`);
    for (const problem of problems) console.error(`  ${problem.location}: ${problem.message}`);
    process.exit(1);
  }

  const imageBytes = new Uint8Array(await Bun.file(imagePath).arrayBuffer());
  const written = await writeImageReading(documentPath, authored, {
    sourceSha256: await imageFingerprint(imagePath),
    pixels:       ImageHeaderUtil.pixelSizeOfImage(imageBytes),
    readAt:       new Date().toISOString(),
  });

  console.log(`Read stored for ${documentPath}  [${authored.shape}, legibility ${authored.legibility}]`);
  console.log(`  ${toPosixPath(relative(KB, written.textPath))}  (${authored.text.length} characters)`);
  console.log(`  ${toPosixPath(relative(KB, written.sidecarPath))}  — marked as an authored reading, stamped against this image's sha256`);
  if (ignored.length) {
    console.log(`  Ignored (stamped from the image and this command, not yours to write): ${ignored.join(', ')}`);
  }
  if (authored.legibility !== 'full') {
    console.log(`  ⚠ legibility "${authored.legibility}": \`vkb lint\` warns on every card resting on this, and it is right to.`);
  }
  // An image has no card until one is scaffolded, so the next two commands are named.
  const existingCard = (await collectCards()).get(documentPath.normalize('NFC'));
  console.log(
    existingCard
      ? `\nNext: write the card against this reading — \`vkb card fill "${existingCard.cardPath}"\`.`
      : `\nNext: \`vkb card new "${documentPath}"\` scaffolds the card, then \`vkb card fill\` writes it against this reading.`,
  );
  console.log('  Then `vkb index`, so search serves the reading rather than the corpus without it.');
}

/**
 * `vkb extract` — re-run extraction outside sync. Version-neutral by construction: no manifest,
 * changelog or card is touched. The index is rebuilt afterwards.
 */
export async function extractCommand(commandArguments: ArgumentParser): Promise<void> {
  const {
    flag, positional, positionals, rejectExtraPositionals
  } = commandArguments;
  requireConfig();
  // A different verb on the same noun; a corpus-relative path always has an extension.
  const [firstPositional, secondPositional] = positionals();
  if (firstPositional === 'fill') {
    await extractFillCommand(commandArguments, secondPositional);
    return;
  }
  const wantsWholeCorpus = flag('all');
  const documentArgument = positional();
  if (wantsWholeCorpus && documentArgument !== undefined) {
    console.error('--all re-extracts the whole corpus, so it takes no document path.');
    console.error(`  Usage: ${EXTRACT_USAGE}`);
    process.exit(1);
  }
  if (!wantsWholeCorpus && documentArgument === undefined) {
    console.error(`Usage: ${EXTRACT_USAGE}`);
    console.error('  Re-runs extraction, language detection and pre-rendering. It never changes a document\'s');
    console.error('  version and never touches a card — only the evidence layer beneath them.');
    process.exit(1);
  }
  rejectExtraPositionals(wantsWholeCorpus ? 0 : 1, EXTRACT_USAGE);
  const skipRendering = flag('no-render');

  const manifest = await loadManifest();
  const sourceLabels = await loadSourceLabels();
  // Label-allowed, not merely active: an ignored document's derived files were deleted on purpose.
  const activeDocumentPaths = allowedDocuments(manifest, sourceLabels).map(([documentPath]) => documentPath);
  let targets: string[];
  if (wantsWholeCorpus) {
    targets = extractableDocumentsAmong(activeDocumentPaths);
    if (!targets.length) {
      console.log(NOTHING_TO_EXTRACT);
      return;
    }
  } else {
    const documentPath = requireCorpusRelativePath(documentArgument!);
    // Against the manifest: an extraction no document owns would be deleted by the next sync.
    if (!activeDocumentPaths.some((activePath) => activePath.normalize('NFC') === documentPath.normalize('NFC'))) {
      if (!isDocumentAllowed(sourceLabels, documentPath)) {
        console.error(`That document is labelled ignored, so it has no extraction and no rendering: ${documentPath}`);
        console.error('  Mark it as data on the Labels tab of `vkb open` if it belongs in the knowledge base.');
        process.exit(1);
      }
      console.error(`Not an active document in this corpus: ${documentPath}`);
      console.error('  Run `vkb sync` first if it is new, or check the path with `vkb status`.');
      process.exit(1);
    }
    if (!EXTRACTABLE_EXTENSIONS.has(extname(documentPath).toLowerCase())) {
      console.error(`No extractor handles ${extname(documentPath) || 'this file'} — there is nothing to extract from ${documentPath}.`);
      console.error(`  Extractable formats: ${[...EXTRACTABLE_EXTENSIONS].sort().join(', ')}.`);
      // `vkb extract --all` must never look as though it could regenerate a reading.
      if (isImageDocument(documentPath))
        console.error(`  An image's text is authored, not extracted: read it and store the reading with \`vkb extract fill "${documentPath}"\`.`);
      process.exit(1);
    }
    targets = [documentPath];
  }

  const { extractionFailed } = await runExtraction({
    targets, wantsWholeCorpus, skipRendering, sourceLabels,
  });
  if (extractionFailed) process.exit(1);
}

const NOTHING_TO_EXTRACT = 'No document in this corpus has a format vkb can extract — nothing to do.';

interface ExtractionRun {
  extractionFailed: boolean;
  changedTextPaths: string[];
  chunkCount:       number;
}

/**
 * The re-extraction shared by `vkb extract` and `vkb open`. With `reportProgress`, progress goes
 * there instead of the terminal line. A failure is returned, not exited on.
 */
async function runExtraction(run: {
  targets:          string[];
  wantsWholeCorpus: boolean;
  skipRendering:    boolean;
  sourceLabels:     SourceLabels;
  reportProgress?:  OperationProgressReporter;
}): Promise<ExtractionRun> {
  const {
    targets, wantsWholeCorpus, skipRendering, sourceLabels, reportProgress,
  } = run;
  // A display callback that throws is ignored rather than allowed to end a corpus-wide run.
  const report = (stage: string, completed: number | null = null, total: number | null = null): void => {
    try {
      reportProgress?.({ stage, completed, total });
    } catch {
    }
  };
  console.log(`Re-extracting ${targets.length} document(s)${skipRendering ? ' (no rendering)' : ''}…`);
  console.log('  Versions, the changelog and the cards are left untouched — this replaces the extracted evidence only.');
  const ignoredPathsArgument = await ignoredPathsArgumentsFor(sourceLabels);
  // `--all` rather than every path, which could approach the OS command-line limit.
  const extractionArguments = wantsWholeCorpus ? ['--all'] : targets;
  // Only here: `vkb sync` moves versions and its changelog already records the changes.
  const scriptArguments = ['--docs-root', DOCS, '--kb-root', KB, '--report-changed-text', ...ignoredPathsArgument.arguments, ...extractionArguments];
  const extractProcess = Bun.spawn([VENV_PY, EXTRACT_PY, ...scriptArguments], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  // Streamed, since `--all` on a real corpus is minutes of work.
  const extractOutput = await readExtractionOutputReportingProgress(extractProcess.stdout, (progress) =>
    reportProgress
      ? report('Re-extracting', progress.completed, progress.total)
      : writeProgressLine(progress.completed, progress.total, progress.documentDescription),
  );
  if (!reportProgress) clearProgressLine();
  const extractionFailed = (await extractProcess.exited) !== 0;
  ignoredPathsArgument.cleanUp();
  // Corpus-wide runs keep only failures and `Note:` lines (a note may disclose a label-hidden file).
  // `extractionOutputForDisplay` drops the `[extracting] N` line in both cases.
  const outputToReport = extractionOutputForDisplay(extractOutput);
  const reportableLines =
    targets.length === 1
      ? outputToReport.split(/\r?\n/)
      : outputToReport.split(/\r?\n/).filter((line) => line.includes('[error]') || line.startsWith('Note:') || line.startsWith('Ignored by labels:'));
  for (const line of reportableLines) if (line.trim()) console.log(line.trimEnd());
  if (extractionFailed) {
    console.error('\n⚠ Some documents failed to extract (marked [error] above). Their previous extraction is gone,');
    console.error('  so they are missing from the index until the cause is fixed and this command is run again.');
  }

  // `vkb extract` moves no version, so this report is the only record of which readings it invalidated.
  const changedTextPaths = changedTextPathsInOutput(extractOutput);
  if (changedTextPaths.length) {
    console.log(`\nExtracted text changed for ${changedTextPaths.length} document(s) — the cards reading them are now describing different words:`);
    for (const documentPath of changedTextPaths.slice(0, CHANGED_TEXT_PATHS_SHOWN)) console.log(`  ${documentPath}`);
    if (changedTextPaths.length > CHANGED_TEXT_PATHS_SHOWN)
      console.log(`  …and ${changedTextPaths.length - CHANGED_TEXT_PATHS_SHOWN} more`);
    console.log('  Re-read them against the new text and revise their cards\' purpose and key points.');
  }

  await reportEnrichment(extractedPathsInOutput(extractOutput), {
    heading: 'Analysing and rendering',
    skipRendering,
    ...(reportProgress ? { onProgress: (_documentPath: string, completed: number, total: number) => report('Analysing and rendering', completed, total) } : {}),
  });

  report('Rebuilding the search index');
  const index = await buildIndex();
  console.log(`\nSearch index rebuilt: ${index.chunkCount} chunks.`);
  return { extractionFailed, changedTextPaths, chunkCount: index.chunkCount };
}

/**
 * `vkb extract --all` as `vkb open`'s Quality tab runs it. Partial failure is a refusal thrown after
 * the run, which still rebuilt the index over what did extract.
 */
export async function extractAll(reportProgress: OperationProgressReporter): Promise<OperationCompletion> {
  const manifest = await loadManifest();
  const sourceLabels = await loadSourceLabels();
  const targets = extractableDocumentsAmong(allowedDocuments(manifest, sourceLabels).map(([documentPath]) => documentPath));
  if (!targets.length) {
    console.log(NOTHING_TO_EXTRACT);
    return { summary: NOTHING_TO_EXTRACT };
  }
  const outcome = await runExtraction({
    targets, wantsWholeCorpus: true, skipRendering: false, sourceLabels, reportProgress,
  });
  const summary =
    `Re-extracted ${targets.length} document(s)` +
    (outcome.changedTextPaths.length ? `; the extracted text changed for ${outcome.changedTextPaths.length} of them` : '') +
    `; search index rebuilt: ${outcome.chunkCount} chunks.`;
  if (outcome.extractionFailed) {
    throw new OperationRefusal(
      500,
      `${summary} Some documents failed to extract (marked [error] in the log); they are missing from the index until the cause is fixed and this is run again.`,
    );
  }
  return { summary };
}

/** One document's pages; 503 when the machine has no converter at all. */
async function renderPagesOf(documentPath: string, page: number | undefined): Promise<RenderResult> {
  const { MissingRenderToolError, RenderError, renderDocument: renderDocumentPages } = await import('../../lib/content/Render');
  try {
    return await renderDocumentPages(documentPath, page !== undefined ? { page } : {});
  } catch (error) {
    if (error instanceof RenderError) throw new OperationRefusal(error instanceof MissingRenderToolError ? 503 : 422, `Cannot render: ${error.message}`);
    throw error;
  }
}

async function renderReportLines(result: RenderResult): Promise<string[]> {
  const { displayPath } = await import('../../lib/content/Render');
  return [
    // Which application laid the page out is part of what a claim about the page rests on.
    `${result.fromCache ? 'Cached' : 'Rendered'}: ${result.pages.length} page(s) of ${result.documentPath}  [${result.converter}]`,
    ...result.pages.map((renderedPage) => `  page ${renderedPage.page}: ${displayPath(renderedPage.file)}`),
  ];
}

/**
 * The refusals a render makes before reporting a stage, so they are the route's own status rather
 * than a failed outcome behind a 202. Asks the library's own `lookUpWorkingCopyDocument` (containment
 * of the document and of its pages folder, normalised path, exact case) and `isRenderableDocumentPath`.
 * The 400 never repeats the path. A machine without `pdftoppm` is still refused only later, because
 * a cached render needs none.
 */
async function refuseDocumentNobodyCanRender(documentPath: string): Promise<string> {
  const { isRenderableDocumentPath, lookUpWorkingCopyDocument, unrenderableFormatMessage } = await import('../../lib/content/Render');
  const lookup = await lookUpWorkingCopyDocument(documentPath);
  if (lookup.outcome === 'outside') {
    throw new OperationRefusal(400, 'Cannot render: that path is not inside the working copy. Paths are relative to the copy, e.g. "Category/Document.pptx".');
  }
  if (lookup.outcome === 'missing') {
    throw new OperationRefusal(404, `Cannot render: there is no document at "${printablePathOf(documentPath)}" in the working copy. Run \`vkb sync\` if it is new.`);
  }
  if (lookup.outcome === 'spelled-differently') {
    throw new OperationRefusal(
      404,
      `Cannot render: there is no document at "${printablePathOf(documentPath)}" in the working copy — it spells that path ` +
        `"${printablePathOf(lookup.documentPath)}", and a path is matched exactly, case included.`,
    );
  }
  if (lookup.outcome === 'folder') throw new OperationRefusal(404, `Cannot render: "${printablePathOf(documentPath)}" is a folder, not a document.`);
  if (!isRenderableDocumentPath(lookup.documentPath)) throw new OperationRefusal(422, `Cannot render: ${unrenderableFormatMessage(lookup.documentPath)}`);
  return lookup.documentPath;
}

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/gu;

/** Control characters, NUL included, written as `\u` escapes. */
function printablePathOf(documentPath: string): string {
  return documentPath.replace(CONTROL_CHARACTER_PATTERN, (character) => `\\u${character.codePointAt(0)!.toString(16).padStart(4, '0')}`);
}

/**
 * `vkb render "<path>"` as `vkb open`'s Quality tab runs it; refuses via `refuseDocumentNobodyCanRender`
 * before the first stage, then renders under the working copy's spelling.
 */
export async function renderDocument(documentPath: string, reportProgress: OperationProgressReporter): Promise<OperationCompletion> {
  const workingCopyDocumentPath = await refuseDocumentNobodyCanRender(documentPath);
  try {
    reportProgress({ stage: `Rendering ${workingCopyDocumentPath}`, completed: null, total: null });
  } catch {
  }
  const lines = await renderReportLines(await renderPagesOf(workingCopyDocumentPath, undefined));
  for (const line of lines) console.log(line);
  return { summary: lines[0] ?? `Rendered ${workingCopyDocumentPath}.` };
}

export async function renderCommand(commandArguments: ArgumentParser): Promise<void> {
  const { option, positional, rejectExtraPositionals } = commandArguments;
  requireConfig();
  rejectExtraPositionals(1, 'vkb render "<relpath under the working copy>" [--page N]');
  const documentPath = positional();
  if (!documentPath) {
    console.error('Usage: vkb render "<relpath under the working copy>" [--page N]');
    process.exit(1);
  }
  const requestedPage = option('page');
  // `--page 0` would make pdftoppm render the whole document into one file name.
  if (requestedPage !== undefined && !(/^\d+$/.test(requestedPage) && Number(requestedPage) >= 1)) {
    console.error(`--page takes a page number of 1 or higher, got "${requestedPage}".`);
    process.exit(1);
  }
  let lines: string[];
  try {
    lines = await renderReportLines(await renderPagesOf(documentPath, requestedPage !== undefined ? Number(requestedPage) : undefined));
  } catch (error) {
    if (!(error instanceof OperationRefusal)) throw error;
    console.error(error.message);
    process.exit(1);
  }
  for (const line of lines) console.log(line);
}

export async function diffCommand(commandArguments: ArgumentParser): Promise<void> {
  const { flag, positional, rejectExtraPositionals } = commandArguments;
  requireConfig();
  rejectExtraPositionals(1, 'vkb diff "<relpath under the working copy>" [--json]');
  const documentPath = positional();
  if (!documentPath) {
    console.error('Usage: vkb diff "<relpath under the working copy>" [--json]');
    process.exit(1);
  }
  requireCorpusRelativePath(documentPath);
  const { diffExtraction } = await import('../../lib/content/extraction/Diff');
  const result = await diffExtraction(documentPath).catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
  if (!result) {
    if (flag('json')) console.log(JSON.stringify({
      document: documentPath, archivedVersion: null, anchors: [], renumberedAnchors: []
    }, null, 1));
    else console.log(`No archived extraction for ${documentPath} — this document has not changed since it was first indexed, so there is nothing to diff.`);
    return;
  }
  if (flag('json')) {
    console.log(JSON.stringify(result, null, 1));
    return;
  }
  console.log(`${result.document}: v${result.archivedVersion} → current`);
  // Anchors are text-bearing units, so the document's own total is printed beside them when it differs.
  const comparedAnchorCount = result.anchors.length + result.unchangedAnchors + result.renumberedAnchors.length;
  const currentSidecar = await readExtractionSidecar(documentPath);
  const documentUnitTotal = currentSidecar?.anchors.count ?? 0;
  const unitLabel = currentSidecar?.anchors.unit;
  const unitsWithoutText = documentUnitTotal - comparedAnchorCount;
  const totalSuffix =
    unitLabel && unitsWithoutText > 0
      ? ` (the document has ${documentUnitTotal} ${unitLabel}s; ${unitsWithoutText} ${unitsWithoutText === 1 ? 'carries' : 'carry'} no comparable text)`
      : '';
  console.log(
    `  ${result.anchors.length} anchor(s) differ, ${result.unchangedAnchors} unchanged` +
      (result.renumberedAnchors.length ? `, ${result.renumberedAnchors.length} unchanged but renumbered` : '') +
      `.${totalSuffix}`,
  );
  // "0 anchors differ" cannot tell a re-save from content the extractor cannot read, so name where to look.
  if (result.textIdentical) {
    console.log(
      `  The extracted text is identical to v${result.archivedVersion}, so whatever changed is outside it:\n` +
        '  document properties, tracked changes, headers/footers, or the layout. Open the document itself\n' +
        '  rather than the extraction — and note that the card is still stale, correctly.',
    );
  }
  if (result.renumberedAnchors.length) {
    const shown = result.renumberedAnchors.slice(0, RENUMBERED_ANCHORS_SHOWN).map((renumbered) => `${renumbered.previousAnchor} → ${renumbered.anchor}`);
    const hiddenCount = result.renumberedAnchors.length - shown.length;
    console.log(`  renumbered: ${shown.join(', ')}${hiddenCount ? `, …and ${hiddenCount} more (--json lists them all)` : ''}`);
  }
  for (const anchorDiff of result.anchors) {
    console.log(`\n■ ${anchorDiff.anchor || '(whole document)'}${anchorDiff.previousAnchor ? ` (was ${anchorDiff.previousAnchor})` : ''} — ${anchorDiff.kind}`);
    for (const line of anchorDiff.removedLines.slice(0, LINES_PER_ANCHOR)) console.log(`  - ${line.trim()}`);
    if (anchorDiff.removedLines.length > LINES_PER_ANCHOR) console.log(`  - … ${anchorDiff.removedLines.length - LINES_PER_ANCHOR} more removed line(s)`);
    for (const line of anchorDiff.addedLines.slice(0, LINES_PER_ANCHOR)) console.log(`  + ${line.trim()}`);
    if (anchorDiff.addedLines.length > LINES_PER_ANCHOR) console.log(`  + … ${anchorDiff.addedLines.length - LINES_PER_ANCHOR} more added line(s)`);
  }
  if (result.anchors.length) console.log('\nUse this to revise the card\'s purpose and key points — what the change means is still your reading.');
}
