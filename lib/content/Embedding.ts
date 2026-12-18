/**
 * Dense embeddings from a local llama.cpp server: the model table, tool discovery, and the
 * short-lived server a consumer borrows an `Embedder` from.
 *
 * Runtime never touches the network: every server runs `--offline`; only `vkb embed install`
 * downloads, from a revision-pinned URL verified against the SHA-256 recorded here.
 *
 * A reader never writes a server record. Only a holder (`vkb embed serve`, `vkb open`) owns
 * `<private home>/embedding-servers/<model id>.json` — one server per model per machine, shared
 * across corpora. Everything else verifies that record against `/health` and `/props`, or spawns a
 * one-shot server, and leaves a stale record where it is for the next holder (`claimServerSlot`).
 */
import { randomUUID } from 'crypto';
import {
  existsSync,
  readFileSync,
  statSync,
  unlinkSync
} from 'fs';
import {
  link,
  mkdir,
  rename,
  writeFile
} from 'fs/promises';
import { homedir }                    from 'os';
import { join, resolve }              from 'path';
import { PRIVATE_ROOT }               from '../corpus/Source';
import { IS_WINDOWS, findExecutable } from '../platform/Platform';

export type EmbeddingModelId = 'qwen3-embedding-0.6b' | 'multilingual-e5-large-instruct' | 'bge-m3';

/** Passed to `llama-server --pooling`; a wrong value yields vectors that look fine and rank badly. */
export type EmbeddingPooling = 'last' | 'mean' | 'cls';

export interface EmbeddingAffixes {
  prefix: string;
  suffix: string;
}

export interface EmbeddingModel {
  id:             EmbeddingModelId;
  /** The file name inside `MODELS_DIRECTORY`, and the download's name upstream. */
  ggufFileName:   string;
  /** Pinned to a revision commit hash, never a branch; `null` means nothing may download it. */
  downloadUrl:    string | null;
  /** The LFS SHA-256 of the pinned file. `null` means unverified. */
  sha256:         string | null;
  pooling:        EmbeddingPooling;
  queryPrefix:    string;
  /** Several models want nothing here; that is an empty string, not null. */
  documentPrefix: string;
  suffix:         string;
  dims:           number;
  /** Tokens asked of the server (`-c`, `-ub`, `-b`): what one chunk may use, not the model's advertised maximum. */
  contextTokens:  number;
  license:        string;
}

/** The only place a model is described. Every URL and hash was read from the Hugging Face API, never guessed. */
export const EMBEDDING_MODELS: Record<EmbeddingModelId, EmbeddingModel> = {
  'qwen3-embedding-0.6b': {
    id:           'qwen3-embedding-0.6b',
    ggufFileName: 'Qwen3-Embedding-0.6B-Q8_0.gguf',
    downloadUrl:
      'https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/370f27d7550e0def9b39c1f16d3fbaa13aa67728/Qwen3-Embedding-0.6B-Q8_0.gguf',
    sha256:  '06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439',
    pooling: 'last',
    // Names both languages: the modal query is cross-lingual.
    queryPrefix:
      'Instruct: Given a question in Dutch or English, retrieve the passages, in either language, that answer it\nQuery: ',
    documentPrefix: '',
    // Empty: the pinned GGUF sets `add_eos_token`, so the server appends `<|endoftext|>` itself, and a
    // second one here would make `last` pooling read the wrong token.
    suffix:         '',
    dims:           1024,
    contextTokens:  8192,
    license:        'Apache-2.0',
  },
  'multilingual-e5-large-instruct': {
    id:           'multilingual-e5-large-instruct',
    ggufFileName: 'multilingual-e5-large-instruct-q8_0.gguf',
    downloadUrl:
      'https://huggingface.co/Ralriki/multilingual-e5-large-instruct-GGUF/resolve/f43c843a00e7c3bdd087cbaf481464c1fa7fb37d/multilingual-e5-large-instruct-q8_0.gguf',
    sha256:         '2fa4f519b83ecd31a35265b9dd43790bf0abd1ff942e7b982861ee674dc7bec8',
    pooling:        'mean',
    queryPrefix:    'query: ',
    documentPrefix: 'passage: ',
    suffix:         '',
    dims:           1024,
    contextTokens:  512,
    license:        'MIT',
  },
  'bge-m3': {
    id:           'bge-m3',
    ggufFileName: 'bge-m3-q8_0.gguf',
    downloadUrl:
      'https://huggingface.co/ggml-org/bge-m3-Q8_0-GGUF/resolve/9eba04c5d75ba5a1595e45de734d36bef4e5cb98/bge-m3-q8_0.gguf',
    sha256:         'aa473d51f451a22f0fcf39ba3330c14bed38a385712b1113440f69df4047a173',
    pooling:        'cls',
    // BGE-M3 is trained without instructions on either side.
    queryPrefix:    '',
    documentPrefix: '',
    suffix:         '',
    dims:           1024,
    contextTokens:  8192,
    license:        'MIT',
  },
};

export const EMBEDDING_MODEL_IDS = Object.keys(EMBEDDING_MODELS) as readonly EmbeddingModelId[];

/** Machine state, not corpus state: several corpora share one GGUF. Follows `VKB_HOME` through `PRIVATE_ROOT`. */
export const MODELS_DIRECTORY = join(PRIVATE_ROOT, 'models');

