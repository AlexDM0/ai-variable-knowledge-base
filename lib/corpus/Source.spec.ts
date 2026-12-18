// The real CLI in a subprocess: the destructive cases live in the seam between `mirror()` and `py/sync.py`.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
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
import { deriveProjectId }         from '../platform/ProjectId';
import { TOOL_ROOT }               from '../platform/ToolRoot';
import { installFakeOrgchartTool } from '../tooling/dev/FakeOrgchartTool';
import { pythonVenvIsAvailable }   from '../tooling/dev/TestPythonVenv';

/** Only the blocks that sync need the venv, so the guard is per block. */
const PYTHON_IS_AVAILABLE = pythonVenvIsAvailable('Source.spec.ts', 'skipped the tests that sync');

let temporaryRoot = '';
let workRoot = '';
let vkbHome = '';
let firstSourceRoot = '';
let secondSourceRoot = '';

/** A block's own `PATH`, e.g. with a fake `teams-org` first. Bun is run by absolute path for that reason. */
let searchPath: string | null = null;

function runVkb(commandArguments: string[], stdin?: string): { stdout: string; exitCode: number } {
  const result = Bun.spawnSync([process.execPath, 'run', join(TOOL_ROOT, 'vkb.ts'), ...commandArguments], {
    env: {
      ...process.env, ...(searchPath === null ? {} : { PATH: searchPath }), VKB_WORK_ROOT: workRoot, VKB_HOME: vkbHome 
    },
    cwd: TOOL_ROOT,
    ...(stdin === undefined ? {} : { stdin: new TextEncoder().encode(stdin) }),
  });
  return { stdout: `${result.stdout.toString()}${result.stderr.toString()}`, exitCode: result.exitCode ?? 0 };
}

function privateConfigPath(): string {
  return join(vkbHome, deriveProjectId(workRoot), 'config.json');
}

function readPrivateConfigFile(): Record<string, unknown> {
  return JSON.parse(readFileSync(privateConfigPath(), 'utf8'));
}

/** Every manifest path that is not marked deleted — the corpus as the rest of vkb sees it. */
function activeManifestPaths(): string[] {
  const manifestFile = join(workRoot, '02 - Knowledgebase', 'manifest.json');
  if (!existsSync(manifestFile)) return [];
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as { files: Record<string, { status?: string }> };
  return Object.entries(manifest.files)
    .filter(([, record]) => record.status !== 'deleted')
    .map(([path]) => path)
    .sort();
}

beforeEach(() => {
  temporaryRoot = mkdtempSync(join(tmpdir(), 'vkb-sources-test-'));
  workRoot = join(temporaryRoot, 'work');
  vkbHome = join(temporaryRoot, 'home');
  firstSourceRoot = join(temporaryRoot, 'alpha');
  secondSourceRoot = join(temporaryRoot, 'beta');

  mkdirSync(firstSourceRoot, { recursive: true });
  mkdirSync(secondSourceRoot, { recursive: true });
  writeFileSync(join(firstSourceRoot, 'alpha.txt'), 'The alpha budget is EUR 2M.\n');
  writeFileSync(join(secondSourceRoot, 'beta.txt'), 'The beta timeline slips to Q3.\n');

  mkdirSync(join(workRoot, '.vkb'), { recursive: true });
  for (const directory of ['summaries', '_extracted', 'index']) {
    mkdirSync(join(workRoot, '02 - Knowledgebase', directory), { recursive: true });
  }
  writeFileSync(
    join(workRoot, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Sources test corpus', content_language: 'en' }, null, 2),
  );
});

afterEach(() => {
  if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true });
});

/** Write the pre-`sources` private config by hand, the way an existing corpus already has it. */
function writeLegacyPrivateConfig(): void {
  mkdirSync(join(vkbHome, deriveProjectId(workRoot)), { recursive: true });
  writeFileSync(privateConfigPath(), JSON.stringify({ work_root: workRoot, source_root: firstSourceRoot }, null, 2) + '\n');
}

