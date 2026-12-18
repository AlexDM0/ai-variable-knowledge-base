/** Deletes what an ignored document already left behind: search reads files, not labels. */
import { existsSync }              from 'fs';
import { readdir, rmdir, unlink }  from 'fs/promises';
import { dirname, join, relative } from 'path';

import { cardPathOf, walkCards } from '../../knowledge/card/CardFiles';
import { loadCard }              from '../../knowledge/card/CardIo';
import type { CardDocument }     from '../../knowledge/card/CardSchema';
import {
  EXTRACTION_ROOT,
  PAGES_DIRECTORY_BASENAME,
  containedExtractionFolderFor,
  existingExtractionFolderFor,
  removeExtractionFolder,
} from '../../platform/ExtractionLayout';
import { DOCS, SUMMARIES }   from '../../platform/Paths';
import { resolveInsideRoot } from '../../platform/Platform';
import {
  normalizedLabelIndex,
  partitionDocumentsByLabel,
  resolveLabelFromIndex,
  type LabelMode,
  type NormalizedLabelIndex,
  type SourceLabels
} from '../SourceLabels';
import { LabelKeyUtil }                 from '../util/LabelKeyUtil';
import type { LabelEnforcementSummary } from './LabelPayloads';

/**
 * Does this card rest exclusively on ignored documents? The same rule the sweep deletes by. A card
 * naming no source is kept, and a bundled card mixing ignored and allowed sources is kept whole and
 * reported, since only a person can rewrite its prose.
 */
export function cardRestsOnlyOnIgnoredDocuments(card: CardDocument, sourceLabels: SourceLabels): boolean {
  return labelCardSources(card.sources, normalizedLabelIndex(sourceLabels), sourceLabels.mode).verdict === 'remove';
}

/** How the labels sort one card's sources, and what that means for the card. */
interface CardSourceLabelling {
  ignoredSources: string[];
  allowedSources: string[];
  /** `keep` includes a card naming no source at all. */
  verdict:        'keep' | 'remove' | 'mixed';
}

/**
 * The one rule behind `cardRestsOnlyOnIgnoredDocuments` and the sweep. Anything not `data` counts as
 * ignored, matching what search filters by. Takes a prepared index so the sweep builds one per corpus.
 */
function labelCardSources(cardSources: readonly string[], labelIndex: NormalizedLabelIndex, mode: LabelMode): CardSourceLabelling {
  const ignoredSources: string[] = [];
  const allowedSources: string[] = [];
  for (const cardSource of cardSources) {
    // Resolved through the labels: a card's source may since have been deleted from the corpus.
    const bucket = resolveLabelFromIndex(labelIndex, mode, cardSource).label === 'data' ? allowedSources : ignoredSources;
    bucket.push(cardSource);
  }
  if (ignoredSources.length === 0) return { ignoredSources, allowedSources, verdict: 'keep' };
  return { ignoredSources, allowedSources, verdict: allowedSources.length > 0 ? 'mixed' : 'remove' };
}

export type { LabelEnforcementSummary } from './LabelPayloads';

/**
 * Remove only the directories this sweep emptied, deepest first, never the root: pruning the whole
 * tree would delete unrelated empty folders on every `vkb sync`.
 */
export async function pruneDirectoriesEmptiedBySweep(emptiedDirectories: Set<string>, rootDirectory: string): Promise<void> {
  const resolvedRoot = resolveInsideRoot(rootDirectory, '.');
  const depthOf = (path: string) => path.split(/[\\/]/).length;
  for (const directory of [...emptiedDirectories].sort((first, second) => depthOf(second) - depthOf(first))) {
    let candidate = directory;
    // `resolveInsideRoot` keeps a deleting loop from ever walking out of the corpus.
    while (resolvedRoot && candidate !== resolvedRoot && resolveInsideRoot(rootDirectory, relative(rootDirectory, candidate))) {
      try {
        const remaining = await readdir(candidate);
        if (remaining.length > 0) break;
        await rmdir(candidate);
      } catch {
        break; // already gone, not empty, or not ours to remove
      }
      candidate = dirname(candidate);
    }
  }
}

