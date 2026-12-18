// Through the real binary: each property is an ordering between steps of one `vkb sync`, or a sync and
// a later command. Every test syncs, so the venv guard is the file's.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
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

const PYTHON_IS_AVAILABLE = pythonVenvIsAvailable('SyncCommand.deletionHold.spec.ts', 'skipped the whole file');

// Three to five syncs a test, each spawning the extractor.
const SYNCING_TEST_TIMEOUT_MILLISECONDS = 240_000;

const KB_DIRECTORY = '02 - Knowledgebase';
// Kept by every corpus here: the mirror refuses to empty a mount, and the checkpoint refuses over a scaffold.
const BASELINE_PATH = 'Other/Notulen overleg.docx';
const BASELINE_CARD = 'summaries/Other/Notulen overleg.json';

/** Words written in exactly one place each, so finding one can only mean that place was read. */
const OLD_TEXT_WORD = 'kwartaalbegroting';
const OLD_CARD_WORD = 'zeppelinhangar';
const NEW_TEXT_WORD = 'herzieningsronde';

const WRITE_DOCX_PROGRAM = [
  'import sys',
  'from docx import Document',
  'document = Document()',
  'for paragraph in sys.argv[2:]:',
  '    document.add_paragraph(paragraph)',
  'document.save(sys.argv[1])',
].join('\n');

/** A `.docx` holding one paragraph and one drawn picture — the same picture every time it is written. */
const WRITE_DOCX_WITH_PICTURE_PROGRAM = [
  'import io, sys',
  'from docx import Document',
  'from docx.shared import Inches',
  'from PIL import Image, ImageDraw',
  'image = Image.new("RGB", (600, 400), "white")',
  'ImageDraw.Draw(image).rectangle([50, 50, 550, 350], outline="black", width=5)',
  'buffer = io.BytesIO()',
  'image.save(buffer, "PNG")',
  'buffer.seek(0)',
  'document = Document()',
  'document.add_paragraph(sys.argv[2])',
  'document.add_picture(buffer, width=Inches(6))',
  'document.save(sys.argv[1])',
].join('\n');

const WRITE_PPTX_PROGRAM = [
  'import sys',
  'from pptx import Presentation',
  'presentation = Presentation()',
  'slide = presentation.slides.add_slide(presentation.slide_layouts[5])',
  'slide.shapes.title.text = sys.argv[2]',
  'presentation.save(sys.argv[1])',
].join('\n');

/** Whether the temporary directory's filesystem folds case (APFS and NTFS by default; ext4 does not). */
function fileSystemFoldsCase(): boolean {
  const probeDirectory = mkdtempSync(join(tmpdir(), 'vkb-case-probe-'));
  try {
    writeFileSync(join(probeDirectory, 'Case-Probe'), '');
    return existsSync(join(probeDirectory, 'case-probe'));
  } finally {
    rmSync(probeDirectory, { recursive: true, force: true });
  }
}
const FILE_SYSTEM_FOLDS_CASE = PYTHON_IS_AVAILABLE && fileSystemFoldsCase();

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

