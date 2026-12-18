/**
 * Org charts: a dataset file the org tool (`teams-org`) reads, attached as a source of its own kind.
 * vkb never parses it. It checks the file at attach time, copies it into `<kb_dir>/orgcharts/<mount>/`
 * when its SHA-256 moves (never on size or mtime), describes the copies, and runs the tool's person
 * lookup. The tool's own QUERY.md is the contract.
 *
 * The mirror is the copy folder's only writer and removes anything else found there. A tool that is
 * absent or cannot answer `query person … --json` turns the lookup off (503) but never the copy.
 * No value built here carries a source path, only its basename.
 */
import { createHash } from 'crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  type Dirent
} from 'fs';
import { tmpdir }                  from 'os';
import { basename, dirname, join } from 'path';
import { writeFileAtomically }     from '../platform/AtomicFile';
import { ORGCHARTS }               from '../platform/Paths';
import { findExecutable }          from '../platform/Platform';
import { currentSources }          from './ConfiguredSources';
import type { MirrorStats }        from './Mirror';
import type { OrgchartSource }     from './Source';

/** The org tool's executable, found on `PATH` through `findExecutable`. The one place it is named. */
export const ORGCHART_TOOL_EXECUTABLE = 'teams-org';

/** vkb's own record beside the copy, which is why every invocation names the dataset with `--file`. */
export const ORGCHART_SNAPSHOT_BASENAME = 'snapshot.json';

const ORGCHART_SNAPSHOT_SCHEMA_VERSION = 1;

/** Enough of the digest to tell two snapshots apart at a glance; the whole digest is in `snapshot.json`. */
const HASH_PREFIX_LENGTH = 12;

/** Exit codes that are answers (QUERY.md §3): 0, and 4 (`NOT_FOUND`/`AMBIGUOUS`), passed through alike. */
const TOOL_EXIT_ANSWERED = 0;
const TOOL_EXIT_NOT_FOUND = 4;

/** A runaway bound for a tool that never answers, not a latency budget; generous so a slow machine is not told the tool failed. */
const PERSON_LOOKUP_TIMEOUT_MILLISECONDS = 60_000;

/** `<kb_dir>/orgcharts/<mount>/snapshot.json`. */
export interface OrgchartSnapshot {
  schemaVersion: typeof ORGCHART_SNAPSHOT_SCHEMA_VERSION;
  sha256:        string;
  bytes:         number;
  /** 1 on the first copy; moves by one each time the digest moves, and at no other time. */
  version:       number;
}

/**
 * Structural twin of `OrgchartToolStatus` in `lib/ui/Contracts.ts`. `unsupported`: something named
 * `teams-org` is on `PATH` but cannot answer the capability probe; its `version` is shown and decides nothing.
 */
export type OrgchartToolDescription =
  | { state: 'absent'; version: null; reason: string }
  | { state: 'unsupported'; version: string | null; reason: string }
  | { state: 'available'; version: null; reason: null };

/** Structural twin of `OrgchartStatus` in `lib/ui/Contracts.ts`, which this layer may not import. */
export interface OrgchartDescription {
  mount:           string;
  /** Null before the first sync has copied it. */
  snapshotVersion: number | null;
  hashPrefix:      string | null;
  tool:            OrgchartToolDescription;
  /** The exact command line to query it, with `"<query>"` where the person goes. */
  queryCommand:    string;
}

/** Structural twin of `OrgchartsResponse` in `lib/ui/Contracts.ts`, answering both `vkb status` and `GET /api/orgcharts`. */
export interface OrgchartsDescription {
  /** Null when no org chart is attached: there is nothing for the tool to answer, so it is not asked. */
  tool:      OrgchartToolDescription | null;
  orgcharts: OrgchartDescription[];
}

/** What the org tool prints: its own JSON, passed through. The twin of `JsonValue` in `lib/ui/Contracts.ts`. */
export type OrgchartToolJson = null | boolean | number | string | OrgchartToolJson[] | { [key: string]: OrgchartToolJson };

/** 499 is nginx's "client closed request", for a lookup whose asker went away. */
export type OrgchartLookupFailureStatus = 400 | 404 | 409 | 499 | 502 | 503;

