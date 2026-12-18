// The commit lands mid-run through a tool root of our own whose `.venv/bin/python` moves a prepared labels
// file into place as `py/sync.py` starts (`VKB_TOOL_ROOT`). POSIX only: the script is `sh`.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';

import { IS_WINDOWS }                              from '../../lib/platform/Platform';
import { TOOL_ROOT }                               from '../../lib/platform/ToolRoot';
import { runVkb, type VkbCommandResult }           from '../../lib/tooling/dev/CliProcess';
import { pythonVenvIsAvailable, TEST_VENV_PYTHON } from '../../lib/tooling/dev/TestPythonVenv';

const PYTHON_IS_AVAILABLE = pythonVenvIsAvailable('SyncCommand.labelsDuringSync.spec.ts', 'skipped the sync a label commit lands in');

/** One `.docx` holding one sentence, so the two documents hash apart and a rename is found by its hash. */
const WRITE_DOCX_PROGRAM = [
  'import sys',
  'from docx import Document',
  'document = Document()',
  'document.add_paragraph(sys.argv[2])',
  'document.save(sys.argv[1])',
].join('\n');

let temporaryRoot = '';
let workRoot = '';
let vkbHome = '';
let sourceRoot = '';

/** A labels file as a commit writes one: all four keys, blacklist, nothing rated. */
function labelsFileHolding(labels: Record<string, 'data' | 'ignored'>): string {
  const labelsFileContents = {
    mode: 'blacklist', labels, reliabilityMode: 'opt-out', reliability: {}
  };
  return `${JSON.stringify(labelsFileContents, null, 2)}\n`;
}

function runVkbInCorpus(commandArguments: readonly string[], environment: Record<string, string> = {}): Promise<VkbCommandResult> {
  return runVkb(commandArguments, {
    workingDirectory: workRoot,
    environment:      { VKB_HOME: vkbHome, VKB_TEST_SKIP_RENDERING: '1', ...environment },
  });
}

function knowledgeBasePath(...segments: string[]): string {
  return join(workRoot, '02 - Knowledgebase', ...segments);
}

function writeDocx(relativePath: string, sentence: string): void {
  const written = Bun.spawnSync([TEST_VENV_PYTHON, '-c', WRITE_DOCX_PROGRAM, join(sourceRoot, relativePath), sentence]);
  if ((written.exitCode ?? 1) !== 0) throw new Error(`fixture .docx generation failed: ${written.stderr.toString()}`);
}

/** The interpreter the sync spawns: the first time it runs `py/sync.py` with the marker present, it commits the labels. */
function pythonThatCommitsLabelsAsSyncStarts(paths: { marker: string; committedLabels: string; labelsFile: string }): string {
  return [
    '#!/bin/sh',
    `if [ "$(basename "$1")" = "sync.py" ] && [ -f '${paths.marker}' ]; then`,
    `  mv '${paths.committedLabels}' '${paths.labelsFile}'`,
    `  rm '${paths.marker}'`,
    'fi',
    `exec '${TEST_VENV_PYTHON}' "$@"`,
    '',
  ].join('\n');
}

/** A checkout of its own: every entry of the real one linked in, and `.venv/bin/python` the script given. */
function toolRootWithPython(pythonScript: string): string {
  const toolRoot = join(temporaryRoot, 'tool');
  mkdirSync(join(toolRoot, '.venv', 'bin'), { recursive: true });
  for (const entryName of readdirSync(TOOL_ROOT)) {
    if (entryName !== '.venv') symlinkSync(join(TOOL_ROOT, entryName), join(toolRoot, entryName));
  }
  const pythonPath = join(toolRoot, '.venv', 'bin', 'python');
  writeFileSync(pythonPath, pythonScript);
  chmodSync(pythonPath, 0o755);
  return toolRoot;
}

beforeEach(async () => {
  temporaryRoot = mkdtempSync(join(tmpdir(), 'vkb-labels-during-sync-'));
  workRoot = join(temporaryRoot, 'work');
  vkbHome = join(temporaryRoot, 'home');
  sourceRoot = join(temporaryRoot, 'source');
  if (!PYTHON_IS_AVAILABLE || IS_WINDOWS) return;

  mkdirSync(join(sourceRoot, 'Keep'), { recursive: true });
  mkdirSync(join(sourceRoot, 'Other'), { recursive: true });
  writeDocx('Keep/report.docx', 'The Example Agency report a sync renames.');
  writeDocx('Other/notes.docx', 'The Example Agency notes a label commit withdraws.');

  mkdirSync(join(workRoot, '.vkb'), { recursive: true });
  writeFileSync(join(workRoot, '.vkb', 'config.json'), JSON.stringify({ corpus_name: 'Labels during sync', content_language: 'en' }, null, 2));
  // An exact label on the document that will be renamed, so the rename has an entry to move.
  writeFileSync(join(workRoot, '.vkb', 'labels.json'), labelsFileHolding({ 'Keep/report.docx': 'data' }));
  expect((await runVkbInCorpus(['config', 'set-source', sourceRoot])).exitCode).toBe(0);
});

afterEach(() => {
  if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true });
});

describe('a label commit made while vkb sync runs', () => {
  test.skipIf(!PYTHON_IS_AVAILABLE || IS_WINDOWS)('survives the rename migration, and is what the sync enforces', async () => {
    const firstSync = await runVkbInCorpus(['sync']);
    expect(firstSync.exitCode).toBe(0);
    expect(existsSync(knowledgeBasePath('summaries', 'Other', 'notes.json'))).toBe(true);
    expect(existsSync(knowledgeBasePath('_extracted', 'Other', 'notes.docx'))).toBe(true);

    const labelsFilePath = join(workRoot, '.vkb', 'labels.json');
    const committedLabelsPath = join(temporaryRoot, 'committed-labels.json');
    const markerPath = join(temporaryRoot, 'a-commit-lands-in-the-next-sync');
    writeFileSync(committedLabelsPath, labelsFileHolding({ 'Keep/report.docx': 'data', Other: 'ignored' }));
    writeFileSync(markerPath, '');
    const toolRoot = toolRootWithPython(pythonThatCommitsLabelsAsSyncStarts({ marker: markerPath, committedLabels: committedLabelsPath, labelsFile: labelsFilePath }));
    renameSync(join(sourceRoot, 'Keep', 'report.docx'), join(sourceRoot, 'Keep', 'report v2.docx'));

    const secondSync = await runVkbInCorpus(['sync'], { VKB_TOOL_ROOT: toolRoot });
    expect(secondSync.exitCode).toBe(0);
    // The commit landed after the first read and before the migration.
    expect(existsSync(markerPath)).toBe(false);
    expect(secondSync.standardOutput).toContain('label moved');

    const labelsAfterSync = JSON.parse(readFileSync(labelsFilePath, 'utf8')) as { labels: Record<string, string> };
    expect(labelsAfterSync.labels).toEqual({ 'Keep/report v2.docx': 'data', Other: 'ignored' });
    // Swept by the file as the migration left it, not by the copy loaded before the commit.
    expect(existsSync(knowledgeBasePath('summaries', 'Other', 'notes.json'))).toBe(false);
    expect(existsSync(knowledgeBasePath('_extracted', 'Other', 'notes.docx'))).toBe(false);
  });
});
