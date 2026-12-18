/**
 * `vkb init`'s labelling question and the first processing pass it decides, driven with a scripted
 * asker and a recording runner rather than a real `vkb init`. Pinned: which vkb commands run, in
 * what order, and the config each one finds.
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
import type { Asker }         from '../platform/Prompt';
import {
  DEFAULT_DENSE_RETRIEVAL_MODEL_ID,
  askLabelBeforeProcessing,
  runFirstProcessingPass,
  scaffoldWorkingDirectory,
} from './Init';

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

async function scratchWorkingDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'vkb-init-label-'));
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

async function withCollectedOutput<T>(body: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = [];
  const realLog = console.log;
  console.log = (...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); };
  try {
    return { result: await body(), lines };
  } finally {
    console.log = realLog;
  }
}

async function statedEmbeddingModel(workRoot: string): Promise<unknown> {
  const config = JSON.parse(await readFile(join(workRoot, '.vkb', 'config.json'), 'utf8')) as Record<string, unknown>;
  return config['embedding_model'];
}

interface RecordedVkbRun {
  arguments:            string[];
  statedEmbeddingModel: unknown;
}

/** Records each command and the config's `embedding_model` at that moment; answers with the given exit code. */
function recordingVkbRunner(exitCodeFor: (commandArguments: string[]) => number) {
  const recordedRuns: RecordedVkbRun[] = [];
  return {
    recordedRuns,
    runVkbSubcommand: async (workRoot: string, commandArguments: string[]) => {
      recordedRuns.push({ arguments: commandArguments, statedEmbeddingModel: await statedEmbeddingModel(workRoot) });
      return exitCodeFor(commandArguments);
    },
  };
}

/** A scaffolded corpus that answered yes to dense retrieval, as `runInit` writes first. */
async function scaffoldedCorpusWithDenseRetrieval(): Promise<string> {
  const workRoot = await scratchWorkingDirectory();
  scaffoldWorkingDirectory({ workRoot, corpusName: 'Example Agency', configOverrides: { embedding_model: DEFAULT_DENSE_RETRIEVAL_MODEL_ID } });
  return workRoot;
}

const EVERY_COMMAND_SUCCEEDS = () => 0;

describe('the labelling question vkb init asks', () => {
  test('is asked in the agreed words, on every stdin', async () => {
    const asker = scriptedAsker(['y']);
    await askLabelBeforeProcessing(asker);
    expect(asker.questionsAsked).toEqual([
      'Label documents before processing (mark folders or documents as ignored or data on the Labels tab of vkb open, then continue)? [y/N]',
    ]);
  });

  test('reads y as a yes and everything else — including no answer at all — as the default no', async () => {
    expect(await askLabelBeforeProcessing(scriptedAsker(['y']))).toBe(true);
    expect(await askLabelBeforeProcessing(scriptedAsker(['Y']))).toBe(true);
    expect(await askLabelBeforeProcessing(scriptedAsker(['n']))).toBe(false);
    expect(await askLabelBeforeProcessing(scriptedAsker([]))).toBe(false);
  });
});