export function serverRecordDirectory(privateRoot: string = PRIVATE_ROOT): string {
  return join(privateRoot, 'embedding-servers');
}

/** The slot a holder claims, per model and machine-wide. `privateRoot` lets a throwaway corpus stay out of `~/.vkb`. */
export function serverRecordPathFor(modelId: EmbeddingModelId, privateRoot: string = PRIVATE_ROOT): string {
  return join(serverRecordDirectory(privateRoot), `${modelId}.json`);
}

export class EmbeddingError extends Error {}

/** A fact about the machine, so a batch caller stops after the first attempt. */
export class MissingEmbeddingToolError extends EmbeddingError {}

export class MissingEmbeddingModelError extends EmbeddingError {}

function llamaServerCandidates(): string[] {
  if (IS_WINDOWS) {
    // Built from `homedir()` rather than `%LOCALAPPDATA%`: `lib/Config.ts` is the only module that reads the environment.
    return [
      'C:\\Program Files\\llama.cpp\\llama-server.exe',
      'C:\\Program Files\\llama-cpp\\llama-server.exe',
      join(homedir(), 'AppData', 'Local', 'Programs', 'llama.cpp', 'llama-server.exe'),
    ];
  }
  return ['/opt/homebrew/bin/llama-server', '/usr/local/bin/llama-server', '/usr/bin/llama-server', '/home/linuxbrew/.linuxbrew/bin/llama-server'];
}

export function embeddingToolInstallHint(): string {
  if (IS_WINDOWS) return 'winget install ggml.llamacpp  (or unpack a release from https://github.com/ggml-org/llama.cpp/releases)';
  if (process.platform === 'darwin') return 'brew install llama.cpp';
  return 'brew install llama.cpp  (or build from https://github.com/ggml-org/llama.cpp)';
}

export function findEmbeddingTool(): string | null {
  return findExecutable('llama-server', llamaServerCandidates());
}

export function requireEmbeddingTool(): string {
  const executable = findEmbeddingTool();
  if (executable) return executable;
  throw new MissingEmbeddingToolError(
    `llama-server not found — it is needed for dense embeddings.\n  Install it:  ${embeddingToolInstallHint()}`,
  );
}

/** `Object.hasOwn`, because a bare lookup finds `Object.prototype`. */
export function embeddingModelById(modelId: string): EmbeddingModel | null {
  if (!Object.hasOwn(EMBEDDING_MODELS, modelId)) return null;
  return EMBEDDING_MODELS[modelId as EmbeddingModelId];
}

export function modelFilePathFor(model: EmbeddingModel, modelsDirectory: string = MODELS_DIRECTORY): string {
  return join(modelsDirectory, model.ggufFileName);
}

export function installedModelFileSize(model: EmbeddingModel, modelsDirectory: string = MODELS_DIRECTORY): number | null {
  try {
    const found = statSync(modelFilePathFor(model, modelsDirectory));
    return found.isFile() ? found.size : null;
  } catch {
    return null;
  }
}

export function requireModelFile(model: EmbeddingModel, modelsDirectory: string = MODELS_DIRECTORY): string {
  const modelFilePath = modelFilePathFor(model, modelsDirectory);
  if (existsSync(modelFilePath)) return modelFilePath;
  throw new MissingEmbeddingModelError(
    `the ${model.id} model is not downloaded — it is needed for dense embeddings.\n` +
      `  Download it:  vkb embed install ${model.id}`,
  );
}

/**
 * Turn texts into vectors. Consumers take one of these rather than a server, so a test can inject a
 * fake. Omitted affixes mean the document side. `reportProgress` may never be called by a fake, so a
 * caller must not wait on it.
 */
export type Embedder = (texts: string[], affixes?: EmbeddingAffixes, reportProgress?: EmbeddingProgressReporter) => Promise<Float32Array[]>;

export type EmbeddingProgressReporter = (embeddedCount: number, totalCount: number) => void;

export function queryAffixesOf(model: EmbeddingModel): EmbeddingAffixes {
  return { prefix: model.queryPrefix, suffix: model.suffix };
}

export function documentAffixesOf(model: EmbeddingModel): EmbeddingAffixes {
  return { prefix: model.documentPrefix, suffix: model.suffix };
}

/** A separate call because the query/passage asymmetry is the retrieval design; embedding a query as a passage silently costs recall. */
export function embedQueries(embed: Embedder, model: EmbeddingModel, texts: string[]): Promise<Float32Array[]> {
  return embed(texts, queryAffixesOf(model));
}

/** `truncatedTextCount` is reported because a truncated passage still returns a vector and nothing downstream can tell. */
export interface EmbeddingRunResult<T> {
  value:              T;
  truncatedTextCount: number;
}

/** The part of a spawned child this module uses, so a spec can stand a harmless process in for `llama-server`. */
export interface EmbeddingServerProcess {
  pid:        number;
  stdout:     ReadableStream<Uint8Array>;
  stderr:     ReadableStream<Uint8Array>;
  kill:       (signal: 'SIGKILL') => void;
  /** Read so a holder notices a child that died on its own. */
  exited:     Promise<number>;
  signalCode: string | null;
}

export interface EmbeddingServerExit {
  exitCode: number | null;
  signal:   string | null;
}

