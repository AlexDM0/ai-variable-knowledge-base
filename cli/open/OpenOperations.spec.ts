/**
 * The operations `vkb open` builds itself: opening a document, the session, and the refusals made
 * before a command is entered. Runs in a subprocess because `lib/platform/Paths.ts` resolves the
 * working directory at module load; the opener is a recorder, so nothing is opened on this machine.
 */
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile
} from 'fs/promises';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';

import { commandModulePath } from '../../lib/tooling/dev/LibraryModule';

const PROBE_SOURCE = [
  `import { createOpenOperations } from ${JSON.stringify(commandModulePath('open/OpenOperations.ts'))};`,
  `import { NO_SOURCE_CONFIGURED_REFUSAL } from ${JSON.stringify(commandModulePath('sync/SyncCommand.ts'))};`,
  '',
  'const spawnedCommands = [];',
  'const operations = createOpenOperations({',
  '  searchHandler: async () => { throw new Error("this probe never searches"); },',
  '  coverageDensePortFor: async () => ({ port: null, fallback: "disabled" }),',
  '  runningModel: null,',
  '  denseUnavailableReason: "this corpus has embedding_model: none",',
  '  spawnOpener: (command) => { spawnedCommands.push(command); },',
  '});',
  '',
  // A throw that is not a refusal has no status, and is reported as null.
  'async function outcomeOf(work) {',
  '  try {',
  '    return { answer: await work() };',
  '  } catch (error) {',
  '    return { status: error?.status ?? null, message: String(error?.message ?? error) };',
  '  }',
  '}',
  '',
  'const outcomes = {',
  '  opened: await outcomeOf(() => operations.openDocument("Finance/budget note.docx")),',
  // Decomposed, as a macOS file dialog can spell it; the working copy holds it composed.
  '  openedDecomposed: await outcomeOf(() => operations.openDocument("Finance/cafe\\u0301 notes.docx")),',
  '  parentTraversal: await outcomeOf(() => operations.openDocument("../outside.txt")),',
  '  absoluteOutside: await outcomeOf(() => operations.openDocument(process.env["VKB_TEST_OUTSIDE_FILE"])),',
  '  symlinkOut: await outcomeOf(() => operations.openDocument("Finance/link to outside.txt")),',
  '  missing: await outcomeOf(() => operations.openDocument("Finance/nothing here.docx")),',
  '  folder: await outcomeOf(() => operations.openDocument("Finance")),',
  '  sourceRoot: await outcomeOf(() => operations.setConfigKey("source_root", "/tmp")),',
  '  sync: await outcomeOf(() => operations.runSync({ mode: "full", acceptDeletions: false }, () => {})),',
  '  session: await outcomeOf(() => operations.session()),',
  '};',
  'console.log(JSON.stringify({ outcomes, spawnedCommands, noSourceRefusal: NO_SOURCE_CONFIGURED_REFUSAL }));',
  '',
].join('\n');

interface Outcome {
  answer?:  unknown;
  status?:  number | null;
  message?: string;
}

interface ProbeReport {
  outcomes:        Record<string, Outcome>;
  spawnedCommands: string[][];
  noSourceRefusal: string;
}

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

interface ProbeRun {
  report:           ProbeReport;
  corpusDirectory:  string;
  privateHome:      string;
  outsideDirectory: string;
}

