import {
  afterEach,
  describe,
  expect,
  test
} from 'bun:test';
import {
  OPERATION_LOG_LINE_LIMIT,
  OperationRefusal,
  type OperationCompletion,
  type OperationProgressReporter
} from '../Contracts';
import { createOperationRegistry, OperationBusyRefusal, type OperationRegistry } from './OperationRegistry';

function deferredWork(): {
  work:       (reportProgress: OperationProgressReporter) => Promise<OperationCompletion>;
  reporter:   () => OperationProgressReporter;
  complete:   (summary: string) => void;
  fail:       (error: unknown) => void;
  hasStarted: Promise<void>;
} {
  let resolveWork: (completion: OperationCompletion) => void = () => {};
  let rejectWork: (error: unknown) => void = () => {};
  let capturedReporter: OperationProgressReporter | null = null;
  let signalStarted: () => void = () => {};
  const hasStarted = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  return {
    work: (reportProgress) => {
      capturedReporter = reportProgress;
      reportProgress({ stage: 'Starting', completed: null, total: null });
      signalStarted();
      return new Promise<OperationCompletion>((resolve, reject) => {
        resolveWork = resolve;
        rejectWork = reject;
      });
    },
    reporter: () => {
      if (!capturedReporter) throw new Error('The work has not been started, so it has no reporter yet.');
      return capturedReporter;
    },
    complete: (summary) => resolveWork({ summary }),
    fail:     (error) => rejectWork(error),
    hasStarted,
  };
}

/** A finished run records its outcome a tick after the work settles. */
async function settle(): Promise<void> {
  await Bun.sleep(5);
}

const consoleAsTheSuiteFoundIt = { log: console.log, error: console.error };

afterEach(() => {
  console.log = consoleAsTheSuiteFoundIt.log;
  console.error = consoleAsTheSuiteFoundIt.error;
});

async function withRecordedConsole(body: (terminal: { logged: string[]; errored: unknown[][] }) => Promise<void>): Promise<void> {
  const terminal = { logged: [] as string[], errored: [] as unknown[][] };
  console.log = (...values: unknown[]) => {
    terminal.logged.push(values.map(String).join(' '));
  };
  console.error = (...values: unknown[]) => {
    terminal.errored.push(values);
  };
  try {
    await body(terminal);
  } finally {
    console.log = consoleAsTheSuiteFoundIt.log;
    console.error = consoleAsTheSuiteFoundIt.error;
  }
}

