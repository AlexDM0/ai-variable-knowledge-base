import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync
} from 'fs';
import {
  basename,
  dirname,
  join,
  posix,
  resolve,
  sep,
  win32
} from 'path';

// Everything that genuinely differs between Windows and macOS/Linux lives here.

export const IS_WINDOWS = process.platform === 'win32';

export function venvPythonPath(toolRoot: string): string {
  return IS_WINDOWS ? join(toolRoot, '.venv', 'Scripts', 'python.exe') : join(toolRoot, '.venv', 'bin', 'python');
}

export function setupScriptCommand(toolRoot: string, options: { fromInit?: boolean; instructOnly?: boolean } = {}): string[] {
  if (IS_WINDOWS) {
    const scriptFlags = [...(options.fromInit ? ['-FromInit'] : []), ...(options.instructOnly ? ['-InstructOnly'] : [])];
    return ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(toolRoot, 'setup.ps1'), ...scriptFlags];
  }
  const scriptFlags = [...(options.fromInit ? ['--from-init'] : []), ...(options.instructOnly ? ['--instruct-only'] : [])];
  return ['bash', join(toolRoot, 'setup.sh'), ...scriptFlags];
}

/** `explorer.exe` on Windows takes the path as a plain argument (and exits non-zero even on success). */
export function openFileCommand(file: string): string[] {
  if (IS_WINDOWS) return ['explorer.exe', file];
  if (process.platform === 'darwin') return ['open', file];
  return ['xdg-open', file];
}

/** PATH first, then `extraCandidates` for installers that do not touch PATH. */
export function findExecutable(name: string, extraCandidates: string[] = []): string | null {
  const onPath = Bun.which(name);
  if (onPath) return onPath;
  for (const candidate of extraCandidates) {
    try {
      // statSync follows symlinks: package managers install executables as links.
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // not here; try the next one
    }
  }
  return null;
}

/** Percent-encoded per segment, so `#`, `?` or `%` in a folder name cannot truncate the URL. */
export function fileUrl(absolutePath: string): string {
  return Bun.pathToFileURL(absolutePath).href;
}

/** The path grammar a containment question is judged under, as a value so tests can pass either flavour. */
export interface PathFlavour {
  /** Structural rather than the `path` module's type, so a test can emulate another host's `resolve`. */
  readonly paths:                       {
    resolve(...pathSegments: string[]): string;
    parse(path: string): { root: string };
    sep: string;
  };
  /**
   * A never-touched stand-in root for the lexical check. It must name a drive on Windows, or
   * `resolve` stamps the working directory's drive onto the landing path and no prefix ever matches.
   */
  readonly probeRoot:                   string;
  /**
   * Windows only. An approximation: case-insensitivity belongs to the volume (macOS APFS folds by
   * default), so on POSIX this errs in the unsafe direction.
   */
  readonly comparesCaseInsensitively:   boolean;
  readonly treatsBackslashAsSeparator:  boolean;
  /** Windows trims trailing spaces and dots before lookup, so `".. "` opens the parent there. */
  readonly stripsTrailingSpacesAndDots: boolean;
}

export const POSIX_PATH_FLAVOUR: PathFlavour = {
  paths:                       posix,
  probeRoot:                   '/vkb-containment-probe',
  comparesCaseInsensitively:   false,
  treatsBackslashAsSeparator:  false,
  stripsTrailingSpacesAndDots: false
};

/** `C:` is arbitrary; the answer is drive-independent because `namesARootOfItsOwn` runs before `resolve`. */
export const WINDOWS_PATH_FLAVOUR: PathFlavour = {
  paths:                       win32,
  probeRoot:                   'C:\\vkb-containment-probe',
  comparesCaseInsensitively:   true,
  treatsBackslashAsSeparator:  true,
  stripsTrailingSpacesAndDots: true
};

const CURRENT_PATH_FLAVOUR: PathFlavour = IS_WINDOWS ? WINDOWS_PATH_FLAVOUR : POSIX_PATH_FLAVOUR;

