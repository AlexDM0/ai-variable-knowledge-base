/** Both strips are pinned separately: with both in place a round trip passes if either one is removed. */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import { testCard }           from './CardFixtures';
import { loadCard, saveCard } from './CardIo';
import {
  CARD_SCHEMA_VERSION,
  emptyCardDocument,
  RETIRED_CARD_FIELDS,
  RETIRED_CARD_SUBFIELDS,
  validateCardDocument,
  type CardDocument,
  type CardQualityEstimate
} from './CardSchema';

const scratchDirectory = mkdtempSync(join(tmpdir(), 'vkb-card-io-'));

afterAll(() => {
  rmSync(scratchDirectory, { recursive: true, force: true });
});

const IMAGES = {
  'slide-7-revenue-chart': {
    anchor:        'slide 7',
    kind:          'chart',
    description:   'Quarterly revenue by region, with the two largest regions labelled.',
    text:          'Revenue per region\nNorth 4.2\nSouth 3.1',
    pictureSha256: 'a'.repeat(64),
  },
};

const QUALITY: CardQualityEstimate = {
  estimate: 0.85,
  basis:    'Signed and dated on its title page; every figure in the text matches the table on page 4.',
};

// Each retired field holds a value a judging loader would refuse.
function versionOneCardCarryingRetiredFields(): Record<string, unknown> {
  return {
    ...testCard({ quality: QUALITY }),
    images:        IMAGES,
    scaffold:      true,
    type:          'presentation (pptx)',
    date:          { text: '2026-01-01', value: '2026-01-01', origin: 'stated' },
    schemaVersion: 1,
    people:        42,
    decisions:     null,
    changelog:     'one revision, written where an array belonged',
    preamble:      false,
    extraSections: 'not a list of sections',
    sectionOrder:  7,
    trailer:       ['not', 'a', 'string'],
    verified:      { sourceVersion: 0, sound: 'maybe', unresolved: 'everything' },
  };
}

function writeRawCard(name: string, card: Record<string, unknown>): string {
  const cardPath = join(scratchDirectory, `${name}.json`);
  writeFileSync(cardPath, `${JSON.stringify(card, null, 2)}\n`);
  return cardPath;
}

// Read off the bytes, not off a parse.
function retiredKeysInBytes(cardPath: string): string[] {
  const bytes = readFileSync(cardPath, 'utf8');
  return RETIRED_CARD_FIELDS.filter((field) => bytes.includes(`"${field}":`));
}

describe('a v1 card carrying every retired field', () => {
  test('the fixture does carry all eleven, as keys a v1 file really had', () => {
    const cardPath = writeRawCard('fixture-check', versionOneCardCarryingRetiredFields());
    expect(retiredKeysInBytes(cardPath)).toEqual([...RETIRED_CARD_FIELDS]);
  });

  test('loads, as the current schema, with none of them on the loaded card', async () => {
    const card = await loadCard(writeRawCard('loaded', versionOneCardCarryingRetiredFields()));
    expect(card.schemaVersion).toBe(CARD_SCHEMA_VERSION);
    expect(RETIRED_CARD_FIELDS.filter((field) => field in card)).toEqual([]);
    expect(card.quality).toEqual(QUALITY);
  });

  test('saved after loading, its bytes hold none of them, and quality survives unchanged', async () => {
    const original = versionOneCardCarryingRetiredFields();
    const savedPath = join(scratchDirectory, 'saved.json');
    await saveCard(savedPath, await loadCard(writeRawCard('before-save', original)));

    expect(retiredKeysInBytes(savedPath)).toEqual([]);
    const saved = JSON.parse(readFileSync(savedPath, 'utf8')) as Record<string, unknown>;
    expect(saved['schemaVersion']).toBe(CARD_SCHEMA_VERSION);
    expect(saved['quality']).toEqual(QUALITY);
    for (const keptField of ['title', 'sources', 'purpose', 'keyPoints', 'status', 'sourceVersion']) {
      expect(saved[keptField], keptField).toEqual(original[keptField]);
    }
    expect(saved['date'], 'date keeps the words a reader wrote, and only those').toEqual({ text: '2026-01-01' });
  });
});

describe('saveCard on a card object that never went through loadCard', () => {
  test('writes none of the retired fields, and stamps the current schema', async () => {
    const savedPath = join(scratchDirectory, 'cast.json');
    await saveCard(savedPath, versionOneCardCarryingRetiredFields() as unknown as CardDocument);
    expect(retiredKeysInBytes(savedPath)).toEqual([]);
    expect((JSON.parse(readFileSync(savedPath, 'utf8')) as Record<string, unknown>)['schemaVersion']).toBe(CARD_SCHEMA_VERSION);
  });

  test('keeps a key this build neither declares nor has retired — the list is explicit on purpose', async () => {
    const cardFromALaterBuild = { ...testCard(), fieldFromALaterBuild: 'written by a newer vkb' };
    const savedPath = join(scratchDirectory, 'later-build.json');
    await saveCard(savedPath, await loadCard(writeRawCard('later-build-source', cardFromALaterBuild)));
    expect(readFileSync(savedPath, 'utf8')).toContain('"fieldFromALaterBuild": "written by a newer vkb"');
  });
});

