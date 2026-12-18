/**
 * `vkb open` — the terminal half of the local UI: validate `--port`, hold or reuse the embedding
 * model, start the server, build the page before announcing it, and stop in two stages.
 *
 * Dense retrieval being unavailable (including a GGUF that will not load) is one printed line and a
 * lexically served page, never a refusal. The address carries the session token, so it is printed
 * only to a terminal. Agents never start this command; they use `vkb embed serve`.
 */
import {
  embedQueries,
  embedderFor,
  type Embedder,
  type EmbeddingModel
} from '../../lib/content/Embedding';
import { denseNeighbours, denseStoreStateFor, type DenseChunkRef }     from '../../lib/knowledge/search/DenseIndexFile';
import { hybridSearch, type DensePort, type HybridFallback }           from '../../lib/knowledge/search/Hybrid';
import { CORPUS_CONFIG, categoryOf, requireConfig }                    from '../../lib/platform/Paths';
import { openFileCommand }                                             from '../../lib/platform/Platform';
import { OpenPageBuildError, startOpenServer, type RunningOpenServer } from '../../lib/ui/server/OpenServer';
import type { OpenSearchHandler, OpenSearchRequest }                   from '../../lib/ui/server/SearchOperation';
import type { ArgumentParser }                                         from '../arguments/ArgumentParser';
import {
  denseCapabilityOfThisMachine,
  describeSlotHeldElsewhere,
  holdEmbeddingModel,
  installTwoStageInterrupt,
  type DenseUnavailable
} from '../embed/EmbeddingSession';
import { createOpenOperations, type DensePortLookup } from './OpenOperations';
import { createSourcePathRedactor }                   from './SourcePathRedaction';

const OPEN_USAGE = 'vkb open [--port N] [--no-browser]';
/** `--no-open` is deliberately refused as unknown rather than aliased. */
const OPEN_OPTION_NAMES = ['port', 'no-browser'] as const;

/**
 * For when another process holds the model's slot: `embedderFor` asked afresh per call, so a holder
 * that goes or returns is noticed. This process writes and removes no record.
 */
function embedderReusingTheSlotHolder(model: EmbeddingModel): Embedder {
  return (texts, affixes, reportProgress) => embedderFor(model)(texts, affixes, reportProgress);
}

export interface ServedDenseSide {
  port:     DensePort | null;
  fallback: HybridFallback;
}

export type ServedDenseSideFactory = (request: OpenSearchRequest) => Promise<ServedDenseSide>;

/**
 * The dense side built from the embedder this process was handed, never through `densePortFor`'s
 * record lookup (which would rediscover this process's own child). The store is read through
 * `denseStoreStateFor`, so a served search and `vkb search` name the same fallback. Memoised on the
 * index object's identity, which changes after a rebuild.
 */
export function densePortFactoryForRunningChild(model: EmbeddingModel, embed: Embedder): ServedDenseSideFactory {
  let memoisedForIndex: OpenSearchRequest['index'] | null = null;
  let memoisedSide: ServedDenseSide = { port: null, fallback: 'store-missing' };
  return async (request: OpenSearchRequest): Promise<ServedDenseSide> => {
    if (memoisedForIndex === request.index) return memoisedSide;
    const storeState = await denseStoreStateFor(request.index);
    memoisedForIndex = request.index;
    if (storeState.state !== 'current') {
      memoisedSide = { port: null, fallback: storeState.state === 'stale' ? 'store-stale' : 'store-missing' };
      return memoisedSide;
    }
    const { dense } = storeState;
    memoisedSide = {
      fallback: 'none',
      port:     {
        model:        model.id,
        embedQueries: (texts: string[]) => embedQueries(embed, model, texts),
        neighbours:   (vector: Float32Array, depth: number, category?: string) => {
          // Filtered inside the scan, lower-cased: stored categories are lower case, and filtering a
          // depth-limited result afterwards would return too few.
          const wantedCategory = category?.toLowerCase();
          return wantedCategory === undefined
            ? denseNeighbours(dense, vector, depth)
            : denseNeighbours(dense, vector, depth, (ref: DenseChunkRef) => categoryOf(ref.doc) === wantedCategory);
        },
      },
    };
    return memoisedSide;
  };
}

