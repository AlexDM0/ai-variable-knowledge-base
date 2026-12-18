// `vkb source`. No answer or refusal ever carries a source path: they stay in the private config.
// Sources are read through `currentSources()`, since a long-lived `vkb open` changes them between calls.
import { rmSync, statSync }                                             from 'fs';
import { basename }                                                     from 'path';
import { currentSources }                                               from '../../lib/corpus/ConfiguredSources';
import { loadManifest }                                                 from '../../lib/corpus/Manifest';
import { checkOrgchartDataset, ORGCHART_TOOL_EXECUTABLE }               from '../../lib/corpus/Orgchart';
import type { FolderSource, SourceEntry }                               from '../../lib/corpus/Source';
import { holdsIndexableDocument, mountDirectoryFor, sourceIsReachable } from '../../lib/corpus/SourceMirror';
import { setSources, validateMirrorPlan }                               from '../../lib/corpus/SourcePlan';
import { resolvePath, validateMountName }                               from '../../lib/platform/CorpusConfig';
import { CORPUS_CONFIG, DOCS, requireConfig }                           from '../../lib/platform/Paths';
import {
  OperationRefusal,
  SOURCE_KIND_NAMES,
  type AddSourceRequest,
  type SourceChangeResponse,
  type SourceKindName,
  type SourcesResponse
} from '../../lib/ui/Contracts';
import type { ArgumentParser } from '../arguments/ArgumentParser';

const SOURCE_USAGE = 'vkb source [list | add <path> [--mount <name>] [--kind folder|orgchart] | remove <mount> [--purge]]';

const REFUSED_AS_MALFORMED = 400;
const REFUSED_AS_NOT_FOUND = 404;
const REFUSED_AS_CONFLICTING = 409;
const REFUSED_AS_UNCHECKED = 502;
/** No org tool on this machine can read the file. Not 503: nothing builds a tool. */
const REFUSED_AS_UNCHECKABLE = 412;

function refuse(status: number, message: string): never {
  throw new OperationRefusal(status, message);
}

/** How a mount is spoken of in a sentence: the root mount has no name to type, and is addressed as "/". */
function spokenMount(mount: string): string {
  return mount === '' ? '/' : mount;
}

/** A source path turned into a default mount: the folder's own name, trimmed before leading dots and tildes are stripped. */
function defaultMountFor(sourcePath: string): string {
  const sanitized = basename(sourcePath)
    .normalize('NFC')
    .replace(/[\\/]/g, ' ')
    .trim()
    .replace(/^[.~]+/, '')
    .trim();
  return sanitized || 'source';
}

function isFolderSource(source: SourceEntry): source is FolderSource {
  return source.kind === 'folder';
}

/** The configured sources: mount, kind, reachability. Built field by field, since a spread would carry `path`. */
export async function sourceList(): Promise<SourcesResponse> {
  const sources = currentSources().map((source) => ({ mount: source.mount, kind: source.kind, reachable: sourceIsReachable(source) }));
  return { sources };
}

/**
 * `vkb source add`, both kinds. An org chart is attached only once the org tool has read the file as
 * a dataset; no refusal repeats the tool's message, since it names the folder it read.
 */