describe('a card from a newer schema', () => {
  const newerSchemaVersion = CARD_SCHEMA_VERSION + 1;

  test('is refused by loadCard with the upgrade message, never read as current', async () => {
    const cardPath = writeRawCard('newer', { ...testCard(), schemaVersion: newerSchemaVersion });
    await expect(loadCard(cardPath)).rejects.toThrow('upgrade vkb');
  });

  test('is refused by saveCard, and nothing is written', async () => {
    const savedPath = join(scratchDirectory, 'newer-saved.json');
    await expect(saveCard(savedPath, { ...testCard(), schemaVersion: newerSchemaVersion })).rejects.toThrow('upgrade vkb');
    expect(existsSync(savedPath)).toBe(false);
  });
});

describe('a schemaVersion no vkb ever wrote', () => {
  for (const unwrittenSchemaVersion of [0, -1, 1.5]) {
    test(`${unwrittenSchemaVersion} is refused by loadCard with the field path, never stamped current`, async () => {
      const cardPath = writeRawCard(`unwritten-schema-${unwrittenSchemaVersion}`, { ...testCard(), schemaVersion: unwrittenSchemaVersion });
      await expect(loadCard(cardPath)).rejects.toThrow('schemaVersion: must be a whole number');
    });
  }

  test('is refused by saveCard, and nothing is written', async () => {
    const savedPath = join(scratchDirectory, 'unwritten-schema-saved.json');
    await expect(saveCard(savedPath, { ...testCard(), schemaVersion: 1.5 })).rejects.toThrow('schemaVersion: must be a whole number');
    expect(existsSync(savedPath)).toBe(false);
  });

  test('every whole version from 1 to the current one is still accepted', () => {
    for (let schemaVersion = 1; schemaVersion <= CARD_SCHEMA_VERSION; schemaVersion++) {
      expect(validateCardDocument({ ...testCard(), schemaVersion }).filter((problem) => problem.location === 'schemaVersion')).toEqual([]);
    }
  });
});

describe('a sourceVersion no manifest ever held', () => {
  // A stored `0` would collide with the in-memory adopted sentinel.
  for (const unheldSourceVersion of [0, -1, 1.5]) {
    test(`${unheldSourceVersion} makes the card unreadable, with the field path`, async () => {
      const cardPath = writeRawCard(`unheld-source-version-${unheldSourceVersion}`, { ...testCard(), sourceVersion: unheldSourceVersion });
      await expect(loadCard(cardPath)).rejects.toThrow('sourceVersion: must be the manifest version');
    });
  }

  test('"adopted", a real version and null still load, each exactly as written', async () => {
    for (const heldSourceVersion of ['adopted', 3, null] as const) {
      const cardPath = writeRawCard(`held-source-version-${String(heldSourceVersion)}`, { ...testCard(), sourceVersion: heldSourceVersion });
      expect((await loadCard(cardPath)).sourceVersion).toBe(heldSourceVersion);
    }
  });

  test('is refused by saveCard, and nothing is written', async () => {
    const savedPath = join(scratchDirectory, 'unheld-source-version-saved.json');
    await expect(saveCard(savedPath, testCard({ sourceVersion: 0 }))).rejects.toThrow('sourceVersion: must be the manifest version');
    expect(existsSync(savedPath)).toBe(false);
  });
});

