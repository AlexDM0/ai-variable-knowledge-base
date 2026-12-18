/**
 * `holdEmbeddingModel` in process, against a stand-in child and a scratch private home, so no
 * `llama-server`, GGUF or `~/.vkb` is needed. The interrupt registers nothing on `process`.
 */
import { unlinkSync } from 'fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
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
import {
  EMBEDDING_MODELS,
  EmbeddingError,
  modelFilePathFor,
  serverRecordPathFor,
  type EmbeddingModel,
  type EmbeddingServerProcess
} from '../../lib/content/Embedding';
import { TOOL_ROOT }                                  from '../../lib/platform/ToolRoot';
import { holdEmbeddingModel, type TwoStageInterrupt } from './EmbeddingSession';

const model: EmbeddingModel = { ...EMBEDDING_MODELS['bge-m3'], dims: 4 };
const temporaryDirectories: string[] = [];
const standIns: Bun.Subprocess[] = [];

afterAll(async () => {
  for (const standIn of standIns) standIn.kill('SIGKILL');
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

const interruptThatNeverFires: TwoStageInterrupt = {
  stopRequested: new Promise<void>(() => {}),
  armPoliteStop: () => {},
  exitCode:      () => null,
};

async function scratchPrivateHome(): Promise<{ privateRoot: string; modelsDirectory: string; recordPath: string }> {
  const privateRoot = await mkdtemp(join(tmpdir(), 'vkb-embedding-session-'));
  temporaryDirectories.push(privateRoot);
  return { privateRoot, modelsDirectory: join(privateRoot, 'models'), recordPath: serverRecordPathFor(model.id, privateRoot) };
}

async function readTextOrNull(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

interface StandInChild {
  spawnCount:   number;
  child?:       Bun.Subprocess;
  httpStoppers: (() => Promise<void>)[];
}

function newStandIn(): StandInChild {
  return { spawnCount: 0, httpStoppers: [] };
}

async function stopStandIn(standIn: StandInChild): Promise<void> {
  for (const stopHttp of standIn.httpStoppers) await stopHttp();
}

/** A stand-in `llama-server`: a real long-running process, and — when asked — a `/health` on its port. */
function standInSpawn(standIn: StandInChild, answersHealth: boolean): (port: number) => EmbeddingServerProcess {
  return (port) => {
    standIn.spawnCount++;
    if (answersHealth) {
      const httpServer = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('{"status":"ok"}', { status: 200 }) });
      standIn.httpStoppers.push(() => httpServer.stop(true));
    }
    const child = Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 120000)'], { stdout: 'pipe', stderr: 'pipe' });
    standIns.push(child);
    standIn.child = child;
    return child;
  };
}