export interface EmbeddingServerOptions {
  modelsDirectory?:              string;
  privateRoot?:                  string;
  readinessTimeoutMilliseconds?: number;
  /** Test seam: replaces spawning `llama-server`, and with it the tool and model checks. */
  spawnServerProcess?:           (port: number) => EmbeddingServerProcess;
  /** Test seam: called between writing a claim to a temporary file and linking it into place. */
  onClaimStep?:                  (step: 'claim-written' | 'claim-published') => void;
}

/** Characters rather than items: forty card summaries and forty PDF pages differ by an order of magnitude. */
const MAXIMUM_BATCH_CHARACTERS = 24_000;

const CHARACTERS_PER_TOKEN = 3;

/**
 * How short a rejected text is cut before the rejection is believed. Three characters per token is
 * optimistic, so a text within the cap can still overflow the context; below this, a refusal is not
 * about length and the original error is reported.
 */
const SMALLEST_RETRIED_TEXT_CHARACTERS = 256;

/** Held back from the context for the affixes, which are added after truncation. */
const AFFIX_TOKEN_RESERVE = 48;

/** Slightly under the budget: the tokenizer is the server's, not ours. */
const TOKEN_BUDGET_SAFETY_FRACTION = 0.95;

/** `llama-server` answers 503 while it loads the model. */
const SERVER_READINESS_TIMEOUT_MILLISECONDS = 120_000;
const SERVER_READINESS_POLL_MILLISECONDS = 250;
const SERVER_PROBE_TIMEOUT_MILLISECONDS = 2_000;
const EMBEDDING_REQUEST_TIMEOUT_MILLISECONDS = 300_000;

/** Concurrent requests: a rebuild and a search on another corpus (or `vkb open`'s own tabs) must not queue behind each other. */
const SERVER_PARALLEL_REQUESTS = 4;

/** Bind zero and let go. The race with the child's bind surfaces as the readiness deadline, with stderr attached. */
async function freeLocalPort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const { port } = probe;
  await probe.stop(true);
  if (port === undefined) throw new EmbeddingError('could not reserve a local port for the embedding server.');
  return port;
}

function collectStream(stream: ReadableStream<Uint8Array>): { text: () => string } {
  const chunks: Uint8Array[] = [];
  void (async () => {
    try {
      for await (const chunk of stream) chunks.push(chunk);
    } catch {
    }
  })();
  return {
    text: () => {
      const decoder = new TextDecoder();
      return chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join('') + decoder.decode();
    },
  };
}

async function endpointAnswers(port: number, path: string): Promise<Response | null> {
  try {
    return await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(SERVER_PROBE_TIMEOUT_MILLISECONDS) });
  } catch {
    return null;
  }
}

/**
 * Every place a `/props` payload may name the loaded model's path: llama.cpp has moved the field
 * between builds. A path must still match; an empty payload proves nothing.
 */
