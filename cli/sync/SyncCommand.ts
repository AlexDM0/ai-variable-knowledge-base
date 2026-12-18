// `vkb sync`. Self-healing: scaffolding and changelog recovery derive their work from state, so a crash
// between `py/sync.py`'s manifest commit and the changelog append is repaired by the next run.
import { existsSync }                                          from 'fs';
import { rm }                                                  from 'fs/promises';
import { dirname }                                             from 'path';
import type { Embedder }                                       from '../../lib/content/Embedding';
import { extractionExists }                                    from '../../lib/content/extraction/ExtractionFiles';
import { readExtractionSidecar }                               from '../../lib/content/extraction/ExtractionMeta';
import { pictureRecordsOf, readDescription, writeDescription } from '../../lib/content/extraction/PictureStore';
import {
  appendEvents,
  eventsSinceReview,
  readEvents,
  type Event
} from '../../lib/corpus/Changelog';
import { currentSources }                      from '../../lib/corpus/ConfiguredSources';
import { deletedContentStillInTheWorkingCopy } from '../../lib/corpus/DeletedContentSurvival';
import {
  activeDocuments,
  deletedDocumentsOf,
  deletedSpellingsOfLiveDocuments,
  documentsNowHoldingAnotherDocument,
  loadManifest,
  versionByDocument,
  type Manifest
} from '../../lib/corpus/Manifest';
import type { SourceEntry } from '../../lib/corpus/Source';
import {
  describeReliability,
  isDocumentAllowed,
  loadSourceLabels,
  migrateLabelsForRenames,
  sourceLabelsFingerprint
} from '../../lib/corpus/SourceLabels';
import {
  holdsIndexableDocument,
  mirrorSource,
  mountDirectoryFor,
  sourceIsReachable,
  withMountPrefix
} from '../../lib/corpus/SourceMirror';
import { refuseRootMountOverNamedMounts, setSourceRoot, validateMirrorPlan } from '../../lib/corpus/SourcePlan';
import { applySourceLabels, pruneDirectoriesEmptiedBySweep }                 from '../../lib/corpus/label/LabelEnforcement';
import {
  cardsWhoseDocumentsHaveAllLeft,
  collectCards,
  collectCardSummaries,
  deletedDocumentsNoCardNames,
  documentsSharingAnExtractionFolderWith,
  migrateCardForRename,
  removeExtractionArtifactsOf,
  retireCardWrittenForAnEarlierDocument,
  scaffoldCards,
} from '../../lib/knowledge/card/Card';
import { buildIndex, loadIndex, type EnumeratedChunk }                                               from '../../lib/knowledge/search/Bm25';
import type { DenseIndexBuildResult }                                                                from '../../lib/pipeline/DenseIndex';
import { extractedPathsInOutput, extractionOutputForDisplay, readExtractionOutputReportingProgress } from '../../lib/pipeline/ExtractPass';
import type { PictureIndex }                                                                         from '../../lib/pipeline/PictureIndex';
import { ignoredPathsArgumentsFor }                                                                  from '../../lib/pipeline/PythonScripts';
import { resolvePath }                                                                               from '../../lib/platform/CorpusConfig';
import { archiveExtractionText, existingExtractionFolderFor, extractionFolderFor }                   from '../../lib/platform/ExtractionLayout';
import {
  DOCS,
  KB,
  SUMMARIES,
  VENV_PY,
  requireConfig,
} from '../../lib/platform/Paths';
import { makeAsker }                                                               from '../../lib/platform/Prompt';
import { EXTRACT_PY, SYNC_PY }                                                     from '../../lib/platform/ToolRoot';
import { buildKnowledgeBaseIndex }                                                 from '../../lib/publish/catalog/KbIndex';
import { OperationRefusal, type HistoryEventType, type OperationProgressReporter } from '../../lib/ui/Contracts';
import type { ArgumentParser }                                                     from '../arguments/ArgumentParser';
import { reportEnrichment }                                                        from '../document/EnrichmentReport';
import { clearProgressLine, writeProgressLine }                                    from '../document/ProgressLine';
import {
  reportDenseIndexState,
  reportExtractionCoverageGaps,
  reportGlossaryCandidates,
  reportImageReadings,
  reportLanguageSuggestion,
  reportOutdatedExtractions,
  reportPossibleMoves,
} from '../status/CorpusNotices';

/** What one sync is asked to do. The four booleans are the command's four flags. */
export interface SyncOptions {
  dryRun:          boolean;
  noCopy:          boolean;
  acceptDeletions: boolean;
  mirrorOnly:      boolean;
  /** Whether an empty source list may be met by prompting on the terminal; false for a route, which refuses instead. */
  allowPrompt:     boolean;
  /** Progress for `vkb open`'s Operations panel; when given, it replaces the terminal's progress line. */
  reportProgress?: OperationProgressReporter;
  /** The embedder the dense stage uses, handed straight to `ensureDenseIndex`; see `RebuildOptions`. */
  embedder?:       Embedder;
}

/** What one sync did, as data; every count is of this run, never of the corpus. */
export interface SyncSummary {
  dryRun:                 boolean;
  mirrorOnly:             boolean;
  /** False under `noCopy`: the sources were never opened. */
  mirrored:               boolean;
  /** Mounts of the sources that could not be reached; their copies were left exactly as they were. */
  unreachableMounts:      string[];
  /** Documents a reachable folder source could not be read for, mount-prefixed; the copy kept what it had. */
  unreadableSourceFiles:  string[];
  /** The org charts whose copy moved this run — or, in a dry run, would have — by mount. */
  changedOrgchartMounts:  string[];
  /** Dry run only: the files the mirror would copy or remove, which the classification cannot see yet. */
  pendingMirrorFileCount: number;
  /** How `py/sync.py` classified the working copy; null when the run stopped before it (`mirrorOnly`). */
  classification:         {
    unchanged:     number;
    /** Documents of a source not reached this run, left out of the reconciliation. */
    leftUntouched: number;
    events:        Record<HistoryEventType, number>;
  } | null;
  /** Everything after the classification; null for a run that writes nothing past it — dry-run or mirror-only. */
  processing:             {
    recoveredChangelogEntries:      number;
    extractedDocuments:             number;
    extractionFailed:               boolean;
    scaffoldedCards:                number;
    removedCardsOfDeletedDocuments: number;
    removedCardsOfIgnoredDocuments: number;
    /** The chunk count of the index this run built; null when it built none. */
    searchIndexChunks:              number | null;
    /** What the dense stage did last; null when there was no index to refresh it against. */
    denseIndexOutcome:              DenseIndexBuildResult['outcome'] | null;
  } | null;
  /** The whole outcome in one sentence, for the Operations panel's outcome line. */
  headline: string;
}

/** The line `vkb sync` prints when there is no source, before it asks for one. */
const NO_SOURCE_CONFIGURED = 'No source configured — vkb needs at least one source to mirror and index.';

/** The refusal for an empty source list when prompting is not allowed; `vkb open` refuses with it too. */
export const NO_SOURCE_CONFIGURED_REFUSAL =
  `${NO_SOURCE_CONFIGURED} Add one in the Sources tab (or with \`vkb source add <path>\`), then sync again.`;