describe('legacy single-source configs', () => {
  test.skipIf(!PYTHON_IS_AVAILABLE)('a source_root config still syncs, and its documents keep their unprefixed paths', () => {
    writeLegacyPrivateConfig();

    const synced = runVkb(['sync']);
    expect(synced.exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual(['alpha.txt']);
  });

  test('reading a legacy config does not rewrite it', () => {
    writeLegacyPrivateConfig();
    const before = readFileSync(privateConfigPath(), 'utf8');

    expect(runVkb(['status']).exitCode).toBe(0);
    expect(runVkb(['source', 'list']).exitCode).toBe(0);

    expect(readFileSync(privateConfigPath(), 'utf8')).toBe(before);
  });

  test('`source list` reports the migrated source as mounted at the copy root', () => {
    writeLegacyPrivateConfig();
    const listed = runVkb(['source', 'list']);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('(copy root)');
    expect(listed.stdout).not.toContain(firstSourceRoot);
  });
});

describe('the private config file', () => {
  test('keeps the legacy source_root key while the shape is still one root-mounted folder', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);

    const config = readPrivateConfigFile();
    expect(config['sources']).toEqual([{ kind: 'folder', path: firstSourceRoot, mount: '' }]);
    expect(config['source_root']).toBe(firstSourceRoot);
  });

  test('drops the legacy key once the shape outgrows it', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']).exitCode).toBe(0);

    const config = readPrivateConfigFile();
    expect(config['sources']).toHaveLength(2);
    expect(config['source_root']).toBeUndefined();
  });
});

describe('mount validation', () => {
  beforeEach(() => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
  });

  // The expected reason is asserted, not just the failure: each case is also rejectable for an unrelated reason.
  test.each([
    ['a path separator', 'nested/mount', 'single folder name'],
    ['a parent reference', '..', 'not a usable folder name'],
    ['a dot prefix, which the mirror and sync.py skip as hidden', '.archive', 'starts with a dot'],
  ])('rejects %s', (_description, mount, expectedReason) => {
    const added = runVkb(['source', 'add', secondSourceRoot, '--mount', mount]);
    expect(added.exitCode).toBe(1);
    expect(added.stdout).toContain(expectedReason);
  });

  test('rejects a mount that collides with an existing one only by case', () => {
    const thirdSourceRoot = join(temporaryRoot, 'gamma');
    mkdirSync(thirdSourceRoot, { recursive: true });
    expect(runVkb(['source', 'add', secondSourceRoot, '--mount', 'Vendor']).exitCode).toBe(0);

    const collided = runVkb(['source', 'add', thirdSourceRoot, '--mount', 'vendor']);
    expect(collided.exitCode).toBe(1);
    expect(collided.stdout).toContain('same folder');
  });

  test('rejects a source that overlaps another on disk', () => {
    const nestedSourceRoot = join(firstSourceRoot, 'nested');
    mkdirSync(nestedSourceRoot, { recursive: true });

    const added = runVkb(['source', 'add', nestedSourceRoot, '--mount', 'nested']);
    expect(added.exitCode).toBe(1);
    expect(added.stdout).toContain('overlap');
  });
});