function modelPathsNamedByProps(properties: unknown): string[] {
  if (typeof properties !== 'object' || properties === null) return [];
  const record = properties as Record<string, unknown>;
  const nested = record['default_generation_settings'];
  const nestedRecord = typeof nested === 'object' && nested !== null ? (nested as Record<string, unknown>) : {};
  const modelField = record['model'];
  const modelRecord = typeof modelField === 'object' && modelField !== null ? (modelField as Record<string, unknown>) : {};
  const candidates = [record['model_path'], modelField, modelRecord['path'], nestedRecord['model'], nestedRecord['model_path']];
  return candidates.filter((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0);
}

async function serverHasModelLoaded(port: number, modelFilePath: string): Promise<boolean> {
  const response = await endpointAnswers(port, '/props');
  if (!response || response.status !== 200) return false;
  let properties: unknown;
  try {
    properties = await response.json();
  } catch {
    return false;
  }
  const expected = resolve(modelFilePath);
  return modelPathsNamedByProps(properties).some((named) => resolve(named) === expected);
}

/**
 * The child `withEmbeddingServer` started, passed to `run` as an optional second argument. Only the
 * two holders use it: they publish a record every reader trusts, so `pid` and `port` must come from
 * the child itself, never be guessed.
 */
export interface RunningEmbeddingServer {
  port:     number;
  /** The model child's pid, not the caller's. */
  pid:      number;
  ggufPath: string;
  /** Also resolves when `withEmbeddingServer` kills the child on the way out. */
  exited:   Promise<EmbeddingServerExit>;
}

export type EmbeddingServerHolder = 'vkb embed serve' | 'vkb open';

/**
 * What a holder publishes once its model answers, and the only thing a reader may trust. `pid` is the
 * model child's; `ownerPid` decides who may remove the file. The optional fields are validated only
 * when present, and a record without an owner is removed by nobody until it goes stale.
 */
export interface EmbeddingServerRecord {
  pid:       number;
  port:      number;
  ggufPath:  string;
  startedAt: string;
  ownerPid?: number;
  heldBy?:   EmbeddingServerHolder;
}

/** Written the instant a holder wins the slot. No `port`, so every reader walks past it. */
interface StartingClaim {
  state:     'starting';
  ownerPid:  number;
  heldBy:    EmbeddingServerHolder;
  claimedAt: string;
}

/**
 * The one clock in the slot: a `starting` claim older than this is stale even while its pid answers,
 * because that pid was reused or its owner is suspended. A slow load cannot trigger it — the owner
 * gives up at the shorter readiness deadline. For an empty or unparseable file the age is its mtime.
 */
const STARTING_CLAIM_BOUND_MILLISECONDS = SERVER_READINESS_TIMEOUT_MILLISECONDS + 30_000;

/** `EPERM` means alive (another user's process); reading it as dead evicts a live holder. */
function processIsAlive(processId: number): boolean {
  if (!Number.isInteger(processId) || processId <= 0) return false;
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function positiveIntegerOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function holderOrNull(value: unknown): EmbeddingServerHolder | null {
  return value === 'vkb embed serve' || value === 'vkb open' ? value : null;
}

function parseServerRecord(parsed: unknown): EmbeddingServerRecord | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const {
    pid, port, ggufPath, startedAt, ownerPid, heldBy
  } = record;
  if (typeof pid !== 'number' || typeof port !== 'number' || typeof ggufPath !== 'string') return null;
  if (!Number.isInteger(pid) || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  // Validated only when present, so an older record still reads; a wrongly stated one is refused whole.
  const parsedOwnerPid = ownerPid === undefined ? undefined : positiveIntegerOrNull(ownerPid);
  const parsedHeldBy = heldBy === undefined ? undefined : holderOrNull(heldBy);
  if (parsedOwnerPid === null || parsedHeldBy === null) return null;
  return {
    pid,
    port,
    ggufPath,
    startedAt: typeof startedAt === 'string' ? startedAt : '',
    ...(parsedOwnerPid === undefined ? {} : { ownerPid: parsedOwnerPid }),
    ...(parsedHeldBy === undefined ? {} : { heldBy: parsedHeldBy }),
  };
}

function parseStartingClaim(parsed: unknown): StartingClaim | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const {
    state, ownerPid, heldBy, claimedAt
  } = parsed as Record<string, unknown>;
  const parsedOwnerPid = positiveIntegerOrNull(ownerPid);
  const parsedHeldBy = holderOrNull(heldBy);
  if (state !== 'starting' || parsedOwnerPid === null || parsedHeldBy === null || typeof claimedAt !== 'string') return null;
  return {
    state: 'starting', ownerPid: parsedOwnerPid, heldBy: parsedHeldBy, claimedAt
  };
}

function readTextOrNull(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function ownerPidInFile(recordPath: string): number | null {
  const text = readTextOrNull(recordPath);
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null ? positiveIntegerOrNull((parsed as Record<string, unknown>)['ownerPid']) : null;
  } catch {
    return null;
  }
}

async function recordedServerAnswersFor(record: EmbeddingServerRecord, model: EmbeddingModel, options: EmbeddingServerOptions): Promise<boolean> {
  if (!processIsAlive(record.pid)) return false;
  const health = await endpointAnswers(record.port, '/health');
  if (!health || health.status !== 200) return false;
  return serverHasModelLoaded(record.port, modelFilePathFor(model, options.modelsDirectory ?? MODELS_DIRECTORY));
}

/**
 * A server this process may reuse, only on positive evidence: the record exists, its pid is alive,
 * `/health` answers 200 and `/props` names this GGUF. A null never deletes the record — a reader
 * that tidied up would race the writer.
 */
export async function readLiveServerRecord(model: EmbeddingModel, options: EmbeddingServerOptions = {}): Promise<EmbeddingServerRecord | null> {
  const recordPath = serverRecordPathFor(model.id, options.privateRoot ?? PRIVATE_ROOT);
  let record: EmbeddingServerRecord | null;
  try {
    record = parseServerRecord(await Bun.file(recordPath).json());
  } catch {
    return null; // absent, unreadable or not JSON: no server, and nothing to clean up here
  }
  if (!record || !(await recordedServerAnswersFor(record, model, options))) return null;
  return record;
}

export async function readRunningServer(
  model: EmbeddingModel,
  options: EmbeddingServerOptions = {},
): Promise<{ port: number } | null> {
  const record = await readLiveServerRecord(model, options);
  return record ? { port: record.port } : null;
}

/**
 * What the slot holds, read without changing anything; `vkb embed status` and `claimServerSlot`
 * judge by the same function. Only `free` and `stale` let a claimant in.
 * - `starting`: a live owner younger than the bound, or an empty/unparseable file that young (alive).
 * - `unresponsive`: a record whose server does not answer while its owner lives — never a passer-by's to take.
 * - `stale`: the owner has exited, the claim is older than any load, or an ownerless record's server is gone.
 */
export type ServerSlotState =
  | { state: 'free' }
  | { state: 'serving'; record: EmbeddingServerRecord }
  | { state: 'starting'; ownerPid: number | null; heldBy: EmbeddingServerHolder | null }
  | { state: 'unresponsive'; ownerPid: number; heldBy: EmbeddingServerHolder | null }
  | { state: 'stale'; why: string };

async function readServerSlot(model: EmbeddingModel, options: EmbeddingServerOptions): Promise<{ slot: ServerSlotState; judgedText: string | null }> {
  const recordPath = serverRecordPathFor(model.id, options.privateRoot ?? PRIVATE_ROOT);
  let judgedText: string;
  let modifiedAtMilliseconds: number;
  try {
    judgedText = readFileSync(recordPath, 'utf8');
    modifiedAtMilliseconds = statSync(recordPath).mtimeMs;
  } catch {
    return { slot: { state: 'free' }, judgedText: null };
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(judgedText);
  } catch {
    parsed = null;
  }

  const claim = parseStartingClaim(parsed);
  if (claim) {
    const claimedAtMilliseconds = Date.parse(claim.claimedAt);
    const ageMilliseconds = Date.now() - (Number.isFinite(claimedAtMilliseconds) ? claimedAtMilliseconds : modifiedAtMilliseconds);
    if (processIsAlive(claim.ownerPid) && ageMilliseconds < STARTING_CLAIM_BOUND_MILLISECONDS) {
      return { slot: { state: 'starting', ownerPid: claim.ownerPid, heldBy: claim.heldBy }, judgedText };
    }
    return { slot: { state: 'stale', why: `a start by pid ${claim.ownerPid} that never finished` }, judgedText };
  }

  const record = parseServerRecord(parsed);
  if (!record) {
    // Empty or unparseable: only an older vkb leaves one mid-write. Alive while young.
    if (Date.now() - modifiedAtMilliseconds < STARTING_CLAIM_BOUND_MILLISECONDS) {
      return { slot: { state: 'starting', ownerPid: null, heldBy: null }, judgedText };
    }
    return { slot: { state: 'stale', why: 'an unreadable record older than any start' }, judgedText };
  }
  if (await recordedServerAnswersFor(record, model, options)) return { slot: { state: 'serving', record }, judgedText };
  if (record.ownerPid !== undefined && processIsAlive(record.ownerPid)) {
    return { slot: { state: 'unresponsive', ownerPid: record.ownerPid, heldBy: record.heldBy ?? null }, judgedText };
  }
  const why = record.ownerPid === undefined
    ? 'a record from before owners were recorded, whose server has gone'
    : `a record whose owner, pid ${record.ownerPid}, has exited`;
  return { slot: { state: 'stale', why }, judgedText };
}

/** Reads and probes; writes nothing. */
export async function inspectServerSlot(model: EmbeddingModel, options: EmbeddingServerOptions = {}): Promise<ServerSlotState> {
  return (await readServerSlot(model, options)).slot;
}

/**
 * Create `filePath` with its content in one step, or answer false if something is there: write a
 * private temporary file and `link` it, which fails with EEXIST exactly as an exclusive create would,
 * so nobody ever meets an empty claim. The temporary is removed however this ends, `exit` included.
 */
async function linkExclusively(
  filePath: string,
  contents: string,
  onClaimStep: EmbeddingServerOptions['onClaimStep'],
): Promise<boolean> {
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.claim`;
  const removeTemporary = (): void => {
    try {
      unlinkSync(temporaryPath);
    } catch {
    }
  };
  process.on('exit', removeTemporary);
  try {
    await writeFile(temporaryPath, contents);
    onClaimStep?.('claim-written');
    try {
      await link(temporaryPath, filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
    onClaimStep?.('claim-published');
    return true;
  } finally {
    removeTemporary();
    process.off('exit', removeTemporary);
  }
}

export type ServerSlotClaim = { claimed: true } | { claimed: false; slot: ServerSlotState };

/**
 * Claim the slot before anything is spawned, so two starts load the model once. The winner re-reads
 * the file, since someone may have judged it stale and replaced it. Only a `stale` slot is taken
 * over — re-read immediately before the unlink — and the create is retried once. Known limit, as in
 * the glossary lock: two claimants judging the same dead owner stale can both unlink if their
 * unlinks interleave between the winner's create and its re-read.
 */
export async function claimServerSlot(
  model: EmbeddingModel,
  heldBy: EmbeddingServerHolder,
  options: EmbeddingServerOptions = {},
): Promise<ServerSlotClaim> {
  const privateRoot = options.privateRoot ?? PRIVATE_ROOT;
  const recordPath = serverRecordPathFor(model.id, privateRoot);
  await mkdir(serverRecordDirectory(privateRoot), { recursive: true });
  const claim: StartingClaim = {
    state: 'starting', ownerPid: process.pid, heldBy, claimedAt: new Date().toISOString()
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await linkExclusively(recordPath, `${JSON.stringify(claim, null, 2)}\n`, options.onClaimStep)) {
      if (ownerPidInFile(recordPath) === process.pid) return { claimed: true };
      return { claimed: false, slot: await inspectServerSlot(model, options) };
    }
    const { slot, judgedText } = await readServerSlot(model, options);
    if (slot.state === 'free') continue; // released between the create and the read: create again
    if (slot.state !== 'stale' || attempt > 0) return { claimed: false, slot };
    if (readTextOrNull(recordPath) === judgedText) {
      try {
        unlinkSync(recordPath);
      } catch {
      }
    }
  }
  return { claimed: false, slot: await inspectServerSlot(model, options) };
}

/**
 * Rename the full record over this process's `starting` claim, so a reader never sees half of
 * either. Answers false, writing nothing, when the slot no longer names `record.ownerPid`.
 */
export async function publishServerRecord(
  modelId: EmbeddingModelId,
  record: EmbeddingServerRecord & { ownerPid: number },
  privateRoot: string = PRIVATE_ROOT,
): Promise<boolean> {
  const recordPath = serverRecordPathFor(modelId, privateRoot);
  if (ownerPidInFile(recordPath) !== record.ownerPid) return false;
  const temporaryPath = `${recordPath}.${record.ownerPid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(record, null, 2)}\n`);
  await rename(temporaryPath, recordPath);
  return true;
}

/** Fixtures only: an unconditional write is how two holders overwrote each other. */
export async function writeServerRecord(
  modelId: EmbeddingModelId,
  record: EmbeddingServerRecord,
  privateRoot: string = PRIVATE_ROOT,
): Promise<void> {
  await mkdir(serverRecordDirectory(privateRoot), { recursive: true });
  await Bun.write(serverRecordPathFor(modelId, privateRoot), `${JSON.stringify(record, null, 2)}\n`);
}

/**
 * Remove the slot's file only while it still names `ownerPid` — verify before unlink. Synchronous,
 * because a holder calls it from `process.on('exit')`. A record naming no owner is removed by nobody.
 */
export function removeServerRecord(modelId: EmbeddingModelId, ownerPid: number, privateRoot: string = PRIVATE_ROOT): boolean {
  const recordPath = serverRecordPathFor(modelId, privateRoot);
  if (ownerPidInFile(recordPath) !== ownerPid) return false;
  try {
    unlinkSync(recordPath);
    return true;
  } catch {
    return false;
  }
}

function truncateForModel(text: string, model: EmbeddingModel): { text: string; truncated: boolean } {
  const maximumCharacters = model.contextTokens * CHARACTERS_PER_TOKEN;
  if (text.length <= maximumCharacters) return { text, truncated: false };
  return { text: text.slice(0, maximumCharacters), truncated: true };
}

/** Greedy batches under the character cap; a single text over the cap goes alone. */
function batchByCharacters(texts: readonly string[]): number[][] {
  const batches: number[][] = [];
  let current: number[] = [];
  let currentCharacters = 0;
  for (const [index, text] of texts.entries()) {
    if (current.length && currentCharacters + text.length > MAXIMUM_BATCH_CHARACTERS) {
      batches.push(current);
      current = [];
      currentCharacters = 0;
    }
    current.push(index);
    currentCharacters += text.length;
  }
  if (current.length) batches.push(current);
  return batches;
}

function normalizeInPlace(vector: Float32Array): Float32Array {
  let sumOfSquares = 0;
  for (const component of vector) sumOfSquares += component * component;
  const length = Math.sqrt(sumOfSquares);
  if (length === 0) return vector;
  for (let index = 0; index < vector.length; index++) vector[index] = vector[index]! / length;
  return vector;
}

function vectorsFromResponse(payload: unknown, expectedCount: number, dims: number): Float32Array[] {
  const { data } = (payload as { data?: unknown });
  if (!Array.isArray(data) || data.length !== expectedCount)
    throw new EmbeddingError(`the embedding server answered with ${Array.isArray(data) ? data.length : 'no'} vectors for ${expectedCount} texts.`);
  const vectors = new Array<Float32Array | undefined>(expectedCount);
  for (const [position, entry] of data.entries()) {
    const record = entry as { index?: unknown; embedding?: unknown };
    const index = typeof record.index === 'number' ? record.index : position;
    // A nested array means `--pooling` did not take effect: one vector per token, not per passage.
    const { embedding } = record;
    if (!Array.isArray(embedding) || Array.isArray(embedding[0]))
      throw new EmbeddingError('the embedding server answered with unpooled vectors — the --pooling argument did not take effect.');
    if (embedding.length !== dims)
      throw new EmbeddingError(`the embedding server answered with ${embedding.length}-dimensional vectors; the model table says ${dims}.`);
    if (index < 0 || index >= expectedCount) throw new EmbeddingError(`the embedding server answered for text ${index}, which was not asked for.`);
    vectors[index] = normalizeInPlace(Float32Array.from(embedding as number[]));
  }
  const missing = vectors.findIndex((vector) => vector === undefined);
  if (missing !== -1) throw new EmbeddingError(`the embedding server answered nothing for text ${missing}.`);
  return vectors as Float32Array[];
}

async function postEmbeddings(port: number, inputs: string[], dims: number): Promise<Float32Array[]> {
  const response = await fetch(`http://127.0.0.1:${port}/v1/embeddings`, {
    method:  'POST',
    headers: { 'content-type': 'application/json' },
    body:    JSON.stringify({ input: inputs }),
    signal:  AbortSignal.timeout(EMBEDDING_REQUEST_TIMEOUT_MILLISECONDS),
  });
  if (!response.ok) throw new EmbeddingError(`the embedding server refused a batch of ${inputs.length} (HTTP ${response.status}).`);
  return vectorsFromResponse(await response.json(), inputs.length, dims);
}

