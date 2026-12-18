/**
 * The Labels tab's staging: what is on disk, what the person is editing, and the preview-then-commit
 * protocol between the two.
 *
 * Every click changes browser-local state only; enforcement runs once, at Commit, against the final
 * state, so an intermediate state never deletes cards. A preview is adopted only when its echoed state
 * equals what is staged now. A commit carries the preview's fingerprint and the labels version it was
 * measured against; when the disk has moved, the tab re-reads and rebases its staged edits.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import type {
  ApiErrorResponse,
  LabelCommitResponse,
  LabelPreviewResponse,
  LabelsChangedOnDiskRefusal,
  LabelStateResponse,
  WireLabelMode,
  WireReliabilityMode,
  WireSourceLabel,
  WireSourceLabels
} from '../Contracts';
import {
  commitLabels,
  previewLabels,
  toApiError,
  type ApiError
} from './Api';
import {
  RELIABILITY_MODE_OPT_IN,
  RELIABILITY_MODE_OPT_OUT,
  roundedReliabilityValue,
  type StagedLabelState
} from './LabelTree';
import { refreshOperationState, watchOperation } from './UseOperation';

/** Long enough that holding a key down asks once, short enough to feel immediate. */
export const PREVIEW_DEBOUNCE_MILLISECONDS = 260;

export const EMPTY_STAGED_LABEL_STATE: StagedLabelState = {
  mode:            'blacklist',
  labels:          new Map(),
  reliabilityMode: RELIABILITY_MODE_OPT_OUT,
  reliability:     new Map(),
};

// The wire boundary — the only two places a path-keyed dictionary changes shape

/**
 * `Object.entries`/`Object.fromEntries` treat `__proto__` as an ordinary own property, where `for…in`
 * plus assignment would invoke the setter, so such a key survives the round trip.
 */
export function labelsMapFromServerRecord<Value>(record: Readonly<Record<string, Value>> | null | undefined): Map<string, Value> {
  return new Map(record && typeof record === 'object' ? Object.entries(record) : []);
}

export function labelsRecordForServer<Value>(entries: ReadonlyMap<string, Value>): Record<string, Value> {
  return Object.fromEntries(entries);
}

/**
 * Built in one place so a preview and a commit cannot differ. All four keys are required, so a body
 * missing the ratings is a 400 rather than an empty map written over the file.
 */
export function stagedStateForServer(state: StagedLabelState): WireSourceLabels {
  return {
    mode:            state.mode,
    labels:          labelsRecordForServer(state.labels),
    reliabilityMode: state.reliabilityMode,
    reliability:     labelsRecordForServer(state.reliability),
  };
}

/** The whole record, including paths no longer on disk: those are still somebody's decisions. */
export function stagedStateFromServer(state: WireSourceLabels): StagedLabelState {
  return {
    mode:            state.mode === 'whitelist' ? 'whitelist' : 'blacklist',
    labels:          labelsMapFromServerRecord(state.labels),
    reliabilityMode: state.reliabilityMode === RELIABILITY_MODE_OPT_IN ? RELIABILITY_MODE_OPT_IN : RELIABILITY_MODE_OPT_OUT,
    reliability:     labelsMapFromServerRecord(state.reliability),
  };
}

// What is pending

/** Walks both directions: a dropped entry is a change, and sizes alone miss one added plus one removed. */
export function changedEntryCount<Value>(stagedEntries: ReadonlyMap<string, Value>, committedEntries: ReadonlyMap<string, Value>): number {
  let changedCount = 0;
  for (const [relativePath, stagedValue] of stagedEntries) {
    if (committedEntries.get(relativePath) !== stagedValue) changedCount += 1;
  }
  for (const relativePath of committedEntries.keys()) {
    if (!stagedEntries.has(relativePath)) changedCount += 1;
  }
  return changedCount;
}

export function stagedStateDiffers(staged: StagedLabelState, committed: StagedLabelState): boolean {
  if (staged === committed) return false;
  if (staged.mode !== committed.mode || staged.reliabilityMode !== committed.reliabilityMode) return true;
  return changedEntryCount(staged.labels, committed.labels) > 0 || changedEntryCount(staged.reliability, committed.reliability) > 0;
}

