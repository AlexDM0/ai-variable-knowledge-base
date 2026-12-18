/**
 * `vkb picture fill`, `verify` and `packet` through the real binary, with the index built by the real
 * `vkb index`. A key no folder places is exit 1 (retryable); copies that already disagree are exit 2.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';

import { VKB_ENTRY_POINT } from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';
const FIRST_DOCUMENT = 'Finance/Quarterly.pptx';
const SECOND_DOCUMENT = 'Strategy/Roadmap.pptx';
/** A paginated document, whose units are separated by form feeds rather than by marker lines. */
const PDF_DOCUMENT = 'Policy/Handbook.pdf';
const SHARED_CHART = `${'a'.repeat(63)}1`;
const LONE_PICTURE = `${'b'.repeat(63)}2`;
const UNPLACED_KEY = `${'c'.repeat(63)}3`;
const PDF_PICTURE = `${'d'.repeat(63)}4`;

let corpusRoot = '';

function runVkb(argv: string[], stdin?: unknown): { output: string; exitCode: number } {
  const started = Bun.spawnSync(['bun', VKB_ENTRY_POINT, ...argv], {
    env: { PATH: process.env['PATH'] ?? '', VKB_WORK_ROOT: corpusRoot },
    ...(stdin === undefined ? {} : { stdin: new TextEncoder().encode(JSON.stringify(stdin)) }),
  });
  return { output: `${started.stdout.toString()}${started.stderr.toString()}`, exitCode: started.exitCode ?? 1 };
}

function extractionFolder(documentPath: string): string {
  return join(corpusRoot, KB_DIRECTORY, '_extracted', documentPath);
}

function descriptionOnDisk(documentPath: string, key: string): Record<string, unknown> | null {
  const stored = descriptionFileOnDisk(documentPath, key);
  return stored === null ? null : (JSON.parse(stored) as Record<string, unknown>);
}

/** The file's bytes, which is what "every copy of a key is byte-identical" is about. */
function descriptionFileOnDisk(documentPath: string, key: string): string | null {
  try {
    return readFileSync(join(extractionFolder(documentPath), 'pictures', `${key}.json`), 'utf8');
  } catch {
    return null;
  }
}

function writeDescriptionByHand(documentPath: string, key: string, fields: Record<string, unknown>): void {
  mkdirSync(join(extractionFolder(documentPath), 'pictures'), { recursive: true });
  writeFileSync(
    join(extractionFolder(documentPath), 'pictures', `${key}.json`),
    `${JSON.stringify({
      schemaVersion: 1,
      key,
      kind:          'chart',
      description:   'A bar chart of revenue by region.',
      text:          'Revenue North South Total',
      describedFrom: 'crop',
      describedAt:   '2026-09-11T10:00:00.000Z',
      verified:      null,
      ...fields,
    }, null, 1)}\n`,
  );
}

/** Remove every description but keep the crops, which `py/pictures.py` writes, not this command. */
function removeEveryDescription(): void {
  for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT, PDF_DOCUMENT]) {
    for (const key of [SHARED_CHART, LONE_PICTURE, UNPLACED_KEY, PDF_PICTURE]) {
      rmSync(join(extractionFolder(documentPath), 'pictures', `${key}.json`), { force: true });
    }
  }
}

/** A sidecar as extractor v13 writes one. */
function writeSidecar(documentPath: string, anchor: string, records: Record<string, unknown>[]): void {
  mkdirSync(extractionFolder(documentPath), { recursive: true });
  writeFileSync(
    join(extractionFolder(documentPath), 'meta.json'),
    JSON.stringify({
      schemaVersion:    1,
      extractorVersion: 13,
      extension:        '.pptx',
      anchors:          { unit: 'slide', count: 2, sheetNames: [] },
      units:            [
        {
          anchor:         'slide 1',
          textCharacters: 30,
          charts:         0,
          pictures:       0,
          diagrams:       0,
          tables:         0,
          flags:          [],
        },
        {
          anchor,
          textCharacters: 30,
          charts:         0,
          pictures:       records.length,
          diagrams:       0,
          tables:         0,
          flags:          [],
          pictureRecords: records,
        },
      ],
      tables: [],
    }),
  );
}

