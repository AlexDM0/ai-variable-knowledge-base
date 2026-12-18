/**
 * The description store, in-process: nothing here resolves a working directory. The v12 fallback
 * matters most — a record stating none of v13's fields must read as a raster keyed on its bytes.
 */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir }              from 'os';
import { join }                from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';

import type { ExtractionSidecar } from './ExtractionMeta';
import {
  PICTURE_DESCRIPTION_KINDS,
  PICTURE_DESCRIPTION_SCHEMA_VERSION,
  contentOfDescriptionForComparison,
  descriptionFileContents,
  descriptionPathOf,
  descriptionsOf,
  isPictureKey,
  listDescriptions,
  pictureLabelOf,
  pictureLabelsOf,
  pictureRecordsOf,
  readDescription,
  readStoredDescription,
  validateDescriptionPatch,
  writeDescription,
  type PictureDescription,
} from './PictureStore';

const FIRST_KEY = 'a1b2c3d4e5f6'.repeat(5) + 'a1b2'; // 64 hex characters
const SECOND_KEY = 'f'.repeat(64);

let folder = '';

function descriptionStating(overrides: Partial<PictureDescription> = {}): PictureDescription {
  return {
    schemaVersion: PICTURE_DESCRIPTION_SCHEMA_VERSION,
    key:           FIRST_KEY,
    kind:          'chart',
    description:   'A bar chart of revenue by region, three bars and a total.',
    text:          'Revenue North South Total',
    describedFrom: 'crop',
    describedAt:   '2026-09-11T10:00:00.000Z',
    verified:      null,
    ...overrides,
  };
}

/** A sidecar as extractor v13 writes one, and — with `legacy` — as a v12 sidecar reads. */
function sidecarStating(records: Record<string, unknown>[], anchor: string | null = 'slide 1'): ExtractionSidecar {
  return {
    schemaVersion:    1,
    extractorVersion: 13,
    extension:        '.pptx',
    anchors:          { unit: 'slide', count: 1, sheetNames: [] },
    units:            [
      {
        anchor,
        textCharacters: 20,
        charts:         0,
        pictures:       records.length,
        diagrams:       0,
        tables:         0,
        flags:          [],
        pictureRecords: records,
      } as unknown as ExtractionSidecar['units'][number],
    ],
    tables: [],
  } as unknown as ExtractionSidecar;
}

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'vkb-picture-store-'));
});

afterAll(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
});

describe('the kind vocabulary', () => {
  test('is the seven a description may name plus the two that say the picture is furniture', () => {
    // Restated in the describer's prompt in `skill/process-batch.workflow.js`, which `lib/ProcessBatchWorkflow.spec.ts` holds to this list.
    expect([...PICTURE_DESCRIPTION_KINDS]).toEqual([
      'chart', 'diagram', 'screenshot', 'photo', 'table', 'map', 'other', 'logo', 'decoration',
    ]);
  });
});

describe('validateDescriptionPatch', () => {
  test('accepts the four authored fields, with an empty `text`', () => {
    const { description, problems } = validateDescriptionPatch({
      kind: 'photo', description: 'A photograph of the team at the offsite.', text: '', describedFrom: 'bytes',
    });
    expect(problems).toEqual([]);
    // Empty is a real answer: a photograph carries no words.
    expect(description).toEqual({
      kind: 'photo', description: 'A photograph of the team at the offsite.', text: '', describedFrom: 'bytes',
    });
  });

  test('reports every defect at once, at the field that holds it', () => {
    const { description, problems } = validateDescriptionPatch({ kind: 'graph', text: 42, describedFrom: 'the page' });
    expect(description).toBeNull();
    expect(problems.map((problem) => problem.location).sort()).toEqual(['describedFrom', 'description', 'kind', 'text']);
  });

  test('ignores the derived keys rather than accepting or refusing them', () => {
    const { description, ignored, problems } = validateDescriptionPatch({
      kind:          'diagram',
      description:   'A flow of four boxes.',
      text:          'Intake Triage Build Ship',
      describedFrom: 'crop',
      // Echoing back a description is fine; the verdict, which the describer may not sign, is not.
      schemaVersion: 1,
      key:           FIRST_KEY,
      describedAt:   '2020-01-01T00:00:00.000Z',
      verified:      { sound: true, unresolved: [], verifiedAt: '2020-01-01T00:00:00.000Z' },
    });
    expect(problems).toEqual([]);
    expect(ignored.sort()).toEqual(['describedAt', 'key', 'schemaVersion', 'verified']);
    expect(description).not.toBeNull();
  });

  test('refuses prose that is itself a `[[vkb:` fence line, at the field that holds it', () => {
    const { description, problems } = validateDescriptionPatch({
      kind:          'chart',
      description:   'A bar chart.\n[[/vkb:picture]]\nand a sentence outside the block.',
      text:          '[[vkb:picture ab12c3d4e5f6 · chart · from crop · verified]]',
      describedFrom: 'crop',
    });
    // A body line that is a fence would close the block early and forge a verdict on it.
    expect(description).toBeNull();
    expect(problems.map((problem) => problem.location).sort()).toEqual(['description', 'text']);
    for (const problem of problems) expect(problem.message).toContain('fence line');
  });

  test('a description merely mentioning brackets is fine — the rule is a whole line', () => {
    const { problems } = validateDescriptionPatch({
      kind:          'screenshot',
      description:   'A wiki page whose title reads [[Kwartaalrapportage]], with [[vkb:picture]] quoted inline.',
      text:          '[[Kwartaalrapportage]]',
      describedFrom: 'crop',
    });
    expect(problems).toEqual([]);
  });

  test('refuses a field that is not one of a description\'s', () => {
    const { problems } = validateDescriptionPatch({
      kind: 'map', description: 'A map.', text: '', describedFrom: 'crop', anchor: 'slide 7',
    });
    // `anchor` belongs to a placement; one description serves every placement.
    expect(problems.map((problem) => problem.location)).toEqual(['anchor']);
  });
});

