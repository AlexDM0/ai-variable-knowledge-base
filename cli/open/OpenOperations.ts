/**
 * Every operation `vkb open`'s server may run, injected because nothing under `lib/` may import
 * `cli/`. Across every method: a refusal is thrown as `OperationRefusal`, never exited on (that
 * would kill the server mid-request); command modules are imported lazily so startup stays cheap;
 * the running embedder is handed to what embeds; and no source path is ever answered.
 */
import { statSync }                              from 'fs';
import { embeddingModelById, findEmbeddingTool } from '../../lib/content/Embedding';
import type { Embedder, EmbeddingModel }         from '../../lib/content/Embedding';
import { renderToolIsInstalled }                 from '../../lib/content/Render';
import { resolveLanguagePack }                   from '../../lib/content/language/Language';
import type { RebuildProgress }                  from '../../lib/pipeline/Rebuild';
import { CORPUS_CONFIG, DOCS }                   from '../../lib/platform/Paths';
import { openFileCommand, resolveInsideRoot }    from '../../lib/platform/Platform';
import {
  OPEN_TAB_NAMES,
  OperationRefusal,
  type EmbeddingModelName,
  type GlossaryEntry,
  type GlossaryResponse,
  type LabelCommitPipeline,
  type OpenOperations,
  type OperationCompletion,
  type OperationProgressReporter,
  type SessionResponse,
} from '../../lib/ui/Contracts';
import { createSearchOperation, type OpenSearchHandler } from '../../lib/ui/server/SearchOperation';
import type { CoverageReportContext }                    from '../coverage/CoverageCommand';

export type DensePortLookup = NonNullable<CoverageReportContext['densePortFor']>;

export interface OpenOperationsDependencies {
  /** The served search, closed over this process's child when it has one. */
  searchHandler:          OpenSearchHandler;
  /** Required: without it `coverageReport` would find this process's own child through the server record. */
  coverageDensePortFor:   DensePortLookup;
  runningModel:           { model: EmbeddingModel; embed: Embedder } | null;
  /** Null exactly when `runningModel` is not. */
  denseUnavailableReason: string | null;
  /** Defaults to spawning `openFileCommand`; a spec passes a recorder. */
  spawnOpener?:           (command: string[]) => void;
}

/**
 * What a label commit runs after saving and enforcing labels: the derived-artifact rebuild only.
 * Do not reintroduce a `runSync` here — a sync is minutes of work and needs the source mounted;
 * newly allowed documents wait for the next sync. Supplied from `cli/` so the label routes import
 * no pipeline, and the `import()` stays lazy to keep startup cheap.
 */
export const labelCommitRebuild: LabelCommitPipeline = labelCommitPipelineWith(null);

/** `labelCommitRebuild`, with the dense stage handed `embedder` rather than finding a model itself. */
export function labelCommitPipelineWith(embedder: Embedder | null): LabelCommitPipeline {
  return async (reportProgress) => {
    const { rebuildDerivedArtifacts } = await import('../../lib/pipeline/Rebuild');
    const { denseIndexLine } = await rebuildDerivedArtifacts({ reportProgress, ...(embedder ? { embedder } : {}) });
    // The dense stage reports rather than prints, so its line is printed here or a failing store would be silent.
    if (denseIndexLine) console.log(denseIndexLine);
  };
}

/** A function rather than a pass-through, so a new `RebuildProgress` field fails to compile here. */
export function rebuildProgressReporter(reportProgress: OperationProgressReporter): (progress: RebuildProgress) => void {
  return (progress) => reportProgress({ stage: progress.stage, completed: progress.completed, total: progress.total });
}

function configuredEmbeddingModelName(): EmbeddingModelName | null {
  return embeddingModelById(CORPUS_CONFIG.embedding_model ?? 'none')?.id ?? null;
}

