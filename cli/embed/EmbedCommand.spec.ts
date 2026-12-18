/**
 * `vkb embed install` against a local `Bun.serve` instead of Hugging Face. A wrong GGUF loads and
 * embeds happily, so the digest refusal — installing and leaving nothing — is what is pinned.
 */
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir }                from 'os';
import { join }                  from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import { EMBEDDING_MODELS, EmbeddingError }                            from '../../lib/content/Embedding';
import { runVkb }                                                      from '../../lib/tooling/dev/CliProcess';
import { EMBED_SUBCOMMANDS, downloadModelFile, resolveModelToInstall } from './EmbedCommand';

const MODEL_BYTES = (() => {
  const bytes = new Uint8Array(4096);
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
  return bytes;
})();

function sha256Of(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(bytes);
  return hasher.digest('hex');
}

const temporaryDirectories: string[] = [];

async function scratchModelsDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'vkb-embed-'));
  temporaryDirectories.push(directory);
  return join(directory, 'models');
}

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

function startDownloadServer(): { url: string; stop: () => Promise<void> } {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port:     0,
    fetch:    (request) => (new URL(request.url).pathname === '/model.gguf'
      ? new Response(MODEL_BYTES, { headers: { 'content-length': String(MODEL_BYTES.byteLength) } })
      : new Response('not found', { status: 404 })),
  });
  return { url: `http://127.0.0.1:${server.port!}/model.gguf`, stop: () => server.stop(true) };
}

describe('vkb embed', () => {
  test('the subcommands the dispatch accepts are the three documented ones', () => {
    expect([...EMBED_SUBCOMMANDS]).toEqual(['install', 'status', 'serve']);
  });
});

describe('which model an install acts on', () => {
  test('a named model wins', () => {
    expect(resolveModelToInstall('bge-m3', 'qwen3-embedding-0.6b')?.id).toBe('bge-m3');
  });

  test('with no argument it is the corpus\'s configured model', () => {
    expect(resolveModelToInstall(undefined, 'multilingual-e5-large-instruct')?.id).toBe('multilingual-e5-large-instruct');
  });

  test('with no argument and no configured model it is this build\'s default', () => {
    expect(resolveModelToInstall(undefined, null)?.id).toBe('qwen3-embedding-0.6b');
  });

  test('a model this build does not know is null, never a silent fallback to the default', () => {
    expect(resolveModelToInstall('e5-large-trm-nl', null)).toBeNull();
    expect(resolveModelToInstall('constructor', null)).toBeNull();
  });
});

