/**
 * `vkb embed serve` through the real binary. Stand-in `llama-server` tools go first on `PATH` (one
 * never answers `/health`, holding the load window open); each appends its pid to a marker file.
 * Corpora sharing one `VKB_HOME` share its slots — the slot belongs to the model, not the corpus.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from 'fs/promises';
import { tmpdir }          from 'os';
import { dirname, join }   from 'path';
import type { Subprocess } from 'bun';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import { EMBEDDING_MODELS, embeddingModelById } from '../../lib/content/Embedding';
import { VKB_ENTRY_POINT, runVkb }              from '../../lib/tooling/dev/CliProcess';

const temporaryDirectories: string[] = [];
const runningProcesses: Subprocess[] = [];

afterAll(async () => {
  for (const spawned of runningProcesses) spawned.kill('SIGKILL');
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

/** A stand-in `llama-server` and the file it appends its pid to on every start. */
interface FakeModelServerTool {
  directory:       string;
  spawnMarkerFile: string;
}

async function createFakeModelServerTool(kind: 'answers' | 'never-answers'): Promise<FakeModelServerTool> {
  const directory = await temporaryDirectory('vkb-embed-serve-tool-');
  const spawnMarkerFile = join(directory, 'spawned-process-ids');
  const toolPath = join(directory, 'llama-server');
  if (kind === 'never-answers') {
    // `exec`, so the pid written is the pid `withEmbeddingServer` holds and kills.
    await writeFile(toolPath, ['#!/bin/sh', `echo $$ >> ${JSON.stringify(spawnMarkerFile)}`, 'exec sleep 120', ''].join('\n'));
  } else {
    const scriptPath = join(directory, 'answering-model-server.ts');
    await writeFile(scriptPath, [
      'import { appendFileSync } from \'fs\';',
      'const argumentList = process.argv.slice(2);',
      'const port = Number(argumentList[argumentList.indexOf(\'--port\') + 1]);',
      'const modelPath = argumentList[argumentList.indexOf(\'-m\') + 1] ?? \'\';',
      `appendFileSync(${JSON.stringify(spawnMarkerFile)}, \`\${process.pid}\\n\`);`,
      'Bun.serve({',
      '  hostname: \'127.0.0.1\',',
      '  port,',
      '  fetch(request) {',
      '    const { pathname } = new URL(request.url);',
      '    if (pathname === \'/health\') return new Response(\'{"status":"ok"}\', { status: 200 });',
      '    if (pathname === \'/props\') return Response.json({ model_path: modelPath });',
      '    return new Response(\'not found\', { status: 404 });',
      '  },',
      '});',
      '',
    ].join('\n'));
    await writeFile(toolPath, ['#!/bin/sh', `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"`, ''].join('\n'));
  }
  await chmod(toolPath, 0o755);
  return { directory, spawnMarkerFile };
}

interface ServeCorpus {
  privateHome: string;
  environment: Record<string, string>;
}

async function createServeCorpus(options: {
  embeddingModel: string;
  privateHome?:   string;
  withModelFile?: boolean;
  tool?:          FakeModelServerTool;
}): Promise<ServeCorpus> {
  const workingDirectory = await temporaryDirectory('vkb-embed-serve-');
  const privateHome = options.privateHome ?? await temporaryDirectory('vkb-embed-serve-home-');
  await mkdir(join(workingDirectory, '.vkb'), { recursive: true });
  await writeFile(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Embed Serve Corpus', content_language: 'en', embedding_model: options.embeddingModel }),
  );
  const model = embeddingModelById(options.embeddingModel);
  if (options.withModelFile && model) {
    await mkdir(join(privateHome, 'models'), { recursive: true });
    await writeFile(join(privateHome, 'models', model.ggufFileName), '');
  }
  return {
    privateHome,
    environment: {
      VKB_WORK_ROOT: workingDirectory,
      VKB_HOME:      privateHome,
      ...(options.tool ? { PATH: `${options.tool.directory}:${Bun.env['PATH'] ?? ''}` } : {}),
    },
  };
}

function startServe(corpus: ServeCorpus): Subprocess<'ignore', 'pipe', 'pipe'> {
  const spawned = Bun.spawn(['bun', VKB_ENTRY_POINT, 'embed', 'serve'], {
    env: { ...Bun.env, ...corpus.environment }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'
  }) as Subprocess<'ignore', 'pipe', 'pipe'>;
  runningProcesses.push(spawned);
  return spawned;
}

