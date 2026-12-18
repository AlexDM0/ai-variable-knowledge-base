/**
 * The embedding client, mostly against a fake `Bun.serve` speaking llama.cpp's endpoints: what vkb
 * sends and does with the answer. The last suite needs the real `llama-server` and model and skips
 * without them — unless `VKB_REQUIRE_EMBEDDING_TOOL=1` (`bun run test:embedding`), which turns the
 * skip into a failure.
 */
import { existsSync } from 'fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile
} from 'fs/promises';
import { tmpdir }        from 'os';
import { dirname, join } from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import { CONFIG }                from '../Config';
import {
  EMBEDDING_MODELS,
  EMBEDDING_MODEL_IDS,
  EmbeddingError,
  claimServerSlot,
  embedQueries,
  embedderAgainstServer,
  embeddingModelById,
  findEmbeddingTool,
  installedModelFileSize,
  modelFilePathFor,
  publishServerRecord,
  queryAffixesOf,
  readRunningServer,
  removeServerRecord,
  serverRecordPathFor,
  withEmbeddingServer,
  writeServerRecord,
  type EmbeddingModel,
  type EmbeddingServerProcess,
} from './Embedding';

const HUGGING_FACE_PINNED_URL = /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\/[^/]+\.gguf$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

describe('the model table', () => {
  test('EMBEDDING_MODEL_IDS is the table itself, and every entry is filed under its own id', () => {
    expect(Object.keys(EMBEDDING_MODELS)).toEqual([...EMBEDDING_MODEL_IDS]);
    for (const modelId of EMBEDDING_MODEL_IDS) expect(EMBEDDING_MODELS[modelId].id).toBe(modelId);
  });

  test('every entry states a pooling, a dimension count and a context it can actually be run with', () => {
    for (const modelId of EMBEDDING_MODEL_IDS) {
      const model = EMBEDDING_MODELS[modelId];
      expect(['last', 'mean', 'cls']).toContain(model.pooling);
      expect(model.dims).toBeGreaterThan(0);
      expect(model.contextTokens).toBeGreaterThan(0);
      expect(model.ggufFileName.endsWith('.gguf')).toBe(true);
      expect(model.license.length).toBeGreaterThan(0);
      // Empty is a real answer for a model trained without instructions; undefined is not.
      expect(typeof model.queryPrefix).toBe('string');
      expect(typeof model.documentPrefix).toBe('string');
      expect(typeof model.suffix).toBe('string');
    }
  });

  /** A branch URL cannot be what a recorded digest vouches for, so the revision hash is required. */
  test('a download is pinned to a revision hash and a sha256, or is null on both', () => {
    for (const modelId of EMBEDDING_MODEL_IDS) {
      const model = EMBEDDING_MODELS[modelId];
      if (model.downloadUrl === null || model.sha256 === null) {
        expect({ modelId, downloadUrl: model.downloadUrl, sha256: model.sha256 }).toEqual({ modelId, downloadUrl: null, sha256: null });
        continue;
      }
      expect(model.downloadUrl).toMatch(HUGGING_FACE_PINNED_URL);
      expect(model.sha256).toMatch(SHA256_HEX);
      expect(model.downloadUrl.endsWith(`/${model.ggufFileName}`)).toBe(true);
    }
  });

  test('a model is looked up by id without finding Object.prototype', () => {
    expect(embeddingModelById('bge-m3')?.id).toBe('bge-m3');
    expect(embeddingModelById('constructor')).toBeNull();
    expect(embeddingModelById('no-such-model')).toBeNull();
  });

  test('the record path is per model, so two corpora never evict each other', () => {
    expect(serverRecordPathFor('bge-m3', '/tmp/private')).toBe(join('/tmp/private', 'embedding-servers', 'bge-m3.json'));
    expect(serverRecordPathFor('qwen3-embedding-0.6b', '/tmp/private')).not.toBe(serverRecordPathFor('bge-m3', '/tmp/private'));
  });
});

/** Records every embedding request, so assertions are about what vkb asked for. */
interface FakeEmbeddingServerBehaviour {
  failBatchesOfSize:     number | null;
  failedOnce:            boolean;
  modelPath:             string;
  rejectTextsLongerThan: number | null;
  charactersPerToken:    number;
}