async function runProbe(): Promise<ProbeRun> {
  const corpusDirectory = await mkdtemp(join(tmpdir(), 'vkb-open-operations-'));
  const privateHome = await mkdtemp(join(tmpdir(), 'vkb-open-operations-home-'));
  const outsideDirectory = await mkdtemp(join(tmpdir(), 'vkb-open-operations-outside-'));
  temporaryDirectories.push(corpusDirectory, privateHome, outsideDirectory);

  await mkdir(join(corpusDirectory, '.vkb'), { recursive: true });
  await writeFile(
    join(corpusDirectory, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Open Operations Corpus', content_language: 'en', embedding_model: 'none' }),
  );
  const financeFolder = join(corpusDirectory, '01 - Sources', 'Finance');
  await mkdir(financeFolder, { recursive: true });
  await writeFile(join(financeFolder, 'budget note.docx'), 'binary-ish placeholder');
  await writeFile(join(financeFolder, 'café notes.docx'), 'binary-ish placeholder');
  const outsideFile = join(outsideDirectory, 'outside.txt');
  await writeFile(outsideFile, 'a file that is no part of any corpus');
  await symlink(outsideFile, join(financeFolder, 'link to outside.txt'));

  const probePath = join(corpusDirectory, 'open-operations-probe.ts');
  await writeFile(probePath, PROBE_SOURCE);
  const probeProcess = Bun.spawn(['bun', 'run', probePath], {
    env: {
      ...process.env,
      VKB_WORK_ROOT:         corpusDirectory,
      VKB_HOME:              privateHome,
      VKB_TEST_OUTSIDE_FILE: outsideFile,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(probeProcess.stdout).text(),
    new Response(probeProcess.stderr).text(),
    probeProcess.exited,
  ]);
  if (exitCode !== 0) throw new Error(`the open-operations probe exited with ${exitCode}:\n${standardError}`);
  const lastLine = standardOutput.trimEnd().split('\n').at(-1) ?? '';
  try {
    return {
      report: JSON.parse(lastLine) as ProbeReport, corpusDirectory, privateHome, outsideDirectory
    };
  } catch {
    throw new Error(`the open-operations probe printed no JSON on its last line:\n${standardOutput}\n${standardError}`);
  }
}

describe('the operations vkb open builds itself', async () => {
  const run = await runProbe();
  const { outcomes, spawnedCommands } = run.report;

  test('a working-copy document is handed to the opener, by its working-copy path, and answered by its corpus path', () => {
    expect(outcomes['opened']).toEqual({ answer: { opened: 'Finance/budget note.docx' } });
    expect(outcomes['openedDecomposed']).toEqual({ answer: { opened: 'Finance/café notes.docx' } });
    expect(spawnedCommands.length, 'one spawn per document opened, and none for a refusal').toBe(2);
    for (const command of spawnedCommands) {
      const openedFile = command.at(-1) ?? '';
      expect(openedFile.startsWith(join(run.corpusDirectory, '01 - Sources')), `${openedFile} is a working-copy file`).toBe(true);
    }
  });

  test('a path that leaves the working copy is a 400, however it leaves', () => {
    for (const name of ['parentTraversal', 'absoluteOutside', 'symlinkOut']) {
      expect(outcomes[name]?.status, `${name}: ${JSON.stringify(outcomes[name])}`).toBe(400);
    }
  });

  test('a path naming no file is a 404, and a folder is not a file', () => {
    expect(outcomes['missing']?.status).toBe(404);
    expect(outcomes['folder']?.status, 'a folder would open a file manager, which this route never does').toBe(404);
  });

  test('no refusal echoes a path outside the working copy', () => {
    const refusals = JSON.stringify([outcomes['absoluteOutside'], outcomes['symlinkOut'], outcomes['parentTraversal']]);
    expect(refusals).not.toContain(run.outsideDirectory);
  });

  test('source_root is refused by the operation itself', () => {
    expect(outcomes['sourceRoot']?.status).toBe(400);
    expect(outcomes['sourceRoot']?.message).toContain('Sources tab');
  });

  test('sync on a corpus with no source is a 409 before the command is entered, and writes no private config', async () => {
    expect(outcomes['sync']).toEqual({ status: 409, message: run.report.noSourceRefusal });
    const privateFiles = await readdir(run.privateHome, { recursive: true });
    expect(privateFiles.filter((fileName) => String(fileName).endsWith('config.json'))).toEqual([]);
  });

  test('the session names the corpus and why dense retrieval is off, and carries no path', () => {
    const session = outcomes['session']?.answer as {
      corpusName:      string;
      contentLanguage: string;
      dense:           { state: string; model: string | null; reason: string };
      tools:           Record<string, unknown>;
      tabs:            string[];
    };
    expect(session.corpusName).toBe('Open Operations Corpus');
    expect(session.contentLanguage).toBe('en');
    expect(session.dense).toEqual({ state: 'unavailable', model: null, reason: 'this corpus has embedding_model: none' });
    expect(Object.keys(session.tools).sort()).toEqual(['llamaServer', 'orgTool', 'pdftoppm', 'soffice']);
    const { orgTool, ...foundOrNot } = session.tools;
    for (const found of Object.values(foundOrNot)) expect(typeof found).toBe('boolean');
    expect(['absent', 'unsupported', 'available']).toContain(String(orgTool));
    expect(session.tabs.length).toBeGreaterThan(0);
    expect(JSON.stringify(session)).not.toContain(run.corpusDirectory);
  });
});
