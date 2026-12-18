// A probe process, because `validateMirrorPlan` reads `WORK_ROOT` and `ORGCHARTS`, bound at module load.
import { describe, expect, test } from 'bun:test';

import { runScratchCorpusProbe } from '../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }     from '../tooling/dev/LibraryModule';

interface PlanVerdicts {
  scratchRoot:           string;
  datasetInsideFolder:   string[];
  datasetThroughSymlink: string[];
  datasetNotYetThere:    string[];
  datasetElsewhere:      string[];
  datasetBesideAPrefix:  string[];
}

async function measurePlans(): Promise<PlanVerdicts> {
  return runScratchCorpusProbe<PlanVerdicts>({}, [
    `import { validateMirrorPlan } from ${JSON.stringify(libraryModulePath('corpus/SourcePlan.ts'))};`,
    `import { DOCS } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
    'import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "fs";',
    'import { tmpdir } from "os";',
    'import { join } from "path";',

    'const scratchRoot = mkdtempSync(join(tmpdir(), "vkb-source-plan-"));',
    'const folderPath = join(scratchRoot, "Example Agency Corpus");',
    'mkdirSync(join(folderPath, "People"), { recursive: true });',
    'const datasetInside = join(folderPath, "People", "Example Agency org.json");',
    'writeFileSync(datasetInside, "{}");',
    // The same folder reached through a symlink: lexically elsewhere, really inside.
    'const linkPath = join(scratchRoot, "Linked");',
    'symlinkSync(folderPath, linkPath);',
    'mkdirSync(join(scratchRoot, "Private exports"), { recursive: true });',
    'const datasetElsewhere = join(scratchRoot, "Private exports", "Example Agency org.json");',
    'writeFileSync(datasetElsewhere, "{}");',
    // A folder whose name merely starts with the source folder's name is another folder.
    'mkdirSync(join(scratchRoot, "Example Agency CorpusBackup"), { recursive: true });',
    'const datasetBesideAPrefix = join(scratchRoot, "Example Agency CorpusBackup", "Example Agency org.json");',
    'writeFileSync(datasetBesideAPrefix, "{}");',

    'const planWith = (datasetPath) => validateMirrorPlan([',
    '  { kind: "folder", path: folderPath, mount: "Strategie" },',
    '  { kind: "orgchart", path: datasetPath, mount: "people" },',
    '], DOCS);',
    'console.log(JSON.stringify({',
    '  scratchRoot,',
    '  datasetInsideFolder:   planWith(datasetInside),',
    '  datasetThroughSymlink: planWith(join(linkPath, "People", "Example Agency org.json")),',
    '  datasetNotYetThere:    planWith(join(folderPath, "Later", "Example Agency org.json")),',
    '  datasetElsewhere:      planWith(datasetElsewhere),',
    '  datasetBesideAPrefix:  planWith(datasetBesideAPrefix),',
    '}));',
  ].join('\n'));
}

describe('validateMirrorPlan: an org chart inside a folder source', () => {
  test('is refused lexically and by real path, named by mount, and a dataset outside passes', async () => {
    const verdicts = await measurePlans();
    const expectedRefusal = 'the org chart at mount "people" is a file inside the folder source mounted at "Strategie", '
      + 'whose mirror would copy the people dataset into the working copy as a document — move the dataset out of that folder';

    expect(verdicts.datasetInsideFolder).toEqual([expectedRefusal]);
    // Configured through a symlink, so only the real path shows it is the same tree.
    expect(verdicts.datasetThroughSymlink).toEqual([expectedRefusal]);
    // Not on disk yet: the configured spelling alone is enough to see it.
    expect(verdicts.datasetNotYetThere).toEqual([expectedRefusal]);

    expect(verdicts.datasetElsewhere).toEqual([]);
    expect(verdicts.datasetBesideAPrefix).toEqual([]);

    // The plan's errors are printed; a source path never is.
    for (const errors of [verdicts.datasetInsideFolder, verdicts.datasetThroughSymlink, verdicts.datasetNotYetThere]) {
      expect(errors.join('\n')).not.toContain(verdicts.scratchRoot);
    }
  }, 30_000);
});

interface ContainmentVerdicts {
  scratchRoot:                 string;
  workingCopyInsideTheSource:  string[];
  sourceInsideTheWorkingCopy:  string[];
  sourceElsewhere:             string[];
  /** A source that is a link to the working copy itself, mounted at the copy root. */
  sourceThatIsTheWorkingCopy:  string[];
  /** The three shapes a `stat` cannot answer, each as a configured folder source. */
  sourceThroughARegularFile:   string[];
  sourceThroughASymlinkCycle:  string[];
  sourceUnderALockedFolder:    string[];
  /** A locked source beside a perfectly ordinary one, and beside an org chart that is nowhere near it. */
  sourceBesideALockedOne:      string[];
  orgchartBesideALockedOne:    string[];
  /** The working-copy side: the copy root itself, one mount directory, and the org charts' copies. */
  workingCopyRootCannotBeRead: string[];
  mountDirectoryCannotBeRead:  string[];
  orgchartCopiesCannotBeRead:  string[];
  /** False when the probe ran as root, where `chmod 000` denies nothing and EACCES cannot be staged. */
  lockedFolderReallyDeniesIt:  boolean;
}

/**
 * Folder sources lexically elsewhere but really inside (via symlinks), and the three shapes no `stat`
 * can answer (ENOTDIR, ELOOP, EACCES) staged as a source and as the working copy. Cleanup runs in
 * `finally`: a leftover `chmod 000` directory would break the parent's scratch cleanup.
 */
async function measureContainment(): Promise<ContainmentVerdicts> {
  return runScratchCorpusProbe<ContainmentVerdicts>({}, [
    `import { validateMirrorPlan } from ${JSON.stringify(libraryModulePath('corpus/SourcePlan.ts'))};`,
    `import { DOCS, ORGCHARTS, WORK_ROOT } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
    'import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "fs";',
    'import { tmpdir } from "os";',
    'import { dirname, join } from "path";',

    'const scratchRoot = mkdtempSync(join(tmpdir(), "vkb-source-plan-containment-"));',
    // A source linking to the whole working directory.
    'const linkToTheWorkingDirectory = join(scratchRoot, "Example Agency Corpus");',
    'symlinkSync(WORK_ROOT, linkToTheWorkingDirectory);',
    // The mirror image: a folder source that is a link to a directory inside the working copy.
    'const folderInsideTheWorkingCopy = join(DOCS, "Team");',
    'mkdirSync(folderInsideTheWorkingCopy, { recursive: true });',
    'const linkIntoTheWorkingCopy = join(scratchRoot, "Linked team");',
    'symlinkSync(folderInsideTheWorkingCopy, linkIntoTheWorkingCopy);',
    // The working copy itself under a second spelling.
    'const linkToTheWorkingCopy = join(scratchRoot, "Mirrored copy");',
    'symlinkSync(DOCS, linkToTheWorkingCopy);',
    // A folder really elsewhere, so the check is shown not refusing everything.
    'const folderElsewhere = join(scratchRoot, "Private exports");',
    'mkdirSync(folderElsewhere, { recursive: true });',
    'const datasetElsewhere = join(folderElsewhere, "Example Agency org.json");',
    'writeFileSync(datasetElsewhere, "{}");',
    'const regularFile = join(scratchRoot, "Reading list.txt");',
    'writeFileSync(regularFile, "not a directory\\n");',
    'symlinkSync(join(scratchRoot, "Loop B"), join(scratchRoot, "Loop A"));',
    'symlinkSync(join(scratchRoot, "Loop A"), join(scratchRoot, "Loop B"));',
    'const lockedFolder = join(scratchRoot, "Locked share");',
    'mkdirSync(join(lockedFolder, "Team"), { recursive: true });',
    'chmodSync(lockedFolder, 0o000);',
    'const lockedSource = join(lockedFolder, "Team");',
    'let lockedFolderReallyDeniesIt = false;',
    'try { statSync(lockedSource); } catch { lockedFolderReallyDeniesIt = true; }',
    // Working-copy side; inside WORK_ROOT so the "resolves outside" rule, which prints the path, cannot fire first.
    'const lockedWorkingCopyParent = join(WORK_ROOT, "Locked parent");',
    'mkdirSync(join(lockedWorkingCopyParent, "01 - Sources"), { recursive: true });',
    'const unreadableWorkingCopyRoot = join(lockedWorkingCopyParent, "01 - Sources");',
    'chmodSync(lockedWorkingCopyParent, 0o000);',
    'const lockedWorkingCopy = join(WORK_ROOT, "Locked copy");',
    'mkdirSync(lockedWorkingCopy, { recursive: true });',
    'chmodSync(lockedWorkingCopy, 0o000);',
    'const orgchartCopiesParent = dirname(ORGCHARTS);',
    'mkdirSync(orgchartCopiesParent, { recursive: true });',

    'const planFor = (sourcePath) => validateMirrorPlan([{ kind: "folder", path: sourcePath, mount: "Strategie" }], DOCS);',
    'const refusalsFor = (sourcePath) => { try { return planFor(sourcePath); } catch (thrown) { return ["THREW: " + thrown.message]; } };',
    'const refusalsOf = (sources, copy) => { try { return validateMirrorPlan(sources, copy); } catch (thrown) { return ["THREW: " + thrown.message]; } };',
    'const withTheOrgchartCopiesLocked = () => {',
    '  chmodSync(orgchartCopiesParent, 0o000);',
    '  try { return refusalsOf([{ kind: "orgchart", path: datasetElsewhere, mount: "people" }], DOCS); }',
    '  finally { chmodSync(orgchartCopiesParent, 0o755); }',
    '};',
    'let verdicts;',
    'try {',
    '  verdicts = {',
    '    scratchRoot,',
    '    workingCopyInsideTheSource: refusalsFor(linkToTheWorkingDirectory),',
    '    sourceInsideTheWorkingCopy: refusalsFor(linkIntoTheWorkingCopy),',
    '    sourceElsewhere:            refusalsFor(folderElsewhere),',
    '    sourceThatIsTheWorkingCopy: refusalsOf([{ kind: "folder", path: linkToTheWorkingCopy, mount: "" }], DOCS),',
    '    sourceThroughARegularFile:  refusalsFor(join(regularFile, "Team")),',
    '    sourceThroughASymlinkCycle: refusalsFor(join(scratchRoot, "Loop A", "Team")),',
    '    sourceUnderALockedFolder:   refusalsFor(lockedSource),',
    '    sourceBesideALockedOne:     refusalsOf([',
    '      { kind: "folder", path: lockedSource, mount: "Strategie" },',
    '      { kind: "folder", path: folderElsewhere, mount: "Finance" },',
    '    ], DOCS),',
    '    orgchartBesideALockedOne:   refusalsOf([',
    '      { kind: "folder", path: lockedSource, mount: "Strategie" },',
    '      { kind: "orgchart", path: datasetElsewhere, mount: "people" },',
    '    ], DOCS),',
    '    workingCopyRootCannotBeRead: refusalsOf([{ kind: "folder", path: folderElsewhere, mount: "Strategie" }], unreadableWorkingCopyRoot),',
    '    mountDirectoryCannotBeRead:  refusalsOf([{ kind: "folder", path: folderElsewhere, mount: "Strategie" }], lockedWorkingCopy),',
    '    orgchartCopiesCannotBeRead:  withTheOrgchartCopiesLocked(),',
    '    lockedFolderReallyDeniesIt,',
    '  };',
    '} finally {',
    // Unlink links by name first so no recursive removal reaches the working directory, and unlock
    // folders so they can be listed.
    '  unlinkSync(linkToTheWorkingDirectory);',
    '  unlinkSync(linkIntoTheWorkingCopy);',
    '  unlinkSync(linkToTheWorkingCopy);',
    '  chmodSync(lockedFolder, 0o755);',
    '  chmodSync(lockedWorkingCopyParent, 0o755);',
    '  chmodSync(lockedWorkingCopy, 0o755);',
    '  rmSync(scratchRoot, { recursive: true, force: true });',
    '}',
    'console.log(JSON.stringify(verdicts));',
  ].join('\n'));
}