function writePdfSidecar(): void {
  mkdirSync(extractionFolder(PDF_DOCUMENT), { recursive: true });
  writeFileSync(
    join(extractionFolder(PDF_DOCUMENT), 'meta.json'),
    JSON.stringify({
      schemaVersion:    1,
      extractorVersion: 13,
      extension:        '.pdf',
      anchors:          { unit: 'page', count: 3, sheetNames: [] },
      units:            [1, 2, 3].map((pageNumber) => ({
        anchor:         `page ${pageNumber}`,
        textCharacters: 20,
        charts:         0,
        pictures:       pageNumber === 2 ? 1 : 0,
        diagrams:       0,
        tables:         0,
        flags:          [],
        ...(pageNumber === 2
          ? {
            pictureRecords: [{
              sha256: PDF_PICTURE, bytesSha256: PDF_PICTURE, kind: 'raster', coverage: 0.5, placement: 'p', furniture: false,
            }],
          }
          : {}),
      })),
      tables: [],
    }),
  );
}

const DESCRIPTION_PATCH = {
  kind:          'chart',
  description:   'A bar chart of revenue by region, three bars and a total.',
  text:          'Revenue North South Total',
  describedFrom: 'crop',
};

beforeAll(() => {
  corpusRoot = mkdtempSync(join(tmpdir(), 'vkb-picture-'));
  mkdirSync(join(corpusRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(corpusRoot, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Pictures', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: 'summaries'
    }),
  );
  mkdirSync(join(corpusRoot, KB_DIRECTORY, 'summaries'), { recursive: true });
  writeFileSync(
    join(corpusRoot, KB_DIRECTORY, 'manifest.json'),
    JSON.stringify({
      last_sync: '2026-01-01T00:00:00Z',
      files:     Object.fromEntries([FIRST_DOCUMENT, SECOND_DOCUMENT, PDF_DOCUMENT].map((documentPath) => [
        documentPath,
        {
          version: 1, size: 12, sha256: 'e'.repeat(64), mtime: '2026-01-01T00:00:00Z', status: 'active'
        },
      ])),
    }),
  );
  // Two decks share one chart, on a different slide in each; the first also holds a picture of its own.
  writeSidecar(FIRST_DOCUMENT, 'slide 2', [
    {
      sha256: SHARED_CHART, bytesSha256: SHARED_CHART, kind: 'raster', coverage: 0.31, placement: 'a', furniture: false,
    },
    {
      sha256: LONE_PICTURE, bytesSha256: LONE_PICTURE, kind: 'raster', coverage: 0.08, placement: 'b', furniture: false,
    },
  ]);
  writeFileSync(join(extractionFolder(FIRST_DOCUMENT), 'text.txt'), '=== Slide 1 ===\nCover.\n=== Slide 2 ===\nRevenue by region.\n');
  writeSidecar(SECOND_DOCUMENT, 'slide 2', [
    {
      sha256: SHARED_CHART, bytesSha256: SHARED_CHART, kind: 'raster', coverage: 0.44, placement: 'c', furniture: false,
    },
  ]);
  writeFileSync(join(extractionFolder(SECOND_DOCUMENT), 'text.txt'), '=== Slide 1 ===\nAgenda.\n=== Slide 2 ===\nThe same chart, in the roadmap.\n');
  // A PDF's page span ends with a form feed, which the packet must not quote at an agent.
  writePdfSidecar();
  writeFileSync(join(extractionFolder(PDF_DOCUMENT), 'text.txt'), 'Cover.\fThe second page, about leave policy.\fThe third page.');
  mkdirSync(join(extractionFolder(FIRST_DOCUMENT), 'pictures'), { recursive: true });
  writeFileSync(join(extractionFolder(FIRST_DOCUMENT), 'pictures', `${SHARED_CHART}.png`), 'not really a png');

  const indexed = runVkb(['index']);
  expect(indexed.exitCode, indexed.output).toBe(0);
});

