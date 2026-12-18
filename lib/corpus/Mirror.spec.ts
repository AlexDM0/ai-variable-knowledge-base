import {
  chmodSync,
  mkdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir }      from 'os';
import { join }        from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import { mirror } from './Mirror';

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

async function makeSourceAndCopy(): Promise<{ sourceRoot: string; copyRoot: string }> {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'vkb-mirror-test-'));
  temporaryDirectories.push(rootDirectory);
  const sourceRoot = join(rootDirectory, 'source');
  const copyRoot = join(rootDirectory, 'copy');
  mkdirSync(join(sourceRoot, 'Finance'), { recursive: true });
  mkdirSync(copyRoot, { recursive: true });
  return { sourceRoot, copyRoot };
}

describe('the mirror decides by content', () => {
  test('copies a rewrite that kept the byte size and put the mtime back', async () => {
    const { sourceRoot, copyRoot } = await makeSourceAndCopy();
    const sourcePath = join(sourceRoot, 'Finance', 'report.txt');
    writeFileSync(sourcePath, 'de eerste versie');
    expect((await mirror(sourceRoot, copyRoot)).changed).toBe(2); // the directory and the file

    const { atimeMs, mtimeMs } = statSync(sourcePath);
    writeFileSync(sourcePath, 'DE EERSTE VERSIE'); // same length, different bytes
    utimesSync(sourcePath, atimeMs / 1000, mtimeMs / 1000);

    const second = await mirror(sourceRoot, copyRoot);
    expect(second.changedPaths).toContain('Finance/report.txt');
    expect(readFileSync(join(copyRoot, 'Finance', 'report.txt'), 'utf8')).toBe('DE EERSTE VERSIE');
  });

  test('leaves a file alone when only its clock moved', async () => {
    const { sourceRoot, copyRoot } = await makeSourceAndCopy();
    const sourcePath = join(sourceRoot, 'Finance', 'report.txt');
    writeFileSync(sourcePath, 'de eerste versie');
    await mirror(sourceRoot, copyRoot);

    const copyPath = join(copyRoot, 'Finance', 'report.txt');
    const copyMtimeBefore = statSync(copyPath).mtimeMs;
    const movedForward = Date.now() / 1000 + 5000;
    utimesSync(sourcePath, movedForward, movedForward);

    const second = await mirror(sourceRoot, copyRoot);
    expect(second.changedPaths).not.toContain('Finance/report.txt');
    expect(statSync(copyPath).mtimeMs).toBe(copyMtimeBefore);
  });

  // As root, chmod 000 still reads fine, so the test would exercise nothing.
  const runningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;

  test.skipIf(runningAsRoot)('reports a source it cannot read, and keeps mirroring the rest', async () => {
    const { sourceRoot, copyRoot } = await makeSourceAndCopy();
    const unreadablePath = join(sourceRoot, 'Finance', 'report.txt');
    const readablePath = join(sourceRoot, 'Finance', 'other.txt');
    writeFileSync(unreadablePath, 'de eerste versie');
    writeFileSync(readablePath, 'blijft leesbaar');
    await mirror(sourceRoot, copyRoot);

    writeFileSync(readablePath, 'en is nu gewijzigd');
    const copyPath = join(copyRoot, 'Finance', 'report.txt');
    chmodSync(unreadablePath, 0o000);
    try {
      const second = await mirror(sourceRoot, copyRoot);
      expect(second.problems.map((problem) => problem.path)).toEqual(['Finance/report.txt']);
      expect(second.changedPaths).not.toContain('Finance/report.txt');
      expect(second.changedPaths).toContain('Finance/other.txt');
      expect(readFileSync(join(copyRoot, 'Finance', 'other.txt'), 'utf8')).toBe('en is nu gewijzigd');
      expect(readFileSync(copyPath, 'utf8')).toBe('de eerste versie');
    } finally {
      chmodSync(unreadablePath, 0o644);
    }
  });

  test.skipIf(runningAsRoot)('never calls two unreadable files identical', async () => {
    const { sourceRoot, copyRoot } = await makeSourceAndCopy();
    const sourcePath = join(sourceRoot, 'Finance', 'report.txt');
    writeFileSync(sourcePath, 'de eerste versie');
    await mirror(sourceRoot, copyRoot);

    const copyPath = join(copyRoot, 'Finance', 'report.txt');
    chmodSync(sourcePath, 0o000);
    chmodSync(copyPath, 0o000);
    try {
      const second = await mirror(sourceRoot, copyRoot);
      expect(second.problems.map((problem) => problem.path)).toEqual(['Finance/report.txt']);
      expect(second.changed).toBe(0);
    } finally {
      chmodSync(sourcePath, 0o644);
      chmodSync(copyPath, 0o644);
    }
  });

  test.skipIf(runningAsRoot)('an unlistable directory is reported, and its copy is not emptied', async () => {
    const { sourceRoot, copyRoot } = await makeSourceAndCopy();
    writeFileSync(join(sourceRoot, 'Finance', 'report.txt'), 'de eerste versie');
    await mirror(sourceRoot, copyRoot);

    chmodSync(join(sourceRoot, 'Finance'), 0o000);
    try {
      const second = await mirror(sourceRoot, copyRoot);
      expect(second.problems.map((problem) => problem.path)).toEqual(['Finance/']);
      expect(second.deleted).toBe(0);
      expect(readFileSync(join(copyRoot, 'Finance', 'report.txt'), 'utf8')).toBe('de eerste versie');
    } finally {
      chmodSync(join(sourceRoot, 'Finance'), 0o755);
    }
  });

  test('copies without reading anything when the sizes already differ', async () => {
    const { sourceRoot, copyRoot } = await makeSourceAndCopy();
    const sourcePath = join(sourceRoot, 'Finance', 'report.txt');
    writeFileSync(sourcePath, 'kort');
    await mirror(sourceRoot, copyRoot);

    writeFileSync(sourcePath, 'een veel langere tekst dan hiervoor');
    const second = await mirror(sourceRoot, copyRoot);
    expect(second.changedPaths).toContain('Finance/report.txt');
    expect(readFileSync(join(copyRoot, 'Finance', 'report.txt'), 'utf8')).toBe('een veel langere tekst dan hiervoor');
  });
});
