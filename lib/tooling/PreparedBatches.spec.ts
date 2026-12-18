/**
 * The two sweeps over `.vkb/batches/`, against a directory carrying every shape they must tell apart:
 * current and earlier batches, missing or unreadable manifests, and a person's own files and links.
 */
import { existsSync } from 'fs';
import {
  mkdir,
  mkdtemp,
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
import { PreparedBatches } from './PreparedBatches';

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

const CURRENT_BATCH = 'create-20260911-11111111';
const EARLIER_CREATE_BATCH = 'create-20260801-22222222';
const EARLIER_VERIFY_BATCH = 'verify-20260801-33333333';
const BATCH_WITHOUT_MANIFEST = 'create-20260802-44444444';
const BATCH_WITH_UNREADABLE_MANIFEST = 'create-20260803-55555555';
const EARLIER_DESCRIBE_BATCH = 'describe-20260801-77777777';
const EARLIER_VERIFY_PICTURES_BATCH = 'verify-pictures-20260801-88888888';

async function writeBatch(batchesDirectory: string, batchDirectoryName: string, manifestText: string | null): Promise<void> {
  await mkdir(join(batchesDirectory, batchDirectoryName), { recursive: true });
  await writeFile(join(batchesDirectory, batchDirectoryName, 'create-1.workflow.js'), '// a generated script\n');
  if (manifestText !== null) await writeFile(join(batchesDirectory, batchDirectoryName, 'manifest.json'), manifestText);
}

/** Every shape at once, plus two things a person put there and one link named like a batch. */
async function batchesDirectoryHoldingEveryShape(): Promise<{ batchesDirectory: string; linkTarget: string }> {
  const root = await mkdtemp(join(tmpdir(), 'vkb-prepared-batches-'));
  temporaryDirectories.push(root);
  const batchesDirectory = join(root, 'batches');
  await writeBatch(batchesDirectory, CURRENT_BATCH, JSON.stringify({ schemaVersion: PreparedBatches.manifestSchemaVersion }));
  await writeBatch(batchesDirectory, EARLIER_CREATE_BATCH, JSON.stringify({ schemaVersion: 2 }));
  await writeBatch(batchesDirectory, EARLIER_VERIFY_BATCH, JSON.stringify({ schemaVersion: 2 }));
  await writeBatch(batchesDirectory, EARLIER_DESCRIBE_BATCH, JSON.stringify({ schemaVersion: 2 }));
  await writeBatch(batchesDirectory, EARLIER_VERIFY_PICTURES_BATCH, JSON.stringify({ schemaVersion: 2 }));
  await writeBatch(batchesDirectory, BATCH_WITHOUT_MANIFEST, null);
  await writeBatch(batchesDirectory, BATCH_WITH_UNREADABLE_MANIFEST, '{ "schemaVersion": ');
  await writeFile(join(batchesDirectory, 'notes-from-the-run.md'), 'what happened on the 3rd\n');
  await mkdir(join(batchesDirectory, 'my own copy'), { recursive: true });
  await writeFile(join(batchesDirectory, 'my own copy', 'manifest.json'), JSON.stringify({ schemaVersion: 1 }));
  const linkTarget = join(root, 'somewhere else');
  await mkdir(linkTarget, { recursive: true });
  await writeFile(join(linkTarget, 'manifest.json'), JSON.stringify({ schemaVersion: 1 }));
  await symlink(linkTarget, join(batchesDirectory, 'create-20260701-66666666'));
  return { batchesDirectory, linkTarget };
}

describe('removeFromEarlierSchemas — what `vkb update` clears', () => {
  test('removes every batch whose manifest is not this vkb\'s version, and keeps the current one and everything that is not a batch', async () => {
    const { batchesDirectory, linkTarget } = await batchesDirectoryHoldingEveryShape();

    const removed = await PreparedBatches.removeFromEarlierSchemas(batchesDirectory);

    expect(removed).toEqual([
      EARLIER_CREATE_BATCH,
      BATCH_WITHOUT_MANIFEST,
      BATCH_WITH_UNREADABLE_MANIFEST,
      EARLIER_VERIFY_BATCH,
      EARLIER_DESCRIBE_BATCH,
      EARLIER_VERIFY_PICTURES_BATCH,
    ].sort());
    for (const removedName of removed) expect(existsSync(join(batchesDirectory, removedName))).toBe(false);
    // A current batch may be about to run.
    expect(existsSync(join(batchesDirectory, CURRENT_BATCH, 'create-1.workflow.js'))).toBe(true);
    expect(existsSync(join(batchesDirectory, 'notes-from-the-run.md'))).toBe(true);
    expect(existsSync(join(batchesDirectory, 'my own copy', 'manifest.json'))).toBe(true);
    expect(existsSync(join(batchesDirectory, 'create-20260701-66666666'))).toBe(true);
    expect(existsSync(join(linkTarget, 'manifest.json'))).toBe(true);

    expect(await PreparedBatches.removeFromEarlierSchemas(batchesDirectory)).toEqual([]);
  });

  test('a working directory that never prepared a batch has nothing to clear', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-prepared-batches-'));
    temporaryDirectories.push(root);
    expect(await PreparedBatches.removeFromEarlierSchemas(join(root, 'batches'))).toEqual([]);
  });
});