/** With no dense side `hybridSearch` is `searchMany`, so served and `vkb search --json` answers match. */
export function searchHandlerFor(dense: ServedDenseSideFactory | null, unavailableBecause: HybridFallback): OpenSearchHandler {
  return async (queries, request) => {
    // With a model the reason depends on this request's index, since a rebuild enables hybrid without a restart.
    const denseSide: ServedDenseSide = dense === null
      ? { port: null, fallback: unavailableBecause }
      : await dense(request);
    return hybridSearch(request.index, queries, {
      expansion: request.expansion,
      ...(request.top === undefined ? {} : { top: request.top }),
      ...(request.category === undefined ? {} : { category: request.category }),
      hybrid:    denseSide.port !== null,
      dense:     denseSide.port,
      fallback:  denseSide.fallback,
    });
  };
}

/**
 * A coverage run's dense side, answered like the served search's. Takes its own factory, because the
 * memo is keyed on one index and a search would otherwise evict it.
 */
export function densePortLookupFor(dense: ServedDenseSideFactory | null, unavailableBecause: HybridFallback): DensePortLookup {
  return async (index) => (dense === null ? { port: null, fallback: unavailableBecause } : dense({ index, expansion: null }));
}

export interface PageAnnouncement {
  preparePage(): Promise<void>;
  isStopped(): boolean;
  announce(): void;
  openBrowser: (() => void) | null;
}

/**
 * Build the page, then — only if the server is still running — announce it and open a browser.
 * Resolves true when it announced; a Ctrl-C during the build means no address and no browser.
 */
export async function announceOnceThePageIsReady(announcement: PageAnnouncement): Promise<boolean> {
  await announcement.preparePage();
  if (announcement.isStopped()) return false;
  announcement.announce();
  announcement.openBrowser?.();
  return true;
}

/** The address, which carries the session token, is printed only when stdout is a terminal. */
function printServingAnnouncement(openServer: RunningOpenServer, options: { denseReport: string; browserIsOpened: boolean }): void {
  const corpusName = CORPUS_CONFIG.corpus_name ?? 'vkb';
  if (process.stdout.isTTY) {
    console.log(`Serving ${corpusName}: ${openServer.bootstrapUrl}`);
  } else {
    console.log(`Serving ${corpusName} on 127.0.0.1, port ${openServer.port}.`);
    console.log(
      'The page\'s address carries its session credential, so it is printed only to a terminal'
        + (options.browserIsOpened ? ' — the browser is handed it directly.' : ': run `vkb open` in one to get it.'),
    );
  }
  console.log(options.denseReport);
  console.log('Reading the page writes nothing; what you start on it — a sync, a rebuild, a label commit — does. Press Ctrl-C to stop.');
}

