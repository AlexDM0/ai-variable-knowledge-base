import { existsSync } from 'fs';
import {
  mkdtemp,
  chmod,
  lstat,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile
} from 'fs/promises';
import { tmpdir }       from 'os';
import { join }         from 'path';
import { expect, test } from 'bun:test';

import { TemporaryFileCleanup, writeFileAtomically } from './AtomicFile';
import { IS_WINDOWS }                                from './Platform';

const SKIP_WHERE_MODES_ARE_NOT_POSIX = IS_WINDOWS;
// Root can write into a read-only directory, so the failure case cannot be staged.
const RUNNING_AS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;

async function withTemporaryDirectory<Outcome>(useDirectory: (directory: string) => Promise<Outcome>): Promise<Outcome> {
  const directory = await mkdtemp(join(tmpdir(), 'vkb-atomic-file-'));
  try {
    return await useDirectory(directory);
  } finally {
    await chmod(directory, 0o700).catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
}

const temporaryLeftovers = async (directory: string, expectedNames: string[]): Promise<string[]> =>
  (await readdir(directory)).filter((name) => !expectedNames.includes(name));

test('writes a new file, creating the directory it belongs in', async () => {
  await withTemporaryDirectory(async (directory) => {
    const filePath = join(directory, 'index', 'bm25.json');
    await writeFileAtomically(filePath, '{"formatVersion":18}');
    expect(await readFile(filePath, 'utf8')).toBe('{"formatVersion":18}');
    expect(await temporaryLeftovers(join(directory, 'index'), ['bm25.json']), 'no temporary file left behind').toEqual([]);
  });
});

test('replaces an existing file and leaves no temporary file behind', async () => {
  await withTemporaryDirectory(async (directory) => {
    const filePath = join(directory, 'INDEX.md');
    await writeFile(filePath, '<p>previous</p>');
    await writeFileAtomically(filePath, '<p>current</p>');
    expect(await readFile(filePath, 'utf8')).toBe('<p>current</p>');
    expect(await temporaryLeftovers(directory, ['INDEX.md'])).toEqual([]);
    expect(TemporaryFileCleanup.liveTemporaryPathsNow(), 'a completed write lets go of its temporary path').toEqual([]);
  });
});

test('writes bytes as well as text', async () => {
  await withTemporaryDirectory(async (directory) => {
    const filePath = join(directory, 'dense.vec');
    await writeFileAtomically(filePath, new Uint8Array([0, 127, 255, 1]));
    expect([...(await readFile(filePath))]).toEqual([0, 127, 255, 1]);
  });
});

test.skipIf(SKIP_WHERE_MODES_ARE_NOT_POSIX)('follows a symlink instead of replacing it with a regular file', async () => {
  await withTemporaryDirectory(async (directory) => {
    const realPath = join(directory, 'real-glossary.md');
    const linkPath = join(directory, 'glossary.md');
    await writeFile(realPath, '| A | Alpha | |\n');
    await symlink(realPath, linkPath);
    await writeFileAtomically(linkPath, '| A | Alpha | |\n| B | Beta | |\n');
    expect(await readFile(realPath, 'utf8')).toBe('| A | Alpha | |\n| B | Beta | |\n');
    expect((await lstat(linkPath)).isSymbolicLink(), 'the link is still a link').toBe(true);
    expect(await temporaryLeftovers(directory, ['real-glossary.md', 'glossary.md'])).toEqual([]);
  });
});

test.skipIf(SKIP_WHERE_MODES_ARE_NOT_POSIX)('carries the mode of the file it replaces', async () => {
  await withTemporaryDirectory(async (directory) => {
    const filePath = join(directory, 'glossary.md');
    await writeFile(filePath, 'confidential\n');
    await chmod(filePath, 0o600);
    await writeFileAtomically(filePath, 'still confidential\n');
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
  });
});

test.skipIf(SKIP_WHERE_MODES_ARE_NOT_POSIX || RUNNING_AS_ROOT)('leaves the previous file and no temporary file when the write fails', async () => {
  await withTemporaryDirectory(async (directory) => {
    const filePath = join(directory, 'bm25.json');
    await writeFile(filePath, '{"formatVersion":18,"chunks":[]}');
    await chmod(directory, 0o500);
    await expect(writeFileAtomically(filePath, '{"truncated"')).rejects.toThrow();
    await chmod(directory, 0o700);
    expect(await readFile(filePath, 'utf8'), 'the file the corpus had is the file it still has').toBe('{"formatVersion":18,"chunks":[]}');
    expect(await temporaryLeftovers(directory, ['bm25.json']), 'and nothing was left in the directory').toEqual([]);
    expect(TemporaryFileCleanup.liveTemporaryPathsNow(), 'a failed write lets go of its temporary path too').toEqual([]);
  });
});

test('the exit handler unlinks a temporary file the write never got to rename', async () => {
  await withTemporaryDirectory(async (directory) => {
    // The name `writeFileAtomically` builds, staged by hand: the real window is two awaits wide.
    const temporaryPath = join(directory, `INDEX.md.${process.pid}.0badc0de.tmp`);
    await writeFile(temporaryPath, '<p>the whole corpus, inlined</p>');
    const signalListenersBeforehand = process.listenerCount('SIGINT');

    TemporaryFileCleanup.registerLiveTemporaryPath(temporaryPath);
    expect(TemporaryFileCleanup.liveTemporaryPathsNow()).toEqual([temporaryPath]);
    expect(process.listenerCount('SIGINT'), 'the handlers go on with the first live path').toBe(signalListenersBeforehand + 1);

    TemporaryFileCleanup.removeLiveTemporaryFiles();
    expect(existsSync(temporaryPath), 'the interrupted write leaves no committable sibling').toBe(false);
    expect(TemporaryFileCleanup.liveTemporaryPathsNow()).toEqual([]);
    expect(process.listenerCount('SIGINT'), 'and come off again with the last').toBe(signalListenersBeforehand);
  });
});

test('the cleanup ignores a temporary path that is already gone', async () => {
  await withTemporaryDirectory(async (directory) => {
    TemporaryFileCleanup.registerLiveTemporaryPath(join(directory, 'glossary.md.1.deadbeef.tmp'));
    expect(() => TemporaryFileCleanup.removeLiveTemporaryFiles()).not.toThrow();
    expect(TemporaryFileCleanup.liveTemporaryPathsNow()).toEqual([]);
  });
});