interface FakeEmbeddingServer {
  port:             number;
  requestedBatches: string[][];
  behaviour:        FakeEmbeddingServerBehaviour;
  stop:             () => Promise<void>;
}

function startFakeEmbeddingServer(dims: number, modelPath: string): FakeEmbeddingServer {
  const requestedBatches: string[][] = [];
  const behaviour: FakeEmbeddingServerBehaviour = {
    failBatchesOfSize: null, failedOnce: false, modelPath, rejectTextsLongerThan: null, charactersPerToken: 4,
  };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port:     0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === '/health') return new Response('{"status":"ok"}', { status: 200 });
      if (pathname === '/props') return Response.json({ model_path: behaviour.modelPath });
      if (pathname === '/tokenize') {
        const body = (await request.json()) as { content: string };
        const tokenCount = Math.ceil(body.content.length / behaviour.charactersPerToken);
        return Response.json({ tokens: Array.from({ length: tokenCount }, (_unused, index) => index) });
      }
      if (pathname === '/v1/embeddings') {
        const body = (await request.json()) as { input: string[] };
        requestedBatches.push(body.input);
        if (behaviour.failBatchesOfSize !== null && body.input.length === behaviour.failBatchesOfSize && !behaviour.failedOnce) {
          behaviour.failedOnce = true;
          return new Response('too big', { status: 500 });
        }
        if (behaviour.rejectTextsLongerThan !== null && body.input.some((input) => input.length > behaviour.rejectTextsLongerThan!))
          return new Response('too long', { status: 500 });
        return Response.json({
          // Deliberately not unit length: normalisation is this module's job.
          data: body.input.map((input, index) => ({ index, embedding: Array.from({ length: dims }, () => input.length + 1) })),
        });
      }
      return new Response('not found', { status: 404 });
    },
  });
  return {
    port: server.port!, requestedBatches, behaviour, stop: () => server.stop(true)
  };
}

function euclideanLength(vector: Float32Array): number {
  let sumOfSquares = 0;
  for (const component of vector) sumOfSquares += component * component;
  return Math.sqrt(sumOfSquares);
}

