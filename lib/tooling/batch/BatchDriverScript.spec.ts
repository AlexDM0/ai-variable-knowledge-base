/**
 * The batch driver script, emitted and executed here: compiled as the runtime compiles a Workflow
 * script and driven against fakes of the runtime's contract (`parallel` resolves a throwing thunk to
 * null; `workflow({ scriptPath })` returns the child's result or throws). Pinned: a failing script is
 * isolated and counted, the merge is a whitelist, and with a token target the children start in order.
 */
import { describe, expect, test } from 'bun:test';

import { NEXT_STEPS_AFTER_A_BATCH, buildBatchDriverScript, type BatchDriverScriptEntry } from './BatchDriverScript';

const BATCH_DIRECTORY = '/corpus/.vkb/batches/create-20260909-abcdef01';

const SCRIPT_ENTRIES: BatchDriverScriptEntry[] = [
  { file: 'create-1.workflow.js', path: `${BATCH_DIRECTORY}/create-1.workflow.js`, documentCount: 20 },
  { file: 'create-2.workflow.js', path: `${BATCH_DIRECTORY}/create-2.workflow.js`, documentCount: 9 },
  { file: 'create-3.workflow.js', path: `${BATCH_DIRECTORY}/create-3.workflow.js`, documentCount: 13 },
];

/**
 * A child result with every key the fan-out script returns plus keys it does not, since only a
 * fixture offering more than the whitelist admits proves it.
 */
function childResultFor(marker: string, batchSize: number): Record<string, unknown> {
  return {
    batchSize,
    documentsWritten:    [`${marker}/written.pptx`],
    documentsBlocked:    [{ relpath: `${marker}/blocked.pptx`, reason: 'the packet reports the extraction MISSING' }],
    documentsDropped:    [`${marker}/dropped.pptx`],
    documentsNotStarted: [`${marker}/not-started.pptx`],
    unverifiableClaims:  [{ relpath: `${marker}/written.pptx`, claim: 'the 2027 target' }],
    turnsUsed:           { card: [4, null] },
    pagesOpened:         [{ relpath: `${marker}/written.pptx`, card: ['slide 3'] }],
    glossary:            {
      termsRecorded:            [{ term: `TERM-${marker}`, outcome: 'added' }],
      termsGivenAnotherMeaning: [{ term: `SENSE-${marker}`, outcome: 'another-meaning-added' }],
      // An earlier vkb's glossary key, which must not be carried through.
      conflictsNeedingAReader:  [{ term: `DISPUTED-${marker}`, outcome: 'conflict' }],
    },
    // Never merged: four scripts would name the same next step four times.
    nextSteps:                    [`${marker}: run the card lint`],
    aKeyTheDriverHasNeverHeardOf: [`${marker}/leaked.pptx`],
    // An older script's key from when cards were verified; must be dropped.
    documentsVerified:            [`${marker}/verified-by-an-older-script.pptx`],
  };
}

type ChildOutcome = { result: Record<string, unknown> } | { throws: string };

interface DriverResult {
  batchId:             string;
  stage:               string;
  /** Projected: the merged lists already carry each child's content. */
  scripts:             Array<{ file: string; documentCount: number; error: string | null }>;
  batchSize:           number;
  documentsWritten:    string[];
  documentsBlocked:    Array<{ relpath: string; reason: string }>;
  documentsDropped:    string[];
  documentsNotStarted: string[];
  unverifiableClaims:  Array<Record<string, unknown>>;
  pagesOpened:         Array<Record<string, unknown>>;
  turnsUsed:           { card: Array<number | null> };
  glossary:            { termsRecorded: Array<Record<string, unknown>>; termsGivenAnotherMeaning: Array<Record<string, unknown>> };
  scriptsFailed:       Array<{ file: string; documentCount: number; error: string }>;
  nextSteps:           string[];
}

interface RunningDriver {
  finished:      Promise<DriverResult>;
  /** Every `scriptPath` asked for, in call order — the only place ordering is visible. */
  workflowCalls: string[];
  /** Every `agent()` call; a driver spawns none. */
  agentCalls:    string[];
  logs:          string[];
  releaseNext:   () => void;
  releaseAll:    () => void;
}

