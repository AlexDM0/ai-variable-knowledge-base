/**
 * `vkb embed install | status | serve`. `install` is the tool's only network action: a URL pinned to
 * a revision and refused unless its SHA-256 matches the model table (every spawned server runs
 * `--offline`). `serve` holds the configured model with no web server, page or token — the process
 * an agent starts. `install` and `status` need no working directory: a GGUF is machine state.
 * Refusals throw `OperationRefusal` so the page's install cannot end the server.
 */
import { mkdir, rm }       from 'fs/promises';
import { join }            from 'path';
import {
  EMBEDDING_MODELS,
  EMBEDDING_MODEL_IDS,
  EmbeddingError,
  MODELS_DIRECTORY,
  embeddingModelById,
  embeddingToolInstallHint,
  findEmbeddingTool,
  installedModelFileSize,
  inspectServerSlot,
  modelFilePathFor,
  type EmbeddingModel,
  type EmbeddingModelId,
} from '../../lib/content/Embedding';
import { CORPUS_CONFIG, HAS_CONFIG, requireConfig } from '../../lib/platform/Paths';
import {
  OperationRefusal,
  type EmbedStatusView,
  type EmbeddingModelName,
  type OperationCompletion,
  type OperationProgressReporter,
} from '../../lib/ui/Contracts';
import type { ArgumentParser } from '../arguments/ArgumentParser';
import {
  denseCapabilityOfThisMachine,
  describeRecordHolder,
  describeSlotHeldElsewhere,
  describeSlotHolder,
  holdEmbeddingModel,
  installTwoStageInterrupt
} from './EmbeddingSession';

/** The subcommands `vkb embed` accepts; the dispatch consults this list. */
export const EMBED_SUBCOMMANDS = ['install', 'status', 'serve'] as const;

type EmbedSubcommand = (typeof EMBED_SUBCOMMANDS)[number];

function isEmbedSubcommand(candidate: string | undefined): candidate is EmbedSubcommand {
  return EMBED_SUBCOMMANDS.includes(candidate as EmbedSubcommand);
}

const EMBED_USAGE = [
  'Usage: vkb embed install [<model>]',
  '       vkb embed status',
  '       vkb embed serve',
  `       models: ${EMBEDDING_MODEL_IDS.join(', ')}`,
].join('\n');

/** The model installed when none is named and the corpus configures none this build knows. */
const DEFAULT_EMBEDDING_MODEL_ID: EmbeddingModelId = 'qwen3-embedding-0.6b';

/**
 * The corpus's configured model, or null — also outside a corpus, where `status` prints no configured
 * line rather than "none". Read defensively through an index so it never asserts the key exists.
 */
function configuredEmbeddingModelId(): EmbeddingModelId | null {
  if (!HAS_CONFIG) return null;
  const configured = (CORPUS_CONFIG as unknown as Record<string, unknown>)['embedding_model'];
  if (typeof configured !== 'string' || !configured || configured === 'none') return null;
  return embeddingModelById(configured)?.id ?? null;
}

/** Whole MB: a GGUF is never interestingly precise. */
function describeSize(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

/** Read in chunks so a 600 MB model is not held in memory twice. */
async function sha256OfFile(filePath: string): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  for await (const chunk of Bun.file(filePath).stream()) hasher.update(chunk);
  return hasher.digest('hex');
}

export interface ModelDownloadSource {
  downloadUrl: string;
  sha256:      string;
  fileName:    string;
}

/**
 * Download to `<name>.partial` and rename only once the digest matches; a mismatch removes the
 * partial, so nothing untrusted is ever left for the next run to find.
 */
export async function downloadModelFile(
  source: ModelDownloadSource,
  modelsDirectory: string,
  reportProgress: (receivedBytes: number, totalBytes: number | null) => void,
): Promise<{ filePath: string; bytes: number }> {
  await mkdir(modelsDirectory, { recursive: true });
  const filePath = join(modelsDirectory, source.fileName);
  const partialPath = `${filePath}.partial`;
  await rm(partialPath, { force: true });

  const response = await fetch(source.downloadUrl);
  if (!response.ok || !response.body) throw new EmbeddingError(`the download failed (HTTP ${response.status}): ${source.downloadUrl}`);
  const declaredLength = Number(response.headers.get('content-length'));
  const totalBytes = Number.isInteger(declaredLength) && declaredLength > 0 ? declaredLength : null;

  const hasher = new Bun.CryptoHasher('sha256');
  const writer = Bun.file(partialPath).writer();
  let receivedBytes = 0;
  try {
    for await (const chunk of response.body) {
      hasher.update(chunk);
      writer.write(chunk);
      receivedBytes += chunk.byteLength;
      reportProgress(receivedBytes, totalBytes);
    }
    await writer.end();
  } catch (error) {
    try {
      await writer.end();
    } catch {
      // The writer is already broken; the partial file goes either way.
    }
    await rm(partialPath, { force: true });
    throw new EmbeddingError(`the download failed after ${describeSize(receivedBytes)}: ${String(error)}`);
  }

  const digest = hasher.digest('hex');
  if (digest !== source.sha256) {
    await rm(partialPath, { force: true });
    throw new EmbeddingError(
      'the downloaded file is not the one this build pins.\n' +
        `  expected sha256: ${source.sha256}\n` +
        `  downloaded:      ${digest}\n` +
        '  Nothing was installed. The URL names a revision hash, so this means the file itself changed or the download was corrupted.',
    );
  }
  await rm(filePath, { force: true });
  await Bun.write(filePath, Bun.file(partialPath));
  await rm(partialPath, { force: true });
  return { filePath, bytes: receivedBytes };
}