/** The one sentence a working-copy path this machine cannot read gets, whichever mount it belongs to. */
function workingCopyCannotBeReadRefusal(mountLabel: string): string {
  return `this machine cannot read the working copy at mount "${mountLabel}" — refused rather than missing `
    + '(a locked folder, or a share that is not answering), so whether a source lies inside it cannot be '
    + 'answered and a mirror could not write there either';
}

describe('validateMirrorPlan: a source and the working copy that are one tree on disk', () => {
  test('refuses both directions of recursion, naming the mount and not the path', async () => {
    const verdicts = await measureContainment();

    expect(verdicts.workingCopyInsideTheSource).toEqual(['the working copy is inside a source directory (would recurse; mount "Strategie")']);
    expect(verdicts.sourceInsideTheWorkingCopy).toEqual(['a source directory is inside the working copy (would recurse; mount "Strategie")']);
    expect(verdicts.sourceElsewhere).toEqual([]);

    for (const errors of [verdicts.workingCopyInsideTheSource, verdicts.sourceInsideTheWorkingCopy]) {
      expect(errors.join('\n')).not.toContain(verdicts.scratchRoot);
    }
  }, 30_000);

  test('names a source that is the working copy under another spelling as the same folder, not as recursion', async () => {
    const verdicts = await measureContainment();

    expect(verdicts.sourceThatIsTheWorkingCopy).toContain('source and working copy are the same folder (mount "/")');
    expect(verdicts.sourceThatIsTheWorkingCopy.join('\n')).not.toContain(verdicts.scratchRoot);
  }, 30_000);
});

