/**
 * The one mutating operation `vkb open` is running, or ran last.
 *
 * At most one runs at a time, corpus-wide, and a second is refused rather than queued: overlapping
 * runs corrupt each other, and a queued one would apply a decision made about a state that no longer
 * exists. Actions that change the corpus without being operations take the same lock through `hold`.
 * A sequence number per start lets a late report from a superseded run be dropped.
 *
 * While a run stands, `console.log` and `console.error` are patched so the page can show what the
 * operation printed. That is safe only because runs are serialised; the server writes its own failures
 * through `writeToTerminal`, past the patch, since they may quote a path.
 *
 * `start` holds the request until the first stage, settlement or the grace period, so a refusal made
 * before any work becomes the route's own status rather than a log line.
 */
import { format } from 'util';

import {
  OPERATION_LOG_LINE_LIMIT,
  OperationRefusal,
  type OperationCompletion,
  type OperationName,
  type OperationOutcome,
  type OperationProgress,
  type OperationProgressReporter,
  type OperationStartedResponse,
  type OperationState
} from '../Contracts';

/** Long enough to cover every refusal made at an operation's door, short enough never to keep a person waiting. */
export const OPERATION_START_GRACE_MILLISECONDS = 250;

export type CorpusHolder =
  | { kind: 'operation'; operationName: OperationName }
  | { kind: 'action'; action: string }
  | { kind: 'stopping' };

export function describeCorpusHolder(holder: CorpusHolder): string {
  if (holder.kind === 'operation') return holder.operationName;
  if (holder.kind === 'action') return holder.action;
  return 'stopping the server';
}

/** `runningOperationName` is set only for an operation, the one holder the page can poll and wait out. */
export class OperationBusyRefusal extends OperationRefusal {
  readonly holder:               CorpusHolder;
  readonly runningOperationName: OperationName | null;

  constructor(message: string, holder: CorpusHolder) {
    super(409, message);
    this.name = 'OperationBusyRefusal';
    this.holder = holder;
    this.runningOperationName = holder.kind === 'operation' ? holder.operationName : null;
  }
}

/** One admitted run; `finish` is honoured exactly once. */
export interface OperationRun {
  readonly name:     OperationName;
  readonly sequence: number;
  reportProgress:    OperationProgressReporter;
  /** Restores the console and records the outcome. A second or late call is ignored. */
  finish(outcome: OperationOutcome): void;
}

export type OperationAdmission =
  | { admitted: true; run: OperationRun }
  | { admitted: false; holder: CorpusHolder };

export interface OperationRegistry {
  /** A copy, so a caller cannot edit the registry through it. */
  state(): OperationState;
  runningOperationName(): OperationName | null;
  /** Admit one run by hand, for the label commit, which ends its own run; the caller must `finish` on every path. */
  begin(name: OperationName): OperationAdmission;
  /** Throws `OperationBusyRefusal` when busy, and the operation's own refusal when it refused before starting. */
  start(name: OperationName, work: (reportProgress: OperationProgressReporter) => Promise<OperationCompletion>): Promise<OperationStartedResponse>;
  /**
   * Holds the corpus-wide lock for `work`'s whole duration. Not an operation: nothing is logged, the
   * console is not patched, and `GET /api/operation` does not show it.
   */
  hold<Result>(action: string, work: () => Promise<Result>): Promise<Result>;
  /** Refuses while anything holds the corpus; otherwise every later start, `begin` and `hold` is refused, irreversibly. */
  beginStopping(action: string): void;
  /** `console.error`, past the patch: reaches the terminal and never the page's log. */
  writeToTerminal(...values: unknown[]): void;
}

export interface OperationRegistryOptions {
  startGraceMilliseconds?: number;
  /** Applied to every log line and outcome before storing, so a quoted source path never reaches the page. */
  redactText?:             (text: string) => string;
}

function unexpectedFailureSentence(name: OperationName): string {
  return `The ${name} operation failed unexpectedly. See the terminal running \`vkb open\` for what went wrong.`;
}

function idleState(): OperationState {
  return {
    running:   false,
    name:      null,
    sequence:  0,
    stage:     null,
    completed: null,
    total:     null,
    log:       [],
    outcome:   null,
  };
}