/** The one named, else the corpus's, else the default; null for a name this build does not know. */
export function resolveModelToInstall(namedModel: string | undefined, configuredModelId: EmbeddingModelId | null): EmbeddingModel | null {
  if (namedModel) return embeddingModelById(namedModel);
  return EMBEDDING_MODELS[configuredModelId ?? DEFAULT_EMBEDDING_MODEL_ID];
}

interface VerifiedModelDownload {
  model:       EmbeddingModel;
  downloadUrl: string;
  sha256:      string;
}

/** The model an install acts on, or the refusal — shared so command and page refuse in the same words. */
function verifiedModelToInstall(namedModel: string | undefined): VerifiedModelDownload {
  const model = resolveModelToInstall(namedModel, configuredEmbeddingModelId());
  if (!model) throw new OperationRefusal(400, `No such embedding model: "${namedModel}".\n  This build knows: ${EMBEDDING_MODEL_IDS.join(', ')}`);
  if (!model.downloadUrl || !model.sha256) {
    throw new OperationRefusal(
      409,
      `${model.id} has no verified download in this build — its URL or its sha256 could not be confirmed against the Hugging Face API.\n` +
        '  Nothing is downloaded on an unverified pin. Install it by hand into ' + MODELS_DIRECTORY + `, as ${model.ggufFileName}.`,
    );
  }
  return { model, downloadUrl: model.downloadUrl, sha256: model.sha256 };
}

interface InstallProgress {
  /** Hashing an existing 600 MB file takes seconds. */
  onVerifyingExistingFile: () => void;
  onDownloadProgress:      (receivedBytes: number, totalBytes: number | null) => void;
  afterDownload:           () => void;
}

/** Install one verified model, or confirm the file on disk is it; answers which of the two happened. */
async function installVerifiedModel(download: VerifiedModelDownload, progress: InstallProgress): Promise<string> {
  const { model } = download;
  const existingSize = installedModelFileSize(model);
  if (existingSize !== null) {
    console.log(`${model.id} is already at ${modelFilePathFor(model)} (${describeSize(existingSize)}) — checking it.`);
    progress.onVerifyingExistingFile();
    const digest = await sha256OfFile(modelFilePathFor(model));
    if (digest === download.sha256) {
      console.log('  sha256 matches the pinned file; nothing to do.');
      return `${model.id} is already installed and matches the pinned sha256; nothing was downloaded.`;
    }
    console.log(`  sha256 does NOT match the pinned file (${digest}) — downloading it again.`);
  }

  console.log(`Downloading ${model.id} (${model.license}) from a pinned revision:`);
  console.log(`  ${download.downloadUrl}`);
  const { filePath, bytes } = await downloadModelFile(
    { downloadUrl: download.downloadUrl, sha256: download.sha256, fileName: model.ggufFileName },
    MODELS_DIRECTORY,
    progress.onDownloadProgress,
  );
  progress.afterDownload();
  console.log(`Installed ${model.id}: ${filePath} (${describeSize(bytes)}), sha256 verified.`);
  return `Installed ${model.id} (${describeSize(bytes)}), sha256 verified.`;
}

function progressReporter(): (receivedBytes: number, totalBytes: number | null) => void {
  let lastPrintedBytes = 0;
  const PRINT_EVERY_BYTES = 8_000_000;
  return (receivedBytes, totalBytes) => {
    if (receivedBytes - lastPrintedBytes < PRINT_EVERY_BYTES) return;
    lastPrintedBytes = receivedBytes;
    const share = totalBytes ? ` of ${describeSize(totalBytes)} (${Math.round((receivedBytes / totalBytes) * 100)}%)` : '';
    process.stdout.write(`\r  downloaded ${describeSize(receivedBytes)}${share}   `);
  };
}