afterAll(() => {
  if (corpusRoot) rmSync(corpusRoot, { recursive: true, force: true });
});

describe('vkb picture fill', () => {
  beforeEach(() => {
    removeEveryDescription();
  });

  test('writes one description into every folder that places the key, byte for byte', () => {
    const { exitCode, output } = runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH);
    expect(exitCode, output).toBe(0);
    expect(output).toContain(FIRST_DOCUMENT);
    expect(output).toContain(SECOND_DOCUMENT);
    const first = readFileSync(join(extractionFolder(FIRST_DOCUMENT), 'pictures', `${SHARED_CHART}.json`), 'utf8');
    const second = readFileSync(join(extractionFolder(SECOND_DOCUMENT), 'pictures', `${SHARED_CHART}.json`), 'utf8');
    expect(second).toBe(first);
    const stored = JSON.parse(first) as Record<string, unknown>;
    expect(stored['description']).toBe(DESCRIPTION_PATCH.description);
    expect(stored['verified']).toBeNull();
    expect(typeof stored['describedAt']).toBe('string');
  });

  test('a key no document places is refused at exit 1, and writes nothing', () => {
    const { exitCode, output } = runVkb(['picture', 'fill', UNPLACED_KEY], DESCRIPTION_PATCH);
    expect(exitCode).toBe(1);
    expect(output).toContain('No document in this corpus places');
    expect(descriptionOnDisk(FIRST_DOCUMENT, UNPLACED_KEY)).toBeNull();
  });

  test('an unusable patch is refused at exit 1, with every defect at its own field', () => {
    const { exitCode, output } = runVkb(['picture', 'fill', SHARED_CHART], { kind: 'graph', text: 3 });
    expect(exitCode).toBe(1);
    expect(output).toContain('kind:');
    expect(output).toContain('description:');
    expect(output).toContain('text:');
    expect(output).toContain('describedFrom:');
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)).toBeNull();
  });

  test('copies that disagree stop the run at exit 2 until --replace settles it', () => {
    writeDescriptionByHand(FIRST_DOCUMENT, SHARED_CHART, { description: 'Revenue by region.' });
    writeDescriptionByHand(SECOND_DOCUMENT, SHARED_CHART, { description: 'Headcount by department.' });

    const refused = runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH);
    expect(refused.exitCode, refused.output).toBe(2);
    expect(refused.output).toContain('do not say the same thing');
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)!['description']).toBe('Revenue by region.');

    const replaced = runVkb(['picture', 'fill', SHARED_CHART, '--replace'], DESCRIPTION_PATCH);
    expect(replaced.exitCode, replaced.output).toBe(0);
    for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT]) {
      expect(descriptionOnDisk(documentPath, SHARED_CHART)!['description']).toBe(DESCRIPTION_PATCH.description);
    }
  });

  test('drops a verification the new words invalidate, and keeps one an identical re-fill does not', () => {
    const verdict = { sound: true, unresolved: [], verifiedAt: '2026-09-11T11:00:00.000Z' };
    for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT]) {
      writeDescriptionByHand(documentPath, SHARED_CHART, { ...DESCRIPTION_PATCH, verified: verdict });
    }

    const reFilled = runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH);
    expect(reFilled.exitCode, reFilled.output).toBe(0);
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)!['verified']).toEqual(verdict);
    expect(descriptionOnDisk(SECOND_DOCUMENT, SHARED_CHART)!['verified']).toEqual(verdict);

    const relabelled = runVkb(['picture', 'fill', SHARED_CHART], { ...DESCRIPTION_PATCH, kind: 'diagram' });
    expect(relabelled.exitCode, relabelled.output).toBe(0);
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)!['verified']).toEqual(verdict);

    const rewritten = runVkb(['picture', 'fill', SHARED_CHART], { ...DESCRIPTION_PATCH, kind: 'diagram', description: 'Actually a headcount chart.' });
    expect(rewritten.exitCode, rewritten.output).toBe(0);
    expect(rewritten.output).toContain('verification was dropped');
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)!['verified']).toBeNull();
    expect(descriptionOnDisk(SECOND_DOCUMENT, SHARED_CHART)!['verified']).toBeNull();
  });

  test('--json answers with the key, the folders written and whether a verdict was dropped', () => {
    const { exitCode, output } = runVkb(['picture', 'fill', SHARED_CHART, '--json'], DESCRIPTION_PATCH);
    expect(exitCode, output).toBe(0);
    expect(JSON.parse(output)).toEqual({ key: SHARED_CHART, folders: [FIRST_DOCUMENT, SECOND_DOCUMENT], dropped_verification: false, });
  });

  test('--replace over disagreeing copies drops the verdict from every copy, not from some', () => {
    // A per-copy decision would leave the copies differing.
    const verdict = { sound: true, unresolved: [], verifiedAt: '2026-09-11T11:00:00.000Z' };
    writeDescriptionByHand(FIRST_DOCUMENT, SHARED_CHART, { ...DESCRIPTION_PATCH, verified: verdict });
    writeDescriptionByHand(SECOND_DOCUMENT, SHARED_CHART, { description: 'Headcount by department.', verified: verdict });

    const replaced = runVkb(['picture', 'fill', SHARED_CHART, '--replace'], DESCRIPTION_PATCH);
    expect(replaced.exitCode, replaced.output).toBe(0);
    expect(replaced.output).toContain('verification was dropped');
    for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT]) {
      expect(descriptionOnDisk(documentPath, SHARED_CHART)!['verified']).toBeNull();
    }
    expect(descriptionFileOnDisk(SECOND_DOCUMENT, SHARED_CHART)).toBe(descriptionFileOnDisk(FIRST_DOCUMENT, SHARED_CHART));
  });

  test('a copy a newer vkb wrote stops the run at exit 1, naming the version', () => {
    writeDescriptionByHand(SECOND_DOCUMENT, SHARED_CHART, { schemaVersion: 99 });
    const { exitCode, output } = runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH);
    // Exit 1: retryable, since the remedy is upgrading vkb; the file must never be overwritten.
    expect(exitCode, output).toBe(1);
    expect(output).toContain('schema version 99');
    expect(descriptionOnDisk(SECOND_DOCUMENT, SHARED_CHART)!['schemaVersion']).toBe(99);
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)).toBeNull();
  });

  /** Rejected words sent back would loop forever, so they are refused; new words drop the verdict. */
  test('the words a check judged NOT sound are refused at exit 1, and nothing is written', () => {
    const rejection = { sound: false, unresolved: ['there are four bars, not three'], verifiedAt: '2026-09-11T11:00:00.000Z' };
    for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT]) {
      writeDescriptionByHand(documentPath, SHARED_CHART, { ...DESCRIPTION_PATCH, verified: rejection });
    }
    const before = descriptionFileOnDisk(FIRST_DOCUMENT, SHARED_CHART);

    for (const argv of [['picture', 'fill', SHARED_CHART], ['picture', 'fill', SHARED_CHART, '--replace']]) {
      const { exitCode, output } = runVkb(argv, { ...DESCRIPTION_PATCH, kind: 'diagram' });
      expect(exitCode, output).toBe(1);
      expect(output).toContain(`These are the words a check judged NOT sound for ${SHARED_CHART} — nothing was written.`);
      expect(output).toContain(`\`vkb picture packet "${SHARED_CHART}"\` shows what did not hold`);
      expect(output).toContain(`A person who disagrees with the checker records their own verdict with \`vkb picture verify "${SHARED_CHART}"\`.`);
      expect(descriptionFileOnDisk(FIRST_DOCUMENT, SHARED_CHART)).toBe(before);
      expect(descriptionFileOnDisk(SECOND_DOCUMENT, SHARED_CHART)).toBe(before);
    }

    const rewritten = runVkb(['picture', 'fill', SHARED_CHART], { ...DESCRIPTION_PATCH, description: 'A bar chart of revenue by region, four bars.' });
    expect(rewritten.exitCode, rewritten.output).toBe(0);
    expect(rewritten.output).toContain('verification was dropped');
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)!['verified']).toBeNull();
  });
});

