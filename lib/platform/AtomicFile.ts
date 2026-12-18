/**
 * Replaces a file in one step: write a temporary sibling (never in the system temp dir — a
 * cross-filesystem rename is a copy), fsync, rename. `Bun.write` truncates first, so a reader could
 * see a short file. A symlinked target stays a symlink and keeps its mode.
 *
 * Temporary files are also unlinked on `exit`/`SIGINT`/`SIGTERM`, since a leftover sibling is
 * committable. Those handlers only clean up, and are installed only while a temporary file is live,
 * because a signal listener replaces the signal's default action for the whole process. A file left
 * by `SIGKILL` or power loss is safe to delete by hand.
 */
import { randomUUID } from 'crypto';
import { unlinkSync } from 'fs';
import {
  mkdir,
  open,
  realpath,
  rename,
  stat,
  unlink
} from 'fs/promises';
import { dirname } from 'path';

const liveTemporaryPaths = new Set<string>();
let cleanupHandlersAreInstalled = false;

const removeLiveTemporaryFilesOnTheWayOut = (): void => {
  for (const temporaryPath of liveTemporaryPaths) {
    try {
      unlinkSync(temporaryPath);
    } catch {
      // Already renamed away or unwritable; nothing worth reporting from an exit handler.
    }
  }
  liveTemporaryPaths.clear();
  removeCleanupHandlersOnceNothingIsLive();
};

function installCleanupHandlers(): void {
  if (cleanupHandlersAreInstalled) return;
  process.on('exit',    removeLiveTemporaryFilesOnTheWayOut);
  process.on('SIGINT',  removeLiveTemporaryFilesOnTheWayOut);
  process.on('SIGTERM', removeLiveTemporaryFilesOnTheWayOut);
  cleanupHandlersAreInstalled = true;
}

function removeCleanupHandlersOnceNothingIsLive(): void {
  if (liveTemporaryPaths.size > 0 || !cleanupHandlersAreInstalled) return;
  process.off('exit',    removeLiveTemporaryFilesOnTheWayOut);
  process.off('SIGINT',  removeLiveTemporaryFilesOnTheWayOut);
  process.off('SIGTERM', removeLiveTemporaryFilesOnTheWayOut);
  cleanupHandlersAreInstalled = false;
}

/** Exported so the spec can observe a live temporary path, which no caller can hold still. */
export const TemporaryFileCleanup = {
  liveTemporaryPathsNow: (): readonly string[] => [...liveTemporaryPaths],

  registerLiveTemporaryPath(temporaryPath: string): void {
    liveTemporaryPaths.add(temporaryPath);
    installCleanupHandlers();
  },

  forgetTemporaryPath(temporaryPath: string): void {
    liveTemporaryPaths.delete(temporaryPath);
    removeCleanupHandlersOnceNothingIsLive();
  },

  removeLiveTemporaryFiles: removeLiveTemporaryFilesOnTheWayOut,
};

/** Creates the parent directory if needed; on failure removes the temporary file and rethrows. */
export async function writeFileAtomically(filePath: string, contents: string | Uint8Array): Promise<void> {
  // Resolving the target keeps a symlink a symlink; a first write has nothing to resolve.
  const finalPath = await realpath(filePath).catch(() => filePath);
  const existingMode = await stat(finalPath)
    .then((statistics) => statistics.mode & 0o777)
    .catch(() => null);
  await mkdir(dirname(finalPath), { recursive: true });
  const temporaryPath = `${finalPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  // Registered before `open`: too early costs nothing, a tick too late is the leak.
  TemporaryFileCleanup.registerLiveTemporaryPath(temporaryPath);
  try {
    const temporaryFile = await open(temporaryPath, 'w');
    try {
      await temporaryFile.writeFile(contents);
      if (existingMode !== null) await temporaryFile.chmod(existingMode);
      await temporaryFile.sync();
    } finally {
      await temporaryFile.close();
    }
    await rename(temporaryPath, finalPath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => {});
    throw error;
  } finally {
    TemporaryFileCleanup.forgetTemporaryPath(temporaryPath);
  }
}
