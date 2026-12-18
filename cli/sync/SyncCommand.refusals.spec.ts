// Each case runs in a probe process with a private home. The probe's stdin answers the first-source
// prompt with a missing path, so a prompt that must not run ends in a 400 instead of a hang.
import { chmod }        from 'fs/promises';
import { join }         from 'path';
import { expect, test } from 'bun:test';

import { withScratchCorpus }            from '../../lib/tooling/dev/CompileScratchCorpus';
import { commandModulePath }            from '../../lib/tooling/dev/LibraryModule';
import { NO_SOURCE_CONFIGURED_REFUSAL } from './SyncCommand';

const PROJECT_ID = 'sync-refusal-probe';
const FIRST_SOURCE_QUESTION = 'Source directory to index';

interface SyncProbeReport {
  outcome:        'returned' | { name: string; status: number | null; message: string };
  standardOutput: string;
}

async function runSyncProbe(sources: object[], syncOptions: Record<string, boolean>): Promise<SyncProbeReport> {
  return withScratchCorpus({ config: { project_id: PROJECT_ID } }, async (workingDirectory) => {
    const privateHome = join(workingDirectory, 'private-home');
    await Bun.write(join(privateHome, PROJECT_ID, 'config.json'), JSON.stringify({ work_root: workingDirectory, sources }));
    const probePath = join(workingDirectory, 'sync-refusal-probe.ts');
    await Bun.write(
      probePath,
      [
        `import { runSync } from ${JSON.stringify(commandModulePath('sync/SyncCommand.ts'))};`,
        'let outcome: unknown = "returned";',
        'try {',
        `  await runSync(${JSON.stringify(syncOptions)});`,
        '} catch (error) {',
        '  outcome = { name: (error as Error).name, status: (error as { status?: number }).status ?? null, message: (error as Error).message };',
        '}',
        'console.log(JSON.stringify({ outcome }));',
      ].join('\n'),
    );
    const probe = Bun.spawn(['bun', 'run', probePath], {
      env:    { ...process.env, VKB_WORK_ROOT: workingDirectory, VKB_HOME: privateHome },
      stdin:  'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    probe.stdin.write(`${join(workingDirectory, 'no-such-source-directory')}\n`);
    await probe.stdin.end();
    const [standardOutput, standardError, exitCode] = await Promise.all([
      new Response(probe.stdout).text(),
      new Response(probe.stderr).text(),
      probe.exited,
    ]);
    // A refusal that exited instead of throwing ends the probe before it prints.
    if (exitCode !== 0) throw new Error(`the sync probe exited with ${exitCode}:\n${standardOutput}\n${standardError}`);
    const lastLine = standardOutput.trimEnd().split('\n').at(-1) ?? '';
    return { outcome: (JSON.parse(lastLine) as { outcome: SyncProbeReport['outcome'] }).outcome, standardOutput };
  });
}

const PAGE_SYNC = {
  dryRun: false, noCopy: false, acceptDeletions: false, mirrorOnly: false, allowPrompt: false,
};

test('a sync that may not prompt refuses an empty source list with a 409, and never asks', async () => {
  const report = await runSyncProbe([], PAGE_SYNC);
  expect(report.outcome).toEqual({ name: 'OperationRefusal', status: 409, message: NO_SOURCE_CONFIGURED_REFUSAL });
  expect(report.standardOutput).not.toContain(FIRST_SOURCE_QUESTION);
});

test('org charts alone are refused before any prompt, from the terminal too — answering it would replace the chart', async () => {
  const report = await runSyncProbe([{ kind: 'orgchart', path: '/nowhere/example-organogram.json', mount: 'organogram' }], { ...PAGE_SYNC, allowPrompt: true });
  expect(report.outcome).toMatchObject({ name: 'OperationRefusal', status: 409 });
  expect((report.outcome as { message: string }).message).toStartWith('No folder source configured');
  expect(report.standardOutput).not.toContain(FIRST_SOURCE_QUESTION);
});

test('a flag combination the command refuses is thrown with the command\'s words, not exited on', async () => {
  const report = await runSyncProbe([], { ...PAGE_SYNC, mirrorOnly: true, noCopy: true });
  expect(report.outcome).toMatchObject({ name: 'OperationRefusal', status: 400 });
  expect((report.outcome as { message: string }).message).toStartWith('--mirror-only cannot be combined with --no-copy');
});

/** Whether this process ignores mode bits, which would defeat the `chmod 000` case. */
function runningAsRoot(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

// `--mirror-only`: step 1 is all that is measured, so no venv is needed.
test.skipIf(runningAsRoot())('a source this machine cannot read is skipped, and the sources beside it are mirrored', async () => {
  await withScratchCorpus({ config: { project_id: PROJECT_ID } }, async (workingDirectory) => {
    const lockedShareParent = join(workingDirectory, 'sources', 'Locked share');
    const lockedSource = join(lockedShareParent, 'Strategie');
    const readableSource = join(workingDirectory, 'sources', 'Finance');
    await Bun.write(join(lockedSource, 'Strategisch kader.txt'), 'Nothing of this may reach the working copy.\n');
    await Bun.write(join(readableSource, 'Kwartaalbegroting.txt'), 'The Example Agency quarterly budget.\n');
    const privateHome = join(workingDirectory, 'private-home');
    await Bun.write(
      join(privateHome, PROJECT_ID, 'config.json'),
      JSON.stringify({
        work_root: workingDirectory,
        sources:   [
          { kind: 'folder', path: lockedSource, mount: 'Strategie' },
          { kind: 'folder', path: readableSource, mount: 'Finance' },
        ],
      }),
    );
    const probePath = join(workingDirectory, 'sync-locked-source-probe.ts');
    await Bun.write(
      probePath,
      [
        `import { runSync } from ${JSON.stringify(commandModulePath('sync/SyncCommand.ts'))};`,
        'let outcome: unknown = "returned";',
        'try {',
        `  await runSync(${JSON.stringify({ ...PAGE_SYNC, mirrorOnly: true })});`,
        '} catch (error) {',
        '  outcome = { name: (error as Error).name, status: (error as { status?: number }).status ?? null, message: (error as Error).message };',
        '}',
        'console.log(JSON.stringify({ outcome }));',
      ].join('\n'),
    );

    await chmod(lockedShareParent, 0o000);
    let standardOutput = '';
    let outcome: unknown = null;
    try {
      const probe = Bun.spawn(['bun', 'run', probePath], {
        env:    { ...process.env, VKB_WORK_ROOT: workingDirectory, VKB_HOME: privateHome },
        stdin:  'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [output, standardError, exitCode] = await Promise.all([
        new Response(probe.stdout).text(),
        new Response(probe.stderr).text(),
        probe.exited,
      ]);
      if (exitCode !== 0) throw new Error(`the mirror probe exited with ${exitCode}:\n${output}\n${standardError}`);
      standardOutput = output;
      ({ outcome } = JSON.parse(output.trimEnd().split('\n').at(-1) ?? '') as { outcome: unknown });
    } finally {
      // Restored whatever happened, or the scratch corpus cannot be removed.
      await chmod(lockedShareParent, 0o755).catch(() => undefined);
    }

    expect(outcome, 'one locked share is not a plan to refuse').toBe('returned');
    expect(standardOutput, 'it is reported per source, in the mirror step').toContain('⚠ Strategie/ unreachable — skipped, its copy is left exactly as it is.');
    expect(standardOutput, 'and the source beside it is mirrored as usual').toContain('Finance/ ');
    expect(standardOutput, 'never a recursion, which is a different mistake with a different remedy').not.toContain('would recurse');
    expect(standardOutput).not.toContain('Cannot mirror');

    const mirroredFinance = join(workingDirectory, '01 - Sources', 'Finance', 'Kwartaalbegroting.txt');
    expect(await Bun.file(mirroredFinance).exists(), 'the readable source really was copied').toBe(true);
    expect(await Bun.file(join(workingDirectory, '01 - Sources', 'Strategie', 'Strategisch kader.txt')).exists()).toBe(false);
  });
}, 60_000);