function writeSourceFile(program: string, relativePath: string, texts: string[]): void {
  const absolutePath = join(sourceRoot, relativePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  const written = Bun.spawnSync([TEST_VENV_PYTHON, '-c', program, absolutePath, ...texts]);
  if ((written.exitCode ?? 1) !== 0) throw new Error(`fixture generation failed: ${written.stderr.toString()}`);
}

function writeSourceDocument(relativePath: string, ...paragraphs: string[]): void {
  writeSourceFile(WRITE_DOCX_PROGRAM, relativePath, paragraphs);
}

function removeSourceDocument(relativePath: string): void {
  rmSync(join(sourceRoot, relativePath));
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

interface CardOnDisk {
  sources:       string[];
  sourceVersion: number | 'adopted' | null;
  purpose:       string;
}

/** Every card naming `documentPath` in either Unicode composition, as `summaries/…` paths — sorted. */
function cardsNaming(documentPath: string): string[] {
  const summariesRoot = knowledgeBasePath('summaries');
  if (!existsSync(summariesRoot)) return [];
  const wanted = documentPath.normalize('NFC');
  return (readdirSync(summariesRoot, { recursive: true }) as string[])
    .filter((relativePath) => relativePath.endsWith('.json'))
    .filter((relativePath) => readCard(`summaries/${relativePath}`).sources.some((source) => source.normalize('NFC') === wanted))
    .map((relativePath) => `summaries/${relativePath.split('\\').join('/')}`)
    .sort();
}

function readCard(cardPath: string): CardOnDisk {
  return JSON.parse(readFileSync(knowledgeBasePath(cardPath), 'utf8')) as CardOnDisk;
}

function indexVocabulary(): string[] {
  const index = JSON.parse(readFileSync(knowledgeBasePath('index', 'bm25.json'), 'utf8')) as { documentFrequencies: Record<string, number> };
  return Object.keys(index.documentFrequencies);
}

/** The baseline document synced and carded, so every test starts from a corpus that can checkpoint. */
async function syncWithBaseline(): Promise<VkbCommandResult> {
  writeSourceDocument(BASELINE_PATH, 'Notulen van het overleg over de planning.');
  const firstSync = await expectSuccess(['sync']);
  if (JSON.parse(readFileSync(knowledgeBasePath(BASELINE_CARD), 'utf8')).purpose === '') {
    await fillCard(BASELINE_CARD, 'The minutes record the planning meeting');
  }
  return firstSync;
}

beforeEach(async () => {
  if (!PYTHON_IS_AVAILABLE) return;
  temporaryRoot = mkdtempSync(join(tmpdir(), 'vkb-deletion-hold-test-'));
  workRoot = join(temporaryRoot, 'work');
  vkbHome = join(temporaryRoot, 'home');
  sourceRoot = join(temporaryRoot, 'source');
  mkdirSync(sourceRoot, { recursive: true });
  mkdirSync(join(workRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(workRoot, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Deletion hold test corpus', content_language: 'nl' }, null, 2),
  );
  expect((await runVkbInCorpus(['config', 'set-source', sourceRoot])).exitCode).toBe(0);
});

afterEach(() => {
  if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('vkb sync holds every deletion in the review window', () => {
  test(
    'a deletion nothing pairs keeps its card and extraction until the checkpoint',
    async () => {
      const THREE = 'Finance/three.docx';
      const FIVE = 'Finance/five.docx';
      await syncWithBaseline();
      writeSourceDocument(THREE, `Eerste alinea over de ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard('summaries/Finance/three.json', `The memo budgets the ${OLD_CARD_WORD}`);

      // The same document plus one paragraph, under a name nothing pairs with the old one.
      removeSourceDocument(THREE);
      writeSourceDocument(FIVE, `Eerste alinea over de ${OLD_TEXT_WORD}.`, 'Tweede alinea.');
      const holdingSync = await expectSuccess(['sync']);

      expect(holdingSync.standardOutput, 'not a possible move: the names are not alike').not.toContain('Possible move');
      expect(holdingSync.standardOutput).toContain(`${THREE}  (card, extraction)`);
      expect(cardsNaming(THREE), 'the card stays').toEqual(['summaries/Finance/three.json']);
      expect(readCard('summaries/Finance/three.json').purpose).toContain(OLD_CARD_WORD);
      expect(existsSync(knowledgeBasePath('_extracted', THREE, 'text.txt')), 'and the extraction').toBe(true);
      expect(indexVocabulary(), 'held is not searchable').not.toContain(OLD_CARD_WORD);

      const [scaffoldOfFive] = cardsNaming(FIVE);
      await fillCard(scaffoldOfFive!, 'The memo, now with a second paragraph');
      await expectSuccess(['new', '--done']);
      const releasingSync = await expectSuccess(['sync']);

      expect(cardsNaming(THREE), 'the first sync after the checkpoint removes the card').toEqual([]);
      expect(existsSync(knowledgeBasePath('_extracted', THREE)), 'and the extraction').toBe(false);
      expect(releasingSync.standardOutput).not.toContain('Keeping');
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'a deletion synced a run before its new counterpart still has the card `vkb card move` adopts',
    async () => {
      const OLD_PATH = 'Finance/Budget memo.docx';
      const NEW_PATH = 'Finance/Archive/Budget memo.docx';
      await syncWithBaseline();
      writeSourceDocument(OLD_PATH, `The memo sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard('summaries/Finance/Budget memo.json', `The memo budgets the ${OLD_CARD_WORD}`);

      removeSourceDocument(OLD_PATH);
      await expectSuccess(['sync']);
      writeSourceDocument(NEW_PATH, `The memo, revised in the ${NEW_TEXT_WORD}.`);
      const pairingSync = await expectSuccess(['sync']);
      expect(pairingSync.standardOutput, 'the hint names the pair').toContain(`${OLD_PATH}  →  ${NEW_PATH}`);

      await expectSuccess(['card', 'move', OLD_PATH, NEW_PATH]);
      expect(cardsNaming(NEW_PATH)).toEqual(['summaries/Finance/Budget memo.json']);
      expect(readCard('summaries/Finance/Budget memo.json').sourceVersion).toBe('adopted');
      expect(readCard('summaries/Finance/Budget memo.json').purpose).toContain(OLD_CARD_WORD);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'an unfilled scaffold of a deleted document goes at once, so it cannot hold the checkpoint',
    async () => {
      const UNREAD = 'Finance/Unread memo.docx';
      await syncWithBaseline();
      writeSourceDocument(UNREAD, `The memo sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);

      removeSourceDocument(UNREAD);
      const deletingSync = await expectSuccess(['sync']);
      expect(cardsNaming(UNREAD), 'nothing to adopt, so nothing held').toEqual([]);
      expect(deletingSync.standardOutput, 'the extraction is held all the same').toContain(`${UNREAD}  (extraction)`);

      // Held, the stub would be refused as `card-is-stub` by the one command that releases the hold.
      await expectSuccess(['new', '--done']);
      await expectSuccess(['sync']);
      expect(existsSync(knowledgeBasePath('_extracted', UNREAD))).toBe(false);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'a held card on a path another document then moves onto is adopted, not left current',
    async () => {
      const HELD_PATH = 'Finance/Budget memo.docx';
      const ARCHIVE_PATH = 'Finance/Archive/Budget memo.docx';
      const HELD_CARD = 'summaries/Finance/Budget memo.json';
      await syncWithBaseline();
      writeSourceDocument(HELD_PATH, `The memo sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard(HELD_CARD, `The memo budgets the ${OLD_CARD_WORD}`);

      // Moved to the archive and edited: a held deletion, and a new document with a card of its own.
      removeSourceDocument(HELD_PATH);
      writeSourceDocument(ARCHIVE_PATH, `The memo, revised in the ${NEW_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      const [archiveCard] = cardsNaming(ARCHIVE_PATH);
      await fillCard(archiveCard!, 'The revised memo budgets the example agency');

      // Moved back unchanged: py/sync.py renames the archive record onto the held path.
      mkdirSync(dirname(join(sourceRoot, HELD_PATH)), { recursive: true });
      copyFileSync(join(sourceRoot, ARCHIVE_PATH), join(sourceRoot, HELD_PATH));
      removeSourceDocument(ARCHIVE_PATH);
      const returningSync = await expectSuccess(['sync']);
      expect(returningSync.standardOutput).toContain(`[RENAMED] ${ARCHIVE_PATH} → ${HELD_PATH}`);
      expect(returningSync.standardOutput, 'the retirement is reported').toContain(`${HELD_CARD} — ${HELD_PATH} (renamed from ${ARCHIVE_PATH}): stamped "adopted"`);

      expect(readCard(HELD_CARD).sourceVersion).toBe('adopted');
      expect(readCard(HELD_CARD).purpose, 'the prose is kept').toContain(OLD_CARD_WORD);
      const lint = await runVkbInCorpus(['lint']);
      expect(lint.standardOutput).toContain('Finance/Budget memo.json: adopted');
      expect((await runVkbInCorpus(['new', '--done'])).exitCode, 'and the checkpoint refuses until it is re-read').not.toBe(0);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'a document replaced by one named in the other Unicode composition is live, extracted afresh and searchable',
    async () => {
      const DECOMPOSED = 'Finance/Café memo.docx'.normalize('NFD');
      const COMPOSED = 'Finance/Café memo.docx'.normalize('NFC');
      await syncWithBaseline();
      writeSourceDocument(DECOMPOSED, `The memo sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      const [cardOfTheOldDocument] = cardsNaming(DECOMPOSED);
      await fillCard(cardOfTheOldDocument!, `The memo budgets the ${OLD_CARD_WORD}`);

      removeSourceDocument(DECOMPOSED);
      writeSourceDocument(COMPOSED, `The memo, revised in the ${NEW_TEXT_WORD}, sets out the budget.`);
      await expectSuccess(['sync']);

      // Twice: the defect removed the live document's folder on every run.
      for (const run of ['the replacing sync', 'the sync after it']) {
        if (run === 'the sync after it') await expectSuccess(['sync']);
        const liveText = readFileSync(knowledgeBasePath('_extracted', COMPOSED, 'text.txt'), 'utf8');
        expect(liveText, `${run}: the extraction is the new document's`).toContain(NEW_TEXT_WORD);
        expect(liveText).not.toContain(OLD_TEXT_WORD);
        expect(indexVocabulary(), `${run}: and it is searchable`).toContain(NEW_TEXT_WORD);
        expect(indexVocabulary()).not.toContain(OLD_TEXT_WORD);
      }
      expect(readCard(cardOfTheOldDocument!).sourceVersion).toBe('adopted');
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test.skipIf(!FILE_SYSTEM_FOLDS_CASE)(
    'a case-only move + edit extracts the new document, keeps the old card for `vkb card move`, and never sweeps the live folder',
    async () => {
      const OLD_PATH = 'Finance/Budget memo.docx';
      const NEW_PATH = 'Finance/budget memo.docx';
      await syncWithBaseline();
      writeSourceDocument(OLD_PATH, `The memo sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard('summaries/Finance/Budget memo.json', `The memo budgets the ${OLD_CARD_WORD}`);

      removeSourceDocument(OLD_PATH);
      writeSourceDocument(NEW_PATH, `The memo, revised in the ${NEW_TEXT_WORD}, sets out the budget.`);
      const movingSync = await expectSuccess(['sync']);

      // One folder for both names on this filesystem.
      const liveText = (): string => readFileSync(knowledgeBasePath('_extracted', NEW_PATH, 'text.txt'), 'utf8');
      expect(liveText()).toContain(NEW_TEXT_WORD);
      expect(liveText()).not.toContain(OLD_TEXT_WORD);
      expect(movingSync.standardOutput, 'the folder is the live document\'s, so only the card is held').toContain(`${OLD_PATH}  (card)`);

      await expectSuccess(['card', 'move', OLD_PATH, NEW_PATH]);
      expect(cardsNaming(NEW_PATH), 'one card, the old one, under the new spelling').toEqual(['summaries/Finance/budget memo.json']);
      await fillCard('summaries/Finance/budget memo.json', 'The revised memo budgets the example agency', { restamp: true });
      await expectSuccess(['new', '--done']);
      await expectSuccess(['sync']);

      expect(liveText(), 'the live extraction survives the release').toContain(NEW_TEXT_WORD);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'an index an earlier vkb left, still serving a held deletion, is rebuilt by a sync with nothing to do',
    async () => {
      const HELD_PATH = 'Finance/three.docx';
      await syncWithBaseline();
      writeSourceDocument(HELD_PATH, `Eerste alinea over de ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard('summaries/Finance/three.json', `The memo budgets the ${OLD_CARD_WORD}`);
      // Built while the document was live, standing in for an index an older vkb left.
      const indexFile = knowledgeBasePath('index', 'bm25.json');
      const indexFromBefore = readFileSync(indexFile, 'utf8');
      expect(indexVocabulary()).toContain(OLD_TEXT_WORD);

      removeSourceDocument(HELD_PATH);
      await expectSuccess(['sync']);
      writeFileSync(indexFile, indexFromBefore);

      const quietSync = await expectSuccess(['sync']);
      expect(quietSync.standardOutput).toContain('Search index rebuilt');
      expect(indexVocabulary(), 'not a word of the held document').not.toContain(OLD_TEXT_WORD);
      expect(indexVocabulary()).not.toContain(OLD_CARD_WORD);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    '`vkb context` leaves a held document out of its sweep, and `--anchor` still reads it',
    async () => {
      const HELD_DECK = 'Finance/Budget deck.pptx';
      await syncWithBaseline();
      // The same word in a live document, so an empty sweep cannot pass for an excluding one.
      writeSourceDocument('Other/Planning.docx', `De planning noemt de ${OLD_TEXT_WORD}.`);
      writeSourceFile(WRITE_PPTX_PROGRAM, HELD_DECK, [`The deck shows the ${OLD_TEXT_WORD}.`]);
      await expectSuccess(['sync']);
      for (const cardPath of [...cardsNaming(HELD_DECK), ...cardsNaming('Other/Planning.docx')]) await fillCard(cardPath, 'A reading');

      removeSourceDocument(HELD_DECK);
      await expectSuccess(['sync']);
      expect(existsSync(knowledgeBasePath('_extracted', HELD_DECK, 'text.txt')), 'the deck is held').toBe(true);

      const sweep = JSON.parse((await expectSuccess(['context', OLD_TEXT_WORD, '--json'])).standardOutput) as { hits: { documentPath: string }[] };
      expect(sweep.hits.map((hit) => hit.documentPath)).toEqual(['Other/Planning.docx']);

      const slice = JSON.parse((await expectSuccess(['context', '--anchor', 'slide 1', HELD_DECK, '--json'])).standardOutput) as { found: boolean; text: string };
      expect(slice.found).toBe(true);
      expect(slice.text).toContain(OLD_TEXT_WORD);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'a card moved onto a document that is then deleted does not hold the checkpoint for good',
    async () => {
      const ORIGINAL = 'Finance/Alpha memo.docx';
      const ADOPTER = 'Finance/Bravo memo.docx';
      await syncWithBaseline();
      writeSourceDocument(ORIGINAL, `The memo sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard('summaries/Finance/Alpha memo.json', `The memo budgets the ${OLD_CARD_WORD}`);
      await expectSuccess(['new', '--done']);

      removeSourceDocument(ORIGINAL);
      writeSourceDocument(ADOPTER, `The memo, revised in the ${NEW_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await expectSuccess(['card', 'move', ORIGINAL, ADOPTER]);
      const [adoptedCard] = cardsNaming(ADOPTER);
      expect(readCard(adoptedCard!).sourceVersion).toBe('adopted');

      // Deleted before its card was re-read: it cannot be restamped, and sync holds it because it holds prose.
      removeSourceDocument(ADOPTER);
      await expectSuccess(['sync']);
      expect(cardsNaming(ADOPTER), 'held until the checkpoint').toEqual([adoptedCard!]);

      await expectSuccess(['new', '--done']);
      await expectSuccess(['sync']);
      expect(cardsNaming(ADOPTER)).toEqual([]);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'a rename away and a new document under the other composition of the name leave the moved card current',
    async () => {
      const DECOMPOSED = 'Finance/Café.docx'.normalize('NFD');
      const COMPOSED = 'Finance/Café.docx'.normalize('NFC');
      const RENAMED = 'Finance/Other.docx';
      await syncWithBaseline();
      writeSourceDocument(DECOMPOSED, `Coffee notes about the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      const [cardOfTheCoffeeNotes] = cardsNaming(DECOMPOSED);
      await fillCard(cardOfTheCoffeeNotes!, `The notes describe the ${OLD_CARD_WORD}`);

      // One sync: the same bytes renamed away, and a different document arriving under the old name.
      renameSync(join(sourceRoot, DECOMPOSED), join(sourceRoot, RENAMED));
      writeSourceDocument(COMPOSED, `A different menu, priced in the ${NEW_TEXT_WORD}.`);
      const sync = await expectSuccess(['sync']);
      expect(sync.standardOutput).toContain(`[RENAMED] ${DECOMPOSED} → ${RENAMED}`);

      const [cardOfTheRenamedNotes] = cardsNaming(RENAMED);
      expect(readCard(cardOfTheRenamedNotes!).purpose).toContain(OLD_CARD_WORD);
      expect(readCard(cardOfTheRenamedNotes!).sourceVersion).toBe(1);
      expect(sync.standardOutput).not.toContain('stamped "adopted"');
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test.skipIf(!FILE_SYSTEM_FOLDS_CASE)(
    'a case-only move + edit keeps the picture descriptions and the predecessor an ordinary edit keeps',
    async () => {
      const OLD_PATH = 'Finance/Budget memo.docx';
      const NEW_PATH = 'Finance/budget memo.docx';
      await syncWithBaseline();
      writeSourceFile(WRITE_DOCX_WITH_PICTURE_PROGRAM, OLD_PATH, [`The memo sets out the ${OLD_TEXT_WORD}.`]);
      await expectSuccess(['sync']);
      await fillCard('summaries/Finance/Budget memo.json', `The memo budgets the ${OLD_CARD_WORD}`);
      const sidecar = JSON.parse(readFileSync(knowledgeBasePath('_extracted', OLD_PATH, 'meta.json'), 'utf8')) as {
        units: { pictureRecords?: { sha256: string }[] }[];
      };
      const [pictureKey] = sidecar.units.flatMap((unit) => unit.pictureRecords ?? []).map((record) => record.sha256);
      expect(pictureKey, 'the fixture places a picture').toBeDefined();
      const description = {
        kind: 'chart', description: 'A boxed chart of the example agency budget.', text: 'CHART', describedFrom: 'bytes' 
      };
      await expectSuccess(['picture', 'fill', pictureKey!], JSON.stringify(description));

      removeSourceDocument(OLD_PATH);
      writeSourceFile(WRITE_DOCX_WITH_PICTURE_PROGRAM, NEW_PATH, [`The memo, revised in the ${NEW_TEXT_WORD}.`]);
      await expectSuccess(['sync']);

      expect(readFileSync(knowledgeBasePath('_extracted', NEW_PATH, 'text.txt'), 'utf8'), 'extracted afresh').toContain(NEW_TEXT_WORD);
      expect(existsSync(knowledgeBasePath('_extracted', NEW_PATH, 'pictures', `${pictureKey!}.json`)), 'the description kept').toBe(true);
      expect(readFileSync(knowledgeBasePath('_extracted', NEW_PATH, 'previous.v1.txt'), 'utf8'), 'and the predecessor').toContain(OLD_TEXT_WORD);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test.skipIf(!FILE_SYSTEM_FOLDS_CASE)(
    'a document whose parent folder changed case and was edited is searchable under its new name',
    async () => {
      const OLD_PATH = 'Budget/Plan.docx';
      const NEW_PATH = 'budget/Plan.docx';
      await syncWithBaseline();
      writeSourceDocument(OLD_PATH, `The plan sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard('summaries/Budget/Plan.json', `The plan budgets the ${OLD_CARD_WORD}`);

      // Renamed by case alone, through a third name, as a file manager does it.
      renameSync(join(sourceRoot, 'Budget'), join(sourceRoot, 'budget-renaming'));
      renameSync(join(sourceRoot, 'budget-renaming'), join(sourceRoot, 'budget'));
      writeSourceDocument(NEW_PATH, `The plan, revised in the ${NEW_TEXT_WORD}.`);
      await expectSuccess(['sync']);

      // The extraction folder keeps its old spelling, which is the deleted record's name.
      const index = JSON.parse(readFileSync(knowledgeBasePath('index', 'bm25.json'), 'utf8')) as { chunks: { doc: string }[] };
      expect(indexVocabulary(), 'the live text is searchable').toContain(NEW_TEXT_WORD);
      expect(index.chunks.some((chunk) => chunk.doc === NEW_PATH), 'under the live name').toBe(true);
      expect(index.chunks.some((chunk) => chunk.doc === OLD_PATH), 'and not under the deleted one').toBe(false);
      expect(indexVocabulary(), 'while the held card of the deleted document stays unsearchable').not.toContain(OLD_CARD_WORD);

      const sweep = JSON.parse((await expectSuccess(['context', NEW_TEXT_WORD, '--json'])).standardOutput) as { hits: { documentPath: string }[] };
      expect(sweep.hits.map((hit) => hit.documentPath)).toEqual([NEW_PATH]);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );
});

/** The line the content guard opens with when exactly one deletion is kept over surviving content. */
const GUARD_HEADLINE = 'Keeping 1 deleted document(s) whose content is still in the working copy:';

/** A `whitelist` labels file: only the paths named `data` are in scope at all. */
function writeWhitelistLabels(labels: Record<string, string>): void {
  writeFileSync(
    join(workRoot, '.vkb', 'labels.json'),
    JSON.stringify({
      mode: 'whitelist', labels, reliabilityMode: 'opt-out', reliability: {} 
    }, null, 2),
  );
}

describe.skipIf(!PYTHON_IS_AVAILABLE)('vkb sync keeps a deletion whose content is still in the working copy', () => {
  test(
    'a rename an exact `data` label could not follow keeps its card and extraction, names where the content went, and lets go once a card reads it',
    async () => {
      const OLD_PATH = 'Finance/Budget memo.docx';
      const NEW_PATH = 'Finance/Budget memo v2.docx';
      const OLD_CARD = 'summaries/Finance/Budget memo.json';
      const MOVED_CARD = 'summaries/Finance/Budget memo v2.json';
      // Whitelist, and the document's only `data` label is exact: the case the guard exists for.
      writeWhitelistLabels({ [BASELINE_PATH]: 'data', [OLD_PATH]: 'data' });
      await syncWithBaseline();
      writeSourceDocument(OLD_PATH, `The memo sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard(OLD_CARD, `The memo budgets the ${OLD_CARD_WORD}`);

      // The exact label does not follow the rename, so `py/sync.py` reports a deletion of a document still present.
      renameSync(join(sourceRoot, OLD_PATH), join(sourceRoot, NEW_PATH));
      const misclassifyingSync = await expectSuccess(['sync']);
      expect(misclassifyingSync.standardOutput, 'no rename was detected').toContain(`[DELETED] ${OLD_PATH}`);
      expect(misclassifyingSync.standardOutput).not.toContain('[RENAMED]');

      await expectSuccess(['new', '--done']);
      const guardedSync = await expectSuccess(['sync']);

      expect(guardedSync.standardOutput).toContain('Keeping 1 deleted document(s) whose content is still in the working copy:');
      expect(guardedSync.standardOutput).toContain(`  - ${OLD_PATH}  (card, extraction)  →  the same content is now at ${NEW_PATH}, which no card of this corpus reads`);
      expect(guardedSync.standardOutput, 'a card is kept, so the line names the command that carries it').toContain('`vkb card move "<old relpath>" "<new relpath>"`');
      expect(cardsNaming(OLD_PATH), 'the card is kept').toEqual([OLD_CARD]);
      expect(readCard(OLD_CARD).purpose, 'with its prose').toContain(OLD_CARD_WORD);
      expect(existsSync(knowledgeBasePath('_extracted', OLD_PATH, 'text.txt')), 'and so is the extraction').toBe(true);
      expect(indexVocabulary(), 'kept is not searchable, exactly as held is').not.toContain(OLD_CARD_WORD);

      writeWhitelistLabels({ [BASELINE_PATH]: 'data', [OLD_PATH]: 'data', [NEW_PATH]: 'data' });
      const arrivingSync = await expectSuccess(['sync']);
      expect(arrivingSync.standardOutput).toContain(`[NEW] ${NEW_PATH}`);
      expect(cardsNaming(OLD_PATH), 'and the card is still there for the command the line names').toEqual([OLD_CARD]);

      // `vkb card move` needs an active document, which is why the guard may not let go on liveness.
      await expectSuccess(['card', 'move', OLD_PATH, NEW_PATH]);
      expect(cardsNaming(NEW_PATH)).toEqual([MOVED_CARD]);
      expect(readCard(MOVED_CARD).purpose, 'the reading survived the whole round trip').toContain(OLD_CARD_WORD);

      const releasingSync = await expectSuccess(['sync']);
      expect(releasingSync.standardOutput, 'a card reads those bytes now, so nothing is kept').not.toContain('whose content is still in the working copy');
      expect(existsSync(knowledgeBasePath('_extracted', OLD_PATH)), 'and the old extraction goes').toBe(false);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'a document labelled ignored where it always was is swept, since nothing was misclassified',
    async () => {
      const IGNORED_PATH = 'Finance/Budget memo.docx';
      const ITS_CARD = 'summaries/Finance/Budget memo.json';
      writeWhitelistLabels({ [BASELINE_PATH]: 'data', [IGNORED_PATH]: 'data' });
      await syncWithBaseline();
      writeSourceDocument(IGNORED_PATH, `The memo sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard(ITS_CARD, `The memo budgets the ${OLD_CARD_WORD}`);
      await expectSuccess(['new', '--done']);

      // The label moves, not the file: the sweep is carrying out a decision, so the guard must not match it.
      writeWhitelistLabels({ [BASELINE_PATH]: 'data' });
      const ignoringSync = await expectSuccess(['sync']);

      expect(ignoringSync.standardOutput).not.toContain('whose content is still in the working copy');
      expect(cardsNaming(IGNORED_PATH)).toEqual([]);
      expect(existsSync(knowledgeBasePath('_extracted', IGNORED_PATH))).toBe(false);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  test(
    'a misclassified rename whose card was an unfilled scaffold keeps only the extraction, and is not told to move a card',
    async () => {
      const OLD_PATH = 'Finance/Budget memo.docx';
      const NEW_PATH = 'Finance/Budget memo v2.docx';
      writeWhitelistLabels({ [BASELINE_PATH]: 'data', [OLD_PATH]: 'data' });
      await syncWithBaseline();
      // A scaffold holds nothing to adopt, so the sweep removes it whether the deletion is held or guarded.
      writeSourceDocument(OLD_PATH, `The memo sets out the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);

      renameSync(join(sourceRoot, OLD_PATH), join(sourceRoot, NEW_PATH));
      const misclassifyingSync = await expectSuccess(['sync']);
      expect(misclassifyingSync.standardOutput).toContain(`[DELETED] ${OLD_PATH}`);
      expect(cardsNaming(OLD_PATH), 'the unfilled scaffold goes at once').toEqual([]);

      await expectSuccess(['new', '--done']);
      const guardedSync = await expectSuccess(['sync']);

      expect(guardedSync.standardOutput).toContain('Keeping 1 deleted document(s) whose content is still in the working copy:');
      expect(guardedSync.standardOutput).toContain(`  - ${OLD_PATH}  (extraction)  →  the same content is now at ${NEW_PATH}, which no card of this corpus reads`);
      expect(guardedSync.standardOutput, 'there is no card to carry, so no command is named for carrying one').not.toContain('vkb card move');
      expect(existsSync(knowledgeBasePath('_extracted', OLD_PATH, 'text.txt')), 'the extraction is what is kept').toBe(true);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );

  // The guard demonstrably walks (for the misclassified rename), yet a long-cleared deletion whose bytes
  // reappear at an unlabelled path is never named.
  test(
    'a deletion this corpus cleared long ago is not re-reported when a copy of its bytes turns up, on a sync that does walk',
    async () => {
      const GONE_PATH = 'Finance/Withdrawn memo.docx';
      const ITS_CARD = 'summaries/Finance/Withdrawn memo.json';
      const UNLABELLED_COPY = 'Archive/Withdrawn memo.docx';
      // Keeps the guard walking on every later sync: a rename the exact `data` label cannot follow.
      const MISCLASSIFIED_PATH = 'Finance/Budget memo.docx';
      const MISCLASSIFIED_CARD = 'summaries/Finance/Budget memo.json';
      const WHERE_IT_WENT = 'Finance/Budget memo v2.docx';
      writeWhitelistLabels({ [BASELINE_PATH]: 'data', [GONE_PATH]: 'data', [MISCLASSIFIED_PATH]: 'data' });
      await syncWithBaseline();
      writeSourceDocument(GONE_PATH, `The memo sets out the ${OLD_TEXT_WORD}.`);
      writeSourceDocument(MISCLASSIFIED_PATH, `De begroting beschrijft de ${NEW_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      await fillCard(ITS_CARD, `The memo budgets the ${OLD_CARD_WORD}`);
      await fillCard(MISCLASSIFIED_CARD, 'The budget memo sets out the revision round');
      await expectSuccess(['new', '--done']);
      // Kept aside rather than written twice: the copy must be byte-identical for the guard to match it.
      const withdrawnMemoBytes = join(temporaryRoot, 'withdrawn-memo-bytes.docx');
      copyFileSync(join(sourceRoot, GONE_PATH), withdrawnMemoBytes);

      removeSourceDocument(GONE_PATH);
      renameSync(join(sourceRoot, MISCLASSIFIED_PATH), join(sourceRoot, WHERE_IT_WENT));
      await expectSuccess(['sync']);
      await expectSuccess(['new', '--done']);
      const releasingSync = await expectSuccess(['sync']);

      expect(cardsNaming(GONE_PATH)).toEqual([]);
      expect(existsSync(knowledgeBasePath('_extracted', GONE_PATH))).toBe(false);
      expect(releasingSync.standardOutput, 'while the second is kept, which is what keeps the guard live')
        .toContain(GUARD_HEADLINE);
      expect(releasingSync.standardOutput).toContain(`  - ${MISCLASSIFIED_PATH}  (card, extraction)  →  the same content is now at ${WHERE_IT_WENT}`);

      // Ignored in whitelist mode, which is where the guard looks for content.
      mkdirSync(dirname(join(sourceRoot, UNLABELLED_COPY)), { recursive: true });
      copyFileSync(withdrawnMemoBytes, join(sourceRoot, UNLABELLED_COPY));
      const walkingSync = await expectSuccess(['sync']);

      expect(walkingSync.standardOutput, 'the walk happens, for the deletion that has something to lose')
        .toContain(GUARD_HEADLINE);
      expect(walkingSync.standardOutput).toContain(`  - ${MISCLASSIFIED_PATH}  (card, extraction)`);
      expect(walkingSync.standardOutput, 'nothing is left to remove, so nothing is guarded').not.toContain(GONE_PATH);
      expect(walkingSync.standardOutput).not.toContain('Keeping 2 deleted document(s)');
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );
});

function changelogEvents(): { type: string; path: string; old_path?: string; version?: number }[] {
  return readFileSync(knowledgeBasePath('changelog.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string; path: string; old_path?: string; version?: number });
}

describe.skipIf(!PYTHON_IS_AVAILABLE)('vkb sync recovers only the changelog entries an interrupted run really owes', () => {
  test(
    'a rename away beside a new document under the other composition of the name is not re-announced as NEW',
    async () => {
      const DECOMPOSED = 'Finance/Café.docx'.normalize('NFD');
      const COMPOSED = 'Finance/Café.docx'.normalize('NFC');
      const RENAMED = 'Finance/Other.docx';
      await syncWithBaseline();
      writeSourceDocument(DECOMPOSED, `Coffee notes about the ${OLD_TEXT_WORD}.`);
      await expectSuccess(['sync']);
      const [cardOfTheCoffeeNotes] = cardsNaming(DECOMPOSED);
      await fillCard(cardOfTheCoffeeNotes!, `The notes describe the ${OLD_CARD_WORD}`);

      // Two records, since `py/sync.py` keys by exact bytes, under names that compose to one.
      renameSync(join(sourceRoot, DECOMPOSED), join(sourceRoot, RENAMED));
      writeSourceDocument(COMPOSED, `A different menu, priced in the ${NEW_TEXT_WORD}.`);
      const collidingSync = await expectSuccess(['sync']);
      expect(collidingSync.standardOutput).toContain(`[RENAMED] ${DECOMPOSED} → ${RENAMED}`);
      expect(collidingSync.standardOutput).toContain(`[NEW] ${COMPOSED}`);

      const quietSync = await expectSuccess(['sync']);
      expect(quietSync.standardOutput, 'no entry is owed').not.toContain('Recovered');
      expect(changelogEvents().filter((event) => event.type === 'new' && event.path === COMPOSED)).toHaveLength(1);

      // One arrival, not two, or every later `vkb new` lists the document as new again.
      const worklist = JSON.parse((await expectSuccess(['new', '--json'])).standardOutput) as { changed: { documentPath: string }[] };
      expect(worklist.changed.filter((row) => row.documentPath.normalize('NFC') === COMPOSED)).toHaveLength(1);
    },
    SYNCING_TEST_TIMEOUT_MILLISECONDS,
  );
});