export async function addSource(request: AddSourceRequest): Promise<SourceChangeResponse> {
  const configuredSources = currentSources();
  const sourcePath = resolvePath(request.path);
  const thingAtPath = statSync(sourcePath, { throwIfNoEntry: false });
  if (!thingAtPath) refuse(REFUSED_AS_NOT_FOUND, 'Cannot add this source: nothing exists at the path given (it is not repeated here — source paths are never printed).');
  if (request.kind === 'folder' && !thingAtPath.isDirectory()) {
    refuse(
      REFUSED_AS_MALFORMED,
      'Cannot add this source: the path given is a file, and a folder source is a directory.\n' +
        'An org-chart dataset is attached with `vkb source add <file> --kind orgchart --mount <name>`.',
    );
  }
  if (request.kind === 'orgchart' && !thingAtPath.isFile()) {
    refuse(REFUSED_AS_MALFORMED, 'Cannot attach this org chart: the path given is not a file, and an org chart is one dataset file.');
  }
  if (request.kind === 'orgchart' && !request.mount) {
    refuse(REFUSED_AS_MALFORMED, 'Cannot attach this org chart without a mount of its own: `vkb source add <file> --kind orgchart --mount <name>`.');
  }
  // The tool reads a name starting with "-" as an option.
  if (request.kind === 'orgchart' && basename(sourcePath).startsWith('-')) {
    refuse(
      REFUSED_AS_MALFORMED,
      `Cannot attach this org chart: its file name begins with "-", which ${ORGCHART_TOOL_EXECUTABLE} reads as an option. Rename the file and attach it again.`,
    );
  }

  const mount = (request.mount ?? defaultMountFor(sourcePath)).normalize('NFC');
  const mountError = validateMountName(mount);
  if (mountError) refuse(REFUSED_AS_MALFORMED, `Cannot add this source: ${mountError}`);

  const notes: string[] = [];
  let sourcesToWrite: SourceEntry[] = [...configuredSources];
  let remountedExistingSourceTo: string | null = null;
  // The root-mounted mirror would delete a second folder on every sync, and re-mounting renames every
  // document it owns, so this is refused unless nothing is indexed yet. Org charts are exempt.
  const rootMountedFolder = request.kind === 'folder' ? configuredSources.filter(isFolderSource).find((source) => source.mount === '') : undefined;
  if (rootMountedFolder) {
    const manifest = await loadManifest();
    const activeDocumentCount = Object.values(manifest.files).filter((record) => record.status !== 'deleted').length;
    // The working copy too: an empty manifest can sit over documents already mirrored at the copy root.
    if (activeDocumentCount === 0 && holdsIndexableDocument(DOCS)) {
      refuse(
        REFUSED_AS_CONFLICTING,
        `Cannot add a source: the existing source is mounted at the root of "${CORPUS_CONFIG.docs_dir}/" and\n` +
          'its documents are already in the working copy, even though the manifest is empty.\n' +
          'Re-mounting around them would leave those files owned by no source.\n' +
          `\nRun \`vkb sync\` first so the manifest matches the copy, or empty "${CORPUS_CONFIG.docs_dir}/" if it is stale.`,
      );
    }
    if (activeDocumentCount > 0) {
      refuse(
        REFUSED_AS_CONFLICTING,
        `Cannot add a source: the existing source is mounted at the root of "${CORPUS_CONFIG.docs_dir}/".\n` +
          'A root-mounted source cannot share the copy with another source — each sync would\n' +
          'delete the other\'s files. Re-mounting the existing source into its own subfolder\n' +
          'would rewrite every document path in manifest.json, changelog.jsonl, the cards\'\n' +
          'Source lines, every document\'s extraction folder and the search index; that migration is\n' +
          'not automated yet. Until then this corpus stays single-source.\n' +
          '(An org chart can still be attached: `vkb source add <file> --kind orgchart --mount <name>`.)',
      );
    }
    const existingMount = defaultMountFor(rootMountedFolder.path);
    const existingMountError = validateMountName(existingMount);
    if (existingMountError) {
      refuse(REFUSED_AS_CONFLICTING, `Cannot re-mount the existing source automatically: ${existingMountError}\nSet its mount explicitly first, then add this one.`);
    }
    sourcesToWrite = sourcesToWrite.map((source) => (source === rootMountedFolder ? { ...source, mount: existingMount } : source));
    remountedExistingSourceTo = existingMount;
  }

  sourcesToWrite.push(request.kind === 'folder' ? { kind: 'folder', path: sourcePath, mount } : { kind: 'orgchart', path: sourcePath, mount });
  const planErrors = validateMirrorPlan(sourcesToWrite, DOCS);
  if (planErrors.length) refuse(REFUSED_AS_CONFLICTING, 'Cannot add this source:\n  - ' + planErrors.join('\n  - '));
  // Last: the one check that runs a process and reads the whole file.
  if (request.kind === 'orgchart') await refuseUnlessTheToolReadsADataset(sourcePath);
  setSources(sourcesToWrite);

  // Reported only now that the plan is validated.
  if (remountedExistingSourceTo !== null) {
    notes.push(`The existing source had no mount of its own; nothing is indexed yet, so it moves to "${remountedExistingSourceTo}/".`);
  }
  if (request.kind === 'folder') {
    notes.push(`Source added at mount "${mount}/" (path stored outside this working directory).`);
    notes.push('Run `vkb sync` to mirror it into the working copy.');
  } else {
    notes.push(`Org chart attached at mount "${mount}" (path stored outside this working directory); ${ORGCHART_TOOL_EXECUTABLE} read it as a dataset.`);
    notes.push('Run `vkb sync` to copy it; `vkb status` then shows the command that queries it.');
  }
  return { mount, notes };
}

async function refuseUnlessTheToolReadsADataset(sourceFile: string): Promise<void> {
  const check = await checkOrgchartDataset(sourceFile);
  if (check.outcome === 'dataset') return;
  if (check.outcome === 'not-a-dataset') {
    refuse(
      REFUSED_AS_MALFORMED,
      `Cannot attach this org chart: ${ORGCHART_TOOL_EXECUTABLE} cannot read the file as a dataset (${check.code ?? 'it gave no code'}).\n` +
        'An org chart is the { nodes, edges } graph file the tool answers from — an extract\'s org_graph.json or a merged graph,\n' +
        'not a script, a report or a photo file beside it. Nothing was written.',
    );
  }
  if (check.outcome === 'tool-unavailable') {
    refuse(
      REFUSED_AS_UNCHECKABLE,
      `Cannot attach this org chart: the file is checked with \`${ORGCHART_TOOL_EXECUTABLE} query describe\` before it is attached, ` +
        `and this machine cannot run that check. ${check.tool.reason} Nothing was written.`,
    );
  }
  refuse(
    REFUSED_AS_UNCHECKED,
    `Cannot attach this org chart: ${check.reason}, so the file could not be checked. Nothing was written.\n` +
      `Try again, or run \`${ORGCHART_TOOL_EXECUTABLE} query describe --folder <its folder> --file <its name> --json\` yourself to see what the tool says.`,
  );
}