/**
 * Counted by axis and said in both view modes, since one Commit writes both halves. A mode flip is an
 * item of its own.
 */
export function describeStagedChangeCounts(staged: StagedLabelState, committed: StagedLabelState): string {
  const descriptions: string[] = [];
  if (staged.mode !== committed.mode) descriptions.push(`default set to ${staged.mode}`);
  const changedLabelCount = changedEntryCount(staged.labels, committed.labels);
  if (changedLabelCount) descriptions.push(`${changedLabelCount} ${changedLabelCount === 1 ? 'label' : 'labels'} changed`);
  if (staged.reliabilityMode !== committed.reliabilityMode) descriptions.push(`ratings set to ${staged.reliabilityMode}`);
  const changedRatingCount = changedEntryCount(staged.reliability, committed.reliability);
  if (changedRatingCount) descriptions.push(`${changedRatingCount} ${changedRatingCount === 1 ? 'rating' : 'ratings'} changed`);
  return descriptions.join(', ');
}

export function stagedChangePaths(staged: StagedLabelState, committed: StagedLabelState): Set<string> {
  const changedPaths = new Set<string>();
  for (const [stagedEntries, committedEntries] of [[staged.labels, committed.labels], [staged.reliability, committed.reliability]] as const) {
    for (const [relativePath, stagedValue] of stagedEntries) if (committedEntries.get(relativePath) !== stagedValue) changedPaths.add(relativePath);
    for (const relativePath of committedEntries.keys()) if (!stagedEntries.has(relativePath)) changedPaths.add(relativePath);
  }
  return changedPaths;
}

/**
 * The new disk state with every edited path set as the person left it. An edit that agrees with the
 * new disk simply stops being a change.
 */
function rebasedEntries<Value>(
  stagedEntries: ReadonlyMap<string, Value>,
  editedFromEntries: ReadonlyMap<string, Value>,
  rebaseOntoEntries: ReadonlyMap<string, Value>,
): Map<string, Value> {
  const rebased = new Map(rebaseOntoEntries);
  for (const [relativePath, stagedValue] of stagedEntries) {
    if (editedFromEntries.get(relativePath) !== stagedValue) rebased.set(relativePath, stagedValue);
  }
  for (const relativePath of editedFromEntries.keys()) {
    if (!stagedEntries.has(relativePath)) rebased.delete(relativePath);
  }
  return rebased;
}

/**
 * Moves the staged edits onto a newer disk state: untouched paths come from disk, and where both sides
 * changed a path the person's edit wins. Keyed by path, so it cannot follow a rename.
 */
export function rebaseStagedEdits(staged: StagedLabelState, editedFrom: StagedLabelState, rebaseOnto: StagedLabelState): StagedLabelState {
  return {
    mode:            staged.mode === editedFrom.mode ? rebaseOnto.mode : staged.mode,
    labels:          rebasedEntries(staged.labels, editedFrom.labels, rebaseOnto.labels),
    reliabilityMode: staged.reliabilityMode === editedFrom.reliabilityMode ? rebaseOnto.reliabilityMode : staged.reliabilityMode,
    reliability:     rebasedEntries(staged.reliability, editedFrom.reliability, rebaseOnto.reliability),
  };
}

function echoedEntriesMatch<Value>(echoedEntries: ReadonlyMap<string, Value>, stagedEntries: ReadonlyMap<string, Value>): boolean {
  if (echoedEntries.size !== stagedEntries.size) return false;
  for (const [relativePath, stagedValue] of stagedEntries) {
    if (echoedEntries.get(relativePath) !== stagedValue) return false;
  }
  return true;
}

/**
 * Compares through the same converter as the rest of the page — indexing the parsed JSON would find an
 * inherited function for a folder named `constructor` — and compares the labels version too.
 */
export function previewDescribesStagedState(preview: LabelPreviewResponse, staged: StagedLabelState, labelsVersion: string | null): boolean {
  if (preview.previewedLabelsVersion !== labelsVersion) return false;
  const echoed = preview.previewedState;
  if (echoed.mode !== staged.mode || echoed.reliabilityMode !== staged.reliabilityMode) return false;
  return echoedEntriesMatch(labelsMapFromServerRecord(echoed.labels), staged.labels) &&
    echoedEntriesMatch(labelsMapFromServerRecord(echoed.reliability), staged.reliability);
}

