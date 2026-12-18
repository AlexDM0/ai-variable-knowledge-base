/**
 * `isInsideOnThisFilesystem`, whose wrong answer lets a mirror delete a working directory. CI runs on
 * ext4, which folds nothing, so the identity walk is exercised by symlinks, and the case-flip check
 * asserts the right answer on both kinds of volume rather than skipping.
 */
import { statSync } from 'fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile
} from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import {
  filesystemEntryIdentity,
  isInside,
  isInsideOnThisFilesystem,
  pathReadabilityOnThisFilesystem
} from './CorpusConfig';

interface ProbeTree {
  sourceFolder:                   string;
  folderInsideTheSource:          string;
  /** Lexically elsewhere, really inside. */
  linkToTheSourceFolder:          string;
  /** Outside the source, pointing inside it: only canonicalising the child first finds it. */
  linkIntoTheSourceFolder:        string;
  /** `sourceFolder` spelled in the other case — one directory on a folding volume, two elsewhere. */
  caseFlippedSourceFolder:        string;
  siblingSharingAPrefix:          string;
  directoryThatDoesNotExist:      string;
  unrelatedMissingDirectory:      string;
  /** Every `stat` along it answers ENOTDIR. */
  pathThroughARegularFile:        string;
  /** Every `stat` along it answers ELOOP. */
  pathThroughASymlinkCycle:       string;
  unsearchableFolder:             string;
  /** Every `stat` along it answers EACCES for anyone but root. */
  pathInsideAnUnsearchableFolder: string;
}