describe('one operation at a time', () => {
  let registry: OperationRegistry;

  test('an idle registry says so', () => {
    registry = createOperationRegistry();
    expect(registry.state()).toEqual({
      running: false, name: null, sequence: 0, stage: null, completed: null, total: null, log: [], outcome: null,
    });
    expect(registry.runningOperationName()).toBeNull();
  });

  test('a second start while one is running is refused with a 409 naming the one running', async () => {
    registry = createOperationRegistry();
    const sync = deferredWork();
    expect(await registry.start('sync', sync.work)).toEqual({ name: 'sync', sequence: 1 });

    const concurrentStarts = await Promise.allSettled([
      registry.start('index', deferredWork().work),
      registry.start('extract-all', deferredWork().work),
    ]);
    for (const concurrentStart of concurrentStarts) {
      expect(concurrentStart.status).toBe('rejected');
      const refusal = (concurrentStart as PromiseRejectedResult).reason as OperationBusyRefusal;
      expect(refusal).toBeInstanceOf(OperationBusyRefusal);
      expect(refusal).toBeInstanceOf(OperationRefusal);
      expect(refusal.status).toBe(409);
      expect(refusal.runningOperationName).toBe('sync');
      expect(refusal.message).toContain('sync is running');
    }
    expect(registry.state()).toMatchObject({
      running: true, name: 'sync', sequence: 1, stage: 'Starting' 
    });

    // The label commit's synchronous admission is refused by the same rule.
    expect(registry.begin('label-commit')).toEqual({ admitted: false, holder: { kind: 'operation', operationName: 'sync' } });

    sync.complete('Sync finished.');
    await settle();
    expect(registry.state()).toMatchObject({ running: false, name: 'sync', outcome: { ok: true, summary: 'Sync finished.' } });
    expect(await registry.start('index', deferredWork().work)).toEqual({ name: 'index', sequence: 2 });
  });

  test('an action that is not an operation is refused while one runs, naming it, and never begins', async () => {
    registry = createOperationRegistry();
    const sync = deferredWork();
    await registry.start('sync', sync.work);
    let actionRan = false;
    const refusal = await registry.hold('setting the review checkpoint', async () => {
      actionRan = true;
    }).catch((error: unknown) => error) as OperationBusyRefusal;
    expect(refusal).toBeInstanceOf(OperationBusyRefusal);
    expect(refusal.message).toContain('sync is running, so setting the review checkpoint was refused');
    expect(refusal.runningOperationName).toBe('sync');
    expect(actionRan).toBe(false);
    sync.complete('done');
    await settle();
    expect(await registry.hold('setting the review checkpoint', async () => 'set')).toBe('set');
  });

  test('an action holds the corpus for its whole duration: every start, begin, hold and shutdown meanwhile is refused', async () => {
    registry = createOperationRegistry();
    let releaseAction: () => void = () => {};
    const actionMayFinish = new Promise<void>((resolve) => {
      releaseAction = resolve;
    });
    const heldAction = registry.hold('adding a source', async () => {
      await actionMayFinish;
      return 'added';
    });

    const refusedStart = await registry.start('sync', deferredWork().work).catch((error: unknown) => error) as OperationBusyRefusal;
    expect(refusedStart).toBeInstanceOf(OperationBusyRefusal);
    expect(refusedStart.status).toBe(409);
    expect(refusedStart.message).toBe('adding a source is in progress, so sync was not started. Wait for it to finish, then start sync again.');
    expect(refusedStart.runningOperationName).toBeNull();
    expect(registry.begin('label-commit')).toEqual({ admitted: false, holder: { kind: 'action', action: 'adding a source' } });
    const refusedHold = await registry.hold('setting a config key', async () => 'set').catch((error: unknown) => error) as OperationBusyRefusal;
    expect(refusedHold.message).toBe('adding a source is in progress, so setting a config key was refused and nothing was changed. Wait for it to finish, then try again.');
    expect(() => registry.beginStopping('stopping the server')).toThrow('adding a source is in progress, so stopping the server was refused');
    expect(registry.state()).toEqual({
      running: false, name: null, sequence: 0, stage: null, completed: null, total: null, log: [], outcome: null,
    });

    releaseAction();
    expect(await heldAction).toBe('added');
    expect(await registry.start('index', deferredWork().work)).toEqual({ name: 'index', sequence: 1 });
  });

  test('a hold whose action fails releases the corpus all the same', async () => {
    registry = createOperationRegistry();
    await expect(registry.hold('setting a config key', async () => {
      throw new Error('Example failure while setting a key');
    })).rejects.toThrow('Example failure while setting a key');
    expect(await registry.start('sync', deferredWork().work)).toEqual({ name: 'sync', sequence: 1 });
  });

  test('an accepted shutdown refuses every later start, begin and hold, and is itself refused while anything holds the corpus', async () => {
    registry = createOperationRegistry();
    const sync = deferredWork();
    await registry.start('sync', sync.work);
    expect(() => registry.beginStopping('stopping the server')).toThrow('sync is running, so stopping the server was refused');
    sync.complete('done');
    await settle();

    registry.beginStopping('stopping the server');
    const refusedStart = await registry.start('index', deferredWork().work).catch((error: unknown) => error) as OperationBusyRefusal;
    expect(refusedStart).toBeInstanceOf(OperationBusyRefusal);
    expect(refusedStart.message).toBe('The server is stopping, so index was not started.');
    expect(refusedStart.runningOperationName).toBeNull();
    expect(registry.begin('label-commit')).toEqual({ admitted: false, holder: { kind: 'stopping' } });
    let actionRan = false;
    await expect(registry.hold('adding a source', async () => {
      actionRan = true;
    })).rejects.toThrow('The server is stopping, so adding a source was refused and nothing was changed.');
    expect(actionRan).toBe(false);
  });
});

