/**
 * `GET /api/corpus`: the Corpus tab's tiles, what changed since the review checkpoint, documents per
 * category and the catalog of cards. It writes nothing and carries no index.
 */
import { relative }                                     from 'path';
import { extractionExists }                             from '../content/extraction/ExtractionFiles';
import { eventsSinceReview, lastReviewed }              from '../corpus/Changelog';
import { activeDocuments, loadManifest, type Manifest } from '../corpus/Manifest';
import {
  allowedDocuments,
  loadSourceLabels,
  reliabilityIsInUse,
  type SourceLabels
} from '../corpus/SourceLabels';
import { cardRestsOnlyOnIgnoredDocuments }     from '../corpus/label/LabelEnforcement';
import { walkCards }                           from '../knowledge/card/CardFiles';
import { loadCard }                            from '../knowledge/card/CardIo';
import { documentTypesOf, renderCardMarkdown } from '../knowledge/card/CardRender';
import { KB, SUMMARIES }                       from '../platform/Paths';
import { toPosixPath }                         from '../platform/Platform';
import type {
  CorpusCatalogEntry,
  CorpusCategoryCount,
  CorpusResponse,
  PendingChange
} from './Contracts';

/**
 * A card resting only on ignored documents is left out even though sync sweeps such cards: the labels
 * may have changed since the last sync. A card citing allowed and ignored sources stays.
 */
export async function buildCatalog(sourceLabels: SourceLabels): Promise<CorpusCatalogEntry[]> {
  const catalog: CorpusCatalogEntry[] = [];
  for await (const file of walkCards(SUMMARIES)) {
    let card;
    try {
      card = await loadCard(file);
    } catch (error) {
      console.error(`Warning: ${(error as Error).message}`);
      continue;
    }
    if (cardRestsOnlyOnIgnoredDocuments(card, sourceLabels)) continue;
    const relativePath = toPosixPath(relative(KB, file));
    // A card directly under summaries/ has no category folder and must not get its filename as category.
    const pathSegments = relativePath.split('/');
    const category = pathSegments.length >= 3 ? pathSegments[1]! : 'other';
    catalog.push({
      title:        card.title || relativePath,
      sources:      [...card.sources],
      category,
      // From the paths the card names, through the card renderer, so this row and the opened card agree.
      type:         documentTypesOf(card),
      date:         card.date.text,
      status:       card.status.value,
      confidential: card.confidential.value,
      purpose:      card.purpose.replace(/\s+/g, ' ').trim().slice(0, 280),
      card:         relativePath,
      markdown:     renderCardMarkdown(card),
    });
  }
  catalog.sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
  return catalog;
}

/** A deleted document has neither an extraction nor a card to have, so both are null for it. */
async function pendingChangesSince(events: Awaited<ReturnType<typeof eventsSinceReview>>, catalog: CorpusCatalogEntry[]): Promise<PendingChange[]> {
  const cardSources = new Set(catalog.flatMap((entry) => entry.sources));
  const pendingChanges: PendingChange[] = [];
  for (const event of events) {
    const hasExtraction = event.type === 'deleted' ? null : await extractionExists(event.path);
    const hasCard = event.type === 'deleted' ? null : cardSources.has(event.path.normalize('NFC'));
    pendingChanges.push({ ...event, extraction: hasExtraction, card: hasCard });
  }
  return pendingChanges;
}

/** Largest first; ties in the order the catalog first reaches each category. */
function categoryCountsOf(catalog: CorpusCatalogEntry[]): CorpusCategoryCount[] {
  const countByCategory = new Map<string, number>();
  for (const entry of catalog) {
    for (const source of entry.sources) countByCategory.set(entry.category, (countByCategory.get(entry.category) ?? 0) + (source ? 1 : 0));
  }
  return [...countByCategory.entries()]
    .map(([category, documentCount]) => ({ category, documentCount }))
    .sort((left, right) => right.documentCount - left.documentCount);
}

export interface CorpusOverview {
  sourceLabels:             SourceLabels;
  manifest:                 Manifest;
  catalog:                  CorpusCatalogEntry[];
  /** Label-allowed active documents. */
  allowedDocumentCount:     number;
  /** Non-zero only while `labels.json` has been edited with no sync since, when the count would otherwise shrink unexplained. */
  documentsIgnoredByLabels: number;
  sinceReview:              string | null;
  pending:                  PendingChange[];
  categories:               CorpusCategoryCount[];
}

export async function collectCorpusOverview(): Promise<CorpusOverview> {
  const sourceLabels = await loadSourceLabels();
  const catalog = await buildCatalog(sourceLabels);
  const manifest = await loadManifest();
  const activeDocumentCount = activeDocuments(manifest).length;
  const allowedDocumentCount = allowedDocuments(manifest, sourceLabels).length;
  const events = await eventsSinceReview();
  const sinceReview = await lastReviewed();
  return {
    sourceLabels,
    manifest,
    catalog,
    allowedDocumentCount,
    documentsIgnoredByLabels: activeDocumentCount - allowedDocumentCount,
    sinceReview,
    pending:                  await pendingChangesSince(events, catalog),
    categories:               categoryCountsOf(catalog),
  };
}

export async function buildCorpusPayload(): Promise<CorpusResponse> {
  const overview = await collectCorpusOverview();
  const lastSync = overview.manifest.last_sync;
  return {
    // A hand edit or an older vkb can leave a number there, and the contract says a string.
    lastSync:                 lastSync === undefined || lastSync === null ? null : String(lastSync),
    sinceReview:              overview.sinceReview,
    activeDocuments:          overview.allowedDocumentCount,
    documentsIgnoredByLabels: overview.documentsIgnoredByLabels,
    reliabilityInUse:         reliabilityIsInUse(overview.sourceLabels),
    pending:                  overview.pending,
    categories:               overview.categories,
    catalog:                  overview.catalog,
  };
}