function samePathIn(pathFlavour: PathFlavour, left: string, right: string): boolean {
  return pathFlavour.comparesCaseInsensitively ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function samePath(left: string, right: string): boolean {
  return samePathIn(CURRENT_PATH_FLAVOUR, left, right);
}

function isAtOrUnderIn(pathFlavour: PathFlavour, resolvedRoot: string, candidatePath: string): boolean {
  if (samePathIn(pathFlavour, candidatePath, resolvedRoot)) return true;
  const separator = pathFlavour.paths.sep;
  const rootPrefix = resolvedRoot.endsWith(separator) ? resolvedRoot : resolvedRoot + separator;
  return samePathIn(pathFlavour, candidatePath.slice(0, rootPrefix.length), rootPrefix);
}

/**
 * Both arguments must already be resolved: this compares path text, segment-aligned. On POSIX it
 * does not fold case even on a case-insensitive volume; `isInsideOnThisFilesystem` answers that.
 */
export function isAtOrUnder(resolvedRoot: string, candidatePath: string): boolean {
  return isAtOrUnderIn(CURRENT_PATH_FLAVOUR, resolvedRoot, candidatePath);
}

const DOTS_AND_SPACES_ONLY = /^[. ]+$/;

/**
 * Windows only: a whole segment of dots and spaces trims into a traversal (`".. "` names the parent,
 * `"..."` vanishes), so it is rejected. On POSIX such a name is an ordinary directory.
 */
function hasASegmentTheOperatingSystemTrimsIntoATraversal(pathFlavour: PathFlavour, relativePath: string): boolean {
  if (!pathFlavour.stripsTrailingSpacesAndDots) return false;
  const segments = pathFlavour.treatsBackslashAsSeparator ? relativePath.split(/[\\/]/) : relativePath.split('/');
  return segments.some((segment) => segment !== '' && DOTS_AND_SPACES_ONLY.test(segment));
}

/**
 * A config path key is relative, so a value carrying a root or drive (`C:foo` is drive-relative on
 * Windows) is refused before `resolve`, which would merge it rather than refuse it. `parse` per
 * flavour, because a colon is an ordinary filename character on POSIX.
 */
function namesARootOfItsOwn(pathFlavour: PathFlavour, value: string): boolean {
  return pathFlavour.paths.parse(value).root !== '';
}

/** Exported so a test can exercise the Windows rules on any host; callers want `relativePathStaysStrictlyInside`. */
export function relativePathStaysStrictlyInsideOnPlatform(pathFlavour: PathFlavour, relativePath: string): boolean {
  if (namesARootOfItsOwn(pathFlavour, relativePath)) return false;
  if (hasASegmentTheOperatingSystemTrimsIntoATraversal(pathFlavour, relativePath)) return false;
  const landingPath = pathFlavour.paths.resolve(pathFlavour.probeRoot, relativePath);
  if (samePathIn(pathFlavour, landingPath, pathFlavour.probeRoot)) return false;
  return isAtOrUnderIn(pathFlavour, pathFlavour.probeRoot, landingPath);
}

/**
 * True when `relativePath`, joined onto a directory, lands strictly inside it. A property rather
 * than a list of spellings: `"."`, `"a/.."` and `""` collapse onto the root, and `docs_dir` on the
 * working directory would make `vkb sync` delete the knowledge base. Root-independent and lexical,
 * so it can judge directories that do not exist yet.
 */
export function relativePathStaysStrictlyInside(relativePath: string): boolean {
  return relativePathStaysStrictlyInsideOnPlatform(CURRENT_PATH_FLAVOUR, relativePath);
}

/**
 * The symlink-free form of an absolute path whose tail may not exist yet. Plain `realpathSync`,
 * not `.native`, which can return a `\\?\`-prefixed or recased path on Windows.
 */
export function realPathAllowingMissingTail(absolutePath: string): string {
  let existingAncestor = absolutePath;
  const missingSegments: string[] = [];
  for (;;) {
    try {
      const resolvedAncestor = realpathSync(existingAncestor);
      return missingSegments.length ? join(resolvedAncestor, ...missingSegments) : resolvedAncestor;
    } catch {
      const parentDirectory = dirname(existingAncestor);
      // Nothing along the path resolves: the lexical form is the best answer left.
      if (parentDirectory === existingAncestor) return absolutePath;
      missingSegments.unshift(basename(existingAncestor));
      existingAncestor = parentDirectory;
    }
  }
}

/**
 * Resolves a user-supplied relative path under `rootDirectory`, or null when it escapes (`..`, an
 * absolute or drive-relative path, a symlink out). Checked lexically and then on the real form of
 * both sides, since derived paths are written and deleted, not only read.
 */
export function resolveInsideRoot(rootDirectory: string, relativePath: string): string | null {
  const resolvedRoot = resolve(rootDirectory);
  const resolvedPath = resolve(resolvedRoot, relativePath);
  if (!isAtOrUnder(resolvedRoot, resolvedPath)) return null;
  if (!isAtOrUnder(realPathAllowingMissingTail(resolvedRoot), realPathAllowingMissingTail(resolvedPath))) return null;
  // The lexical form is returned, so callers print and store the path the user named.
  return resolvedPath;
}

export function directoryLinksTo(linkPath: string, targetDirectory: string): boolean {
  try {
    return lstatSync(linkPath).isSymbolicLink() && samePath(realpathSync(linkPath), realpathSync(targetDirectory));
  } catch {
    return false;
  }
}

export type DirectoryLinkKind = 'symlink' | 'junction' | 'copy';

/** A symlink or junction is removed as a link, never recursively, or its target's contents would go. */
export function removeLinkOrDirectory(path: string): void {
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    return;
  }
  if (stats.isSymbolicLink()) {
    // A junction reads as a symlink but can only be removed with rmdir.
    try {
      unlinkSync(path);
    } catch {
      rmdirSync(path);
    }
    return;
  }
  rmSync(path, { recursive: true, force: true });
}

