// Through the real binary: the property is an ordering between steps of one `vkb sync` and a later
// command. Every test syncs, so the venv guard is the file's.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir }        from 'os';
import { dirname, join } from 'path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';

import { runVkb, type VkbCommandResult }           from '../../lib/tooling/dev/CliProcess';
import { pythonVenvIsAvailable, TEST_VENV_PYTHON } from '../../lib/tooling/dev/TestPythonVenv';

const PYTHON_IS_AVAILABLE = pythonVenvIsAvailable('SyncCommand.possibleMove.spec.ts', 'skipped the whole file');

// Four to six syncs a test, each spawning the extractor.
const SYNCING_TEST_TIMEOUT_MILLISECONDS = 240_000;

const KB_DIRECTORY = '02 - Knowledgebase';
/** Filed one folder down under the same basename — the commonest move there is. */
const OLD_PATH = 'Finance/Budget memo.docx';
const NEW_PATH = 'Finance/Archive/Budget memo.docx';
/** Where the old card sits, and where the new path puts a card too: same category, same basename. */
const OLD_CARD = 'summaries/Finance/Budget memo.json';
/** Words written in exactly one place each: the old text, the old card's prose, and the new text. */
const OLD_TEXT_WORD = 'kwartaalbegroting';
const OLD_CARD_WORD = 'zeppelinhangar';
const NEW_TEXT_WORD = 'herzieningsronde';

const WRITE_DOCX_PROGRAM = [
  'import sys',
  'from docx import Document',
  'document = Document()',
  'document.add_paragraph(sys.argv[2])',
  'document.save(sys.argv[1])',
].join('\n');

let temporaryRoot = '';
let workRoot = '';
let vkbHome = '';
let sourceRoot = '';

/** `VKB_TEST_SKIP_RENDERING`, because nothing here opens a rendered page. */
function runVkbInCorpus(commandArguments: readonly string[], stdin?: string): Promise<VkbCommandResult> {
  return runVkb(commandArguments, {
    workingDirectory: workRoot,
    environment:      { VKB_HOME: vkbHome, VKB_TEST_SKIP_RENDERING: '1' },
    ...(stdin === undefined ? {} : { stdin }),
  });
}

function knowledgeBasePath(...segments: string[]): string {
  return join(workRoot, KB_DIRECTORY, ...segments);
}

