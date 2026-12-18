/**
 * Summary cards: where a card belongs on disk, scaffolding one, and following a renamed document.
 * The scaffold fills in only what is deterministically knowable; prose and date are left to whoever
 * reads the document.
 */
import { mkdirSync, statSync } from 'fs';
import { rename, rm }          from 'fs/promises';
import {
  dirname,
  extname,
  join,
  relative
} from 'path';
import { readExtractionSidecar }                                                           from '../../content/extraction/ExtractionMeta';
import { resolveLanguagePack }                                                             from '../../content/language/Language';
import { findManifestRecord, loadManifest }                                                from '../../corpus/Manifest';
import { isDocumentAllowed, loadSourceLabels }                                             from '../../corpus/SourceLabels';
import { extractionFolderIdentityOf, removeExtractionFolder, type ExtractionFolderLookup } from '../../platform/ExtractionLayout';
import {
  CORPUS_CONFIG,
  KB,
  SUMMARIES,
  WORK_ROOT
} from '../../platform/Paths';
import { toPosixPath }                    from '../../platform/Platform';
import { walkCards, CARD_FILE_EXTENSION } from './CardFiles';
import { loadCard, saveCard }             from './CardIo';
import {
  emptyCardDocument,
  isStubCard,
  type CardDocument,
  type CardStatusValue
} from './CardSchema';

/**
 * In-memory sentinel for a file's `"adopted"`: 0 is older than every manifest version, so every
 * staleness comparison fails closed until the card is re-read.
 */
export const ADOPTED_SOURCE_VERSION = 0;

function comparableSourceVersion(sourceVersion: CardDocument['sourceVersion']): number | null {
  if (sourceVersion === null) return null;
  return sourceVersion === 'adopted' ? ADOPTED_SOURCE_VERSION : sourceVersion;
}

/** A candidate shorter than 25 characters is not a sentence, so an abbreviation like "nr. 4" does not end one. */
export function firstSentenceOf(text: string, maximumLength = 200): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  for (const match of collapsed.matchAll(/[.!?](?:\s|$)/g)) {
    const end = match.index + 1;
    if (end >= 25) return collapsed.slice(0, end).length > maximumLength ? collapsed.slice(0, maximumLength).trimEnd() + '…' : collapsed.slice(0, end);
  }
  return collapsed.length > maximumLength ? collapsed.slice(0, maximumLength).trimEnd() + '…' : collapsed;
}

export interface CardSummary {
  cardPath:      string; // relative to the KB directory, "/"-separated
  absolutePath:  string;
  title:         string;
  status:        CardStatusValue;
  purpose:       string; // flattened to one line
  /** null for an unstamped card, ADOPTED_SOURCE_VERSION for an adopted one. */
  sourceVersion: number | null;
  isStub:        boolean;
  document:      CardDocument;
}

/**
 * Cards the last sweep could not read. Callers read a missing card as "no card yet"; the scaffold
 * must not, or it writes a second card for a document that has one.
 */
const unreadableCardPaths: string[] = [];

export function lastSweepHadUnreadableCards(): boolean {
  return unreadableCardPaths.length > 0;
}

/**
 * Every card, keyed by each NFC-normalized source path it names. A card that does not parse is
 * reported and skipped rather than aborting the sweep.
 */
export async function collectCards(): Promise<Map<string, CardSummary>> {
  const cardBySource = new Map<string, CardSummary>();
  for (const summary of await collectCardSummaries()) {
    for (const source of summary.document.sources) cardBySource.set(source.normalize('NFC'), summary);
  }
  return cardBySource;
}

