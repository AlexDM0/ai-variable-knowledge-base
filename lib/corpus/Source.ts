import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'fs';
import { homedir } from 'os';
import { join }    from 'path';
import { CONFIG }  from '../Config';

/** Source paths are kept out of the working directory, so an assistant inside it cannot discover the originals. */
export const PRIVATE_ROOT = CONFIG.privateHomeDirectory ?? join(homedir(), '.vkb');

/**
 * `mount` is the subdirectory of `docs_dir` this source populates, part of every document path below
 * it. The empty mount `""` is the root of `docs_dir`, allowed only for a lone source.
 */
export interface FolderSource {
  kind:  'folder';
  path:  string;
  mount: string;
}

/**
 * One dataset file the org tool (`teams-org`) reads. vkb never parses it, and its copy lives in
 * `<kb_dir>/orgcharts/<mount>/`, outside `docs_dir`. Its mount is never `""`.
 */
export interface OrgchartSource {
  kind:  'orgchart';
  path:  string;
  mount: string;
}

/**
 * A new kind must be handled by `isUsableSourceEntry` here and by the three switches in
 * `lib/corpus/SourceMirror.ts` (`sourceIsReachable`, `mountDirectoryFor`, `mirrorSource`).
 */
export type SourceEntry = FolderSource | OrgchartSource;

export interface PrivateProjectConfig {
  work_root:    string;
  sources:      SourceEntry[];
  /** Legacy single-source key: still read, and written alongside `sources` while one root folder source expresses it. */
  source_root?: string;
}

/** `privateRoot` is a parameter so a throwaway corpus (`vkb fixture new`) can register elsewhere than `~/.vkb`. */
export function privateConfigFile(projectId: string, privateRoot: string = PRIVATE_ROOT): string {
  return join(privateRoot, projectId, 'config.json');
}

/** Hand-edited configs are expected, so a malformed entry is dropped with a warning. */
function isUsableSourceEntry(candidate: unknown): candidate is SourceEntry {
  if (typeof candidate !== 'object' || candidate === null) return false;
  const entry = candidate as Partial<Record<keyof FolderSource, unknown>>;
  if (typeof entry.path !== 'string' || entry.path.length === 0 || typeof entry.mount !== 'string') return false;
  // An org chart needs a mount of its own: the empty mount is a folder source's copy-root form only.
  if (entry.kind === 'orgchart') return entry.mount.length > 0;
  return entry.kind === 'folder';
}

// Printed once per process per text, since the private config is read several times per command.
const unusableSourceWarningsPrinted = new Set<string>();

function normalizePrivateConfig(raw: Partial<PrivateProjectConfig>, configFile: string): PrivateProjectConfig {
  const declaredSources: unknown[] = Array.isArray(raw.sources) ? raw.sources : [];
  const sources = declaredSources.filter(isUsableSourceEntry);
  if (sources.length !== declaredSources.length) {
    const warning = `Warning: ${configFile} has ${declaredSources.length - sources.length} unusable source entr(y/ies) — ignoring them.`;
    if (!unusableSourceWarningsPrinted.has(warning)) {
      unusableSourceWarningsPrinted.add(warning);
      console.error(warning);
      console.error('  Each entry needs {"kind": "folder", "path": "<absolute path>", "mount": "<folder name or empty>"}');
      console.error('  or {"kind": "orgchart", "path": "<absolute path of the dataset file>", "mount": "<folder name>"}.');
    }
  }
  // `sources` wins over the legacy `source_root` when both are present. The upgrade is in memory only:
  // this runs at import for every command, read-only ones included.
  if (sources.length === 0 && declaredSources.length === 0 && raw.source_root) {
    return { work_root: raw.work_root ?? '', sources: [{ kind: 'folder', path: raw.source_root, mount: '' }] };
  }
  return { ...raw, work_root: raw.work_root ?? '', sources };
}

export function readPrivateConfig(projectId: string, privateRoot: string = PRIVATE_ROOT): PrivateProjectConfig | null {
  const configFile = privateConfigFile(projectId, privateRoot);
  if (!projectId || !existsSync(configFile)) return null;
  try {
    return normalizePrivateConfig(JSON.parse(readFileSync(configFile, 'utf8')) as Partial<PrivateProjectConfig>, configFile);
  } catch {
    return null;
  }
}

/**
 * Write the private sources for a project; returns the file written. The legacy `source_root` is
 * echoed only while the config is one root folder source, so an older vkb still finds it.
 */
export function writePrivateSources(projectId: string, workRoot: string, sources: SourceEntry[], privateRoot: string = PRIVATE_ROOT): string {
  const configFile = privateConfigFile(projectId, privateRoot);
  mkdirSync(join(privateRoot, projectId), { recursive: true, mode: 0o700 });
  const onlySource = sources.length === 1 ? sources[0] : undefined;
  const legacyPath = onlySource?.kind === 'folder' && onlySource.mount === '' ? onlySource.path : undefined;
  const { source_root: _droppedLegacyKey, ...existing } = readPrivateConfig(projectId, privateRoot) ?? {};
  const config: PrivateProjectConfig = {
    ...existing,
    work_root: workRoot,
    sources,
    ...(legacyPath ? { source_root: legacyPath } : {}),
  };
  writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  return configFile;
}

/** Point a project at a single folder source at the root of `docs_dir` — the pre-`sources` case. */
export function writePrivateSourceRoot(projectId: string, workRoot: string, sourceRoot: string, privateRoot: string = PRIVATE_ROOT): string {
  return writePrivateSources(projectId, workRoot, [{ kind: 'folder', path: sourceRoot, mount: '' }], privateRoot);
}

/** The pre-`sources[]` shape, for fixtures; written here beside `normalizePrivateConfig`, which defines its meaning. */
export function writeLegacyPrivateSourceRoot(projectId: string, workRoot: string, sourceRoot: string, privateRoot: string = PRIVATE_ROOT): string {
  const configFile = privateConfigFile(projectId, privateRoot);
  mkdirSync(join(privateRoot, projectId), { recursive: true, mode: 0o700 });
  writeFileSync(configFile, JSON.stringify({ work_root: workRoot, source_root: sourceRoot }, null, 2) + '\n', { mode: 0o600 });
  return configFile;
}