// Whether anything is staged, for the parts of the page outside the Labels tab

let labelStagingIsDirty = false;
let stagedLabelsAbandoned = false;
const dirtyListeners = new Set<() => void>();

function publishLabelStagingIsDirty(isDirty: boolean): void {
  if (labelStagingIsDirty === isDirty) return;
  labelStagingIsDirty = isDirty;
  for (const listener of dirtyListeners) listener();
}

function subscribeToLabelStagingIsDirty(listener: () => void): () => void {
  dirtyListeners.add(listener);
  return () => {
    dirtyListeners.delete(listener);
  };
}

/** For the Stop server confirmation. */
export function useLabelStagingIsDirty(): boolean {
  return useSyncExternalStore(subscribeToLabelStagingIsDirty, () => labelStagingIsDirty);
}

/** The server has stopped, so closing the tab loses nothing unwarned. */
export function abandonStagedLabels(): void {
  stagedLabelsAbandoned = true;
}

// The hook

export type LabelNotificationTone = 'ok' | 'bad' | 'plain';

export interface CommitRefusal {
  status:   number;
  headline: string;
  sentence: string;
  followUp: string | null;
}

function refusalSentenceOf(error: ApiError): string {
  const { body } = error;
  if (typeof body === 'object' && body !== null && typeof (body as Partial<ApiErrorResponse>).error === 'string') return (body as ApiErrorResponse).error;
  return error.message;
}

/**
 * Read off `labelsChangedOnDisk`, never the sentence. The other 412 (a stale preview) is answered by
 * previewing again; this one by re-reading the labels first.
 */
export function isLabelsChangedOnDiskRefusal(error: ApiError): boolean {
  const { body } = error;
  return error.status === 412 && typeof body === 'object' && body !== null && (body as Partial<LabelsChangedOnDiskRefusal>).labelsChangedOnDisk === true;
}

const PREVIEW_AGAIN_FOLLOW_UP = 'A fresh preview has been asked for — read what it reports in the line below, then commit again.';

/** A commit the server did not answer at all says the outcome is unknown rather than guessing. */
export function commitRefusalFrom(error: ApiError): CommitRefusal {
  const sentence = refusalSentenceOf(error);
  if (isLabelsChangedOnDiskRefusal(error)) {
    return {
      status:   412,
      headline: 'Nothing was committed: the labels changed on disk since this tab loaded them.',
      sentence,
      followUp: 'The labels have been read again and what you staged re-applied to them. The line below counts every change against what is on disk now — ' +
        'commit again once it reads right.',
    };
  }
  switch (error.status) {
    case 412:
      return {
        status: 412, headline: 'The server refused the commit: it was previewed against a different state.', sentence, followUp: PREVIEW_AGAIN_FOLLOW_UP
      };
    case 428:
      return {
        status: 428, headline: 'The server refused a commit that named no preview or no labels version.', sentence, followUp: PREVIEW_AGAIN_FOLLOW_UP
      };
    case 409:
      return {
        status: 409, headline: 'Nothing was committed: another operation holds the corpus.', sentence, followUp: 'Your staged changes are kept; commit again once it has finished.'
      };
    case 400:
      return {
        status: 400, headline: 'The server could not accept the staged state.', sentence, followUp: null
      };
    case 503:
      return {
        status: 503, headline: 'Nothing was committed: the corpus could not be reached.', sentence, followUp: null
      };
    case 0:
      return {
        status:   0,
        headline: 'The server did not answer the commit.',
        sentence,
        followUp: 'Whether the labels were saved is not known. Reload the page to see what is on disk before committing again.',
      };
    default:
      return {
        status: error.status, headline: 'The commit failed.', sentence, followUp: null
      };
  }
}