/** `chmod 000` stops nobody running as root, so the EACCES case cannot be staged then. */
function runningAsRoot(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

async function withProbeTree<Outcome>(useTree: (tree: ProbeTree) => Promise<Outcome>): Promise<Outcome> {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'vkb-corpus-config-'));
  const unsearchableFolder = join(temporaryRoot, 'Locked share');
  try {
    const sourceFolder = join(temporaryRoot, 'Example Agency Corpus');
    const folderInsideTheSource = join(sourceFolder, 'Team');
    await mkdir(folderInsideTheSource, { recursive: true });
    const linkToTheSourceFolder = join(temporaryRoot, 'Linked');
    await symlink(sourceFolder, linkToTheSourceFolder);
    const linkIntoTheSourceFolder = join(temporaryRoot, 'Linked team');
    await symlink(folderInsideTheSource, linkIntoTheSourceFolder);
    const siblingSharingAPrefix = join(temporaryRoot, 'Example Agency CorpusBackup');
    await mkdir(siblingSharingAPrefix, { recursive: true });
    const regularFile = join(temporaryRoot, 'Reading list.txt');
    await writeFile(regularFile, 'not a directory\n');
    await symlink(join(temporaryRoot, 'Loop B'), join(temporaryRoot, 'Loop A'));
    await symlink(join(temporaryRoot, 'Loop A'), join(temporaryRoot, 'Loop B'));
    await mkdir(join(unsearchableFolder, 'Team'), { recursive: true });
    await chmod(unsearchableFolder, 0o000);
    return await useTree({
      sourceFolder,
      folderInsideTheSource,
      linkToTheSourceFolder,
      linkIntoTheSourceFolder,
      caseFlippedSourceFolder:        join(temporaryRoot, 'example agency corpus'),
      siblingSharingAPrefix,
      directoryThatDoesNotExist:      join(temporaryRoot, 'Not created', '01 - Sources'),
      unrelatedMissingDirectory:      join(temporaryRoot, 'Not created either'),
      pathThroughARegularFile:        join(regularFile, '01 - Sources'),
      pathThroughASymlinkCycle:       join(temporaryRoot, 'Loop A', '01 - Sources'),
      unsearchableFolder,
      pathInsideAnUnsearchableFolder: join(unsearchableFolder, 'Team', '01 - Sources'),
    });
  } finally {
    // Restored first: a `chmod 000` directory cannot be listed, so removing the tree would fail.
    await chmod(unsearchableFolder, 0o755).catch(() => undefined);
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

/** A probe, not a gate: it only chooses which case-flip assertion is correct on this volume. */
function volumeFoldsCase(tree: ProbeTree): boolean {
  const asSpelled = statSync(tree.sourceFolder, { bigint: true, throwIfNoEntry: false });
  const caseFlipped = statSync(tree.caseFlippedSourceFolder, { bigint: true, throwIfNoEntry: false });
  return asSpelled !== undefined && caseFlipped !== undefined && asSpelled.dev === caseFlipped.dev && asSpelled.ino === caseFlipped.ino;
}

describe('isInsideOnThisFilesystem', () => {
  test('answers a directory reached through a symlink, which no comparison of the spellings can', async () => {
    await withProbeTree(async (tree) => {
      const throughTheLink = join(tree.linkToTheSourceFolder, 'Team');
      // The lexical predicate reads two spellings of one directory as unrelated.
      expect(isInside(throughTheLink, tree.sourceFolder)).toBe(false);
      expect(isInsideOnThisFilesystem(throughTheLink, tree.sourceFolder)).toBe(true);

      // The link is the containing side, judged by what it opens.
      expect(isInside(tree.folderInsideTheSource, tree.linkToTheSourceFolder)).toBe(false);
      expect(isInsideOnThisFilesystem(tree.folderInsideTheSource, tree.linkToTheSourceFolder)).toBe(true);
    });
  });

  test('answers a directory that does not exist yet under a symlinked parent', async () => {
    await withProbeTree(async (tree) => {
      // A not-yet-created working copy under the link: its deepest existing ancestor is inside.
      const workingCopyNotCreatedYet = join(tree.linkToTheSourceFolder, '01 - Sources');
      expect(isInside(workingCopyNotCreatedYet, tree.sourceFolder)).toBe(false);
      expect(isInsideOnThisFilesystem(workingCopyNotCreatedYet, tree.sourceFolder)).toBe(true);
    });
  });

  test('follows a link that shares no prefix with the folder it points into', async () => {
    await withProbeTree(async (tree) => {
      // None of this path's typed prefixes opens the source, so a walk over the spelling would miss it.
      const throughTheLink = join(tree.linkIntoTheSourceFolder, 'Deeper');
      expect(isInside(throughTheLink, tree.sourceFolder)).toBe(false);
      expect(isInsideOnThisFilesystem(throughTheLink, tree.sourceFolder)).toBe(true);
    });
  });

  test('is not fooled by a sibling whose name starts with the containing folder\'s', async () => {
    await withProbeTree(async (tree) => {
      const insideTheSibling = join(tree.siblingSharingAPrefix, 'Team');
      expect(isInsideOnThisFilesystem(insideTheSibling, tree.sourceFolder)).toBe(false);
      expect(isInsideOnThisFilesystem(tree.siblingSharingAPrefix, tree.sourceFolder)).toBe(false);
    });
  });

  test('falls back to the lexical answer for paths that exist nowhere', async () => {
    await withProbeTree(async (tree) => {
      // Nothing is on disk, so the spelling is all there is.
      expect(isInsideOnThisFilesystem(tree.directoryThatDoesNotExist, join(tree.directoryThatDoesNotExist, 'deeper'))).toBe(false);
      expect(isInsideOnThisFilesystem(join(tree.directoryThatDoesNotExist, 'deeper'), tree.directoryThatDoesNotExist)).toBe(true);
      expect(isInsideOnThisFilesystem(tree.directoryThatDoesNotExist, tree.unrelatedMissingDirectory)).toBe(false);
    });
  });

  test('folds case exactly where the volume does, and says so either way', async () => {
    await withProbeTree(async (tree) => {
      const workingCopyUnderTheOtherSpelling = join(tree.caseFlippedSourceFolder, '01 - Sources');
      expect(isInside(workingCopyUnderTheOtherSpelling, tree.sourceFolder)).toBe(false);
      expect(isInsideOnThisFilesystem(workingCopyUnderTheOtherSpelling, tree.sourceFolder)).toBe(volumeFoldsCase(tree));
    });
  });
});

/**
 * Each unanswerable `stat`, staged for real: the predicate answers `true` (fail-closed) rather than
 * throwing an error whose message would quote a private source path.
 */
describe('isInsideOnThisFilesystem over a path no stat can answer', () => {
  test('answers a path running through a regular file (ENOTDIR) rather than throwing', async () => {
    await withProbeTree(async (tree) => {
      expect(() => isInsideOnThisFilesystem(tree.pathThroughARegularFile, tree.sourceFolder)).not.toThrow();
      expect(isInsideOnThisFilesystem(tree.pathThroughARegularFile, tree.sourceFolder)).toBe(true);
      // And with the unanswerable path on the containing side, which is the plan's other question.
      expect(() => isInsideOnThisFilesystem(tree.folderInsideTheSource, tree.pathThroughARegularFile)).not.toThrow();
      expect(isInsideOnThisFilesystem(tree.folderInsideTheSource, tree.pathThroughARegularFile)).toBe(true);
    });
  });

  test('answers a path through a symlink cycle (ELOOP) rather than throwing', async () => {
    await withProbeTree(async (tree) => {
      // `realPathAllowingMissingTail` swallows the cycle; the walk's own `stat` is where it surfaces.
      expect(() => isInsideOnThisFilesystem(tree.pathThroughASymlinkCycle, tree.sourceFolder)).not.toThrow();
      expect(isInsideOnThisFilesystem(tree.pathThroughASymlinkCycle, tree.sourceFolder)).toBe(true);
      expect(() => isInsideOnThisFilesystem(tree.folderInsideTheSource, tree.pathThroughASymlinkCycle)).not.toThrow();
      expect(isInsideOnThisFilesystem(tree.folderInsideTheSource, tree.pathThroughASymlinkCycle)).toBe(true);
    });
  });

  test.skipIf(runningAsRoot())('answers a path under an unsearchable folder (EACCES) rather than throwing', async () => {
    await withProbeTree(async (tree) => {
      expect(() => isInsideOnThisFilesystem(tree.pathInsideAnUnsearchableFolder, tree.sourceFolder)).not.toThrow();
      expect(isInsideOnThisFilesystem(tree.pathInsideAnUnsearchableFolder, tree.sourceFolder)).toBe(true);
      expect(() => isInsideOnThisFilesystem(tree.folderInsideTheSource, tree.pathInsideAnUnsearchableFolder)).not.toThrow();
      expect(isInsideOnThisFilesystem(tree.folderInsideTheSource, tree.pathInsideAnUnsearchableFolder)).toBe(true);
    });
  });

  test('never carries a path out of this module, whatever it was asked', async () => {
    await withProbeTree(async (tree) => {
      const unanswerablePaths = [tree.pathThroughARegularFile, tree.pathThroughASymlinkCycle, ...(runningAsRoot() ? [] : [tree.pathInsideAnUnsearchableFolder])];
      for (const unanswerablePath of unanswerablePaths) {
        for (const [childPath, parentPath] of [[unanswerablePath, tree.sourceFolder], [tree.sourceFolder, unanswerablePath]] as const) {
          try {
            isInsideOnThisFilesystem(childPath, parentPath);
          } catch (thrown) {
            // The message is asserted, because the privacy rule is about what a message says.
            expect(`${(thrown as Error).message}`).not.toContain(unanswerablePath);
            throw thrown;
          }
        }
      }
    });
  });
});

/**
 * `absent` and `unreadable` must stay apart: an unreadable source is skipped, an unreadable working
 * copy is refused. A `readable` deepest path also proves every ancestor readable.
 */
describe('pathReadabilityOnThisFilesystem', () => {
  test('tells a path that is not there from a path this machine cannot answer about', async () => {
    await withProbeTree(async (tree) => {
      // Control: the function does not answer "unreadable" to everything.
      expect(pathReadabilityOnThisFilesystem(tree.sourceFolder)).toBe('readable');
      expect(pathReadabilityOnThisFilesystem(join(tree.linkToTheSourceFolder, 'Team'))).toBe('readable');
      expect(pathReadabilityOnThisFilesystem(tree.directoryThatDoesNotExist)).toBe('absent');

      expect(pathReadabilityOnThisFilesystem(tree.pathThroughARegularFile), 'ENOTDIR').toBe('unreadable');
      expect(pathReadabilityOnThisFilesystem(tree.pathThroughASymlinkCycle), 'ELOOP').toBe('unreadable');
      if (!runningAsRoot()) {
        expect(pathReadabilityOnThisFilesystem(tree.pathInsideAnUnsearchableFolder), 'EACCES').toBe('unreadable');
      }
    });
  });

  test('answers for the ancestors as well, which is what lets one question screen a whole path', async () => {
    await withProbeTree(async (tree) => {
      // Asserted rather than reasoned: the walk's fail-closed branch would hide a machine where it is false.
      expect(pathReadabilityOnThisFilesystem(join(tree.folderInsideTheSource, 'Nothing here'))).toBe('absent');
      for (const ancestor of [tree.folderInsideTheSource, tree.sourceFolder]) {
        expect(pathReadabilityOnThisFilesystem(ancestor), `${ancestor} is readable because its deepest child answered`).toBe('readable');
      }
      if (!runningAsRoot()) {
        // Unreadable because an ancestor is: a stale share or a locked home directory.
        expect(pathReadabilityOnThisFilesystem(tree.pathInsideAnUnsearchableFolder)).toBe('unreadable');
        expect(pathReadabilityOnThisFilesystem(join(tree.unsearchableFolder, 'Team'))).toBe('unreadable');
        expect(pathReadabilityOnThisFilesystem(tree.unsearchableFolder), 'the locked folder itself is stat-able from its readable parent').toBe('readable');
      }
    });
  });

  test('never throws and never carries the path it was asked about out', async () => {
    await withProbeTree(async (tree) => {
      const unanswerablePaths = [tree.pathThroughARegularFile, tree.pathThroughASymlinkCycle, ...(runningAsRoot() ? [] : [tree.pathInsideAnUnsearchableFolder])];
      for (const unanswerablePath of unanswerablePaths) {
        try {
          expect(pathReadabilityOnThisFilesystem(unanswerablePath)).toBe('unreadable');
        } catch (thrown) {
          expect(`${(thrown as Error).message}`).not.toContain(unanswerablePath);
          throw thrown;
        }
      }
    });
  });
});

/** The device half cannot be staged on one volume, so it is proven over two fabricated stats. */
describe('the identity two spellings are compared by', () => {
  test('is the device as well as the inode, so one inode number on two volumes is two entries', () => {
    expect(filesystemEntryIdentity({ dev: 16_777_234n, ino: 42n })).toBe(filesystemEntryIdentity({ dev: 16_777_234n, ino: 42n }));
    expect(filesystemEntryIdentity({ dev: 16_777_234n, ino: 42n })).not.toBe(filesystemEntryIdentity({ dev: 16_777_235n, ino: 42n }));
  });

  test('keeps an inode too large for a double apart from its neighbour', () => {
    // As doubles these two are one number.
    expect(filesystemEntryIdentity({ dev: 1n, ino: 9_007_199_254_740_993n })).not.toBe(filesystemEntryIdentity({ dev: 1n, ino: 9_007_199_254_740_992n }));
  });
});