/** Compile and start the emitted driver; holding children makes concurrency observable. */
function startDriver(options: {
  source:                  string;
  outcomes:                Record<string, ChildOutcome>;
  budgetTotal?:            number | null;
  holdChildren?:           boolean;
  /** Make `parallel` hand back `null` here: the runtime's own empty slot (a skipped or abandoned child). */
  nullAtParallelPosition?: number;
}): RunningDriver {
  const workflowCalls: string[] = [];
  const agentCalls: string[] = [];
  const logs: string[] = [];
  const waitingChildren: Array<() => void> = [];
  let holding = options.holdChildren ?? false;
  const budgetTotal = options.budgetTotal ?? null;

  const workflow = async (call: { scriptPath: string }): Promise<Record<string, unknown>> => {
    workflowCalls.push(call.scriptPath);
    if (holding) await new Promise<void>((resolve) => { waitingChildren.push(resolve); });
    const outcome = options.outcomes[call.scriptPath];
    // The runtime's own refusal wording.
    if (!outcome) throw new Error(`Workflow script file ${call.scriptPath} could not be read`);
    if ('throws' in outcome) throw new Error(outcome.throws);
    return outcome.result;
  };

  const parallel = async (thunks: Array<() => Promise<unknown>>): Promise<unknown[]> =>
    Promise.all(thunks.map((thunk, position) => Promise.resolve()
      .then(thunk)
      .catch(() => null)
      .then((settled) => (position === options.nullAtParallelPosition ? null : settled))));

  const agent = async (prompt: string): Promise<null> => {
    agentCalls.push(prompt);
    return null;
  };
  const pipeline = (): never => {
    throw new Error('a driver runs scripts, not stages: it must never reach `pipeline`');
  };
  const budget = {
    total:     budgetTotal,
    spent:     () => 0,
    remaining: () => (budgetTotal === null ? Infinity : budgetTotal),
  };

  const body = options.source.replace(/^export const meta/m, 'const meta');
  const run = new Function(
    'args',
    'agent',
    'pipeline',
    'parallel',
    'budget',
    'log',
    'workflow',
    `return (async () => { ${body} })();`,
  );
  const finished = run(
    undefined,
    agent,
    pipeline,
    parallel,
    budget,
    (message: string) => logs.push(message),
    workflow,
  ) as Promise<DriverResult>;

  return {
    finished,
    workflowCalls,
    agentCalls,
    logs,
    releaseNext: () => {
      const next = waitingChildren.shift();
      if (next) next();
    },
    releaseAll: () => {
      holding = false;
      while (waitingChildren.length) waitingChildren.shift()?.();
    },
  };
}

/** One macrotask drains the microtask queue. */
const settlePendingWork = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

function outcomesResolvingWith(
  entries: readonly BatchDriverScriptEntry[],
  resultFor: (entry: BatchDriverScriptEntry) => Record<string, unknown>,
): Record<string, ChildOutcome> {
  return Object.fromEntries(entries.map((entry) => [entry.path, { result: resultFor(entry) }]));
}

const createDriver = (scripts: readonly BatchDriverScriptEntry[] = SCRIPT_ENTRIES): string =>
  buildBatchDriverScript({ stage: 'create', batchId: 'create-20260909-abcdef01', scripts });