/** Every copy of a key is byte-identical at every step of a description's life, compared as bytes. */
describe('every copy of a key holds the same bytes', () => {
  beforeEach(() => {
    removeEveryDescription();
  });

  test('after a fill, after a verify, and after a second fill --replace', () => {
    const filled = runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH);
    expect(filled.exitCode, filled.output).toBe(0);
    expect(descriptionFileOnDisk(SECOND_DOCUMENT, SHARED_CHART)).toBe(descriptionFileOnDisk(FIRST_DOCUMENT, SHARED_CHART));

    const verified = runVkb(['picture', 'verify', SHARED_CHART], { sound: true });
    expect(verified.exitCode, verified.output).toBe(0);
    expect(descriptionFileOnDisk(SECOND_DOCUMENT, SHARED_CHART)).toBe(descriptionFileOnDisk(FIRST_DOCUMENT, SHARED_CHART));

    const refilled = runVkb(['picture', 'fill', SHARED_CHART, '--replace'], { ...DESCRIPTION_PATCH, description: 'A bar chart, re-read.' });
    expect(refilled.exitCode, refilled.output).toBe(0);
    expect(descriptionFileOnDisk(SECOND_DOCUMENT, SHARED_CHART)).toBe(descriptionFileOnDisk(FIRST_DOCUMENT, SHARED_CHART));
  });

  test('verify lands the record in a folder that held no description at all', () => {
    expect(runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH).exitCode).toBe(0);
    // What copy-at-sync has not reached yet; verify writes every folder that places the key.
    rmSync(join(extractionFolder(SECOND_DOCUMENT), 'pictures', `${SHARED_CHART}.json`), { force: true });

    const { exitCode, output } = runVkb(['picture', 'verify', SHARED_CHART], { sound: true });
    expect(exitCode, output).toBe(0);
    expect(descriptionFileOnDisk(SECOND_DOCUMENT, SHARED_CHART)).toBe(descriptionFileOnDisk(FIRST_DOCUMENT, SHARED_CHART));
    expect((descriptionOnDisk(SECOND_DOCUMENT, SHARED_CHART)!['verified'] as Record<string, unknown>)['sound']).toBe(true);
  });
});