/** A process that is alive and is not this test runner — an owner nothing here may evict. */
function startStandInOwner(): Subprocess {
  const standIn = Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 120000)'], { stdout: 'ignore', stderr: 'ignore' });
  runningProcesses.push(standIn);
  return standIn;
}

/** A pid that certainly is not running: one this process started and waited for. */
async function exitedProcessId(): Promise<number> {
  const shortLived = Bun.spawn([process.execPath, '--version'], { stdout: 'ignore', stderr: 'ignore' });
  await shortLived.exited;
  return shortLived.pid;
}

function recordPathFor(corpus: ServeCorpus, modelId: string): string {
  return join(corpus.privateHome, 'embedding-servers', `${modelId}.json`);
}

async function readTextOrNull(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function readJsonOrNull(filePath: string): Promise<Record<string, unknown> | null> {
  const text = await readTextOrNull(filePath);
  return text === null ? null : JSON.parse(text) as Record<string, unknown>;
}

async function writeSlotFile(filePath: string, contents: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, contents);
}

async function spawnedProcessIds(tool: FakeModelServerTool): Promise<number[]> {
  const text = await readTextOrNull(tool.spawnMarkerFile);
  return (text ?? '').split('\n').filter(Boolean).map(Number);
}

function processExists(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function waitUntil(condition: () => boolean | Promise<boolean>, whatShouldHappen: string, timeoutMilliseconds = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMilliseconds;
  while (!(await condition())) {
    if (Date.now() >= deadline) throw new Error(`Waited ${timeoutMilliseconds}ms for ${whatShouldHappen}.`);
    await Bun.sleep(50);
  }
}

async function readOutputUntil(stream: ReadableStream<Uint8Array>, marker: string): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`\`vkb embed serve\` exited before printing ${JSON.stringify(marker)}. Output so far:\n${buffered}`);
    buffered += decoder.decode(value, { stream: true });
    if (buffered.includes(marker)) {
      reader.releaseLock();
      return buffered;
    }
  }
}

/** A stream once read through a reader cannot be handed to a `Response`, so drain it here. */
async function readRemainingOutput(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let collected = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return collected + decoder.decode();
    collected += decoder.decode(value, { stream: true });
  }
}

/** The `/health` and `/props` a live model server answers, for a record this test writes itself. */
function startLiveModelServer(ggufPath: string): { port: number; stop: () => void } {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port:     0,
    fetch:    (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === '/health') return new Response('{"status":"ok"}', { status: 200 });
      if (pathname === '/props') return Response.json({ model_path: ggufPath });
      return new Response('not found', { status: 404 });
    },
  });
  return {
    port: server.port!,
    stop: () => {
      void server.stop(true);
    },
  };
}

const BGE_GGUF_FILE_NAME = EMBEDDING_MODELS['bge-m3'].ggufFileName;

describe('vkb embed serve decides what there is to serve before it holds anything', () => {
  test('outside a working directory it refuses with the usual message: the model is a corpus decision', async () => {
    const directory = await temporaryDirectory('vkb-embed-serve-nocorpus-');
    const result = await runVkb(['embed', 'serve'], { workingDirectory: directory, environment: { VKB_HOME: directory } });
    expect(result.exitCode).toBe(1);
    expect(result.standardError).toContain('No vkb working directory found');
  });

  test('with embedding_model: none it prints one line and exits 0 — nothing was asked for', async () => {
    const corpus = await createServeCorpus({ embeddingModel: 'none' });
    const result = await runVkb(['embed', 'serve'], { environment: corpus.environment });
    expect(result.exitCode).toBe(0);
    expect(result.standardOutput.trim().split('\n')).toHaveLength(1);
    expect(result.standardOutput).toContain('embedding_model: none');
    expect(result.standardOutput).toContain('`vkb search` answers lexically');
    expect(result.standardError).toBe('');
    expect(await readTextOrNull(recordPathFor(corpus, 'bge-m3'))).toBeNull();
  });

  test('a configured model that is not downloaded is one line naming the fix, exit 1, and nothing spawned', async () => {
    const tool = await createFakeModelServerTool('never-answers');
    const corpus = await createServeCorpus({ embeddingModel: 'bge-m3', withModelFile: false, tool });
    const result = await runVkb(['embed', 'serve'], { environment: corpus.environment });
    expect(result.exitCode).toBe(1);
    expect(result.standardError.trim().split('\n')).toHaveLength(1);
    expect(result.standardError).toContain('`vkb embed install`');
    expect(await spawnedProcessIds(tool)).toEqual([]);
    expect(await readTextOrNull(recordPathFor(corpus, 'bge-m3'))).toBeNull();
  });

  test('a model id this build does not know is exit 1, naming the command that sets a known one', async () => {
    const corpus = await createServeCorpus({ embeddingModel: 'example-model-nobody-ships' });
    const result = await runVkb(['embed', 'serve'], { environment: corpus.environment });
    expect(result.exitCode).toBe(1);
    expect(result.standardError).toContain('`vkb config set embedding_model <id>`');
  });
});