describe('progress and the sequence', () => {
  test('the state carries the stage and the count a run reported, and clears them when it ends', async () => {
    const registry = createOperationRegistry();
    const rebuild = deferredWork();
    await registry.start('index', rebuild.work);
    rebuild.reporter()({ stage: 'Embedding new chunks', completed: 3, total: 12 });
    expect(registry.state()).toMatchObject({
      running: true, name: 'index', stage: 'Embedding new chunks', completed: 3, total: 12, outcome: null,
    });
    rebuild.complete('Search index rebuilt.');
    await settle();
    expect(registry.state()).toMatchObject({
      running: false, name: 'index', stage: null, completed: null, total: null, outcome: { ok: true, summary: 'Search index rebuilt.' },
    });
  });

  test('a late report or a second finish from a superseded run is dropped', async () => {
    const registry = createOperationRegistry();
    const first = registry.begin('label-commit');
    if (!first.admitted) throw new Error('An idle registry refused an admission.');
    first.run.finish({ ok: true, summary: 'Labels committed.' });

    const second = registry.begin('label-commit');
    if (!second.admitted) throw new Error('A registry whose only run had finished refused an admission.');
    expect(second.run.sequence).toBe(first.run.sequence + 1);
    second.run.reportProgress({ stage: 'Rebuilding the search index', completed: null, total: null });

    // The first run's reporter, still held by a pipeline that has not noticed it is over.
    first.run.reportProgress({ stage: 'A stage from the run before', completed: 1, total: 1 });
    first.run.finish({ ok: false, error: 'A failure from the run before.' });
    expect(registry.state()).toMatchObject({
      running: true, sequence: second.run.sequence, stage: 'Rebuilding the search index', outcome: null 
    });

    second.run.finish({ ok: true, summary: 'Second commit.' });
    second.run.finish({ ok: false, error: 'Finished twice.' });
    expect(registry.state().outcome).toEqual({ ok: true, summary: 'Second commit.' });
  });

  test('a state handed out is a copy', async () => {
    const registry = createOperationRegistry();
    await withRecordedConsole(async () => {
      const admission = registry.begin('render');
      if (!admission.admitted) throw new Error('An idle registry refused an admission.');
      console.log('one line');
      const handedOut = registry.state();
      handedOut.log.push('written by a caller');
      expect(registry.state().log).toEqual(['one line']);
      admission.run.finish({ ok: true, summary: 'Rendered.' });
    });
  });
});

