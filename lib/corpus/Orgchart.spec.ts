/**
 * The copy runs in-process; the tool invocation runs in a probe process with a fake `teams-org` first
 * on `PATH`, which answers in the shapes of the tool's own QUERY.md so the exact argument list vkb
 * spawns and its handling of each exit code are pinned against the contract.
 */
import { createHash } from 'crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'fs';
import { tmpdir }                   from 'os';
import { delimiter, dirname, join } from 'path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';
import { deriveProjectId }   from '../platform/ProjectId';
import { libraryModulePath } from '../tooling/dev/LibraryModule';
import {
  classifyCopyFolderEntries,
  mirrorOrgchartFile,
  ORGCHART_SNAPSHOT_BASENAME,
  readOrgchartSnapshot
} from './Orgchart';

const DATASET_BASENAME = 'Example Agency org.json';
// The `{ nodes, edges }` shape the tool's `query` reads (QUERY.md §3).
const ORIGINAL_DATASET = '{"nodes":[{"id":"p-1","name":"Alex Example"}],"edges":[]}\n';
// The same length as the original, so only a digest can tell the two apart.
const EDITED_DATASET = '{"nodes":[{"id":"p-2","name":"Alex Exampel"}],"edges":[]}\n';

function sha256Of(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

let scratchRoot = '';

beforeEach(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'vkb-orgchart-test-'));
});

afterEach(() => {
  if (scratchRoot) rmSync(scratchRoot, { recursive: true, force: true });
});

describe('mirrorOrgchartFile — the copy', () => {
  let sourceFile = '';
  let copyDirectory = '';

  beforeEach(() => {
    sourceFile = join(scratchRoot, 'private exports', DATASET_BASENAME);
    copyDirectory = join(scratchRoot, 'kb', 'orgcharts', 'people');
    mkdirSync(dirname(sourceFile), { recursive: true });
    writeFileSync(sourceFile, ORIGINAL_DATASET);
  });

  const mirrorOnce = () => mirrorOrgchartFile(sourceFile, copyDirectory, { dryRun: false });

  test('the first run copies the dataset and starts the snapshot at version 1', async () => {
    expect(await mirrorOnce()).toEqual({
      changed: 1, deleted: 0, changedPaths: [DATASET_BASENAME], deletedPaths: [], problems: [], dryRun: false,
    });
    expect(readFileSync(join(copyDirectory, DATASET_BASENAME), 'utf8')).toBe(ORIGINAL_DATASET);
    expect(readOrgchartSnapshot(copyDirectory)).toEqual({
      schemaVersion: 1, sha256: sha256Of(ORIGINAL_DATASET), bytes: Buffer.byteLength(ORIGINAL_DATASET), version: 1,
    });
    expect(readdirSync(copyDirectory).sort()).toEqual([DATASET_BASENAME, ORGCHART_SNAPSHOT_BASENAME]);
  });

  test('an unchanged dataset is not copied again, and its version stands', async () => {
    await mirrorOnce();
    const second = await mirrorOnce();
    expect(second.changed).toBe(0);
    expect(second.changedPaths).toEqual([]);
    expect(readOrgchartSnapshot(copyDirectory)?.version).toBe(1);
  });

  test('a new digest is a new version even when the size and the modification time are unchanged', async () => {
    await mirrorOnce();
    const before = statSync(sourceFile);
    writeFileSync(sourceFile, EDITED_DATASET);
    utimesSync(sourceFile, before.atime, before.mtime);
    expect(statSync(sourceFile).size).toBe(before.size);

    const second = await mirrorOnce();
    expect(second.changedPaths).toEqual([DATASET_BASENAME]);
    expect(readFileSync(join(copyDirectory, DATASET_BASENAME), 'utf8')).toBe(EDITED_DATASET);
    expect(readOrgchartSnapshot(copyDirectory)).toMatchObject({ sha256: sha256Of(EDITED_DATASET), version: 2 });
  });

  test('a touched file with the same bytes is not a change', async () => {
    await mirrorOnce();
    const later = new Date(Date.now() + 86_400_000);
    utimesSync(sourceFile, later, later);
    expect((await mirrorOnce()).changed).toBe(0);
    expect(readOrgchartSnapshot(copyDirectory)?.version).toBe(1);
  });

  test('a copy damaged under an intact snapshot is restored, and the version it already had stands', async () => {
    await mirrorOnce();
    writeFileSync(join(copyDirectory, DATASET_BASENAME), 'damaged');
    const second = await mirrorOnce();
    expect(second.changedPaths).toEqual([DATASET_BASENAME]);
    expect(readFileSync(join(copyDirectory, DATASET_BASENAME), 'utf8')).toBe(ORIGINAL_DATASET);
    expect(readOrgchartSnapshot(copyDirectory)?.version).toBe(1);
  });

  test('anything else in the copy folder is removed and reported — the org tool writes nothing there', async () => {
    await mirrorOnce();
    writeFileSync(join(copyDirectory, 'tool-cache.idx'), 'left by the tool');
    mkdirSync(join(copyDirectory, 'tool-state'));
    writeFileSync(join(copyDirectory, 'tool-state', 'lock'), '');

    const second = await mirrorOnce();
    expect(second.changed).toBe(0);
    expect(second.deleted).toBe(2);
    expect(second.deletedPaths.sort()).toEqual(['tool-cache.idx', 'tool-state/']);
    expect(readdirSync(copyDirectory).sort()).toEqual([DATASET_BASENAME, ORGCHART_SNAPSHOT_BASENAME]);
  });

  test('a dry run writes nothing and reports what a real run would do', async () => {
    const preview = await mirrorOrgchartFile(sourceFile, copyDirectory, { dryRun: true });
    expect(preview).toMatchObject({ changed: 1, changedPaths: [DATASET_BASENAME], dryRun: true });
    expect(existsSync(copyDirectory)).toBe(false);
  });

  test('a source that cannot be read is a problem and never a change, and names no source path', async () => {
    await mirrorOnce();
    rmSync(sourceFile);
    const second = await mirrorOnce();
    expect(second.changed).toBe(0);
    expect(second.problems).toHaveLength(1);
    expect(second.problems[0]!.path).toBe(DATASET_BASENAME);
    expect(second.problems[0]!.reason).not.toContain('private exports');
    // "Could not read" is not evidence of a change: the copy and its version are left alone.
    expect(readFileSync(join(copyDirectory, DATASET_BASENAME), 'utf8')).toBe(ORIGINAL_DATASET);
    expect(readOrgchartSnapshot(copyDirectory)?.version).toBe(1);
  });

  /** The end state is the same whether or not the filesystem ignores case, so this never skips. */
  test('a case-only rename of the dataset keeps the copy, under the new spelling, with its version', async () => {
    await mirrorOnce();
    const renamedSpelling = 'Example Agency ORG.json';
    const renamedSource = join(dirname(sourceFile), renamedSpelling);
    renameSync(sourceFile, renamedSource);

    const afterRename = await mirrorOrgchartFile(renamedSource, copyDirectory, { dryRun: false });
    expect(afterRename.problems).toEqual([]);
    expect(afterRename.changedPaths).toEqual([renamedSpelling]);
    expect(readdirSync(copyDirectory).sort()).toEqual([renamedSpelling, ORGCHART_SNAPSHOT_BASENAME].sort());
    expect(readFileSync(join(copyDirectory, renamedSpelling), 'utf8')).toBe(ORIGINAL_DATASET);
    expect(readOrgchartSnapshot(copyDirectory)?.version).toBe(1);
    const again = await mirrorOrgchartFile(renamedSource, copyDirectory, { dryRun: false });
    expect([again.changed, again.deleted]).toEqual([0, 0]);
  });
});