export function createOperationRegistry(options: OperationRegistryOptions = {}): OperationRegistry {
  const startGraceMilliseconds = options.startGraceMilliseconds ?? OPERATION_START_GRACE_MILLISECONDS;
  const redactText = options.redactText ?? ((text: string): string => text);
  let current: OperationState = idleState();

  let consoleBeforePatch: { log: typeof console.log; error: typeof console.error } | null = null;

  function appendToLog(values: unknown[]): void {
    // Redacted before the split, so a path straddling two lines is still caught.
    const lines = redactText(format(...values)).split(/\r?\n/);
    current.log.push(...lines);
    if (current.log.length > OPERATION_LOG_LINE_LIMIT) current.log.splice(0, current.log.length - OPERATION_LOG_LINE_LIMIT);
  }

  function installConsoleCapture(): void {
    const originalLog = console.log;
    const originalError = console.error;
    consoleBeforePatch = { log: originalLog, error: originalError };
    console.log = (...values: unknown[]): void => {
      originalLog.apply(console, values);
      appendToLog(values);
    };
    console.error = (...values: unknown[]): void => {
      originalError.apply(console, values);
      appendToLog(values);
    };
  }

  function restoreConsole(): void {
    if (!consoleBeforePatch) return;
    console.log = consoleBeforePatch.log;
    console.error = consoleBeforePatch.error;
    consoleBeforePatch = null;
  }

  function isCurrentRun(sequence: number): boolean {
    return current.running && current.sequence === sequence;
  }

  /** Never set while an operation runs. */
  let heldByAction: string | null = null;
  /** Never cleared. */
  let stopping = false;

  function currentHolder(): CorpusHolder | null {
    if (stopping) return { kind: 'stopping' };
    if (current.running && current.name !== null) return { kind: 'operation', operationName: current.name };
    if (heldByAction !== null) return { kind: 'action', action: heldByAction };
    return null;
  }

  function holderIsBusy(holder: Exclude<CorpusHolder, { kind: 'stopping' }>): string {
    return holder.kind === 'operation' ? `${holder.operationName} is running` : `${holder.action} is in progress`;
  }

  function operationNotStartedRefusal(name: OperationName, holder: CorpusHolder): OperationBusyRefusal {
    if (holder.kind === 'stopping') return new OperationBusyRefusal(`The server is stopping, so ${name} was not started.`, holder);
    return new OperationBusyRefusal(`${holderIsBusy(holder)}, so ${name} was not started. Wait for it to finish, then start ${name} again.`, holder);
  }

  function actionRefusal(action: string, holder: CorpusHolder): OperationBusyRefusal {
    if (holder.kind === 'stopping') return new OperationBusyRefusal(`The server is stopping, so ${action} was refused and nothing was changed.`, holder);
    return new OperationBusyRefusal(`${holderIsBusy(holder)}, so ${action} was refused and nothing was changed. Wait for it to finish, then try again.`, holder);
  }

  function begin(name: OperationName): OperationAdmission {
    const holder = currentHolder();
    if (holder !== null) return { admitted: false, holder };
    const sequence = current.sequence + 1;
    current = {
      running:   true,
      name,
      sequence,
      stage:     null,
      completed: null,
      total:     null,
      log:       [],
      outcome:   null,
    };
    installConsoleCapture();
    return {
      admitted: true,
      run:      {
        name,
        sequence,
        reportProgress(progress: OperationProgress): void {
          if (!isCurrentRun(sequence)) return;
          current.stage = progress.stage;
          current.completed = progress.completed ?? null;
          current.total = progress.total ?? null;
        },
        finish(outcome: OperationOutcome): void {
          if (!isCurrentRun(sequence)) return;
          restoreConsole();
          const redactedOutcome: OperationOutcome = outcome.ok
            ? { ok: true, summary: redactText(outcome.summary) }
            : { ok: false, error: redactText(outcome.error) };
          current = {
            ...current, running: false, stage: null, completed: null, total: null, outcome: redactedOutcome
          };
        },
      },
    };
  }

  async function start(
    name: OperationName,
    work: (reportProgress: OperationProgressReporter) => Promise<OperationCompletion>,
  ): Promise<OperationStartedResponse> {
    const admission = begin(name);
    if (!admission.admitted) throw operationNotStartedRefusal(name, admission.holder);
    const { run } = admission;

    let signalStarted: () => void = () => {};
    const hasReportedAStage = new Promise<'started'>((resolve) => {
      signalStarted = () => resolve('started');
    });
    const reportProgress: OperationProgressReporter = (progress) => {
      run.reportProgress(progress);
      signalStarted();
    };

    // Never rejects; a refusal is also handed back so one made before starting can become the route's status.
    const settled = (async (): Promise<OperationRefusal | null> => {
      try {
        const completion = await work(reportProgress);
        run.finish({ ok: true, summary: completion.summary });
        return null;
      } catch (error) {
        if (error instanceof OperationRefusal) {
          run.finish({ ok: false, error: error.message });
          return error;
        }
        run.finish({ ok: false, error: unexpectedFailureSentence(name) });
        // The error may quote a path, so it must not reach the page's log.
        writeToTerminal(`vkb open: the ${name} operation failed:`, error);
        return null;
      }
    })();

    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const graceHasPassed = new Promise<'grace'>((resolve) => {
      graceTimer = setTimeout(() => resolve('grace'), startGraceMilliseconds);
    });
    try {
      const firstEvent = await Promise.race([settled.then((refusal) => ({ refusal })), hasReportedAStage, graceHasPassed]);
      if (typeof firstEvent === 'object' && firstEvent.refusal) throw firstEvent.refusal;
    } finally {
      if (graceTimer !== null) clearTimeout(graceTimer);
    }
    return { name, sequence: run.sequence };
  }

  async function hold<Result>(action: string, work: () => Promise<Result>): Promise<Result> {
    // Checked and claimed in one synchronous step, before any `await`: that is what makes the lock a lock.
    const holder = currentHolder();
    if (holder !== null) throw actionRefusal(action, holder);
    heldByAction = action;
    try {
      return await work();
    } finally {
      heldByAction = null;
    }
  }

  function beginStopping(action: string): void {
    const holder = currentHolder();
    if (holder !== null) throw actionRefusal(action, holder);
    stopping = true;
  }

  function writeToTerminal(...values: unknown[]): void {
    (consoleBeforePatch?.error ?? console.error).apply(console, values);
  }

  return {
    state:                () => ({ ...current, log: [...current.log], outcome: current.outcome ? { ...current.outcome } : null }),
    runningOperationName: () => (current.running ? current.name : null),
    begin,
    start,
    hold,
    beginStopping,
    writeToTerminal,
  };
}