describe('vkb embed serve, stopped while the model is still loading', () => {
  const cases = [
    { signalName: 'SIGINT', exitCode: 130, announcement: 'Stopping — press Ctrl-C again to exit immediately.' },
    { signalName: 'SIGTERM', exitCode: 143, announcement: 'Stopping on SIGTERM' },
  ] as const;
  for (const { signalName, exitCode, announcement } of cases) {
    test(`${signalName} lands on the command's own handler, kills the child and releases the claim`, async () => {
      const tool = await createFakeModelServerTool('never-answers');
      const corpus = await createServeCorpus({ embeddingModel: 'bge-m3', withModelFile: true, tool });
      const spawned = startServe(corpus);

      // The stand-in writes the marker itself, so this is the moment the signal must be survivable from.
      await waitUntil(async () => (await spawnedProcessIds(tool)).length > 0, 'the stand-in llama-server to start');
      expect(await readJsonOrNull(recordPathFor(corpus, 'bge-m3'))).toMatchObject({ state: 'starting', ownerPid: spawned.pid, heldBy: 'vkb embed serve' });

      spawned.kill(signalName);
      const [standardOutput, exitedWith] = await Promise.all([new Response(spawned.stdout).text(), spawned.exited]);
      // The command's own handler answered; the default one ends with the same code.
      expect(standardOutput, standardOutput).toContain(announcement);
      expect(exitedWith).toBe(exitCode);
      expect(await readTextOrNull(recordPathFor(corpus, 'bge-m3')), 'the claim is released on the way out').toBeNull();
      const [childProcessId] = await spawnedProcessIds(tool);
      await waitUntil(() => !processExists(childProcessId!), 'the stand-in llama-server to be killed');
    }, 30_000);
  }
});