/** Whether the served search can fuse a dense list now; read only, through `denseStoreStateFor`. */
async function denseSessionStateOf(dependencies: OpenOperationsDependencies): Promise<SessionResponse['dense']> {
  const { runningModel, denseUnavailableReason } = dependencies;
  if (!runningModel) {
    return { state: 'unavailable', model: configuredEmbeddingModelName(), reason: denseUnavailableReason ?? 'this process holds no embedding model' };
  }
  const model = runningModel.model.id;
  const { loadIndex } = await import('../../lib/knowledge/search/Bm25');
  const index = await loadIndex();
  if (!index) return { state: 'store-missing', model, reason: 'this corpus has no search index yet — run `vkb index`, which builds the dense index beside it' };
  const { denseStoreStateFor } = await import('../../lib/knowledge/search/DenseIndexFile');
  const storeState = await denseStoreStateFor(index);
  if (storeState.state === 'current') return { state: 'ready', model, reason: null };
  if (storeState.state === 'stale') {
    return { state: 'store-stale', model, reason: 'the dense index describes an earlier state of the corpus — run `vkb index` to bring it up to date' };
  }
  return { state: 'store-missing', model, reason: 'no dense index has been built for this corpus yet — run `vkb index`' };
}

/**
 * The glossary as the lookup shows it. A disputed row is a reading of a term a conflicts section
 * also holds, and every row of that term is marked, not only the one in that section.
 */
async function glossaryResponse(): Promise<GlossaryResponse> {
  const { loadAcronyms } = await import('../../lib/knowledge/glossary/Acronyms');
  const languagePack = resolveLanguagePack(CORPUS_CONFIG.content_language);
  const isConflictSection = (section: string): boolean => section.toLowerCase().includes('conflict');
  const isUncertainSection = (section: string): boolean =>
    !isConflictSection(section) && languagePack.uncertainSectionMarkers.some((marker) => section.toLowerCase().includes(marker));

  const loadedEntries = await loadAcronyms();
  const disputedKeys = new Set(loadedEntries.filter((entry) => isConflictSection(entry.section)).flatMap((entry) => entry.variants));
  const entries: GlossaryEntry[] = loadedEntries.map((entry) => ({
    abbreviation: entry.abbreviation,
    meaning:      entry.meaning,
    context:      entry.context,
    section:      entry.section,
    uncertain:    isUncertainSection(entry.section),
    disputed:     entry.variants.some((variant) => disputedKeys.has(variant)),
  }));
  return { entries, sectionOrder: [...new Set(entries.map((entry) => entry.section))] };
}

/**
 * Opens a working-copy file, resolved inside the copy lexically and through symlinks (anything
 * outside is 400). A folder is refused: this route never reveals a location.
 */
function openWorkingCopyDocument(documentPath: string, spawnOpener: (command: string[]) => void): OpenDocumentAnswer {
  const requestedPath = documentPath.normalize('NFC');
  const absolutePath = requestedPath.trim() ? resolveInsideRoot(DOCS, requestedPath) : null;
  if (absolutePath === null) throw new OperationRefusal(400, 'That path is not inside the working copy; a document is opened by its corpus-relative path.');
  let isFile = false;
  try {
    isFile = statSync(absolutePath).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) throw new OperationRefusal(404, `There is no document at "${requestedPath}" in the working copy.`);
  spawnOpener(openFileCommand(absolutePath));
  return { opened: requestedPath };
}

type OpenDocumentAnswer = Awaited<ReturnType<OpenOperations['openDocument']>>;

