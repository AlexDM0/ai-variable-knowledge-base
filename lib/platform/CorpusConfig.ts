import {
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'fs';
import { homedir } from 'os';
import {
  dirname,
  isAbsolute,
  join,
  resolve
} from 'path';
import { PICTURE_COVERAGE_FLOOR_RANGE, RENDER_DPI_RANGE, type VkbConfig } from '../constants/CorpusDefaults';
import { CONFIG_FILE, HAS_CONFIG }                                        from './Paths';
import { isAtOrUnder, realPathAllowingMissingTail }                       from './Platform';

export function expandUser(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path;
}

function stripSurroundingQuotes(path: string): string {
  const trimmed = path.trim();
  if (trimmed.length >= 2) {
    const firstCharacter = trimmed[0];
    const lastCharacter = trimmed[trimmed.length - 1];
    if ((firstCharacter === '"' || firstCharacter === '\'') && lastCharacter === firstCharacter) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

export function resolvePath(path: string): string {
  return resolve(expandUser(stripSurroundingQuotes(path)));
}

/**
 * Lexical containment of resolved paths: folds case on Windows only and follows no symlink. For a
 * directory that may not exist yet; `isInsideOnThisFilesystem` is what a mirror plan asks.
 */
export function isInside(childPath: string, parentPath: string): boolean {
  return isAtOrUnder(resolve(parentPath), resolve(childPath));
}

/**
 * Device and inode: the device matters because one inode number occurs on every mounted volume.
 * Takes a stat so the spec can prove the device half, which no temporary directory can cross.
 */
export function filesystemEntryIdentity(status: { dev: bigint; ino: bigint }): string {
  return `${status.dev}:${status.ino}`;
}

/**
 * One `stat` (following symlinks) as three answers, so "nothing here" differs from "cannot say".
 * It never throws and never carries the error out: the message would quote a private source path.
 */
type FilesystemEntry =
  | { kind: 'identity'; identity: string }
  | { kind: 'nothing' }
  | { kind: 'unreadable' };

function filesystemEntryAt(path: string): FilesystemEntry {
  try {
    const status = statSync(path, { bigint: true, throwIfNoEntry: false });
    return status ? { kind: 'identity', identity: filesystemEntryIdentity(status) } : { kind: 'nothing' };
  } catch {
    return { kind: 'unreadable' };
  }
}

export type PathReadability = 'readable' | 'absent' | 'unreadable';

/**
 * Whether containment can be answered about `path`, and if not, whether it is absent or refused,
 * so `validateMirrorPlan` can skip an unreadable source but refuse an unreadable working copy. One
 * `stat` answers for every ancestor too, since it needs search permission on each.
 */
export function pathReadabilityOnThisFilesystem(path: string): PathReadability {
  switch (filesystemEntryAt(resolve(path)).kind) {
    case 'identity':   return 'readable';
    case 'nothing':    return 'absent';
    case 'unreadable': return 'unreadable';
  }
}

/**
 * `isInside` asked of the disk: the lexical answer first, then every prefix of the child's canonical
 * path compared by identity with the parent, which catches case and Unicode folding, symlinks,
 * junctions and hardlinked directories. A mirror deletes what it thinks the source lacks, so an
 * unreadable path fails closed as inside. Known gap: a Linux bind mount gives one tree two devices.
 * `isAtOrUnder` must stay lexical: it is asked about directories that do not exist yet.
 */
export function isInsideOnThisFilesystem(childPath: string, parentPath: string): boolean {
  if (isInside(childPath, parentPath)) return true;
  const parentEntry = filesystemEntryAt(resolve(parentPath));
  if (parentEntry.kind === 'unreadable') return true;
  if (parentEntry.kind === 'nothing') return false;
  let walkedPath = realPathAllowingMissingTail(resolve(childPath));
  for (;;) {
    // A prefix that opens nothing is the re-appended missing tail: skip it and keep climbing.
    const walkedEntry = filesystemEntryAt(walkedPath);
    if (walkedEntry.kind === 'unreadable') return true;
    if (walkedEntry.kind === 'identity' && walkedEntry.identity === parentEntry.identity) return true;
    const parentDirectory = dirname(walkedPath);
    if (parentDirectory === walkedPath) return false;
    walkedPath = parentDirectory;
  }
}

/**
 * One directory rather than one inside the other, by identity so case-folded spellings match.
 * Not fail-closed: the containment checks beside it already refuse an unreadable path.
 */
export function isTheSameFolderOnThisFilesystem(leftPath: string, rightPath: string): boolean {
  if (resolve(leftPath) === resolve(rightPath)) return true;
  const left = filesystemEntryAt(resolve(leftPath));
  const right = filesystemEntryAt(resolve(rightPath));
  return left.kind === 'identity' && right.kind === 'identity' && left.identity === right.identity;
}

/** `docs_dir` itself for the root mount, else a subfolder. */
export function mountDirectoryOf(mount: string, docsCopy: string): string {
  return mount ? join(docsCopy, mount) : docsCopy;
}

/** A mount is the first segment of every document identity below it, so it must be one plain, visible name. */
export function validateMountName(mount: string): string | null {
  const normalized = mount.normalize('NFC');
  if (normalized !== mount) return `mount "${mount}" must be written in Unicode NFC`;
  if (!normalized) return 'mount name is empty (only the single root source may use the empty mount)';
  if (normalized !== normalized.trim()) return `mount "${mount}" has leading or trailing whitespace`;
  if (/[\\/]/.test(normalized)) return `mount "${mount}" must be a single folder name, without "/" or "\\"`;
  if (normalized === '.' || normalized === '..') return `mount "${mount}" is not a usable folder name`;
  // The mirror and sync.py skip these, so the documents would be copied and never indexed.
  if (normalized.startsWith('.')) return `mount "${mount}" starts with a dot, which vkb skips as hidden — pick another name`;
  if (normalized.startsWith('~$') || normalized.startsWith('.~lock.')) return `mount "${mount}" looks like an office lock file, which vkb skips`;
  return null;
}

export function writeConfig(workRoot: string, config: VkbConfig): void {
  const vkbDirectory = join(workRoot, '.vkb');
  mkdirSync(vkbDirectory, { recursive: true });
  writeFileSync(join(vkbDirectory, 'config.json'), JSON.stringify(config, null, 2) + '\n');
}

// Keys settable via `vkb config set`; array keys take a comma-separated value.
const SCALAR_KEYS = new Set([
  'corpus_name',
  'content_language',
  'docs_dir',
  'kb_dir',
  'output_dir',
  'summaries_dir',
  'glossary_file',
  'render_converter',
  // Validated against the model table in `cli/config/ConfigCommand.ts`; this layer cannot import it.
  'embedding_model',
]);
const ARRAY_KEYS = new Set(['card_source_labels', 'confidential_markers']);
const INTEGER_KEYS = new Set(['render_dpi']);
// Apart from INTEGER_KEYS, whose digits-only test would refuse `0.06`.
const FRACTION_KEYS = new Set(['picture_coverage_floor']);
const RELATIVE_PATH_KEYS = new Set(['docs_dir', 'kb_dir', 'output_dir', 'summaries_dir', 'glossary_file']);

/** Read by the "unknown key" message and shell completion; `source_root` is written by `lib/corpus/SourcePlan.ts`. */
export const SETTABLE_CONFIG_KEYS: readonly string[] = [...SCALAR_KEYS, ...ARRAY_KEYS, ...INTEGER_KEYS, ...FRACTION_KEYS, 'source_root'].sort();

function isSafeRelativeEntry(entry: string): boolean {
  return entry.length > 0 && !isAbsolute(entry) && !entry.split(/[\\/]+/).includes('..');
}

/** A refused value, with the sentence a person is shown. */
export class ConfigValueRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigValueRefusal';
  }
}

/** Prints a refusal and exits 1. `source_root` is not handled here: it lives in the private config. */
export async function setConfigValue(key: string, value: string, options: { asPath?: boolean } = {}): Promise<void> {
  try {
    await writeConfigValue(key, value, options);
  } catch (error) {
    if (!(error instanceof ConfigValueRefusal)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}

/**
 * Throws `ConfigValueRefusal` rather than exiting, so `vkb open` can call it inside a request.
 * A running process does not see the new value: `CORPUS_CONFIG` is read once at load.
 */
export async function writeConfigValue(key: string, value: string, options: { asPath?: boolean } = {}): Promise<string | number | string[]> {
  if (!HAS_CONFIG) throw new ConfigValueRefusal('No vkb working directory here. Run `vkb init` or cd into one first.');
  if (!SCALAR_KEYS.has(key) && !ARRAY_KEYS.has(key) && !INTEGER_KEYS.has(key) && !FRACTION_KEYS.has(key)) {
    throw new ConfigValueRefusal(`Unknown config key: ${key}\nSettable keys: ${SETTABLE_CONFIG_KEYS.join(', ')}`);
  }
  if (INTEGER_KEYS.has(key) && !/^\d+$/.test(value.trim())) throw new ConfigValueRefusal(`${key} takes a whole number, not ${JSON.stringify(value)}.`);
  if (FRACTION_KEYS.has(key) && !/^\d+(\.\d+)?$/.test(value.trim())) {
    throw new ConfigValueRefusal(`${key} takes a number between 0 and 1, not ${JSON.stringify(value)}.`);
  }
  if (key === 'render_dpi') {
    const dpi = Number(value.trim());
    if (dpi < RENDER_DPI_RANGE.lowest || dpi > RENDER_DPI_RANGE.highest) {
      throw new ConfigValueRefusal(`render_dpi must be between ${RENDER_DPI_RANGE.lowest} and ${RENDER_DPI_RANGE.highest}; ${dpi} is outside that range.`);
    }
  }
  if (key === 'picture_coverage_floor') {
    const floor = Number(value.trim());
    if (floor < PICTURE_COVERAGE_FLOOR_RANGE.lowest || floor > PICTURE_COVERAGE_FLOOR_RANGE.highest) {
      throw new ConfigValueRefusal(
        `picture_coverage_floor is a share of a unit's area: ${PICTURE_COVERAGE_FLOOR_RANGE.lowest} to ${PICTURE_COVERAGE_FLOOR_RANGE.highest}, ` +
          `and ${floor} is outside that. 0.06 is the default; 0 describes every picture with a record.`,
      );
    }
  }
  const parsedValue = ARRAY_KEYS.has(key)
    ? value.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0)
    : INTEGER_KEYS.has(key) || FRACTION_KEYS.has(key)
      ? Number(value.trim())
      : options.asPath
        ? resolvePath(value)
        : value;
  if (RELATIVE_PATH_KEYS.has(key)) {
    const entries = Array.isArray(parsedValue) ? parsedValue : [String(parsedValue)];
    if (!entries.every(isSafeRelativeEntry)) {
      throw new ConfigValueRefusal(`${key} must stay inside the working directory: relative path(s) only, no ".." and no absolute paths.`);
    }
  }
  let config: Record<string, unknown>;
  try {
    config = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) as Record<string, unknown>;
  } catch {
    throw new ConfigValueRefusal(`Cannot update ${key}: ${CONFIG_FILE} is not valid JSON — fix that file first.`);
  }
  config[key] = parsedValue;
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');
  return parsedValue;
}
