/**
 * The one operation the corpus is running, as every part of the page sees it, and the only way the
 * page starts one: a single store outside React, so no two parts can disagree about what runs.
 *
 * Polled while the page is showing — fast while something runs or is awaited, slowly otherwise, so an
 * operation started elsewhere still appears. A failed poll stops polling until the next start, watch,
 * refresh or return to the page. `useOperationFinished` announces each end once, including a run that
 * started and ended between two polls; nothing that ran before the page first asked is announced.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type {
  EmbeddingModelName,
  OperationName,
  OperationOutcome,
  OperationStartedResponse,
  OperationState,
  SyncRequest
} from '../Contracts';
import {
  ApiError,
  getOperationState,
  requestEmbedInstallOperation,
  requestExtractAllOperation,
  requestIndexOperation,
  requestRenderOperation,
  requestSyncOperation,
  toApiError
} from './Api';

export const OPERATION_POLL_MILLISECONDS = 500;

/** Enough to notice an operation started elsewhere. */
export const BACKGROUND_POLL_MILLISECONDS = 3_000;

export const OPERATION_DESCRIPTIONS: Record<OperationName, string> = {
  'sync':          'a sync',
  'index':         'an index rebuild',
  'label-commit':  'a label commit',
  'extract-all':   'a re-extraction of every document',
  'render':        'a render',
  'embed-install': 'an embedding-model install',
};

export const OPERATION_TITLES: Record<OperationName, string> = {
  'sync':          'Sync',
  'index':         'Index rebuild',
  'label-commit':  'Label commit',
  'extract-all':   'Re-extraction',
  'render':        'Render',
  'embed-install': 'Model install',
};

/** Where focus goes when a tab control is disabled because this page has just started an operation. */
export const OPERATIONS_STATUS_ELEMENT_ID = 'operations-status';

/**
 * True from a start request until what its answer disabled has rendered — not for the whole run, or
 * any control disabled during a long sync would send focus to the header.
 */
export function operationWasJustStartedHere(): boolean {
  return startsNotYetRendered > 0;
}

export interface FinishedOperation {
  name:     OperationName;
  sequence: number;
  outcome:  OperationOutcome;
}

interface OperationSnapshot {
  /** Null until the first answer. */
  state:     OperationState | null;
  polling:   boolean;
  /** Cleared by the next successful poll. */
  pollError: ApiError | null;
}

let snapshot: OperationSnapshot = { state: null, polling: false, pollError: null };
const snapshotListeners = new Set<() => void>();
const finishedListeners = new Set<(finished: FinishedOperation) => void>();

/** Sequences this page started and has not yet seen end. */
const awaitedSequences = new Set<number>();
let startsNotYetRendered = 0;
const announcedSequences = new Set<number>();
/** So an end this page did not start is still recognised. */
let sequenceSeenRunning: number | null = null;
/** Null until the first answer, so what ran before the page opened is never announced. */
let sequenceLastObserved: number | null = null;
let watcherCount = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollPeriodInUse: number | null = null;
let pollInFlight: Promise<void> | null = null;
let pollingHaltedByError = false;
let backgroundPollingStarted = false;

function publish(changes: Partial<OperationSnapshot>): void {
  snapshot = { ...snapshot, ...changes };
  for (const listener of snapshotListeners) listener();
}

function subscribeToSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

function currentSnapshot(): OperationSnapshot {
  return snapshot;
}

function pageIsHidden(): boolean {
  return document.visibilityState === 'hidden';
}

/** Null not to ask at all. */
function wantedPollPeriod(): number | null {
  if (pollingHaltedByError || pageIsHidden()) return null;
  if (watcherCount > 0 || awaitedSequences.size > 0 || snapshot.state?.running === true) return OPERATION_POLL_MILLISECONDS;
  return backgroundPollingStarted ? BACKGROUND_POLL_MILLISECONDS : null;
}

function reschedulePolling(): void {
  const wantedPeriod = wantedPollPeriod();
  if (wantedPeriod === pollPeriodInUse) return;
  if (pollTimer !== null) clearInterval(pollTimer);
  pollTimer = wantedPeriod === null
    ? null
    : setInterval(() => {
      void pollOnce();
    }, wantedPeriod);
  pollPeriodInUse = wantedPeriod;
  if (snapshot.polling !== (wantedPeriod !== null)) publish({ polling: wantedPeriod !== null });
}

/** Pauses while hidden, and asks at once when shown again. */
function startBackgroundPolling(): void {
  if (backgroundPollingStarted) return;
  backgroundPollingStarted = true;
  document.addEventListener('visibilitychange', () => {
    if (!pageIsHidden()) {
      // A halt from a failed poll is retried.
      pollingHaltedByError = false;
      void pollOnce();
    }
    reschedulePolling();
  });
  void pollOnce();
  reschedulePolling();
}

function announceFinish(finished: FinishedOperation): void {
  for (const listener of finishedListeners) listener(finished);
}