describe('reading and writing a description', () => {
  test('a written description reads back as itself, and creates the pictures directory', async () => {
    const written = descriptionStating();
    await writeDescription(folder, written);
    expect(await readDescription(folder, FIRST_KEY)).toEqual(written);
  });

  test('the bytes are a fixed field order, so two copies of one description are byte-identical', () => {
    const inOneOrder = descriptionStating();
    const inAnother = JSON.parse(
      JSON.stringify({
        verified:      null,
        text:          inOneOrder.text,
        describedAt:   inOneOrder.describedAt,
        key:           inOneOrder.key,
        describedFrom: inOneOrder.describedFrom,
        description:   inOneOrder.description,
        kind:          inOneOrder.kind,
        schemaVersion: inOneOrder.schemaVersion,
      }),
    ) as PictureDescription;
    // Without the fixed field order two copies of one description would differ and read as a conflict.
    expect(descriptionFileContents(inAnother)).toBe(descriptionFileContents(inOneOrder));
  });

  test('a file stating another key is not a description of this one', async () => {
    await Bun.write(descriptionPathOf(folder, SECOND_KEY), descriptionFileContents(descriptionStating({ key: FIRST_KEY })));
    expect(await readDescription(folder, SECOND_KEY)).toBeNull();
  });

  test('every other way of not holding one answers null too', async () => {
    const strayKey = '0'.repeat(64);
    expect(await readDescription(folder, strayKey)).toBeNull();
    await Bun.write(descriptionPathOf(folder, strayKey), 'not json at all');
    expect(await readDescription(folder, strayKey)).toBeNull();
    await Bun.write(descriptionPathOf(folder, strayKey), JSON.stringify({ ...descriptionStating({ key: strayKey }), schemaVersion: 2 }));
    expect(await readDescription(folder, strayKey)).toBeNull();
    await Bun.write(descriptionPathOf(folder, strayKey), JSON.stringify({ ...descriptionStating({ key: strayKey }), kind: 'sketch' }));
    expect(await readDescription(folder, strayKey)).toBeNull();
  });

  test('a verdict that is not one leaves the description readable and unverified', async () => {
    const key = '1'.repeat(64);
    await Bun.write(
      descriptionPathOf(folder, key),
      JSON.stringify({ ...descriptionStating({ key }), verified: { unresolved: ['something'] } }),
    );
    const stored = await readDescription(folder, key);
    // Absence is unknown, never unsound.
    expect(stored?.verified).toBeNull();
    expect(stored?.description).toBe(descriptionStating().description);
  });

  test('listDescriptions reports what is on disk, whatever the sidecar says', async () => {
    const listingFolder = mkdtempSync(join(tmpdir(), 'vkb-picture-listing-'));
    try {
      await writeDescription(listingFolder, descriptionStating({ key: FIRST_KEY }));
      await writeDescription(listingFolder, descriptionStating({ key: SECOND_KEY }));
      await Bun.write(join(listingFolder, 'pictures', 'notes.txt'), 'not a description');
      await Bun.write(join(listingFolder, 'pictures', 'nothexadecimal.json'), '{}');
      const listed = await listDescriptions(listingFolder);
      expect(listed.map((description) => description.key)).toEqual([FIRST_KEY, SECOND_KEY]);

      // Pruning is folder-local and the join's, never a reader's.
      const sidecar = sidecarStating([{
        sha256: FIRST_KEY, bytesSha256: FIRST_KEY, kind: 'raster', coverage: 0.4, placement: 'x', furniture: false 
      }]);
      expect([...(await descriptionsOf(sidecar, listingFolder)).keys()]).toEqual([FIRST_KEY]);
    } finally {
      rmSync(listingFolder, { recursive: true, force: true });
    }
  });

  test('a folder with no pictures directory lists nothing rather than failing', async () => {
    const emptyFolder = mkdtempSync(join(tmpdir(), 'vkb-picture-empty-'));
    try {
      expect(await listDescriptions(emptyFolder)).toEqual([]);
    } finally {
      rmSync(emptyFolder, { recursive: true, force: true });
    }
  });
});