describe('classifyCopyFolderEntries — what in the copy folder is a stray', () => {
  const copyIdentity = { device: 1, inode: 42 };
  const snapshotEntry = { name: ORGCHART_SNAPSHOT_BASENAME, isDirectory: false, identity: { device: 1, inode: 43 } };

  test('where case is ignored, the copy under its old spelling is the copy — renamed, never removed', () => {
    // Equal by value, as two `stat`s of one file are, never the same object.
    const copyUnderOldSpelling = { name: 'Example Agency Org.json', isDirectory: false, identity: { device: 1, inode: 42 } };
    expect(classifyCopyFolderEntries([copyUnderOldSpelling, snapshotEntry], 'Example Agency org.json', copyIdentity))
      .toEqual({ strays: [], copyUnderAnotherSpelling: 'Example Agency Org.json' });
  });

  test('where case is kept apart, the old spelling is a file of its own and a stray', () => {
    const oldSpelling = { name: 'Example Agency Org.json', isDirectory: false, identity: { device: 1, inode: 41 } };
    const currentCopy = { name: 'Example Agency org.json', isDirectory: false, identity: copyIdentity };
    expect(classifyCopyFolderEntries([oldSpelling, currentCopy, snapshotEntry], 'Example Agency org.json', copyIdentity))
      .toEqual({ strays: [oldSpelling], copyUnderAnotherSpelling: null });
    expect(classifyCopyFolderEntries([oldSpelling, snapshotEntry], 'Example Agency org.json', null))
      .toEqual({ strays: [oldSpelling], copyUnderAnotherSpelling: null });
  });

  test('anything else in the folder is a stray, a directory and an entry that could not be read included', () => {
    const leftByTheTool = { name: 'cache', isDirectory: true, identity: { device: 1, inode: 50 } };
    const unreadable = { name: 'notes.txt', isDirectory: false, identity: null };
    expect(classifyCopyFolderEntries([leftByTheTool, unreadable, snapshotEntry], 'Example Agency org.json', copyIdentity))
      .toEqual({ strays: [leftByTheTool, unreadable], copyUnderAnotherSpelling: null });
  });
});