/** Only org charts: the first-source prompt would replace the org chart with a folder at its mount, detaching it. */
const NO_FOLDER_SOURCE_REFUSAL =
  'No folder source configured — vkb needs a folder to mirror and index, and an attached org chart alone puts nothing in the working copy.' +
  ' Add one in the Sources tab (or with `vkb source add <path>`), then sync again.';

export async function syncCommand(commandArguments: ArgumentParser): Promise<void> {
  const { flag } = commandArguments;
  try {
    await runSync({
      dryRun:          flag('dry-run'),
      noCopy:          flag('no-copy'),
      acceptDeletions: flag('accept-deletions'),
      mirrorOnly:      flag('mirror-only'),
      allowPrompt:     true,
    });
  } catch (error) {
    if (!(error instanceof OperationRefusal)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}

/**
 * The configured sources, or a first one prompted for, or a refusal. At least one must be a folder,
 * since an org chart is never copied into the working copy.
 */
async function resolveSources(allowPrompt: boolean): Promise<readonly SourceEntry[]> {
  const configuredSources = currentSources();
  if (configuredSources.some((source) => source.kind === 'folder')) return configuredSources;
  if (configuredSources.length > 0) throw new OperationRefusal(409, NO_FOLDER_SOURCE_REFUSAL);
  if (!allowPrompt) throw new OperationRefusal(409, NO_SOURCE_CONFIGURED_REFUSAL);

  console.log(NO_SOURCE_CONFIGURED);
  const asker = await makeAsker();
  const answer = await asker.ask('Source directory to index (absolute path, ~ allowed)', '');
  asker.close();

  if (!answer) {
    throw new OperationRefusal(400, 'No source directory given. Set one and try again:\n  vkb config set-source "<path to the source directory>"');
  }

  const sourceRoot = resolvePath(answer);
  if (!existsSync(sourceRoot)) throw new OperationRefusal(400, `Source directory does not exist: ${sourceRoot}\nCheck the path and try again.`);

  // A first source mounts at the root, which would re-root and delete every mount of a corpus already
  // organised under named mounts (as a lost private config makes it look).
  await refuseRootMountOverNamedMounts('Answering this prompt');
  await setSourceRoot(sourceRoot);
  console.log('Source stored outside this working directory.');
  return [{ kind: 'folder', path: sourceRoot, mount: '' }];
}

const NO_EVENTS: Record<HistoryEventType, number> = {
  new: 0, changed: 0, renamed: 0, deleted: 0,
};

function eventCountsOf(events: readonly Omit<Event, 'ts'>[]): Record<HistoryEventType, number> {
  const counts = { ...NO_EVENTS };
  for (const event of events) counts[event.type] += 1;
  return counts;
}

/** The one sentence the Operations panel shows for a run, from the run's own counts. */
function headlineOf(facts: Omit<SyncSummary, 'headline'>): string {
  const parts: string[] = [];
  if (facts.mirrorOnly) {
    parts.push(facts.dryRun ? 'Dry run of the mirror alone: nothing was written' : 'Mirrored the sources; nothing else was touched');
  } else if (facts.classification) {
    const { events } = facts.classification;
    const counted = (['new', 'changed', 'renamed', 'deleted'] as const).filter((type) => events[type]).map((type) => `${events[type]} ${type}`);
    const changes = counted.length ? counted.join(', ') : 'no changes';
    parts.push(facts.dryRun ? `Dry run: ${changes}; nothing was written` : `Sync finished: ${changes}`);
  }
  if (facts.dryRun && facts.pendingMirrorFileCount) parts.push(`${facts.pendingMirrorFileCount} file(s) waiting on the source side`);
  const { processing } = facts;
  if (processing) {
    if (processing.extractedDocuments) parts.push(`${processing.extractedDocuments} extracted`);
    if (processing.extractionFailed) parts.push('some documents failed to extract');
    if (processing.scaffoldedCards) parts.push(`${processing.scaffoldedCards} card(s) scaffolded`);
    if (processing.searchIndexChunks !== null) parts.push(`search index rebuilt (${processing.searchIndexChunks} chunks)`);
    if (processing.denseIndexOutcome === 'failed') parts.push('the dense index could not be refreshed');
  }
  if (facts.changedOrgchartMounts.length) {
    parts.push(`${facts.dryRun ? 'org chart(s) that would change' : 'org chart(s) changed'}: ${facts.changedOrgchartMounts.join(', ')}`);
  }
  if (facts.unreachableMounts.length) parts.push(`${facts.unreachableMounts.length} source(s) unreachable and skipped`);
  if (facts.unreadableSourceFiles.length) parts.push(`${facts.unreadableSourceFiles.length} document(s) could not be read from the source`);
  return `${parts.join('; ')}.`;
}

function syncSummaryOf(facts: Omit<SyncSummary, 'headline'>): SyncSummary {
  return { ...facts, headline: headlineOf(facts) };
}

export async function runSync(options: SyncOptions): Promise<SyncSummary> {
  const {
    dryRun, noCopy, acceptDeletions, mirrorOnly,
  } = options;
  // A display callback: one that throws is ignored rather than allowed to end a sync halfway.
  const report = (stage: string, completed: number | null = null, total: number | null = null): void => {
    if (!options.reportProgress) return;
    try {
      options.reportProgress({ stage, completed, total });
    } catch {
      // Deliberately ignored; see above.
    }
  };
  // --no-copy skips the mirror and --mirror-only everything after it, so together there is nothing to do.
  if (mirrorOnly && noCopy) {
    throw new OperationRefusal(
      400,
      '--mirror-only cannot be combined with --no-copy: the mirror is the only step a mirror-only run performs.\n' +
        '  Usage: vkb sync [--dry-run] [--no-copy] [--accept-deletions] [--mirror-only]',
    );
  }
  requireConfig();
  const sources = await resolveSources(options.allowPrompt);
  // Reused for both Python calls so they agree on scope; the sweep and the fingerprint instead use the
  // labels as the rename migration leaves them, since a `vkb open` commit can land mid-run.
  const sourceLabels = await loadSourceLabels();
  // Dry-run only: what the mirror would copy or remove, which the reconciliation has not classified.
  let pendingMirrorEntries = 0;
  let pendingMirrorFiles = 0;
  // Unreachable this run; their documents are kept out of the reconciliation's deletion pass.
  const skippedMounts: string[] = [];
  // Individual documents the mirror could not read this run — reported at the end, because a run
  // that quietly skipped five files while printing "Unchanged: 275" would be lying by omission.
  const unreadableSourceFiles: string[] = [];
  let pendingIgnoredMirrorPaths: string[] = [];
  // Not documents: a dataset copy must never be taken for one downstream.
  const changedOrgchartMounts: string[] = [];
  const summaryBeforeClassification = (): Omit<SyncSummary, 'headline' | 'classification' | 'processing'> => ({
    dryRun,
    mirrorOnly,
    mirrored:               !noCopy,
    unreachableMounts:      skippedMounts,
    unreadableSourceFiles,
    changedOrgchartMounts,
    pendingMirrorFileCount: pendingMirrorFiles,
  });

  // 1. Mirror every source into the disconnected working copy (sources are read-only).
  if (!noCopy) {
    const errors = validateMirrorPlan(sources, DOCS);
    if (errors.length) throw new OperationRefusal(409, 'Cannot mirror:\n  - ' + errors.join('\n  - '));
    console.log(`Mirroring ${sources.length} source(s) → working copy${dryRun ? ' (dry-run)' : ''}`);
    // Source paths are private and never printed.
    console.log(`  copy:   ${DOCS}`);
    const changedPaths: string[] = [];
    const deletedPaths: string[] = [];
    for (const [sourcePosition, source] of sources.entries()) {
      report('Mirroring the sources', sourcePosition, sources.length);
      const mountLabel = source.mount ? `${source.mount}/` : '(copy root)';
      // Skipped rather than fatal, so one unplugged drive does not block every other source.
      if (!sourceIsReachable(source)) {
        skippedMounts.push(source.mount);
        console.log(`  ⚠ ${mountLabel} unreachable — skipped, its copy is left exactly as it is.`);
        continue;
      }
      // Where the copy goes is the source kind's answer: an org chart must not land in the working copy.
      const mirrorStats = await mirrorSource(source, mountDirectoryFor(source), { dryRun });
      if (source.kind === 'orgchart') {
        if (mirrorStats.changedPaths.length) changedOrgchartMounts.push(source.mount);
        const outcome = mirrorStats.changed ? (dryRun ? 'would be copied — its source moved' : 'copied — its snapshot moved') : 'unchanged';
        console.log(`  ${mountLabel} org chart ${outcome}.`);
        if (mirrorStats.problems.length) console.log(`  ⚠ ${mountLabel} the org chart could not be read from its source — its copy keeps what it already had.`);
        continue;
      }
      changedPaths.push(...withMountPrefix(source.mount, mirrorStats.changedPaths));
      deletedPaths.push(...withMountPrefix(source.mount, mirrorStats.deletedPaths));
      console.log(`  ${mountLabel} ${mirrorStats.changed} changed, ${mirrorStats.deleted} removed.`);
      // Reported per source, never fatal: a files-on-demand placeholder is routine and temporary.
      if (mirrorStats.problems.length) {
        unreadableSourceFiles.push(...mirrorStats.problems.map((problem) => withMountPrefix(source.mount, [problem.path])[0]!));
        console.log(`  ⚠ ${mountLabel} ${mirrorStats.problems.length} file(s) could not be read from the source — the working copy keeps what it already had:`);
        for (const problem of mirrorStats.problems.slice(0, 5)) console.log(`      ${problem.path}`);
        if (mirrorStats.problems.length > 5) console.log(`      … and ${mirrorStats.problems.length - 5} more`);
      }
    }
    if (skippedMounts.length === sources.length) {
      throw new OperationRefusal(409, '\nEvery source is unreachable — nothing was mirrored.\nReconnect at least one source (see `vkb source list`) and try again.');
    }
    if (dryRun) {
      const pendingPaths = [...changedPaths, ...deletedPaths];
      pendingMirrorEntries = pendingPaths.length;
      // Directory entries (trailing "/") are not documents.
      pendingMirrorFiles = pendingPaths.filter((path) => !path.endsWith('/')).length;
      // Resolved here because a dry run copies nothing to walk. The paths already carry their mount prefix.
      pendingIgnoredMirrorPaths = changedPaths
        .filter((path) => !path.endsWith('/'))
        .filter((path) => !isDocumentAllowed(sourceLabels, path));
      reportPendingPaths('Would copy into the working copy', '+', changedPaths);
      reportPendingPaths('Would remove from the working copy', '-', deletedPaths);
    }
  } else {
    if (!existsSync(DOCS)) {
      throw new OperationRefusal(409, `Working copy does not exist: ${DOCS}\nRun \`vkb sync\` without --no-copy to mirror the sources first.`);
    }
    console.log(`Skipping copy (--no-copy); scanning: ${DOCS}`);
  }

  // 1a. `--mirror-only` stops here, before 1b, since nothing up to here reads the manifest; documents a
  //     person is about to ignore are then never extracted, rendered, carded or embedded.
  if (mirrorOnly) {
    console.log(
      dryRun
        ? '\n(dry-run --mirror-only: nothing was written; the files above are what the mirror would copy or remove.)'
        : '\n(--mirror-only: the working copy now matches the sources and nothing else was touched — no\n' +
            ' manifest, changelog, extraction, card or index. Mark what should stay out on the Labels tab\n' +
            ' of `vkb open`, then run `vkb sync` to take the rest in.)',
    );
    return syncSummaryOf({ ...summaryBeforeClassification(), classification: null, processing: null });
  }

  // 1b. Refuse to reconcile a folder mount that came out empty while the manifest still lists documents
  //     there: marking a whole mount deleted must be deliberate. Also under `--no-copy`, which reconciles
  //     exactly the state an aborted run of this guard leaves behind.
  if (!dryRun && !acceptDeletions) {
    const manifestBeforeSync = await loadManifest();
    for (const source of sources) {
      if (source.kind !== 'folder') continue;
      if (skippedMounts.includes(source.mount)) continue;
      const activeUnderMount = Object.values(manifestBeforeSync.files).filter(
        (record) => record.status !== 'deleted' && (source.mount ? record.path.startsWith(`${source.mount}/`) : true),
      ).length;
      if (activeUnderMount === 0) continue;
      const mountDirectory = mountDirectoryFor(source);
      if (existsSync(mountDirectory) && holdsIndexableDocument(mountDirectory)) continue;
      throw new OperationRefusal(
        409,
        [
          `\nThe mount "${source.mount || '(copy root)'}" is empty, but the manifest lists ${activeUnderMount} active document(s) there.`,
          'Refusing to mark them all deleted, because a source that is reachable but momentarily',
          'empty — a half-finished download, a share that mounted without its contents — looks',
          'exactly like one whose documents were really removed.',
          '\n  • If the source is broken, fix it and run `vkb sync` again.',
          '  • If it really is empty now, run `vkb sync --accept-deletions` to record them.',
          `  • If you are done with that source entirely, run \`vkb source remove ${source.mount || '/'} --purge\`.`,
          `Refusing to empty the mount "${source.mount || '(copy root)'}".`,
        ].join('\n'),
      );
    }
  }

  // 2. Reconcile the working copy against the manifest, excluding mounts never mirrored this run.
  //    `--accept-deletions` is forwarded to `py/sync.py`'s own empty-copy refusal.
  const folderMounts = new Set(sources.filter((source) => source.kind === 'folder').map((source) => source.mount));
  const skipPrefixArguments = skippedMounts
    .filter((mount) => mount !== '' && folderMounts.has(mount))
    .flatMap((mount) => ['--skip-prefix', `${mount}/`]);

  // After the mirror: the walk reads the working copy, which only now holds this sync's documents.
  const ignoredPathsArgument = await ignoredPathsArgumentsFor(sourceLabels, pendingIgnoredMirrorPaths);

  // Step 3a2 compares against the records `py/sync.py` is about to overwrite.
  const manifestBeforeClassification = await loadManifest();

  report('Classifying the working copy');
  const syncProcess = Bun.spawn(
    [
      VENV_PY,
      SYNC_PY,
      '--docs-root',
      DOCS,
      '--kb-root',
      KB,
      '--json',
      ...ignoredPathsArgument.arguments,
      ...skipPrefixArguments,
      ...(acceptDeletions ? ['--accept-deletions'] : []),
      ...(dryRun ? ['--dry-run'] : []),
    ],
    {
      stdout: 'pipe',
      stderr: 'inherit',
    },
  );
  const syncOutput = await new Response(syncProcess.stdout).text();
  if ((await syncProcess.exited) !== 0) {
    ignoredPathsArgument.cleanUp();
    throw new OperationRefusal(500, 'Sync aborted (see the message above).');
  }
  const result = JSON.parse(syncOutput) as {
    unchanged: number;
    skipped?:  number;
    events:    Omit<Event, 'ts'>[];
    dry_run:   boolean;
  };
  const classification = { unchanged: result.unchanged, leftUntouched: result.skipped ?? 0, events: eventCountsOf(result.events) };

  console.log(`Unchanged: ${result.unchanged}`);
  if (result.skipped) console.log(`Left untouched (source not reached this run): ${result.skipped}`);
  for (const event of result.events) {
    console.log(`  [${event.type.toUpperCase()}] ${event.old_path ? `${event.old_path} → ` : ''}${event.path}${event.version && event.version > 1 ? ` (v${event.version})` : ''}`);
  }
  if (!result.events.length) console.log(pendingMirrorEntries ? 'No changes to the documents already in the working copy.' : 'No changes.');
  // Repeated after the classification: for these documents the working copy is not known to match the source.
  if (unreadableSourceFiles.length) {
    console.log(
      `\n⚠ ${unreadableSourceFiles.length} document(s) could not be read from the source this run, so they were not compared:\n` +
        '  cloud storage (OneDrive, Dropbox) fetches a file the first time it is read, and that fetch can time out.\n' +
        '  The working copy still holds the last version vkb did get; run `vkb sync` again once they are available offline.',
    );
  }
  if (dryRun) {
    // Otherwise "No changes." would describe the old working copy while the mirror holds new documents.
    const pendingDescription = pendingMirrorFiles
      ? `${pendingMirrorFiles} pending file(s)`
      : `the pending director${pendingMirrorEntries === 1 ? 'y' : 'ies'}`;
    console.log(
      '\n(dry-run: nothing was written.' +
        (noCopy
          ? ' The source was not consulted (--no-copy), so this run says nothing about whether\n' +
            ' documents are waiting there; the classification above covers the working copy as it stands.'
          : pendingMirrorEntries
            ? ` The working copy does not reflect ${pendingDescription} listed above yet, so\n` +
              ' they are still unclassified — the next real `vkb sync` decides per document whether it is\n' +
              ' NEW, CHANGED, RENAMED or DELETED, extracts it and scaffolds its card.'
            : ' The classification above covers the working copy as it stands; nothing is pending on the source side.') +
        ')',
    );
    ignoredPathsArgument.cleanUp();
    return syncSummaryOf({ ...summaryBeforeClassification(), classification, processing: null });
  }

  await appendEvents(result.events);

  // 2b. Heal drift between the manifest and the changelog: `py/sync.py` commits the manifest first, so
  //     a crash in between leaves a changed document with no event.
  const manifestForRecovery = await loadManifest();
  const pathsReportedThisRun = new Set(result.events.map((event) => event.path));
  const driftEvents = await eventsMissingFromChangelog(manifestForRecovery, pathsReportedThisRun);
  if (driftEvents.length) {
    await appendEvents(driftEvents);
    for (const driftEvent of driftEvents) pathsReportedThisRun.add(driftEvent.path);
    console.log(`\nRecovered ${driftEvents.length} changelog entr(y/ies) an interrupted earlier sync never wrote:`);
    for (const driftEvent of driftEvents) console.log(`  [${driftEvent.type.toUpperCase()}] ${driftEvent.path} (v${driftEvent.version})`);
  }

  // 2c. A new document whose extraction folder the filesystem folds together with a deleted one's (case or
  //     Unicode composition) would inherit the deleted text. Archive it as an edit does, keeping
  //     `pictures/` and `pages/`; the filesystem decides which names share a folder.
  const newDocumentsThisRun = result.events.filter((event) => event.type === 'new').map((event) => event.path);
  if (newDocumentsThisRun.length) {
    const deletedRecordPaths = Object.entries(manifestForRecovery.files)
      .filter(([, record]) => record.status === 'deleted')
      .map(([relativePath]) => relativePath);
    const inheritedFolders = documentsSharingAnExtractionFolderWith(deletedRecordPaths, newDocumentsThisRun);
    if (inheritedFolders.size) {
      console.log(`\nArchiving the text of ${inheritedFolders.size} extraction(s) a new document opens — on this filesystem it shares one folder with a deleted document:`);
      for (const [deletedDocumentPath, newDocumentPath] of inheritedFolders) {
        const versionItWasCurrentFor = manifestForRecovery.files[deletedDocumentPath]?.version ?? 1;
        archiveExtractionText(deletedDocumentPath, versionItWasCurrentFor);
        console.log(`  - ${deletedDocumentPath}  (its text kept as v${versionItWasCurrentFor}; extracted again below as ${newDocumentPath})`);
      }
    }
  }

  // 3. Extract every supported document without a current extraction: this run's new and changed
  //    documents, and earlier failures, which wrote no text.
  const documentsToExtract = result.events.filter((event) => event.type === 'new' || event.type === 'changed').map((event) => event.path);
  if (documentsToExtract.length) console.log(`\nExtracting ${documentsToExtract.length} new/changed document(s)…`);
  report('Extracting');
  const extractProcess = Bun.spawn([VENV_PY, EXTRACT_PY, '--docs-root', DOCS, '--kb-root', KB, '--missing', ...ignoredPathsArgument.arguments], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  // Read as it arrives, so progress is visible during a long extraction.
  const extractOutput = await readExtractionOutputReportingProgress(extractProcess.stdout, (progress) =>
    options.reportProgress
      ? report('Extracting', progress.completed, progress.total)
      : writeProgressLine(progress.completed, progress.total, progress.documentDescription),
  );
  if (!options.reportProgress) clearProgressLine();
  // Echoed whole except the `[extracting] N` line, which the progress line replaced.
  const extractOutputToEcho = extractionOutputForDisplay(extractOutput);
  if (extractOutputToEcho.trim()) console.log(extractOutputToEcho.trimEnd());
  const extractionFailed = (await extractProcess.exited) !== 0;
  const extractedCount = Number(extractOutput.match(/'ok': (\d+)/)?.[1] ?? 0);
  if (extractionFailed) {
    console.error('\n⚠ Some documents failed to extract (marked [error] above) — they are missing');
    console.error('  from the search index. Fix the cause; the next `vkb sync` retries them.');
  }

  // 3a. Detect each new extraction's language and render its pages, for this run's documents only.
  const documentsExtractedThisRun = extractedPathsInOutput(extractOutput);
  await reportEnrichment(documentsExtractedThisRun, {
    heading: 'Analysing and rendering',
    ...(options.reportProgress
      ? { onProgress: (_documentPath: string, completed: number, total: number) => report('Analysing and rendering', completed, total) }
      : {}),
  });

  // 3a2. Take a card off a path that now holds a different document from the one it was written for.
  //      Before 3b moves the arriving document's own card onto the path.
  const pathsHoldingAnotherDocument = documentsNowHoldingAnotherDocument(manifestBeforeClassification, manifestForRecovery, result.events);
  if (pathsHoldingAnotherDocument.length) {
    const namesHoldingAnotherDocument = new Map(pathsHoldingAnotherDocument.map((replaced) => [replaced.documentPath.normalize('NFC'), replaced]));
    const cardsWrittenForTheEarlierDocument = (await collectCardSummaries()).filter((card) =>
      card.document.sources.some((source) => namesHoldingAnotherDocument.has(source.normalize('NFC'))),
    );
    if (cardsWrittenForTheEarlierDocument.length) {
      console.log('\nCards written for a different document than the one their path holds now:');
      for (const card of cardsWrittenForTheEarlierDocument) {
        const replaced = card.document.sources.map((source) => namesHoldingAnotherDocument.get(source.normalize('NFC'))).find((entry) => entry !== undefined)!;
        const arrival = replaced.arrivedFrom === null ? 'a new document under that name' : `renamed from ${replaced.arrivedFrom}`;
        const outcome = await retireCardWrittenForAnEarlierDocument(card);
        const consequence = {
          'adopted':         'stamped "adopted" — re-read it against the document there now (or reconcile it with the card that document brought) before `vkb new --done`',
          'already-adopted': 'already adopted, and still to be re-read',
          'removed':         'an unfilled scaffold, removed',
          'left':            'an unfilled scaffold naming other documents too, left as it is',
        }[outcome];
        console.log(`  ${card.cardPath} — ${replaced.documentPath} (${arrival}): ${consequence}`);
      }
    }
  }

  // 3b. Follow every renamed document with its card and label; `py/sync.py` has moved its extraction folder.
  const renamedDocuments: { oldPath: string; newPath: string }[] = [];
  for (const event of result.events) {
    if (event.type !== 'renamed' || !event.old_path) continue;
    renamedDocuments.push({ oldPath: event.old_path, newPath: event.path });
    for (const movedExtraction of event.moved_extractions ?? []) console.log(`  moved extraction → ${movedExtraction}`);
    const migration = await migrateCardForRename(event.old_path, event.path);
    if (migration?.rewroteSource) console.log(`  card source updated → ${migration.cardPath}`);
    if (migration?.movedFrom) console.log(`  card moved: ${migration.movedFrom} → ${migration.cardPath}`);
    if (migration?.blockedBy)
      console.log(`  card kept at ${migration.cardPath}: another card is already at the location this one would move to (${migration.blockedBy}) — reconcile the two by hand`);
  }
  // From here on the labels are the file as the migration left it, never the copy loaded at the top
  // of the run: a `vkb open` commit may have landed meanwhile. The result covers label and rating.
  const { migrations: labelMigrations, sourceLabels: labelsAfterMigration } = await migrateLabelsForRenames(renamedDocuments);
  for (const labelMigration of labelMigrations) {
    if (labelMigration.record === 'reliability') {
      if (labelMigration.blockedByExistingReliability !== null)
        console.log(
          `  rating kept on ${labelMigration.oldPath}: ${labelMigration.newPath} already carries its own ` +
            `${describeReliability(labelMigration.blockedByExistingReliability)} — reconcile the two by hand`,
        );
      else console.log(`  rating moved: ${describeReliability(labelMigration.reliability)} follows ${labelMigration.newPath}`);
      continue;
    }
    if (labelMigration.blockedByExistingLabel)
      console.log(
        `  label kept on ${labelMigration.oldPath}: ${labelMigration.newPath} already carries its own ` +
          `\`${labelMigration.blockedByExistingLabel}\` label — reconcile the two by hand`,
      );
    else console.log(`  label moved: \`${labelMigration.label}\` follows ${labelMigration.newPath}`);
  }

  // 4. Scaffold a card for every active document with an extraction and no card, derived from state so an
  //    interrupted sync heals. A card deleted by hand is scaffolded again; retire it through its status.
  report('Scaffolding cards');
  const manifestAfterSync = await loadManifest();
  const cardByDocumentAfterSync = await collectCards();
  const documentsToScaffold: string[] = [];
  for (const [documentPath] of activeDocuments(manifestAfterSync)) {
    if (cardByDocumentAfterSync.has(documentPath.normalize('NFC'))) continue;
    if (await extractionExists(documentPath)) documentsToScaffold.push(documentPath);
  }
  let scaffoldedCount = 0;
  let recoveredChangelogEntries = driftEvents.length;
  if (documentsToScaffold.length) {
    console.log(`\nScaffolding summary cards for ${documentsToScaffold.length} document(s) without one…`);
    const outcomes = await scaffoldCards(documentsToScaffold);
    for (const outcome of outcomes) {
      if (outcome.scaffolded) console.log(`  + ${outcome.scaffolded.relativeCardPath}`);
      else console.log(`  · skipped ${outcome.documentPath} — ${outcome.skippedBecause}`);
    }
    scaffoldedCount = outcomes.filter((outcome) => outcome.scaffolded).length;
    if (scaffoldedCount)
      console.log(`  ${scaffoldedCount} card(s) scaffolded with metadata only — the prose is yours to write (they show up as \`card stub\`).`);

    // A scaffold for a document this run did not report is crash-window drift: write its missing event.
    const versionOfDocument = versionByDocument(manifestAfterSync);
    const recoveredEvents = outcomes
      .filter((outcome) => outcome.scaffolded && !pathsReportedThisRun.has(outcome.documentPath))
      .map((outcome) => {
        const version = versionOfDocument.get(outcome.documentPath.normalize('NFC'));
        return { type: 'new' as const, path: outcome.documentPath, ...(version === undefined ? {} : { version }) };
      });
    if (recoveredEvents.length) {
      await appendEvents(recoveredEvents);
      recoveredChangelogEntries += recoveredEvents.length;
      console.log(`  ${recoveredEvents.length} of them had no changelog entry (an interrupted earlier sync) — recorded now, so \`vkb new\` lists them.`);
    }
  }

  // 4a2. Remove the card and extraction folder of a document that has left the corpus, once every source
  //      of the card is deleted. Every deletion in the review window is held until `vkb new --done`, so
  //      `vkb card move` still has the old card and extraction. Never held: an unfilled scaffold (it would
  //      block the checkpoint that releases it) and a folder a live document also opens (see 2c).
  const deletedDocumentsAfterSync = deletedDocumentsOf(manifestAfterSync);
  const eventsInReviewWindow = await eventsSinceReview();
  const deletedDocumentsHeld = new Set(
    eventsInReviewWindow
      .filter((event) => event.type === 'deleted')
      .map((event) => event.path.normalize('NFC'))
      .filter((documentPath) => deletedDocumentsAfterSync.has(documentPath)),
  );
  const deletionsPastTheReviewWindow = [...deletedDocumentsAfterSync].filter((documentPath) => !deletedDocumentsHeld.has(documentPath));
  const deletedSpellings = deletedSpellingsOfLiveDocuments(manifestAfterSync);

  // Never removed: a "deletion" whose bytes are still in the working copy under another name (a rename
  // an exact label cannot follow). Asked only about deletions this run would really strip of something,
  // so an ordinary sync walks nothing. Released once a non-scaffold card names the surviving path.
  const documentsACardAlreadyReads = new Set(
    [...cardByDocumentAfterSync.entries()].filter(([, card]) => !card.isStub).map(([documentPath]) => documentPath),
  );
  const deletionsPastTheReviewWindowByName = new Set(deletionsPastTheReviewWindow);
  const cardsOfFullyDeletedDocuments = cardsWhoseDocumentsHaveAllLeft(cardByDocumentAfterSync.values(), deletedDocumentsAfterSync);
  const cardsRemovedUnlessContentSurvives = cardsOfFullyDeletedDocuments.filter(
    (card) => card.isStub || !card.document.sources.every((source) => deletedDocumentsHeld.has(source.normalize('NFC'))),
  );
  const cardsRemovedUnlessContentSurvivesSet = new Set(cardsRemovedUnlessContentSurvives);
  const cardsRemainingUnlessContentSurvives = [...new Set(cardByDocumentAfterSync.values())].filter((card) => !cardsRemovedUnlessContentSurvivesSet.has(card));
  const clearedDeletionsUnlessContentSurvives = deletedDocumentsNoCardNames(deletionsPastTheReviewWindow, cardsRemainingUnlessContentSurvives);
  const liveDocumentPaths = activeDocuments(manifestAfterSync).map(([documentPath]) => documentPath);
  const foldersLiveDocumentsOpen = documentsSharingAnExtractionFolderWith(
    [...deletionsPastTheReviewWindow, ...deletedSpellings, ...deletedDocumentsHeld],
    liveDocumentPaths,
  );
  // Probed once and used both to choose what the guard is asked about and to drive the removals.
  const extractionFoldersThisRunWouldRemove = [
    ...clearedDeletionsUnlessContentSurvives.map((documentPath) => ({ documentPath, exactSpelling: false })),
    ...deletedSpellings.map((documentPath) => ({ documentPath, exactSpelling: true })),
  ].filter(
    ({ documentPath, exactSpelling }) => !foldersLiveDocumentsOpen.has(documentPath)
      && existingExtractionFolderFor(documentPath, exactSpelling ? { exactSpelling: true } : {}) !== null,
  );
  const deletionsWithSomethingToLose = [
    ...new Set([
      // A scaffold holds no prose, so it goes either way.
      ...cardsRemovedUnlessContentSurvives
        .filter((card) => !card.isStub)
        .flatMap((card) => card.document.sources.map((source) => source.normalize('NFC')))
        .filter((documentPath) => deletionsPastTheReviewWindowByName.has(documentPath)),
      ...extractionFoldersThisRunWouldRemove.map(({ documentPath }) => documentPath),
    ]),
  ];
  const survivingContentOfDeletions = await deletedContentStillInTheWorkingCopy({
    manifest:             manifestAfterSync,
    deletedDocumentPaths: deletionsWithSomethingToLose,
    documentsACardAlreadyReads,
    sourceLabels:         labelsAfterMigration,
  });
  const deletionsWhoseContentSurvives = new Set(survivingContentOfDeletions.map((surviving) => surviving.deletedDocumentPath));
  const deletedDocumentsToClear = new Set(deletionsPastTheReviewWindow.filter((documentPath) => !deletionsWhoseContentSurvives.has(documentPath)));
  // Held and guarded keep a card on the same terms; an unfilled scaffold goes at once either way.
  const deletedDocumentsKeptWhole = new Set([...deletedDocumentsHeld, ...[...deletionsWhoseContentSurvives].map((documentPath) => documentPath.normalize('NFC'))]);
  const cardsForDeletedDocuments = cardsOfFullyDeletedDocuments.filter(
    (card) => card.isStub || !card.document.sources.every((source) => deletedDocumentsKeptWhole.has(source.normalize('NFC'))),
  );
  if (cardsForDeletedDocuments.length) {
    console.log(`\nRemoving ${cardsForDeletedDocuments.length} card(s) whose document has left the corpus…`);
    const emptiedDirectories = new Set<string>();
    for (const card of cardsForDeletedDocuments) {
      await rm(card.absolutePath, { force: true });
      emptiedDirectories.add(dirname(card.absolutePath));
      console.log(`  - ${card.cardPath}`);
    }
    // Only directories this pass emptied, never a general empty-directory walk.
    await pruneDirectoriesEmptiedBySweep(emptiedDirectories, SUMMARIES);
    console.log('  A card is a reading of a document; with the document gone there is nothing left to re-read it against.');
  }

  // Every cleared deletion no remaining card names loses its folder, as does a deleted spelling of a live
  // document's name. Never a folder a live document opens.
  const removedCardsOfDeletedDocuments = new Set(cardsForDeletedDocuments);
  const cardsThatRemain = [...new Set(cardByDocumentAfterSync.values())].filter((card) => !removedCardsOfDeletedDocuments.has(card));
  const clearedDeletionsNoCardNames = new Set(deletedDocumentsNoCardNames(deletedDocumentsToClear, cardsThatRemain));
  const removedExtractionsOfDeletedDocuments: string[] = [];
  // A deleted spelling is removed only under its exact spelling: the composed-form fallback would
  // otherwise find the live document's folder and delete it on every run.
  for (const { documentPath, exactSpelling } of extractionFoldersThisRunWouldRemove) {
    if (deletionsWhoseContentSurvives.has(documentPath)) continue;
    if (!exactSpelling && !clearedDeletionsNoCardNames.has(documentPath)) continue;
    removedExtractionsOfDeletedDocuments.push(...(await removeExtractionArtifactsOf(documentPath, exactSpelling ? { exactSpelling: true } : {})));
  }
  if (removedExtractionsOfDeletedDocuments.length) {
    console.log(`\nRemoving the extraction of ${removedExtractionsOfDeletedDocuments.length} document(s) that have left the corpus…`);
    for (const documentPath of removedExtractionsOfDeletedDocuments) console.log(`  - ${documentPath}`);
  }

  // Named only while something of it still stands, or `vkb card move` could not find the promised card.
  const documentsSomeRemainingCardNames = new Set(cardsThatRemain.flatMap((card) => card.document.sources.map((source) => source.normalize('NFC'))));
  const heldDocumentsStillStanding = [...deletedDocumentsHeld]
    .sort()
    .map((documentPath) => ({
      documentPath,
      card:       documentsSomeRemainingCardNames.has(documentPath),
      extraction: !foldersLiveDocumentsOpen.has(documentPath) && existingExtractionFolderFor(documentPath) !== null,
    }))
    .filter((held) => held.card || held.extraction);
  if (heldDocumentsStillStanding.length) {
    console.log(`\nKeeping ${heldDocumentsStillStanding.length} deleted document(s) until \`vkb new --done\` closes the round:`);
    for (const held of heldDocumentsStillStanding.slice(0, HELD_DELETIONS_SHOWN)) {
      console.log(`  - ${held.documentPath}  (${[held.card ? 'card' : null, held.extraction ? 'extraction' : null].filter(Boolean).join(', ')})`);
    }
    if (heldDocumentsStillStanding.length > HELD_DELETIONS_SHOWN) console.log(`  … and ${heldDocumentsStillStanding.length - HELD_DELETIONS_SHOWN} more`);
    console.log(
      '  In case one of them moved and was edited: its card is what `vkb card move "<old relpath>" "<new relpath>"` adopts,' +
        '\n  and its extraction is what to compare the new document against. The first sync after the checkpoint removes' +
        '\n  them; none is searchable meanwhile.',
    );
  }

  // No checkpoint releases these: only a person can settle why the content is still there. A row that
  // keeps neither card nor extraction is dropped, and `vkb card move` is named only where a card is kept.
  const extractionsKeptForSurvivors = new Set(extractionFoldersThisRunWouldRemove.map(({ documentPath }) => documentPath));
  const survivingContentStillStanding = survivingContentOfDeletions
    .map((surviving) => ({
      ...surviving,
      card:       documentsSomeRemainingCardNames.has(surviving.deletedDocumentPath.normalize('NFC')),
      extraction: extractionsKeptForSurvivors.has(surviving.deletedDocumentPath),
    }))
    .filter((surviving) => surviving.card || surviving.extraction);
  if (survivingContentStillStanding.length) {
    const someSurvivorKeepsACard = survivingContentStillStanding.some((surviving) => surviving.card);
    console.log(`\nKeeping ${survivingContentStillStanding.length} deleted document(s) whose content is still in the working copy:`);
    for (const surviving of survivingContentStillStanding.slice(0, HELD_DELETIONS_SHOWN)) {
      const kept = [surviving.card ? 'card' : null, surviving.extraction ? 'extraction' : null].filter(Boolean).join(', ');
      console.log(`  - ${surviving.deletedDocumentPath}  (${kept})  →  the same content is now at ${surviving.survivingDocumentPath}, which no card of this corpus reads`);
    }
    if (survivingContentStillStanding.length > HELD_DELETIONS_SHOWN) {
      console.log(`  … and ${survivingContentStillStanding.length - HELD_DELETIONS_SHOWN} more`);
    }
    console.log(
      someSurvivorKeepsACard
        ? '  A document renamed while only an exact `data` label named its old path is classified deleted rather than renamed,'
          + '\n  so its card, its picture descriptions and an image\'s authored reading would be removed for content that never left.'
          + '\n  Label the path it is at now as data — the Labels tab of `vkb open` — and sync, so it arrives as NEW; then'
          + '\n  `vkb card move "<old relpath>" "<new relpath>"` carries the card onto it, and the next sync clears what is kept'
          + '\n  here. Nothing kept here is searchable meanwhile, and a card resting only on it is a `source-deleted` warning'
          + '\n  that no checkpoint refuses.'
        : '  A document renamed while only an exact `data` label named its old path is classified deleted rather than renamed,'
          + '\n  so its picture descriptions and an image\'s authored reading would be removed for content that never left.'
          + '\n  No card of this corpus reads any of it, so nothing has to be carried anywhere: label the path it is at now as'
          + '\n  data — the Labels tab of `vkb open` — and sync, so it arrives as NEW and is read where it stands. The next sync'
          + '\n  clears what is kept here, and nothing kept here is searchable meanwhile.',
    );
  }

  // 4b. Enforce the source labels on cards and extractions, before the index rebuild. A card citing both
  //     allowed and ignored sources is never deleted.
  report('Applying the source labels');
  const labelEnforcement = await applySourceLabels(labelsAfterMigration);
  ignoredPathsArgument.cleanUp();
  if (labelEnforcement.ignoredCount) {
    console.log(`\nSource labels (${labelsAfterMigration.mode}):${labelEnforcement.allowedCount} allowed, ${labelEnforcement.ignoredCount} ignored.`);
    for (const removedCard of labelEnforcement.removedCards) console.log(`  - card removed (source ignored): ${removedCard}`);
    if (labelEnforcement.removedExtractions.length) console.log(`  - ${labelEnforcement.removedExtractions.length} extraction(s) of ignored documents removed.`);
    if (labelEnforcement.removedRenderings.length) {
      console.log(`  - rendered page images removed for ${labelEnforcement.removedRenderings.length} ignored document(s).`);
    }
    for (const mixedCard of labelEnforcement.mixedCards) {
      console.log(
        `  ⚠ ${mixedCard.card} cites ${mixedCard.ignoredSources.length} ignored and ${mixedCard.allowedSources.length} allowed source(s) — kept; split it by hand.`,
      );
    }
  }

  // 4c. The picture index and copy-at-sync: after the label sweep, so no removed folder is named; before
  //     step 5, so copied descriptions are indexed.
  const pictureIndex = await (await import('../../lib/pipeline/PictureIndex')).ensurePictureIndex();
  const copiedDescriptions = await copyDescriptionsIntoFreshlyExtractedDocuments(documentsExtractedThisRun, pictureIndex.index);
  if (copiedDescriptions.length) {
    console.log(`\nPicture descriptions copied in: ${copiedDescriptions.length} — pictures these documents share with documents somebody has already described.`);
    for (const copy of copiedDescriptions.slice(0, COPIED_DESCRIPTIONS_SHOWN)) console.log(`  + ${copy.documentPath}  ${copy.key.slice(0, 12)}…`);
    if (copiedDescriptions.length > COPIED_DESCRIPTIONS_SHOWN) console.log(`  … and ${copiedDescriptions.length - COPIED_DESCRIPTIONS_SHOWN} more`);
  }

  // 4d. The join: `full.txt` for every document, after the copy and before the index rebuild.
  report('Rebuilding the joined texts');
  const { writeFullTextForEveryDocument } = await import('../../lib/content/extraction/FullText');
  const joinedTexts = await writeFullTextForEveryDocument();
  const joinsWritten = joinedTexts.filter((joined) => joined.written).length;
  const picturesPruned = joinedTexts.reduce((total, joined) => total + joined.pruned.length, 0);
  if (joinsWritten || picturesPruned) {
    console.log(`Joined texts rebuilt: ${joinsWritten}${picturesPruned ? `, ${picturesPruned} picture file(s) pruned` : ''}.`);
  }
  // A label collision is reported, never resolved.
  for (const joined of joinedTexts) {
    for (const collision of joined.labelCollisions) {
      console.log(`  ⚠ ${joined.documentPath}: two pictures share the label ${collision.label} — a [picture: …] citation there is ambiguous.`);
    }
  }

  // 5. Rebuild the search index whenever something changed (or none exists yet); a label removal counts.
  const labelsRemovedContent = labelEnforcement.removedCards.length > 0 || labelEnforcement.removedExtractions.length > 0;
  // The index records the labels it was built under; a mismatch forces a rebuild whoever swept first.
  const indexOnDisk = await loadIndex();
  const currentLabelsFingerprint = sourceLabelsFingerprint(labelsAfterMigration);
  const indexPredatesCurrentLabels = indexOnDisk?.sourceLabelsFingerprint !== currentLabelsFingerprint;
  let searchIndex = indexOnDisk;
  let rebuiltIndexChunkCount: number | null = null;
  // Null until this run builds an index: the dense stage refuses to compose rows from keys alone.
  let indexedChunks: EnumeratedChunk[] | null = null;
  // A rewritten join is the only term that can be true alone (a describe pass moves no document). An index
  // still serving a deleted or just-removed document is rebuilt too, as an older vkb's index may be.
  const documentsRemovedFromDisk = new Set(removedExtractionsOfDeletedDocuments.map((documentPath) => documentPath.normalize('NFC')));
  const indexServesRemovedContent =
    indexOnDisk?.chunks.some((chunk) => {
      const documentPath = chunk.doc.normalize('NFC');
      return deletedDocumentsAfterSync.has(documentPath) || documentsRemovedFromDisk.has(documentPath);
    }) ?? false;
  if (
    result.events.length ||
    extractedCount ||
    labelsRemovedContent ||
    indexServesRemovedContent ||
    indexPredatesCurrentLabels ||
    joinsWritten ||
    !indexOnDisk
  ) {
    report('Rebuilding the search index');
    searchIndex = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });
    rebuiltIndexChunkCount = searchIndex.chunkCount;
    console.log(`Search index rebuilt: ${searchIndex.chunkCount} chunks.`);
  }
  // 5b. The glossary's query expansions, refreshed even without a rebuild: `vkb glossary add` moves no document.
  if (searchIndex) await (await import('../../lib/pipeline/ExpansionTable')).ensureExpansionTable(searchIndex);

  // 5c. The dense store, refreshed whether or not the index was rebuilt. The stage never throws; when it
  //     needs chunks this run has not built, the index is rebuilt and the stage asked again.
  let denseIndexOutcome: DenseIndexBuildResult['outcome'] | null = null;
  if (searchIndex) {
    const { ensureDenseIndex } = await import('../../lib/pipeline/DenseIndex');
    const denseIndexOptions = {
      ...(options.embedder === undefined ? {} : { embedder: options.embedder }),
      ...(options.reportProgress ? { reportProgress: (stage: string, completed: number | null, total: number | null) => report(stage, completed, total) } : {}),
    };
    const denseResult = await ensureDenseIndex(searchIndex, indexedChunks, denseIndexOptions);
    denseIndexOutcome = denseResult.outcome;
    if (denseResult.outcome === 'needs-index-rebuild') {
      searchIndex = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });
      rebuiltIndexChunkCount = searchIndex.chunkCount;
      console.log(`Search index rebuilt for the dense store: ${searchIndex.chunkCount} chunks.`);
      denseIndexOutcome = (await ensureDenseIndex(searchIndex, indexedChunks, denseIndexOptions)).outcome;
    }
  }

  // 6. INDEX.md is generated from the manifest + the cards, so it is rebuilt on every sync.
  report('Writing INDEX.md');
  const knowledgeBaseIndex = await buildKnowledgeBaseIndex();
  console.log(
    `INDEX.md regenerated: ${knowledgeBaseIndex.documentCount} document(s)` +
      (knowledgeBaseIndex.withoutCard ? `, ${knowledgeBaseIndex.withoutCard} without a card` : '') +
      '.',
  );

  // 8. Abbreviations this batch introduced that the glossary does not know: a prompt, not a gate.
  report('Reporting what needs attention');
  await reportGlossaryCandidates(documentsToExtract);

  // Over the whole review window, since every deletion in it is held until the checkpoint.
  reportPossibleMoves(eventsInReviewWindow, manifestAfterSync);

  // 9. A content_language suggestion, never applied: the corpus language is an editorial decision.
  await reportLanguageSuggestion();

  // 10. Formats nothing extracts, and extractions older than the current extractor; reported, not acted on.
  const activeDocumentPathsAfterSync = activeDocuments(manifestAfterSync).map(([documentPath]) => documentPath);
  await reportExtractionCoverageGaps(activeDocumentPathsAfterSync);
  await reportImageReadings(activeDocumentPathsAfterSync, await loadSourceLabels());
  await reportOutdatedExtractions(activeDocumentPathsAfterSync);
  if (searchIndex) await reportDenseIndexState(searchIndex);

  if (documentsToExtract.length) {
    console.log('\nTo do: write the prose of the cards for the documents above, then `vkb new --done`. `vkb new` lists what is left.');
  }

  return syncSummaryOf({
    ...summaryBeforeClassification(),
    classification,
    processing: {
      recoveredChangelogEntries,
      extractedDocuments:             extractedCount,
      extractionFailed,
      scaffoldedCards:                scaffoldedCount,
      removedCardsOfDeletedDocuments: cardsForDeletedDocuments.length,
      removedCardsOfIgnoredDocuments: labelEnforcement.removedCards.length,
      searchIndexChunks:              rebuiltIndexChunkCount,
      denseIndexOutcome,
    },
  });
}