describe('the embedder against a server', () => {
  const model: EmbeddingModel = { ...EMBEDDING_MODELS['bge-m3'], dims: 4 };
  const withServer = async (run: (server: FakeEmbeddingServer) => Promise<void>): Promise<void> => {
    const server = startFakeEmbeddingServer(model.dims, '/models/bge-m3-q8_0.gguf');
    try {
      await run(server);
    } finally {
      await server.stop();
    }
  };

  test('the model\'s document affixes are applied, and embedQueries applies the query ones instead', async () => {
    const affixed: EmbeddingModel = {
      ...model, documentPrefix: 'passage: ', queryPrefix: 'query: ', suffix: '<end>'
    };
    await withServer(async (server) => {
      const embed = embedderAgainstServer(server.port, affixed);
      await embed(['een klantreis']);
      await embedQueries(embed, affixed, ['wat is een klantreis']);
      expect(server.requestedBatches).toEqual([['passage: een klantreis<end>'], ['query: wat is een klantreis<end>']]);
    });
  });

  test('queryAffixesOf is what embedQueries sends', () => {
    expect(queryAffixesOf(EMBEDDING_MODELS['qwen3-embedding-0.6b'])).toEqual({
      prefix: EMBEDDING_MODELS['qwen3-embedding-0.6b'].queryPrefix,
      // No suffix: the pinned GGUF has the server append `<|endoftext|>` itself.
      suffix: '',
    });
  });

  test('vectors come back L2-normalised, in the order they were asked for', async () => {
    await withServer(async (server) => {
      const vectors = await embedderAgainstServer(server.port, model)(['a', 'bbbb', 'cc']);
      expect(vectors).toHaveLength(3);
      for (const vector of vectors) {
        expect(vector).toBeInstanceOf(Float32Array);
        expect(vector.length).toBe(model.dims);
        expect(euclideanLength(vector)).toBeCloseTo(1, 5);
      }
      expect(vectors[0]![0]).toBeCloseTo(0.5, 5);
    });
  });

  test('a request is split once its texts pass the character cap, and a single huge text goes alone', async () => {
    await withServer(async (server) => {
      const wide = 'x'.repeat(10_000);
      await embedderAgainstServer(server.port, model)([wide, wide, wide, 'short']);
      expect(server.requestedBatches.map((batch) => batch.length)).toEqual([2, 2]);
    });
  });

  test('progress is reported as each batch is answered, counting texts, and ends at the total', async () => {
    await withServer(async (server) => {
      const wide = 'x'.repeat(10_000);
      const progressReports: [number, number][] = [];
      await embedderAgainstServer(server.port, model)([wide, wide, wide, 'short'], undefined, (embeddedCount, totalCount) => {
        progressReports.push([embeddedCount, totalCount]);
      });
      expect(server.requestedBatches.map((batch) => batch.length)).toEqual([2, 2]);
      expect(progressReports).toEqual([[2, 4], [4, 4]]);
    });
  });

  test('a failing batch is halved', async () => {
    await withServer(async (server) => {
      server.behaviour.failBatchesOfSize = 4;
      const vectors = await embedderAgainstServer(server.port, model)(['a', 'b', 'c', 'd']);
      expect(vectors).toHaveLength(4);
      expect(server.requestedBatches.map((batch) => batch.length)).toEqual([4, 2, 2]);
    });
  });

  /** Halving has to reach the single text, because that is where the shortening happens. */
  test('one over-long text in a batch is isolated by halving and shortened, and the rest embed once', async () => {
    await withServer(async (server) => {
      server.behaviour.rejectTextsLongerThan = 400;
      let truncatedTextCount = 0;
      const embed = embedderAgainstServer(server.port, model, () => {
        truncatedTextCount++;
      });
      const shortTexts = Array.from({ length: 7 }, (_unused, index) => `short ${index}`);
      const vectors = await embed([...shortTexts, 'n'.repeat(1_000)]);
      expect(vectors).toHaveLength(8);
      // 8 refused → 4 taken, 4 refused → 2 taken, 2 refused → 1 taken, 1 refused → 500 refused → 250 taken.
      expect(server.requestedBatches.map((batch) => batch.length)).toEqual([8, 4, 4, 2, 2, 1, 1, 1, 1]);
      expect(server.requestedBatches.at(-1)![0]!.length).toBe(250);
      const takenBatches = server.requestedBatches.filter((batch) => batch.every((text) => text.length <= 400));
      expect(takenBatches.flat().filter((text) => text.startsWith('short ')).sort()).toEqual(shortTexts.sort());
      expect(truncatedTextCount).toBe(1);
    });
  });

  test('a text over the model\'s context is truncated, and each truncation is counted', async () => {
    const shortContext: EmbeddingModel = { ...model, contextTokens: 10 }; // 30 characters
    await withServer(async (server) => {
      let truncatedTextCount = 0;
      const embed = embedderAgainstServer(server.port, shortContext, () => {
        truncatedTextCount++;
      });
      await embed(['y'.repeat(100), 'fits', 'z'.repeat(31)]);
      expect(truncatedTextCount).toBe(2);
      expect(server.requestedBatches[0]).toEqual(['y'.repeat(30), 'fits', 'z'.repeat(30)]);
    });
  });

  /** The character cap assumes three characters per token, so a text can fit it and still overflow the context. */
  test('a single text the server refuses is shortened until it is taken, and counted once', async () => {
    await withServer(async (server) => {
      server.behaviour.rejectTextsLongerThan = 400;
      let truncatedTextCount = 0;
      const embed = embedderAgainstServer(server.port, model, () => {
        truncatedTextCount++;
      });
      const vectors = await embed(['n'.repeat(1_000)]);
      expect(vectors).toHaveLength(1);
      // This fake's `/tokenize` says the text fits the context, so the length is walked down by halving.
      expect(server.requestedBatches.map((batch) => batch[0]!.length)).toEqual([1_000, 500, 250]);
      expect(truncatedTextCount).toBe(1);
    });
  });

  test('the shortening is sized by the token count the server reports, not by halving', async () => {
    const shortContext: EmbeddingModel = { ...model, contextTokens: 200 };
    await withServer(async (server) => {
      server.behaviour.charactersPerToken = 1;
      server.behaviour.rejectTextsLongerThan = 190;
      const vectors = await embedderAgainstServer(server.port, shortContext)(['q'.repeat(600)]);
      expect(vectors).toHaveLength(1);
      // 180 tokens of body budget over 600 measured tokens, times the safety fraction: 171 characters.
      expect(server.requestedBatches.map((batch) => batch[0]!.length)).toEqual([600, 171]);
    });
  });

  test('a text still refused at the floor throws what the server said, rather than shrinking forever', async () => {
    await withServer(async (server) => {
      server.behaviour.rejectTextsLongerThan = 10;
      await expect(embedderAgainstServer(server.port, model)(['n'.repeat(1_000)])).rejects.toThrow(EmbeddingError);
      // Below the 256-character floor a refusal is no longer about length.
      expect(server.requestedBatches.map((batch) => batch[0]!.length)).toEqual([1_000, 500, 250]);
    });
  });

  test('embedding nothing contacts no server', async () => {
    await withServer(async (server) => {
      expect(await embedderAgainstServer(server.port, model)([])).toEqual([]);
      expect(server.requestedBatches).toEqual([]);
    });
  });
});