function asEmbeddingError(error: unknown): EmbeddingError {
  return error instanceof EmbeddingError ? error : new EmbeddingError(`the embedding server failed: ${String(error)}`);
}

function tokenBudgetForBody(model: EmbeddingModel): number {
  return Math.max(1, model.contextTokens - Math.min(AFFIX_TOKEN_RESERVE, Math.floor(model.contextTokens / 10)));
}

/**
 * Token count by the server's own `POST /tokenize`, or null for any way it declines — the character
 * heuristic then stays in charge, since this only refines a cut already decided.
 */
async function serverTokenCount(port: number, text: string): Promise<number | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/tokenize`, {
      method:  'POST',
      headers: { 'content-type': 'application/json' },
      body:    JSON.stringify({ content: text }),
      signal:  AbortSignal.timeout(SERVER_PROBE_TIMEOUT_MILLISECONDS),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { tokens?: unknown };
    return Array.isArray(payload.tokens) ? payload.tokens.length : null;
  } catch {
    return null;
  }
}

/**
 * The characters that fit `tokenBudget`, measured, or null. Asked only for a text the server already
 * refused, which keeps `/tokenize` off the hot path; the retry checks the proportional cut again.
 */
async function tokenAccurateCharacterBudget(port: number, text: string, tokenBudget: number): Promise<number | null> {
  const tokenCount = await serverTokenCount(port, text);
  if (tokenCount === null || tokenCount <= tokenBudget) return null;
  return Math.floor(text.length * (tokenBudget / tokenCount) * TOKEN_BUDGET_SAFETY_FRACTION);
}

/** Indices rather than strings, so a shortening re-applies the affixes instead of cutting a suffix `last` pooling reads. */
interface PreparedTexts {
  textAt:    (index: number) => string;
  /** A shorter text for `index`, counted as a truncation — or null once shortening is over. */
  shortenAt: (index: number) => Promise<string | null>;
}

/**
 * A batch within the character cap can still exceed the server's context. Halve on refusal until the
 * failing text stands alone — a taken half is never split again — then shorten that text down to
 * `SMALLEST_RETRIED_TEXT_CHARACTERS` and rethrow the server's original error.
 */
async function embedBatchWithRetry(
  port:     number,
  indices:  number[],
  prepared: PreparedTexts,
  dims:     number,
): Promise<Float32Array[]> {
  try {
    return await postEmbeddings(port, indices.map(prepared.textAt), dims);
  } catch (error) {
    if (indices.length === 1) return [await embedOneTextShorterAndShorter(port, indices[0]!, prepared, dims, asEmbeddingError(error))];
    const middle = Math.ceil(indices.length / 2);
    return [
      ...(await embedBatchWithRetry(port, indices.slice(0, middle), prepared, dims)),
      ...(await embedBatchWithRetry(port, indices.slice(middle), prepared, dims)),
    ];
  }
}

async function embedOneTextShorterAndShorter(
  port:          number,
  index:         number,
  prepared:      PreparedTexts,
  dims:          number,
  originalError: EmbeddingError,
): Promise<Float32Array> {
  for (;;) {
    const shorter = await prepared.shortenAt(index);
    if (shorter === null) throw originalError;
    try {
      const [vector] = await postEmbeddings(port, [shorter], dims);
      return vector!;
    } catch {
      // Still refused; the floor, not a guess at the server's reason, decides when to stop.
    }
  }
}

/**
 * An `Embedder` bound to a port already serving this model: truncate, affix, batch, post, normalise.
 * Affixes go on after truncation so the token pooling reads is never cut. A text the server refuses
 * is shortened (by `/tokenize` where it answers) and counted once, however many attempts it took.
 */
export function embedderAgainstServer(port: number, model: EmbeddingModel, countTruncation: () => void = () => {}): Embedder {
  return async (texts: string[], affixes?: EmbeddingAffixes, reportProgress?: EmbeddingProgressReporter): Promise<Float32Array[]> => {
    if (!texts.length) return [];
    const { prefix, suffix } = affixes ?? documentAffixesOf(model);
    const bodies: string[] = [];
    const alreadyCountedAsTruncated: boolean[] = [];
    for (const text of texts) {
      const cut = truncateForModel(text, model);
      bodies.push(cut.text);
      alreadyCountedAsTruncated.push(cut.truncated);
      if (cut.truncated) countTruncation();
    }
    const textAt = (index: number): string => `${prefix}${bodies[index]!}${suffix}`;
    const prepared: PreparedTexts = {
      textAt,
      shortenAt: async (index: number): Promise<string | null> => {
        const body = bodies[index]!;
        if (body.length <= SMALLEST_RETRIED_TEXT_CHARACTERS) return null;
        const measured = await tokenAccurateCharacterBudget(port, body, tokenBudgetForBody(model));
        // A measured budget is used as it stands, floor and all.
        const proposed = measured ?? Math.floor(body.length / 2);
        bodies[index] = body.slice(0, Math.max(1, Math.min(proposed, body.length - 1)));
        if (!alreadyCountedAsTruncated[index]) {
          alreadyCountedAsTruncated[index] = true;
          countTruncation();
        }
        return textAt(index);
      },
    };
    const vectors = new Array<Float32Array | undefined>(texts.length);
    let embeddedCount = 0;
    for (const batch of batchByCharacters(texts.map((_, index) => textAt(index)))) {
      const answered = await embedBatchWithRetry(port, batch, prepared, model.dims);
      for (const [position, index] of batch.entries()) vectors[index] = answered[position]!;
      // Per batch as answered, so the count only moves forward against one server.
      embeddedCount += batch.length;
      reportProgress?.(embeddedCount, texts.length);
    }
    return vectors as Float32Array[];
  };
}

async function waitForServer(port: number, deadlineMilliseconds: number, describeFailure: () => string): Promise<void> {
  const deadline = Date.now() + deadlineMilliseconds;
  for (;;) {
    const health = await endpointAnswers(port, '/health');
    if (health && health.status === 200) return;
    if (Date.now() >= deadline)
      throw new EmbeddingError(`the embedding server did not become ready within ${Math.round(deadlineMilliseconds / 1000)}s.${describeFailure()}`);
    await Bun.sleep(SERVER_READINESS_POLL_MILLISECONDS);
  }
}

const TERMINATING_SIGNALS = { SIGINT: 2, SIGTERM: 15 } as const;

type TerminatingSignal = keyof typeof TERMINATING_SIGNALS;

interface ChildLifetimeGuard {
  killChild:    () => void;
  stopGuarding: () => void;
}

/**
 * Tie the child's lifetime to this process's while it is ours: a signal runs no `finally`, and an
 * orphaned one-shot server has no record anyone could find it by. `exit` too, because
 * `process.exit` runs neither `finally` nor a signal handler. A signal listener replaces the default
 * termination, so the handler re-exits with 128 + signal — but only when it is the sole listener
 * (checked inside the handler): a holder's own two-stage stop decides what the signal means.
 */
function guardChildLifetime(serverProcess: EmbeddingServerProcess): ChildLifetimeGuard {
  const killChild = (): void => {
    try {
      serverProcess.kill('SIGKILL');
    } catch {
    }
  };
  const signalHandlers = (Object.keys(TERMINATING_SIGNALS) as TerminatingSignal[]).map((signalName) => {
    const handler = (): void => {
      killChild();
      if (process.listenerCount(signalName) === 1) process.exit(128 + TERMINATING_SIGNALS[signalName]);
    };
    process.on(signalName, handler);
    return { signalName, handler };
  });
  process.on('exit', killChild);
  return {
    killChild,
    stopGuarding: (): void => {
      for (const { signalName, handler } of signalHandlers) process.off(signalName, handler);
      process.off('exit', killChild);
    },
  };
}

function spawnLlamaServer(
  model:            EmbeddingModel,
  modelsDirectory:  string,
  port:             number,
): { serverProcess: EmbeddingServerProcess; modelFilePath: string } {
  const executable = requireEmbeddingTool();
  const modelFilePath = requireModelFile(model, modelsDirectory);
  const contextTokens = String(model.contextTokens);
  const serverProcess = Bun.spawn(
    [
      executable,
      '--embedding',
      '--pooling',
      model.pooling,
      '--offline',
      '--no-webui',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '-m',
      modelFilePath,
      '-c',
      contextTokens,
      '-ub',
      contextTokens,
      '-b',
      contextTokens,
      '--parallel',
      String(SERVER_PARALLEL_REQUESTS),
      // Without a unified KV cache, `--parallel` divides `-c` into one context per slot.
      '--kv-unified',
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  return { serverProcess, modelFilePath };
}

/**
 * Run `run` against a llama.cpp server started for `model`, killed with SIGKILL in `finally` however
 * `run` ends. `--offline` on every spawn, so a search can never become a download.
 */
export async function withEmbeddingServer<T>(
  model: EmbeddingModel,
  run: (embed: Embedder, server: RunningEmbeddingServer) => Promise<T>,
  options: EmbeddingServerOptions = {},
): Promise<EmbeddingRunResult<T>> {
  const modelsDirectory = options.modelsDirectory ?? MODELS_DIRECTORY;
  const port = await freeLocalPort();
  const { serverProcess, modelFilePath } = options.spawnServerProcess
    ? { serverProcess: options.spawnServerProcess(port), modelFilePath: modelFilePathFor(model, modelsDirectory) }
    : spawnLlamaServer(model, modelsDirectory, port);
  const childLifetime = guardChildLifetime(serverProcess);
  const childExited: Promise<EmbeddingServerExit> = serverProcess.exited.then((exitCode) => ({
    exitCode: serverProcess.signalCode ? null : exitCode,
    signal:   serverProcess.signalCode ?? null,
  }));
  const standardError = collectStream(serverProcess.stderr);
  const standardOutput = collectStream(serverProcess.stdout);
  let truncatedTextCount = 0;
  try {
    await waitForServer(port, options.readinessTimeoutMilliseconds ?? SERVER_READINESS_TIMEOUT_MILLISECONDS, () => {
      const said = [standardError.text(), standardOutput.text()].join('\n').trim();
      return said ? `\n  ${said.split('\n').slice(-5).join('\n  ')}` : '';
    });
    const value = await run(
      embedderAgainstServer(port, model, () => {
        truncatedTextCount++;
      }),
      {
        port, pid: serverProcess.pid, ggufPath: modelFilePath, exited: childExited
      },
    );
    return { value, truncatedTextCount };
  } finally {
    childLifetime.stopGuarding();
    childLifetime.killChild();
  }
}

/**
 * The `Embedder` a reader should ask for: this machine's held server for the model when there is one,
 * a one-shot server otherwise — which costs a model load per call, so hand texts over in one call. A
 * failed request against the held server falls back to a one-shot for the rest of the run. Truncation
 * counts are reported only by `withEmbeddingServer`.
 */
export function embedderFor(model: EmbeddingModel, options: EmbeddingServerOptions = {}): Embedder {
  let runningPort: number | null | undefined;
  return async (texts: string[], affixes?: EmbeddingAffixes, reportProgress?: EmbeddingProgressReporter): Promise<Float32Array[]> => {
    if (!texts.length) return [];
    if (runningPort === undefined) runningPort = (await readRunningServer(model, options))?.port ?? null;
    if (runningPort !== null) {
      try {
        return await embedderAgainstServer(runningPort, model)(texts, affixes, reportProgress);
      } catch {
        runningPort = null; // the shared server went away mid-run; fall through and start our own
        // The fallback server embeds every text again, so the count restarts.
        reportProgress?.(0, texts.length);
      }
    }
    const { value } = await withEmbeddingServer(model, async (embed) => embed(texts, affixes, reportProgress), options);
    return value;
  };
}