/** One entry per card file: unlike `collectCards`, two cards naming one document both appear. */
export async function collectCardSummaries(): Promise<CardSummary[]> {
  const summaries: CardSummary[] = [];
  unreadableCardPaths.length = 0;
  for await (const cardFile of walkCards(SUMMARIES)) {
    let document: CardDocument;
    try {
      document = await loadCard(cardFile);
    } catch (error) {
      unreadableCardPaths.push(toPosixPath(relative(KB, cardFile)));
      console.error(`Warning: ${(error as Error).message}`);
      continue;
    }
    const cardPath = toPosixPath(relative(KB, cardFile));
    const summary: CardSummary = {
      cardPath,
      absolutePath:  cardFile,
      title:         document.title || cardPath,
      status:        document.status.value,
      purpose:       document.purpose.replace(/\s+/g, ' ').trim(),
      sourceVersion: comparableSourceVersion(document.sourceVersion),
      isStub:        isStubCard(document),
      document,
    };
    summaries.push(summary);
  }
  return summaries;
}

/**
 * The cards whose **every** source is deleted — a card whose other document is still live must
 * survive. A card naming no source is never included.
 */
export function cardsWhoseDocumentsHaveAllLeft(cards: Iterable<CardSummary>, deletedDocuments: ReadonlySet<string>): CardSummary[] {
  const leaving: CardSummary[] = [];
  for (const card of new Set(cards)) {
    const { sources } = card.document;
    if (sources.length === 0) continue;
    if (sources.every((source) => deletedDocuments.has(source.normalize('NFC')))) leaving.push(card);
  }
  return leaving;
}

/**
 * The deleted documents no kept card names, whose extraction folders no card sweep would reach.
 * `cardsThatRemain` must be every card the caller keeps, so a document a kept card rests on keeps its folder.
 */
export function deletedDocumentsNoCardNames(deletedDocuments: Iterable<string>, cardsThatRemain: Iterable<CardSummary>): string[] {
  const documentsSomeCardNames = new Set<string>();
  for (const card of cardsThatRemain) for (const source of card.document.sources) documentsSomeCardNames.add(source.normalize('NFC'));
  const unnamed: string[] = [];
  for (const deletedDocument of new Set(deletedDocuments)) {
    if (!documentsSomeCardNames.has(deletedDocument.normalize('NFC'))) unnamed.push(deletedDocument);
  }
  return unnamed;
}

/**
 * Of `documentPaths`, those whose extraction folder is the same directory (by filesystem identity) as
 * that of a document in `otherDocumentPaths`, mapped to it. Catches names the manifest keeps apart
 * but the filesystem folds, by case or Unicode composition. A path never matches its own spelling.
 */
export function documentsSharingAnExtractionFolderWith(
  documentPaths: Iterable<string>,
  otherDocumentPaths: Iterable<string>,
): Map<string, string> {
  const shared = new Map<string, string>();
  const candidates = [...new Set(documentPaths)]
    .map((documentPath) => ({ documentPath, identity: extractionFolderIdentityOf(documentPath) }))
    .filter((candidate): candidate is { documentPath: string; identity: string } => candidate.identity !== null);
  if (!candidates.length) return shared;
  const otherDocumentByIdentity = new Map<string, string[]>();
  for (const otherDocumentPath of new Set(otherDocumentPaths)) {
    const identity = extractionFolderIdentityOf(otherDocumentPath);
    if (identity === null) continue;
    otherDocumentByIdentity.set(identity, [...(otherDocumentByIdentity.get(identity) ?? []), otherDocumentPath]);
  }
  for (const { documentPath, identity } of candidates) {
    const other = otherDocumentByIdentity.get(identity)?.find((otherDocumentPath) => otherDocumentPath !== documentPath);
    if (other !== undefined) shared.set(documentPath, other);
  }
  return shared;
}

export type EarlierDocumentCardOutcome = 'adopted' | 'already-adopted' | 'removed' | 'left';

/**
 * For a card written for the document its path held before: prose is stamped `"adopted"` rather than
 * deleted (the corpus has no version control); a single-source unfilled scaffold is removed.
 */
