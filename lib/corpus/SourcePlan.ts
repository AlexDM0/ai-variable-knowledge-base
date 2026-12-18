/** What may be mirrored, and how a corpus's sources are changed. */
import { existsSync }              from 'fs';
import { basename, join, resolve } from 'path';
import {
  isInside,
  isInsideOnThisFilesystem,
  isTheSameFolderOnThisFilesystem,
  mountDirectoryOf,
  pathReadabilityOnThisFilesystem,
  resolvePath,
  validateMountName
} from '../platform/CorpusConfig';
import {
  CORPUS_CONFIG,
  ORGCHARTS,
  PROJECT_ID,
  WORK_ROOT,
  requireConfig
} from '../platform/Paths';
import { currentSources }                                           from './ConfiguredSources';
import { loadManifest, mountsInUseBy }                              from './Manifest';
import { ORGCHART_SNAPSHOT_BASENAME }                               from './Orgchart';
import { writePrivateSources, type FolderSource, type SourceEntry } from './Source';

function isFolderSource(source: SourceEntry): source is FolderSource {
  return source.kind === 'folder';
}

/**
 * Never a "would recurse": a working copy that will not answer is a locked folder or a dead share,
 * which a mirror could not write into either.
 */
function workingCopyCannotBeReadRefusal(mount: string): string {
  return `this machine cannot read the working copy at mount "${mount || '/'}" — refused rather than missing `
    + '(a locked folder, or a share that is not answering), so whether a source lies inside it cannot be '
    + 'answered and a mirror could not write there either';
}


/**
 * Everything structural that must hold before any source is mirrored; reachability is `runSync`'s
 * per-source skip, not a refusal.
 *
 * - The empty mount is for a lone folder source: `mirror()` deletes whatever its source lacks, so a
 *   root mount would delete every sibling mount on each run. Root-mount and overlap rules count folder
 *   sources only, as an org chart's copy is outside `docs_dir`; mount uniqueness counts both kinds.
 * - Containment and identity of a source path are asked of the filesystem, never the spelling: a
 *   case-folding volume, symlink or junction once let a working copy sit inside its own source, and
 *   the mirror's deletion pass then removed part of the corpus.
 * - Each path is first screened for readability. An unreadable source is not refused (it is skipped
 *   and never mirrored, so nothing of it can be deleted); an unreadable working copy is refused.
 * - Two questions stay lexical: `docsCopy` against `WORK_ROOT` (the directories may not exist yet),
 *   and folder-source overlap, which costs recall rather than files.
 */
export function validateMirrorPlan(sources: readonly SourceEntry[], docsCopy: string): string[] {
  const errors: string[] = [];
  if (sources.length === 0) return ['no sources configured'];
  if (WORK_ROOT && !isInside(docsCopy, WORK_ROOT))
    errors.push(`the working copy resolves outside the working directory (check docs_dir in .vkb/config.json): ${resolve(docsCopy)}`);

  // Screened once per path. The copy root's refusal stands for every mount below it.
  const theWorkingCopyRootCannotBeRead = pathReadabilityOnThisFilesystem(docsCopy) === 'unreadable';
  if (theWorkingCopyRootCannotBeRead) errors.push(workingCopyCannotBeReadRefusal(''));
  const theOrgchartCopiesCannotBeRead = Boolean(ORGCHARTS) && pathReadabilityOnThisFilesystem(ORGCHARTS) === 'unreadable';

  const folderSources = sources.filter(isFolderSource);
  // An unreadable folder source is left out as a container: it would otherwise "contain" everything.
  const folderSourcesThisMachineCanAnswerAbout = folderSources.filter(
    (folderSource) => pathReadabilityOnThisFilesystem(folderSource.path) !== 'unreadable',
  );
  const rootMountedSources = folderSources.filter((source) => source.mount === '');
  if (rootMountedSources.length > 1) errors.push('more than one source is mounted at the root of the working copy');
  else if (rootMountedSources.length === 1 && folderSources.length > 1)
    errors.push(
      'one source is mounted at the root of the working copy while others have their own folders — ' +
        'a root-mounted source would delete the other mounts on every sync. Give every source its own mount.',
    );

  const seenMountKeys = new Map<string, string>();
  for (const source of sources) {
    if (source.mount !== '') {
      const mountError = validateMountName(source.mount);
      if (mountError) errors.push(mountError);
      // Case-insensitively on every platform: a corpus must survive being copied to a Mac or Windows.
      const mountKey = source.mount.normalize('NFC').toLowerCase();
      const collidingMount = seenMountKeys.get(mountKey);
      if (collidingMount !== undefined) errors.push(`two sources mount at the same folder: "${collidingMount}" and "${source.mount}"`);
      else seenMountKeys.set(mountKey, source.mount);
    }
    switch (source.kind) {
      case 'folder': {
        const mountDirectory = mountDirectoryOf(source.mount, docsCopy);
        // With the mount directory unanswerable, neither containment question has an answer.
        if (theWorkingCopyRootCannotBeRead || pathReadabilityOnThisFilesystem(mountDirectory) === 'unreadable') {
          if (!theWorkingCopyRootCannotBeRead) errors.push(workingCopyCannotBeReadRefusal(source.mount));
          break;
        }
        // An unreadable source is skipped by `sourceIsReachable`, not refused.
        if (pathReadabilityOnThisFilesystem(source.path) === 'unreadable') break;
        if (isTheSameFolderOnThisFilesystem(source.path, mountDirectory)) errors.push(`source and working copy are the same folder (mount "${source.mount || '/'}")`);
        if (isInsideOnThisFilesystem(mountDirectory, source.path)) errors.push(`the working copy is inside a source directory (would recurse; mount "${source.mount || '/'}")`);
        if (isInsideOnThisFilesystem(source.path, docsCopy)) errors.push(`a source directory is inside the working copy (would recurse; mount "${source.mount || '/'}")`);
        break;
      }
      case 'orgchart': {
        if (source.mount === '') errors.push('an org chart needs a mount of its own — the copy root is a lone folder source\'s alone');
        // An unreadable dataset is skipped by the mirror rather than refused; the lexical rules still run.
        const theDatasetCannotBeRead = pathReadabilityOnThisFilesystem(source.path) === 'unreadable';
        if (theWorkingCopyRootCannotBeRead) {
          // Already refused once above for the copy root.
        } else if (!theDatasetCannotBeRead && isInsideOnThisFilesystem(source.path, docsCopy)) {
          errors.push(`the org chart at mount "${source.mount}" is a file inside the working copy, where it would be indexed as a document`);
        }
        if (ORGCHARTS && theOrgchartCopiesCannotBeRead) {
          // The working-copy side again: refuse, because the mirror writes there.
          errors.push(
            'this machine cannot read the org charts\' own copies inside the working directory — refused rather than missing, '
              + `so whether the org chart at mount "${source.mount}" is already one of them cannot be answered`,
          );
        } else if (ORGCHARTS && !theDatasetCannotBeRead && isInsideOnThisFilesystem(source.path, ORGCHARTS)) {
          errors.push(`the org chart at mount "${source.mount}" is a file inside the org charts' own copies`);
        }
        if (basename(source.path).toLowerCase() === ORGCHART_SNAPSHOT_BASENAME) {
          errors.push(
            `the org chart at mount "${source.mount}" is named ${ORGCHART_SNAPSHOT_BASENAME}, ` +
              'which is the name of vkb\'s own record beside the copy — rename the dataset file',
          );
        }
        // A dataset inside a folder source's tree would reach the working copy a second time, as a
        // document. Only folder sources this machine can answer about are asked.
        for (const folderSource of theDatasetCannotBeRead ? [] : folderSourcesThisMachineCanAnswerAbout) {
          if (isInsideOnThisFilesystem(source.path, folderSource.path)) {
            errors.push(
              `the org chart at mount "${source.mount}" is a file inside the folder source mounted at "${folderSource.mount || '/'}", ` +
                'whose mirror would copy the people dataset into the working copy as a document — move the dataset out of that folder',
            );
          }
        }
        break;
      }
      default: {
        const unhandled: never = source;
        throw new Error(`unsupported source kind: ${(unhandled as { kind: string }).kind}`);
      }
    }
  }

  // Overlapping trees would index the same document under two identities.
  for (let outerIndex = 0; outerIndex < folderSources.length; outerIndex++) {
    for (let innerIndex = outerIndex + 1; innerIndex < folderSources.length; innerIndex++) {
      const outer = folderSources[outerIndex]!;
      const inner = folderSources[innerIndex]!;
      if (isInside(outer.path, inner.path) || isInside(inner.path, outer.path))
        errors.push(`the sources mounted at "${outer.mount || '/'}" and "${inner.mount || '/'}" overlap on disk`);
    }
  }
  return errors;
}