/**
 * The events the changelog owes the manifest after an interrupted run: one per active document it never
 * mentioned or logged at an older version. Keyed by exact path spelling, as the manifest is.
 */
async function eventsMissingFromChangelog(manifest: Manifest, pathsReportedThisRun: Set<string>): Promise<Omit<Event, 'ts'>[]> {
  const highestLoggedVersion = new Map<string, number>();
  for (const event of await readEvents()) {
    if (event.type === 'deleted') continue;
    // A rename inherits the old path's logged version.
    const inherited = event.old_path ? (highestLoggedVersion.get(event.old_path) ?? 0) : 0;
    highestLoggedVersion.set(event.path, Math.max(highestLoggedVersion.get(event.path) ?? 0, event.version ?? 0, inherited));
    // A different document arriving at the vacated path must not inherit it.
    if (event.old_path) highestLoggedVersion.delete(event.old_path);
  }

  const missingEvents: Omit<Event, 'ts'>[] = [];
  for (const [documentPath, record] of activeDocuments(manifest)) {
    if (pathsReportedThisRun.has(documentPath)) continue;
    const loggedVersion = highestLoggedVersion.get(documentPath);
    if (loggedVersion !== undefined && loggedVersion >= record.version) continue;
    missingEvents.push({ type: loggedVersion === undefined ? 'new' : 'changed', path: documentPath, version: record.version });
  }
  return missingEvents;
}