/**
 * `vkb embed install` as `vkb open`'s Config tab runs it: `model` null means what an unnamed install
 * would pick; progress in whole megabytes; failures are an `OperationRefusal`.
 */
export async function installModel(model: EmbeddingModelName | null, reportProgress: OperationProgressReporter): Promise<OperationCompletion> {
  const download = verifiedModelToInstall(model ?? undefined);
  // A display callback that throws must not end a 600 MB download.
  const report = (stage: string, completed: number | null, total: number | null): void => {
    try {
      reportProgress({ stage, completed, total });
    } catch {
    }
  };
  try {
    const summary = await installVerifiedModel(download, {
      onVerifyingExistingFile: () => report(`Checking the installed ${download.model.id}`, null, null),
      onDownloadProgress:      (receivedBytes, totalBytes) =>
        report(`Downloading ${download.model.id}, in MB`, Math.floor(receivedBytes / 1_000_000), totalBytes === null ? null : Math.round(totalBytes / 1_000_000)),
      afterDownload: () => {},
    });
    return { summary };
  } catch (error) {
    if (error instanceof EmbeddingError) throw new OperationRefusal(502, error.message);
    throw error;
  }
}

async function embedInstallCommand(commandArguments: ArgumentParser): Promise<void> {
  const { positionals, rejectExtraPositionals, rejectUnknownOptions } = commandArguments;
  rejectUnknownOptions([], EMBED_USAGE);
  rejectExtraPositionals(2, EMBED_USAGE);
  const download = verifiedModelToInstall(positionals()[1]);
  await installVerifiedModel(download, {
    onVerifyingExistingFile: () => {},
    onDownloadProgress:      progressReporter(),
    afterDownload:           () => process.stdout.write('\r'),
  });
}

/** Read through `inspectServerSlot`, the same reading a second `vkb embed serve` decides on. */
async function describeServerSlot(model: EmbeddingModel): Promise<string | null> {
  const slot = await inspectServerSlot(model);
  switch (slot.state) {
    case 'free':
      return null;
    case 'serving':
      return `server running on 127.0.0.1:${slot.record.port}, held by ${describeRecordHolder(slot.record)}`;
    case 'starting':
      return `being started by ${describeSlotHolder(slot.heldBy, slot.ownerPid)}`;
    case 'unresponsive':
      return `held by ${describeSlotHolder(slot.heldBy, slot.ownerPid)}, whose model server is not answering`;
    case 'stale':
    // Not deleted: a reader writes nothing; a stale slot is the next holder's to take over.
      return `a server record is present but stale (${slot.why}) — it is ignored, not deleted, and the next holder takes it over`;
  }
}

/** Paths included: the command prints them, the page's view drops them. */
interface EmbedStatusFacts {
  toolPath:          string | null;
  configuredModelId: EmbeddingModelId | null;
  models:            { model: EmbeddingModel; installedBytes: number | null; serverNote: string | null }[];
}

async function collectEmbedStatus(): Promise<EmbedStatusFacts> {
  const models: EmbedStatusFacts['models'] = [];
  for (const modelId of EMBEDDING_MODEL_IDS) {
    const model = EMBEDDING_MODELS[modelId];
    models.push({ model, installedBytes: installedModelFileSize(model), serverNote: await describeServerSlot(model) });
  }
  return { toolPath: findEmbeddingTool(), configuredModelId: configuredEmbeddingModelId(), models };
}

/** `vkb embed status` as data for the Config tab: the page is told whether, never where. */
export async function embedStatus(): Promise<EmbedStatusView> {
  const facts = await collectEmbedStatus();
  return {
    toolFound:       facts.toolPath !== null,
    toolInstallHint: embeddingToolInstallHint(),
    configuredModel: facts.configuredModelId,
    models:          facts.models.map(({ model, installedBytes, serverNote }) => ({
      id:           model.id,
      configured:   model.id === facts.configuredModelId,
      installedBytes,
      fileName:     model.ggufFileName,
      license:      model.license,
      downloadable: Boolean(model.downloadUrl && model.sha256),
      serverNote,
    })),
  };
}

async function embedStatusCommand(commandArguments: ArgumentParser): Promise<void> {
  const { rejectExtraPositionals, rejectUnknownOptions } = commandArguments;
  rejectUnknownOptions([], EMBED_USAGE);
  rejectExtraPositionals(1, EMBED_USAGE);

  const facts = await collectEmbedStatus();
  console.log(facts.toolPath ? `llama-server: ${facts.toolPath}` : `llama-server: NOT FOUND — install it:  ${embeddingToolInstallHint()}`);

  // Silent outside a working directory, where "none" would report a decision nobody made.
  if (HAS_CONFIG) console.log(`Configured model: ${facts.configuredModelId ?? 'none (dense retrieval is off for this corpus)'}`);
  console.log(`Models directory: ${MODELS_DIRECTORY}`);

  for (const { model, installedBytes, serverNote } of facts.models) {
    const marker = model.id === facts.configuredModelId ? '*' : ' ';
    console.log(`${marker} ${model.id}  ${installedBytes === null ? `not installed — vkb embed install ${model.id}` : `${describeSize(installedBytes)}  ${model.ggufFileName}`}`);
    if (serverNote) console.log(`    ${serverNote}`);
  }
}