describe('vkb picture verify', () => {
  beforeEach(() => {
    removeEveryDescription();
  });

  test('writes the verdict into every copy, and is the only thing that does', () => {
    expect(runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH).exitCode).toBe(0);
    const { exitCode, output } = runVkb(['picture', 'verify', SHARED_CHART], { sound: true, unresolved: ['the legend is cut off at the right edge'] });
    expect(exitCode, output).toBe(0);
    for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT]) {
      const verified = descriptionOnDisk(documentPath, SHARED_CHART)!['verified'] as Record<string, unknown>;
      expect(verified['sound']).toBe(true);
      expect(verified['unresolved']).toEqual(['the legend is cut off at the right edge']);
      expect(typeof verified['verifiedAt']).toBe('string');
    }
  });

  test('refuses a verdict on a picture nothing has described — absence is unknown, not unsound', () => {
    const { exitCode, output } = runVkb(['picture', 'verify', SHARED_CHART], { sound: false });
    expect(exitCode).toBe(1);
    expect(output).toContain('Nothing has described');
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)).toBeNull();
  });

  test('`sound` is required; `unresolved` is not', () => {
    expect(runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH).exitCode).toBe(0);
    const missingVerdict = runVkb(['picture', 'verify', SHARED_CHART], { unresolved: ['something'] });
    expect(missingVerdict.exitCode).toBe(1);
    expect(missingVerdict.output).toContain('`sound` is required');
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)!['verified']).toBeNull();

    expect(runVkb(['picture', 'verify', SHARED_CHART], { sound: false }).exitCode).toBe(0);
    expect((descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)!['verified'] as Record<string, unknown>)['unresolved']).toEqual([]);
  });

  test('copies that disagree stop the run at exit 2, and no verdict is written anywhere', () => {
    // The verify packet is built from the first copy, so a verdict written into both would sign off unseen words.
    writeDescriptionByHand(FIRST_DOCUMENT, SHARED_CHART, { description: 'Revenue by region.' });
    writeDescriptionByHand(SECOND_DOCUMENT, SHARED_CHART, { description: 'Headcount by department.' });

    const { exitCode, output } = runVkb(['picture', 'verify', SHARED_CHART], { sound: true });
    expect(exitCode, output).toBe(2);
    expect(output).toContain('do not say the same thing');
    for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT]) {
      expect(descriptionOnDisk(documentPath, SHARED_CHART)!['verified']).toBeNull();
    }
  });

  test('a copy a newer vkb wrote stops the run at exit 1, naming the version', () => {
    expect(runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH).exitCode).toBe(0);
    writeDescriptionByHand(SECOND_DOCUMENT, SHARED_CHART, { schemaVersion: 99 });

    const { exitCode, output } = runVkb(['picture', 'verify', SHARED_CHART], { sound: true });
    expect(exitCode, output).toBe(1);
    expect(output).toContain('schema version 99');
    expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)!['verified']).toBeNull();
    expect(descriptionOnDisk(SECOND_DOCUMENT, SHARED_CHART)!['schemaVersion']).toBe(99);
  });
});