/** A lookup that produced no answer; the message names no source path, and `status` is what `vkb open` answers. */
export class OrgchartLookupError extends Error {
  readonly status: OrgchartLookupFailureStatus;

  constructor(status: OrgchartLookupFailureStatus, message: string) {
    super(message);
    this.name = 'OrgchartLookupError';
    this.status = status;
  }
}

const ABSENT_TOOL: OrgchartToolDescription = {
  state:   'absent',
  version: null,
  reason:  `${ORGCHART_TOOL_EXECUTABLE} is not installed on this machine, so the person lookup is off.`,
};

/** The org tool is not installed on this machine: the lookup is off, and nothing else is. */
export class MissingOrgchartToolError extends OrgchartLookupError {
  constructor() {
    super(503, `${ABSENT_TOOL.reason} The org chart's copy is kept regardless; install the tool to query it.`);
    this.name = 'MissingOrgchartToolError';
  }
}

/** The org tool is installed and cannot answer a person lookup: off exactly as a missing tool is off. */
export class UnsupportedOrgchartToolError extends OrgchartLookupError {
  constructor(reason: string) {
    super(503, `${reason} The org chart's copy is kept regardless.`);
    this.name = 'UnsupportedOrgchartToolError';
  }
}

/** The asker went away before the tool answered, and the tool's process was stopped rather than left running. */
export class AbandonedOrgchartLookupError extends OrgchartLookupError {
  constructor() {
    super(499, 'The person lookup was abandoned: whoever asked went away before the org tool answered, and the tool was stopped.');
    this.name = 'AbandonedOrgchartLookupError';
  }
}

/** The org tool's executable, or null when it is not installed. Found by name; whether it can answer is `orgchartToolState`. */
export function findOrgchartTool(): string | null {
  return findExecutable(ORGCHART_TOOL_EXECUTABLE);
}

/**
 * QUERY.md §2's capability probe: no query, no folder, run in the temp directory so it reads nothing
 * of the corpus. Neither `--help` (answered with exit 0 by builds without `query`) nor `--version`
 * (unchanged across the builds) can tell supporting builds apart.
 */
const CAPABILITY_PROBE_ARGUMENTS = ['query', 'person', '--json'];
const TOOL_EXIT_USAGE_ERROR = 2;
const TOOL_EXIT_DATASET_UNREADABLE = 3;
const REQUEST_EXIT_CODES: ReadonlySet<number> = new Set([TOOL_EXIT_ANSWERED, TOOL_EXIT_USAGE_ERROR, TOOL_EXIT_DATASET_UNREADABLE, TOOL_EXIT_NOT_FOUND]);

/** Long enough for a cold start of a script-run tool, short of a request that simply never returns. */
const CAPABILITY_PROBE_TIMEOUT_MILLISECONDS = 10_000;

interface BriefToolRun {
  exitCode:       number | null;
  standardOutput: string;
  timedOut:       boolean;
}