describe('the log, and the console patch it rests on', () => {
  test('what a run prints reaches the terminal and the log, and the console is restored when it ends', async () => {
    const registry = createOperationRegistry();
    await withRecordedConsole(async (terminal) => {
      const consoleWhileIdle = { log: console.log, error: console.error };
      const sync = deferredWork();
      await registry.start('sync', sync.work);
      expect(console.log, 'patched while the run stands').not.toBe(consoleWhileIdle.log);

      console.log('Mirroring the sources');
      console.log('  [%d/%d] %s', 1, 2, 'Strategie/VWO Jaarplan 2026.pptx');
      console.error('Warning: one document could not be read\nand this is its second line');
      expect(terminal.logged).toContain('Mirroring the sources');
      expect(registry.state().log).toEqual([
        'Mirroring the sources',
        '  [1/2] Strategie/VWO Jaarplan 2026.pptx',
        'Warning: one document could not be read',
        'and this is its second line',
      ]);

      sync.complete('Sync finished.');
      await settle();
      expect(console.log, 'restored when the run ends').toBe(consoleWhileIdle.log);
      expect(console.error).toBe(consoleWhileIdle.error);

      console.log('printed after the run');
      expect(registry.state().log, 'the last run\'s log stands, and nothing after it joins').not.toContain('printed after the run');
    });
  });

  test('the log keeps the last lines, not the first', async () => {
    const registry = createOperationRegistry();
    await withRecordedConsole(async () => {
      const admission = registry.begin('extract-all');
      if (!admission.admitted) throw new Error('An idle registry refused an admission.');
      const printedLineCount = OPERATION_LOG_LINE_LIMIT + 50;
      for (let lineNumber = 1; lineNumber <= printedLineCount; lineNumber++) console.log(`line ${lineNumber}`);
      const { log } = registry.state();
      expect(log.length).toBe(OPERATION_LOG_LINE_LIMIT);
      expect(log[0]).toBe('line 51');
      expect(log.at(-1)).toBe(`line ${printedLineCount}`);
      admission.run.finish({ ok: true, summary: 'Re-extracted.' });
    });
  });

  test('a new run starts a new log', async () => {
    const registry = createOperationRegistry();
    await withRecordedConsole(async () => {
      const first = registry.begin('render');
      if (!first.admitted) throw new Error('An idle registry refused an admission.');
      console.log('from the first run');
      first.run.finish({ ok: true, summary: 'Rendered.' });
      const second = registry.begin('index');
      if (!second.admitted) throw new Error('A registry whose only run had finished refused an admission.');
      expect(registry.state().log).toEqual([]);
      second.run.finish({ ok: true, summary: 'Rebuilt.' });
    });
  });
});

describe('how a route learns an operation refused', () => {
  test('a refusal before the operation started is thrown out of start, with its status', async () => {
    const registry = createOperationRegistry();
    const refusal = new OperationRefusal(409, 'No source is configured yet — add one in the Sources tab, then sync.');
    const starting = registry.start('sync', async () => {
      throw refusal;
    });
    await expect(starting).rejects.toBe(refusal);
    expect(registry.state()).toMatchObject({ running: false, name: 'sync', outcome: { ok: false, error: refusal.message } });
    expect(await registry.start('index', deferredWork().work)).toMatchObject({ name: 'index' });
  });

  test('a refusal after the operation reported its first stage is the outcome, and start has already answered', async () => {
    const registry = createOperationRegistry();
    const render = deferredWork();
    expect(await registry.start('render', render.work)).toMatchObject({ name: 'render' });
    render.fail(new OperationRefusal(404, 'Strategie/VWO Jaarplan 2026.pptx is not in the working copy.'));
    await settle();
    expect(registry.state()).toMatchObject({ running: false, outcome: { ok: false, error: 'Strategie/VWO Jaarplan 2026.pptx is not in the working copy.' } });
  });

  test('an operation that reports nothing is answered once the grace has passed', async () => {
    const registry = createOperationRegistry({ startGraceMilliseconds: 20 });
    let finishTheWork: () => void = () => {};
    const quietWork = (): Promise<OperationCompletion> => new Promise((resolve) => {
      finishTheWork = () => resolve({ summary: 'Done quietly.' });
    });
    const startedAt = performance.now();
    expect(await registry.start('embed-install', quietWork)).toMatchObject({ name: 'embed-install' });
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(15);
    expect(registry.state().running).toBe(true);
    finishTheWork();
    await settle();
    expect(registry.state().outcome).toEqual({ ok: true, summary: 'Done quietly.' });
  });

  test('a failure nobody foresaw is a sentence in the outcome, and the truth reaches the terminal and not the log', async () => {
    const registry = createOperationRegistry();
    const rawFailure = 'ENOENT: no such file or directory, scandir \'/Users/alex.example/Corpora/VWO/01 - Sources\'';
    await withRecordedConsole(async (terminal) => {
      await registry.start('sync', async () => {
        throw new Error(rawFailure);
      });
      await settle();
      const { outcome, log } = registry.state();
      expect(outcome?.ok).toBe(false);
      const failureSentence = outcome && !outcome.ok ? outcome.error : '';
      expect(failureSentence).toContain('vkb open');
      expect(failureSentence).not.toContain('/Users/alex.example');
      expect(log.join('\n')).not.toContain('/Users/alex.example');
      expect(terminal.errored.some((values) => values.some((value) => String(value).includes(rawFailure)))).toBe(true);
    });
  });

  test('writing to the terminal bypasses the patch while a run holds it', async () => {
    const registry = createOperationRegistry();
    await withRecordedConsole(async (terminal) => {
      const admission = registry.begin('sync');
      if (!admission.admitted) throw new Error('An idle registry refused an admission.');
      registry.writeToTerminal('vkb open: an internal error with a path in it');
      expect(terminal.errored).toEqual([['vkb open: an internal error with a path in it']]);
      expect(registry.state().log).toEqual([]);
      admission.run.finish({ ok: true, summary: 'Synced.' });
    });
  });
});

