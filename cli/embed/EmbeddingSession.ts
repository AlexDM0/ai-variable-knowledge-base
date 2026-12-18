/**
 * Holding the embedding model open — the lifecycle `vkb embed serve` and `vkb open` share. The slot
 * is one per model per machine, across corpora. Order matters: interrupt installed, slot claimed by
 * exclusive create, child spawned, record published once it answers, and the record released by its
 * owner only, in a `finally` and on exit.
 */
import {
  EmbeddingError,
  MissingEmbeddingModelError,
  MissingEmbeddingToolError,
  claimServerSlot,
  embeddingModelById,
  inspectServerSlot,
  publishServerRecord,
  readRunningServer,
  removeServerRecord,
  requireEmbeddingTool,
  requireModelFile,
  withEmbeddingServer,
  type Embedder,
  type EmbeddingModel,
  type EmbeddingServerExit,
  type EmbeddingServerHolder,
  type EmbeddingServerOptions,
  type RunningEmbeddingServer,
  type ServerSlotState,
} from '../../lib/content/Embedding';
import type { HybridFallback } from '../../lib/knowledge/search/Hybrid';
import { CORPUS_CONFIG }       from '../../lib/platform/Paths';

/**
 * Why a corpus has no dense side, with the `HybridFallback` a search reports for it. `cause` splits
 * `disabled`: `vkb embed serve` exits 0 when not configured and 1 for an unknown model.
 */
export type DenseUnavailableCause = 'not-configured' | 'unknown-model' | 'tool-missing' | 'model-missing' | 'load-failed';

export interface DenseUnavailable {
  cause:    DenseUnavailableCause;
  fallback: HybridFallback;
  /** The clause after "Dense retrieval is off — ", naming the command that would change the answer. */
  reason:   string;
}

export type DenseCapability =
  | { model: EmbeddingModel }
  | ({ model: null } & DenseUnavailable);

/**
 * Whether this corpus and machine can do dense retrieval, and otherwise why. Checks neither the store
 * (answered per request) nor that the model loads (`holdEmbeddingModel` reports that).
 */
export function denseCapabilityOfThisMachine(): DenseCapability {
  const configuredModelId = CORPUS_CONFIG.embedding_model ?? 'none';
  if (configuredModelId === 'none' || !configuredModelId) {
    return {
      model:    null,
      cause:    'not-configured',
      fallback: 'disabled',
      reason:   'this corpus has embedding_model: none — turn it on with `vkb config set embedding_model <id>`, `vkb embed install` and `vkb index`',
    };
  }
  const model = embeddingModelById(configuredModelId);
  // An unknown id is `disabled` to a search; `vkb config set` is where a typo is refused.
  if (!model) {
    return {
      model:    null,
      cause:    'unknown-model',
      fallback: 'disabled',
      reason:   `this corpus names an unknown embedding model, ${JSON.stringify(configuredModelId)} — set a known one with \`vkb config set embedding_model <id>\``,
    };
  }
  try {
    requireEmbeddingTool();
  } catch (error) {
    if (error instanceof MissingEmbeddingToolError) {
      return {
        model: null, cause: 'tool-missing', fallback: 'tool-missing', reason: 'llama-server is not installed — `vkb embed status` names it and how to install it'
      };
    }
    throw error;
  }
  try {
    requireModelFile(model);
  } catch (error) {
    if (error instanceof MissingEmbeddingModelError) {
      return {
        model: null, cause: 'model-missing', fallback: 'model-missing', reason: `the ${model.id} model is not downloaded — run \`vkb embed install\``
      };
    }
    throw error;
  }
  return { model };
}

/** Exit code is 128 + the signal number. */
const STOP_SIGNALS = { SIGINT: 2, SIGTERM: 15 } as const;

type StopSignal = keyof typeof STOP_SIGNALS;

/**
 * The first SIGINT or SIGTERM resolves `stopRequested` once `armPoliteStop` was called, and exits
 * before that; the second always exits. An interface so a spec can pass one registering nothing.
 */
export interface TwoStageInterrupt {
  readonly stopRequested: Promise<void>;
  armPoliteStop(): void;
  /** 128 + the first signal's number once one has arrived, else null. */
  exitCode(): number | null;
}