function absorbState(state: OperationState): void {
  if (state.running) sequenceSeenRunning = state.sequence;
  // A newer sequence started since the last answer, even if it also ended between two polls.
  const startedSinceLastAnswer = sequenceLastObserved !== null && state.sequence > sequenceLastObserved;
  sequenceLastObserved = sequenceLastObserved === null ? state.sequence : Math.max(sequenceLastObserved, state.sequence);
  const endedWithOutcome = !state.running && state.name !== null && state.outcome !== null;
  const wasWatched = awaitedSequences.has(state.sequence) || sequenceSeenRunning === state.sequence || startedSinceLastAnswer;
  let finished: FinishedOperation | null = null;
  if (endedWithOutcome && wasWatched && !announcedSequences.has(state.sequence) && state.name !== null && state.outcome !== null) {
    announcedSequences.add(state.sequence);
    finished = { name: state.name, sequence: state.sequence, outcome: state.outcome };
  }
  for (const awaitedSequence of [...awaitedSequences]) {
    if (awaitedSequence < state.sequence || (awaitedSequence === state.sequence && !state.running)) awaitedSequences.delete(awaitedSequence);
  }
  publish({ state, pollError: null });
  reschedulePolling();
  if (finished) announceFinish(finished);
}

/** Concurrent callers share the request in flight. */
function pollOnce(): Promise<void> {
  if (pollInFlight) return pollInFlight;
  pollInFlight = (async () => {
    try {
      absorbState(await getOperationState());
    } catch (failure) {
      pollingHaltedByError = true;
      publish({ pollError: toApiError(failure) });
      reschedulePolling();
    } finally {
      pollInFlight = null;
    }
  })();
  return pollInFlight;
}

async function startOperation(start: () => Promise<OperationStartedResponse>): Promise<OperationStartedResponse> {
  pollingHaltedByError = false;
  startsNotYetRendered += 1;
  try {
    const started = await start();
    awaitedSequences.add(started.sequence);
    reschedulePolling();
    await pollOnce();
    return started;
  } catch (failure) {
    // A 409 names an operation somebody else started: watch it, so the notice clears when it ends.
    if (failure instanceof ApiError && failure.status === 409) void pollOnce();
    throw failure;
  } finally {
    // A task later: the store update renders in a microtask, and the focus keeper must see that render first.
    setTimeout(() => {
      startsNotYetRendered -= 1;
    }, 0);
  }
}

/** Resumes polling if something turns out to be running. */
export function refreshOperationState(): Promise<void> {
  pollingHaltedByError = false;
  return pollOnce();
}

/** Polls until the returned function is called, for the label commit's synchronous request. */
export function watchOperation(): () => void {
  watcherCount += 1;
  pollingHaltedByError = false;
  reschedulePolling();
  void pollOnce();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    watcherCount -= 1;
    reschedulePolling();
  };
}

export function subscribeToFinishedOperations(listener: (finished: FinishedOperation) => void): () => void {
  finishedListeners.add(listener);
  return () => {
    finishedListeners.delete(listener);
  };
}

/** Every one rejects with the `ApiError` the route answered, a 409 included. */
export const OPERATION_STARTERS = {
  startSync:         (syncRequest: SyncRequest): Promise<OperationStartedResponse> => startOperation(() => requestSyncOperation(syncRequest)),
  startIndex:        (): Promise<OperationStartedResponse> => startOperation(requestIndexOperation),
  startExtractAll:   (): Promise<OperationStartedResponse> => startOperation(requestExtractAllOperation),
  startRender:       (documentPath: string): Promise<OperationStartedResponse> => startOperation(() => requestRenderOperation(documentPath)),
  startEmbedInstall: (model: EmbeddingModelName | null): Promise<OperationStartedResponse> => startOperation(() => requestEmbedInstallOperation(model)),
};

export interface OperationHandle {
  /** Null before the first answer. */
  state:     OperationState | null;
  isRunning: boolean;
  isPolling: boolean;
  /** The shell has already been told through `subscribeToApiErrors`. */
  pollError: ApiError | null;
  startSync(syncRequest: SyncRequest): Promise<OperationStartedResponse>;
  startIndex(): Promise<OperationStartedResponse>;
  startExtractAll(): Promise<OperationStartedResponse>;
  startRender(documentPath: string): Promise<OperationStartedResponse>;
  startEmbedInstall(model: EmbeddingModelName | null): Promise<OperationStartedResponse>;
  watch(): () => void;
  refresh(): Promise<void>;
}

/** The first component to mount starts the page watching the registry. */
export function useOperation(): OperationHandle {
  const current = useSyncExternalStore(subscribeToSnapshot, currentSnapshot);
  useEffect(() => {
    startBackgroundPolling();
  }, []);
  return {
    state:     current.state,
    isRunning: current.state?.running === true,
    isPolling: current.polling,
    pollError: current.pollError,
    ...OPERATION_STARTERS,
    watch:     watchOperation,
    refresh:   refreshOperationState,
  };
}

/** Once per operation this page saw end, while the component is mounted. */
export function useOperationFinished(listener: (finished: FinishedOperation) => void): void {
  const latestListener = useRef(listener);
  useEffect(() => {
    latestListener.current = listener;
  });
  useEffect(() => subscribeToFinishedOperations((finished) => latestListener.current(finished)), []);
}

export function describeOperation(name: OperationName): string {
  return OPERATION_DESCRIPTIONS[name];
}