function writeSourceDocument(relativePath: string, text: string): void {
  const absolutePath = join(sourceRoot, relativePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  const written = Bun.spawnSync([TEST_VENV_PYTHON, '-c', WRITE_DOCX_PROGRAM, absolutePath, text]);
  if ((written.exitCode ?? 1) !== 0) throw new Error(`fixture .docx generation failed: ${written.stderr.toString()}`);
}

async function expectSuccess(commandArguments: readonly string[], stdin?: string): Promise<VkbCommandResult> {
  const result = await runVkbInCorpus(commandArguments, stdin);
  expect(result.exitCode, `vkb ${commandArguments.join(' ')}\n${result.standardOutput}\n${result.standardError}`).toBe(0);
  return result;
}

/** Fill a card's prose, so the checkpoint has no stub to refuse over. */
function fillCard(cardPath: string, prose: string, options: { restamp?: boolean } = {}): Promise<VkbCommandResult> {
  const patch = JSON.stringify({ purpose: `${prose}.`, keyPoints: `- ${prose} (page 1).` });
  return expectSuccess(['card', 'fill', cardPath, ...(options.restamp ? ['--restamp'] : [])], patch);
}

/** Every card naming `documentPath` as a source, as `summaries/…` paths. */
function cardsNaming(documentPath: string): string[] {
  const summariesRoot = knowledgeBasePath('summaries');
  if (!existsSync(summariesRoot)) return [];
  return (readdirSync(summariesRoot, { recursive: true }) as string[])
    .filter((relativePath) => relativePath.endsWith('.json'))
    .filter((relativePath) => {
      const card = JSON.parse(readFileSync(join(summariesRoot, relativePath), 'utf8')) as { sources: string[] };
      return card.sources.includes(documentPath);
    })
    .map((relativePath) => `summaries/${relativePath.split('\\').join('/')}`)
    .sort();
}

interface IndexOnDisk {
  documentFrequencies: Record<string, number>;
  chunks:              { doc: string; anchor: string }[];
}

function indexOnDisk(): IndexOnDisk {
  return JSON.parse(readFileSync(knowledgeBasePath('index', 'bm25.json'), 'utf8')) as IndexOnDisk;
}

/** One carded document, synced, then moved one folder down, edited, and synced again; returns that second sync. */
async function syncAfterMoveAndEdit(): Promise<VkbCommandResult> {
  writeSourceDocument(OLD_PATH, `The memo sets out the ${OLD_TEXT_WORD} for the example agency.`);
  await expectSuccess(['sync']);
  await fillCard(OLD_CARD, `The memo budgets the ${OLD_CARD_WORD} of the example agency`);

  rmSync(join(sourceRoot, OLD_PATH));
  writeSourceDocument(NEW_PATH, `The memo, revised in the ${NEW_TEXT_WORD}, sets out the budget for the example agency.`);
  return expectSuccess(['sync']);
}

beforeEach(async () => {
  if (!PYTHON_IS_AVAILABLE) return;
  temporaryRoot = mkdtempSync(join(tmpdir(), 'vkb-possible-move-test-'));
  workRoot = join(temporaryRoot, 'work');
  vkbHome = join(temporaryRoot, 'home');
  sourceRoot = join(temporaryRoot, 'source');
  mkdirSync(sourceRoot, { recursive: true });
  mkdirSync(join(workRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(workRoot, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Possible move test corpus', content_language: 'nl' }, null, 2),
  );
  expect((await runVkbInCorpus(['config', 'set-source', sourceRoot])).exitCode).toBe(0);
});

afterEach(() => {
  if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('vkb sync and a deletion paired as a possible move + edit', () => {
  test(
    'holds the old card and extraction, and search serves neither',
    async () => {
      const pairingSync = await syncAfterMoveAndEdit();
      expect(pairingSync.standardOutput, 'the pair is named as the reason').toContain(`${OLD_PATH}  →  ${NEW_PATH}`);

      expect(cardsNaming(OLD_PATH), 'the card `vkb card move` needs is still there').toEqual([OLD_CARD]);
      expect(readFileSync(knowledgeBasePath(OLD_CARD), 'utf8'), 'with its prose').toContain(OLD_CARD_WORD);
      expect(existsSync(knowledgeBasePath('_extracted', OLD_PATH, 'text.txt')), 'and the extraction to compare it against').toBe(true);

      // Read off the index file, since a search may rebuild the index and answer from its own build.
      const index = indexOnDisk();
      expect(index.chunks.filter((chunk) => chunk.doc === OLD_PATH), 'no chunk of the deleted document, card or text').toEqual([]);
      expect(Object.keys(index.documentFrequencies), 'not a word of its text').not.toContain(OLD_TEXT_WORD);
      expect(Object.keys(index.documentFrequencies), 'nor of its card').not.toContain(OLD_CARD_WORD);
      // The control: the new version is in the index.
      expect(Object.keys(index.documentFrequencies)).toContain(NEW_TEXT_WORD);

      const searchForTheOldText = await runVkbInCorpus(['search', OLD_TEXT_WORD, '--json']);
      expect(searchForTheOldText.standardOutput, 'and a search does not name it').not.toContain(OLD_PATH);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    '`vkb card move` then adopts the card, and the old extraction goes with the round',
    async () => {
      await syncAfterMoveAndEdit();
      const scaffoldsOfTheNewDocument = cardsNaming(NEW_PATH);
      expect(scaffoldsOfTheNewDocument, 'sync scaffolded the "new" document under a disambiguated name').toHaveLength(1);
      expect(scaffoldsOfTheNewDocument[0]).not.toBe(OLD_CARD);

      await expectSuccess(['card', 'move', OLD_PATH, NEW_PATH]);

      expect(cardsNaming(NEW_PATH)).toEqual([OLD_CARD]);
      expect(cardsNaming(OLD_PATH)).toEqual([]);
      const adopted = JSON.parse(readFileSync(knowledgeBasePath(OLD_CARD), 'utf8')) as { sourceVersion: unknown; keyPoints: string };
      expect(adopted.sourceVersion).toBe('adopted');
      expect(adopted.keyPoints).toContain(OLD_CARD_WORD);

      await expectSuccess(['sync']);
      expect(existsSync(knowledgeBasePath('_extracted', OLD_PATH)), 'kept until the round is closed').toBe(true);

      await fillCard(OLD_CARD, 'The revised memo budgets the example agency', { restamp: true });
      await expectSuccess(['new', '--done']);
      await expectSuccess(['sync']);

      expect(existsSync(knowledgeBasePath('_extracted', OLD_PATH)), 'the old extraction is gone').toBe(false);
      expect(cardsNaming(NEW_PATH), 'and the adopted card is untouched').toEqual([OLD_CARD]);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'the first sync after the checkpoint removes what the pair held, when nobody moved the card',
    async () => {
      await syncAfterMoveAndEdit();

      // Still held with no event of its own: the pairing is read from the review window, not this run.
      const quietSync = await expectSuccess(['sync']);
      expect(quietSync.standardOutput).toContain(`${OLD_PATH}  →  ${NEW_PATH}`);
      expect(cardsNaming(OLD_PATH), 'still held on a sync that saw no change').toEqual([OLD_CARD]);
      expect(existsSync(knowledgeBasePath('_extracted', OLD_PATH, 'text.txt'))).toBe(true);

      const [scaffoldOfTheNewDocument] = cardsNaming(NEW_PATH);
      await fillCard(scaffoldOfTheNewDocument!, 'The revised memo budgets the example agency');
      await expectSuccess(['new', '--done']);
      const releasingSync = await expectSuccess(['sync']);

      expect(cardsNaming(OLD_PATH), 'the card goes').toEqual([]);
      expect(existsSync(knowledgeBasePath(OLD_CARD))).toBe(false);
      expect(existsSync(knowledgeBasePath('_extracted', OLD_PATH)), 'and the extraction with it').toBe(false);
      expect(releasingSync.standardOutput, 'with nothing held any more').not.toContain('Keeping');
      expect(cardsNaming(NEW_PATH), 'the new document keeps its own card').toEqual([scaffoldOfTheNewDocument!]);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );
});
