/**
 * Which in-scope documents are waiting for a card: the one rule every missing-card figure counts by.
 * A document whose own card file exists but cannot be read is `card-unreadable`, not missing.
 */
import { imageReadPermissionOf, imageReadingFactsOf, isImageDocument } from '../../content/extraction/ImageReading';
import type { Manifest }                                               from '../../corpus/Manifest';
import { allowedDocuments, type SourceLabels }                         from '../../corpus/SourceLabels';
import { SUMMARIES }                                                   from '../../platform/Paths';
import { cardPathFor, type CardSummary }                               from './Card';
import { cardPathOf, walkCards }                                       from './CardFiles';
import { loadCard }                                                    from './CardIo';

export interface UnreadableCards {
  cardPaths:          string[]; // relative to the knowledge base, sorted
  cardPathByDocument: Map<string, string>; // keyed by the document's NFC path
}

export interface MissingCards {
  documentsNeedingACard: string[]; // in manifest order
  unreadableCards:       UnreadableCards;
}

/**
 * Every in-scope document with no card, whatever the review checkpoint says. Left out: images not yet
 * permitted or without a current reading, and documents whose own card is unreadable.
 */
export async function collectMissingCards(manifest: Manifest, cardByDocument: Map<string, CardSummary>, sourceLabels: SourceLabels): Promise<MissingCards> {
  const uncardedDocuments = allowedDocuments(manifest, sourceLabels)
    .map(([documentPath]) => documentPath)
    .filter((documentPath) => !cardByDocument.has(documentPath.normalize('NFC')));
  const unreadableCards = await findUnreadableCards(cardByDocument, uncardedDocuments);
  const documentsNeedingACard: string[] = [];
  for (const documentPath of uncardedDocuments) {
    if (unreadableCards.cardPathByDocument.has(documentPath.normalize('NFC'))) continue;
    if (isImageDocument(documentPath)) {
      if (!imageReadPermissionOf(sourceLabels, documentPath).permitted) continue;
      if ((await imageReadingFactsOf(documentPath)).state !== 'current') continue;
    }
    documentsNeedingACard.push(documentPath);
  }
  return { documentsNeedingACard, unreadableCards };
}

/**
 * The card files that do not load, and which of `uncardedDocuments` each evidently belongs to: the
 * `sources` its raw JSON states when it parses, otherwise the document whose canonical card path it occupies.
 */
export async function findUnreadableCards(cardByDocument: Map<string, CardSummary>, uncardedDocuments: readonly string[]): Promise<UnreadableCards> {
  const readableCardFiles = new Set([...cardByDocument.values()].map((card) => card.absolutePath));
  const unreadableCardFiles: string[] = [];
  for await (const cardFile of walkCards(SUMMARIES)) {
    if (readableCardFiles.has(cardFile)) continue;
    try {
      await loadCard(cardFile);
    } catch {
      unreadableCardFiles.push(cardFile);
    }
  }

  const cardPathByDocument = new Map<string, string>();
  const unreadableFilesWithoutStatedSources = new Set<string>();
  for (const cardFile of unreadableCardFiles) {
    const statedSources = await statedSourcesOf(cardFile);
    if (!statedSources.length) {
      unreadableFilesWithoutStatedSources.add(cardFile);
      continue;
    }
    for (const source of statedSources) cardPathByDocument.set(source.normalize('NFC'), cardPathOf(cardFile));
  }
  for (const documentPath of uncardedDocuments) {
    const canonicalCardFile = cardPathFor(documentPath);
    if (unreadableFilesWithoutStatedSources.has(canonicalCardFile)) cardPathByDocument.set(documentPath.normalize('NFC'), cardPathOf(canonicalCardFile));
  }

  return { cardPaths: unreadableCardFiles.map(cardPathOf).sort(), cardPathByDocument };
}

async function statedSourcesOf(cardFile: string): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await Bun.file(cardFile).text());
    if (typeof parsed !== 'object' || parsed === null) return [];
    const { sources } = parsed as { sources?: unknown };
    return Array.isArray(sources) ? sources.filter((source): source is string => typeof source === 'string' && source.length > 0) : [];
  } catch {
    return [];
  }
}