describe('vkb embed serve, holding the model', () => {
  const cases = [
    { signalName: 'SIGINT', exitCode: 130 },
    { signalName: 'SIGTERM', exitCode: 143 },
  ] as const;
  for (const { signalName, exitCode } of cases) {
    test(`it serves no page and no token, publishes its record, and on ${signalName} removes it and kills the child`, async () => {
      const tool = await createFakeModelServerTool('answers');
      const corpus = await createServeCorpus({ embeddingModel: 'bge-m3', withModelFile: true, tool });
      const spawned = startServe(corpus);

      const startupOutput = await readOutputUntil(spawned.stdout, 'Serving bge-m3 on 127.0.0.1:');
      const [childProcessId] = await spawnedProcessIds(tool);
      const record = await readJsonOrNull(recordPathFor(corpus, 'bge-m3'));
      expect(record).toMatchObject({ pid: childProcessId, ownerPid: spawned.pid, heldBy: 'vkb embed serve' });
      expect(record).not.toHaveProperty('state');
      expect(startupOutput).toContain(`127.0.0.1:${record?.['port']}`);
      expect(startupOutput).not.toContain('token');
      expect(startupOutput).not.toContain('http://');

      spawned.kill(signalName);
      const [remainingOutput, exitedWith] = await Promise.all([readRemainingOutput(spawned.stdout), spawned.exited]);
      expect(remainingOutput, remainingOutput).toContain('Serving stopped.');
      expect(exitedWith).toBe(exitCode);
      expect(await readTextOrNull(recordPathFor(corpus, 'bge-m3')), 'no record outlives its server').toBeNull();
      await waitUntil(() => !processExists(childProcessId!), 'the model child to be killed');
    }, 30_000);
  }

  test('a model child that dies on its own is noticed: the slot released, one line naming how, exit 1', async () => {
    const tool = await createFakeModelServerTool('answers');
    const corpus = await createServeCorpus({ embeddingModel: 'bge-m3', withModelFile: true, tool });
    const spawned = startServe(corpus);
    await readOutputUntil(spawned.stdout, 'Serving bge-m3');
    const [childProcessId] = await spawnedProcessIds(tool);

    process.kill(childProcessId!, 'SIGKILL');
    const [standardError, exitedWith] = await Promise.all([new Response(spawned.stderr).text(), spawned.exited]);
    expect(exitedWith).toBe(1);
    expect(standardError.trim().split('\n')).toHaveLength(1);
    expect(standardError).toContain('llama-server was killed by SIGKILL');
    expect(await readTextOrNull(recordPathFor(corpus, 'bge-m3'))).toBeNull();
  }, 30_000);

  test('a record another process wrote over this one while it served is not removed when it stops', async () => {
    const tool = await createFakeModelServerTool('answers');
    const corpus = await createServeCorpus({ embeddingModel: 'bge-m3', withModelFile: true, tool });
    const spawned = startServe(corpus);
    await readOutputUntil(spawned.stdout, 'Serving bge-m3');

    const otherOwner = startStandInOwner();
    const othersRecord = `${JSON.stringify({
      pid: otherOwner.pid, port: 1, ggufPath: '', startedAt: '', ownerPid: otherOwner.pid, heldBy: 'vkb open'
    }, null, 2)}\n`;
    await writeFile(recordPathFor(corpus, 'bge-m3'), othersRecord);

    spawned.kill('SIGTERM');
    expect(await spawned.exited).toBe(143);
    expect(await readTextOrNull(recordPathFor(corpus, 'bge-m3'))).toBe(othersRecord);
  }, 30_000);
});

