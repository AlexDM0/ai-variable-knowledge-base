/**
 * The Operations panel, always in the shell header: a status line for what the corpus is running, and
 * on demand Sync, Rebuild index, the log and Stop server. Opening it moves focus into it; Escape or
 * close hands focus back to the toggle. A 409 naming no running operation is the command's own
 * refusal and is shown here, beside its button.
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import type { OperationState, SyncMode }          from '../Contracts';
import { toApiError }                             from './Api';
import { ServerStoppedOverlay, StopServerButton } from './StopServer';
import {
  OPERATION_DESCRIPTIONS,
  OPERATION_TITLES,
  OPERATIONS_STATUS_ELEMENT_ID,
  useOperation
} from './UseOperation';

const SYNC_MODE_CHOICES: readonly { mode: SyncMode; title: string; description: string }[] = [
  {
    mode:        'full',
    title:       'Full sync',
    description: 'Mirror the sources, classify what changed, extract, scaffold cards and rebuild the search index.',
  },
  {
    mode:        'mirror-only',
    title:       'Mirror only',
    description: 'Copy the sources into the working copy and stop: nothing is extracted, carded or indexed — the step before labelling a new corpus.',
  },
  {
    mode:        'dry-run',
    title:       'Dry run',
    description: 'Write nothing; name the files the mirror would copy or remove.',
  },
];

/** Close enough to the end to count as there, so a new line keeps it there. */
const LOG_STICKS_WITHIN_PIXELS = 24;

function describeForScreenReader(state: OperationState | null): string {
  if (!state?.name) return '';
  if (state.running) return `${OPERATION_TITLES[state.name]}: ${state.stage ?? 'starting'}`;
  if (state.outcome) return `${OPERATION_TITLES[state.name]} ${state.outcome.ok ? 'finished' : 'failed'}`;
  return '';
}

function describeCounter(state: OperationState): string | null {
  if (state.completed === null || state.total === null) return null;
  return `${state.completed.toLocaleString()} of ${state.total.toLocaleString()}`;
}