/** One short run of the tool, or null when it could not be started at all. Its stderr is not read: it may name paths. */
async function runToolBriefly(executable: string, toolArguments: readonly string[]): Promise<BriefToolRun | null> {
  try {
    const toolProcess = Bun.spawn([executable, ...toolArguments], {
      cwd:     tmpdir(),
      stdin:   'ignore',
      stdout:  'pipe',
      stderr:  'ignore',
      timeout: CAPABILITY_PROBE_TIMEOUT_MILLISECONDS,
    });
    const [standardOutput, exitCode] = await Promise.all([new Response(toolProcess.stdout).text(), toolProcess.exited]);
    return { exitCode, standardOutput, timedOut: toolProcess.signalCode !== null };
  } catch {
    return null;
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** What the tool's `--version` printed, when its first line ends in something shaped like a version. */
async function reportedVersionOf(executable: string): Promise<string | null> {
  const versionRun = await runToolBriefly(executable, ['--version']);
  if (!versionRun || versionRun.timedOut || versionRun.exitCode !== 0) return null;
  const lastWordOfFirstLine = versionRun.standardOutput.trim().split('\n')[0]?.trim().split(/\s+/).at(-1) ?? '';
  return /^v?\d+(\.\d+)*[\w.+-]*$/.test(lastWordOfFirstLine) && lastWordOfFirstLine.length <= 40 ? lastWordOfFirstLine : null;
}

/** What one capability probe found, and whether it found it by running out of time. */
interface OrgchartToolProbe {
  description: OrgchartToolDescription;
  /** The probe was stopped at its deadline, so `description` says nothing about the tool itself. */
  timedOut:    boolean;
}

async function probeOrgchartTool(executable: string): Promise<OrgchartToolProbe> {
  const probeRun = await runToolBriefly(executable, CAPABILITY_PROBE_ARGUMENTS);
  if (probeRun && !probeRun.timedOut && probeRun.exitCode !== null && REQUEST_EXIT_CODES.has(probeRun.exitCode) && isJson(probeRun.standardOutput)) {
    return { description: { state: 'available', version: null, reason: null }, timedOut: false };
  }
  const version = await reportedVersionOf(executable);
  const toolName = version ? `${ORGCHART_TOOL_EXECUTABLE} ${version}` : ORGCHART_TOOL_EXECUTABLE;
  const whatItLacks = probeRun?.timedOut
    ? `did not answer \`${ORGCHART_TOOL_EXECUTABLE} query person --json\` within ${CAPABILITY_PROBE_TIMEOUT_MILLISECONDS / 1000} seconds`
    : `has no \`${ORGCHART_TOOL_EXECUTABLE} query person … --json\` command`;
  // No repository path: the reader has a corpus, not a vkb checkout.
  const whatToDo = probeRun?.timedOut
    ? 'vkb asks it again next time'
    : `install a ${ORGCHART_TOOL_EXECUTABLE} that has \`${ORGCHART_TOOL_EXECUTABLE} query\``;
  return {
    description: {
      state:  'unsupported',
      version,
      reason: `${toolName} is installed but ${whatItLacks}, so the person lookup is off; ${whatToDo}.`,
    },
    timedOut: probeRun?.timedOut === true,
  };
}

/**
 * Each executable's probe, run once per process and shared while it runs. A probe that timed out is
 * forgotten once answered, since a timeout says nothing about what the tool can do.
 */
const toolProbeByExecutable = new Map<string, Promise<OrgchartToolProbe>>();

async function resolveOrgchartTool(): Promise<{ executable: string | null; description: OrgchartToolDescription; probeTimedOut: boolean }> {
  const executable = findOrgchartTool();
  if (executable === null) return { executable, description: ABSENT_TOOL, probeTimedOut: false };
  let probe = toolProbeByExecutable.get(executable);
  if (!probe) {
    const startedProbe = probeOrgchartTool(executable);
    probe = startedProbe;
    toolProbeByExecutable.set(executable, startedProbe);
    void startedProbe.then((outcome) => {
      if (outcome.timedOut && toolProbeByExecutable.get(executable) === startedProbe) toolProbeByExecutable.delete(executable);
    });
  }
  const outcome = await probe;
  return { executable, description: outcome.description, probeTimedOut: outcome.timedOut };
}

/** Whether this machine can answer a person lookup: `absent`, `unsupported` or `available`. */
export async function orgchartToolState(): Promise<OrgchartToolDescription> {
  return (await resolveOrgchartTool()).description;
}

/**
 * `not-a-dataset`: the tool refused the file at exit 3, `code` being its own error word (never its
 * message). `check-failed`: the tool was asked and did not answer the question; `reason` names nothing
 * the file holds.
 */
export type OrgchartDatasetCheck =
  | { outcome: 'dataset' }
  | { outcome: 'not-a-dataset'; code: string | null }
  | { outcome: 'tool-unavailable'; tool: OrgchartToolDescription }
  | { outcome: 'check-failed'; reason: string };

const DATASET_CHECK_TIMEOUT_MILLISECONDS = PERSON_LOOKUP_TIMEOUT_MILLISECONDS;

/** Passed explicitly so only this signal means the deadline; any other is reported as what it was. */
const DATASET_CHECK_DEADLINE_SIGNAL = 'SIGTERM';

/** The tool's error codes are upper-case words (QUERY.md §3); anything else is not passed through, since a message can name a path. */
const TOOL_ERROR_CODE_PATTERN = /^[A-Z][A-Z_]{0,63}$/;

function toolErrorCodeOf(standardOutput: string): string | null {
  try {
    const parsed = JSON.parse(standardOutput) as { error?: { code?: unknown } };
    return typeof parsed.error?.code === 'string' && TOOL_ERROR_CODE_PATTERN.test(parsed.error.code) ? parsed.error.code : null;
  } catch {
    return null;
  }
}

/**
 * Ask the tool (`query describe`) whether `sourceFile` is a dataset, over the file where it lies,
 * before it is attached. Only the tool's error code leaves this function: its message names the
 * private source folder. Not made at a sync or a lookup. A timed-out capability probe is
 * `check-failed`, not `tool-unavailable`, since it says nothing about the tool.
 */
export async function checkOrgchartDataset(sourceFile: string): Promise<OrgchartDatasetCheck> {
  const { executable: toolExecutable, description: tool, probeTimedOut } = await resolveOrgchartTool();
  if (probeTimedOut) {
    return { outcome: 'check-failed', reason: `${ORGCHART_TOOL_EXECUTABLE} did not answer its capability probe within ${CAPABILITY_PROBE_TIMEOUT_MILLISECONDS / 1000} seconds` };
  }
  if (toolExecutable === null || tool.state !== 'available') return { outcome: 'tool-unavailable', tool };
  const checkArguments = ['query', 'describe', '--folder', dirname(sourceFile), '--file', basename(sourceFile), '--json'];
  let checkRun: { exitCode: number | null; standardOutput: string; signalCode: string | null } | null;
  try {
    const toolProcess = Bun.spawn([toolExecutable, ...checkArguments], {
      cwd:        tmpdir(),
      stdin:      'ignore',
      stdout:     'pipe',
      stderr:     'ignore',
      timeout:    DATASET_CHECK_TIMEOUT_MILLISECONDS,
      killSignal: DATASET_CHECK_DEADLINE_SIGNAL,
    });
    const [standardOutput, exitCode] = await Promise.all([new Response(toolProcess.stdout).text(), toolProcess.exited]);
    checkRun = { exitCode, standardOutput, signalCode: toolProcess.signalCode };
  } catch {
    checkRun = null;
  }
  if (checkRun === null) return { outcome: 'check-failed', reason: `${ORGCHART_TOOL_EXECUTABLE} could not be started` };
  if (checkRun.signalCode === DATASET_CHECK_DEADLINE_SIGNAL) {
    return { outcome: 'check-failed', reason: `${ORGCHART_TOOL_EXECUTABLE} did not answer within ${DATASET_CHECK_TIMEOUT_MILLISECONDS / 1000} seconds and was stopped` };
  }
  if (checkRun.signalCode !== null) return { outcome: 'check-failed', reason: `${ORGCHART_TOOL_EXECUTABLE} was stopped by ${checkRun.signalCode} before it answered` };
  if (checkRun.exitCode === TOOL_EXIT_ANSWERED && isJson(checkRun.standardOutput)) return { outcome: 'dataset' };
  if (checkRun.exitCode === TOOL_EXIT_DATASET_UNREADABLE) return { outcome: 'not-a-dataset', code: toolErrorCodeOf(checkRun.standardOutput) };
  const answerShape = isJson(checkRun.standardOutput) ? '' : ' with something that is not JSON';
  return { outcome: 'check-failed', reason: `${ORGCHART_TOOL_EXECUTABLE} answered \`query describe\` with exit ${checkRun.exitCode}${answerShape}` };
}

/** `<kb_dir>/orgcharts/<mount>`. The mount is required: `join(ORGCHARTS, '')` would be every chart's parent. */
export function orgchartCopyDirectoryOf(mount: string): string {
  if (!mount) throw new Error('an org chart has no copy-root form: its mount is required');
  return join(ORGCHARTS, mount);
}

function sha256Of(contents: Uint8Array): string {
  return createHash('sha256').update(contents).digest('hex');
}

function digestOfFileOrNull(filePath: string): string | null {
  try {
    return sha256Of(readFileSync(filePath));
  } catch {
    return null;
  }
}

/** Tolerant: a file that is not a snapshot is reported and read as absent, so the next sync copies afresh. */
export function readOrgchartSnapshot(copyDirectory: string): OrgchartSnapshot | null {
  const snapshotFile = join(copyDirectory, ORGCHART_SNAPSHOT_BASENAME);
  if (!existsSync(snapshotFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(snapshotFile, 'utf8')) as Partial<OrgchartSnapshot>;
    if (
      parsed.schemaVersion === ORGCHART_SNAPSHOT_SCHEMA_VERSION &&
      typeof parsed.sha256 === 'string' && /^[0-9a-f]{64}$/.test(parsed.sha256) &&
      Number.isInteger(parsed.bytes) && parsed.bytes! >= 0 &&
      Number.isInteger(parsed.version) && parsed.version! >= 1
    ) {
      const snapshot: OrgchartSnapshot = {
        schemaVersion: ORGCHART_SNAPSHOT_SCHEMA_VERSION,
        sha256:        parsed.sha256,
        bytes:         parsed.bytes!,
        version:       parsed.version!,
      };
      return snapshot;
    }
  } catch {
    // Reported below, as the shape mismatch is.
  }
  console.error(`Warning: ${snapshotFile} is not an org-chart snapshot vkb wrote — reading it as absent; the next sync copies the dataset again.`);
  return null;
}

function directoryEntriesOf(directory: string): Dirent[] {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** A file's identity on its filesystem — device and inode — which every spelling of one file shares. */
export interface FileIdentity {
  device: number;
  inode:  number;
}

function fileIdentityOf(filePath: string): FileIdentity | null {
  try {
    const fileStat = statSync(filePath);
    return { device: fileStat.dev, inode: fileStat.ino };
  } catch {
    return null;
  }
}

/** One entry of the copy's folder, as `classifyCopyFolderEntries` weighs it. */
export interface CopyFolderEntry {
  name:        string;
  isDirectory: boolean;
  /** Null when the entry could not be stat-ed; it is then judged by its name alone. */
  identity:    FileIdentity | null;
}

/**
 * Strays to remove, and the copy itself under another spelling. After a case-only rename on a
 * case-ignoring filesystem, the old-spelling entry is the same file (device and inode) as the copy,
 * so it must be renamed, never deleted. Pure, so a case-sensitive CI still tests the decision.
 */
export function classifyCopyFolderEntries(
  entries: readonly CopyFolderEntry[],
  datasetBasename: string,
  copyIdentity: FileIdentity | null,
): { strays: CopyFolderEntry[]; copyUnderAnotherSpelling: string | null } {
  const strays: CopyFolderEntry[] = [];
  let copyUnderAnotherSpelling: string | null = null;
  for (const entry of entries) {
    if (entry.name === datasetBasename || entry.name === ORGCHART_SNAPSHOT_BASENAME) continue;
    const isTheCopy = copyIdentity !== null && entry.identity !== null
      && entry.identity.device === copyIdentity.device && entry.identity.inode === copyIdentity.inode;
    if (isTheCopy) copyUnderAnotherSpelling = entry.name;
    else strays.push(entry);
  }
  return { strays, copyUnderAnotherSpelling };
}

/**
 * Bring one org chart's copy up to date, reported in `mirror()`'s shape. Paths are relative to
 * `copyDirectory`, never the source's. A source that cannot be read leaves the copy as it was.
 */
export async function mirrorOrgchartFile(sourceFile: string, copyDirectory: string, options: { dryRun: boolean }): Promise<MirrorStats> {
  const datasetBasename = basename(sourceFile);
  const stats: MirrorStats = {
    changed: 0, deleted: 0, changedPaths: [], deletedPaths: [], problems: [], dryRun: options.dryRun,
  };
  if (datasetBasename.toLowerCase() === ORGCHART_SNAPSHOT_BASENAME) {
    stats.problems.push({ path: datasetBasename, reason: `an org-chart dataset may not be named ${ORGCHART_SNAPSHOT_BASENAME}, which is vkb's own record beside the copy` });
    return stats;
  }

  let sourceContents: Buffer;
  try {
    sourceContents = readFileSync(sourceFile);
  } catch (error) {
    stats.problems.push({ path: datasetBasename, reason: error instanceof Error ? error.message.replaceAll(sourceFile, datasetBasename) : String(error) });
    return stats;
  }
  const sourceDigest = sha256Of(sourceContents);
  const snapshot = readOrgchartSnapshot(copyDirectory);
  const copyFile = join(copyDirectory, datasetBasename);
  const { strays: strayEntries, copyUnderAnotherSpelling } = classifyCopyFolderEntries(
    directoryEntriesOf(copyDirectory).map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory(), identity: fileIdentityOf(join(copyDirectory, entry.name)), })),
    datasetBasename,
    fileIdentityOf(copyFile),
  );
  // Compared by the copy's own digest too, so a copy damaged under an intact snapshot is not current forever.
  const copyIsCurrent = copyUnderAnotherSpelling === null && snapshot?.sha256 === sourceDigest && digestOfFileOrNull(copyFile) === sourceDigest;

  if (!copyIsCurrent) {
    stats.changed = 1;
    stats.changedPaths.push(datasetBasename);
  }
  for (const entry of strayEntries) {
    stats.deleted += 1;
    stats.deletedPaths.push(entry.isDirectory ? `${entry.name}/` : entry.name);
  }
  if (options.dryRun) return stats;

  try {
    mkdirSync(copyDirectory, { recursive: true });
    for (const entry of strayEntries) rmSync(join(copyDirectory, entry.name), { recursive: true, force: true });
    if (copyUnderAnotherSpelling !== null) renameSync(join(copyDirectory, copyUnderAnotherSpelling), copyFile);
    if (!copyIsCurrent) {
      // Dataset first, then snapshot: a crash between them leaves a snapshot naming the old digest,
      // so the next sync writes both again.
      await writeFileAtomically(copyFile, sourceContents);
      if (snapshot?.sha256 !== sourceDigest) {
        const nextSnapshot: OrgchartSnapshot = {
          schemaVersion: ORGCHART_SNAPSHOT_SCHEMA_VERSION,
          sha256:        sourceDigest,
          bytes:         sourceContents.byteLength,
          version:       snapshot === null ? 1 : snapshot.version + 1,
        };
        await writeFileAtomically(join(copyDirectory, ORGCHART_SNAPSHOT_BASENAME), `${JSON.stringify(nextSnapshot, null, 2)}\n`);
      }
    }
  } catch (error) {
    stats.problems.push({ path: datasetBasename, reason: error instanceof Error ? error.message.replaceAll(sourceFile, datasetBasename) : String(error) });
    stats.changed = 0;
    stats.changedPaths = [];
  }
  return stats;
}