describe('the first processing pass that answer decides', () => {
  test('answered y, the source is copied, labelled in vkb open, and only then synced in full', async () => {
    const workRoot = await scaffoldedCorpusWithDenseRetrieval();
    // The reader pressed Stop server and `vkb open` ended cleanly.
    const { recordedRuns, runVkbSubcommand } = recordingVkbRunner(EVERY_COMMAND_SUCCEEDS);
    const { result: failure } = await withCollectedOutput(() =>
      runFirstProcessingPass({ workRoot, labelBeforeProcessing: true, runVkbSubcommand }));

    expect(failure).toBeNull();
    expect(recordedRuns.map((run) => run.arguments)).toEqual([['sync', '--mirror-only'], ['open'], ['sync']]);
    // The dense answer is in the config before every command, so the full sync embeds the labelled set.
    expect(recordedRuns.map((run) => run.statedEmbeddingModel)).toEqual([
      DEFAULT_DENSE_RETRIEVAL_MODEL_ID,
      DEFAULT_DENSE_RETRIEVAL_MODEL_ID,
      DEFAULT_DENSE_RETRIEVAL_MODEL_ID,
    ]);
  });

  test('each of the three steps is announced with its own heading', async () => {
    const workRoot = await scaffoldedCorpusWithDenseRetrieval();
    const { runVkbSubcommand } = recordingVkbRunner(EVERY_COMMAND_SUCCEEDS);
    const { lines } = await withCollectedOutput(() =>
      runFirstProcessingPass({ workRoot, labelBeforeProcessing: true, runVkbSubcommand }));

    expect(lines).toEqual([
      '\n\x1b[1mCopying the source…\x1b[0m',
      '\n\x1b[1mLabelling — mark what to ignore on the Labels tab and commit, then press Stop server in the Operations panel to continue\x1b[0m',
      '\n\x1b[1mFirst sync…\x1b[0m',
    ]);
  });

  test('answered n, the pass is the single full sync it always was', async () => {
    const workRoot = await scaffoldedCorpusWithDenseRetrieval();
    const { recordedRuns, runVkbSubcommand } = recordingVkbRunner(EVERY_COMMAND_SUCCEEDS);
    const { result: failure, lines } = await withCollectedOutput(() =>
      runFirstProcessingPass({ workRoot, labelBeforeProcessing: false, runVkbSubcommand }));

    expect(failure).toBeNull();
    expect(recordedRuns.map((run) => run.arguments)).toEqual([['sync']]);
    expect(lines).toEqual(['\n\x1b[1mFirst sync…\x1b[0m']);
  });

  test('a labelling session ended with Ctrl-C is a finished step, and the sync follows it', async () => {
    const workRoot = await scaffoldedCorpusWithDenseRetrieval();
    // 128 + SIGINT: Ctrl-C in the terminal is an ordinary way to end labelling, not a failure.
    const { recordedRuns, runVkbSubcommand } = recordingVkbRunner((commandArguments) => (commandArguments[0] === 'open' ? 130 : 0));
    const { result: failure } = await withCollectedOutput(() =>
      runFirstProcessingPass({ workRoot, labelBeforeProcessing: true, runVkbSubcommand }));

    expect(failure).toBeNull();
    expect(recordedRuns.map((run) => run.arguments)).toEqual([['sync', '--mirror-only'], ['open'], ['sync']]);
  });

  test('a labelling session that failed outright stops init before anything is extracted', async () => {
    const workRoot = await scaffoldedCorpusWithDenseRetrieval();
    const { recordedRuns, runVkbSubcommand } = recordingVkbRunner((commandArguments) => (commandArguments[0] === 'open' ? 1 : 0));
    const { result: failure } = await withCollectedOutput(() =>
      runFirstProcessingPass({ workRoot, labelBeforeProcessing: true, runVkbSubcommand }));

    expect(failure?.step).toBe('label');
    // Never "run `vkb init` again": the working directory exists and the source is copied.
    expect(failure?.message).toContain('`vkb open` exited with code 1');
    expect(failure?.message).toContain('nothing has been extracted, carded or indexed yet');
    expect(failure?.message).toContain('run `bun install` in the vkb checkout');
    expect(failure?.message).toContain(`in ${workRoot}, run \`vkb open\``);
    expect(failure?.message).toContain('then run `vkb sync` there');
    expect(failure?.message).not.toContain('vkb init');
    expect(recordedRuns.map((run) => run.arguments)).toEqual([['sync', '--mirror-only'], ['open']]);
  });

  test('a copy that failed stops before the labelling screen is opened', async () => {
    const workRoot = await scaffoldedCorpusWithDenseRetrieval();
    const { recordedRuns, runVkbSubcommand } = recordingVkbRunner(() => 1);
    const { result: failure } = await withCollectedOutput(() =>
      runFirstProcessingPass({ workRoot, labelBeforeProcessing: true, runVkbSubcommand }));

    expect(failure?.step).toBe('copy');
    expect(recordedRuns.map((run) => run.arguments)).toEqual([['sync', '--mirror-only']]);
  });

  test('a full sync that failed is reported as it always was', async () => {
    const workRoot = await scaffoldedCorpusWithDenseRetrieval();
    const { runVkbSubcommand } = recordingVkbRunner(() => 1);
    const { result: failure } = await withCollectedOutput(() =>
      runFirstProcessingPass({ workRoot, labelBeforeProcessing: false, runVkbSubcommand }));

    expect(failure?.step).toBe('sync');
    expect(failure?.message).toBe('The first sync failed — fix the above and run `vkb sync` again.');
  });
});