const PROBE_IMPORTS = [
  `import { checkOrgchartDataset, describeOrgcharts, findOrgchartTool, lookupPerson } from ${JSON.stringify(libraryModulePath('corpus/Orgchart.ts'))};`,
  `import { mirrorSource, mountDirectoryFor, sourceIsReachable } from ${JSON.stringify(libraryModulePath('corpus/SourceMirror.ts'))};`,
  `import { currentSources } from ${JSON.stringify(libraryModulePath('corpus/ConfiguredSources.ts'))};`,
  `import { ORGCHARTS } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
  'async function attempt(run) {',
  '  try { return { answer: await run() }; }',
  '  catch (error) { return { refused: { name: error.name, status: error.status, message: error.message } }; }',
  '}',
].join('\n');

/** The person shape per QUERY.md §5: every key present, `null` where the dataset has nothing, no `contact`. */
const DOCUMENTED_PERSON = {
  id:       'p-1',
  name:     'Alex Example',
  position: 'Product Manager',
  jobTitle: null,
  unit:     {
    code: 'EXA-PM', name: 'Product', ancestry: [{ code: 'EXA', name: 'Example Agency' }], level: 1, headcount: 12, headcountBelow: 12, isSynthesized: false,
  },
  company:       'Example Agency',
  location:      { office: null, city: 'Amsterdam', country: 'Netherlands' },
  isExternal:    false,
  manager:       { id: 'p-0', name: 'Brit Example' },
  directReports: 3,
  peopleBelow:   3,
  teams:         [{
    id: 'team:platform', name: 'Platform', role: 'Product Owner', roleKind: 'productOwner' 
  }],
};

/** One scenario per lookup, in the order the test asks: two answers, two exit-4 codes, three failures. */
const FAKE_TOOL_SCENARIOS = ['answered', 'nobody', 'not-found', 'ambiguous', 'usage-error', 'dataset-unreadable', 'internal-error'] as const;

/**
 * Records its arguments and answers per QUERY.md. It reads its scenario from a file the probe rewrites,
 * not from the environment: `Bun.spawn` hands a child the environment the process started with.
 */
const FAKE_TOOL_SOURCE = `
import { createHash } from 'crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
const argumentsReceived = process.argv.slice(2);
appendFileSync(process.env.FAKE_TEAMS_ORG_LOG, JSON.stringify(argumentsReceived) + '\\n');
function answer(document, exitCode) {
  console.log(JSON.stringify(document));
  process.exit(exitCode);
}
// The capability probe (QUERY.md §2): a person question with no query is a usage error raised before
// any folder is looked at — exit 2, the error as JSON on stdout.
if (argumentsReceived.join(' ') === 'query person --json') {
  answer({ error: { code: 'USAGE_ERROR', message: 'Example usage error: a person question needs a query.' } }, 2);
}
// The attach-time check's question (QUERY.md §8, \`describe\`): read the one file named, and answer as
// the real tool does — a \`{ nodes, edges }\` graph at exit 0, anything else refused at exit 3 with a
// message that **names the folder it read**, which is what lets the suite prove vkb repeats none of it.
if (argumentsReceived[0] === 'query' && argumentsReceived[1] === 'describe') {
  const [, , , describedFolder, , describedFile] = argumentsReceived;
  let describedBytes;
  try {
    describedBytes = readFileSync(join(describedFolder, describedFile));
  } catch {
    answer({ error: { code: 'DATASET_UNREADABLE', message: describedFile + ' in ' + describedFolder + ' could not be read.' } }, 3);
  }
  let described;
  try {
    described = JSON.parse(describedBytes.toString('utf8'));
  } catch {
    answer({ error: { code: 'DATASET_UNREADABLE', message: describedFile + ' in ' + describedFolder + ' is not valid JSON.' } }, 3);
  }
  if (!described || !Array.isArray(described.nodes) || !Array.isArray(described.edges)) {
    const notADataset = describedFile + ' in ' + describedFolder + ' is not a dataset this command can read: the array holds values, not records.';
    answer({ error: { code: 'NOT_A_DATASET', message: notADataset } }, 3);
  }
  const contentHash = createHash('sha256').update(describedBytes).digest('hex');
  answer({
    schemaVersion: 1,
    dataset:       { file: describedFile, contentHash, personCount: described.nodes.length, edgeCount: described.edges.length },
    question:      { name: 'describe', args: {} },
    result:        { dataset: { file: describedFile, contentHash, byteSize: describedBytes.length, graphFormatVersion: 2 } },
  }, 0);
}
const [, , query, , folder, , file] = argumentsReceived;
const scenarioFile = process.env.FAKE_TEAMS_ORG_SCENARIO_FILE;
const scenario = scenarioFile && existsSync(scenarioFile) ? readFileSync(scenarioFile, 'utf8') : 'answered';
const person = ${JSON.stringify(DOCUMENTED_PERSON)};
function envelope(matches, totalMatchCount) {
  return {
    schemaVersion: 1,
    dataset:       { file, contentHash: createHash('sha256').update(readFileSync(join(folder, file))).digest('hex'), personCount: 57, edgeCount: 56 },
    question:      { name: 'person', args: { query, limit: 10, contact: false } },
    result:        { query, totalMatchCount, matches },
  };
}
// A lookup slow enough to be abandoned: it says which process it is, then answers after three seconds —
// long past the moment the test gives it up, and short enough that a lookup never stopped still ends —
// and leaves a mark when it gets there, which only a process nobody stopped can do.
if (scenario === 'slow') {
  writeFileSync(scenarioFile + '.pid', String(process.pid));
  await Bun.sleep(3000);
  writeFileSync(scenarioFile + '.finished', 'the slow lookup ran to its end');
  answer(envelope([{ ...person, matchedOn: 'name' }], 1), 0);
}
if (scenario === 'answered') answer(envelope([{ ...person, matchedOn: 'name' }], 3), 0);
if (scenario === 'nobody') answer(envelope([], 0), 0);
if (scenario === 'not-found') answer({ error: { code: 'NOT_FOUND', message: 'Example: no person matches.', candidates: [] } }, 4);
if (scenario === 'ambiguous') answer({ error: { code: 'AMBIGUOUS', message: 'Example: several match.', candidates: [person, { ...person, id: 'p-2' }] } }, 4);
if (scenario === 'usage-error') answer({ error: { code: 'USAGE_ERROR', message: 'Example failure: ' + scenario } }, 2);
if (scenario === 'dataset-unreadable') answer({ error: { code: 'DATASET_UNREADABLE', message: 'Example failure: ' + scenario } }, 3);
answer({ error: { code: 'INTERNAL_ERROR', message: 'Example failure: ' + scenario } }, 1);
`;

/** A `teams-org` build without the `query` family: "unknown command", exit 1, and the same `--version`. */
const FAKE_TOOL_WITHOUT_QUERY_SOURCE = `
import { appendFileSync } from 'fs';
const argumentsReceived = process.argv.slice(2);
appendFileSync(process.env.FAKE_TEAMS_ORG_LOG, JSON.stringify(argumentsReceived) + '\\n');
if (argumentsReceived[0] === '--version') {
  console.log('1.0.0');
  process.exit(0);
}
if (argumentsReceived.includes('--help')) {
  console.log('Usage: teams-org [options] [command]');
  process.exit(0);
}
console.error("error: unknown command '" + argumentsReceived[0] + "'");
process.exit(1);
`;

/** The first capability probe is killed by a signal, as its deadline would; every later probe answers. */
const FAKE_TOOL_THAT_TIMES_OUT_ONCE_SOURCE = `
import { appendFileSync, existsSync, writeFileSync } from 'fs';
const argumentsReceived = process.argv.slice(2);
appendFileSync(process.env.FAKE_TEAMS_ORG_LOG, JSON.stringify(argumentsReceived) + '\\n');
if (argumentsReceived[0] === '--version') {
  console.log('2.0.0');
  process.exit(0);
}
const firstProbeMarker = process.env.FAKE_TEAMS_ORG_SCENARIO_FILE + '.first-probe';
if (!existsSync(firstProbeMarker)) {
  writeFileSync(firstProbeMarker, 'the first probe ran out of time');
  process.kill(process.pid, 'SIGKILL');
}
// The attach-time check's question, once the probe has answered: this fake reads no file and calls
// everything a dataset, so a check after the timed-out probe can be told from the probe itself.
if (argumentsReceived[0] === 'query' && argumentsReceived[1] === 'describe') {
  const dataset = { file: argumentsReceived[5], contentHash: 'example', personCount: 0, edgeCount: 0 };
  console.log(JSON.stringify({ schemaVersion: 1, dataset, question: { name: 'describe', args: {} }, result: {} }));
  process.exit(0);
}
console.log(JSON.stringify({ error: { code: 'USAGE_ERROR', message: 'Example usage error: a person question needs a query.' } }));
process.exit(2);
`;

const AVAILABLE_TOOL = { state: 'available', version: null, reason: null };

interface ProbeCorpus {
  workRoot:          string;
  vkbHome:           string;
  datasetFile:       string;
  fakeToolDirectory: string;
  invocationLog:     string;
}

/** A working directory whose one source is an org chart, plus the fake tool that answers for it. */
function writeProbeCorpus(fakeToolSource: string = FAKE_TOOL_SOURCE): ProbeCorpus {
  const workRoot = join(scratchRoot, 'work');
  const vkbHome = join(scratchRoot, 'home');
  const datasetFile = join(scratchRoot, 'private exports', DATASET_BASENAME);
  const fakeToolDirectory = join(scratchRoot, 'fake-bin');
  const invocationLog = join(scratchRoot, 'teams-org-invocations.jsonl');

  mkdirSync(join(workRoot, '.vkb'), { recursive: true });
  writeFileSync(join(workRoot, '.vkb', 'config.json'), JSON.stringify({ corpus_name: 'Org chart test corpus', content_language: 'en' }));
  mkdirSync(dirname(datasetFile), { recursive: true });
  writeFileSync(datasetFile, ORIGINAL_DATASET);
  mkdirSync(join(vkbHome, deriveProjectId(workRoot)), { recursive: true });
  writeFileSync(
    join(vkbHome, deriveProjectId(workRoot), 'config.json'),
    JSON.stringify({ work_root: workRoot, sources: [{ kind: 'orgchart', path: datasetFile, mount: 'people' }] }),
  );

  mkdirSync(fakeToolDirectory, { recursive: true });
  writeFileSync(join(scratchRoot, 'fake-teams-org.ts'), fakeToolSource);
  // A shell shim, so the fake is found and run by `PATH` the way the real executable is.
  writeFileSync(join(fakeToolDirectory, 'teams-org'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(scratchRoot, 'fake-teams-org.ts'))} "$@"\n`);
  chmodSync(join(fakeToolDirectory, 'teams-org'), 0o755);
  return {
    workRoot, vkbHome, datasetFile, fakeToolDirectory, invocationLog 
  };
}