/** Bare when it cannot be misread, double-quoted otherwise. */
function quotedForCommandLine(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

/** The command line `lookupPerson` runs, with `"<query>"` where the person goes. */
export function orgchartQueryCommand(source: OrgchartSource): string {
  return [
    ORGCHART_TOOL_EXECUTABLE,
    'query',
    'person',
    '"<query>"',
    '--folder',
    quotedForCommandLine(orgchartCopyDirectoryOf(source.mount)),
    '--file',
    quotedForCommandLine(basename(source.path)),
    '--json',
  ].join(' ');
}

function attachedOrgcharts(): OrgchartSource[] {
  return currentSources().filter((source): source is OrgchartSource => source.kind === 'orgchart');
}

/** Every attached org chart, read off disk now. With nothing attached the tool is not asked and `tool` is null. */
export async function describeOrgcharts(): Promise<OrgchartsDescription> {
  const orgchartSources = attachedOrgcharts();
  if (orgchartSources.length === 0) return { tool: null, orgcharts: [] };
  const tool = await orgchartToolState();
  return {
    tool,
    orgcharts: orgchartSources.map((source) => {
      const snapshot = readOrgchartSnapshot(orgchartCopyDirectoryOf(source.mount));
      return {
        mount:           source.mount,
        snapshotVersion: snapshot?.version ?? null,
        hashPrefix:      snapshot ? snapshot.sha256.slice(0, HASH_PREFIX_LENGTH) : null,
        tool,
        queryCommand:    orgchartQueryCommand(source),
      };
    }),
  };
}

/** The tool's `{ "error": { "code", "message" } }` on stdout; stderr only for a tool that breaks that contract. */
function toolErrorMessageOf(standardOutput: string, standardError: string): string {
  try {
    const parsed = JSON.parse(standardOutput) as { error?: { message?: unknown } };
    if (typeof parsed.error?.message === 'string' && parsed.error.message) return parsed.error.message;
  } catch {
    // Not JSON; fall back to what it wrote on stderr.
  }
  const firstErrorLine = standardError.trim().split('\n')[0]?.trim() ?? '';
  return firstErrorLine.slice(0, 300) || 'it gave no reason';
}

/**
 * The tool's JSON for who matches `query`, passed through for exit 0 and 4. `--contact` is never
 * passed: contact details travel only when a person asks the tool directly. A query starting with
 * `-` is refused (the tool would read it as an option). An aborted `signal` refuses with
 * `AbandonedOrgchartLookupError` (499) rather than reporting a timeout.
 */
export async function lookupPerson(mount: string, query: string, options: { signal?: AbortSignal } = {}): Promise<OrgchartToolJson> {
  const { signal } = options;
  if (!query.trim()) throw new OrgchartLookupError(400, 'A person lookup needs a name, an email address, an employee number or a person id.');
  if (query.startsWith('-')) throw new OrgchartLookupError(400, 'A person query cannot begin with "-": the org tool would read it as an option.');
  const source = attachedOrgcharts().find((candidate) => candidate.mount === mount);
  if (!source) throw new OrgchartLookupError(404, `No org chart is attached at "${mount}". \`vkb source list\` shows the mounts.`);
  const { executable: toolExecutable, description: tool } = await resolveOrgchartTool();
  if (tool.state === 'unsupported') throw new UnsupportedOrgchartToolError(tool.reason);
  if (toolExecutable === null || tool.state === 'absent') throw new MissingOrgchartToolError();
  const copyDirectory = orgchartCopyDirectoryOf(source.mount);
  const datasetBasename = basename(source.path);
  if (!existsSync(join(copyDirectory, datasetBasename))) {
    throw new OrgchartLookupError(409, `The org chart at "${mount}" has not been copied yet — run \`vkb sync\` first.`);
  }

  // Checked here, not left to `Bun.spawn`, whose behaviour with an already-aborted signal varies by version.
  if (signal?.aborted) throw new AbandonedOrgchartLookupError();
  const toolProcess = Bun.spawn([toolExecutable, 'query', 'person', query, '--folder', copyDirectory, '--file', datasetBasename, '--json'], {
    stdin:   'ignore',
    stdout:  'pipe',
    stderr:  'pipe',
    timeout: PERSON_LOOKUP_TIMEOUT_MILLISECONDS,
    ...(signal ? { signal } : {}),
  });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(toolProcess.stdout).text(),
    new Response(toolProcess.stderr).text(),
    toolProcess.exited,
  ]);
  // Before the deadline's check: both stop the tool with a signal.
  if (signal?.aborted) throw new AbandonedOrgchartLookupError();
  if (toolProcess.signalCode !== null) {
    throw new OrgchartLookupError(502, `${ORGCHART_TOOL_EXECUTABLE} did not answer within ${PERSON_LOOKUP_TIMEOUT_MILLISECONDS / 1000} seconds and was stopped.`);
  }
  if (exitCode !== TOOL_EXIT_ANSWERED && exitCode !== TOOL_EXIT_NOT_FOUND) {
    throw new OrgchartLookupError(502, `${ORGCHART_TOOL_EXECUTABLE} could not answer (exit ${exitCode}): ${toolErrorMessageOf(standardOutput, standardError)}`);
  }
  try {
    return JSON.parse(standardOutput) as OrgchartToolJson;
  } catch {
    throw new OrgchartLookupError(502, `${ORGCHART_TOOL_EXECUTABLE} answered (exit ${exitCode}) with something that is not JSON.`);
  }
}