export interface StagedLabelsOptions {
  /** A toast; the pending bar carries the standing explanation. */
  notify(message: string, tone: LabelNotificationTone): void;
  /** The labels are on disk, whether or not the rebuild that followed succeeded. */
  onCommitted(response: LabelCommitResponse): void;
  /** The caller re-reads the state and hands it to `adoptServerState`, which rebases what is staged. */
  onLabelsChangedOnDisk(): void;
}

/**
 * `deferred`: a commit in flight will set the disk state itself. `inconsistent`: the route had just
 * refused this very version as stale, so the person is offered a retry rather than a loop.
 * `editedPaths` counts edits made before the rebase, including clears the rebase could not carry.
 */
export type ServerStateAdoption =
  | {
    kind:               'adopted' | 'rebased';
    staged:             StagedLabelState;
    committed:          StagedLabelState;
    labelsMoved:        boolean;
    stagedStillDiffers: boolean;
    editedPaths:        ReadonlySet<string>;
  }
  | { kind: 'deferred' }
  | { kind: 'inconsistent' };

export interface StagedLabelsHandle {
  /** What is on disk, as far as this page knows. */
  committed:                   StagedLabelState;
  staged:                      StagedLabelState;
  isDirty:                     boolean;
  /** Null while waiting, or when asked and refused. */
  preview:                     LabelPreviewResponse | null;
  previewFailure:              string | null;
  destructiveCommitArmed:      boolean;
  commitRunning:               boolean;
  commitStartedAtMilliseconds: number;
  commitRefusal:               CommitRefusal | null;
  setLabel(relativePath: string, label: WireSourceLabel | null): void;
  setMode(mode: WireLabelMode): void;
  /** Null drops the exact entry so the node inherits again; other values are rounded to one decimal. */
  setReliability(relativePath: string, reliability: number | null): void;
  setReliabilityMode(reliabilityMode: WireReliabilityMode): void;
  discard(): void;
  retryPreview(): void;
  commit(): Promise<void>;
  /** Makes the server's answer the disk state and rebases any staged edits onto it. */
  adoptServerState(state: LabelStateResponse): ServerStateAdoption;
}