describe('validateMirrorPlan: a path no stat can answer', () => {
  test('leaves a source this machine cannot read to the mirror, which skips it', async () => {
    const verdicts = await measureContainment();

    const unanswerableSources: [string, string[]][] = [
      ['through a regular file', verdicts.sourceThroughARegularFile],
      ['through a symlink cycle', verdicts.sourceThroughASymlinkCycle],
      // `chmod 000` denies nothing to root.
      ...(verdicts.lockedFolderReallyDeniesIt ? [['under a locked folder', verdicts.sourceUnderALockedFolder] as [string, string[]]] : []),
    ];
    for (const [shape, errors] of unanswerableSources) {
      expect(errors.join('\n'), `${shape}: the plan returns rather than throwing`).not.toContain('THREW:');
      // An unreadable source is skipped by `sourceIsReachable`, so nothing of it can be deleted.
      expect(errors, `${shape}: unreachable is the mirror's to skip, not the plan's to refuse`).toEqual([]);
    }
  }, 30_000);

  test('judges the other sources of the same plan, which one locked share used to block', async () => {
    const verdicts = await measureContainment();
    if (!verdicts.lockedFolderReallyDeniesIt) return;

    expect(verdicts.sourceBesideALockedOne, 'a readable source beside a locked one is judged on its own').toEqual([]);
    expect(verdicts.orgchartBesideALockedOne, 'and so is an org chart that is nowhere near it').toEqual([]);
  }, 30_000);

  test('refuses the plan when it is the working copy that cannot be read, with one sentence naming the mount', async () => {
    const verdicts = await measureContainment();
    if (!verdicts.lockedFolderReallyDeniesIt) return;

    expect(verdicts.workingCopyRootCannotBeRead).toEqual([workingCopyCannotBeReadRefusal('/')]);
    expect(verdicts.mountDirectoryCannotBeRead).toEqual([workingCopyCannotBeReadRefusal('Strategie')]);
    expect(verdicts.orgchartCopiesCannotBeRead).toEqual([
      'this machine cannot read the org charts\' own copies inside the working directory — refused rather than missing, '
        + 'so whether the org chart at mount "people" is already one of them cannot be answered',
    ]);

    for (const errors of [verdicts.workingCopyRootCannotBeRead, verdicts.mountDirectoryCannotBeRead, verdicts.orgchartCopiesCannotBeRead]) {
      expect(errors.join('\n'), 'a refusal names a mount and never a path').not.toContain(verdicts.scratchRoot);
      expect(errors.join('\n')).not.toContain('would recurse');
    }
  }, 30_000);
});