describe('one server per model per machine, shared across corpora', () => {
  test('a model already served on this machine is reported with its holder, exit 0, and its slot left as it was', async () => {
    const tool = await createFakeModelServerTool('never-answers');
    const corpus = await createServeCorpus({ embeddingModel: 'bge-m3', withModelFile: true, tool });
    const liveServer = startLiveModelServer(join(corpus.privateHome, 'models', BGE_GGUF_FILE_NAME));
    const owner = startStandInOwner();
    try {
      const recordText = `${JSON.stringify({
        pid:       owner.pid,
        port:      liveServer.port,
        ggufPath:  join(corpus.privateHome, 'models', BGE_GGUF_FILE_NAME),
        startedAt: '2026-09-12T09:00:00.000Z',
        ownerPid:  owner.pid,
        heldBy:    'vkb open',
      }, null, 2)}\n`;
      await writeSlotFile(recordPathFor(corpus, 'bge-m3'), recordText);

      const result = await runVkb(['embed', 'serve'], { environment: corpus.environment });
      expect(result.exitCode).toBe(0);
      expect(result.standardOutput).toContain(`bge-m3 is already served on this machine by \`vkb open\` (pid ${owner.pid}), llama-server on 127.0.0.1:${liveServer.port}`);
      expect(await readTextOrNull(recordPathFor(corpus, 'bge-m3')), 'never overwritten').toBe(recordText);
      expect(await spawnedProcessIds(tool), 'no second copy of the model').toEqual([]);
    } finally {
      liveServer.stop();
    }
  }, 30_000);

  test('a live starting claim is not taken over: the start under way is named, exit 0, nothing spawned', async () => {
    const tool = await createFakeModelServerTool('answers');
    const corpus = await createServeCorpus({ embeddingModel: 'bge-m3', withModelFile: true, tool });
    const owner = startStandInOwner();
    const claimText = `${JSON.stringify({
      state: 'starting', ownerPid: owner.pid, heldBy: 'vkb open', claimedAt: new Date().toISOString()
    }, null, 2)}\n`;
    await writeSlotFile(recordPathFor(corpus, 'bge-m3'), claimText);

    const result = await runVkb(['embed', 'serve'], { environment: corpus.environment });
    expect(result.exitCode).toBe(0);
    expect(result.standardOutput).toContain(`bge-m3 is being started on this machine by \`vkb open\` (pid ${owner.pid})`);
    expect(result.standardOutput).toContain('once it is ready');
    expect(await readTextOrNull(recordPathFor(corpus, 'bge-m3'))).toBe(claimText);
    expect(await spawnedProcessIds(tool)).toEqual([]);
  }, 30_000);

  test('a stale record whose owner has exited is taken over, and the new holder releases it', async () => {
    const tool = await createFakeModelServerTool('answers');
    const corpus = await createServeCorpus({ embeddingModel: 'bge-m3', withModelFile: true, tool });
    const deadOwner = await exitedProcessId();
    await writeSlotFile(recordPathFor(corpus, 'bge-m3'), JSON.stringify({
      pid: deadOwner, port: 1, ggufPath: '', startedAt: '', ownerPid: deadOwner, heldBy: 'vkb embed serve'
    }));

    const spawned = startServe(corpus);
    await readOutputUntil(spawned.stdout, 'Serving bge-m3');
    expect(await readJsonOrNull(recordPathFor(corpus, 'bge-m3'))).toMatchObject({ ownerPid: spawned.pid });
    spawned.kill('SIGTERM');
    expect(await spawned.exited).toBe(143);
    expect(await readTextOrNull(recordPathFor(corpus, 'bge-m3'))).toBeNull();
  }, 30_000);

  test('two starts at once for the same model, from two corpora, spawn exactly one child', async () => {
    const tool = await createFakeModelServerTool('answers');
    const sharedPrivateHome = await temporaryDirectory('vkb-embed-serve-shared-home-');
    const firstCorpus = await createServeCorpus({
      embeddingModel: 'bge-m3', privateHome: sharedPrivateHome, withModelFile: true, tool
    });
    const secondCorpus = await createServeCorpus({
      embeddingModel: 'bge-m3', privateHome: sharedPrivateHome, withModelFile: true, tool
    });

    const first = startServe(firstCorpus);
    const second = startServe(secondCorpus);
    const loser = await Promise.race([first.exited.then(() => first), second.exited.then(() => second)]);
    const winner = loser === first ? second : first;
    const loserOutput = await new Response(loser.stdout).text();
    expect(await loser.exited).toBe(0);
    expect(loserOutput).toMatch(new RegExp(`bge-m3 is (already served|being started) on this machine by \`vkb embed serve\` \\(pid ${winner.pid}\\)`));

    await readOutputUntil(winner.stdout, 'Serving bge-m3');
    expect(await spawnedProcessIds(tool), 'one model load for two starts').toHaveLength(1);
    expect(await readJsonOrNull(recordPathFor(firstCorpus, 'bge-m3'))).toMatchObject({ ownerPid: winner.pid, heldBy: 'vkb embed serve' });

    winner.kill('SIGTERM');
    expect(await winner.exited).toBe(143);
    expect(await readTextOrNull(recordPathFor(firstCorpus, 'bge-m3'))).toBeNull();
  }, 30_000);

  test('two different models run side by side, each under its own record', async () => {
    const tool = await createFakeModelServerTool('answers');
    const sharedPrivateHome = await temporaryDirectory('vkb-embed-serve-shared-home-');
    const firstCorpus = await createServeCorpus({
      embeddingModel: 'bge-m3', privateHome: sharedPrivateHome, withModelFile: true, tool
    });
    const secondCorpus = await createServeCorpus({
      embeddingModel: 'multilingual-e5-large-instruct', privateHome: sharedPrivateHome, withModelFile: true, tool
    });

    const first = startServe(firstCorpus);
    const second = startServe(secondCorpus);
    await readOutputUntil(first.stdout, 'Serving bge-m3');
    await readOutputUntil(second.stdout, 'Serving multilingual-e5-large-instruct');
    expect(await spawnedProcessIds(tool)).toHaveLength(2);
    expect(await readJsonOrNull(recordPathFor(firstCorpus, 'bge-m3'))).toMatchObject({ ownerPid: first.pid });
    expect(await readJsonOrNull(recordPathFor(secondCorpus, 'multilingual-e5-large-instruct'))).toMatchObject({ ownerPid: second.pid });

    first.kill('SIGTERM');
    second.kill('SIGTERM');
    expect(await Promise.all([first.exited, second.exited])).toEqual([143, 143]);
    expect(await readTextOrNull(recordPathFor(firstCorpus, 'bge-m3'))).toBeNull();
    expect(await readTextOrNull(recordPathFor(secondCorpus, 'multilingual-e5-large-instruct'))).toBeNull();
  }, 30_000);
});
