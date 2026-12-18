import { mkdtemp, rm } from 'fs/promises';
import { tmpdir }      from 'os';
import { join }        from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';
import { runVkb } from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';
const DOCUMENT_PATH = 'Marketing/Deck.pptx';

/** A full picture key; the reader is shown its first twelve characters. */
const PICTURE_KEY = `${'a'.repeat(63)}1`;
const PICTURE_LABEL = PICTURE_KEY.slice(0, 12);

// In the description only, so a hit carrying it can only be the picture block.
const DESCRIPTION_ONLY_WORD = 'kwartaalomzet';

/** Slide 1 carries text; slide 2 carries the picture and no text of its own. */
const EXTRACTION_TEXT = ['=== Slide 1 ===', 'The programme outline names the phases.', '', '=== Slide 2 ===', ''].join('\n');

const SIDECAR = JSON.stringify({
  schemaVersion:    1,
  extractorVersion: 13,
  extension:        '.pptx',
  anchors:          { unit: 'slide', count: 2, sheetNames: [] },
  units:            [
    {
      anchor: 'slide 1', textCharacters: 38, charts: 0, pictures: 0, diagrams: 0, tables: 0, flags: [], pictureRecords: [],
    },
    {
      anchor:         'slide 2',
      textCharacters: 0,
      charts:         0,
      pictures:       1,
      diagrams:       0,
      tables:         0,
      flags:          [],
      pictureRecords: [{
        sha256: PICTURE_KEY, bytesSha256: PICTURE_KEY, kind: 'raster', coverage: 0.5, placement: 'a', furniture: false,
      }],
    },
  ],
});

const DESCRIPTION = JSON.stringify({
  schemaVersion: 1,
  key:           PICTURE_KEY,
  kind:          'chart',
  description:   `Een staafdiagram van de ${DESCRIPTION_ONLY_WORD} per regio.`,
  text:          'Noord 41% Zuid 22%',
  describedFrom: 'crop',
  describedAt:   '2026-09-11T10:00:00.000Z',
  verified:      null,
});

let workingDirectory: string;

beforeAll(async () => {
  workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-search-picture-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Scratch',
      content_language: 'nl',
      docs_dir:         '01 - Sources',
      kb_dir:           KB_DIRECTORY,
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-search-picture-test',
    }),
  );
  const extractionFolder = join(workingDirectory, KB_DIRECTORY, '_extracted', DOCUMENT_PATH);
  await Bun.write(join(extractionFolder, 'text.txt'), EXTRACTION_TEXT);
  await Bun.write(join(extractionFolder, 'meta.json'), SIDECAR);
  await Bun.write(join(extractionFolder, 'pictures', `${PICTURE_KEY}.json`), DESCRIPTION);
  await Bun.write(join(workingDirectory, '01 - Sources', DOCUMENT_PATH), 'placeholder\n');
  await Bun.write(
    join(workingDirectory, KB_DIRECTORY, 'manifest.json'),
    JSON.stringify({
      last_sync: '2026-01-01T00:00:00Z',
      files:     {
        [DOCUMENT_PATH]: {
          version: 1, size: 12, mtime: '2026-01-01T00:00:00Z', status: 'active' 
        } 
      },
    }),
  );
  const indexResult = await runVkb(['index'], { workingDirectory });
  expect(indexResult.exitCode, indexResult.standardError).toBe(0);
});

afterAll(async () => {
  await rm(workingDirectory, { recursive: true, force: true });
});

describe('a hit whose text is a picture description', () => {
  test('is marked on the hit, and the mark names the picture label', async () => {
    const { standardOutput, standardError, exitCode } = await runVkb(['search', DESCRIPTION_ONLY_WORD], { workingDirectory });
    expect(exitCode, standardError).toBe(0);

    expect(standardOutput).toContain(DESCRIPTION_ONLY_WORD);
    expect(standardOutput).toContain(`image: ${PICTURE_LABEL}`);
    expect(standardOutput).toMatch(/image: [0-9a-f]{12}\s+⟨a reader's description of a picture here — written from the rendered page, not extracted⟩/);
  });

  test('the label is the key\'s first twelve characters and never the whole key', async () => {
    const { standardOutput } = await runVkb(['search', DESCRIPTION_ONLY_WORD], { workingDirectory });
    expect(standardOutput).not.toContain(PICTURE_KEY);
  });

  test('a hit that is ordinary extracted text carries no such line', async () => {
    const { standardOutput, exitCode } = await runVkb(['search', 'phases'], { workingDirectory });
    expect(exitCode).toBe(0);
    // The negative half: a mark on every hit would satisfy the assertions above.
    expect(standardOutput).toContain('phases');
    expect(standardOutput).not.toContain('image: ');
  });
});