describe('the four names schema v3 retired', () => {
  function versionTwoCard(): Record<string, unknown> {
    return {
      ...testCard(),
      schemaVersion: 2,
      scaffold:      true,
      type:          'presentation (pptx)',
      date:          { text: 'May 2026 (title slide)', value: '2026-05', origin: 'stated' },
    };
  }

  async function loadedAndSaved(caseName: string): Promise<{ loaded: Record<string, unknown>; saved: Record<string, unknown> }> {
    const loaded = await loadCard(writeRawCard(`v3-retired-${caseName}`, versionTwoCard())) as unknown as Record<string, unknown>;
    const savedPath = join(scratchDirectory, `v3-retired-${caseName}-saved.json`);
    await saveCard(savedPath, loaded as unknown as CardDocument);
    return { loaded, saved: JSON.parse(readFileSync(savedPath, 'utf8')) as Record<string, unknown> };
  }

  for (const retiredField of ['scaffold', 'type'] as const) {
    test(`${retiredField} is gone from the loaded card and from the saved bytes`, async () => {
      const { loaded, saved } = await loadedAndSaved(retiredField);
      expect(Object.keys(loaded), 'loaded').not.toContain(retiredField);
      expect(Object.keys(saved), 'saved').not.toContain(retiredField);
    });
  }

  for (const { field, subfield } of RETIRED_CARD_SUBFIELDS) {
    test(`${field}.${subfield} is gone from the loaded card and from the saved bytes`, async () => {
      const { loaded, saved } = await loadedAndSaved(`${field}-${subfield}`);
      expect(Object.keys(loaded[field] as object), 'loaded').not.toContain(subfield);
      expect(Object.keys(saved[field] as object), 'saved').not.toContain(subfield);
    });
  }

  test('what the four stood beside is untouched — the control', async () => {
    const { loaded, saved } = await loadedAndSaved('control');
    expect((loaded['date'] as { text: string }).text).toBe('May 2026 (title slide)');
    expect(saved['date']).toEqual({ text: 'May 2026 (title slide)' });
    expect(saved['status'], 'a sibling object keeps its own value/text pair').toEqual(testCard().status);
    expect(saved['purpose']).toBe(testCard().purpose);
  });

  test('stripping a subfield leaves the caller\'s own object alone', async () => {
    const card = { ...testCard(), date: { text: '2026-05', value: '2026-05', origin: 'stated' } } as unknown as CardDocument;
    await saveCard(join(scratchDirectory, 'not-mutated.json'), card);
    expect(Object.keys(card.date as object)).toEqual(['text', 'value', 'origin']);
  });

  test('a date that lived only in the retired `value` is adopted into an empty `text`', async () => {
    const dateInTheDerivedHalfAlone: Record<string, unknown> = { ...testCard(), schemaVersion: 2, date: { text: '', value: '2026-05', origin: 'stated' } };
    const loaded = await loadCard(writeRawCard('v3-date-value-only', dateInTheDerivedHalfAlone));
    expect(loaded.date).toEqual({ text: '2026-05' });
    const savedPath = join(scratchDirectory, 'v3-date-value-only-saved.json');
    await saveCard(savedPath, loaded);
    expect((JSON.parse(readFileSync(savedPath, 'utf8')) as Record<string, unknown>)['date']).toEqual({ text: '2026-05' });
  });

  test('a save never adopts: a date cleared to "" stays cleared, whatever is in memory beside it', async () => {
    const clearedByAReader = { ...testCard(), date: { text: '', value: '2026-05', origin: 'stated' } } as unknown as CardDocument;
    const savedPath = join(scratchDirectory, 'v3-date-cleared-not-adopted.json');
    await saveCard(savedPath, clearedByAReader);
    expect((JSON.parse(readFileSync(savedPath, 'utf8')) as Record<string, unknown>)['date']).toEqual({ text: '' });
  });

  test('a card stating none of the four loads, and is what this build writes', async () => {
    const cleanCard: Record<string, unknown> = { ...testCard(), schemaVersion: CARD_SCHEMA_VERSION, date: { text: 'May 2026' } };
    const loaded = await loadCard(writeRawCard('v3-clean', cleanCard));
    expect(loaded.date).toEqual({ text: 'May 2026' });
    expect(loaded.title).toBe(testCard().title);
  });
});

describe('saveCard replaces a card rather than rewriting it in place', () => {
  test('the file after a save is a new one renamed over the old, never the old one truncated and refilled', async () => {
    // Asserted by mechanism: a truncating write keeps the inode, a rename replaces it.
    const cardPath = writeRawCard('replaced-by-rename', { ...testCard() });
    const inodeBefore = statSync(cardPath).ino;
    await saveCard(cardPath, testCard({ purpose: 'A revised reading of this document.' }));
    expect(statSync(cardPath).ino).not.toBe(inodeBefore);
    expect(readFileSync(cardPath, 'utf8')).toContain('A revised reading of this document.');
  });

  test('a first save still creates the directory it goes into', async () => {
    const cardPath = join(scratchDirectory, 'a category nothing has written into yet', 'First.json');
    await saveCard(cardPath, testCard());
    expect((JSON.parse(readFileSync(cardPath, 'utf8')) as Record<string, unknown>)['title']).toBe(testCard().title);
  });
});

describe('a card that is not valid JSON', () => {
  test('is reported by its path, and by not one word of what it says', async () => {
    const cardPath = join(scratchDirectory, 'missing-a-quote.json');
    writeFileSync(cardPath, '{"purpose": wombatSentinel is what a reader wrote here}\n');
    const error = await loadCard(cardPath).then(() => null, (thrown: unknown) => thrown as Error);
    expect(error?.message).toContain(cardPath);
    expect(error?.message).toContain('is not valid JSON');
    expect(error?.message).not.toContain('wombatSentinel');
  });
});

test('no retired name is a field of the current card', () => {
  const liveFields = Object.keys(emptyCardDocument());
  expect(RETIRED_CARD_FIELDS.filter((field) => liveFields.includes(field))).toEqual([]);
});

test('no retired subfield is still declared by the object that held it', () => {
  const emptyCard = emptyCardDocument() as unknown as Record<string, Record<string, unknown>>;
  const stillDeclared = RETIRED_CARD_SUBFIELDS.filter(({ field, subfield }) => subfield in (emptyCard[field] ?? {}));
  expect(stillDeclared).toEqual([]);
});