describe('the root mount', () => {
  test.skipIf(!PYTHON_IS_AVAILABLE)('refuses a second source once the root-mounted one has indexed documents', () => {
    writeLegacyPrivateConfig();
    expect(runVkb(['sync']).exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual(['alpha.txt']);

    const added = runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']);
    expect(added.exitCode).toBe(1);
    expect(added.stdout).toContain('mounted at the root');
    expect(readPrivateConfigFile()['sources'] ?? []).toHaveLength(0);
  });

  test('re-mounts the root source automatically while nothing is indexed yet', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);

    const added = runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain('nothing is indexed yet');
    expect((readPrivateConfigFile()['sources'] as { mount: string }[]).map((source) => source.mount).sort()).toEqual(['alpha', 'vendor']);
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('multi-source sync', () => {
  beforeEach(() => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']).exitCode).toBe(0);
  });

  test('mirrors every source into its own mount, and the mount prefixes the document identity', () => {
    expect(runVkb(['sync']).exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
    expect(existsSync(join(workRoot, '01 - Sources', 'alpha', 'alpha.txt'))).toBe(true);
    expect(existsSync(join(workRoot, '01 - Sources', 'vendor', 'beta.txt'))).toBe(true);
  });

  test('a deletion in one source leaves the other mount alone', () => {
    expect(runVkb(['sync']).exitCode).toBe(0);
    rmSync(join(secondSourceRoot, 'beta.txt'));
    writeFileSync(join(secondSourceRoot, 'gamma.txt'), 'Replacement document.\n');

    expect(runVkb(['sync']).exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/gamma.txt']);
  });

  test('a second sync with nothing changed is a no-op', () => {
    expect(runVkb(['sync']).exitCode).toBe(0);
    const second = runVkb(['sync']);
    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain('No changes.');
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('a source that cannot be reached', () => {
  beforeEach(() => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']).exitCode).toBe(0);
    expect(runVkb(['sync']).exitCode).toBe(0);
  });

  test('is skipped rather than fatal, and none of its documents are marked deleted', () => {
    renameSync(secondSourceRoot, `${secondSourceRoot}-detached`);

    const synced = runVkb(['sync']);
    expect(synced.exitCode).toBe(0);
    expect(synced.stdout).toContain('unreachable');
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });

  test('keeps its documents even when its copy is gone too (the --skip-prefix path)', () => {
    // With the copy removed, the `--skip-prefix` exclusion is the only thing keeping the documents alive.
    renameSync(secondSourceRoot, `${secondSourceRoot}-detached`);
    rmSync(join(workRoot, '01 - Sources', 'vendor'), { recursive: true, force: true });

    const synced = runVkb(['sync']);
    expect(synced.exitCode).toBe(0);
    // py/sync.py's own counter: the mirror's warning is printed before py/sync.py runs.
    expect(synced.stdout).toContain('Left untouched (source not reached this run): 1');
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });

  test('fails the run when every source is unreachable', () => {
    renameSync(firstSourceRoot, `${firstSourceRoot}-detached`);
    renameSync(secondSourceRoot, `${secondSourceRoot}-detached`);

    const synced = runVkb(['sync']);
    expect(synced.exitCode).toBe(1);
    expect(synced.stdout).toContain('Every source is unreachable');
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('a source that is reachable but empty', () => {
  beforeEach(() => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']).exitCode).toBe(0);
    expect(runVkb(['sync']).exitCode).toBe(0);
    rmSync(join(secondSourceRoot, 'beta.txt'));
  });

  test('does not have its whole mount marked deleted by default', () => {
    const synced = runVkb(['sync']);
    expect(synced.exitCode).toBe(1);
    expect(synced.stdout).toContain('--accept-deletions');
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });

  test('records the deletions when they are explicitly accepted', () => {
    const synced = runVkb(['sync', '--accept-deletions']);
    expect(synced.exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt']);
  });

  test('is still guarded under --no-copy, after a refused run has emptied the copy', () => {
    // The first sync mirrors (emptying the copy) and only then refuses, so `--no-copy` must refuse too.
    expect(runVkb(['sync']).exitCode).toBe(1);
    expect(existsSync(join(workRoot, '01 - Sources', 'vendor', 'beta.txt'))).toBe(false);

    const synced = runVkb(['sync', '--no-copy']);
    expect(synced.exitCode).toBe(1);
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });

  test('is not fooled by an office lock file the mirror refuses to delete', () => {
    // `~$beta.txt` is never deleted from the copy, so it must not count as content.
    writeFileSync(join(workRoot, '01 - Sources', 'vendor', '~$beta.txt'), '');
    writeFileSync(join(workRoot, '01 - Sources', 'vendor', 'Thumbs.db'), '');

    const synced = runVkb(['sync']);
    expect(synced.exitCode).toBe(1);
    expect(synced.stdout).toContain('--accept-deletions');
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('a single root-mounted source that is emptied', () => {
  // A root mount: the emptied mount is the whole working copy, so py/sync.py's whole-copy guard applies too.
  beforeEach(() => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['sync']).exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual(['alpha.txt']);
    rmSync(join(firstSourceRoot, 'alpha.txt'));
  });

  test('refuses by default', () => {
    const synced = runVkb(['sync']);
    expect(synced.exitCode).toBe(1);
    expect(activeManifestPaths()).toEqual(['alpha.txt']);
  });

  test('--accept-deletions actually works, rather than hitting py/sync.py\'s own refusal', () => {
    // The flag is forwarded to py/sync.py too, or its own guard refuses the command this one advises.
    const synced = runVkb(['sync', '--accept-deletions']);
    expect(synced.exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual([]);
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('removing a source', () => {
  beforeEach(() => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']).exitCode).toBe(0);
    expect(runVkb(['sync']).exitCode).toBe(0);
  });

  test('leaves the copy and the manifest alone by default', () => {
    const removed = runVkb(['source', 'remove', 'vendor']);
    expect(removed.exitCode).toBe(0);
    const config = readPrivateConfigFile();
    expect((config['sources'] as { mount: string }[]).map((source) => source.mount)).toEqual(['alpha']);
    // A single source at a named mount: the legacy `source_root` echo must stay off.
    expect(config['source_root']).toBeUndefined();
    expect(existsSync(join(workRoot, '01 - Sources', 'vendor', 'beta.txt'))).toBe(true);
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });

  test('refuses --purge on the root mount, which would delete the whole working copy', () => {
    // Purging the root mount would remove the entire copy and leave no source to record the deletions.
    expect(runVkb(['source', 'remove', 'vendor']).exitCode).toBe(0);
    const purged = runVkb(['source', 'remove', '/', '--purge']);
    expect(purged.exitCode).toBe(1);
    expect(existsSync(join(workRoot, '01 - Sources', 'alpha', 'alpha.txt'))).toBe(true);
  });

  test('--purge deletes the copy, so the next sync records the deletions', () => {
    expect(runVkb(['source', 'remove', 'vendor', '--purge']).exitCode).toBe(0);
    expect(existsSync(join(workRoot, '01 - Sources', 'vendor'))).toBe(false);

    expect(runVkb(['sync']).exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt']);
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('guards on mounting at the copy root', () => {
  beforeEach(() => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']).exitCode).toBe(0);
    expect(runVkb(['sync']).exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });

  test('`config set-source` will not re-root a corpus organised under named mounts', () => {
    expect(runVkb(['source', 'remove', 'vendor']).exitCode).toBe(0);
    expect(runVkb(['source', 'remove', 'alpha']).exitCode).toBe(0);

    const reRooted = runVkb(['config', 'set-source', firstSourceRoot]);
    expect(reRooted.exitCode).toBe(1);
    expect(reRooted.stdout).toContain('--mount');
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });

  test('the first-source prompt will not re-root one either', () => {
    rmSync(privateConfigPath(), { force: true });

    const synced = runVkb(['sync']);
    expect(synced.exitCode).toBe(1);
    expect(activeManifestPaths()).toEqual(['alpha/alpha.txt', 'vendor/beta.txt']);
  });
});

/** The org chart source kind. Nothing here syncs, so no venv is needed. */
describe('org charts', () => {
  let orgchartFile = '';

  beforeEach(() => {
    orgchartFile = join(temporaryRoot, 'exports', 'Example Agency org.json');
    mkdirSync(join(temporaryRoot, 'exports'), { recursive: true });
    // The `{ nodes, edges }` shape the fake tool reads.
    writeFileSync(orgchartFile, '{"nodes":[{"id":"p-1","name":"Alex Example"}],"edges":[]}\n');
    searchPath = `${installFakeOrgchartTool(join(temporaryRoot, 'fake-teams-org'))}${delimiter}${process.env['PATH'] ?? ''}`;
  });

  afterEach(() => {
    searchPath = null;
  });

  test('are attached only once the org tool has read the file as a dataset', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    const before = readFileSync(privateConfigPath(), 'utf8');
    // A real file with a mount of its own that the tool cannot read as a dataset.
    const scriptBesideIt = join(temporaryRoot, 'exports', 'merge-duplicate-people.ts');
    writeFileSync(scriptBesideIt, '#!/usr/bin/env bun\nconsole.log("not a dataset");\n');

    const script = runVkb(['source', 'add', scriptBesideIt, '--kind', 'orgchart', '--mount', 'people']);
    expect(script.exitCode).toBe(1);
    expect(script.stdout).toContain('cannot read the file as a dataset (DATASET_UNREADABLE)');
    expect(script.stdout).toContain('Nothing was written');
    expect(script.stdout).not.toContain(scriptBesideIt);
    expect(script.stdout).not.toContain(temporaryRoot);
    expect(readFileSync(privateConfigPath(), 'utf8')).toBe(before);

    const emptySearchPath = join(temporaryRoot, 'empty-bin');
    mkdirSync(emptySearchPath, { recursive: true });
    searchPath = emptySearchPath;
    const unchecked = runVkb(['source', 'add', orgchartFile, '--kind', 'orgchart', '--mount', 'people']);
    expect(unchecked.exitCode).toBe(1);
    expect(unchecked.stdout).toContain('this machine cannot run that check');
    expect(unchecked.stdout).toContain('teams-org is not installed on this machine');
    expect(unchecked.stdout).not.toContain(orgchartFile);
    expect(readFileSync(privateConfigPath(), 'utf8')).toBe(before);

    const optionLikeName = join(temporaryRoot, 'exports', '-org.json');
    writeFileSync(optionLikeName, '{"nodes":[],"edges":[]}\n');
    const optionLike = runVkb(['source', 'add', optionLikeName, '--kind', 'orgchart', '--mount', 'people']);
    expect(optionLike.exitCode).toBe(1);
    expect(optionLike.stdout).toContain('begins with "-"');
    expect(optionLike.stdout).toContain('Rename the file');
    expect(readFileSync(privateConfigPath(), 'utf8')).toBe(before);
  });

  test('attach beside a folder at the copy root without re-mounting it, and list by kind', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);

    const attached = runVkb(['source', 'add', orgchartFile, '--kind', 'orgchart', '--mount', 'people']);
    expect(attached.exitCode).toBe(0);
    expect(attached.stdout).toContain('Org chart attached at mount "people"');
    expect(attached.stdout).toContain('teams-org read it as a dataset');
    // The org chart's copy is outside the working copy, so the folder keeps the empty mount.
    expect(attached.stdout).not.toContain('moves to');
    expect(readPrivateConfigFile()['sources']).toEqual([
      { kind: 'folder', path: firstSourceRoot, mount: '' },
      { kind: 'orgchart', path: orgchartFile, mount: 'people' },
    ]);

    const listed = runVkb(['source', 'list']);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toMatch(/people\s+orgchart\s+reachable/);
    expect(listed.stdout).not.toContain('unusable');
    expect(listed.stdout).not.toContain(orgchartFile);
    expect(listed.stdout).not.toContain(firstSourceRoot);
  });

  test('need a mount of their own, a file rather than a folder, and a kind vkb knows', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    const before = readFileSync(privateConfigPath(), 'utf8');

    const withoutMount = runVkb(['source', 'add', orgchartFile, '--kind', 'orgchart']);
    expect(withoutMount.exitCode).toBe(1);
    expect(withoutMount.stdout).toContain('mount of its own');

    const folderAsOrgchart = runVkb(['source', 'add', secondSourceRoot, '--kind', 'orgchart', '--mount', 'people']);
    expect(folderAsOrgchart.exitCode).toBe(1);
    expect(folderAsOrgchart.stdout).toContain('not a file');
    expect(folderAsOrgchart.stdout).not.toContain(secondSourceRoot);

    const unknownKind = runVkb(['source', 'add', orgchartFile, '--kind', 'spreadsheet', '--mount', 'people']);
    expect(unknownKind.exitCode).toBe(1);
    expect(unknownKind.stdout).toContain('Unknown source kind');

    expect(readFileSync(privateConfigPath(), 'utf8')).toBe(before);
  });

  test('share one mount namespace with folders, case-insensitively', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']).exitCode).toBe(0);

    const collided = runVkb(['source', 'add', orgchartFile, '--kind', 'orgchart', '--mount', 'Vendor']);
    expect(collided.exitCode).toBe(1);
    expect(collided.stdout).toContain('same folder');
  });

  test('`remove --purge` deletes the copy under the knowledge base, and nothing in the working copy', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', orgchartFile, '--kind', 'orgchart', '--mount', 'people']).exitCode).toBe(0);
    const copyDirectory = join(workRoot, '02 - Knowledgebase', 'orgcharts', 'people');
    mkdirSync(copyDirectory, { recursive: true });
    writeFileSync(join(copyDirectory, 'Example Agency org.json'), '{}\n');
    writeFileSync(join(copyDirectory, 'snapshot.json'), '{}\n');
    // Seeded so a purge aimed at `mountDirectoryOf(mount, DOCS)` would show up as a deleted file.
    const decoyInWorkingCopy = join(workRoot, '01 - Sources', 'people', 'kept.txt');
    mkdirSync(join(workRoot, '01 - Sources', 'people'), { recursive: true });
    writeFileSync(decoyInWorkingCopy, 'Not the org chart.\n');

    const removed = runVkb(['source', 'remove', 'people', '--purge']);
    expect(removed.exitCode).toBe(0);
    expect(existsSync(copyDirectory)).toBe(false);
    expect(existsSync(decoyInWorkingCopy)).toBe(true);
    expect(readPrivateConfigFile()['sources']).toEqual([{ kind: 'folder', path: firstSourceRoot, mount: '' }]);
  });

  test('`config set-source` replaces the one folder and keeps the org chart attached', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', orgchartFile, '--kind', 'orgchart', '--mount', 'people']).exitCode).toBe(0);

    expect(runVkb(['config', 'set-source', secondSourceRoot]).exitCode).toBe(0);
    expect(readPrivateConfigFile()['sources']).toEqual([
      { kind: 'folder', path: secondSourceRoot, mount: '' },
      { kind: 'orgchart', path: orgchartFile, mount: 'people' },
    ]);
  });

  test('`vkb init` refuses while one is attached, rather than detach it', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', orgchartFile, '--kind', 'orgchart', '--mount', 'people']).exitCode).toBe(0);

    const initialized = runVkb(['init'], `${workRoot}\n`);
    expect(initialized.exitCode).toBe(1);
    expect(initialized.stdout).toContain('people/ (org chart)');
    expect(readPrivateConfigFile()['sources']).toHaveLength(2);
  });
});

describe('vkb init', () => {
  test('refuses to run in a multi-source working directory', () => {
    expect(runVkb(['config', 'set-source', firstSourceRoot]).exitCode).toBe(0);
    expect(runVkb(['source', 'add', secondSourceRoot, '--mount', 'vendor']).exitCode).toBe(0);

    // init writes one source as the whole list, which would drop the others. The working directory is
    // fed on stdin because init defaults that prompt to `process.cwd()`, the tool checkout here.
    const initialized = runVkb(['init'], `${workRoot}\n`);
    expect(initialized.exitCode).toBe(1);
    expect(initialized.stdout).toContain('vkb source');
    expect((readPrivateConfigFile()['sources'] as unknown[]).length).toBe(2);
  });
});