/**
 * Install the two-stage stop before anything is claimed or spawned. SIGTERM too, or it would skip
 * the `finally` that releases the record. The second signal exits explicitly, so a stuck shutdown
 * can still be stopped.
 */
export function installTwoStageInterrupt(options: { messageOnSecondSignal: string }): TwoStageInterrupt {
  let receivedSignal: StopSignal | null = null;
  let politeStopArmed = false;
  let resolveStopRequested: () => void = () => {};
  const stopRequested = new Promise<void>((resolve) => {
    resolveStopRequested = resolve;
  });
  const handleSignal = (signalName: StopSignal): void => {
    if (receivedSignal !== null) {
      console.log(options.messageOnSecondSignal);
      process.exit(128 + STOP_SIGNALS[signalName]);
    }
    receivedSignal = signalName;
    console.log(signalName === 'SIGINT'
      ? '\nStopping — press Ctrl-C again to exit immediately.'
      : '\nStopping on SIGTERM — a second signal exits immediately.');
    if (politeStopArmed) resolveStopRequested();
    else process.exit(128 + STOP_SIGNALS[signalName]);
  };
  for (const signalName of Object.keys(STOP_SIGNALS) as StopSignal[]) process.on(signalName, () => handleSignal(signalName));
  return {
    stopRequested,
    armPoliteStop: () => {
      politeStopArmed = true;
    },
    exitCode: () => (receivedSignal === null ? null : 128 + STOP_SIGNALS[receivedSignal]),
  };
}

export interface HeldEmbeddingModel {
  model:       EmbeddingModel;
  embed:       Embedder;
  server:      RunningEmbeddingServer;
  /**
   * False when a signal arrived before publishing, or the slot was lost to a verified answering server.
   */
  published:   boolean;
  /** Resolves only if the child ends on its own, after the slot is already released. */
  childExited: Promise<string>;
}

export type HoldOutcome =
  | { outcome: 'held' }
  /** Another process holds or is starting the slot: nothing spawned, nothing written. */
  | { outcome: 'held-elsewhere'; slot: ServerSlotState }
  /** The slot was lost on every attempt, and nothing answers for the model. */
  | { outcome: 'lost-slot'; slot: ServerSlotState }
  /** The model did not start; the claim is released. */
  | { outcome: 'load-failed'; unavailable: DenseUnavailable };

const CLAIM_ATTEMPTS = 2;

function describeChildExit(exit: EmbeddingServerExit): string {
  return exit.signal ? `llama-server was killed by ${exit.signal}` : `llama-server exited with code ${exit.exitCode ?? 'unknown'}`;
}

export interface HoldEmbeddingModelOptions {
  model:          EmbeddingModel;
  heldBy:         EmbeddingServerHolder;
  interrupt:      TwoStageInterrupt;
  whileHeld:      (held: HeldEmbeddingModel) => Promise<void>;
  /** For specs: a stand-in child and a scratch private home. */
  serverOptions?: EmbeddingServerOptions;
}

/**
 * Claim the slot, load the model, publish the record, run `whileHeld`, release. An `EmbeddingError`
 * before the child answered (a GGUF that will not load) is a `load-failed` outcome, not a throw. A
 * failed publish stands down only if `readRunningServer` finds a server; otherwise it claims once
 * more, then answers `lost-slot`.
 */
