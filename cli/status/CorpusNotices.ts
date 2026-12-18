// Notices a run prints but never acts on; each names the one command that clears it. Each comes as a
// collecting half (data, shared with `vkb open`) and a printing half, so page and terminal cannot disagree.
import {
  EXTRACTOR_VERSION,
  extractionCoverageGaps,
  surveyExtractorVersions,
  type ExtractionCoverageGap
} from '../../lib/content/extraction/ExtractionMeta';
import { imageReadPermissionOf, imageReadingFactsOf, isImageDocument } from '../../lib/content/extraction/ImageReading';
import { suggestContentLanguage, type LanguageSuggestion }             from '../../lib/content/language/Detect';
import { detectPossibleMoves }                                         from '../../lib/corpus/Changelog';
import type { Manifest }                                               from '../../lib/corpus/Manifest';
import { isDocumentAllowed, type SourceLabels }                        from '../../lib/corpus/SourceLabels';
import type { Bm25Index }                                              from '../../lib/knowledge/search/Bm25';
import { CORPUS_CONFIG }                                               from '../../lib/platform/Paths';
import type { DenseIndexNotice, StatusNotices }                        from '../../lib/ui/Contracts';

/** The image notice as data: the three groups a person, an agent and a stale reading each own. */
export type ImageReadingsNotice = NonNullable<StatusNotices['imageReadings']>;

export type OutdatedExtractionsNotice = NonNullable<StatusNotices['outdatedExtractions']>;

/** Documents whose format holds text that no extractor claims. */
export async function reportExtractionCoverageGaps(activeDocumentPaths: readonly string[]): Promise<void> {
  printExtractionCoverageGaps(extractionCoverageGaps(activeDocumentPaths));
}

export function printExtractionCoverageGaps(gaps: readonly ExtractionCoverageGap[]): void {
  if (!gaps.length) return;
  const total = gaps.reduce((count, gap) => count + gap.documentPaths.length, 0);
  console.log(`\nExtraction gap: ${total} document(s) hold text no extractor reads, so they are absent from search:`);
  for (const gap of gaps) {
    console.log(`  ${gap.extension} ×${gap.documentPaths.length} — ${gap.reason}`);
    for (const documentPath of gap.documentPaths.slice(0, GAP_DOCUMENTS_SHOWN)) console.log(`      ${documentPath}`);
    if (gap.documentPaths.length > GAP_DOCUMENTS_SHOWN) console.log(`      …and ${gap.documentPaths.length - GAP_DOCUMENTS_SHOWN} more`);
  }
}

// Enough to recognize which documents are meant without turning one gap into a directory listing.
const GAP_DOCUMENTS_SHOWN = 5;

/** Images nothing has read, in three groups: a person's decision, an agent's work, and a stale reading. */
export async function reportImageReadings(activeDocumentPaths: readonly string[], sourceLabels: SourceLabels): Promise<void> {
  printImageReadingsNotice(await imageReadingsNotice(activeDocumentPaths, sourceLabels));
}

/** The collecting half of the image notice: null when no image is waiting on anything. */
export async function imageReadingsNotice(activeDocumentPaths: readonly string[], sourceLabels: SourceLabels): Promise<ImageReadingsNotice | null> {
  const awaitingDecision: string[] = [];
  const awaitingRead: string[] = [];
  const stale: string[] = [];
  let read = 0;
  for (const documentPath of activeDocumentPaths) {
    if (!isImageDocument(documentPath)) continue;
    // An ignored image is decided, not undecided; the manifest still holds it until the next sync.
    if (!isDocumentAllowed(sourceLabels, documentPath)) continue;
    if (!imageReadPermissionOf(sourceLabels, documentPath).permitted) {
      awaitingDecision.push(documentPath);
      continue;
    }
    const { state } = await imageReadingFactsOf(documentPath);
    if (state === 'none') awaitingRead.push(documentPath);
    else if (state === 'stale') stale.push(documentPath);
    else read++;
  }
  if (!awaitingDecision.length && !awaitingRead.length && !stale.length) return null;
  return {
    awaitingDecision, awaitingRead, stale, read,
  };
}

