import { eventsSinceReview, lastReviewed, readEvents } from '../../lib/corpus/Changelog';
import { currentSources }                              from '../../lib/corpus/ConfiguredSources';
import { loadManifest }                                from '../../lib/corpus/Manifest';
import { ORGCHART_TOOL_EXECUTABLE, describeOrgcharts } from '../../lib/corpus/Orgchart';
import {
  allowedDocuments,
  loadSourceLabels,
  normalizedReliabilityIndex,
  partitionDocumentsByLabel,
  reliabilityIsInUse,
  resolveReliabilityFromIndex,
  LABELS_FILE,
  type SourceLabels,
} from '../../lib/corpus/SourceLabels';
import { collectCards }                                    from '../../lib/knowledge/card/Card';
import { collectMissingCards }                             from '../../lib/knowledge/card/MissingCards';
import { lintCards }                                       from '../../lib/knowledge/lint/Lint';
import { loadIndex }                                       from '../../lib/knowledge/search/Bm25';
import { CORPUS_CONFIG, DOCS, requireConfig }              from '../../lib/platform/Paths';
import type { OrgchartStatus, StatusFacts, StatusFigures } from '../../lib/ui/Contracts';
import { collectCardsNeedingProse }                        from '../worklist/WorklistRecords';
import { collectStatusNotices, printStatusNotices }        from './CorpusNotices';

/** The configured sources for a reader: mounts and kinds, never paths. */
function describeConfiguredSources(sourceMounts: StatusFigures['sourceMounts']): string {
  const configuredCount = sourceMounts.folder.length + sourceMounts.orgchart.length;
  if (configuredCount === 0) return '(none set — vkb sync will prompt)';
  if (configuredCount === 1 && sourceMounts.folder[0] === '') return '1 configured, mounted at the copy root (path kept outside this directory)';
  const mounts = [
    ...sourceMounts.folder.map((mount) => (mount ? `${mount}/` : '(copy root)')),
    ...sourceMounts.orgchart.map((mount) => `${mount}/ (org chart)`),
  ].join(', ');
  return `${configuredCount} configured — mounts: ${mounts} (paths kept outside this directory)`;
}

/**
 * Rated and unrated counts over the allowed documents on disk: a document is rated when an entry,
 * its own or an ancestor's, resolves its rating, and unrated when the mode default answers.
 */
function countRatedDocuments(sourceLabels: SourceLabels, dataDocumentPaths: string[]): { ratedCount: number; unratedCount: number } {
  const reliabilityIndex = normalizedReliabilityIndex(sourceLabels);
  let ratedCount = 0;
  for (const documentPath of dataDocumentPaths) {
    if (resolveReliabilityFromIndex(reliabilityIndex, sourceLabels.reliabilityMode, documentPath).route !== 'default') ratedCount += 1;
  }
  return { ratedCount, unratedCount: dataDocumentPaths.length - ratedCount };
}

/** Everything `vkb status` says, as data. Sources are read through `currentSources()` for a long-lived `vkb open`. */
export async function statusFacts(): Promise<StatusFacts> {
  const manifest = await loadManifest();
  // One read: a second would also print a malformed file's warning twice.
  const sourceLabels = await loadSourceLabels();
  const index = await loadIndex();
  const events = await readEvents();
  const pendingEvents = await eventsSinceReview();
  const sources = currentSources();

  const labelsFileExists = await Bun.file(LABELS_FILE).exists();
  const reliabilityInUse = reliabilityIsInUse(sourceLabels);
  let sourceLabelsFigure: StatusFigures['sourceLabels'] = null;
  let reliabilityFigure: StatusFigures['reliability'] = null;
  if (labelsFileExists || reliabilityInUse) {
    // One walk of the working copy answers both lines.
    const { allowedPaths, ignoredPaths } = await partitionDocumentsByLabel(sourceLabels, DOCS);
    if (labelsFileExists) sourceLabelsFigure = { mode: sourceLabels.mode, ignoredOnDisk: ignoredPaths.length };
    if (reliabilityInUse) {
      const { ratedCount, unratedCount } = countRatedDocuments(sourceLabels, allowedPaths);
      reliabilityFigure = { mode: sourceLabels.reliabilityMode, rated: ratedCount, unrated: unratedCount };
    }
  }

  const { cardCount, findings } = await lintCards();
  // Only the anchor rules: stubs and adopted stamps are reported below as pending prose.
  const brokenAnchorCount = findings.filter((finding) => finding.severity === 'error' && finding.rule.startsWith('anchor-')).length;

  // Counted as `vkb new`'s own rows, so ignored and unreadable-card documents are excluded here too.
  const cardByDocument = await collectCards();
  const cardsNeedingProse = collectCardsNeedingProse(manifest, cardByDocument, sourceLabels);
  const stubCount = cardsNeedingProse.filter((entry) => cardByDocument.get(entry.documentPath.normalize('NFC'))?.isStub).length;
  const staleCount = cardsNeedingProse.length - stubCount;
  const documentsWithoutCard = (await collectMissingCards(manifest, cardByDocument, sourceLabels)).documentsNeedingACard.length;

  // `allowedDocuments`: until the next sync the manifest still holds documents the labels ignore.
  const activeDocumentPaths = allowedDocuments(manifest, sourceLabels).map(([documentPath]) => documentPath);
  const notices = await collectStatusNotices(activeDocumentPaths, sourceLabels, index);

  return {
    figures: {
      corpusName:      CORPUS_CONFIG.corpus_name ?? null,
      contentLanguage: CORPUS_CONFIG.content_language ?? 'en',
      sourceMounts:    {
        folder:   sources.filter((source) => source.kind === 'folder').map((source) => source.mount),
        orgchart: sources.filter((source) => source.kind === 'orgchart').map((source) => source.mount),
      },
      documents:          { active: Object.values(manifest.files).filter((record) => record.status !== 'deleted').length, total: Object.keys(manifest.files).length },
      sourceLabels:       sourceLabelsFigure,
      reliability:        reliabilityFigure,
      lastSync:           manifest.last_sync ?? null,
      searchIndex:        index ? { chunkCount: index.chunkCount, builtAt: index.builtAt } : null,
      changelog:          { total: events.length, sinceReview: pendingEvents.length },
      reviewCheckpoint:   (await lastReviewed()) ?? null,
      cards:              { count: cardCount, brokenAnchors: brokenAnchorCount },
      cardsAwaitingProse: { withoutCard: documentsWithoutCard, stubs: stubCount, stale: staleCount },
    },
    notices,
    orgcharts: (await describeOrgcharts()).orgcharts,
  };
}