export function useStagedLabels(options: StagedLabelsOptions): StagedLabelsHandle {
  const [committed, setCommitted] = useState<StagedLabelState>(EMPTY_STAGED_LABEL_STATE);
  const [staged, setStaged] = useState<StagedLabelState>(EMPTY_STAGED_LABEL_STATE);
  // Set only together with `committed`, so every request's version names the state edits are measured against.
  const [labelsVersion, setLabelsVersion] = useState<string | null>(null);
  const [preview, setPreview] = useState<LabelPreviewResponse | null>(null);
  const [previewFailure, setPreviewFailure] = useState<string | null>(null);
  const [previewRequestSerial, setPreviewRequestSerial] = useState(0);
  const [destructiveCommitArmed, setDestructiveCommitArmed] = useState(false);
  const [commitRunning, setCommitRunning] = useState(false);
  const [commitStartedAtMilliseconds, setCommitStartedAtMilliseconds] = useState(0);
  const [commitRefusal, setCommitRefusal] = useState<CommitRefusal | null>(null);

  // Read at the moment the callbacks run, rather than at the render that made them.
  const latest = useRef({
    staged, committed, labelsVersion, preview, destructiveCommitArmed
  });
  latest.current = {
    staged, committed, labelsVersion, preview, destructiveCommitArmed
  };
  const optionsReference = useRef(options);
  optionsReference.current = options;
  const previewGeneration = useRef(0);
  const commitInFlight = useRef(false);
  const labelsVersionRefusedAsStale = useRef<string | null>(null);

  const isDirty = stagedStateDiffers(staged, committed);

  useEffect(() => {
    publishLabelStagingIsDirty(isDirty);
  }, [isDirty]);
  useEffect(() => () => publishLabelStagingIsDirty(false), []);

  useEffect(() => {
    if (!isDirty) return undefined;
    const warnAboutUncommittedChanges = (unloadEvent: BeforeUnloadEvent): void => {
      if (stagedLabelsAbandoned) return;
      unloadEvent.preventDefault();
      // Still what arms the prompt in older engines.
      unloadEvent.returnValue = '';
    };
    window.addEventListener('beforeunload', warnAboutUncommittedChanges);
    return () => window.removeEventListener('beforeunload', warnAboutUncommittedChanges);
  }, [isDirty]);

  useEffect(() => {
    previewGeneration.current += 1;
    const generation = previewGeneration.current;
    if (!stagedStateDiffers(staged, committed) || labelsVersion === null) {
      setPreview(null);
      setPreviewFailure(null);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setPreviewFailure(null);
      previewLabels({ ...stagedStateForServer(staged), labelsVersion }).then(
        (answer) => {
          // Superseded: a newer request is on its way.
          if (generation !== previewGeneration.current || !previewDescribesStagedState(answer, latest.current.staged, latest.current.labelsVersion)) return;
          setPreview(answer);
        },
        (failure: unknown) => {
          if (generation !== previewGeneration.current) return;
          const apiError = toApiError(failure);
          // Re-reading rebases the staging, which asks for a fresh preview by itself.
          if (isLabelsChangedOnDiskRefusal(apiError)) {
            labelsVersionRefusedAsStale.current = labelsVersion;
            optionsReference.current.onLabelsChangedOnDisk();
            return;
          }
          const { message } = apiError;
          // Kept in the pending bar too: a toast expires, and a Commit button that will not enable does not.
          setPreviewFailure(message);
          optionsReference.current.notify(`Could not preview the change: ${message}`, 'bad');
        },
      );
    }, PREVIEW_DEBOUNCE_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [staged, committed, labelsVersion, previewRequestSerial]);

  // Any edit invalidates a confirmation already given and any preview held or asked for.
  const invalidatePreview = useCallback(() => {
    setPreview(null);
    setPreviewFailure(null);
    setDestructiveCommitArmed(false);
    setCommitRefusal(null);
  }, []);

  const setLabel = useCallback((relativePath: string, label: WireSourceLabel | null) => {
    setStaged((current) => {
      const labels = new Map(current.labels);
      if (label === null) labels.delete(relativePath);
      else labels.set(relativePath, label);
      return { ...current, labels };
    });
    invalidatePreview();
  }, [invalidatePreview]);

  const setMode = useCallback((mode: WireLabelMode) => {
    if (latest.current.staged.mode === mode) return;
    setStaged((current) => ({ ...current, mode }));
    invalidatePreview();
  }, [invalidatePreview]);

  const setReliability = useCallback((relativePath: string, reliability: number | null) => {
    setStaged((current) => {
      const ratings = new Map(current.reliability);
      if (reliability === null) ratings.delete(relativePath);
      else ratings.set(relativePath, roundedReliabilityValue(reliability));
      return { ...current, reliability: ratings };
    });
    invalidatePreview();
  }, [invalidatePreview]);

  const setReliabilityMode = useCallback((reliabilityMode: WireReliabilityMode) => {
    if (latest.current.staged.reliabilityMode === reliabilityMode) return;
    setStaged((current) => ({ ...current, reliabilityMode }));
    invalidatePreview();
  }, [invalidatePreview]);

  const discard = useCallback(() => {
    setStaged(latest.current.committed);
    invalidatePreview();
  }, [invalidatePreview]);

  const retryPreview = useCallback(() => {
    setPreviewFailure(null);
    setPreviewRequestSerial((serial) => serial + 1);
  }, []);

  const commit = useCallback(async () => {
    const { preview: currentPreview, destructiveCommitArmed: armed, staged: committing } = latest.current;
    // Restated here so a keyboard activation or programmatic click gets no further than the disabled button.
    if (commitInFlight.current || !currentPreview) return;
    const willDeleteSomething = currentPreview.removedCards.length > 0 || currentPreview.removedExtractions.length > 0;
    // Deleting a card destroys hand-written work, so a destructive commit takes a second, counted click.
    if (willDeleteSomething && !armed) {
      setDestructiveCommitArmed(true);
      return;
    }
    commitInFlight.current = true;
    setDestructiveCommitArmed(false);
    // No older preview may rewrite the summary the person just confirmed.
    previewGeneration.current += 1;
    setCommitRunning(true);
    setCommitStartedAtMilliseconds(Date.now());
    setCommitRefusal(null);
    const releaseWatch = watchOperation();
    try {
      // The tree stays editable during the commit, so edits made meanwhile were never sent and must not be
      // recorded as saved.
      const response = await commitLabels({
        ...stagedStateForServer(committing),
        labelsVersion:      currentPreview.previewedLabelsVersion,
        previewFingerprint: currentPreview.stateFingerprint,
      });
      // On disk whether or not the rebuild succeeded. Adopt the file as the server read it back, not the
      // state sent, and rebase anything edited meanwhile onto it.
      const savedState = stagedStateFromServer(response.savedState);
      setLabelsVersion(response.labelsVersion);
      setCommitted(savedState);
      setStaged((current) => {
        const rebased = rebaseStagedEdits(current, committing, savedState);
        return stagedStateDiffers(rebased, savedState) ? rebased : savedState;
      });
      setPreview(null);
      optionsReference.current.onCommitted(response);
    } catch (failure) {
      const apiError = toApiError(failure);
      const refusal = commitRefusalFrom(apiError);
      setCommitRefusal(refusal);
      setPreview(null);
      if (isLabelsChangedOnDiskRefusal(apiError)) {
        // This page re-reads itself, so the toast says what happened rather than what to do.
        optionsReference.current.notify(refusal.headline, 'bad');
        labelsVersionRefusedAsStale.current = currentPreview.previewedLabelsVersion;
        optionsReference.current.onLabelsChangedOnDisk();
      } else {
        optionsReference.current.notify(`Commit failed: ${refusal.sentence}`, 'bad');
      }
    } finally {
      commitInFlight.current = false;
      setCommitRunning(false);
      releaseWatch();
      void refreshOperationState();
      setPreviewRequestSerial((serial) => serial + 1);
    }
  }, []);

  const adoptServerState = useCallback((state: LabelStateResponse): ServerStateAdoption => {
    // Adopting a read now would take the file from before the commit's save; the tab reads again afterwards.
    if (commitInFlight.current) return { kind: 'deferred' };
    const refusedVersion = labelsVersionRefusedAsStale.current;
    labelsVersionRefusedAsStale.current = null;
    if (refusedVersion !== null && state.labelsVersion === refusedVersion) {
      // Asking again automatically could loop at network speed, so the person gets a Retry instead.
      setPreviewFailure('The server said the labels changed on disk, but reading them again found them as they were. Retry the preview; if this repeats, reload the page.');
      return { kind: 'inconsistent' };
    }
    // `latest` includes any edit made while the request was in the air.
    const { staged: stagedNow, committed: committedNow, labelsVersion: versionNow } = latest.current;
    const fromServer = stagedStateFromServer(state);
    const wasDirty = stagedStateDiffers(stagedNow, committedNow);
    const editedPaths = wasDirty ? stagedChangePaths(stagedNow, committedNow) : new Set<string>();
    const rebased = wasDirty ? rebaseStagedEdits(stagedNow, committedNow, fromServer) : fromServer;
    // The server's own object when nothing is left staged, so the load-time consistency check recognises it.
    const stagedAfter = stagedStateDiffers(rebased, fromServer) ? rebased : fromServer;
    previewGeneration.current += 1;
    setLabelsVersion(state.labelsVersion);
    setCommitted(fromServer);
    setStaged(stagedAfter);
    setPreview(null);
    setPreviewFailure(null);
    setDestructiveCommitArmed(false);
    // A commit refusal that caused this re-read stays on screen until the next edit or commit.
    if (refusedVersion === null) setCommitRefusal(null);
    return {
      kind:               wasDirty ? 'rebased' : 'adopted',
      staged:             stagedAfter,
      committed:          fromServer,
      labelsMoved:        versionNow !== null && versionNow !== state.labelsVersion,
      stagedStillDiffers: stagedAfter !== fromServer,
      editedPaths,
    };
  }, []);

  return {
    committed,
    staged,
    isDirty,
    preview,
    previewFailure,
    destructiveCommitArmed,
    commitRunning,
    commitStartedAtMilliseconds,
    commitRefusal,
    setLabel,
    setMode,
    setReliability,
    setReliabilityMode,
    discard,
    retryPreview,
    commit,
    adoptServerState,
  };
}