function spawnDetached(command: string[]): void {
  // Fire-and-forget: `explorer.exe` exits non-zero even on success.
  Bun.spawn(command, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
}

export function createOpenOperations(dependencies: OpenOperationsDependencies): OpenOperations {
  const { runningModel } = dependencies;
  const spawnOpener = dependencies.spawnOpener ?? spawnDetached;
  const embedderOption = runningModel ? { embedder: runningModel.embed } : {};

  return {
    session: async (): Promise<SessionResponse> => ({
      corpusName:      CORPUS_CONFIG.corpus_name ?? null,
      contentLanguage: CORPUS_CONFIG.content_language,
      dense:           await denseSessionStateOf(dependencies),
      tools:           {
        soffice:     renderToolIsInstalled('soffice'),
        pdftoppm:    renderToolIsInstalled('pdftoppm'),
        llamaServer: findEmbeddingTool() !== null,
        orgTool:     (await (await import('../../lib/corpus/Orgchart')).orgchartToolState()).state,
      },
      tabs: [...OPEN_TAB_NAMES],
    }),

    corpusPayload: async () => (await import('../../lib/ui/CorpusPayload')).buildCorpusPayload(),

    search: createSearchOperation(dependencies.searchHandler),

    documentFacts: async (documentPath) => (await import('../document/DocumentCommand')).documentFacts(documentPath),

    openDocument: async (documentPath) => openWorkingCopyDocument(documentPath, spawnOpener),

    worklistDocument: async () => (await import('../worklist/NewCommand')).worklistDocument(),

    checkpointWorklist: async () => (await import('../worklist/NewCommand')).checkpointWorklist(),

    lintReport: async (subfolder) => (await import('../lint/LintCommand')).lintReport(subfolder),

    statusFacts: async () => (await import('../status/StatusCommand')).statusFacts(),

    coverageReport: async (text, options) => (await import('../coverage/CoverageCommand')).coverageReport(
      text,
      options,
      { densePortFor: dependencies.coverageDensePortFor },
    ),

    glossaryEntries: glossaryResponse,

    runLabelPipeline: runningModel ? labelCommitPipelineWith(runningModel.embed) : labelCommitRebuild,

    sourceList: async () => (await import('../source/SourceCommand')).sourceList(),

    addSource: async (request) => (await import('../source/SourceCommand')).addSource(request),

    removeSource: async (mount, purge) => (await import('../source/SourceCommand')).removeSource(mount, purge),

    describeOrgcharts: async () => (await import('../../lib/corpus/Orgchart')).describeOrgcharts(),

    // The request's signal stops the tool's process when the page has typed past a lookup.
    lookupPerson: async (mount, query, signal) => {
      const { OrgchartLookupError, lookupPerson } = await import('../../lib/corpus/Orgchart');
      try {
        return await lookupPerson(mount, query, { signal });
      } catch (error) {
        // The org-chart feature sits below `lib/ui/` and throws its own error carrying the status.
        if (error instanceof OrgchartLookupError) throw new OperationRefusal(error.status, error.message);
        throw error;
      }
    },

    configView: async () => (await import('../config/ConfigCommand')).configView(),

    setConfigKey: async (key, value) => {
      // Refused here as well as by the parser: `source_root` rewrites the private source list, owned by the Sources tab.
      if (key === 'source_root') throw new OperationRefusal(400, 'source_root is not set here: sources are added and removed in the Sources tab.');
      return (await import('../config/ConfigCommand')).setConfigKey(key, value);
    },

    embedStatus: async () => (await import('../embed/EmbedCommand')).embedStatus(),

    installModel: async (model, reportProgress) => (await import('../embed/EmbedCommand')).installModel(model, reportProgress),

    runSync: async (request, reportProgress): Promise<OperationCompletion> => {
      const { currentSources } = await import('../../lib/corpus/ConfiguredSources');
      const { runSync, NO_SOURCE_CONFIGURED_REFUSAL } = await import('../sync/SyncCommand');
      // Checked before `runSync`, whose answer to no source is a prompt. `currentSources` sees sources added mid-session.
      if (currentSources().length === 0) throw new OperationRefusal(409, NO_SOURCE_CONFIGURED_REFUSAL);
      const summary = await runSync({
        dryRun:          request.mode === 'dry-run',
        noCopy:          false,
        acceptDeletions: request.acceptDeletions,
        mirrorOnly:      request.mode === 'mirror-only',
        allowPrompt:     false,
        reportProgress,
        ...embedderOption,
      });
      return { summary: summary.headline };
    },

    rebuildDerivedArtifacts: async (reportProgress): Promise<OperationCompletion> => {
      const { rebuildDerivedArtifacts } = await import('../../lib/pipeline/Rebuild');
      const { rebuildReportLines } = await import('../artifacts/IndexCommand');
      const lines = rebuildReportLines(await rebuildDerivedArtifacts({ reportProgress: rebuildProgressReporter(reportProgress), ...embedderOption }));
      for (const line of lines) console.log(line);
      return { summary: lines.join(' ') };
    },

    extractAll: async (reportProgress) => (await import('../document/DocumentCommand')).extractAll(reportProgress),

    renderDocument: async (documentPath, reportProgress) => (await import('../document/DocumentCommand')).renderDocument(documentPath, reportProgress),
  };
}
