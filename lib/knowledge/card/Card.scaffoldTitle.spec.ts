/**
 * The fixture is a real .docx whose core `Title` disagrees with its filename, so only the stem winning
 * proves the property is not read. Skips without the office-xml script or the test venv: a hand-built
 * .docx would not carry a core property `python-docx` reads back.
 */
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { mkdir }                             from 'fs/promises';
import { homedir, tmpdir }                   from 'os';
import { join }                              from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import { runVkb }                                  from '../../tooling/dev/CliProcess';
import { TEST_VENV_PYTHON, pythonVenvIsAvailable } from '../../tooling/dev/TestPythonVenv';
import type { CardDocument }                       from './CardSchema';

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';

const DOCUMENT_STEM = 'Kwartaalrapportage Wonen';
const DOCUMENT_PATH = `Programma/${DOCUMENT_STEM}.docx`;

const TITLE_THE_PROPERTY_CLAIMS = 'Zeppelinhangar sjabloon voor rapportages';

// Not imported from `lib/tooling/Fixture.ts`: the layer order forbids it, specs included.
const OFFICE_XML_SCRIPT = join(homedir(), '.claude', 'skills', 'office-xml', 'scripts', 'office_xml.py');

const createdDirectories: string[] = [];

afterAll(() => {
  for (const directory of createdDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const officeXmlIsAvailable = (): boolean => Bun.file(OFFICE_XML_SCRIPT).size > 0;

async function corpusWithOneOfficeDocument(): Promise<string> {
  const workRoot = mkdtempSync(join(tmpdir(), 'vkb-scaffold-title-'));
  createdDirectories.push(workRoot);
  await Bun.write(
    join(workRoot, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Example Agency', content_language: 'nl', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY,
    }),
  );
  await Bun.write(
    join(workRoot, KB_DIRECTORY, 'manifest.json'),
    JSON.stringify({
      last_sync: '2026-01-01T00:00:00Z',
      files:     {
        [DOCUMENT_PATH]: {
          path: DOCUMENT_PATH, sha256: 'a'.repeat(64), size: 1024, mtime: '2026-01-01T00:00:00Z', version: 1, status: 'active',
        },
      },
    }),
  );
  const documentPath = join(workRoot, '01 - Sources', ...DOCUMENT_PATH.split('/'));
  await mkdir(join(workRoot, '01 - Sources', 'Programma'), { recursive: true });
  const built = Bun.spawnSync([
    TEST_VENV_PYTHON,
    OFFICE_XML_SCRIPT,
    'docx',
    documentPath,
    `h1:${DOCUMENT_STEM}`,
    'Wat het programma Wonen dit kwartaal heeft bereikt.',
    '--title',
    TITLE_THE_PROPERTY_CLAIMS,
    '--author',
    'Alex Example',
    '--no-verify',
  ]);
  if ((built.exitCode ?? 1) !== 0) throw new Error(`the office-xml script failed: ${built.stderr.toString()}`);
  return workRoot;
}

describe('the title a scaffold prefills', () => {
  const canRun = officeXmlIsAvailable() && pythonVenvIsAvailable('Card.scaffoldTitle.spec.ts');

  test.skipIf(!canRun)('is the filename stem, not the document\'s own Title property', async () => {
    const workRoot = await corpusWithOneOfficeDocument();
    const { exitCode, standardOutput, standardError } = await runVkb(['card', 'new', DOCUMENT_PATH], { workingDirectory: workRoot });
    expect(exitCode, standardError).toBe(0);

    const card = JSON.parse(
      readFileSync(join(workRoot, KB_DIRECTORY, SUMMARIES_DIRECTORY, 'Programma', `${DOCUMENT_STEM}.json`), 'utf8'),
    ) as CardDocument;
    expect(card.title).toBe(DOCUMENT_STEM);
    expect(card.title, 'the core property is what the scaffold used to read').not.toContain('Zeppelinhangar');
    expect(standardOutput).toContain('the filename stem');
  }, 60000);
});

describe('a document whose filename is all extension', () => {
  async function corpusNaming(documentPath: string): Promise<string> {
    const workRoot = mkdtempSync(join(tmpdir(), 'vkb-scaffold-stem-'));
    createdDirectories.push(workRoot);
    await Bun.write(
      join(workRoot, '.vkb', 'config.json'),
      JSON.stringify({
        corpus_name: 'Example Agency', content_language: 'nl', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY,
      }),
    );
    await Bun.write(
      join(workRoot, KB_DIRECTORY, 'manifest.json'),
      JSON.stringify({
        last_sync: '2026-01-01T00:00:00Z',
        files:     {
          [documentPath]: {
            path: documentPath, sha256: 'b'.repeat(64), size: 512, mtime: '2026-01-01T00:00:00Z', version: 1, status: 'active',
          },
        },
      }),
    );
    return workRoot;
  }

  for (const [documentName, expectedTitle] of [['.pptx', '.pptx'], ['.verslag.docx', '.verslag']] as const) {
    test(`${documentName} is titled ${expectedTitle}, with no empty stem to fall back from`, async () => {
      const documentPath = `Programma/${documentName}`;
      const workRoot = await corpusNaming(documentPath);
      const { exitCode, standardOutput, standardError } = await runVkb(['card', 'new', documentPath], { workingDirectory: workRoot });
      expect(exitCode, standardError).toBe(0);
      const scaffoldedAt = standardOutput.split('\n')[0]!.replace('Card scaffolded: ', '').trim();
      const card = JSON.parse(readFileSync(join(workRoot, ...scaffoldedAt.split('/')), 'utf8')) as CardDocument;
      expect(card.title).toBe(expectedTitle);
    }, 30000);
  }
});
