/**
 * `vkb init`'s dense-retrieval question and what an answer writes, with the machine's capability
 * passed in so the test says the same thing with or without `llama-server` and the model. The config
 * is written by the production scaffolder.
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
import { DEFAULTS }                                                                           from '../constants/CorpusDefaults';
import type { Asker }                                                                         from '../platform/Prompt';
import { DEFAULT_DENSE_RETRIEVAL_MODEL_ID, askDenseRetrievalOptIn, scaffoldWorkingDirectory } from './Init';

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

async function scratchWorkingDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'vkb-init-dense-'));
  temporaryDirectories.push(directory);
  return directory;
}

/** An asker that hands back the scripted answers in order, as the piped asker does. */
function scriptedAsker(answers: readonly string[]): Asker & { questionsAsked: string[] } {
  const questionsAsked: string[] = [];
  let answerIndex = 0;
  return {
    questionsAsked,
    ask: async (question, defaultValue = '') => {
      questionsAsked.push(question);
      return (answers[answerIndex++] ?? '').trim() || defaultValue;
    },
    close: () => {},
  };
}

async function withCollectedOutput(body: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const realLog = console.log;
  console.log = (...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); };
  try {
    await body();
  } finally {
    console.log = realLog;
  }
  return lines;
}

async function statedEmbeddingModel(workRoot: string): Promise<unknown> {
  const config = JSON.parse(await readFile(join(workRoot, '.vkb', 'config.json'), 'utf8')) as Record<string, unknown>;
  return config['embedding_model'];
}

const BOTH_HALVES_PRESENT = { embeddingToolFound: true, defaultModelInstalled: true };

describe('the dense-retrieval question vkb init asks', () => {
  test('is asked in the agreed words when the tool and the model are both on the machine', async () => {
    const asker = scriptedAsker(['y']);
    await withCollectedOutput(async () => {
      await askDenseRetrievalOptIn(asker, BOTH_HALVES_PRESENT);
    });
    expect(asker.questionsAsked).toEqual([
      'Enable dense retrieval for this corpus (fused into every vkb search and vkb coverage)? [y/N]',
    ]);
  });

  test('answered y, the corpus config states the default model', async () => {
    const workRoot = await scratchWorkingDirectory();
    const embeddingModelId = await askDenseRetrievalOptIn(scriptedAsker(['y']), BOTH_HALVES_PRESENT);
    expect(embeddingModelId).toBe(DEFAULT_DENSE_RETRIEVAL_MODEL_ID);
    scaffoldWorkingDirectory({ workRoot, corpusName: 'Example Agency', configOverrides: { embedding_model: embeddingModelId! } });
    expect(await statedEmbeddingModel(workRoot)).toBe('qwen3-embedding-0.6b');
  });

  test('answered n, or not answered at all, the corpus keeps the default of none', async () => {
    for (const answer of ['n', '']) {
      const workRoot = await scratchWorkingDirectory();
      const embeddingModelId = await askDenseRetrievalOptIn(scriptedAsker([answer]), BOTH_HALVES_PRESENT);
      expect(embeddingModelId).toBeNull();
      scaffoldWorkingDirectory({ workRoot, corpusName: 'Example Agency' });
      // Unstated in the file, which readers take as `none`.
      expect(await statedEmbeddingModel(workRoot)).toBeUndefined();
      expect(DEFAULTS.embedding_model).toBe('none');
    }
  });

  test('is not asked at all when either half is missing, and one pointer line is printed instead', async () => {
    for (const capability of [
      { embeddingToolFound: false, defaultModelInstalled: true },
      { embeddingToolFound: true, defaultModelInstalled: false },
      { embeddingToolFound: false, defaultModelInstalled: false },
    ]) {
      const asker = scriptedAsker(['y']);
      let embeddingModelId: string | null = 'not run';
      const printed = await withCollectedOutput(async () => {
        embeddingModelId = await askDenseRetrievalOptIn(asker, capability);
      });
      expect(asker.questionsAsked).toEqual([]);
      expect(embeddingModelId).toBeNull();
      expect(printed).toEqual([
        'Dense retrieval is off for this corpus — install llama.cpp and run `vkb embed install`, then '
        + '`vkb config set embedding_model qwen3-embedding-0.6b && vkb index`.',
      ]);
    }
  });
});
