/**
 * `vkb open` through the real binary: refused arguments, the run interrupted to exit 130 after its
 * shutdown, and the model-load window before any server exists. `VKB_HOME` is a temporary directory.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile
} from 'fs/promises';
import { tmpdir }          from 'os';
import { join }            from 'path';
import type { Subprocess } from 'bun';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';

import { VKB_ENTRY_POINT, runVkb }    from '../../lib/tooling/dev/CliProcess';
import { OpenPageBuildError }         from '../../lib/ui/server/OpenServer';
import { announceOnceThePageIsReady } from './OpenCommand';

const temporaryDirectories: string[] = [];
const runningProcesses: Subprocess<'ignore', 'pipe', 'pipe'>[] = [];

afterAll(async () => {
  for (const spawned of runningProcesses) spawned.kill('SIGKILL');
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

interface ScratchCorpus {
  workingDirectory:      string;
  privateHome:           string;
  serverRecordDirectory: string;
  environment:           Record<string, string>;
}

async function createScratchCorpus(): Promise<ScratchCorpus> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-open-command-'));
  const privateHome = await mkdtemp(join(tmpdir(), 'vkb-open-command-home-'));
  temporaryDirectories.push(workingDirectory, privateHome);
  await mkdir(join(workingDirectory, '.vkb'), { recursive: true });
  await writeFile(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Open Command Corpus', content_language: 'en', embedding_model: 'none' }),
  );
  return {
    workingDirectory,
    privateHome,
    serverRecordDirectory: join(privateHome, 'embedding-servers'),
    environment:           { VKB_WORK_ROOT: workingDirectory, VKB_HOME: privateHome },
  };
}

/** An absent directory is "no records", not a throw. */
async function fileNamesIn(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).sort();
  } catch {
    return [];
  }
}

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
}

async function readOutputUntil(stream: ReadableStream<Uint8Array>, marker: string): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`\`vkb open\` exited before printing ${JSON.stringify(marker)}. Output so far:\n${buffered}`);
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

/**
 * A browser opener on `PATH` (`open` / `xdg-open`) that records the address; without a terminal
 * `vkb open` prints none, so this is how a test holds the session.
 */
async function createRecordingOpener(): Promise<{ directory: string; addressFile: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'vkb-open-command-opener-'));
  temporaryDirectories.push(directory);
  const addressFile = join(directory, 'opened-address');
  const openerScript = ['#!/bin/sh', `printf '%s' "$1" > ${JSON.stringify(addressFile)}`, ''].join('\n');
  for (const openerName of ['open', 'xdg-open']) {
    await writeFile(join(directory, openerName), openerScript);
    await chmod(join(directory, openerName), 0o755);
  }
  return { directory, addressFile };
}

/**
 * An HTTP proxy that records every request: Bun routes 127.0.0.1 through `HTTP_PROXY`, so a
 * `vkb open` asking itself for its page over HTTP would show up here.
 */
function startRecordingProxy(): { address: string; routedRequests: string[]; stop(): void } {
  const routedRequests: string[] = [];
  const proxy = Bun.serve({
    hostname: '127.0.0.1',
    port:     0,
    fetch(request) {
      routedRequests.push(`${request.method} ${request.url}`);
      return new Response('Example proxy: nothing is forwarded.', { status: 502 });
    },
  });
  return {
    address: `http://127.0.0.1:${proxy.port}`,
    routedRequests,
    stop:    () => {
      void proxy.stop(true);
    },
  };
}

describe('vkb open refuses arguments it cannot act on', () => {
  test('a port that is not a number is refused rather than ignored', async () => {
    const corpus = await createScratchCorpus();
    const result = await runVkb(['open', '--port', 'eighty', '--no-browser'], { environment: corpus.environment });
    expect(result.exitCode).toBe(1);
    expect(result.standardError).toContain('--port expects a number');
  });

  test('an unknown option is refused, so a mistyped flag is never silently dropped', async () => {
    const corpus = await createScratchCorpus();
    const result = await runVkb(['open', '--opne', '--no-browser'], { environment: corpus.environment });
    expect(result.exitCode).toBe(1);
    expect(result.standardError).toContain('vkb open');
  });

  /** The flag `--no-browser` replaced is refused, not aliased, so no script keeps starting the page. */
  test('the retired --no-open is refused as an unknown option, naming --no-browser', async () => {
    const corpus = await createScratchCorpus();
    const result = await runVkb(['open', '--no-open'], { environment: corpus.environment });
    expect(result.exitCode).toBe(1);
    expect(result.standardError).toContain('--no-open');
    expect(result.standardError).toContain('[--no-browser]');
    expect(result.standardOutput).not.toContain('Serving');
  });
});