/** Windows without symlink privileges gets a junction, and failing that a copy (which does not track edits). */
export function linkDirectory(targetDirectory: string, linkPath: string): DirectoryLinkKind {
  removeLinkOrDirectory(linkPath);
  mkdirSync(dirname(linkPath), { recursive: true });
  if (!IS_WINDOWS) {
    symlinkSync(targetDirectory, linkPath);
    return 'symlink';
  }
  try {
    symlinkSync(targetDirectory, linkPath, 'junction');
    return 'junction';
  } catch {
    cpSync(targetDirectory, linkPath, { recursive: true });
    return 'copy';
  }
}

/** Marks a file in a directory vkb shares (`.claude/agents/`) as vkb's to replace, so a user's own file is never touched. */
export const VKB_OWNED_FILE_MARKER = 'installed by vkb';

export type OwnedFileLinkKind = 'symlink' | 'copy' | 'unchanged' | 'foreign-file-left-alone';

export function fileLinksTo(linkPath: string, targetFile: string): boolean {
  try {
    return lstatSync(linkPath).isSymbolicLink() && samePath(realpathSync(linkPath), realpathSync(targetFile));
  } catch {
    return false;
  }
}

/**
 * Installs into a directory vkb does not own: a real file without `VKB_OWNED_FILE_MARKER` is left
 * alone and reported; a symlink or a marked copy is ours to replace.
 */
export function linkOwnedFile(targetFile: string, linkPath: string): OwnedFileLinkKind {
  if (fileLinksTo(linkPath, targetFile)) return 'unchanged';

  let existing;
  try {
    existing = lstatSync(linkPath);
  } catch {
    existing = null;
  }
  if (existing && !existing.isSymbolicLink()) {
    let carriesMarker = false;
    try {
      carriesMarker = readFileSync(linkPath, 'utf8').includes(VKB_OWNED_FILE_MARKER);
    } catch {
      carriesMarker = false;
    }
    if (!carriesMarker) return 'foreign-file-left-alone';
    if (readFileSync(linkPath, 'utf8') === readFileSync(targetFile, 'utf8')) return 'unchanged';
  }

  if (existing) {
    // Only a symlink or a marked copy reaches here; unlinkSync removes the entry, never its target.
    unlinkSync(linkPath);
  }
  mkdirSync(dirname(linkPath), { recursive: true });
  if (!IS_WINDOWS) {
    symlinkSync(targetFile, linkPath);
    return 'symlink';
  }
  try {
    symlinkSync(targetFile, linkPath, 'file');
    return 'symlink';
  } catch {
    // The marker lives in the file itself so a copy carries it.
    copyFileSync(targetFile, linkPath);
    return 'copy';
  }
}

/**
 * Removes a link vkb installed whose target has disappeared, and only that: a symlink recorded to
 * exactly `targetFile`, which no longer exists.
 */
export function removeDanglingOwnedFileLink(targetFile: string, linkPath: string): boolean {
  let entry;
  try {
    entry = lstatSync(linkPath);
  } catch {
    return false;
  }
  if (!entry.isSymbolicLink()) return false;
  let recordedTarget;
  try {
    recordedTarget = readlinkSync(linkPath);
  } catch {
    return false;
  }
  // Only Windows folds case, so a differently cased link on macOS is left alone — the safe direction.
  if (!samePath(recordedTarget, targetFile)) return false;
  if (existsSync(targetFile)) return false;
  unlinkSync(linkPath);
  return true;
}

/** Stored paths use "/" everywhere; elsewhere than Windows a backslash is a legal filename character. */
export function toPosixPath(path: string): string {
  return IS_WINDOWS ? path.split(sep).join('/') : path;
}