/**
 * `vkb embed serve`: hold the corpus's configured model open until stopped. Exit codes, which an
 * agent reads:
 * - 0: nothing to serve (`embedding_model: none`), or the model is already served or being started
 *   on this machine by another process;
 * - 1: a model this machine cannot serve (no tool, no GGUF, unknown id, fails to load, an
 *   unresponsive holder), the child died on its own, or the slot was lost twice with nothing serving;
 * - 130 / 143: stopped by Ctrl-C / SIGTERM, after the record is released and the child killed.
 */
async function embedServeCommand(commandArguments: ArgumentParser): Promise<void> {
  const { rejectExtraPositionals, rejectUnknownOptions } = commandArguments;
  // A working directory only to learn which model the corpus configures; the slot is per machine.
  requireConfig();
  rejectUnknownOptions([], EMBED_USAGE);
  rejectExtraPositionals(1, EMBED_USAGE);

  const capability = denseCapabilityOfThisMachine();
  if (!capability.model) {
    if (capability.cause === 'not-configured') {
      console.log(`Nothing to serve: ${capability.reason}. Until then \`vkb search\` answers lexically.`);
      return;
    }
    console.error(`vkb embed serve cannot serve a model: ${capability.reason}.`);
    process.exit(1);
  }
  const { model } = capability;

  const interrupt = installTwoStageInterrupt({ messageOnSecondSignal: '\nInterrupted.' });
  // An object, because it is written inside `whileHeld` and read after it.
  const childDeath: { how: string | null } = { how: null };
  const hold = await holdEmbeddingModel({
    model,
    heldBy:    'vkb embed serve',
    interrupt,
    whileHeld: async (held) => {
      if (interrupt.exitCode() !== null) return;
      if (!held.published) {
        console.log(`${model.id} was claimed by another process while this one loaded it, and that process's server answers — stopping this copy.`);
        return;
      }
      console.log(`Serving ${model.id} on 127.0.0.1:${held.server.port} — \`vkb search\` and \`vkb coverage\` reuse it until this stops (Ctrl-C, or SIGTERM).`);
      // Also waits on the child, so one that dies releases its slot rather than leaving it `unresponsive`.
      childDeath.how = await Promise.race([interrupt.stopRequested.then(() => null), held.childExited]);
    },
  });
  if (hold.outcome === 'lost-slot') {
    console.error(`vkb embed serve: the slot for ${model.id} was taken from under this process while it loaded, twice, and no server answers for it — start this again.`);
    process.exit(1);
  }
  if (hold.outcome === 'held-elsewhere') {
    const { sentence, servedOrStarting } = describeSlotHeldElsewhere(model, hold.slot);
    if (servedOrStarting) {
      const once = hold.slot.state === 'starting' ? ' once it is ready' : '';
      console.log(`${sentence} — nothing to do: \`vkb search\` and \`vkb coverage\` reuse it${once}.`);
      return;
    }
    console.error(`vkb embed serve: ${sentence}.`);
    process.exit(1);
  }
  if (hold.outcome === 'load-failed') {
    console.error(`vkb embed serve cannot serve a model: ${hold.unavailable.reason}.`);
    process.exit(1);
  }
  if (childDeath.how !== null) {
    console.error(`vkb embed serve: ${childDeath.how} — the slot is released, so the next \`vkb embed serve\` starts a fresh server.`);
    process.exit(1);
  }
  const signalExitCode = interrupt.exitCode();
  if (signalExitCode !== null) {
    console.log('Serving stopped.');
    process.exit(signalExitCode);
  }
}

export async function embedCommand(commandArguments: ArgumentParser): Promise<void> {
  const subcommand = commandArguments.positionals()[0];
  if (!isEmbedSubcommand(subcommand)) {
    console.error(subcommand ? `Unknown \`vkb embed\` subcommand: "${subcommand}".` : 'vkb embed needs a subcommand.');
    console.error(EMBED_USAGE);
    process.exit(1);
  }
  try {
    if (subcommand === 'install') await embedInstallCommand(commandArguments);
    else if (subcommand === 'status') await embedStatusCommand(commandArguments);
    else await embedServeCommand(commandArguments);
  } catch (error) {
    if (!(error instanceof EmbeddingError) && !(error instanceof OperationRefusal)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