/** `vkb source remove`, and with `purge` its copy, located by `mountDirectoryFor` because an org chart's copy is not under the mount. */
export async function removeSource(mount: string, purge: boolean): Promise<SourceChangeResponse> {
  const configuredSources = currentSources();
  const removedSource = configuredSources.find((source) => source.mount === mount);
  if (!removedSource) refuse(REFUSED_AS_NOT_FOUND, `No source is mounted at "${spokenMount(mount)}". Run \`vkb source list\` to see them.`);
  // Purging the root mount would delete the whole working copy and leave no source to record the deletions.
  if (purge && removedSource.kind === 'folder' && mount === '') {
    refuse(
      REFUSED_AS_CONFLICTING,
      `"${spokenMount(mount)}" is the whole working copy, not a folder inside it — \`--purge\` would delete all of it\n` +
        'and leave no source to record the deletions with.\n' +
        '\nTo empty this corpus, empty the source itself and run `vkb sync --accept-deletions`.',
    );
  }
  const remaining = configuredSources.filter((source) => source !== removedSource);
  setSources(remaining);

  const notes: string[] = [`Source at "${spokenMount(mount)}" removed from the configuration.`];
  const isFolder = removedSource.kind === 'folder';
  if (purge) {
    rmSync(mountDirectoryFor(removedSource), { recursive: true, force: true });
    notes.push(isFolder ? 'Its copy was deleted too (--purge); the next `vkb sync` will mark those documents DELETED.' : 'Its copy was deleted too (--purge).');
  } else if (isFolder) {
    notes.push('Its copy and its manifest entries were left untouched, so nothing was invalidated.');
    notes.push('Add `--purge` to delete the copy as well.');
  } else {
    notes.push('Its copy was left untouched; add `--purge` to delete it as well.');
  }
  if (remaining.length === 0) {
    notes.push('\nThis corpus now has no sources. `vkb sync` will prompt for one before it can run again.');
  } else if (isFolder && !remaining.some(isFolderSource)) {
    notes.push('\nThis corpus now draws its documents from no folder — only an org chart is left. Add a folder with `vkb source add <path> --mount <name>` before the next sync.');
  }
  return { mount, notes };
}

function printSourceList(response: SourcesResponse): void {
  if (response.sources.length === 0) {
    console.log('No sources configured — `vkb sync` will prompt for one.');
    return;
  }
  // Without paths: where the originals live is what the working directory must not reveal.
  console.log(`${response.sources.length} source(s); paths are kept outside this working directory.\n`);
  for (const source of response.sources) {
    const reachability = source.reachable ? 'reachable' : 'NOT REACHABLE right now';
    console.log(`  ${(source.mount || '(copy root)').padEnd(24)} ${source.kind.padEnd(10)} ${reachability}`);
  }
}

function printSourceChange(response: SourceChangeResponse): void {
  for (const note of response.notes) console.log(note);
}

function exitWithUsage(firstLine?: string): never {
  if (firstLine) console.error(firstLine);
  console.error(`Usage: ${SOURCE_USAGE}`);
  process.exit(1);
}

export async function sourceCommand(commandArguments: ArgumentParser): Promise<void> {
  const { flag, option, positionals } = commandArguments;
  requireConfig();
  const sourceArguments = positionals();
  const subcommand = sourceArguments[0] ?? 'list';

  try {
    if (subcommand === 'list') {
      printSourceList(await sourceList());
      return;
    }

    if (subcommand === 'add') {
      const pathArgument = sourceArguments[1];
      if (!pathArgument) exitWithUsage();
      const kindArgument = option('kind') ?? 'folder';
      if (!(SOURCE_KIND_NAMES as readonly string[]).includes(kindArgument)) {
        exitWithUsage(`Unknown source kind: "${kindArgument}". A source is a ${SOURCE_KIND_NAMES.join(' or an ')}.`);
      }
      printSourceChange(await addSource({ kind: kindArgument as SourceKindName, path: pathArgument, mount: option('mount') ?? null }));
      return;
    }

    if (subcommand === 'remove') {
      const mountArgument = sourceArguments[1];
      if (mountArgument === undefined) exitWithUsage();
      // "/" addresses the root mount, which has no name to type.
      printSourceChange(await removeSource(mountArgument === '/' ? '' : mountArgument.normalize('NFC'), flag('purge')));
      return;
    }
  } catch (error) {
    if (!(error instanceof OperationRefusal)) throw error;
    console.error(error.message);
    process.exit(1);
  }

  exitWithUsage(`Unknown subcommand: "${subcommand}".`);
}
