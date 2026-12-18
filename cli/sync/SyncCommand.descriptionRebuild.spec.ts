// Asserted on `index/bm25.json` rather than through `vkb search`, which may rebuild the index itself.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';

import { runVkb, type VkbCommandResult }           from '../../lib/tooling/dev/CliProcess';
import { pythonVenvIsAvailable, TEST_VENV_PYTHON } from '../../lib/tooling/dev/TestPythonVenv';

const PYTHON_IS_AVAILABLE = pythonVenvIsAvailable('SyncCommand.descriptionRebuild.spec.ts', 'skipped the whole file');

const KB_DIRECTORY = '02 - Knowledgebase';
const DOCUMENT = 'deck.docx';
const PICTURE_KEY = 'd'.repeat(64);
/** A word no fixture document writes, so finding it in the index can only mean the description was cut. */
const DESCRIPTION_WORD = 'kwartaalstaafdiagram';

const WRITE_DOCX_PROGRAM = [
  'import sys',
  'from docx import Document',
  'document = Document()',
  'document.add_paragraph("The mechanical extraction says nothing about the picture.")',
  'document.save(sys.argv[1])',
].join('\n');

let temporaryRoot = '';
let workRoot = '';
let vkbHome = '';
let sourceRoot = '';

// `VKB_TEST_SKIP_RENDERING`: nothing here opens a rendered page.
function runVkbInCorpus(commandArguments: readonly string[]): Promise<VkbCommandResult> {
  return runVkb(commandArguments, {
    workingDirectory: workRoot,
    environment:      { VKB_HOME: vkbHome, VKB_TEST_SKIP_RENDERING: '1' },
  });
}

function knowledgeBasePath(...segments: string[]): string {
  return join(workRoot, KB_DIRECTORY, ...segments);
}

/** Every token the index holds, as one string — the shape a token can only be in if a chunk carried it. */
function indexedTokens(): string {
  const index = JSON.parse(readFileSync(knowledgeBasePath('index', 'bm25.json'), 'utf8')) as { documentFrequencies: Record<string, number> };
  return Object.keys(index.documentFrequencies).join(' ');
}

beforeEach(async () => {
  if (!PYTHON_IS_AVAILABLE) return;
  temporaryRoot = mkdtempSync(join(tmpdir(), 'vkb-description-rebuild-test-'));
  workRoot = join(temporaryRoot, 'work');
  vkbHome = join(temporaryRoot, 'home');
  sourceRoot = join(temporaryRoot, 'source');

  mkdirSync(sourceRoot, { recursive: true });
  const written = Bun.spawnSync([TEST_VENV_PYTHON, '-c', WRITE_DOCX_PROGRAM, join(sourceRoot, DOCUMENT)]);
  if ((written.exitCode ?? 1) !== 0) throw new Error(`fixture .docx generation failed: ${written.stderr.toString()}`);

  mkdirSync(join(workRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(workRoot, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Description rebuild test corpus', content_language: 'nl' }, null, 2),
  );
  expect((await runVkbInCorpus(['config', 'set-source', sourceRoot])).exitCode).toBe(0);
});

afterEach(() => {
  if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('vkb sync and a description written between two runs', () => {
  test('rebuilds the index for a joined text it rewrote, with no document changed at all', async () => {
    const firstRun = await runVkbInCorpus(['sync']);
    expect(firstRun.exitCode, firstRun.standardError).toBe(0);
    expect(existsSync(knowledgeBasePath('index', 'bm25.json'))).toBe(true);
    expect(indexedTokens()).not.toContain(DESCRIPTION_WORD);
    const eventsAfterTheFirstRun = readFileSync(knowledgeBasePath('changelog.jsonl'), 'utf8');

    // The extractor's own sidecar, amended as `vkb picture fill` leaves it rather than hand-written.
    const sidecarPath = knowledgeBasePath('_extracted', DOCUMENT, 'meta.json');
    const sidecar = JSON.parse(readFileSync(sidecarPath, 'utf8')) as { units: Record<string, unknown>[]; render?: unknown };
    // `render` absent rather than `failed`, since a machine with no converter records `failed` either way.
    expect(sidecar.render, `${DOCUMENT} was rendered — VKB_TEST_SKIP_RENDERING no longer reaches \`vkb sync\``).toBeUndefined();
    sidecar.units[0]!['pictureRecords'] = [{
      sha256:      PICTURE_KEY,
      bytesSha256: PICTURE_KEY,
      kind:        'raster',
      coverage:    0.42,
      placement:   '0,0,100,100',
      paragraph:   1,
      furniture:   false,
    }];
    writeFileSync(sidecarPath, JSON.stringify(sidecar));
    mkdirSync(knowledgeBasePath('_extracted', DOCUMENT, 'pictures'), { recursive: true });
    writeFileSync(
      knowledgeBasePath('_extracted', DOCUMENT, 'pictures', `${PICTURE_KEY}.json`),
      JSON.stringify({
        schemaVersion: 1,
        key:           PICTURE_KEY,
        kind:          'chart',
        description:   `Een ${DESCRIPTION_WORD} met vier balken.`,
        text:          'Q1 Q2 Q3 Q4',
        describedFrom: 'crop',
        describedAt:   '2026-09-11T09:00:00.000Z',
        verified:      null,
      }, null, 1) + '\n',
      { flag: 'w' },
    );

    const secondRun = await runVkbInCorpus(['sync']);
    expect(secondRun.exitCode, secondRun.standardError).toBe(0);
    // The premise: this run moved no document, so the join is the only reason left to rebuild.
    expect(readFileSync(knowledgeBasePath('changelog.jsonl'), 'utf8')).toBe(eventsAfterTheFirstRun);
    expect(secondRun.standardOutput).toContain('Joined texts rebuilt: 1');
    expect(secondRun.standardOutput).toContain('Search index rebuilt');
    expect(indexedTokens()).toContain(DESCRIPTION_WORD);
  }, 120_000);
});