/**
 * A signal runs no `finally`, so the child needs its own handlers to die with the process. Run
 * against a long-running stand-in child supplied through `spawnServerProcess`.
 */
describe('the child\'s lifetime', () => {
  const model: EmbeddingModel = { ...EMBEDDING_MODELS['bge-m3'], dims: 4 };

  interface StandInServer {
    child?:    Bun.Subprocess;
    stopHttp?: () => Promise<void>;
  }

  const standInSpawn =
    (started: StandInServer, answersHealth: boolean) =>
      (port: number): EmbeddingServerProcess => {
        if (answersHealth) {
          const httpServer = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('{"status":"ok"}', { status: 200 }) });
          started.stopHttp = () => httpServer.stop(true);
        }
        const child = Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 120000)'], { stdout: 'pipe', stderr: 'pipe' });
        started.child = child;
        return child;
      };

  const cleanUp = async (started: StandInServer): Promise<void> => {
    started.child?.kill('SIGKILL');
    await started.stopHttp?.();
  };

  const processListenerCounts = (): Record<string, number> => ({
    SIGINT:  process.listenerCount('SIGINT'),
    SIGTERM: process.listenerCount('SIGTERM'),
    exit:    process.listenerCount('exit'),
  });

  test('a completed run kills its child and takes its handlers back off process', async () => {
    const started: StandInServer = {};
    const listenersBefore = processListenerCounts();
    try {
      const { value } = await withEmbeddingServer(model, async (_embed, server) => server.pid, { spawnServerProcess: standInSpawn(started, true) });
      expect(value).toBe(started.child!.pid);
      await started.child!.exited;
      expect(started.child!.killed).toBe(true);
      expect(processListenerCounts()).toEqual(listenersBefore);
    } finally {
      await cleanUp(started);
    }
  });

  test('a run that never becomes ready kills its child and takes its handlers back off too', async () => {
    const started: StandInServer = {};
    const listenersBefore = processListenerCounts();
    try {
      await expect(
        withEmbeddingServer(model, async () => 'never reached', { spawnServerProcess: standInSpawn(started, false), readinessTimeoutMilliseconds: 200 }),
      ).rejects.toThrow(EmbeddingError);
      await started.child!.exited;
      expect(started.child!.killed).toBe(true);
      expect(processListenerCounts()).toEqual(listenersBefore);
    } finally {
      await cleanUp(started);
    }
  });

  /** A caller that registered its own handler first (`vkb open`) keeps the exit; the child still dies. */
  test('a signal kills the child without exiting when another handler has claimed it', async () => {
    const started: StandInServer = {};
    const callersOwnHandler = (): void => {};
    process.on('SIGINT', callersOwnHandler);
    const listenersBefore = processListenerCounts();
    try {
      await withEmbeddingServer(
        model,
        async () => {
          process.emit('SIGINT', 'SIGINT');
          await started.child!.exited;
        },
        { spawnServerProcess: standInSpawn(started, true) },
      );
      expect(started.child!.killed).toBe(true);
      expect(processListenerCounts()).toEqual(listenersBefore);
    } finally {
      process.off('SIGINT', callersOwnHandler);
      await cleanUp(started);
    }
  });
});