function runProbe<ProbeResult>(corpus: ProbeCorpus, searchPath: string, probeBody: string): ProbeResult {
  const probeFile = join(scratchRoot, 'orgchart-probe.ts');
  writeFileSync(probeFile, `${PROBE_IMPORTS}\n${probeBody}\n`);
  const probe = Bun.spawnSync([process.execPath, 'run', probeFile], {
    cwd: scratchRoot,
    env: {
      ...process.env,
      VKB_WORK_ROOT:                corpus.workRoot,
      VKB_HOME:                     corpus.vkbHome,
      PATH:                         searchPath,
      FAKE_TEAMS_ORG_LOG:           corpus.invocationLog,
      FAKE_TEAMS_ORG_SCENARIO_FILE: join(scratchRoot, 'teams-org-scenario'),
    },
  });
  const standardOutput = probe.stdout.toString();
  if (probe.exitCode !== 0) throw new Error(`the org-chart probe exited with ${probe.exitCode}:\n${probe.stderr.toString()}`);
  return JSON.parse(standardOutput.trimEnd().split('\n').at(-1) ?? '') as ProbeResult;
}

interface LookupAttempt {
  answer?:  unknown;
  refused?: { name: string; status: number; message: string };
}

describe('the org tool, through a fake teams-org on PATH', () => {
  test('lookupPerson runs exactly the agreed invocation, passes answers through, and refuses failures', () => {
    const corpus = writeProbeCorpus();
    const outcome = runProbe<Record<string, unknown>>(corpus, `${corpus.fakeToolDirectory}${delimiter}${process.env['PATH'] ?? ''}`, `
      const [orgchart] = currentSources();
      const outcome = {
        orgchartsDirectory: ORGCHARTS,
        copyDirectory:      mountDirectoryFor(orgchart),
        reachable:          sourceIsReachable(orgchart),
        toolPath:           findOrgchartTool(),
      };
      outcome.describedBeforeSync = await describeOrgcharts();
      outcome.lookupBeforeSync = await attempt(() => lookupPerson('people', 'Alex Example'));
      outcome.mirror = await mirrorSource(orgchart, mountDirectoryFor(orgchart), { dryRun: false });
      outcome.described = await describeOrgcharts();
      const { writeFileSync } = await import('fs');
      for (const scenario of ${JSON.stringify(FAKE_TOOL_SCENARIOS)}) {
        writeFileSync(process.env.FAKE_TEAMS_ORG_SCENARIO_FILE, scenario);
        outcome[scenario] = await attempt(() => lookupPerson('people', 'Alex Example'));
      }
      outcome.optionLikeQuery = await attempt(() => lookupPerson('people', '--contact'));
      outcome.unattachedMount = await attempt(() => lookupPerson('nobody', 'Alex Example'));
      console.log(JSON.stringify(outcome));
    `);

    const copyDirectory = outcome['copyDirectory'] as string;
    expect(realpathSync(outcome['orgchartsDirectory'] as string)).toBe(realpathSync(join(corpus.workRoot, '02 - Knowledgebase', 'orgcharts')));
    expect(copyDirectory).toBe(join(outcome['orgchartsDirectory'] as string, 'people'));
    expect(outcome['reachable']).toBe(true);
    expect(outcome['toolPath']).toBe(join(corpus.fakeToolDirectory, 'teams-org'));

    const queryCommand = `teams-org query person "<query>" --folder "${copyDirectory}" --file "${DATASET_BASENAME}" --json`;
    expect(outcome['describedBeforeSync']).toEqual({
      tool:      AVAILABLE_TOOL,
      orgcharts: [{
        mount: 'people', snapshotVersion: null, hashPrefix: null, tool: AVAILABLE_TOOL, queryCommand
      }],
    });
    expect((outcome['lookupBeforeSync'] as LookupAttempt).refused).toMatchObject({ status: 409 });
    expect(outcome['mirror']).toMatchObject({ changed: 1, changedPaths: [DATASET_BASENAME] });
    expect(outcome['described']).toEqual({
      tool:      AVAILABLE_TOOL,
      orgcharts: [{
        mount: 'people', snapshotVersion: 1, hashPrefix: sha256Of(ORIGINAL_DATASET).slice(0, 12), tool: AVAILABLE_TOOL, queryCommand
      }],
    });

    // Every run of the tool, element for element. `--contact` is nowhere in it.
    const capabilityProbe = ['query', 'person', '--json'];
    const expectedInvocation = ['query', 'person', 'Alex Example', '--folder', copyDirectory, '--file', DATASET_BASENAME, '--json'];
    const invocations = readFileSync(corpus.invocationLog, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as string[]);
    // The capability probe runs once per process; the refused queries never reached the tool.
    expect(invocations).toEqual([capabilityProbe, ...FAKE_TOOL_SCENARIOS.map(() => expectedInvocation)]);

    // Exit 0 passes through exactly; its `contentHash` is the copy's digest, which makes it citable.
    expect((outcome['answered'] as LookupAttempt).answer).toEqual({
      schemaVersion: 1,
      dataset:       {
        file: DATASET_BASENAME, contentHash: sha256Of(ORIGINAL_DATASET), personCount: 57, edgeCount: 56 
      },
      question: { name: 'person', args: { query: 'Alex Example', limit: 10, contact: false } },
      result:   { query: 'Alex Example', totalMatchCount: 3, matches: [{ ...DOCUMENTED_PERSON, matchedOn: 'name' }] },
    });
    expect((outcome['nobody'] as LookupAttempt).answer).toMatchObject({ schemaVersion: 1, result: { totalMatchCount: 0, matches: [] } });
    expect((outcome['not-found'] as LookupAttempt).answer).toEqual({ error: { code: 'NOT_FOUND', message: 'Example: no person matches.', candidates: [] } });
    expect((outcome['ambiguous'] as LookupAttempt).answer).toMatchObject({ error: { code: 'AMBIGUOUS', candidates: [{ id: 'p-1' }, { id: 'p-2' }] } });
    for (const [scenario, exitCode] of [['usage-error', 2], ['dataset-unreadable', 3], ['internal-error', 1]] as const) {
      const refused = (outcome[scenario] as LookupAttempt).refused!;
      expect(refused).toMatchObject({ name: 'OrgchartLookupError', status: 502 });
      expect(refused.message).toContain(`exit ${exitCode}`);
      expect(refused.message).toContain(`Example failure: ${scenario}`);
    }
    expect((outcome['optionLikeQuery'] as LookupAttempt).refused).toMatchObject({ status: 400 });
    expect((outcome['unattachedMount'] as LookupAttempt).refused).toMatchObject({ status: 404 });

    expect(JSON.stringify(outcome['described'])).not.toContain(dirname(corpus.datasetFile));
  });

  /**
   * Checks both that the aborted tool did not run to its end and that its process is gone.
   * Known limit: the half about a lookup aborted before it starts cannot tell `lookupPerson`'s own
   * check from Bun's, which kills the tool before it logs anything.
   */
  test('an abandoned lookup stops the tool, and one given up before it starts never starts it', () => {
    const corpus = writeProbeCorpus();
    const outcome = runProbe<{
      abandonedWhileRunning: LookupAttempt;
      toolRanToItsEnd:       boolean;
      toolStillRunning:      boolean;
      abandonedBeforeStart:  LookupAttempt;
    }>(
      corpus,
      `${corpus.fakeToolDirectory}${delimiter}${process.env['PATH'] ?? ''}`,
      `
      const { existsSync, readFileSync, writeFileSync } = await import('fs');
      const [orgchart] = currentSources();
      await mirrorSource(orgchart, mountDirectoryFor(orgchart), { dryRun: false });
      const scenarioFile = process.env.FAKE_TEAMS_ORG_SCENARIO_FILE;
      writeFileSync(scenarioFile, 'slow');
      const lookupAbort = new AbortController();
      const running = attempt(() => lookupPerson('people', 'Alex Example', { signal: lookupAbort.signal }));
      for (let waitedMilliseconds = 0; !existsSync(scenarioFile + '.pid') && waitedMilliseconds < 10000; waitedMilliseconds += 10) await Bun.sleep(10);
      const toolProcessId = Number(readFileSync(scenarioFile + '.pid', 'utf8'));
      lookupAbort.abort();
      const abandonedWhileRunning = await running;
      const toolRanToItsEnd = existsSync(scenarioFile + '.finished');
      let toolStillRunning = true;
      try { process.kill(toolProcessId, 0); } catch { toolStillRunning = false; }
      const alreadyAbandoned = new AbortController();
      alreadyAbandoned.abort();
      const abandonedBeforeStart = await attempt(() => lookupPerson('people', 'Alex Example', { signal: alreadyAbandoned.signal }));
      console.log(JSON.stringify({ abandonedWhileRunning, toolRanToItsEnd, toolStillRunning, abandonedBeforeStart }));
    `,
    );
    expect(outcome.abandonedWhileRunning.refused).toMatchObject({ name: 'AbandonedOrgchartLookupError', status: 499 });
    expect(outcome.toolRanToItsEnd).toBe(false);
    expect(outcome.toolStillRunning).toBe(false);
    expect(outcome.abandonedBeforeStart.refused).toMatchObject({ name: 'AbandonedOrgchartLookupError', status: 499 });
    const invocations = readFileSync(corpus.invocationLog, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as string[]);
    expect(invocations.map((invocation) => invocation.slice(0, 3))).toEqual([['query', 'person', '--json'], ['query', 'person', 'Alex Example']]);
  }, 20_000);

  test('a machine without the tool keeps the copy described and turns only the lookup off', () => {
    const corpus = writeProbeCorpus();
    const emptySearchPath = join(scratchRoot, 'empty-bin');
    mkdirSync(emptySearchPath);
    const outcome = runProbe<{ described: DescribedOrgcharts; lookup: LookupAttempt }>(corpus, emptySearchPath, `
      const [orgchart] = currentSources();
      await mirrorSource(orgchart, mountDirectoryFor(orgchart), { dryRun: false });
      console.log(JSON.stringify({ described: await describeOrgcharts(), lookup: await attempt(() => lookupPerson('people', 'Alex Example')) }));
    `);
    expect(outcome.described.tool).toEqual({ state: 'absent', version: null, reason: 'teams-org is not installed on this machine, so the person lookup is off.' });
    expect(outcome.described.orgcharts).toMatchObject([{ mount: 'people', snapshotVersion: 1, tool: { state: 'absent' } }]);
    expect(outcome.lookup.refused).toMatchObject({ name: 'MissingOrgchartToolError', status: 503 });
    expect(existsSync(corpus.invocationLog)).toBe(false);
  });

  test('a tool without `query person` is off exactly as a missing one is — a build without the command family, as measured', () => {
    const corpus = writeProbeCorpus(FAKE_TOOL_WITHOUT_QUERY_SOURCE);
    const outcome = runProbe<{ described: DescribedOrgcharts; describedAgain: DescribedOrgcharts; lookup: LookupAttempt }>(
      corpus,
      `${corpus.fakeToolDirectory}${delimiter}${process.env['PATH'] ?? ''}`,
      `
      const [orgchart] = currentSources();
      await mirrorSource(orgchart, mountDirectoryFor(orgchart), { dryRun: false });
      const described = await describeOrgcharts();
      const describedAgain = await describeOrgcharts();
      console.log(JSON.stringify({ described, describedAgain, lookup: await attempt(() => lookupPerson('people', 'Alex Example')) }));
    `,
    );

    const { tool } = outcome.described;
    expect(tool).toMatchObject({ state: 'unsupported', version: '1.0.0' });
    expect(tool.reason).toBe(
      'teams-org 1.0.0 is installed but has no `teams-org query person … --json` command, so the person lookup is off; ' +
        'install a teams-org that has `teams-org query`.',
    );
    expect(tool.reason).not.toContain('\n');
    expect(tool.reason).not.toContain('docs/');
    expect(outcome.described.orgcharts).toMatchObject([{ mount: 'people', snapshotVersion: 1, tool: { state: 'unsupported', version: '1.0.0' } }]);
    expect(outcome.describedAgain).toEqual(outcome.described);

    expect(outcome.lookup.refused).toMatchObject({ name: 'UnsupportedOrgchartToolError', status: 503 });
    expect(outcome.lookup.refused!.message).toContain(tool.reason!);

    const invocations = readFileSync(corpus.invocationLog, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as string[]);
    expect(invocations).toEqual([['query', 'person', '--json'], ['--version']]);
    expect(JSON.stringify(outcome.described)).not.toContain(dirname(corpus.datasetFile));
  });

  test('with no org chart attached the tool is not asked anything, and its state is not claimed', () => {
    const corpus = writeProbeCorpus();
    writeFileSync(join(corpus.vkbHome, deriveProjectId(corpus.workRoot), 'config.json'), JSON.stringify({ work_root: corpus.workRoot, sources: [] }));
    const outcome = runProbe<{ tool: unknown; orgcharts: unknown[] }>(
      corpus,
      `${corpus.fakeToolDirectory}${delimiter}${process.env['PATH'] ?? ''}`,
      'console.log(JSON.stringify(await describeOrgcharts()));',
    );
    expect(outcome).toEqual({ tool: null, orgcharts: [] });
    expect(existsSync(corpus.invocationLog)).toBe(false);
  });

  test('a probe that ran out of time is not remembered: the next description asks again', () => {
    const corpus = writeProbeCorpus(FAKE_TOOL_THAT_TIMES_OUT_ONCE_SOURCE);
    const outcome = runProbe<{ first: DescribedOrgcharts['tool']; second: DescribedOrgcharts['tool'] }>(
      corpus,
      `${corpus.fakeToolDirectory}${delimiter}${process.env['PATH'] ?? ''}`,
      `
      const first = (await describeOrgcharts()).tool;
      const second = (await describeOrgcharts()).tool;
      console.log(JSON.stringify({ first, second }));
    `,
    );
    expect(outcome.first).toMatchObject({ state: 'unsupported', version: '2.0.0' });
    expect(outcome.first.reason).toContain('did not answer `teams-org query person --json` within 10 seconds, so the person lookup is off; vkb asks it again next time.');
    expect(outcome.second).toEqual(AVAILABLE_TOOL);
  });
});