describe('vkb picture packet', () => {
  beforeEach(() => {
    removeEveryDescription();
  });

  test('reports the crop, the record and every placement with that unit\'s own text', () => {
    const { exitCode, output } = runVkb(['picture', 'packet', SHARED_CHART]);
    expect(exitCode, output).toBe(0);
    expect(output).toContain(`_extracted/${FIRST_DOCUMENT}/pictures/${SHARED_CHART}.png`);
    expect(output).toContain('raster, 31.0% of its unit, placed in 2 document(s)');
    expect(output).toContain(`${FIRST_DOCUMENT} — slide 2`);
    expect(output).toContain('Revenue by region.');
    expect(output).toContain(`${SECOND_DOCUMENT} — slide 2`);
    expect(output).toContain('The same chart, in the roadmap.');
    expect(output).not.toContain('Cover.');
    expect(output).not.toContain('Agenda.');
    expect(output).toContain('Describe the PICTURE, never its role in the document');
  });

  test('says so when no crop was cut, rather than naming a file that is not there', () => {
    const { exitCode, output } = runVkb(['picture', 'packet', LONE_PICTURE]);
    expect(exitCode, output).toBe(0);
    expect(output).toContain('crop: (no crop)');
    expect(output).toContain('placed in 1 document(s)');
  });

  test('takes several keys, separated by a rule, and exits non-zero for one nothing places', () => {
    const { exitCode, output } = runVkb(['picture', 'packet', SHARED_CHART, LONE_PICTURE, UNPLACED_KEY]);
    expect(exitCode).toBe(1);
    expect(output.split('\n---\n')).toHaveLength(3);
    expect(output).toContain('No document in this corpus places this picture');
  });

  test('a PDF page\'s text carries no form feed, and stops at that page', () => {
    const { exitCode, output } = runVkb(['picture', 'packet', PDF_PICTURE]);
    expect(exitCode, output).toBe(0);
    expect(output).toContain(`${PDF_DOCUMENT} — page 2`);
    expect(output).toContain('The second page, about leave policy.');
    expect(output).not.toContain('The third page.');
    expect(output).not.toContain('Cover.');

    // Only the `--json` form carries the placement text untrimmed, which a batch embeds.
    const asJson = runVkb(['picture', 'packet', PDF_PICTURE, '--json']);
    expect(asJson.exitCode, asJson.output).toBe(0);
    const [placement] = (JSON.parse(asJson.output) as { pictures: { placements: { unitText: string }[] }[] }).pictures[0]!.placements;
    expect(placement!.unitText).toBe('The second page, about leave policy.');
  });

  test('--json carries the same facts, one object per key', () => {
    const { exitCode, output } = runVkb(['picture', 'packet', SHARED_CHART, '--json']);
    expect(exitCode, output).toBe(0);
    const parsed = JSON.parse(output) as { schemaVersion: number; pictures: Record<string, unknown>[] };
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.pictures).toHaveLength(1);
    const [picture] = parsed.pictures;
    expect(picture!['key']).toBe(SHARED_CHART);
    expect(picture!['kind']).toBe('raster');
    expect(picture!['coverage']).toBe(0.31);
    expect(picture!['described']).toBe(false);
    expect(picture!['rejected']).toBeNull();
    expect((picture!['placements'] as { documentPath: string }[]).map((placement) => placement.documentPath)).toEqual([FIRST_DOCUMENT, SECOND_DOCUMENT]);
  });
});