export async function openCommand(commandArguments: ArgumentParser): Promise<void> {
  const { flag, option, rejectUnknownOptions } = commandArguments;
  requireConfig();
  rejectUnknownOptions(OPEN_OPTION_NAMES, OPEN_USAGE);
  const pinnedPort = option('port');
  if (pinnedPort !== undefined && !/^\d+$/.test(pinnedPort)) {
    console.error(`--port expects a number, got "${pinnedPort}".`);
    process.exit(1);
  }

  const capability = denseCapabilityOfThisMachine();

  // Installed before the slot is claimed or the child spawned, on SIGINT and SIGTERM, so a signal in
  // the load window unwinds rather than killing; see `installTwoStageInterrupt`.
  const messageOnSecondSignal = '\nInterrupted. If an operation was still running, start it again — '
    + 'a sync, a rebuild and a label commit each finish what an interrupted one began.';
  const interrupt = installTwoStageInterrupt({ messageOnSecondSignal });

  /** `runningModel` exists only inside `whileHeld`; `servingWithout` is the reason when there is none. */
  const serveUntilStopped = async (
    runningModel: { model: EmbeddingModel; embed: Embedder } | null,
    servingWithout: DenseUnavailable | null,
    denseReport: string,
  ): Promise<void> => {
    const unavailableBecause: HybridFallback = servingWithout ? servingWithout.fallback : 'none';
    const operations = createOpenOperations({
      searchHandler: searchHandlerFor(
        runningModel ? densePortFactoryForRunningChild(runningModel.model, runningModel.embed) : null,
        unavailableBecause,
      ),
      coverageDensePortFor: densePortLookupFor(
        runningModel ? densePortFactoryForRunningChild(runningModel.model, runningModel.embed) : null,
        unavailableBecause,
      ),
      runningModel,
      denseUnavailableReason: servingWithout ? servingWithout.reason : null,
    });
    // From here a signal stops the server rather than the process.
    interrupt.armPoliteStop();
    const openServer: RunningOpenServer = await startOpenServer({
      operations,
      redactText: createSourcePathRedactor(),
      ...(pinnedPort === undefined ? {} : { port: Number(pinnedPort) }),
    });
    void interrupt.stopRequested.then(() => openServer.stop());
    const browserIsOpened = !flag('no-browser');
    try {
      await announceOnceThePageIsReady({
        preparePage: () => openServer.preparePage(),
        isStopped:   () => openServer.isStopped(),
        announce:    () => printServingAnnouncement(openServer, { denseReport, browserIsOpened }),
        openBrowser: browserIsOpened
          ? () => {
            Bun.spawn(openFileCommand(openServer.bootstrapUrl));
          }
          : null,
      });
    } catch (error) {
      openServer.stop();
      throw error;
    }
    await openServer.stopped;
  };

  const servedWithout = (unavailable: DenseUnavailable): string =>
    `Dense retrieval is off — ${unavailable.reason}. The page and lexical search are served as usual.`;

  try {
    if (capability.model) {
      const { model } = capability;
      const hold = await holdEmbeddingModel({
        model,
        heldBy:    'vkb open',
        interrupt,
        whileHeld: (held) => {
          // A child that dies on its own has already released its slot; the page keeps serving.
          let activeEmbed: Embedder = held.embed;
          void held.childExited.then((how) => {
            activeEmbed = embedderReusingTheSlotHolder(model);
            console.log(`Dense retrieval: ${how} — its record is released and the page goes on serving; each search now loads the model`
              + ' for itself, as `vkb search` does.');
          });
          return serveUntilStopped(
            { model, embed: (texts, affixes, reportProgress) => activeEmbed(texts, affixes, reportProgress) },
            null,
            held.published
              ? `Dense retrieval: ${model.id} is loaded and held open — the page's searches, rebuilds and syncs use it,`
                + ' and `vkb search` in any terminal on this machine reuses it.'
              : `Dense retrieval: ${model.id} is loaded for this page — its searches, rebuilds and syncs use it; another process`
                + ' claimed the model\'s slot while it loaded and its server answers, so other terminals reuse that one.',
          );
        },
      });
      if (hold.outcome === 'held-elsewhere' || hold.outcome === 'lost-slot') {
        // Already served or being started on this machine: reuse it, writing and removing no record.
        const { sentence, servedOrStarting } = hold.outcome === 'lost-slot'
          ? { sentence: `the slot for ${model.id} was taken from under this process while it loaded, and no server answers for it`, servedOrStarting: false }
          : describeSlotHeldElsewhere(model, hold.slot);
        await serveUntilStopped(
          { model, embed: embedderReusingTheSlotHolder(model) },
          null,
          servedOrStarting
            ? `Dense retrieval: ${sentence} — this page reuses it rather than loading a second copy, and whenever that server`
              + ' is not answering each search loads the model for itself, as `vkb search` does.'
            : `Dense retrieval: ${sentence}. Until then each search on this page loads the model for itself, as \`vkb search\` does.`,
        );
      } else if (hold.outcome === 'load-failed') {
        await serveUntilStopped(null, hold.unavailable, servedWithout(hold.unavailable));
      }
    } else {
      await serveUntilStopped(null, capability, servedWithout(capability));
    }
  } catch (error) {
    // Reached after the unwind, so a failed start leaves no record and no child behind.
    if (!(error instanceof OpenPageBuildError)) throw error;
    console.error(`vkb open did not start: ${error.message}.`);
    process.exit(1);
  }

  console.log('Serving stopped.');
  // Honoured after the shutdown: 130 (or 143 for SIGTERM) reads as "it was stopped".
  const signalExitCode = interrupt.exitCode();
  if (signalExitCode !== null) process.exit(signalExitCode);
}