describe('redaction', () => {
  const redactText = (text: string): string => text.split('/Users/alex.example/Secret Corpus').join('<source "mount">');

  test('a redactor is applied to captured log lines and to a successful outcome\'s summary', async () => {
    const registry = createOperationRegistry({ redactText });
    await withRecordedConsole(async (terminal) => {
      const sync = deferredWork();
      await registry.start('sync', sync.work);
      console.log('Mirroring /Users/alex.example/Secret Corpus/Alpha/one.docx');
      expect(registry.state().log).toEqual(['Mirroring <source "mount">/Alpha/one.docx']);
      // Redaction is about the page's log, never the terminal.
      expect(terminal.logged).toContain('Mirroring /Users/alex.example/Secret Corpus/Alpha/one.docx');

      sync.complete('Synced /Users/alex.example/Secret Corpus/Alpha/one.docx.');
      await settle();
      expect(registry.state().outcome).toEqual({ ok: true, summary: 'Synced <source "mount">/Alpha/one.docx.' });
    });
  });

  test('a redactor is applied to a failed outcome\'s error, whether it is a refusal or unforeseen', async () => {
    const refusingRegistry = createOperationRegistry({ redactText });
    const refusal = new OperationRefusal(404, 'Not found under /Users/alex.example/Secret Corpus/Alpha/one.docx.');
    await expect(refusingRegistry.start('render', async () => {
      throw refusal;
    })).rejects.toBe(refusal);
    expect(refusingRegistry.state().outcome).toEqual({ ok: false, error: 'Not found under <source "mount">/Alpha/one.docx.' });

    const failingRegistry = createOperationRegistry({ redactText });
    await withRecordedConsole(async () => {
      await failingRegistry.start('sync', async () => {
        throw new Error('ENOENT: /Users/alex.example/Secret Corpus/Alpha/one.docx');
      });
      await settle();
      const { outcome } = failingRegistry.state();
      expect(outcome?.ok).toBe(false);
      const failureSentence = outcome && !outcome.ok ? outcome.error : '';
      // The sentence never names a path itself: this only proves redaction runs on that branch too.
      expect(failureSentence).not.toContain('/Users/alex.example/Secret Corpus');
    });
  });

  test('with no redactor, the log and the outcome are unredacted', async () => {
    const registry = createOperationRegistry();
    await withRecordedConsole(async () => {
      const admission = registry.begin('render');
      if (!admission.admitted) throw new Error('An idle registry refused an admission.');
      console.log('/Users/alex.example/Secret Corpus/Alpha/one.docx');
      expect(registry.state().log).toEqual(['/Users/alex.example/Secret Corpus/Alpha/one.docx']);
      admission.run.finish({ ok: true, summary: 'Rendered /Users/alex.example/Secret Corpus/Alpha/one.docx.' });
      expect(registry.state().outcome).toEqual({ ok: true, summary: 'Rendered /Users/alex.example/Secret Corpus/Alpha/one.docx.' });
    });
  });
});