/** An unsound key's packet carries the rejected reading, so the next describer knows why. */
describe('vkb picture packet, for a description a checker rejected', () => {
  const OBJECTIONS = ['the legend reads 2025, not 2024', 'there are four bars, not three'];

  beforeEach(() => {
    removeEveryDescription();
  });

  function rejectEveryCopy(unresolved: string[]): void {
    for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT]) {
      writeDescriptionByHand(documentPath, SHARED_CHART, { verified: { sound: false, unresolved, verifiedAt: '2026-09-11T11:00:00.000Z' } });
    }
  }

  test('shows the rejected reading, labelled as such, and what did not hold', () => {
    rejectEveryCopy(OBJECTIONS);
    const { exitCode, output } = runVkb(['picture', 'packet', SHARED_CHART]);
    expect(exitCode, output).toBe(0);
    expect(output).toContain('placed in 2 document(s), described and judged NOT sound');
    expect(output).toContain(
      [
        '  REJECTED — a checker judged the stored description of this picture NOT sound.',
        '  The rejected description:',
        '    A bar chart of revenue by region.',
        '  The rejected legible text:',
        '    Revenue North South Total',
        '  What did not hold:',
        '    - the legend reads 2025, not 2024',
        '    - there are four bars, not three',
        '  Re-read the crop and write a fresh description — keep nothing of the rejected reading the crop does not show.',
      ].join('\n'),
    );
    expect(output).toContain('Describe the PICTURE, never its role in the document');
    expect(output).toContain('The same chart, in the roadmap.');
  });

  test('--json carries the rejection as one object', () => {
    rejectEveryCopy(OBJECTIONS);
    const { exitCode, output } = runVkb(['picture', 'packet', SHARED_CHART, '--json']);
    expect(exitCode, output).toBe(0);
    const [picture] = (JSON.parse(output) as { pictures: Record<string, unknown>[] }).pictures;
    expect(picture!['rejected']).toEqual({
      description: 'A bar chart of revenue by region.',
      text:        'Revenue North South Total',
      unresolved:  OBJECTIONS,
    });
  });

  test('a rejection that gave no reasons says so, rather than printing an empty heading', () => {
    rejectEveryCopy([]);
    const { exitCode, output } = runVkb(['picture', 'packet', SHARED_CHART]);
    expect(exitCode, output).toBe(0);
    expect(output).toContain('  What did not hold:\n    (the checker gave no reasons)\n');
  });

  test('is read from a folder that holds the copy, not only from the first that places the key', () => {
    writeDescriptionByHand(SECOND_DOCUMENT, SHARED_CHART, { verified: { sound: false, unresolved: OBJECTIONS, verifiedAt: '2026-09-11T11:00:00.000Z' } });
    const { exitCode, output } = runVkb(['picture', 'packet', SHARED_CHART]);
    expect(exitCode, output).toBe(0);
    expect(output).toContain('REJECTED');
  });

  test('is found in a later folder even when an earlier one holds a copy nobody rejected', () => {
    // The index calls a key unsound when any copy is, so the packet must find that copy.
    writeDescriptionByHand(FIRST_DOCUMENT, SHARED_CHART, { verified: null });
    writeDescriptionByHand(SECOND_DOCUMENT, SHARED_CHART, { verified: { sound: false, unresolved: OBJECTIONS, verifiedAt: '2026-09-11T11:00:00.000Z' } });
    const { exitCode, output } = runVkb(['picture', 'packet', SHARED_CHART, '--json']);
    expect(exitCode, output).toBe(0);
    const [picture] = (JSON.parse(output) as { pictures: Record<string, unknown>[] }).pictures;
    expect((picture!['rejected'] as { unresolved: string[] } | null)?.unresolved).toEqual(OBJECTIONS);
  });

  test('a sound or unchecked description carries no rejection, in either form', () => {
    for (const verified of [{ sound: true, unresolved: [], verifiedAt: '2026-09-11T11:00:00.000Z' }, null]) {
      for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT]) writeDescriptionByHand(documentPath, SHARED_CHART, { verified });
      const printed = runVkb(['picture', 'packet', SHARED_CHART]);
      expect(printed.exitCode, printed.output).toBe(0);
      expect(printed.output).not.toContain('REJECTED');
      expect(printed.output).not.toContain('What did not hold');
      const asJson = runVkb(['picture', 'packet', SHARED_CHART, '--json']);
      expect((JSON.parse(asJson.output) as { pictures: Record<string, unknown>[] }).pictures[0]!['rejected']).toBeNull();
    }
  });
});