export async function retireCardWrittenForAnEarlierDocument(card: CardSummary): Promise<EarlierDocumentCardOutcome> {
  if (isStubCard(card.document)) {
    if (card.document.sources.length !== 1) return 'left';
    await rm(card.absolutePath, { force: true });
    return 'removed';
  }
  if (card.document.sourceVersion === 'adopted') return 'already-adopted';
  await stampCardAsAdopted(card.absolutePath);
  return 'adopted';
}

function pathsNameOneFile(firstPath: string, secondPath: string): boolean {
  const first = statSync(firstPath, { throwIfNoEntry: false });
  const second = statSync(secondPath, { throwIfNoEntry: false });
  return first !== undefined && second !== undefined && first.dev === second.dev && first.ino === second.ino;
}

/**
 * Remove a deleted document's whole extraction folder, or its text stays indexed. Returns the
 * document path (not the folder) when something was removed.
 *
 * Known limit: unlike `applySourceLabels`, this does not prune the extraction directories it empties.
 */
export async function removeExtractionArtifactsOf(relativeDocumentPath: string, options: ExtractionFolderLookup = {}): Promise<string[]> {
  const removedFolder = await removeExtractionFolder(relativeDocumentPath, options);
  return removedFolder === null ? [] : [toPosixPath(relativeDocumentPath)];
}

// Deliberately wider than the extensions vkb extracts: the rest cover cards written by hand.
const DOCUMENT_TYPE_BY_EXTENSION: Record<string, string> = {
  '.pptx': 'presentation (pptx)',
  '.pptm': 'presentation (pptm)',
  '.docx': 'text document (docx)',
  '.docm': 'text document (docm)',
  '.doc':  'text document (doc)',
  '.pdf':  'PDF document',
  '.xlsx': 'spreadsheet (xlsx)',
  '.xlsm': 'spreadsheet (xlsm)',
  '.csv':  'spreadsheet (csv)',
  '.msg':  'e-mail message (msg)',
  '.eml':  'e-mail message (eml)',
  '.png':  'image (png)',
  '.jpg':  'image (jpg)',
  '.jpeg': 'image (jpeg)',
  '.txt':  'plain text',
  '.md':   'Markdown document',
  '.loop': 'Loop page',
};

export function documentTypeOf(relativeDocumentPath: string): string {
  const extension = extname(relativeDocumentPath).toLowerCase();
  return DOCUMENT_TYPE_BY_EXTENSION[extension] ?? (extension ? `${extension.slice(1)} file` : 'file');
}

/**
 * The configured confidentiality markers whose every token is a whole, case-insensitive token of the
 * basename (`conf` marks `Report [conf].pptx`, not `Conference.pptx`). Folder names are never consulted.
 */