describe('holdEmbeddingModel', () => {
  test('a model that never answers is a load-failed outcome, not a throw, and its claim is released', async () => {
    const home = await scratchPrivateHome();
    const standIn = newStandIn();
    let whileHeldRan = false;
    const outcome = await holdEmbeddingModel({
      model,
      heldBy:    'vkb embed serve',
      interrupt: interruptThatNeverFires,
      whileHeld: async () => {
        whileHeldRan = true;
      },
      serverOptions: {
        privateRoot: home.privateRoot, modelsDirectory: home.modelsDirectory, spawnServerProcess: standInSpawn(standIn, false), readinessTimeoutMilliseconds: 200
      },
    });
    expect(outcome).toMatchObject({ outcome: 'load-failed', unavailable: { cause: 'load-failed', fallback: 'embedding-failed' } });
    expect(outcome.outcome === 'load-failed' ? outcome.unavailable.reason : '').toContain('did not start');
    expect(whileHeldRan).toBe(false);
    expect(standIn.spawnCount).toBe(1);
    expect(await readTextOrNull(home.recordPath), 'the claim made before the spawn is gone').toBeNull();
  });

  test('a held model publishes a record naming this process as owner, and releases it when whileHeld returns', async () => {
    const home = await scratchPrivateHome();
    const standIn = newStandIn();
    let recordWhileHeld: Record<string, unknown> | null = null;
    let publishedWhileHeld = false;
    try {
      const outcome = await holdEmbeddingModel({
        model,
        heldBy:    'vkb open',
        interrupt: interruptThatNeverFires,
        whileHeld: async (held) => {
          publishedWhileHeld = held.published;
          recordWhileHeld = JSON.parse((await readTextOrNull(home.recordPath)) ?? 'null') as Record<string, unknown> | null;
        },
        serverOptions: { privateRoot: home.privateRoot, modelsDirectory: home.modelsDirectory, spawnServerProcess: standInSpawn(standIn, true) },
      });
      expect(outcome).toEqual({ outcome: 'held' });
      expect(publishedWhileHeld).toBe(true);
      expect(recordWhileHeld).toMatchObject({
        pid: standIn.child!.pid, ownerPid: process.pid, heldBy: 'vkb open', ggufPath: modelFilePathFor(model, home.modelsDirectory)
      });
      expect(await readTextOrNull(home.recordPath), 'released on the way out').toBeNull();
    } finally {
      await stopStandIn(standIn);
    }
  });

  test('a child that dies on its own is reported, after its slot is already released', async () => {
    const home = await scratchPrivateHome();
    const standIn = newStandIn();
    let reported = '';
    let recordWhenReported: string | null = 'not read';
    try {
      await holdEmbeddingModel({
        model,
        heldBy:    'vkb embed serve',
        interrupt: interruptThatNeverFires,
        whileHeld: async (held) => {
          standIn.child!.kill('SIGKILL');
          reported = await held.childExited;
          recordWhenReported = await readTextOrNull(home.recordPath);
        },
        serverOptions: { privateRoot: home.privateRoot, modelsDirectory: home.modelsDirectory, spawnServerProcess: standInSpawn(standIn, true) },
      });
      expect(reported).toBe('llama-server was killed by SIGKILL');
      expect(recordWhenReported, 'no reader is left probing a dead child').toBeNull();
    } finally {
      await stopStandIn(standIn);
    }
  });

  test('an EmbeddingError after the model answered is the caller\'s, and the record is released all the same', async () => {
    const home = await scratchPrivateHome();
    const standIn = newStandIn();
    try {
      await expect(holdEmbeddingModel({
        model,
        heldBy:    'vkb embed serve',
        interrupt: interruptThatNeverFires,
        whileHeld: async () => {
          throw new EmbeddingError('Example: the server stopped answering mid-run');
        },
        serverOptions: { privateRoot: home.privateRoot, modelsDirectory: home.modelsDirectory, spawnServerProcess: standInSpawn(standIn, true) },
      })).rejects.toThrow('Example: the server stopped answering mid-run');
      expect(await readTextOrNull(home.recordPath)).toBeNull();
    } finally {
      await stopStandIn(standIn);
    }
  });

  test('a slot another live process is serving spawns nothing and writes nothing', async () => {
    const home = await scratchPrivateHome();
    const ggufPath = modelFilePathFor(model, home.modelsDirectory);
    const liveServer = Bun.serve({
      hostname: '127.0.0.1',
      port:     0,
      fetch:    (request) => (new URL(request.url).pathname === '/props'
        ? Response.json({ model_path: ggufPath })
        : new Response('{"status":"ok"}', { status: 200 })),
    });
    const owner = Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 120000)'], { stdout: 'ignore', stderr: 'ignore' });
    standIns.push(owner);
    const recordText = `${JSON.stringify({
      pid: owner.pid, port: liveServer.port, ggufPath, startedAt: '', ownerPid: owner.pid, heldBy: 'vkb embed serve'
    }, null, 2)}\n`;
    await mkdir(dirname(home.recordPath), { recursive: true });
    await writeFile(home.recordPath, recordText);
    const standIn = newStandIn();
    try {
      const outcome = await holdEmbeddingModel({
        model,
        heldBy:    'vkb open',
        interrupt: interruptThatNeverFires,
        whileHeld: async () => {
          throw new Error('whileHeld must not run for a slot another process holds');
        },
        serverOptions: { privateRoot: home.privateRoot, modelsDirectory: home.modelsDirectory, spawnServerProcess: standInSpawn(standIn, true) },
      });
      expect(outcome).toMatchObject({ outcome: 'held-elsewhere', slot: { state: 'serving', record: { ownerPid: owner.pid } } });
      expect(standIn.spawnCount).toBe(0);
      expect(await readTextOrNull(home.recordPath)).toBe(recordText);
    } finally {
      await liveServer.stop(true);
    }
  });
});