/**
 * Delete the cards, extractions and rendered pages of ignored documents; a label commit runs this
 * after every save. Bundled cards are reported, never touched. `dryRun` computes the identical
 * summary and writes nothing, because the UI shows it before the commit.
 */
export async function applySourceLabels(sourceLabels: SourceLabels, options: { dryRun?: boolean } = {}): Promise<LabelEnforcementSummary> {
  const dryRun = options.dryRun === true;
  const labelIndex = normalizedLabelIndex(sourceLabels);
  const { ignoredPaths, allowedPaths } = await partitionDocumentsByLabel(sourceLabels, DOCS);

  const removedCards: string[] = [];
  const mixedCards: LabelEnforcementSummary['mixedCards'] = [];
  const emptiedSummaryDirectories = new Set<string>();
  const emptiedExtractionDirectories = new Set<string>();
  for await (const absoluteCardPath of walkCards()) {
    let cardSources: string[];
    try {
      cardSources = (await loadCard(absoluteCardPath)).sources;
    } catch (error) {
      // A card this tool cannot read is never a card it may delete.
      console.error(`Warning: ${(error as Error).message}`);
      continue;
    }
    const { ignoredSources, allowedSources, verdict } = labelCardSources(cardSources, labelIndex, sourceLabels.mode);
    if (verdict === 'keep') continue;
    const relativeCardPath = cardPathOf(absoluteCardPath);
    if (verdict === 'mixed') {
      mixedCards.push({ card: relativeCardPath, ignoredSources, allowedSources });
      continue;
    }
    const deletablePath = resolveInsideRoot(SUMMARIES, relative(SUMMARIES, absoluteCardPath));
    if (!deletablePath) {
      console.error(`Warning: refusing to delete ${absoluteCardPath} — it resolves outside the summaries directory.`);
      continue;
    }
    removedCards.push(relativeCardPath);
    emptiedSummaryDirectories.add(dirname(deletablePath));
    if (!dryRun) await unlink(deletablePath);
  }

  // One recursive delete per ignored document; the containment and symlink guards live in
  // `lib/platform/ExtractionLayout.ts`.
  const removedExtractions: string[] = [];
  const removedRenderings: string[] = [];
  for (const documentPath of [...ignoredPaths].sort(LabelKeyUtil.compareByCodePoint)) {
    // Checked apart from the delete so an escaping path is reported rather than silently kept.
    if (containedExtractionFolderFor(documentPath) === null) {
      console.error(`Warning: refusing to delete the extraction of ${documentPath} — it resolves outside the extraction directory.`);
      continue;
    }
    const extractionFolder = existingExtractionFolderFor(documentPath);
    if (extractionFolder === null) continue; // never extracted
    const reportedPath = documentPath.normalize('NFC');
    removedExtractions.push(reportedPath);
    if (existsSync(join(extractionFolder, PAGES_DIRECTORY_BASENAME))) removedRenderings.push(reportedPath);
    emptiedExtractionDirectories.add(dirname(extractionFolder));
    if (!dryRun) await removeExtractionFolder(documentPath);
  }

  if (!dryRun) {
    if (SUMMARIES) await pruneDirectoriesEmptiedBySweep(emptiedSummaryDirectories, SUMMARIES);
    if (EXTRACTION_ROOT) await pruneDirectoriesEmptiedBySweep(emptiedExtractionDirectories, EXTRACTION_ROOT);
  }

  return {
    removedCards:       removedCards.sort(LabelKeyUtil.compareByCodePoint),
    removedExtractions: removedExtractions.sort(LabelKeyUtil.compareByCodePoint),
    removedRenderings:  removedRenderings.sort(LabelKeyUtil.compareByCodePoint),
    mixedCards:         mixedCards.sort((first, second) => LabelKeyUtil.compareByCodePoint(first.card, second.card)),
    ignoredCount:       ignoredPaths.length,
    allowedCount:       allowedPaths.length,
  };
}