/**
 * Every path that can write a `""` mount goes through here: a root-mounted source over named mounts
 * would delete every mount beside it on the next sync.
 */
export async function refuseRootMountOverNamedMounts(action: string): Promise<void> {
  const mountsInUse = mountsInUseBy(await loadManifest());
  if (mountsInUse.length === 0) return;
  console.error(`${action} would mount a source at the root of "${CORPUS_CONFIG.docs_dir}/", but this corpus's documents`);
  console.error(`live under ${mountsInUse.length} mount(s): ${mountsInUse.map((mount) => `${mount}/`).join(', ')}.`);
  console.error('A root-mounted source deletes every mount beside it on the next sync, and re-pathing those');
  console.error('documents would orphan their cards and changelog entries.');
  console.error('\nUse `vkb source add "<path>" --mount <name>` instead.');
  process.exit(1);
}

/**
 * Replace the single folder source, keeping its mount so documents are not re-pathed. Several folder
 * sources are refused; an attached org chart is written back untouched.
 */
export async function setSourceRoot(sourceRoot: string): Promise<string> {
  requireConfig();
  const configuredSources = currentSources();
  const folderSources = configuredSources.filter(isFolderSource);
  const otherSources = configuredSources.filter((source) => !isFolderSource(source));
  if (folderSources.length > 1) {
    console.error(`This corpus has ${folderSources.length} folder sources, so there is no single source to replace.`);
    console.error('Use `vkb source list` to see them, then `vkb source add` / `vkb source remove`.');
    process.exit(1);
  }
  const resolvedSourceRoot = resolvePath(sourceRoot);
  // Writing an unmirrorable path would lose the previous one, which the CLI never prints back.
  if (!existsSync(resolvedSourceRoot)) {
    console.error(`Source directory does not exist: ${resolvedSourceRoot}`);
    process.exit(1);
  }
  const existingMount = folderSources[0]?.mount ?? '';
  if (existingMount === '') await refuseRootMountOverNamedMounts('Setting this source');
  const replacementSources: SourceEntry[] = [{ kind: 'folder', path: resolvedSourceRoot, mount: existingMount }, ...otherSources];
  const planErrors = validateMirrorPlan(replacementSources, join(WORK_ROOT, CORPUS_CONFIG.docs_dir));
  if (planErrors.length) {
    console.error('Cannot use that source:\n  - ' + planErrors.join('\n  - '));
    process.exit(1);
  }
  return writePrivateSources(PROJECT_ID, WORK_ROOT, replacementSources);
}

/** Persist a full source list, replacing whatever was configured. */
export function setSources(sources: SourceEntry[]): string {
  return writePrivateSources(PROJECT_ID, WORK_ROOT, sources);
}