/** The org-chart block: a fact from it is cited as its query (mount, person, snapshot version). */
function printOrgchartBlock(orgcharts: readonly OrgchartStatus[]): void {
  for (const orgchart of orgcharts) {
    if (orgchart.snapshotVersion === null) {
      console.log(`\nOrg chart ${orgchart.mount}: attached, not copied yet — run \`vkb sync\`.`);
      continue;
    }
    const tool = orgchart.tool.state === 'available'
      ? `${ORGCHART_TOOL_EXECUTABLE} found`
      : orgchart.tool.state === 'absent'
        ? `${ORGCHART_TOOL_EXECUTABLE} NOT FOUND on this machine, so it cannot be queried here`
        : `${ORGCHART_TOOL_EXECUTABLE} found, but it cannot be queried here`;
    console.log(`\nOrg chart ${orgchart.mount}: snapshot v${orgchart.snapshotVersion} (sha256 ${orgchart.hashPrefix}…), ${tool}.`);
    if (orgchart.tool.state === 'unsupported') console.log(`  ${orgchart.tool.reason}`);
    console.log(`  Query it:  ${orgchart.queryCommand}`);
  }
}

export async function statusCommand(): Promise<void> {
  requireConfig();
  const { figures, notices, orgcharts } = await statusFacts();
  console.log(`Corpus                : ${figures.corpusName ?? '(unnamed)'} [${figures.contentLanguage}]`);
  console.log(`Sources               : ${describeConfiguredSources(figures.sourceMounts)}`);
  console.log(`Working copy          : ${DOCS}`);
  console.log(`Documents in manifest : ${figures.documents.active} active / ${figures.documents.total} total`);
  if (figures.sourceLabels) {
    const unlabelledDefault = figures.sourceLabels.mode === 'blacklist' ? 'used' : 'ignored';
    console.log(`Source labels         : ${figures.sourceLabels.mode} (unlabelled documents are ${unlabelledDefault}), ${figures.sourceLabels.ignoredOnDisk} ignored on disk`);
  }
  if (figures.reliability) {
    const { mode, rated, unrated } = figures.reliability;
    // Unrated means five stars under `opt-out` and none under `opt-in`; the unrated count is shown only under `opt-in`.
    const unratedStars = mode === 'opt-in' ? 0 : 5;
    const counts = mode === 'opt-in' ? `${rated} rated, ${unrated} unrated on disk` : `${rated} rated`;
    console.log(`Reliability           : ${mode} (unrated documents count as ${unratedStars} stars), ${counts}`);
  }
  console.log(`Last sync             : ${figures.lastSync ?? '-'}`);
  console.log(`Search index          : ${figures.searchIndex ? `${figures.searchIndex.chunkCount} chunks, built ${figures.searchIndex.builtAt}` : 'missing (run: vkb index)'}`);
  console.log(`Changelog             : ${figures.changelog.total} event(s) total, ${figures.changelog.sinceReview} since last review`);
  console.log(`Review checkpoint     : ${figures.reviewCheckpoint ?? 'not set yet'}`);
  const { count: cardCount, brokenAnchors } = figures.cards;
  console.log(`Cards                 : ${cardCount}, ${brokenAnchors ? `${brokenAnchors} with a broken anchor (run: vkb lint)` : 'anchors all resolve ✔'}`);
  const { withoutCard, stubs, stale } = figures.cardsAwaitingProse;
  const pendingWork = [
    withoutCard ? `${withoutCard} document(s) without a card` : '',
    stubs ? `${stubs} unfilled scaffold(s)` : '',
    stale ? `${stale} card(s) behind their source` : '',
  ].filter(Boolean);
  console.log(`Cards awaiting prose  : ${pendingWork.length ? `${pendingWork.join(', ')} (run: vkb new)` : 'none ✔'}`);

  printStatusNotices(notices);
  printOrgchartBlock(orgcharts);
}