describe('vkb open, started and interrupted', () => {
  test('it serves the page and the real operations, writes no server record, and exits 130 on Ctrl-C', async () => {
    const corpus = await createScratchCorpus();
    expect(await fileNamesIn(corpus.serverRecordDirectory), 'nothing before the run').toEqual([]);
    const opener = await createRecordingOpener();
    const proxy = startRecordingProxy();

    const spawned = Bun.spawn(['bun', VKB_ENTRY_POINT, 'open'], {
      env: {
        ...Bun.env,
        ...corpus.environment,
        PATH:        `${opener.directory}:${Bun.env['PATH'] ?? ''}`,
        HTTP_PROXY:  proxy.address,
        http_proxy:  proxy.address,
        HTTPS_PROXY: proxy.address,
        https_proxy: proxy.address,
        NO_PROXY:    'localhost',
        no_proxy:    'localhost',
      },
      stdin:  'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    }) as Subprocess<'ignore', 'pipe', 'pipe'>;
    runningProcesses.push(spawned);

    // Reading up to this line makes the interrupt land on the command's own handler, registered before it.
    const startupOutput = await readOutputUntil(spawned.stdout, 'Press Ctrl-C to stop.');
    await waitForFile(opener.addressFile);
    const announcedUrl = (await readFile(opener.addressFile, 'utf8')).trim();
    expect(announcedUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\?token=\S+$/);
    const { origin, port } = new URL(announcedUrl);
    expect(startupOutput).not.toContain('token=');
    expect(startupOutput).not.toContain(new URL(announcedUrl).searchParams.get('token')!);
    expect(startupOutput).toContain(`Serving Open Command Corpus on 127.0.0.1, port ${port}.`);
    expect(startupOutput).toContain('the browser is handed it directly');
    expect(proxy.routedRequests).toEqual([]);
    proxy.stop();
    // One line that names the setting which turns it on.
    expect(startupOutput).toContain('Dense retrieval is off');
    expect(startupOutput).toContain('embedding_model: none');

    const pageResponse = await fetch(`${origin}/`);
    expect(pageResponse.status).toBe(200);
    expect(pageResponse.headers.get('content-type') ?? '').toContain('text/html');
    await pageResponse.arrayBuffer();

    const bootstrapResponse = await fetch(announcedUrl!, { redirect: 'manual' });
    const sessionCookie = (bootstrapResponse.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(sessionCookie, 'the bootstrap address trades its token for a session cookie').not.toBe('');
    const sessionResponse = await fetch(`${origin}/api/session`, { headers: { Cookie: sessionCookie, 'Sec-Fetch-Site': 'same-origin' } });
    expect(sessionResponse.status).toBe(200);
    const session = await sessionResponse.json() as { corpusName: string; dense: { state: string; reason: string }; tabs: string[] };
    expect(session.corpusName).toBe('Open Command Corpus');
    expect(session.dense.state).toBe('unavailable');
    expect(session.dense.reason).toContain('embedding_model: none');
    expect(session.tabs.length).toBeGreaterThan(0);

    // Refused before `runSync`, whose answer to no source is a prompt nobody can answer over a route.
    const syncResponse = await fetch(`${origin}/api/operations/sync`, {
      method:  'POST',
      headers: {
        Cookie: sessionCookie, 'Content-Type': 'application/json', Origin: origin, 'Sec-Fetch-Site': 'same-origin'
      },
      body: JSON.stringify({ mode: 'full', acceptDeletions: false }),
    });
    expect(syncResponse.status).toBe(409);
    expect(await syncResponse.text()).toContain('No source configured');
    expect(
      (await filesUnder(corpus.privateHome)).filter((filePath) => filePath.endsWith('config.json')),
      'no private source config was written',
    ).toEqual([]);

    expect(await fileNamesIn(corpus.serverRecordDirectory), 'nothing while it runs').toEqual([]);

    spawned.kill('SIGINT');
    expect(await spawned.exited, 'the shell convention for "a person stopped it"').toBe(130);
    expect(await fileNamesIn(corpus.serverRecordDirectory), 'and nothing left behind').toEqual([]);
    await expect(fetch(`${origin}/`, { redirect: 'manual' })).rejects.toThrow();
  }, 30_000);

  /**
   * With captured output the address, which carries the session token, goes nowhere: to a terminal
   * or not at all.
   */
  test('run without a terminal and with --no-browser, it prints no address, no token, and opens nothing', async () => {
    const corpus = await createScratchCorpus();
    const opener = await createRecordingOpener();
    const spawned = Bun.spawn(['bun', VKB_ENTRY_POINT, 'open', '--no-browser'], {
      env: { ...Bun.env, ...corpus.environment, PATH: `${opener.directory}:${Bun.env['PATH'] ?? ''}` }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'
    }) as Subprocess<'ignore', 'pipe', 'pipe'>;
    runningProcesses.push(spawned);

    const startupOutput = await readOutputUntil(spawned.stdout, 'Press Ctrl-C to stop.');
    expect(startupOutput).toMatch(/Serving Open Command Corpus on 127\.0\.0\.1, port \d+\./);
    expect(startupOutput).toContain('printed only to a terminal: run `vkb open` in one to get it.');
    expect(startupOutput).not.toContain('token=');
    expect(startupOutput).not.toContain('/auth');

    spawned.kill('SIGINT');
    // Standard output is spent; standard error is the other place an address could leak.
    const [standardError, exitCode] = await Promise.all([new Response(spawned.stderr).text(), spawned.exited]);
    expect(exitCode).toBe(130);
    expect(standardError).not.toContain('token=');
    expect(await fileNamesIn(opener.directory)).toEqual(['open', 'xdg-open']);
  }, 30_000);

  /**
   * SIGTERM runs the unwind; exit 143 alone cannot tell it from the default handler, so the line only
   * the unwind prints is asserted.
   */
  test('SIGTERM stops it the way the first Ctrl-C does: the server shuts down, then it exits 143', async () => {
    const corpus = await createScratchCorpus();
    const spawned = Bun.spawn(['bun', VKB_ENTRY_POINT, 'open', '--no-browser'], {
      env: { ...Bun.env, ...corpus.environment }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'
    }) as Subprocess<'ignore', 'pipe', 'pipe'>;
    runningProcesses.push(spawned);
    await readOutputUntil(spawned.stdout, 'Press Ctrl-C to stop.');

    spawned.kill('SIGTERM');
    const [remainingOutput, exitCode] = await Promise.all([readRemainingOutput(spawned.stdout), spawned.exited]);
    expect(remainingOutput, remainingOutput).toContain('Stopping on SIGTERM');
    expect(remainingOutput, remainingOutput).toContain('Serving stopped.');
    expect(exitCode).toBe(143);
  }, 30_000);
});

describe('the address is announced once the page is built, and only then', () => {
  test('the page is built first, then the address is announced, then the browser is opened', async () => {
    const events: string[] = [];
    const announced = await announceOnceThePageIsReady({
      preparePage: async () => {
        events.push('build the page');
      },
      isStopped:   () => false,
      announce:    () => events.push('announce the address'),
      openBrowser: () => events.push('open the browser'),
    });
    expect(announced).toBe(true);
    expect(events).toEqual(['build the page', 'announce the address', 'open the browser']);
  });

  test('a stop that lands while the page is being built announces nothing and opens no browser', async () => {
    const events: string[] = [];
    let serverIsStopped = false;
    const announced = await announceOnceThePageIsReady({
      // A Ctrl-C arriving during the build: the handler stops the server before the build resolves.
      preparePage: async () => {
        events.push('build the page');
        serverIsStopped = true;
      },
      isStopped:   () => serverIsStopped,
      announce:    () => events.push('announce the address'),
      openBrowser: () => events.push('open the browser'),
    });
    expect(announced).toBe(false);
    expect(events).toEqual(['build the page']);
  });

  test('a page that does not build is a refused start, with nothing announced', async () => {
    const events: string[] = [];
    await expect(announceOnceThePageIsReady({
      preparePage: async () => {
        throw new OpenPageBuildError('the page did not build:\nExample: an unexpected token');
      },
      isStopped:   () => false,
      announce:    () => events.push('announce the address'),
      openBrowser: () => events.push('open the browser'),
    })).rejects.toBeInstanceOf(OpenPageBuildError);
    expect(events).toEqual([]);
  });
});

/**
 * A `llama-server` that never becomes ready, plus the GGUF the pre-check stats. It touches a marker
 * before sleeping, so the interrupt is sent after the spawn deterministically.
 */
async function createCorpusWithAModelThatNeverLoads(): Promise<ScratchCorpus & { spawnMarkerFile: string }> {
  const corpus = await createScratchCorpus();
  await writeFile(
    join(corpus.workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Open Command Corpus', content_language: 'en', embedding_model: 'bge-m3' }),
  );
  await mkdir(join(corpus.privateHome, 'models'), { recursive: true });
  await writeFile(join(corpus.privateHome, 'models', 'bge-m3-q8_0.gguf'), '');

  const fakeToolDirectory = await mkdtemp(join(tmpdir(), 'vkb-open-command-tool-'));
  temporaryDirectories.push(fakeToolDirectory);
  const spawnMarkerFile = join(fakeToolDirectory, 'llama-server-was-started');
  const fakeToolPath = join(fakeToolDirectory, 'llama-server');
  await writeFile(fakeToolPath, ['#!/bin/sh', 'printf started > "$VKB_TEST_LLAMA_SPAWN_MARKER"', 'sleep 120', ''].join('\n'));
  await chmod(fakeToolPath, 0o755);

  return {
    ...corpus,
    spawnMarkerFile,
    environment: {
      ...corpus.environment,
      PATH:                        `${fakeToolDirectory}:${Bun.env['PATH'] ?? ''}`,
      VKB_TEST_LLAMA_SPAWN_MARKER: spawnMarkerFile,
    },
  };
}

async function waitForFile(filePath: string, timeoutMilliseconds = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMilliseconds;
  for (;;) {
    try {
      await stat(filePath);
      return;
    } catch {
      if (Date.now() >= deadline) throw new Error(`${filePath} never appeared within ${timeoutMilliseconds}ms.`);
      await Bun.sleep(50);
    }
  }
}

describe('vkb open, interrupted while the model is still loading', () => {
  test('the two-stage Ctrl-C is already installed before the child is spawned', async () => {
    const corpus = await createCorpusWithAModelThatNeverLoads();
    const spawned = Bun.spawn(['bun', VKB_ENTRY_POINT, 'open', '--no-browser'], {
      env: { ...Bun.env, ...corpus.environment }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'
    }) as Subprocess<'ignore', 'pipe', 'pipe'>;
    runningProcesses.push(spawned);

    // The spawned stand-in writes the marker, so this is the moment the interrupt must be survivable from.
    await waitForFile(corpus.spawnMarkerFile);
    spawned.kill('SIGINT');

    const [standardOutput, exitCode] = await Promise.all([new Response(spawned.stdout).text(), spawned.exited]);
    // The command's own handler answered; the default one ends the process too.
    expect(standardOutput, standardOutput).toContain('Stopping — press Ctrl-C again to exit immediately.');
    expect(exitCode, 'the shell convention for "a person stopped it"').toBe(130);
    // Nothing was published, and the `starting` claim was released on the way out.
    expect(await fileNamesIn(corpus.serverRecordDirectory)).toEqual([]);
  }, 30_000);
});

/** A `llama-server` stand-in that answers `/health` and `/props` and appends its pid to a marker file. */
async function createAnsweringModelServerTool(): Promise<{ directory: string; spawnMarkerFile: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'vkb-open-command-answering-tool-'));
  temporaryDirectories.push(directory);
  const spawnMarkerFile = join(directory, 'spawned-process-ids');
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
  const toolPath = join(directory, 'llama-server');
  await writeFile(toolPath, ['#!/bin/sh', `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"`, ''].join('\n'));
  await chmod(toolPath, 0o755);
  return { directory, spawnMarkerFile };
}

describe('vkb open holding the model, when its child dies', () => {
  test('it releases the slot, says so in the terminal, and goes on serving the page', async () => {
    const corpus = await createScratchCorpus();
    await writeFile(
      join(corpus.workingDirectory, '.vkb', 'config.json'),
      JSON.stringify({ corpus_name: 'Open Command Corpus', content_language: 'en', embedding_model: 'bge-m3' }),
    );
    await mkdir(join(corpus.privateHome, 'models'), { recursive: true });
    await writeFile(join(corpus.privateHome, 'models', 'bge-m3-q8_0.gguf'), '');
    const tool = await createAnsweringModelServerTool();

    const spawned = Bun.spawn(['bun', VKB_ENTRY_POINT, 'open', '--no-browser'], {
      env: { ...Bun.env, ...corpus.environment, PATH: `${tool.directory}:${Bun.env['PATH'] ?? ''}` }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'
    }) as Subprocess<'ignore', 'pipe', 'pipe'>;
    runningProcesses.push(spawned);
    const startupOutput = await readOutputUntil(spawned.stdout, 'Press Ctrl-C to stop.');
    expect(startupOutput).toContain('bge-m3 is loaded and held open');
    const port = /port (\d+)\./.exec(startupOutput)?.[1];
    expect(port, startupOutput).toBeDefined();
    const recordPath = join(corpus.serverRecordDirectory, 'bge-m3.json');
    expect(JSON.parse(await readFile(recordPath, 'utf8'))).toMatchObject({ ownerPid: spawned.pid, heldBy: 'vkb open' });

    const [childProcessId] = (await readFile(tool.spawnMarkerFile, 'utf8')).split('\n').filter(Boolean).map(Number);
    process.kill(childProcessId!, 'SIGKILL');
    const notice = await readOutputUntil(spawned.stdout, 'llama-server was killed by SIGKILL');
    expect(notice).toContain('the page goes on serving');
    expect(await fileNamesIn(corpus.serverRecordDirectory), 'the slot is released as the death is reported').toEqual([]);

    const pageResponse = await fetch(`http://127.0.0.1:${port}/`);
    expect(pageResponse.status, 'the page is still served').toBe(200);
    await pageResponse.arrayBuffer();

    spawned.kill('SIGINT');
    expect(await spawned.exited).toBe(130);
  }, 30_000);
});

describe('vkb open on a corpus whose model this machine already serves', () => {
  /**
   * A slot already held by `vkb embed serve` is reused: no second child, no record written or removed.
   * The stand-in on `PATH` never loads, so holding the model here would show.
   */
  test('it reuses the holder: no second child, no record written, none removed', async () => {
    const corpus = await createCorpusWithAModelThatNeverLoads();
    const ggufPath = join(corpus.privateHome, 'models', 'bge-m3-q8_0.gguf');
    const liveModelServer = Bun.serve({
      hostname: '127.0.0.1',
      port:     0,
      fetch:    (request) => (new URL(request.url).pathname === '/props'
        ? Response.json({ model_path: ggufPath })
        : new Response('{"status":"ok"}', { status: 200 })),
    });
    const holder = Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 120000)'], { stdout: 'ignore', stderr: 'ignore' });
    try {
      const recordText = `${JSON.stringify({
        pid:       holder.pid,
        port:      liveModelServer.port,
        ggufPath,
        startedAt: '2026-09-12T09:00:00.000Z',
        ownerPid:  holder.pid,
        heldBy:    'vkb embed serve',
      }, null, 2)}\n`;
      await mkdir(corpus.serverRecordDirectory, { recursive: true });
      await writeFile(join(corpus.serverRecordDirectory, 'bge-m3.json'), recordText);

      const spawned = Bun.spawn(['bun', VKB_ENTRY_POINT, 'open', '--no-browser'], {
        env: { ...Bun.env, ...corpus.environment }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'
      }) as Subprocess<'ignore', 'pipe', 'pipe'>;
      runningProcesses.push(spawned);
      const startupOutput = await readOutputUntil(spawned.stdout, 'Press Ctrl-C to stop.');
      expect(startupOutput).toContain(`bge-m3 is already served on this machine by \`vkb embed serve\` (pid ${holder.pid})`);
      expect(startupOutput).toContain('this page reuses it rather than loading a second copy');
      expect(await readFile(join(corpus.serverRecordDirectory, 'bge-m3.json'), 'utf8'), 'nothing written over it').toBe(recordText);

      spawned.kill('SIGINT');
      expect(await spawned.exited).toBe(130);
      expect(await readFile(join(corpus.serverRecordDirectory, 'bge-m3.json'), 'utf8'), 'and nothing removed on the way out').toBe(recordText);
      await expect(stat(corpus.spawnMarkerFile), 'no second copy of the model was started').rejects.toThrow();
    } finally {
      holder.kill('SIGKILL');
      await liveModelServer.stop(true);
    }
  }, 30_000);
});