describe('the batch driver script', () => {
  test('runs every script of the batch exactly once, and spawns no agent of its own', async () => {
    const driver = startDriver({
      source:   createDriver(),
      outcomes: outcomesResolvingWith(SCRIPT_ENTRIES, (entry) => childResultFor(entry.file, entry.documentCount)),
    });
    const result = await driver.finished;

    expect(driver.workflowCalls).toEqual(SCRIPT_ENTRIES.map((entry) => entry.path));
    expect(driver.agentCalls).toEqual([]);
    expect(result.batchId).toBe('create-20260909-abcdef01');
    expect(result.stage).toBe('create');
    expect(result.scripts.map((script) => script.file)).toEqual(SCRIPT_ENTRIES.map((entry) => entry.file));
    expect(result.scripts.every((script) => script.error === null)).toBe(true);
    expect(result.scriptsFailed).toEqual([]);
    expect(result.batchSize).toBe(42);
  });

  test('isolates a script that throws, names its documents, and still aggregates the others', async () => {
    const [first, second, third] = SCRIPT_ENTRIES as [BatchDriverScriptEntry, BatchDriverScriptEntry, BatchDriverScriptEntry];
    const driver = startDriver({
      source:   createDriver(),
      outcomes: {
        [first.path]:  { result: childResultFor(first.file, first.documentCount) },
        [second.path]: { throws: 'the workflow runner died mid-script' },
        [third.path]:  { result: childResultFor(third.file, third.documentCount) },
      },
    });
    const result = await driver.finished;

    expect(result.scriptsFailed).toEqual([
      { file: second.file, documentCount: second.documentCount, error: expect.stringContaining('the workflow runner died mid-script') },
    ]);
    // The failed script's documents are in no state list; "not started" would claim a budget stop.
    expect(result.batchSize).toBe(first.documentCount + third.documentCount);
    expect(result.documentsWritten).toEqual([`${first.file}/written.pptx`, `${third.file}/written.pptx`]);
    expect(result.documentsNotStarted).toEqual([`${first.file}/not-started.pptx`, `${third.file}/not-started.pptx`]);
    expect(result.scripts[1]).toEqual({
      file:          second.file,
      documentCount: second.documentCount,
      error:         expect.stringContaining('the workflow runner died mid-script'),
    });
  });

  test('the per-script roll carries no child summary, and no child\'s own next steps', async () => {
    // A projection, or the orchestrator would get every document twice.
    const driver = startDriver({
      source:   createDriver(),
      outcomes: outcomesResolvingWith(SCRIPT_ENTRIES, (entry) => childResultFor(entry.file, entry.documentCount)),
    });
    const result = await driver.finished;

    for (const script of result.scripts) expect(Object.keys(script).sort()).toEqual(['documentCount', 'error', 'file']);
    expect(JSON.stringify(result.scripts)).not.toContain('run the card lint');
    expect(JSON.stringify(result.scripts)).not.toContain('written.pptx');
  });

  test('a position `parallel` returns nothing for becomes a named failure, not a hole', async () => {
    // A runtime null carries no name; the by-index recovery says which script it was.
    const [, second] = SCRIPT_ENTRIES as [BatchDriverScriptEntry, BatchDriverScriptEntry];
    const driver = startDriver({
      source:                 createDriver(),
      outcomes:               outcomesResolvingWith(SCRIPT_ENTRIES, (entry) => childResultFor(entry.file, entry.documentCount)),
      nullAtParallelPosition: 1,
    });
    const result = await driver.finished;

    expect(result.scripts).toHaveLength(3);
    expect(result.scripts[1]).toEqual({
      file:          second.file,
      documentCount: second.documentCount,
      error:         'the workflow runtime returned nothing for this script',
    });
    expect(result.scriptsFailed).toEqual([
      { file: second.file, documentCount: second.documentCount, error: 'the workflow runtime returned nothing for this script' },
    ]);
    expect(result.batchSize).toBe(33);
  });

  test('aggregates exactly the whitelist, and passes on nothing else a child returned', async () => {
    const twoScripts = SCRIPT_ENTRIES.slice(0, 2);
    const driver = startDriver({
      source:   createDriver(twoScripts),
      outcomes: outcomesResolvingWith(twoScripts, (entry) => childResultFor(entry.file, entry.documentCount)),
    });
    const result = await driver.finished;
    const [firstFile, secondFile] = twoScripts.map((entry) => entry.file) as [string, string];

    expect(result.batchSize).toBe(29);
    expect(result.documentsWritten).toEqual([`${firstFile}/written.pptx`, `${secondFile}/written.pptx`]);
    expect(result.documentsBlocked.map((blocked) => blocked.relpath)).toEqual([`${firstFile}/blocked.pptx`, `${secondFile}/blocked.pptx`]);
    expect(result.documentsDropped).toEqual([`${firstFile}/dropped.pptx`, `${secondFile}/dropped.pptx`]);
    expect(result.documentsNotStarted).toEqual([`${firstFile}/not-started.pptx`, `${secondFile}/not-started.pptx`]);
    expect(result.unverifiableClaims).toHaveLength(2);
    expect(result.pagesOpened).toHaveLength(2);
    // Merged per key: taken wholesale, `turnsUsed` would report the last script's turns as the batch's.
    expect(result.turnsUsed).toEqual({ card: [4, null, 4, null] });
    expect(result.glossary.termsRecorded).toEqual([
      { term: `TERM-${firstFile}`, outcome: 'added' },
      { term: `TERM-${secondFile}`, outcome: 'added' },
    ]);
    expect(result.glossary.termsGivenAnotherMeaning).toEqual([
      { term: `SENSE-${firstFile}`, outcome: 'another-meaning-added' },
      { term: `SENSE-${secondFile}`, outcome: 'another-meaning-added' },
    ]);
    expect(Object.keys(result.glossary).sort()).toEqual(['termsGivenAnotherMeaning', 'termsRecorded']);
    // Unlisted keys are dropped, including the one an older script returned.
    expect(Object.keys(result)).not.toContain('aKeyTheDriverHasNeverHeardOf');
    expect(Object.keys(result)).not.toContain('documentsVerified');
  });

  test('`nextSteps` is the driver\'s own list, never the children\'s', async () => {
    const oneScript = SCRIPT_ENTRIES.slice(0, 1);
    const driver = startDriver({
      source:   createDriver(oneScript),
      outcomes: outcomesResolvingWith(oneScript, (entry) => childResultFor(entry.file, entry.documentCount)),
    });
    const result = await driver.finished;
    expect(result.nextSteps).toEqual(['vkb lint', 'vkb new --done']);
    expect(result.nextSteps).toEqual([...NEXT_STEPS_AFTER_A_BATCH]);
    expect(result.nextSteps.join(' ')).not.toContain('run the card lint');
  });

  test('with a token target set, the scripts start strictly in order', async () => {
    const driver = startDriver({
      source:       createDriver(),
      outcomes:     outcomesResolvingWith(SCRIPT_ENTRIES, (entry) => childResultFor(entry.file, entry.documentCount)),
      budgetTotal:  400_000,
      holdChildren: true,
    });

    await settlePendingWork();
    expect(driver.workflowCalls).toHaveLength(1);

    driver.releaseNext();
    await settlePendingWork();
    expect(driver.workflowCalls).toHaveLength(2);

    driver.releaseNext();
    await settlePendingWork();
    expect(driver.workflowCalls).toHaveLength(3);

    driver.releaseAll();
    const result = await driver.finished;
    expect(driver.workflowCalls).toEqual(SCRIPT_ENTRIES.map((entry) => entry.path));
    expect(result.scripts).toHaveLength(3);
  });

  test('with no token target, every script starts before any of them resolves', async () => {
    const driver = startDriver({
      source:       createDriver(),
      outcomes:     outcomesResolvingWith(SCRIPT_ENTRIES, (entry) => childResultFor(entry.file, entry.documentCount)),
      budgetTotal:  null,
      holdChildren: true,
    });

    await settlePendingWork();
    expect(driver.workflowCalls).toEqual(SCRIPT_ENTRIES.map((entry) => entry.path));

    driver.releaseAll();
    const result = await driver.finished;
    expect(result.scripts).toHaveLength(3);
    expect(result.batchSize).toBe(42);
  });

  test('`meta` is a pure literal, with no phases', () => {
    const source = createDriver();
    expect(source).toMatch(/^export const meta = \{/m);
    // A literal: the runtime reads this block without evaluating the script.
    const literal = source.slice(
      source.indexOf('export const meta = ') + 'export const meta = '.length,
      source.indexOf('\n\nconst BATCH_ID'),
    );
    const meta = JSON.parse(literal.replace(/;$/, '')) as Record<string, unknown>;
    expect(meta['name']).toBe('vkb-batch-create-20260909-abcdef01-driver');
    expect(String(meta['description'])).toContain('3 generated script(s), 42 document(s)');
    expect(String(meta['whenToUse'])).toContain('vkb batch prepare create');
    expect('phases' in meta).toBe(false);
  });

  test('a path full of backticks, `${}` and a line separator reaches the runtime character for character', async () => {
    const hostile: BatchDriverScriptEntry = {
      file:          'create-1.workflow.js',
      // A backtick, a `${` and U+2028, every class that has broken an emitted script.
      path:          '/corpus/`weird`/${notInterpolated}/a\u2028b/create-1.workflow.js',
      documentCount: 4,
    };
    const source = createDriver([hostile]);
    expect(source).not.toContain('\u2028');
    expect(source).not.toContain('\u2029');

    const driver = startDriver({
      source,
      outcomes: outcomesResolvingWith([hostile], (entry) => childResultFor(entry.file, entry.documentCount)),
    });
    const result = await driver.finished;
    expect(driver.workflowCalls).toEqual([hostile.path]);
    expect(result.scriptsFailed).toEqual([]);
    expect(result.batchSize).toBe(4);
  });

  test('refuses to emit a driver that would run nothing', () => {
    expect(() => createDriver([])).toThrow(/no scripts to run/);
  });
});

/** A picture driver merges different keys; one whitelist over both would report zeroes. */
const PICTURE_SCRIPT_ENTRIES: BatchDriverScriptEntry[] = [
  { file: 'describe-1.workflow.js', path: `${BATCH_DIRECTORY}/describe-1.workflow.js`, documentCount: 20 },
  { file: 'describe-2.workflow.js', path: `${BATCH_DIRECTORY}/describe-2.workflow.js`, documentCount: 7 },
];

function pictureChildResultFor(marker: string, batchSize: number): Record<string, unknown> {
  return {
    batchSize,
    stage:                        'describe',
    picturesDescribed:            [`${marker}/described`],
    picturesVerified:             [],
    picturesReportedUnsound:      [`${marker}/unsound`],
    picturesBlocked:              [{ key: `${marker}/blocked`, reason: 'no crop on disk for this picture' }],
    picturesDropped:              [`${marker}/dropped`],
    picturesNotStarted:           [`${marker}/not-started`],
    unresolvedFindings:           [{ key: `${marker}/unsound`, finding: 'the 2024 bar is unlabelled' }],
    turnsUsed:                    { describe: [3], verifyPictures: [] },
    nextSteps:                    [`${marker}: prepare the checking pass`],
    aKeyTheDriverHasNeverHeardOf: [`${marker}/leaked`],
  };
}

interface PictureDriverResult {
  batchId:                 string;
  stage:                   string;
  batchSize:               number;
  picturesDescribed:       string[];
  picturesVerified:        string[];
  picturesReportedUnsound: string[];
  picturesBlocked:         Array<{ key: string; reason: string }>;
  picturesDropped:         string[];
  picturesNotStarted:      string[];
  unresolvedFindings:      Array<{ key: string; finding: string }>;
  turnsUsed:               { describe: number[]; verifyPictures: number[] };
  nextSteps:               string[];
  scriptsFailed:           Array<{ file: string; documentCount: number; error: string }>;
}

describe('a picture batch\'s driver', () => {
  test('merges the keys a picture script returns, and drops one nobody listed', async () => {
    const driver = startDriver({
      source:   buildBatchDriverScript({ stage: 'describe', batchId: 'describe-20260911-abcdef01', scripts: PICTURE_SCRIPT_ENTRIES }),
      outcomes: outcomesResolvingWith(PICTURE_SCRIPT_ENTRIES, (entry) => pictureChildResultFor(entry.file, entry.documentCount)),
    });
    const result = (await driver.finished) as unknown as PictureDriverResult;

    expect(result.stage).toBe('describe');
    expect(result.batchSize).toBe(27);
    expect(result.picturesDescribed).toEqual(['describe-1.workflow.js/described', 'describe-2.workflow.js/described']);
    expect(result.picturesBlocked).toHaveLength(2);
    expect(result.picturesDropped).toHaveLength(2);
    expect(result.picturesNotStarted).toHaveLength(2);
    expect(result.unresolvedFindings).toHaveLength(2);
    expect(result.turnsUsed).toEqual({ describe: [3, 3], verifyPictures: [] });
    // Absent, not empty: `documentsVerified: []` would read as "no document was verified".
    expect(Object.keys(result)).not.toContain('documentsVerified');
    expect(Object.keys(result)).not.toContain('glossary');
    expect(Object.keys(result)).not.toContain('aKeyTheDriverHasNeverHeardOf');
    // `vkb index` first: the next prepare selects on `index/pictures.json`, which `vkb picture fill` does not move.
    expect(result.nextSteps).toEqual(['vkb index', 'vkb batch prepare verify-pictures --json', 'run the generated verify-pictures driver']);
  });

  test('the checking pass sends the orchestrator to the index and then to the cards', async () => {
    const oneScript = PICTURE_SCRIPT_ENTRIES.slice(0, 1);
    const driver = startDriver({
      source:   buildBatchDriverScript({ stage: 'verify-pictures', batchId: 'verify-pictures-20260911-abcdef01', scripts: oneScript }),
      outcomes: outcomesResolvingWith(oneScript, (entry) => ({ ...pictureChildResultFor(entry.file, entry.documentCount), picturesReportedUnsound: [] })),
    });
    const result = (await driver.finished) as unknown as PictureDriverResult;

    expect(result.stage).toBe('verify-pictures');
    expect(result.nextSteps).toEqual(['vkb index', 'vkb batch prepare create --json', 'run the generated create driver']);
    expect(result.nextSteps.join(' ')).not.toContain('vkb new --done');
  });

  test('a checking pass that found an unsound description sends the orchestrator back through a describe run', async () => {
    // Chosen from the merged results, so one script's unsound key is enough.
    const driver = startDriver({
      source:   buildBatchDriverScript({ stage: 'verify-pictures', batchId: 'verify-pictures-20260911-abcdef01', scripts: PICTURE_SCRIPT_ENTRIES }),
      outcomes: outcomesResolvingWith(PICTURE_SCRIPT_ENTRIES, (entry) => ({
        ...pictureChildResultFor(entry.file, entry.documentCount),
        picturesReportedUnsound: entry === PICTURE_SCRIPT_ENTRIES[1] ? [`${entry.file}/unsound`] : [],
      })),
    });
    const result = (await driver.finished) as unknown as PictureDriverResult;

    expect(result.picturesReportedUnsound).toEqual(['describe-2.workflow.js/unsound']);
    expect(result.nextSteps).toEqual(['vkb index', 'vkb batch prepare describe --json', 'run the generated describe driver']);
  });

  test('a picture script that throws is isolated and named, exactly as a card script is', async () => {
    const driver = startDriver({
      source:   buildBatchDriverScript({ stage: 'describe', batchId: 'describe-20260911-abcdef01', scripts: PICTURE_SCRIPT_ENTRIES }),
      outcomes: {
        [PICTURE_SCRIPT_ENTRIES[0]!.path]: { throws: 'Workflow script file … exceeds 524288 bytes' },
        [PICTURE_SCRIPT_ENTRIES[1]!.path]: { result: pictureChildResultFor(PICTURE_SCRIPT_ENTRIES[1]!.file, 7) },
      },
    });
    const result = (await driver.finished) as unknown as PictureDriverResult;

    expect(result.scriptsFailed).toEqual([
      { file: 'describe-1.workflow.js', documentCount: 20, error: 'Error: Workflow script file … exceeds 524288 bytes' },
    ]);
    expect(result.picturesDescribed).toEqual(['describe-2.workflow.js/described']);
    expect(result.batchSize).toBe(7);
  });
});
