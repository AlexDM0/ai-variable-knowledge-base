/**
 * After `vkb new`, the batch fan-out script is inside the working directory, where Claude Code's
 * runner can read it. Drives the real binary, since `lib/platform/Paths.ts` freezes the working
 * directory at module load.
 */
import { existsSync, readFileSync } from 'fs';
import { mkdtemp, rm }              from 'fs/promises';
import { tmpdir }                   from 'os';
import { basename, join }           from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import { BATCH_WORKFLOW_SCRIPT_SOURCE, TOOL_ROOT } from '../platform/ToolRoot';

const INSTALLED_RELATIVE_PATH = join('.vkb', 'process-batch.workflow.js');
const createdWorkingDirectories: string[] = [];

async function runVkb(workingDirectory: string, ...args: string[]): Promise<{ standardOutput: string; exitCode: number }> {
  const started = Bun.spawn(['bun', join(TOOL_ROOT, 'vkb.ts'), ...args], {
    env:    { ...Bun.env, VKB_WORK_ROOT: workingDirectory },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [standardOutput, exitCode] = await Promise.all([new Response(started.stdout).text(), started.exited]);
  return { standardOutput, exitCode };
}

async function createScratchCorpus(): Promise<string> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-batch-script-'));
  createdWorkingDirectories.push(workingDirectory);
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Scratch',
      content_language: 'en',
      docs_dir:         '01 - Sources',
      kb_dir:           '02 - Knowledgebase',
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-batch-script-test',
    }),
  );
  return workingDirectory;
}

afterAll(async () => {
  for (const workingDirectory of createdWorkingDirectories) await rm(workingDirectory, { recursive: true, force: true });
});

describe('the batch fan-out script in a working directory', () => {
  test('`vkb new` installs it, byte for byte, in a corpus that never had one', async () => {
    const workingDirectory = await createScratchCorpus();
    const installedPath = join(workingDirectory, INSTALLED_RELATIVE_PATH);
    expect(existsSync(installedPath)).toBe(false);

    const { exitCode } = await runVkb(workingDirectory, 'new');

    expect(exitCode).toBe(0);
    expect(existsSync(installedPath)).toBe(true);
    expect(readFileSync(installedPath, 'utf8')).toBe(readFileSync(BATCH_WORKFLOW_SCRIPT_SOURCE, 'utf8'));
  });

  test('a copy left behind by an older vkb is replaced, which is why the refresh is here at all', async () => {
    const workingDirectory = await createScratchCorpus();
    const installedPath = join(workingDirectory, INSTALLED_RELATIVE_PATH);
    // A script from a vkb whose CLI has since moved.
    await Bun.write(installedPath, '// an older vkb shipped this\n');

    await runVkb(workingDirectory, 'new');

    expect(readFileSync(installedPath, 'utf8')).toBe(readFileSync(BATCH_WORKFLOW_SCRIPT_SOURCE, 'utf8'));
  });

  test('`vkb new --json` publishes the path, and it names a file that exists', async () => {
    const workingDirectory = await createScratchCorpus();

    const { standardOutput } = await runVkb(workingDirectory, 'new', '--json');
    const worklist = JSON.parse(standardOutput) as { batchWorkflowScriptPath: string };

    expect(basename(worklist.batchWorkflowScriptPath)).toBe('process-batch.workflow.js');
    expect(existsSync(worklist.batchWorkflowScriptPath)).toBe(true);
    expect(readFileSync(worklist.batchWorkflowScriptPath, 'utf8')).toBe(readFileSync(BATCH_WORKFLOW_SCRIPT_SOURCE, 'utf8'));
  });

  test('installing it prints nothing into the JSON a caller pipes into jq', async () => {
    const workingDirectory = await createScratchCorpus();

    // The first run writes the file, so its output is the one that could carry a progress line.
    const firstRun = await runVkb(workingDirectory, 'new', '--json');
    expect(() => JSON.parse(firstRun.standardOutput)).not.toThrow();

    const secondRun = await runVkb(workingDirectory, 'new', '--json');
    expect(JSON.parse(secondRun.standardOutput)).toEqual(JSON.parse(firstRun.standardOutput));
  });
});