export function OperationsPanel() {
  const operation = useOperation();
  const { state } = operation;
  const [open, setOpen] = useState(false);
  const [syncMode, setSyncMode] = useState<SyncMode>('full');
  const [acceptDeletions, setAcceptDeletions] = useState(false);
  const [syncFailure, setSyncFailure] = useState<string | null>(null);
  const [indexFailure, setIndexFailure] = useState<string | null>(null);
  const containerReference = useRef<HTMLDivElement>(null);
  const toggleReference = useRef<HTMLButtonElement>(null);
  const popoverReference = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const syncModeName = useId();

  // Before the browser paints it with focus still on the toggle.
  useLayoutEffect(() => {
    if (open) popoverReference.current?.focus({ preventScroll: true });
  }, [open]);

  function close(returnFocus: boolean): void {
    setOpen(false);
    if (returnFocus) toggleReference.current?.focus();
  }

  // A click inside a dialog the panel opened is in the panel's own subtree, so it does not count.
  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsidePointer = (pointerEvent: PointerEvent): void => {
      if (containerReference.current && pointerEvent.target instanceof Node && !containerReference.current.contains(pointerEvent.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer);
  }, [open]);

  const runningOperation = state?.running === true ? state.name : null;
  const busyReason = runningOperation ? `Waiting on ${OPERATION_DESCRIPTIONS[runningOperation]}.` : null;

  async function start(run: () => Promise<unknown>, setFailure: (message: string | null) => void): Promise<void> {
    setFailure(null);
    try {
      await run();
    } catch (failure) {
      const error = toApiError(failure);
      if (!(error.status === 409 && error.runningOperation)) setFailure(error.message);
    }
  }

  return (
    <div
      ref={containerReference}
      className="operations"
      onKeyDown={(keyEvent) => {
        if (keyEvent.key === 'Escape' && open) {
          keyEvent.preventDefault();
          close(true);
        }
      }}
    >
      <button
        ref={toggleReference}
        id={OPERATIONS_STATUS_ELEMENT_ID}
        type="button"
        className={`operations-toggle${state?.running ? ' running' : ''}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
      >
        <OperationStatusLine state={state} />
      </button>
      {/* Heard as it moves: the stage when it changes, and the ending. */}
      <span className="visually-hidden" role="status">
        {describeForScreenReader(state)}
      </span>
      {open ? (
        <div ref={popoverReference} id={panelId} className="operations-popover" role="region" aria-label="Operations" tabIndex={-1} data-focus-container="">
          <div className="operations-popover-head">
            <h2>Operations</h2>
            <button type="button" className="icon-button" aria-label="Close the Operations panel" onClick={() => close(true)}>×</button>
          </div>

          <section className="operations-section" aria-labelledby={`${panelId}-sync`}>
            <h3 id={`${panelId}-sync`}>Sync</h3>
            <fieldset className="operations-sync-modes">
              <legend className="visually-hidden">What the sync does</legend>
              {SYNC_MODE_CHOICES.map((choice) => (
                <label key={choice.mode} className="radio-choice">
                  <input type="radio" name={syncModeName} value={choice.mode} checked={syncMode === choice.mode} onChange={() => setSyncMode(choice.mode)} />
                  <span className="radio-choice-text">
                    <span className="radio-choice-title">{choice.title}</span>
                    <span className="field-hint">{choice.description}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <label className="checkbox operations-accept-deletions">
              <input type="checkbox" checked={acceptDeletions} onChange={(changeEvent) => setAcceptDeletions(changeEvent.target.checked)} />
              Accept deletions
            </label>
            <p className="field-hint">
              Records the deletions when a whole mount came out empty, which a sync otherwise refuses to do: a share that mounted without its contents looks exactly
              like one whose documents were removed.
            </p>
            <div className="operations-actions">
              <button
                type="button"
                className="button button-primary"
                disabled={runningOperation !== null}
                title={busyReason ?? undefined}
                onClick={() => {
                  void start(() => operation.startSync({ mode: syncMode, acceptDeletions }), setSyncFailure);
                }}
              >
                {SYNC_MODE_CHOICES.find((choice) => choice.mode === syncMode)?.title ?? 'Sync'}
              </button>
            </div>
            {syncFailure ? <p className="inline-error operations-failure" role="alert">{syncFailure}</p> : null}
          </section>

          <section className="operations-section" aria-labelledby={`${panelId}-index`}>
            <h3 id={`${panelId}-index`}>Rebuild index</h3>
            <p className="field-hint">
              Rebuild the search index, its dense store when the corpus uses one, and INDEX.md from the cards and extractions on disk. It reads no source.
            </p>
            <div className="operations-actions">
              <button
                type="button"
                className="button"
                disabled={runningOperation !== null}
                title={busyReason ?? undefined}
                onClick={() => {
                  void start(() => operation.startIndex(), setIndexFailure);
                }}
              >
                Rebuild index
              </button>
            </div>
            {indexFailure ? <p className="inline-error operations-failure" role="alert">{indexFailure}</p> : null}
          </section>

          <section className="operations-section" aria-labelledby={`${panelId}-current`}>
            <h3 id={`${panelId}-current`}>{state?.running ? 'Running now' : 'Last operation'}</h3>
            <OperationReport state={state} pollFailure={operation.pollError?.message ?? null} />
          </section>

          <div className="operations-foot">
            <StopServerButton />
          </div>
        </div>
      ) : null}
      <ServerStoppedOverlay />
    </div>
  );
}

function OperationStatusLine({ state }: { state: OperationState | null }) {
  if (state?.running && state.name) {
    const counter = describeCounter(state);
    return (
      <>
        <span className="spinner" aria-hidden="true" />
        <span className="operations-toggle-text">
          <strong>{OPERATION_TITLES[state.name]}</strong>
          {state.stage ? ` · ${state.stage}` : ''}
          {counter ? ` · ${counter}` : ''}
        </span>
        {state.completed !== null && state.total !== null ? (
          <progress className="meter operations-toggle-meter" max={Math.max(state.total, 1)} value={state.completed} aria-hidden="true" />
        ) : null}
      </>
    );
  }
  if (state?.outcome && state.name) {
    return (
      <>
        <span className={state.outcome.ok ? 'tone-ok' : 'tone-bad'} aria-hidden="true">{state.outcome.ok ? '✓' : '✗'}</span>
        <span className="operations-toggle-text">
          Operations · {OPERATION_TITLES[state.name]} {state.outcome.ok ? 'finished' : 'failed'}
        </span>
      </>
    );
  }
  return <span className="operations-toggle-text">Operations</span>;
}

function OperationReport({ state, pollFailure }: { state: OperationState | null; pollFailure: string | null }) {
  if (!state || state.name === null) {
    return (
      <>
        <p className="empty-state">Nothing has run since vkb open started.</p>
        {pollFailure ? <p className="inline-error">{pollFailure}</p> : null}
      </>
    );
  }
  const counter = describeCounter(state);
  return (
    <div className="operations-report">
      <p className="operations-report-title">
        {state.running ? <span className="spinner" aria-hidden="true" /> : null}
        <strong>{OPERATION_TITLES[state.name]}</strong>
        {state.running && state.stage ? <span className="operations-stage">{state.stage}</span> : null}
        {state.running && counter ? <span className="operations-counter">{counter}</span> : null}
      </p>
      {state.running && state.completed !== null && state.total !== null
        ? <progress className="meter" max={Math.max(state.total, 1)} value={state.completed} aria-label={state.stage ?? OPERATION_TITLES[state.name]} />
        : null}
      {state.outcome ? (
        <p className={`operations-outcome ${state.outcome.ok ? 'tone-ok' : 'tone-bad'}`}>
          {state.outcome.ok ? `✓ ${state.outcome.summary}` : `✗ ${state.outcome.error}`}
        </p>
      ) : null}
      {pollFailure ? <p className="inline-error">{pollFailure}</p> : null}
      <OperationLog lines={state.log} />
    </div>
  );
}

/**
 * Kept scrolled to the end unless the person has scrolled up to read. Focusable, so it can be read
 * without a mouse.
 */
function OperationLog({ lines }: { lines: readonly string[] }) {
  const logReference = useRef<HTMLPreElement>(null);
  const sticksToEnd = useRef(true);
  useLayoutEffect(() => {
    const log = logReference.current;
    if (log && sticksToEnd.current) log.scrollTop = log.scrollHeight;
  }, [lines]);
  if (!lines.length) return <p className="field-hint">It has printed nothing yet.</p>;
  return (
    <pre
      ref={logReference}
      className="operation-log"
      tabIndex={0}
      role="log"
      aria-live="off"
      aria-label="What the operation printed"
      onScroll={(scrollEvent) => {
        const log = scrollEvent.currentTarget;
        sticksToEnd.current = log.scrollHeight - log.scrollTop - log.clientHeight <= LOG_STICKS_WITHIN_PIXELS;
      }}
    >
      {lines.join('\n')}
    </pre>
  );
}