/** Reusable only on four pieces of positive evidence; a reader never writes, not even a deletion. */
describe('readRunningServer', () => {
  const model = EMBEDDING_MODELS['bge-m3'];
  const temporaryDirectories: string[] = [];

  const scratchPrivateRoot = async (): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-embedding-'));
    temporaryDirectories.push(root);
    return root;
  };

  afterAll(async () => {
    for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
  });

  const exitedProcessId = async (): Promise<number> => {
    const shortLived = Bun.spawn([process.execPath, '--version'], { stdout: 'ignore', stderr: 'ignore' });
    await shortLived.exited;
    return shortLived.pid;
  };

  test('a record whose pid is alive, health is 200 and props names the same GGUF is reused', async () => {
    const privateRoot = await scratchPrivateRoot();
    const modelsDirectory = join(privateRoot, 'models');
    const server = startFakeEmbeddingServer(model.dims, modelFilePathFor(model, modelsDirectory));
    try {
      await writeServerRecord(
        model.id,
        {
          pid: process.pid, port: server.port, ggufPath: modelFilePathFor(model, modelsDirectory), startedAt: new Date().toISOString()
        },
        privateRoot,
      );
      expect(await readRunningServer(model, { privateRoot, modelsDirectory })).toEqual({ port: server.port });
    } finally {
      await server.stop();
    }
  });

  test('no record at all is no server', async () => {
    const privateRoot = await scratchPrivateRoot();
    expect(await readRunningServer(model, { privateRoot, modelsDirectory: join(privateRoot, 'models') })).toBeNull();
  });

  test('a record whose process has exited is ignored — and is still there afterwards', async () => {
    const privateRoot = await scratchPrivateRoot();
    const modelsDirectory = join(privateRoot, 'models');
    const server = startFakeEmbeddingServer(model.dims, modelFilePathFor(model, modelsDirectory));
    try {
      await writeServerRecord(
        model.id,
        {
          pid: await exitedProcessId(), port: server.port, ggufPath: modelFilePathFor(model, modelsDirectory), startedAt: ''
        },
        privateRoot,
      );
      expect(await readRunningServer(model, { privateRoot, modelsDirectory })).toBeNull();
      expect(await Bun.file(serverRecordPathFor(model.id, privateRoot)).exists()).toBe(true);
    } finally {
      await server.stop();
    }
  });

  test('a live server with a different GGUF loaded is not this model\'s server', async () => {
    const privateRoot = await scratchPrivateRoot();
    const modelsDirectory = join(privateRoot, 'models');
    const server = startFakeEmbeddingServer(model.dims, join(modelsDirectory, 'some-other-model.gguf'));
    try {
      await writeServerRecord(
        model.id,
        {
          pid: process.pid, port: server.port, ggufPath: modelFilePathFor(model, modelsDirectory), startedAt: ''
        },
        privateRoot,
      );
      expect(await readRunningServer(model, { privateRoot, modelsDirectory })).toBeNull();
    } finally {
      await server.stop();
    }
  });

  test('a record pointing at a port nobody is listening on is ignored', async () => {
    const privateRoot = await scratchPrivateRoot();
    const modelsDirectory = join(privateRoot, 'models');
    const server = startFakeEmbeddingServer(model.dims, modelFilePathFor(model, modelsDirectory));
    const { port } = server;
    await server.stop();
    await writeServerRecord(model.id, {
      pid: process.pid, port, ggufPath: '', startedAt: ''
    }, privateRoot);
    expect(await readRunningServer(model, { privateRoot, modelsDirectory })).toBeNull();
  });

  test('a record that is not the shape this module writes is ignored rather than trusted', async () => {
    const privateRoot = await scratchPrivateRoot();
    const modelsDirectory = join(privateRoot, 'models');
    await writeServerRecord(model.id, {
      pid: process.pid, port: 1, ggufPath: '', startedAt: ''
    }, privateRoot);
    await writeFile(serverRecordPathFor(model.id, privateRoot), '{"port": "not a number"}');
    expect(await readRunningServer(model, { privateRoot, modelsDirectory })).toBeNull();
  });
});

/**
 * The model's slot, under the glossary lock's rules: an empty file is alive, `EPERM` is alive, a dead
 * owner is taken over after a re-read, and a release verifies ownership before it unlinks.
 */