// A first sync of a corpus full of shared template art would otherwise print a line per picture.
const COPIED_DESCRIPTIONS_SHOWN = 10;

// Each DELETED line above already names every held document.
const HELD_DELETIONS_SHOWN = 20;

/** One description this run brought into a document's folder from another document's. */
export interface CopiedDescription {
  documentPath: string;
  key:          string;
  /** The document the description was taken from — the same bytes, written into a second folder. */
  from:         string;
}

/**
 * Give every document this run extracted the descriptions the corpus already holds for its pictures.
 * Never overwrites a folder's own description, and re-serialises through `writeDescription` so copies
 * stay byte-identical. Exported for its spec.
 */
export async function copyDescriptionsIntoFreshlyExtractedDocuments(
  documentsExtractedThisRun: readonly string[],
  pictureIndex: PictureIndex,
): Promise<CopiedDescription[]> {
  const copied: CopiedDescription[] = [];
  for (const documentPath of documentsExtractedThisRun) {
    const records = pictureRecordsOf(await readExtractionSidecar(documentPath));
    if (!records.length) continue;
    const folder = extractionFolderFor(documentPath);
    const keysSeen = new Set<string>();
    for (const record of records) {
      if (keysSeen.has(record.key)) continue;
      keysSeen.add(record.key);
      const entry = pictureIndex.entries[record.key];
      if (!entry?.described) continue;
      if (await readDescription(folder, record.key)) continue;
      for (const otherDocumentPath of entry.folders) {
        if (otherDocumentPath === documentPath) continue;
        const description = await readDescription(extractionFolderFor(otherDocumentPath), record.key);
        if (!description) continue;
        await writeDescription(folder, description);
        copied.push({ documentPath, key: record.key, from: otherDocumentPath });
        break;
      }
    }
  }
  return copied;
}

// A dry run on a corpus that was never mirrored would otherwise print every file in it.
const PENDING_PATHS_SHOWN = 25;

/** Print the files a dry-run mirror would copy or remove; nothing when there are none. */
function reportPendingPaths(heading: string, bullet: string, paths: string[]): void {
  if (!paths.length) return;
  console.log(`  ${heading}:`);
  // Sorted for reading; the mirror itself works in directory order, which is not meaningful here.
  for (const path of [...paths].sort().slice(0, PENDING_PATHS_SHOWN)) console.log(`    ${bullet} ${path}`);
  if (paths.length > PENDING_PATHS_SHOWN) console.log(`    … and ${paths.length - PENDING_PATHS_SHOWN} more`);
}