interface DescribedOrgcharts {
  tool:      { state: string; version: string | null; reason: string | null };
  orgcharts: { mount: string; snapshotVersion: number | null; tool: { state: string } }[];
}

/** `checkOrgchartDataset`, over the source file where it lies; nothing here syncs a copy. */
describe('checkOrgchartDataset — the attach-time check, through a fake teams-org on PATH', () => {
  test('asks the tool\'s describe over the file where it lies, passes its code through, and never its message', () => {
    const corpus = writeProbeCorpus();
    const privateExports = dirname(corpus.datasetFile);
    const scriptFile = join(privateExports, 'merge-duplicate-people.ts');
    writeFileSync(scriptFile, '#!/usr/bin/env bun\nconsole.log("not a dataset");\n');
    const otherShapeFile = join(privateExports, 'people.json');
    writeFileSync(otherShapeFile, '{"people":[{"id":"p-1","name":"Alex Example"}]}\n');
    const missingFile = join(privateExports, 'gone.json');
    const outcome = runProbe<Record<string, unknown>>(corpus, `${corpus.fakeToolDirectory}${delimiter}${process.env['PATH'] ?? ''}`, `
      const files = ${JSON.stringify({
        dataset: corpus.datasetFile, script: scriptFile, otherShape: otherShapeFile, missing: missingFile 
      })};
      const outcome = {};
      for (const [name, file] of Object.entries(files)) outcome[name] = await checkOrgchartDataset(file);
      console.log(JSON.stringify(outcome));
    `);

    expect(outcome['dataset']).toEqual({ outcome: 'dataset' });
    expect(outcome['script']).toEqual({ outcome: 'not-a-dataset', code: 'DATASET_UNREADABLE' });
    expect(outcome['otherShape']).toEqual({ outcome: 'not-a-dataset', code: 'NOT_A_DATASET' });
    expect(outcome['missing']).toEqual({ outcome: 'not-a-dataset', code: 'DATASET_UNREADABLE' });

    // The tool's message named the private source folder: no outcome may carry any of it.
    const serialized = JSON.stringify(outcome);
    expect(serialized).not.toContain(privateExports);
    expect(serialized).not.toContain('private exports');
    expect(serialized).not.toContain('is not a dataset this command can read');

    const invocations = readFileSync(corpus.invocationLog, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as string[]);
    expect(invocations).toEqual([
      ['query', 'person', '--json'],
      ...[corpus.datasetFile, scriptFile, otherShapeFile, missingFile].map((file) => [
        'query', 'describe', '--folder', privateExports, '--file', file.slice(privateExports.length + 1), '--json',
      ]),
    ]);
  });

  test('a machine without the tool cannot check anything, and says which state the tool is in', () => {
    const corpus = writeProbeCorpus();
    const emptySearchPath = join(scratchRoot, 'empty-bin');
    mkdirSync(emptySearchPath);
    const outcome = runProbe<Record<string, unknown>>(corpus, emptySearchPath, `
      console.log(JSON.stringify({ check: await checkOrgchartDataset(${JSON.stringify(corpus.datasetFile)}) }));
    `);
    expect(outcome['check']).toEqual({
      outcome: 'tool-unavailable',
      tool:    { state: 'absent', version: null, reason: 'teams-org is not installed on this machine, so the person lookup is off.' },
    });
    expect(existsSync(corpus.invocationLog)).toBe(false);
  });

  test('a probe that ran out of time is a check that did not happen, never a tool this machine lacks', () => {
    const corpus = writeProbeCorpus(FAKE_TOOL_THAT_TIMES_OUT_ONCE_SOURCE);
    const outcome = runProbe<Record<string, unknown>>(corpus, `${corpus.fakeToolDirectory}${delimiter}${process.env['PATH'] ?? ''}`, `
      const dataset = ${JSON.stringify(corpus.datasetFile)};
      // The fake's first probe is killed by a signal, as the deadline would; its second answers. The
      // first check meets the timeout and the second, asking again, meets the answer.
      console.log(JSON.stringify({ first: await checkOrgchartDataset(dataset), second: await checkOrgchartDataset(dataset) }));
    `);
    expect(outcome['first']).toEqual({ outcome: 'check-failed', reason: 'teams-org did not answer its capability probe within 10 seconds' });
    expect(outcome['second']).toEqual({ outcome: 'dataset' });
  });

  test('a tool without `query` cannot check anything either, and is asked nothing about the file', () => {
    const corpus = writeProbeCorpus(FAKE_TOOL_WITHOUT_QUERY_SOURCE);
    const outcome = runProbe<Record<string, unknown>>(corpus, `${corpus.fakeToolDirectory}${delimiter}${process.env['PATH'] ?? ''}`, `
      console.log(JSON.stringify({ check: await checkOrgchartDataset(${JSON.stringify(corpus.datasetFile)}) }));
    `);
    expect(outcome['check']).toMatchObject({ outcome: 'tool-unavailable', tool: { state: 'unsupported', version: '1.0.0' } });
    const invocations = readFileSync(corpus.invocationLog, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as string[]);
    expect(invocations).toEqual([['query', 'person', '--json'], ['--version']]);
    expect(JSON.stringify(outcome)).not.toContain(dirname(corpus.datasetFile));
  });
});