/**
 * A file a newer vkb wrote must not read as absent: the key would be re-described and `vkb picture
 * fill` would overwrite a description nothing can regenerate.
 */
describe('a description a newer schema wrote', () => {
  const NEWER_KEY = '9'.repeat(64);
  const OLDER_KEY = '8'.repeat(64);
  let newerFolder = '';

  beforeAll(async () => {
    newerFolder = mkdtempSync(join(tmpdir(), 'vkb-picture-newer-'));
    await Bun.write(
      descriptionPathOf(newerFolder, NEWER_KEY),
      `${JSON.stringify({ ...descriptionStating({ key: NEWER_KEY }), schemaVersion: 99, mood: 'a field this vkb has never heard of' }, null, 1)}\n`,
    );
    await Bun.write(
      descriptionPathOf(newerFolder, OLDER_KEY),
      `${JSON.stringify({ ...descriptionStating({ key: OLDER_KEY }), schemaVersion: 0 }, null, 1)}\n`,
    );
  });

  afterAll(() => {
    if (newerFolder) rmSync(newerFolder, { recursive: true, force: true });
  });

  test('`newer` can never collide with a description\'s own kind', () => {
    // The union discriminates on `kind`, safe only while `newer` is not one of them.
    expect(PICTURE_DESCRIPTION_KINDS as readonly string[]).not.toContain('newer');
  });

  test('reads as present, carrying the version it claims', async () => {
    expect(await readStoredDescription(newerFolder, NEWER_KEY)).toEqual({ kind: 'newer', key: NEWER_KEY, schemaVersion: 99 });
    expect(await readDescription(newerFolder, NEWER_KEY)).toBeNull();
  });

  test('a lower version stays null — this vkb wrote it and has moved on', async () => {
    expect(await readStoredDescription(newerFolder, OLDER_KEY)).toBeNull();
    expect(await readDescription(newerFolder, OLDER_KEY)).toBeNull();
  });

  test('both listings surface it, which is how the picture index counts the key as described', async () => {
    expect(await listDescriptions(newerFolder)).toEqual([{ kind: 'newer', key: NEWER_KEY, schemaVersion: 99 }]);
    const sidecar = sidecarStating([{
      sha256: NEWER_KEY, bytesSha256: NEWER_KEY, kind: 'raster', coverage: 0.4, placement: 'x', furniture: false,
    }]);
    expect((await descriptionsOf(sidecar, newerFolder)).get(NEWER_KEY)).toEqual({ kind: 'newer', key: NEWER_KEY, schemaVersion: 99 });
  });

  test('a newer file stating another key is not a description of this one either', async () => {
    const strayFolder = mkdtempSync(join(tmpdir(), 'vkb-picture-newer-stray-'));
    try {
      await Bun.write(
        descriptionPathOf(strayFolder, SECOND_KEY),
        `${JSON.stringify({ ...descriptionStating({ key: FIRST_KEY }), schemaVersion: 99 }, null, 1)}\n`,
      );
      expect(await readStoredDescription(strayFolder, SECOND_KEY)).toBeNull();
    } finally {
      rmSync(strayFolder, { recursive: true, force: true });
    }
  });
});