/** Simulates a claim taken over and deleted by a late release: the stand-in deletes it on spawn. */
describe('a publish that fails with nothing serving', () => {
  function spawnDeletingTheClaim(standIn: StandInChild, recordPath: string, deletions: number): (port: number) => EmbeddingServerProcess {
    const answeringSpawn = standInSpawn(standIn, true);
    return (port) => {
      if (standIn.spawnCount < deletions) unlinkSync(recordPath);
      return answeringSpawn(port);
    };
  }

  test('is retried from the claim, and held on the retry — never reported as served by somebody else', async () => {
    const home = await scratchPrivateHome();
    const standIn = newStandIn();
    const publishedOnEachHold: boolean[] = [];
    try {
      const outcome = await holdEmbeddingModel({
        model,
        heldBy:    'vkb embed serve',
        interrupt: interruptThatNeverFires,
        whileHeld: async (held) => {
          publishedOnEachHold.push(held.published);
        },
        serverOptions: { privateRoot: home.privateRoot, modelsDirectory: home.modelsDirectory, spawnServerProcess: spawnDeletingTheClaim(standIn, home.recordPath, 1) },
      });
      expect(outcome).toEqual({ outcome: 'held' });
      expect(standIn.spawnCount, 'the lost load is dropped and the model loaded again').toBe(2);
      expect(publishedOnEachHold, 'held once, on the retry, with its own record').toEqual([true]);
    } finally {
      await stopStandIn(standIn);
    }
  });

  test('lost twice, it answers lost-slot and holds nothing', async () => {
    const home = await scratchPrivateHome();
    const standIn = newStandIn();
    let whileHeldRan = false;
    try {
      const outcome = await holdEmbeddingModel({
        model,
        heldBy:    'vkb embed serve',
        interrupt: interruptThatNeverFires,
        whileHeld: async () => {
          whileHeldRan = true;
        },
        serverOptions: { privateRoot: home.privateRoot, modelsDirectory: home.modelsDirectory, spawnServerProcess: spawnDeletingTheClaim(standIn, home.recordPath, 2) },
      });
      expect(outcome).toMatchObject({ outcome: 'lost-slot' });
      expect(standIn.spawnCount).toBe(2);
      expect(whileHeldRan).toBe(false);
    } finally {
      await stopStandIn(standIn);
    }
  });
});

/**
 * The probe ends itself at each claim step; its `spawnServerProcess` throws, so exit 130 proves the
 * step was reached. The slot's directory must be empty afterwards.
 */
describe('a claim interrupted between its two steps leaves nothing behind', () => {
  for (const step of ['claim-written', 'claim-published'] as const) {
    test(`a process that ends at ${step} leaves no claim and no temporary`, async () => {
      const home = await scratchPrivateHome();
      const probePath = join(home.privateRoot, 'claim-probe.ts');
      await writeFile(probePath, [
        `import { holdEmbeddingModel } from ${JSON.stringify(join(TOOL_ROOT, 'cli', 'embed', 'EmbeddingSession.ts'))};`,
        `import { EMBEDDING_MODELS } from ${JSON.stringify(join(TOOL_ROOT, 'lib', 'content', 'Embedding.ts'))};`,
        'const [privateRoot, stopAtStep] = process.argv.slice(2);',
        'await holdEmbeddingModel({',
        '  model: EMBEDDING_MODELS["bge-m3"],',
        '  heldBy: "vkb embed serve",',
        '  interrupt: { stopRequested: new Promise(() => {}), armPoliteStop: () => {}, exitCode: () => null },',
        '  whileHeld: async () => {},',
        '  serverOptions: {',
        '    privateRoot,',
        '    modelsDirectory: `${privateRoot}/models`,',
        '    onClaimStep: (reached) => { if (reached === stopAtStep) process.exit(130); },',
        '    spawnServerProcess: () => { throw new Error("the probe must end before anything is spawned"); },',
        '  },',
        '});',
        '',
      ].join('\n'));
      const probe = Bun.spawn(['bun', 'run', probePath, home.privateRoot, step], { cwd: home.privateRoot, stdout: 'pipe', stderr: 'pipe' });
      const [standardError, exitCode] = await Promise.all([new Response(probe.stderr).text(), probe.exited]);
      expect(exitCode, standardError).toBe(130);
      expect(await readdir(join(home.privateRoot, 'embedding-servers'))).toEqual([]);
    }, 30_000);
  }
});