/** The printing half of the image notice; silent for null. */
export function printImageReadingsNotice(notice: ImageReadingsNotice | null): void {
  if (!notice) return;
  const {
    awaitingDecision, awaitingRead, stale, read,
  } = notice;
  const total = awaitingDecision.length + awaitingRead.length + stale.length;
  console.log(`\nImages: ${total} of ${total + read} hold content nothing has read yet — an image has no text layer to extract.`);
  const group = (heading: string, paths: string[], remedy: string) => {
    if (!paths.length) return;
    console.log(`  ${paths.length} ${heading}`);
    for (const documentPath of paths.slice(0, GAP_DOCUMENTS_SHOWN)) console.log(`      ${documentPath}`);
    if (paths.length > GAP_DOCUMENTS_SHOWN) console.log(`      …and ${paths.length - GAP_DOCUMENTS_SHOWN} more`);
    console.log(`      ${remedy}`);
  };
  group(
    'awaiting a read decision — nobody has labelled the file itself, so nothing may read it:',
    awaitingDecision,
    'Settle each on the Labels tab of `vkb open`: `data` to have it read, `ignored` to leave it out.',
  );
  group(
    'labelled `data` on their own path and not yet read:',
    awaitingRead,
    'Read the image, then store what you wrote: `vkb extract fill "<relpath>"`.',
  );
  group(
    'read against bytes the image no longer has:',
    stale,
    'The picture changed under its reading — read it again and re-run `vkb extract fill "<relpath>"`.',
  );
}

/** Extractions produced by an older extractor, and the one command that clears them. */
export async function reportOutdatedExtractions(activeDocumentPaths: readonly string[]): Promise<void> {
  printOutdatedExtractionsNotice(await outdatedExtractionsNotice(activeDocumentPaths));
}

/** The collecting half: null when no extraction predates the current extractor. */
export async function outdatedExtractionsNotice(activeDocumentPaths: readonly string[]): Promise<OutdatedExtractionsNotice | null> {
  const survey = await surveyExtractorVersions(activeDocumentPaths);
  if (!survey.outdated) return null;
  return { outdated: survey.outdated, current: survey.current, extractorVersion: EXTRACTOR_VERSION };
}

/** The printing half; silent for null. */
export function printOutdatedExtractionsNotice(notice: OutdatedExtractionsNotice | null): void {
  if (!notice) return;
  console.log(
    `\nExtractions: ${notice.outdated} of ${notice.current + notice.outdated} predate the current extractor` +
      ` (v${notice.extractorVersion}) — no reading-order fix, ranked layout-risk flags, structured tables or pre-rendered pages.` +
      '\n  Redo them once, now rather than as documents trickle in:  vkb extract --all' +
      '\n  It changes no version, writes no changelog entry and touches no card.',
  );
}

// Enough to show what a batch introduced without turning the sync output into a glossary.
const CANDIDATES_SHOWN_AFTER_SYNC = 10;

/** Print the unknown abbreviations found in this batch's extractions; nothing when there are none. */
export async function reportGlossaryCandidates(documentPaths: string[]): Promise<void> {
  if (!documentPaths.length) return;
  const { scanForAcronymCandidates } = await import('../../lib/knowledge/glossary/Glossary');
  const { candidates } = await scanForAcronymCandidates(documentPaths, { skipMissing: true });
  if (!candidates.length) return;
  console.log(`\nGlossary: ${candidates.length} term(s) in these documents are not in the glossary yet:`);
  for (const candidate of candidates.slice(0, CANDIDATES_SHOWN_AFTER_SYNC)) console.log(`  ${candidate.term}  ×${candidate.occurrences}`);
  // The cap must announce itself: a list that silently stops reads as the complete set.
  if (candidates.length > CANDIDATES_SHOWN_AFTER_SYNC)
    console.log(`  …and ${candidates.length - CANDIDATES_SHOWN_AFTER_SYNC} more — run \`vkb glossary scan --pending\` for the full list.`);
  console.log(
    '  Context and snippets: `vkb glossary scan --pending`. Nothing was written — resolve each one from the extraction,\n' +
      '  then record it with `vkb glossary add "<term>" "<meaning>" --context "<where it is used>"`.',
  );
}

/**
 * Print deletions that look like a document that moved and was edited. Only a hint: nothing is
 * migrated on a similar filename, since a wrong match attributes one document's history to another.
 */
export function reportPossibleMoves(events: Parameters<typeof detectPossibleMoves>[0], manifest: Manifest): void {
  const possibleMoves = detectPossibleMoves(events, manifest);
  if (!possibleMoves.length) return;
  console.log('\nPossible move + edit (a deletion and a new document with a similar name):');
  for (const possibleMove of possibleMoves) console.log(`  ${possibleMove.oldPath}  →  ${possibleMove.newPath}`);
  console.log('  If they are the same document, its card and history belong to the new path:');
  console.log('  `vkb card move "<old relpath>" "<new relpath>"`. If not, ignore this.');
  // The checkpoint ends the hold: the first sync after it removes the old card and extraction.
  console.log('  Decide before `vkb new --done`: the old card and extraction are kept until that checkpoint,');
  console.log('  and the first `vkb sync` after it removes them.');
}