describe('downloading a model file', () => {
  test('a file whose sha256 matches the pin is installed under the model\'s own name', async () => {
    const modelsDirectory = await scratchModelsDirectory();
    const server = startDownloadServer();
    const progressReports: number[] = [];
    try {
      const { filePath, bytes } = await downloadModelFile(
        { downloadUrl: server.url, sha256: sha256Of(MODEL_BYTES), fileName: 'example-model.gguf' },
        modelsDirectory,
        (receivedBytes) => progressReports.push(receivedBytes),
      );
      expect(filePath).toBe(join(modelsDirectory, 'example-model.gguf'));
      expect(bytes).toBe(MODEL_BYTES.byteLength);
      expect(new Uint8Array(await readFile(filePath))).toEqual(MODEL_BYTES);
      expect(progressReports.at(-1)).toBe(MODEL_BYTES.byteLength);
    } finally {
      await server.stop();
    }
  });

  test('a sha256 mismatch installs nothing and leaves no partial file behind', async () => {
    const modelsDirectory = await scratchModelsDirectory();
    const server = startDownloadServer();
    const wrongDigest = 'f'.repeat(64);
    try {
      const attempt = downloadModelFile(
        { downloadUrl: server.url, sha256: wrongDigest, fileName: 'example-model.gguf' },
        modelsDirectory,
        () => {},
      );
      await expect(attempt).rejects.toBeInstanceOf(EmbeddingError);
      // A surviving `.gguf` would be a wrong model installed.
      expect(await Bun.file(join(modelsDirectory, 'example-model.gguf')).exists()).toBe(false);
      expect(await Bun.file(join(modelsDirectory, 'example-model.gguf.partial')).exists()).toBe(false);
    } finally {
      await server.stop();
    }
  });

  test('a mismatch does not destroy the model that was already installed', async () => {
    const modelsDirectory = await scratchModelsDirectory();
    const server = startDownloadServer();
    const existingPath = join(modelsDirectory, 'example-model.gguf');
    await Bun.write(existingPath, 'the model that is already here');
    try {
      await expect(
        downloadModelFile({ downloadUrl: server.url, sha256: 'a'.repeat(64), fileName: 'example-model.gguf' }, modelsDirectory, () => {}),
      ).rejects.toBeInstanceOf(EmbeddingError);
      expect(await Bun.file(existingPath).text()).toBe('the model that is already here');
    } finally {
      await server.stop();
    }
  });

  test('an HTTP failure is an EmbeddingError, not a stack trace', async () => {
    const modelsDirectory = await scratchModelsDirectory();
    const server = startDownloadServer();
    try {
      await expect(
        downloadModelFile(
          { downloadUrl: server.url.replace('/model.gguf', '/absent.gguf'), sha256: sha256Of(MODEL_BYTES), fileName: 'example-model.gguf' },
          modelsDirectory,
          () => {},
        ),
      ).rejects.toBeInstanceOf(EmbeddingError);
    } finally {
      await server.stop();
    }
  });

  test('every model this build offers to install carries the pin the download is checked against', () => {
    // An entry with no pin is refused by the command; adding one must be a deliberate edit here.
    const unverified = Object.values(EMBEDDING_MODELS)
      .filter((model) => model.downloadUrl === null || model.sha256 === null)
      .map((model) => model.id);
    expect(unverified).toEqual([]);
  });
});

describe('outside a working directory', () => {
  async function directoryThatIsNoCorpus(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'vkb-embed-nocorpus-'));
    temporaryDirectories.push(directory);
    return directory;
  }

  test('install downloads to the models directory with no corpus config anywhere', async () => {
    const model = resolveModelToInstall(undefined, null);
    expect(model?.id).toBe('qwen3-embedding-0.6b');
    const modelsDirectory = join(await directoryThatIsNoCorpus(), 'models');
    const server = startDownloadServer();
    try {
      const { filePath } = await downloadModelFile(
        { downloadUrl: server.url, sha256: sha256Of(MODEL_BYTES), fileName: model!.ggufFileName },
        modelsDirectory,
        () => {},
      );
      expect(filePath).toBe(join(modelsDirectory, 'Qwen3-Embedding-0.6B-Q8_0.gguf'));
    } finally {
      await server.stop();
    }
  });

  test('install refuses an unknown model on its own terms, not for want of a working directory', async () => {
    const workingDirectory = await directoryThatIsNoCorpus();
    const result = await runVkb(['embed', 'install', 'e5-large-trm-nl'], {
      workingDirectory,
      environment: { VKB_HOME: workingDirectory },
    });
    expect(result.standardError).toContain('No such embedding model');
    expect(result.standardError).not.toContain('No vkb working directory found');
  });

  test('status prints the machine state and no configured-model line', async () => {
    const workingDirectory = await directoryThatIsNoCorpus();
    const result = await runVkb(['embed', 'status'], {
      workingDirectory,
      environment: { VKB_HOME: workingDirectory },
    });
    expect(result.exitCode).toBe(0);
    expect(result.standardOutput).toContain('Models directory:');
    for (const modelId of Object.keys(EMBEDDING_MODELS)) expect(result.standardOutput).toContain(modelId);
    expect(result.standardOutput).not.toContain('Configured model');
    expect(result.standardOutput.split('\n').filter((line) => line.startsWith('*'))).toEqual([]);
  });
});