describe('claimServerSlot, publishServerRecord and removeServerRecord', () => {
  const model = EMBEDDING_MODELS['bge-m3'];
  const temporaryDirectories: string[] = [];
  const standIns: Bun.Subprocess[] = [];

  afterAll(async () => {
    for (const standIn of standIns) standIn.kill('SIGKILL');
    for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
  });

  const scratchSlot = async (): Promise<{ privateRoot: string; modelsDirectory: string; recordPath: string }> => {
    const privateRoot = await mkdtemp(join(tmpdir(), 'vkb-embedding-slot-'));
    temporaryDirectories.push(privateRoot);
    return { privateRoot, modelsDirectory: join(privateRoot, 'models'), recordPath: serverRecordPathFor(model.id, privateRoot) };
  };

  const writeSlotFile = async (recordPath: string, contents: string): Promise<void> => {
    await mkdir(dirname(recordPath), { recursive: true });
    await writeFile(recordPath, contents);
  };

  const readTextOrNull = async (filePath: string): Promise<string | null> => {
    try {
      return await readFile(filePath, 'utf8');
    } catch {
      return null;
    }
  };

  /** Alive and not this test runner — an owner nothing here may evict. */
  const aliveOtherProcessId = (): number => {
    const standIn = Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 120000)'], { stdout: 'ignore', stderr: 'ignore' });
    standIns.push(standIn);
    return standIn.pid;
  };

  const exitedProcessId = async (): Promise<number> => {
    const shortLived = Bun.spawn([process.execPath, '--version'], { stdout: 'ignore', stderr: 'ignore' });
    await shortLived.exited;
    return shortLived.pid;
  };

  const startingClaimText = (ownerPid: number, claimedAt: string): string =>
    `${JSON.stringify({
      state: 'starting', ownerPid, heldBy: 'vkb embed serve', claimedAt
    }, null, 2)}\n`;

  test('a free slot is claimed with a starting claim naming this process — which no reader reuses', async () => {
    const slot = await scratchSlot();
    expect(await claimServerSlot(model, 'vkb embed serve', slot)).toEqual({ claimed: true });
    expect(JSON.parse((await readTextOrNull(slot.recordPath)) ?? 'null')).toMatchObject({ state: 'starting', ownerPid: process.pid, heldBy: 'vkb embed serve' });
    expect(await readRunningServer(model, slot), 'a claim has no port, so nothing reuses it').toBeNull();
  });

  test('two claims at once: exactly one wins, and the other is told a start is under way', async () => {
    const slot = await scratchSlot();
    const outcomes = await Promise.all([claimServerSlot(model, 'vkb embed serve', slot), claimServerSlot(model, 'vkb open', slot)]);
    expect(outcomes.filter((outcome) => outcome.claimed)).toHaveLength(1);
    expect(outcomes.find((outcome) => !outcome.claimed)).toMatchObject({ claimed: false, slot: { state: 'starting', ownerPid: process.pid } });
  });

  test('a claim appears whole: before it is published the slot path does not exist, and no temporary is left', async () => {
    const slot = await scratchSlot();
    const observed: { slotExistedBetweenTheSteps: boolean | null } = { slotExistedBetweenTheSteps: null };
    const outcome = await claimServerSlot(model, 'vkb embed serve', {
      ...slot,
      onClaimStep: (step) => {
        if (step === 'claim-written') observed.slotExistedBetweenTheSteps = existsSync(slot.recordPath);
      },
    });
    expect(outcome).toEqual({ claimed: true });
    expect(observed.slotExistedBetweenTheSteps, 'written elsewhere first, never created empty at the slot').toBe(false);
    expect(JSON.parse((await readTextOrNull(slot.recordPath)) ?? 'null')).toMatchObject({ state: 'starting', ownerPid: process.pid });
    expect(await readdir(dirname(slot.recordPath))).toEqual([`${model.id}.json`]);
  });

  test('two different models are two slots, each claimed on its own', async () => {
    const slot = await scratchSlot();
    expect(await claimServerSlot(model, 'vkb embed serve', slot)).toEqual({ claimed: true });
    expect(await claimServerSlot(EMBEDDING_MODELS['qwen3-embedding-0.6b'], 'vkb embed serve', slot)).toEqual({ claimed: true });
    expect(await readTextOrNull(serverRecordPathFor('qwen3-embedding-0.6b', slot.privateRoot))).not.toBeNull();
  });

  test('a live starting claim is not taken over', async () => {
    const slot = await scratchSlot();
    const owner = aliveOtherProcessId();
    const claimText = startingClaimText(owner, new Date().toISOString());
    await writeSlotFile(slot.recordPath, claimText);
    expect(await claimServerSlot(model, 'vkb open', slot)).toEqual({ claimed: false, slot: { state: 'starting', ownerPid: owner, heldBy: 'vkb embed serve' } });
    expect(await readTextOrNull(slot.recordPath)).toBe(claimText);
  });

  test('an empty file is a claim being written, and is alive while it is young', async () => {
    const slot = await scratchSlot();
    await writeSlotFile(slot.recordPath, '');
    expect(await claimServerSlot(model, 'vkb open', slot)).toEqual({ claimed: false, slot: { state: 'starting', ownerPid: null, heldBy: null } });
    expect(await readTextOrNull(slot.recordPath)).toBe('');
  });

  test('an empty file older than any load is abandoned, and is taken over', async () => {
    const slot = await scratchSlot();
    await writeSlotFile(slot.recordPath, '');
    const longAgo = new Date(Date.now() - 60 * 60_000);
    await utimes(slot.recordPath, longAgo, longAgo);
    expect(await claimServerSlot(model, 'vkb open', slot)).toEqual({ claimed: true });
  });

  test('a starting claim whose owner has exited is taken over', async () => {
    const slot = await scratchSlot();
    await writeSlotFile(slot.recordPath, startingClaimText(await exitedProcessId(), new Date().toISOString()));
    expect(await claimServerSlot(model, 'vkb open', slot)).toEqual({ claimed: true });
    expect(JSON.parse((await readTextOrNull(slot.recordPath)) ?? 'null')).toMatchObject({ ownerPid: process.pid, heldBy: 'vkb open' });
  });

  test('a starting claim older than any load is taken over even while its pid is alive — a reused pid is not a holder', async () => {
    const slot = await scratchSlot();
    await writeSlotFile(slot.recordPath, startingClaimText(aliveOtherProcessId(), new Date(0).toISOString()));
    expect(await claimServerSlot(model, 'vkb open', slot)).toEqual({ claimed: true });
  });

  test('a published record whose owner and server have both gone is taken over', async () => {
    const slot = await scratchSlot();
    const deadProcessId = await exitedProcessId();
    await writeSlotFile(slot.recordPath, JSON.stringify({
      pid: deadProcessId, port: 1, ggufPath: '', startedAt: '', ownerPid: deadProcessId, heldBy: 'vkb embed serve'
    }));
    expect(await claimServerSlot(model, 'vkb open', slot)).toEqual({ claimed: true });
  });

  test('a record from before owners were recorded is taken over once its server has gone', async () => {
    const slot = await scratchSlot();
    await writeSlotFile(slot.recordPath, JSON.stringify({
      pid: await exitedProcessId(), port: 1, ggufPath: '', startedAt: ''
    }));
    expect(await claimServerSlot(model, 'vkb open', slot)).toEqual({ claimed: true });
  });

  test('a published record whose server answers is served, not taken, and says who holds it', async () => {
    const slot = await scratchSlot();
    const server = startFakeEmbeddingServer(model.dims, modelFilePathFor(model, slot.modelsDirectory));
    const owner = aliveOtherProcessId();
    try {
      const recordText = JSON.stringify({
        pid: owner, port: server.port, ggufPath: modelFilePathFor(model, slot.modelsDirectory), startedAt: '', ownerPid: owner, heldBy: 'vkb open'
      });
      await writeSlotFile(slot.recordPath, recordText);
      expect(await claimServerSlot(model, 'vkb embed serve', slot)).toMatchObject({ claimed: false, slot: { state: 'serving', record: { ownerPid: owner, heldBy: 'vkb open' } } });
      expect(await readTextOrNull(slot.recordPath)).toBe(recordText);
    } finally {
      await server.stop();
    }
  });

  test('a published record whose server has gone while its owner lives is the owner\'s, not a passer-by\'s', async () => {
    const slot = await scratchSlot();
    const owner = aliveOtherProcessId();
    const recordText = JSON.stringify({
      pid: await exitedProcessId(), port: 1, ggufPath: '', startedAt: '', ownerPid: owner, heldBy: 'vkb embed serve'
    });
    await writeSlotFile(slot.recordPath, recordText);
    expect(await claimServerSlot(model, 'vkb open', slot)).toEqual({ claimed: false, slot: { state: 'unresponsive', ownerPid: owner, heldBy: 'vkb embed serve' } });
    expect(await readTextOrNull(slot.recordPath)).toBe(recordText);
  });

  test('removeServerRecord removes only a file that names the owner', async () => {
    const slot = await scratchSlot();
    const othersClaim = startingClaimText(aliveOtherProcessId(), new Date().toISOString());
    await writeSlotFile(slot.recordPath, othersClaim);
    expect(removeServerRecord(model.id, process.pid, slot.privateRoot)).toBe(false);
    expect(await readTextOrNull(slot.recordPath)).toBe(othersClaim);

    const recordWithoutOwner = JSON.stringify({
      pid: 1, port: 1, ggufPath: '', startedAt: ''
    });
    await writeSlotFile(slot.recordPath, recordWithoutOwner);
    expect(removeServerRecord(model.id, process.pid, slot.privateRoot)).toBe(false);
    expect(await readTextOrNull(slot.recordPath)).toBe(recordWithoutOwner);

    await writeSlotFile(slot.recordPath, startingClaimText(process.pid, new Date().toISOString()));
    expect(removeServerRecord(model.id, process.pid, slot.privateRoot)).toBe(true);
    expect(await readTextOrNull(slot.recordPath)).toBeNull();
  });

  test('publishServerRecord replaces only a claim this process owns', async () => {
    const slot = await scratchSlot();
    expect(await claimServerSlot(model, 'vkb embed serve', slot)).toEqual({ claimed: true });
    const record = {
      pid: process.pid, port: 5555, ggufPath: '', startedAt: '', ownerPid: process.pid, heldBy: 'vkb embed serve'
    } as const;
    expect(await publishServerRecord(model.id, record, slot.privateRoot)).toBe(true);
    const published = JSON.parse((await readTextOrNull(slot.recordPath)) ?? 'null') as Record<string, unknown>;
    expect(published).toMatchObject({ port: 5555, ownerPid: process.pid });
    expect(published).not.toHaveProperty('state');

    const othersClaim = startingClaimText(aliveOtherProcessId(), new Date().toISOString());
    await writeSlotFile(slot.recordPath, othersClaim);
    expect(await publishServerRecord(model.id, record, slot.privateRoot)).toBe(false);
    expect(await readTextOrNull(slot.recordPath)).toBe(othersClaim);
  });
});