/**
 * An absent or older-version `index/pictures.json` is not "a key nothing places". The version-1 case
 * keeps every real entry, so it can only pass by reading the version.
 */
describe('an index this vkb cannot read', () => {
  beforeEach(() => {
    removeEveryDescription();
  });

  test('is named, with the `vkb index` that fixes it, by fill, verify and packet', () => {
    const indexPath = join(corpusRoot, KB_DIRECTORY, 'index', 'pictures.json');
    const builtIndex = readFileSync(indexPath, 'utf8');
    const writtenBeforeUnsound = JSON.stringify({ version: 1, entries: (JSON.parse(builtIndex) as { entries: unknown }).entries });
    try {
      for (const unreadable of [writtenBeforeUnsound, null]) {
        if (unreadable === null) rmSync(indexPath);
        else writeFileSync(indexPath, unreadable);

        const filled = runVkb(['picture', 'fill', SHARED_CHART], DESCRIPTION_PATCH);
        expect(filled.exitCode, filled.output).toBe(1);
        expect(filled.output).toContain(
          `The picture index is missing or was written by another vkb version, so ${SHARED_CHART} cannot be looked up — nothing was written.`,
        );
        expect(filled.output).toContain('  Run `vkb index` to rebuild it from what is on disk, then run this command again.');
        expect(filled.output).not.toContain('No document in this corpus places');
        expect(descriptionOnDisk(FIRST_DOCUMENT, SHARED_CHART)).toBeNull();

        const verified = runVkb(['picture', 'verify', SHARED_CHART], { sound: true });
        expect(verified.exitCode, verified.output).toBe(1);
        expect(verified.output).toContain(`so ${SHARED_CHART} cannot be looked up — nothing was recorded.`);

        const packet = runVkb(['picture', 'packet', SHARED_CHART]);
        expect(packet.exitCode, packet.output).toBe(1);
        expect(packet.output).toContain(
          '  The picture index is missing or was written by another vkb version, so this picture cannot be looked up. Run `vkb index` to rebuild it.',
        );
        expect(packet.output).not.toContain('No document in this corpus places');
      }
    } finally {
      writeFileSync(indexPath, builtIndex);
    }
  });
});

describe('the dispatch', () => {
  test('an unrecognised subcommand prints the listing and exits 1', () => {
    const { exitCode, output } = runVkb(['picture', 'describe', SHARED_CHART]);
    expect(exitCode).toBe(1);
    expect(output).toContain('vkb picture fill');
    expect(output).toContain('vkb picture verify');
    expect(output).toContain('vkb picture packet');
  });

  test('a key that is not spelled like one is refused before anything is read', () => {
    const { exitCode, output } = runVkb(['picture', 'fill', SHARED_CHART.slice(0, 12)], DESCRIPTION_PATCH);
    expect(exitCode).toBe(1);
    expect(output).toContain('Not a picture key');
  });
});