describe('removeOtherBatchesOfStage — what `vkb batch prepare` clears', () => {
  test('removes every OTHER batch of the stage being prepared, whatever its manifest says', async () => {
    const { batchesDirectory } = await batchesDirectoryHoldingEveryShape();

    const removed = await PreparedBatches.removeOtherBatchesOfStage(batchesDirectory, 'create', EARLIER_CREATE_BATCH);

    expect(removed).toEqual([CURRENT_BATCH, BATCH_WITHOUT_MANIFEST, BATCH_WITH_UNREADABLE_MANIFEST].sort());
    expect(existsSync(join(batchesDirectory, EARLIER_CREATE_BATCH))).toBe(true);
    // Stages are prepared in sequence, so another stage's batch is not superseded by this one.
    expect(existsSync(join(batchesDirectory, EARLIER_VERIFY_BATCH))).toBe(true);
    expect(existsSync(join(batchesDirectory, EARLIER_DESCRIBE_BATCH))).toBe(true);
    expect(existsSync(join(batchesDirectory, EARLIER_VERIFY_PICTURES_BATCH))).toBe(true);
    expect(existsSync(join(batchesDirectory, 'notes-from-the-run.md'))).toBe(true);
    expect(existsSync(join(batchesDirectory, 'create-20260701-66666666'))).toBe(true);
  });

  test('with nothing kept, clears every batch of that stage and still only batches', async () => {
    const { batchesDirectory } = await batchesDirectoryHoldingEveryShape();

    const removed = await PreparedBatches.removeOtherBatchesOfStage(batchesDirectory, 'create', null);

    expect(removed).toHaveLength(4);
    expect(existsSync(join(batchesDirectory, 'my own copy'))).toBe(true);
  });

  test('a `verify` sweep is not a `verify-pictures` sweep, because the stage is compared and never prefixed', async () => {
    // `verify-pictures-…` starts with `verify-`: a prefix test would take the picture batch too.
    const { batchesDirectory } = await batchesDirectoryHoldingEveryShape();

    expect(await PreparedBatches.removeOtherBatchesOfStage(batchesDirectory, 'verify', null)).toEqual([EARLIER_VERIFY_BATCH]);
    expect(existsSync(join(batchesDirectory, EARLIER_VERIFY_PICTURES_BATCH))).toBe(true);
    expect(await PreparedBatches.removeOtherBatchesOfStage(batchesDirectory, 'verify-pictures', null)).toEqual([EARLIER_VERIFY_PICTURES_BATCH]);
  });
});