export function confidentialMarkersIn(relativeDocumentPath: string): string[] {
  const baseName = toPosixPath(relativeDocumentPath).split('/').pop() ?? '';
  const baseNameTokens = new Set(baseName.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  return (CORPUS_CONFIG.confidential_markers ?? []).filter((marker) => {
    const markerTokens = (marker ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return markerTokens.length > 0 && markerTokens.every((markerToken) => baseNameTokens.has(markerToken));
  });
}

/** `<summaries_dir>/<top-level folder>/<document name>.json`, or directly under it for a root document. */
export function cardPathFor(relativeDocumentPath: string): string {
  const pathSegments = toPosixPath(relativeDocumentPath).split('/');
  const category = pathSegments.length > 1 ? pathSegments[0]! : '';
  const documentName = pathSegments[pathSegments.length - 1]!;
  const cardName = `${documentName.slice(0, documentName.length - extname(documentName).length) || documentName}${CARD_FILE_EXTENSION}`;
  return category ? join(SUMMARIES, category, cardName) : join(SUMMARIES, cardName);
}

/**
 * The canonical card path, or when that is taken a name suffixed with the document's parent folder
 * (`Report (Q2).json`), then with a number.
 */
export async function resolveFreeCardPath(relativeDocumentPath: string): Promise<string> {
  const canonicalPath = cardPathFor(relativeDocumentPath);
  if (!(await Bun.file(canonicalPath).exists())) return canonicalPath;
  const pathSegments = toPosixPath(relativeDocumentPath).split('/');
  const parentFolder = pathSegments.length > 1 ? pathSegments[pathSegments.length - 2]! : '';
  const cardName = canonicalPath.slice(0, canonicalPath.length - CARD_FILE_EXTENSION.length);
  const candidates = parentFolder ? [`${cardName} (${parentFolder})${CARD_FILE_EXTENSION}`] : [];
  for (let attempt = 2; attempt <= 99; attempt++) {
    candidates.push(parentFolder ? `${cardName} (${parentFolder} ${attempt})${CARD_FILE_EXTENSION}` : `${cardName} (${attempt})${CARD_FILE_EXTENSION}`);
  }
  for (const candidate of candidates) if (!(await Bun.file(candidate).exists())) return candidate;
  return canonicalPath;
}

export interface ScaffoldResult {
  cardPath:         string; // absolute
  relativeCardPath: string; // relative to the working directory, for printing
  sourceVersion:    number;
  prefilled:        { confidential: string; title: string; language: string };
}

/**
 * Write a stub card for one document. Call `checkScaffoldPreconditions` first; the overwrite guard is
 * a backstop. The date is never prefilled from file properties: those date the file (templates,
 * copies), not the document.
 */
export async function scaffoldCard(relativeDocumentPath: string, options: { sourceVersion: number }): Promise<ScaffoldResult> {
  const languagePack = resolveLanguagePack(CORPUS_CONFIG.content_language);
  const documentName = toPosixPath(relativeDocumentPath).split('/').pop()!;

  const markers = confidentialMarkersIn(relativeDocumentPath);
  const confidentialText = markers.length ? `${languagePack.affirmativeValue} (filename marker: ${markers.join(', ')})` : languagePack.negativeValue;
  // Never empty: `extname('.pptx')` is '', so a name that is all extension is its own stem.
  const title = documentName.slice(0, documentName.length - extname(documentName).length);

  const card = emptyCardDocument();
  card.sourceVersion = options.sourceVersion;
  card.title = title;
  card.sources = [toPosixPath(relativeDocumentPath)];
  // Only a confident detection is written: a bare code on the card cannot be told apart from a decided one.
  const detected = (await readExtractionSidecar(relativeDocumentPath))?.language;
  card.language = detected?.confident ? (detected.code ?? '') : '';
  card.date = { text: '' };
  card.confidential = { text: confidentialText, value: markers.length > 0, markers };
  card.status = { text: '', value: 'unknown' };

  const cardPath = await resolveFreeCardPath(relativeDocumentPath);
  if (await Bun.file(cardPath).exists()) throw new Error(`refusing to overwrite an existing card: ${cardPath}`);
  await saveCard(cardPath, card);
  return {
    cardPath,
    relativeCardPath: toPosixPath(relative(WORK_ROOT, cardPath)),
    sourceVersion:    options.sourceVersion,
    prefilled:        { confidential: confidentialText, title, language: card.language },
  };
}

export interface ScaffoldRefusal {
  reason: string;
  hint:   string;
}

export async function checkScaffoldPreconditions(relativeDocumentPath: string): Promise<ScaffoldRefusal | { record: { version: number } }> {
  const manifest = await loadManifest();
  const record = findManifestRecord(manifest, relativeDocumentPath);
  if (!record) {
    return {
      reason: `not in the manifest: ${relativeDocumentPath}`,
      hint:   'Check the path (it is relative to the working copy, e.g. "Category/Document.pptx") and run `vkb sync` first.',
    };
  }
  if (record.status === 'deleted') {
    return { reason: `this document was deleted from the source (as of ${record.deleted_at ?? '?'})`, hint: 'Nothing to summarize.' };
  }
  // Between a label commit and the next sync an ignored document is still in the manifest.
  if (!isDocumentAllowed(await loadSourceLabels(), relativeDocumentPath)) {
    return {
      reason: 'this document is labeled `ignored`, so nothing in the pipeline may summarize it',
      hint:   'Mark it as data on the Labels tab of `vkb open` if it belongs in the knowledge base.',
    };
  }
  const existingCard = (await collectCards()).get(relativeDocumentPath.normalize('NFC'));
  if (existingCard) {
    return {
      reason: `a card for this document already exists: ${existingCard.cardPath}`,
      hint:   'Update it with `vkb card fill` — for a changed document, `vkb card packet` shows what moved: revise the card against it and `--restamp`.',
    };
  }
  // An unreadable card is missing from the map; scaffolding now could write a second card for this document.
  if (lastSweepHadUnreadableCards()) {
    return {
      reason: 'at least one card in this corpus could not be read, so vkb cannot tell whether this document already has one',
      hint:   'Fix the card the warning above names (`vkb lint` reports it as `card-unreadable`), then scaffold again.',
    };
  }
  return { record: { version: record.version } };
}

export interface CardMigration {
  cardPath:         string; // where the card lives now, relative to the KB directory
  absoluteCardPath: string; // the same file, absolute — so a caller can rewrite it after the move
  rewroteSource:    boolean;
  movedFrom:        string | null; // previous card path, when the card file itself moved
  replacedStub:     string | null; // the renamed document's own unfilled scaffold this card replaced
  // Another card occupies the target path. Matched by location, not source: report it as a
  // collision, never as a duplicate of this document.
  blockedBy?:       string;
}

/**
 * The only card a migration may replace. Unfilled alone is not enough: two documents sharing category
 * and basename want the same card path, and one's rename must not delete the other's scaffold.
 */
function isUnfilledScaffoldFor(card: CardDocument, relativeDocumentPath: string): boolean {
  if (!isStubCard(card) || card.sources.length !== 1) return false;
  return toPosixPath(card.sources[0]!).normalize('NFC') === toPosixPath(relativeDocumentPath).normalize('NFC');
}

/**
 * Follow a renamed document with its card: rewrite `sources[]` (never the prose) and move the card
 * file to the path the new document implies. A multi-source card is rewritten but never moved. The
 * renamed document's own unfilled scaffold is removed wherever it stands. Null when no card names the old path.
 */
export async function migrateCardForRename(oldDocumentPath: string, newDocumentPath: string): Promise<CardMigration | null> {
  const cardBySource = await collectCards();
  const card = cardBySource.get(oldDocumentPath.normalize('NFC'));
  if (!card) return null;
  // Read before the rewrite below changes which card names the new path.
  const cardNamingTheNewPath = cardBySource.get(toPosixPath(newDocumentPath).normalize('NFC'));
  const ownScaffold =
    cardNamingTheNewPath && cardNamingTheNewPath.absolutePath !== card.absolutePath && isUnfilledScaffoldFor(cardNamingTheNewPath.document, newDocumentPath)
      ? cardNamingTheNewPath
      : null;

  const oldPosixPath = toPosixPath(oldDocumentPath);
  const newPosixPath = toPosixPath(newDocumentPath);
  const oldSpellings = new Set([oldPosixPath, oldPosixPath.normalize('NFC'), oldPosixPath.normalize('NFD')]);
  const { document } = card;
  const rewrittenSources = document.sources.map((source) => (oldSpellings.has(toPosixPath(source)) ? newPosixPath : source));
  const rewroteSource = rewrittenSources.some((source, index) => source !== document.sources[index]);
  if (rewroteSource) {
    document.sources = rewrittenSources;
    await saveCard(card.absolutePath, document);
  }

  const targetPath = cardPathFor(newDocumentPath);
  const cardMayMove = document.sources.length === 1 && targetPath !== card.absolutePath;

  // The target may be this card's own file under a spelling the filesystem folds (case or Unicode
  // composition). Treated as blocked, the card would block itself or be deleted as its own target.
  if (cardMayMove && pathsNameOneFile(card.absolutePath, targetPath)) {
    let replacedOwnScaffold: string | null = null;
    if (ownScaffold && !pathsNameOneFile(ownScaffold.absolutePath, targetPath)) {
      await rm(ownScaffold.absolutePath, { force: true });
      replacedOwnScaffold = ownScaffold.cardPath;
    }
    await rename(card.absolutePath, targetPath);
    return {
      cardPath:         toPosixPath(relative(KB, targetPath)),
      absoluteCardPath: targetPath,
      rewroteSource,
      movedFrom:        card.cardPath,
      replacedStub:     replacedOwnScaffold,
    };
  }

  // Only the renamed document's own unfilled scaffold may be replaced at the target.
  let targetIsOwnScaffold = false;
  let blockedBy: string | null = null;
  if (cardMayMove && (await Bun.file(targetPath).exists())) {
    try {
      targetIsOwnScaffold = isUnfilledScaffoldFor(await loadCard(targetPath), newDocumentPath);
    } catch {
      targetIsOwnScaffold = false;
    }
    if (!targetIsOwnScaffold) blockedBy = toPosixPath(relative(KB, targetPath));
  }

  // Removed whether or not this card moves: it names the new path now.
  let replacedStub: string | null = null;
  if (ownScaffold && ownScaffold.absolutePath !== targetPath) {
    await rm(ownScaffold.absolutePath, { force: true });
    replacedStub = ownScaffold.cardPath;
  }

  if (!cardMayMove || blockedBy !== null) {
    return {
      cardPath:         card.cardPath,
      absoluteCardPath: card.absolutePath,
      rewroteSource,
      movedFrom:        null,
      replacedStub,
      ...(blockedBy === null ? {} : { blockedBy }),
    };
  }
  mkdirSync(dirname(targetPath), { recursive: true });
  await rm(targetPath, { force: true });
  await rename(card.absolutePath, targetPath);
  return {
    cardPath:         toPosixPath(relative(KB, targetPath)),
    absoluteCardPath: targetPath,
    rewroteSource,
    movedFrom:        card.cardPath,
    replacedStub:     targetIsOwnScaffold ? toPosixPath(relative(KB, targetPath)) : replacedStub,
  };
}

/**
 * Stamped `"adopted"` rather than the document's version, so the card reads as stale until someone
 * re-reads it and restamps it.
 */
export async function stampCardAsAdopted(absoluteCardPath: string): Promise<void> {
  const card = await loadCard(absoluteCardPath);
  card.sourceVersion = 'adopted';
  await saveCard(absoluteCardPath, card);
}

export interface BatchScaffoldOutcome {
  documentPath:   string;
  scaffolded:     ScaffoldResult | null;
  skippedBecause: string | null;
}

/** A document whose preconditions fail is skipped with its reason rather than aborting the batch. */
export async function scaffoldCards(relativeDocumentPaths: string[]): Promise<BatchScaffoldOutcome[]> {
  const outcomes: BatchScaffoldOutcome[] = [];
  for (const relativeDocumentPath of relativeDocumentPaths) {
    const preconditions = await checkScaffoldPreconditions(relativeDocumentPath);
    if ('reason' in preconditions) {
      outcomes.push({ documentPath: relativeDocumentPath, scaffolded: null, skippedBecause: preconditions.reason });
      continue;
    }
    try {
      const scaffolded = await scaffoldCard(relativeDocumentPath, { sourceVersion: preconditions.record.version });
      outcomes.push({ documentPath: relativeDocumentPath, scaffolded, skippedBecause: null });
    } catch (error) {
      outcomes.push({ documentPath: relativeDocumentPath, scaffolded: null, skippedBecause: (error as Error).message });
    }
  }
  return outcomes;
}
