/**
 * The prepared batches under `.vkb/batches/`: which directories are vkb's, the manifest version this
 * vkb writes, and the two sweeps that clear stale ones — a batch keeps running long after its packets
 * and prompts stop being true. Only directory names `vkb batch prepare` could have written are ever
 * removed, and a symlink is never followed.
 */
import { existsSync }            from 'fs';
import { readdir, readFile, rm } from 'fs/promises';
import { join }                  from 'path';

/**
 * The batch manifest's `schemaVersion`, one number for all stages. Bumped when keys go away or when
 * scripts an earlier vkb wrote embed a contract that has changed, since `vkb update` step 4f deletes
 * batches by this number.
 */
const MANIFEST_SCHEMA_VERSION = 6;

/**
 * `<stage>-<yyyymmdd>-<hex>`, stage captured. `verify` is the retired card-check stage, recognised so
 * a sweep clears it. Stages are compared for equality, never by prefix: `verify-pictures-…` starts
 * with `verify-`.
 */
const BATCH_DIRECTORY_NAME_PATTERN = /^(describe|verify-pictures|create|verify)-\d{8}-[0-9a-f]+$/;

/** Every batch directory vkb could have written under `batchesDirectory`, sorted; none when it does not exist. */
async function batchDirectoryNamesIn(batchesDirectory: string): Promise<string[]> {
  if (!existsSync(batchesDirectory)) return [];
  return (await readdir(batchesDirectory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && BATCH_DIRECTORY_NAME_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** The stage a batch directory's name states, or null when the name is not one vkb wrote. */
function stageOfBatchDirectoryName(batchDirectoryName: string): string | null {
  return BATCH_DIRECTORY_NAME_PATTERN.exec(batchDirectoryName)?.[1] ?? null;
}

/**
 * `vkb batch prepare`'s sweep: remove every other batch directory of this stage. Scoped to the stage
 * because the stages are prepared in sequence and a wider sweep would delete the run before it.
 */
async function removeOtherBatchesOfStage(batchesDirectory: string, stage: string, keptBatchId: string | null): Promise<string[]> {
  const removed: string[] = [];
  for (const batchDirectoryName of await batchDirectoryNamesIn(batchesDirectory)) {
    if (batchDirectoryName === keptBatchId) continue;
    if (stageOfBatchDirectoryName(batchDirectoryName) !== stage) continue;
    await rm(join(batchesDirectory, batchDirectoryName), { recursive: true, force: true });
    removed.push(batchDirectoryName);
  }
  return removed;
}

/** The `schemaVersion` a batch directory's manifest states, or null when it has none it can be read for. */
async function manifestSchemaVersionOf(batchDirectory: string): Promise<unknown> {
  try {
    const manifest: unknown = JSON.parse(await readFile(join(batchDirectory, 'manifest.json'), 'utf8'));
    return typeof manifest === 'object' && manifest !== null ? (manifest as Record<string, unknown>)['schemaVersion'] ?? null : null;
  } catch {
    return null;
  }
}

/**
 * `vkb update`'s sweep: remove every batch whose manifest does not state this vkb's `schemaVersion`
 * (missing or unreadable counts as earlier). A current batch may be about to run, so it is kept.
 */
async function removeFromEarlierSchemas(batchesDirectory: string): Promise<string[]> {
  const removed: string[] = [];
  for (const batchDirectoryName of await batchDirectoryNamesIn(batchesDirectory)) {
    const batchDirectory = join(batchesDirectory, batchDirectoryName);
    if ((await manifestSchemaVersionOf(batchDirectory)) === MANIFEST_SCHEMA_VERSION) continue;
    await rm(batchDirectory, { recursive: true, force: true });
    removed.push(batchDirectoryName);
  }
  return removed;
}

export const PreparedBatches = {
  manifestSchemaVersion: MANIFEST_SCHEMA_VERSION,
  directoryNamePattern:  BATCH_DIRECTORY_NAME_PATTERN,
  removeOtherBatchesOfStage,
  removeFromEarlierSchemas,
};