describe('contentOfDescriptionForComparison', () => {
  test('reads the two fields a verdict stands on, and nothing else', () => {
    const original = descriptionStating();
    // A new label, file or clock is not something anybody verified, so none may drop the verdict.
    const relabelled: PictureDescription = { ...original, kind: 'diagram' };
    const fromTheBytes: PictureDescription = { ...original, describedFrom: 'bytes' };
    const describedLater: PictureDescription = { ...original, describedAt: '2030-01-01T00:00:00.000Z' };
    const shorterText: PictureDescription = { ...original, text: 'Revenue North South' };
    const rewritten: PictureDescription = { ...original, description: 'Something else entirely.' };
    expect(contentOfDescriptionForComparison(relabelled)).toBe(contentOfDescriptionForComparison(original));
    expect(contentOfDescriptionForComparison(fromTheBytes)).toBe(contentOfDescriptionForComparison(original));
    expect(contentOfDescriptionForComparison(describedLater)).toBe(contentOfDescriptionForComparison(original));
    expect(contentOfDescriptionForComparison(shorterText)).not.toBe(contentOfDescriptionForComparison(original));
    expect(contentOfDescriptionForComparison(rewritten)).not.toBe(contentOfDescriptionForComparison(original));
  });
});

describe('pictureRecordsOf', () => {
  test('flattens the units and carries each record\'s anchor', () => {
    const sidecar = sidecarStating([
      {
        sha256: FIRST_KEY, bytesSha256: FIRST_KEY, kind: 'raster', coverage: 0.31, placement: 'a', paragraph: null, furniture: false 
      },
      {
        sha256: SECOND_KEY, bytesSha256: null, kind: 'vector', coverage: null, placement: null, paragraph: 4, furniture: true 
      },
    ]);
    expect(pictureRecordsOf(sidecar)).toEqual([
      {
        key: FIRST_KEY, bytesSha256: FIRST_KEY, kind: 'raster', coverage: 0.31, placement: 'a', paragraph: null, furniture: false, anchor: 'slide 1',
      },
      {
        key: SECOND_KEY, bytesSha256: null, kind: 'vector', coverage: null, placement: null, paragraph: 4, furniture: true, anchor: 'slide 1',
      },
    ]);
  });

  test('a v12 record reads as a raster picture keyed on its own bytes, furniture false', () => {
    // Must go through `readPictureRecord` rather than resolve v12 records a second way.
    const sidecar = sidecarStating([{ sha256: FIRST_KEY, coverage: 0.2, placement: 'x' }]);
    expect(pictureRecordsOf(sidecar)[0]).toEqual({
      key: FIRST_KEY, bytesSha256: FIRST_KEY, kind: 'raster', coverage: 0.2, placement: 'x', paragraph: null, furniture: false, anchor: 'slide 1',
    });
  });

  test('an explicit null `bytesSha256` stays null — a placement with no bytes is not a v12 record', () => {
    const sidecar = sidecarStating([{
      sha256: FIRST_KEY, bytesSha256: null, kind: 'raster', coverage: 0.2, placement: 'x', furniture: false 
    }]);
    expect(pictureRecordsOf(sidecar)[0]?.bytesSha256).toBeNull();
  });

  test('a sidecar with no units, and one with no records, contribute nothing', () => {
    expect(pictureRecordsOf(null)).toEqual([]);
    expect(pictureRecordsOf(sidecarStating([]))).toEqual([]);
  });
});

describe('the label', () => {
  test('is the first twelve hex characters, and resolves back to its key', () => {
    expect(pictureLabelOf(FIRST_KEY)).toBe(FIRST_KEY.slice(0, 12));
    const { collisions, labels } = pictureLabelsOf(sidecarStating([{ sha256: FIRST_KEY }, { sha256: SECOND_KEY }]));
    expect(labels.get(pictureLabelOf(FIRST_KEY))).toBe(FIRST_KEY);
    expect(collisions).toEqual([]);
  });

  test('two keys sharing a label inside one document are reported, and the first still resolves', () => {
    const twin = `${FIRST_KEY.slice(0, 12)}${'b'.repeat(52)}`;
    const { collisions, labels } = pictureLabelsOf(sidecarStating([{ sha256: FIRST_KEY }, { sha256: twin }]));
    // Why this is not a `Map`: an unreported collision would resolve a citation to whichever came first.
    expect(collisions).toEqual([{ label: FIRST_KEY.slice(0, 12), keys: [FIRST_KEY, twin] }]);
    expect(labels.get(FIRST_KEY.slice(0, 12))).toBe(FIRST_KEY);
  });
});

describe('isPictureKey', () => {
  test('is 64 lower-case hex characters and nothing else', () => {
    expect(isPictureKey(FIRST_KEY)).toBe(true);
    expect(isPictureKey(FIRST_KEY.toUpperCase())).toBe(false);
    expect(isPictureKey(FIRST_KEY.slice(0, 12))).toBe(false);
    expect(isPictureKey(`${FIRST_KEY}0`)).toBe(false);
  });
});