// The real thing

const REAL_SERVER_MODEL = EMBEDDING_MODELS['qwen3-embedding-0.6b'];
const missingRealServerRequirements = [
  findEmbeddingTool() === null ? 'llama-server is not installed (brew install llama.cpp)' : null,
  installedModelFileSize(REAL_SERVER_MODEL) === null
    ? `${REAL_SERVER_MODEL.ggufFileName} is not downloaded (vkb embed install ${REAL_SERVER_MODEL.id})`
    : null,
].filter((reason): reason is string => reason !== null);

const skipRealServerSuite = missingRealServerRequirements.length > 0 && !CONFIG.embeddingToolRequired;
if (missingRealServerRequirements.length)
  console.warn(`[Embedding.spec.ts] real-server suite ${skipRealServerSuite ? 'skipped' : 'REQUIRED but unavailable'}: ${missingRealServerRequirements.join('; ')}`);

const REAL_SERVER_TIMEOUT_MILLISECONDS = 180_000;

describe.skipIf(skipRealServerSuite)('a real llama.cpp server', () => {
  test('the binary and the model this suite needs are both present', () => {
    expect(missingRealServerRequirements).toEqual([]);
  });

  test(
    'embeds two texts as unit vectors of the dimension the table states',
    async () => {
      const { value, truncatedTextCount } = await withEmbeddingServer(REAL_SERVER_MODEL, async (embed) =>
        embed(['Een klantreis beschrijft de stappen van een klant.', 'A customer journey describes the steps a customer takes.']));
      expect(value).toHaveLength(2);
      for (const vector of value) {
        expect(vector.length).toBe(REAL_SERVER_MODEL.dims);
        expect(euclideanLength(vector)).toBeCloseTo(1, 4);
      }
      expect(truncatedTextCount).toBe(0);
    },
    REAL_SERVER_TIMEOUT_MILLISECONDS,
  );
});