/** Whether the dense store is there and what blocks it. Silent on a corpus that has not opted into a model. */
export async function reportDenseIndexState(index: Bm25Index): Promise<void> {
  printDenseIndexNotice(await denseIndexNotice(index));
}

/** The collecting half: null on a corpus that has not opted into a model. */
export async function denseIndexNotice(index: Bm25Index): Promise<DenseIndexNotice | null> {
  const configured = CORPUS_CONFIG.embedding_model;
  if (!configured || configured === 'none') return null;
  const {
    embeddingModelById, embeddingToolInstallHint, findEmbeddingTool, installedModelFileSize
  } =
    await import('../../lib/content/Embedding');
  const model = embeddingModelById(configured);
  if (!model) return { state: 'unknown-model', configuredModel: configured };
  if (!findEmbeddingTool()) return { state: 'tool-missing', installHint: embeddingToolInstallHint() };
  if (installedModelFileSize(model) === null) return { state: 'model-missing', model: model.id };
  const { denseIndexCoverage, readDenseIndexIfCurrent } = await import('../../lib/knowledge/search/DenseIndexFile');
  const coverage = denseIndexCoverage(await readDenseIndexIfCurrent(index), index);
  if (!coverage.model) return { state: 'not-built' };
  return {
    state: 'built', model: coverage.model, embeddedChunks: coverage.embeddedChunks, totalChunks: coverage.totalChunks,
  };
}

/** The printing half; silent for null. */
export function printDenseIndexNotice(notice: DenseIndexNotice | null): void {
  if (!notice) return;
  switch (notice.state) {
    case 'unknown-model':
      console.log(`\nDense index: this corpus is configured for "${notice.configuredModel}", which is not a model vkb has.\n  Set one:  vkb config set embedding_model <model>`);
      return;
    case 'tool-missing':
      console.log(`\nDense index: not built — llama-server is not installed, so nothing can embed.\n  Install it:  ${notice.installHint}`);
      return;
    case 'model-missing':
      console.log(`\nDense index: not built — the ${notice.model} model is not downloaded.\n  Download it:  vkb embed install ${notice.model}`);
      return;
    case 'not-built':
      console.log('\nDense index: not built for this index — `vkb search` falls back to lexical search.\n  Build it:  vkb index');
      return;
    case 'built':
      console.log(`\nDense index: built — ${notice.embeddedChunks} of ${notice.totalChunks} chunks (${notice.model}).`);
      return;
  }
}

/** Print the detected content language when it convincingly differs from the configured one. */
export async function reportLanguageSuggestion(): Promise<void> {
  printLanguageSuggestion(await suggestContentLanguage());
}

/** The printing half of the language notice; its collecting half is `suggestContentLanguage` itself. */
export function printLanguageSuggestion(suggestion: LanguageSuggestion | StatusNotices['languageSuggestion']): void {
  if (!suggestion) return;
  const asPercentage = (ratio: number) => `${Math.round(ratio * 100)}%`;
  console.log(
    `\nLanguage: the extracted text looks like "${suggestion.detected}" ` +
      `(${suggestion.detected} ${asPercentage(suggestion.detectedRatio)} vs ${suggestion.configured} ${asPercentage(suggestion.configuredRatio)} stopword hits).` +
      `\n  If that is right: vkb config set content_language ${suggestion.detected}`,
  );
}

/** The five corpus-state notices as data; the dense notice is null when `index` is null. */
export async function collectStatusNotices(
  activeDocumentPaths: readonly string[],
  sourceLabels: SourceLabels,
  index: Bm25Index | null,
): Promise<StatusNotices> {
  return {
    languageSuggestion:  await suggestContentLanguage(),
    extractionGaps:      extractionCoverageGaps(activeDocumentPaths),
    imageReadings:       await imageReadingsNotice(activeDocumentPaths, sourceLabels),
    outdatedExtractions: await outdatedExtractionsNotice(activeDocumentPaths),
    denseIndex:          index ? await denseIndexNotice(index) : null,
  };
}

/** The five, in the order `vkb status` prints them. */
export function printStatusNotices(notices: StatusNotices): void {
  printLanguageSuggestion(notices.languageSuggestion);
  printExtractionCoverageGaps(notices.extractionGaps);
  printImageReadingsNotice(notices.imageReadings);
  printOutdatedExtractionsNotice(notices.outdatedExtractions);
  printDenseIndexNotice(notices.denseIndex);
}
