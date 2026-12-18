// A probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
// The source folders carry distinctive names so a leaked path, resolved path or fragment is caught.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir }          from 'os';
import { delimiter, join } from 'path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';
import type {
  OrgchartDescription,
  OrgchartsDescription,
  OrgchartToolDescription,
  OrgchartToolJson
} from '../../lib/corpus/Orgchart';
import { deriveProjectId }         from '../../lib/platform/ProjectId';
import { installFakeOrgchartTool } from '../../lib/tooling/dev/FakeOrgchartTool';
import { commandModulePath }       from '../../lib/tooling/dev/LibraryModule';
import type {
  JsonValue,
  OrgchartsResponse,
  OrgchartStatus,
  OrgchartToolStatus
} from '../../lib/ui/Contracts';

let scratchRoot = '';

beforeEach(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'vkb-source-data-test-'));
});

afterEach(() => {
  if (scratchRoot) rmSync(scratchRoot, { recursive: true, force: true });
});

interface ProbeAnswer {
  answer?:  unknown;
  refused?: { status: number; message: string };
}

describe('sourceList, addSource and removeSource', () => {
  test('answer with mounts, kinds and sentences — and never with a configured path, refusals included', () => {
    const workRoot = join(scratchRoot, 'work');
    const vkbHome = join(scratchRoot, 'home');
    const folderSource = join(scratchRoot, 'Private Source Tree');
    const orgchartFile = join(scratchRoot, 'Private Exports', 'Example Agency org.json');
    // A file beside the graph: every rule but the org tool's own reading lets it through.
    const scriptBesideIt = join(scratchRoot, 'Private Exports', 'merge-duplicate-people.ts');
    const missingPath = join(scratchRoot, 'Private Nowhere', 'gone');
    mkdirSync(join(workRoot, '.vkb'), { recursive: true });
    writeFileSync(join(workRoot, '.vkb', 'config.json'), JSON.stringify({ corpus_name: 'Source data test corpus', content_language: 'en' }));
    mkdirSync(folderSource, { recursive: true });
    writeFileSync(join(folderSource, 'plan.txt'), 'The plan.\n');
    mkdirSync(join(scratchRoot, 'Private Exports'), { recursive: true });
    writeFileSync(orgchartFile, '{"nodes":[],"edges":[]}\n');
    writeFileSync(scriptBesideIt, '#!/usr/bin/env bun\nconsole.log("not a dataset");\n');
    mkdirSync(join(vkbHome, deriveProjectId(workRoot)), { recursive: true });
    const fakeToolDirectory = installFakeOrgchartTool(join(scratchRoot, 'fake-teams-org'));

    const probeFile = join(scratchRoot, 'source-data-probe.ts');
    writeFileSync(probeFile, `
      import { addSource, removeSource, sourceList } from ${JSON.stringify(commandModulePath('source/SourceCommand.ts'))};
      const paths = JSON.parse(process.env.PROBE_PATHS);
      async function attempt(run) {
        try { return { answer: await run() }; }
        catch (error) { return { refused: { status: error.status, message: error.message } }; }
      }
      const answers = [];
      answers.push(await attempt(() => sourceList()));
      answers.push(await attempt(() => addSource({ kind: 'folder', path: paths.folder, mount: 'vendor' })));
      answers.push(await attempt(() => addSource({ kind: 'orgchart', path: paths.orgchart, mount: 'people' })));
      answers.push(await attempt(() => addSource({ kind: 'orgchart', path: paths.script, mount: 'script' })));
      answers.push(await attempt(() => sourceList()));
      answers.push(await attempt(() => addSource({ kind: 'folder', path: paths.missing, mount: 'elsewhere' })));
      answers.push(await attempt(() => addSource({ kind: 'orgchart', path: paths.folder, mount: 'wrong' })));
      answers.push(await attempt(() => addSource({ kind: 'folder', path: paths.orgchart, mount: 'wrong' })));
      answers.push(await attempt(() => addSource({ kind: 'folder', path: paths.folder, mount: 'VENDOR' })));
      answers.push(await attempt(() => removeSource('people', true)));
      answers.push(await attempt(() => removeSource('vendor', false)));
      answers.push(await attempt(() => removeSource('vendor', false)));
      console.log(JSON.stringify(answers));
    `);
    const probe = Bun.spawnSync([process.execPath, 'run', probeFile], {
      cwd: scratchRoot,
      env: {
        ...process.env,
        VKB_WORK_ROOT: workRoot,
        VKB_HOME:      vkbHome,
        // The fake first, whatever this machine has installed: the attach asks the tool to read the file.
        PATH:          `${fakeToolDirectory}${delimiter}${process.env['PATH'] ?? ''}`,
        PROBE_PATHS:   JSON.stringify({
          folder: folderSource, orgchart: orgchartFile, script: scriptBesideIt, missing: missingPath 
        }),
      },
    });
    if (probe.exitCode !== 0) throw new Error(`the source-data probe exited with ${probe.exitCode}:\n${probe.stderr.toString()}`);
    const serialized = probe.stdout.toString().trimEnd().split('\n').at(-1) ?? '';
    const answers = JSON.parse(serialized) as ProbeAnswer[];

    for (const forbidden of [
      folderSource,
      realpathSync(folderSource),
      orgchartFile,
      realpathSync(orgchartFile),
      missingPath,
      'Private Source Tree',
      'Private Exports',
      'Private Nowhere',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    expect(answers[0]).toEqual({ answer: { sources: [] } });
    expect(answers[1]!.answer).toMatchObject({ mount: 'vendor' });
    expect(answers[2]!.answer).toMatchObject({ mount: 'people' });
    expect(answers[3]!.refused).toMatchObject({ status: 400 });
    expect(answers[3]!.refused!.message).toContain('cannot read the file as a dataset (DATASET_UNREADABLE)');
    expect(answers[4]).toEqual({
      answer: {
        sources: [
          { mount: 'vendor', kind: 'folder', reachable: true },
          { mount: 'people', kind: 'orgchart', reachable: true },
        ],
      },
    });
    // Nothing at the path, an org chart that is a folder, a folder that is a file, a colliding mount.
    expect(answers.slice(5, 9).map((answer) => answer.refused?.status)).toEqual([404, 400, 400, 409]);
    expect(answers[8]!.refused!.message).toContain('same folder');
    expect(answers[9]!.answer).toMatchObject({ mount: 'people' });
    expect(answers[10]!.answer).toMatchObject({ mount: 'vendor' });
    expect(answers[11]!.refused?.status).toBe(404);
  });

  test('an org chart is not attached on a machine whose tool cannot read it — refused with 412, nothing written, no path', () => {
    const workRoot = join(scratchRoot, 'work');
    const vkbHome = join(scratchRoot, 'home');
    const orgchartFile = join(scratchRoot, 'Private Exports', 'Example Agency org.json');
    mkdirSync(join(workRoot, '.vkb'), { recursive: true });
    writeFileSync(join(workRoot, '.vkb', 'config.json'), JSON.stringify({ corpus_name: 'Source data test corpus', content_language: 'en' }));
    mkdirSync(join(scratchRoot, 'Private Exports'), { recursive: true });
    writeFileSync(orgchartFile, '{"nodes":[],"edges":[]}\n');
    mkdirSync(join(vkbHome, deriveProjectId(workRoot)), { recursive: true });
    const emptySearchPath = join(scratchRoot, 'empty-bin');
    mkdirSync(emptySearchPath);

    const probeFile = join(scratchRoot, 'source-data-no-tool-probe.ts');
    writeFileSync(probeFile, `
      import { addSource, sourceList } from ${JSON.stringify(commandModulePath('source/SourceCommand.ts'))};
      async function attempt(run) {
        try { return { answer: await run() }; }
        catch (error) { return { refused: { status: error.status, message: error.message } }; }
      }
      const attached = await attempt(() => addSource({ kind: 'orgchart', path: process.env.PROBE_ORGCHART, mount: 'people' }));
      console.log(JSON.stringify({ attached, listed: await sourceList() }));
    `);
    const probe = Bun.spawnSync([process.execPath, 'run', probeFile], {
      cwd: scratchRoot,
      env: {
        ...process.env,
        VKB_WORK_ROOT:  workRoot,
        VKB_HOME:       vkbHome,
        PATH:           emptySearchPath,
        PROBE_ORGCHART: orgchartFile,
      },
    });
    if (probe.exitCode !== 0) throw new Error(`the no-tool probe exited with ${probe.exitCode}:\n${probe.stderr.toString()}`);
    const serialized = probe.stdout.toString().trimEnd().split('\n').at(-1) ?? '';
    const outcome = JSON.parse(serialized) as { attached: ProbeAnswer; listed: unknown };

    expect(outcome.attached.refused).toMatchObject({ status: 412 });
    expect(outcome.attached.refused!.message).toContain('this machine cannot run that check');
    expect(outcome.attached.refused!.message).toContain('teams-org is not installed on this machine');
    expect(outcome.listed).toEqual({ sources: [] });
    expect(serialized).not.toContain('Private Exports');
    expect(serialized).not.toContain(orgchartFile);
    const privateConfig = join(vkbHome, deriveProjectId(workRoot), 'config.json');
    if (existsSync(privateConfig)) expect(readFileSync(privateConfig, 'utf8')).not.toContain('orgchart');
  });
});

// `bun run typecheck` fails the moment the library's structural twins and the contracts diverge.
describe('the org-chart twins', () => {
  test('are the contracts\' shapes, in the direction each caller needs', () => {
    const answersTheOrgchartsRoute = (description: OrgchartsDescription): OrgchartsResponse => description;
    const answersTheStatusBlock = (description: OrgchartDescription): OrgchartStatus => description;
    const isAnOrgchartDescription = (status: OrgchartStatus): OrgchartDescription => status;
    const answersTheLookupRoute = (toolAnswer: OrgchartToolJson): JsonValue => toolAnswer;
    const isAToolAnswer = (value: JsonValue): OrgchartToolJson => value;
    const answersTheToolStatus = (description: OrgchartToolDescription): OrgchartToolStatus => description;
    const isAToolDescription = (status: OrgchartToolStatus): OrgchartToolDescription => status;
    expect([
      answersTheOrgchartsRoute, answersTheStatusBlock, isAnOrgchartDescription, answersTheLookupRoute, isAToolAnswer, answersTheToolStatus, isAToolDescription,
    ]).toHaveLength(7);
  });
});