export async function holdEmbeddingModel(options: HoldEmbeddingModelOptions): Promise<HoldOutcome> {
  const {
    model, heldBy, interrupt, whileHeld, serverOptions = {}
  } = options;
  // Registered before the claim, so any `process.exit` releases it; removal is by owner pid only.
  const releaseOwnSlot = (): void => {
    removeServerRecord(model.id, process.pid, serverOptions.privateRoot);
  };
  process.on('exit', releaseOwnSlot);
  try {
    for (let attempt = 1; attempt <= CLAIM_ATTEMPTS; attempt++) {
      const claim = await claimServerSlot(model, heldBy, serverOptions);
      if (!claim.claimed) return { outcome: 'held-elsewhere', slot: claim.slot };

      let theModelStarted = false;
      let runEnded: 'held' | 'slot-lost-and-nothing-serves';
      try {
        ({ value: runEnded } = await withEmbeddingServer(model, async (embed, server) => {
          theModelStarted = true;
          interrupt.armPoliteStop();
          // Set before the ordinary kill, so it is not mistaken for the child dying on its own.
          let holdIsOver = false;
          const childExited = new Promise<string>((resolve) => {
            void server.exited.then((exit) => {
              if (holdIsOver) return;
              releaseOwnSlot();
              resolve(describeChildExit(exit));
            });
          });
          try {
            // Not published once a stop was asked for.
            const published = interrupt.exitCode() === null && await publishServerRecord(
              model.id,
              {
                pid:       server.pid,
                port:      server.port,
                ggufPath:  server.ggufPath,
                startedAt: new Date().toISOString(),
                ownerPid:  process.pid,
                heldBy,
              },
              serverOptions.privateRoot,
            );
            if (!published && interrupt.exitCode() === null && !(await readRunningServer(model, serverOptions))) {
              return 'slot-lost-and-nothing-serves';
            }
            await whileHeld({
              model, embed, server, published, childExited
            });
            return 'held';
          } finally {
            holdIsOver = true;
            // Released before `withEmbeddingServer` kills the child, so no record names a dying child.
            releaseOwnSlot();
          }
        }, serverOptions));
      } catch (error) {
        if (theModelStarted || !(error instanceof EmbeddingError)) throw error;
        // The first line only; the rest is llama.cpp's stderr.
        const [firstLineOfFailure] = error.message.split('\n');
        return {
          outcome:     'load-failed',
          unavailable: {
            cause:    'load-failed',
            fallback: 'embedding-failed',
            reason:   `the ${model.id} model did not start (${firstLineOfFailure}) — \`vkb embed status\` says whether the tool and the model are in place`,
          },
        };
      }
      if (runEnded === 'held') return { outcome: 'held' };
    }
    return { outcome: 'lost-slot', slot: await inspectServerSlot(model, serverOptions) };
  } finally {
    process.off('exit', releaseOwnSlot);
    releaseOwnSlot();
  }
}

/** "`vkb embed serve` (pid 4242)", or the nearest the slot can say. */
export function describeSlotHolder(heldBy: EmbeddingServerHolder | null | undefined, ownerPid: number | null | undefined): string {
  const command = heldBy ? `\`${heldBy}\`` : 'another vkb process';
  return ownerPid ? `${command} (pid ${ownerPid})` : command;
}

/** A record naming neither field predates owners, when `vkb open` was its only writer. */
export function describeRecordHolder(record: { heldBy?: EmbeddingServerHolder; ownerPid?: number }): string {
  return record.heldBy === undefined && record.ownerPid === undefined ? 'an earlier `vkb open`' : describeSlotHolder(record.heldBy, record.ownerPid);
}

/** `servedOrStarting` decides `vkb embed serve`'s exit code and whether `vkb open` reuses the holder. */
export function describeSlotHeldElsewhere(model: EmbeddingModel, slot: ServerSlotState): { sentence: string; servedOrStarting: boolean } {
  switch (slot.state) {
    case 'serving':
      return {
        sentence:         `${model.id} is already served on this machine by ${describeRecordHolder(slot.record)}, llama-server on 127.0.0.1:${slot.record.port}`,
        servedOrStarting: true,
      };
    case 'starting':
      return { sentence: `${model.id} is being started on this machine by ${describeSlotHolder(slot.heldBy, slot.ownerPid)}`, servedOrStarting: true };
    case 'unresponsive':
      return {
        sentence: `${model.id} is held on this machine by ${describeSlotHolder(slot.heldBy, slot.ownerPid)}, `
        + 'whose model server is not answering — stop that process and start this again',
        servedOrStarting: false,
      };
    case 'stale':
      return { sentence: `the slot for ${model.id} could not be claimed (${slot.why}) — start this again`, servedOrStarting: false };
    case 'free':
      return { sentence: `the slot for ${model.id} changed while it was being claimed — start this again`, servedOrStarting: false };
  }
}
