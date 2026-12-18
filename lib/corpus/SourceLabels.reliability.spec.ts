import { mkdtemp, rm } from 'fs/promises';
import { tmpdir }      from 'os';
import { join }        from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';

import {
  DEFAULT_SOURCE_LABELS,
  describeReliability,
  effectiveReliabilityOf,
  loadSourceLabels,
  migrateLabelsForRenames,
  normalizedLabelIndex,
  normalizedReliabilityIndex,
  reliabilityIsInUse,
  resolveReliability,
  saveSourceLabels,
  sourceLabelsFingerprint,
  type LabelsAfterMigration,
  type SourceLabel,
  type SourceLabels,
} from './SourceLabels';

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

/** Run `body` with `console.error` captured, so a tolerance test can assert on the warning it emits. */
async function collectingWarnings<Result>(body: () => Promise<Result>): Promise<{ result: Result; warnings: string[] }> {
  const warnings: string[] = [];
  const originalConsoleError = console.error;
  console.error = (...messageParts: unknown[]) => void warnings.push(messageParts.join(' '));
  try {
    return { result: await body(), warnings };
  } finally {
    console.error = originalConsoleError;
  }
}

/** A record rating some paths, with the scope half at the permissive default these cases assume. */
function rated(reliabilityMode: SourceLabels['reliabilityMode'], reliability: Record<string, number>, labels: Record<string, SourceLabel> = {}): SourceLabels {
  return {
    mode: 'blacklist', labels: { ...labels }, reliabilityMode, reliability: { ...reliability }
  };
}

describe('resolveReliability', () => {
  const nestedRatings = rated('opt-out', {
    'Vendor decks':                       0.4,
    'Vendor decks/reviewed':              0.8,
    'Vendor decks/reviewed/contract.pdf': 1,
  });

  test('an exact rating beats every ancestor, and says so', () => {
    const resolved = resolveReliability(nestedRatings, 'Vendor decks/reviewed/contract.pdf');
    expect(resolved).toEqual({ reliability: 1, route: 'exact', viaPath: null });
  });

  test('the deepest rated ancestor wins over a shallower one, and names the folder it came from', () => {
    expect(resolveReliability(nestedRatings, 'Vendor decks/reviewed/deck.pptx')).toEqual({ reliability: 0.8, route: 'inherited', viaPath: 'Vendor decks/reviewed' });
    expect(resolveReliability(nestedRatings, 'Vendor decks/pitch.pptx')).toEqual({ reliability: 0.4, route: 'inherited', viaPath: 'Vendor decks' });
  });

  test('an unrated path falls through to the mode default, which is where the two modes differ', () => {
    // opt-out: unrated is fully reliable, which is what makes an untouched corpus rank as before.
    expect(resolveReliability(nestedRatings, 'Board/minutes.docx')).toEqual({ reliability: 1, route: 'default', viaPath: null });
    // opt-in: unrated is at the bottom — the whitelist of this axis.
    expect(resolveReliability(rated('opt-in', {}), 'Board/minutes.docx')).toEqual({ reliability: 0, route: 'default', viaPath: null });
  });

  test('precedence is identical in opt-in — only the fallback changes', () => {
    const optIn = rated('opt-in', { Reviewed: 0.9, 'Reviewed/draft.docx': 0.2 });
    expect(effectiveReliabilityOf(optIn, 'Reviewed/final.docx')).toBe(0.9);
    expect(effectiveReliabilityOf(optIn, 'Reviewed/draft.docx')).toBe(0.2);
    expect(effectiveReliabilityOf(optIn, 'Elsewhere/note.docx')).toBe(0);
  });

  /** A rating of 0 is a decision; a truthiness check would read the folder above instead. */
  test('a rating of 0 is an entry, not an absence — at the document and at an ancestor', () => {
    const zeroed = rated('opt-out', { 'Vendor decks': 0.4, 'Vendor decks/pitch.pptx': 0 });
    expect(resolveReliability(zeroed, 'Vendor decks/pitch.pptx')).toEqual({ reliability: 0, route: 'exact', viaPath: null });

    const zeroedFolder = rated('opt-out', { Vendor: 0.4, 'Vendor/decks': 0 });
    expect(resolveReliability(zeroedFolder, 'Vendor/decks/pitch.pptx')).toEqual({ reliability: 0, route: 'inherited', viaPath: 'Vendor/decks' });
  });

  test('only a *proper* ancestor is inherited from, so a rated document is never its own folder', () => {
    const fileOnly = rated('opt-out', { 'Vendor decks/pitch.pptx': 0.2 });
    expect(resolveReliability(fileOnly, 'Vendor decks/pitch.pptx/inner.pptx')).toEqual({ reliability: 0.2, route: 'inherited', viaPath: 'Vendor decks/pitch.pptx' });
    expect(resolveReliability(fileOnly, 'Vendor decks/other.pptx')).toEqual({ reliability: 1, route: 'default', viaPath: null });
  });

  test('a folder rating never matches a sibling whose name merely starts with it', () => {
    const ratings = rated('opt-out', { Vendor: 0.2 });
    expect(effectiveReliabilityOf(ratings, 'Vendors/pitch.pptx')).toBe(1);
    expect(effectiveReliabilityOf(ratings, 'Vendor/pitch.pptx')).toBe(0.2);
  });

  test('a key is spelled the way a label key is: anchored, decomposed, either way round', () => {
    const anchoredAndDecomposed = rated('opt-out', { [`/${'Café'.normalize('NFD')}/`]: 0.3 });
    expect(effectiveReliabilityOf(anchoredAndDecomposed, 'Café/plan.docx'.normalize('NFC'))).toBe(0.3);
  });

  /** Both walks share one `WeakMap` keyed on the record, so the two records must never be confused. */
  test('the shared memo never answers one axis out of the other axis\'s index', () => {
    const both = rated('opt-out', { Vendor: 0.5 }, { Vendor: 'ignored' });
    expect(normalizedLabelIndex(both).get('Vendor')).toBe('ignored');
    expect(normalizedReliabilityIndex(both).get('Vendor')).toBe(0.5);
    expect(normalizedLabelIndex(both).get('Vendor')).toBe('ignored');
    expect(normalizedReliabilityIndex(both).get('Vendor')).toBe(0.5);
  });
});

describe('reliabilityIsInUse', () => {
  test('is false for the untouched state, so no human-readable surface grows a line nobody asked for', () => {
    expect(reliabilityIsInUse(DEFAULT_SOURCE_LABELS)).toBe(false);
    expect(reliabilityIsInUse(rated('opt-out', {}))).toBe(false);
  });

  test('is true as soon as anything is rated', () => {
    expect(reliabilityIsInUse(rated('opt-out', { Vendor: 0.4 }))).toBe(true);
  });

  test('is true in opt-in even with nothing rated, because there every document sits at 0', () => {
    expect(reliabilityIsInUse(rated('opt-in', {}))).toBe(true);
  });

  test('counts the entries RESOLUTION can reach, not the keys the file happens to hold', () => {
    // A key normalizing to nothing matches no path, so it must not count as rating something.
    expect(reliabilityIsInUse(rated('opt-out', Object.fromEntries([['/', 0.4]])))).toBe(false);
  });
});

/** Shipped contract: `lib/ui/web/ReliabilityStars.ts` spells it again and is held to this table. */
describe('describeReliability', () => {
  const expectedRenderings: [number, string][] = [
    [0, '☆☆☆☆☆ (0)'],
    [0.1, '½☆☆☆☆ (0.1)'],
    [0.25, '★½☆☆☆ (0.25)'],
    [0.7, '★★★½☆ (0.7)'],
    [1, '★★★★★ (1)'],
  ];

  for (const [reliability, expectedRendering] of expectedRenderings) {
    test(`${reliability} reads as ${expectedRendering}`, () => {
      expect(describeReliability(reliability)).toBe(expectedRendering);
    });
  }

  test('every rendering is exactly five glyphs, whatever the number rounds to', () => {
    for (let halfStepCount = 0; halfStepCount <= 10; halfStepCount++) {
      const [stars] = describeReliability(halfStepCount / 10).split(' ');
      expect([halfStepCount, [...(stars ?? '')].length]).toEqual([halfStepCount, 5]);
    }
  });

  test('the glyphs round and the number does not, because a hand edit may be finer than a star', () => {
    expect(describeReliability(0.73)).toBe('★★★½☆ (0.73)');
  });
});

describe('loadSourceLabels, the reliability half', () => {
  async function loadFromContents(contents: string): Promise<{ result: SourceLabels; warnings: string[] }> {
    const directory = await createTemporaryDirectory('vkb-reliability-load-');
    const labelsFilePath = join(directory, 'labels.json');
    await Bun.write(labelsFilePath, contents);
    return await collectingWarnings(() => loadSourceLabels(labelsFilePath));
  }

  test('a file with neither key is the untouched state, and says nothing about it', async () => {
    const { result, warnings } = await loadFromContents(JSON.stringify({ mode: 'blacklist', labels: { Drafts: 'ignored' } }));
    expect(result.reliabilityMode).toBe('opt-out');
    expect(result.reliability).toEqual({});
    expect(effectiveReliabilityOf(result, 'Drafts/plan.docx')).toBe(1);
    expect(warnings).toEqual([]);
  });

  test('a well-formed file round-trips both keys', async () => {
    const { result, warnings } = await loadFromContents(
      JSON.stringify({
        mode: 'blacklist', labels: {}, reliabilityMode: 'opt-in', reliability: { 'Vendor decks': 0.4, 'Vendor decks/contract.pdf': 1 }
      }),
    );
    expect(result.reliabilityMode).toBe('opt-in');
    expect(result.reliability).toEqual({ 'Vendor decks': 0.4, 'Vendor decks/contract.pdf': 1 });
    expect(warnings).toEqual([]);
  });

  test('an unknown reliability mode reads as opt-out, keeping the ratings it can understand', async () => {
    const { result, warnings } = await loadFromContents(
      JSON.stringify({ mode: 'blacklist', reliabilityMode: 'sometimes', reliability: { Vendor: 0.4 } }),
    );
    expect(result.reliabilityMode).toBe('opt-out');
    expect(result.reliability).toEqual({ Vendor: 0.4 });
    expect(warnings.join('\n')).toContain('unknown reliability mode');
  });

  test('a reliability value that is not an object is ignored with a warning', async () => {
    const { result, warnings } = await loadFromContents(JSON.stringify({ mode: 'blacklist', reliability: ['Vendor'] }));
    expect(result.reliability).toEqual({});
    expect(warnings.join('\n')).toContain('"reliability" value that is not an object');
  });

  /** Out-of-range values are dropped, never clamped. */
  test('a rating that is not a finite number from 0 to 1 is dropped, named, and the rest survive', async () => {
    const { result, warnings } = await loadFromContents(
      JSON.stringify({
        mode:        'blacklist',
        reliability: {
          'Too high':  1.5,
          'Too low':   -0.1,
          'A string':  '0.5',
          'A boolean': true,
          'A null':    null,
          'An object': { value: 0.5 },
          '':          0.5,
          Kept:        0.25,
        },
      }),
    );
    expect(result.reliability).toEqual({ Kept: 0.25 });
    // One warning per dropped entry: six bad values plus the empty key.
    expect(warnings.length).toBe(7);
    expect(warnings.join('\n')).toContain('rates "Too high" as 1.5');
    expect(warnings.join('\n')).toContain('rating with an empty path');
  });

  test('0 and 1 are ratings, not rejections — the two ends of the range are inside it', async () => {
    const { result, warnings } = await loadFromContents(JSON.stringify({ mode: 'blacklist', reliability: { Worst: 0, Best: 1 } }));
    expect(result.reliability).toEqual({ Worst: 0, Best: 1 });
    expect(warnings).toEqual([]);
  });

  test('keys are normalized on the way in, so the stored spelling never decides a match', async () => {
    const { result } = await loadFromContents(JSON.stringify({ mode: 'blacklist', reliability: { [`/${'Café'.normalize('NFD')}/`]: 0.3 } }));
    expect(Object.keys(result.reliability)).toEqual(['Café'.normalize('NFC')]);
  });

  test('a folder called __proto__ is stored as a rating, not applied to the prototype', async () => {
    const { result } = await loadFromContents('{"mode": "blacklist", "reliability": {"__proto__": 0.5}}');
    expect(effectiveReliabilityOf(result, '__proto__/secret.docx')).toBe(0.5);
    expect(Object.getPrototypeOf(result.reliability)).toBe(Object.prototype);
  });
});

describe('saveSourceLabels, the reliability half', () => {
  test('writes all four keys, ratings in canonical spelling and sorted by code point', async () => {
    const directory = await createTemporaryDirectory('vkb-reliability-save-');
    const labelsFilePath = join(directory, 'labels.json');
    await saveSourceLabels(rated('opt-in', { Zeta: 0.5, '/Alpha/': 1, [`${'Café'.normalize('NFD')}`]: 0 }), labelsFilePath);

    expect(await Bun.file(labelsFilePath).text()).toBe(
      [
        '{',
        '  "mode": "blacklist",',
        '  "labels": {},',
        '  "reliabilityMode": "opt-in",',
        '  "reliability": {',
        '    "Alpha": 1,',
        `    "${'Café'.normalize('NFC')}": 0,`,
        '    "Zeta": 0.5',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  });

  test('keeps every explicit rating, including one a rated ancestor already implies', async () => {
    const directory = await createTemporaryDirectory('vkb-reliability-prune-');
    const labelsFilePath = join(directory, 'labels.json');
    await saveSourceLabels(rated('opt-out', { Vendor: 0.4, 'Vendor/pitch.pptx': 0.4, 'Vendor/contract.pdf': 1 }), labelsFilePath);

    const reloaded = await loadSourceLabels(labelsFilePath);
    expect(Object.keys(reloaded.reliability)).toEqual(['Vendor', 'Vendor/contract.pdf', 'Vendor/pitch.pptx']);
  });

  test('a rating survives its folder being re-rated, which is the whole reason nothing is pruned', async () => {
    const directory = await createTemporaryDirectory('vkb-reliability-reflip-');
    const labelsFilePath = join(directory, 'labels.json');
    await saveSourceLabels(rated('opt-out', { Vendor: 0.4, 'Vendor/pitch.pptx': 0.4 }), labelsFilePath);

    const afterFirstSave = await loadSourceLabels(labelsFilePath);
    await saveSourceLabels({ ...afterFirstSave, reliability: { ...afterFirstSave.reliability, Vendor: 1 } }, labelsFilePath);

    const afterFlip = await loadSourceLabels(labelsFilePath);
    expect(effectiveReliabilityOf(afterFlip, 'Vendor/pitch.pptx')).toBe(0.4);
    expect(effectiveReliabilityOf(afterFlip, 'Vendor/other.pptx')).toBe(1);
  });

  test('the untouched state is still written out in full, so the file never has to be read by its silence', async () => {
    const directory = await createTemporaryDirectory('vkb-reliability-default-');
    const labelsFilePath = join(directory, 'labels.json');
    await saveSourceLabels(DEFAULT_SOURCE_LABELS, labelsFilePath);
    expect(JSON.parse(await Bun.file(labelsFilePath).text())).toEqual({
      mode: 'blacklist', labels: {}, reliabilityMode: 'opt-out', reliability: {}
    });
  });
});

describe('sourceLabelsFingerprint over all four fields', () => {
  test('changes when a rating changes, even though not one label moved', () => {
    const before = sourceLabelsFingerprint(rated('opt-out', { Vendor: 0.4 }));
    expect(sourceLabelsFingerprint(rated('opt-out', { Vendor: 0.5 }))).not.toBe(before);
    expect(sourceLabelsFingerprint(rated('opt-out', { Vendor: 0.4, Board: 1 }))).not.toBe(before);
    expect(sourceLabelsFingerprint(rated('opt-out', {}))).not.toBe(before);
  });

  test('changes when the reliability mode changes, even though not one rating moved', () => {
    expect(sourceLabelsFingerprint(rated('opt-in', { Vendor: 0.4 }))).not.toBe(sourceLabelsFingerprint(rated('opt-out', { Vendor: 0.4 })));
  });

  test('is stable across key order and across the spellings that name one path, exactly as resolution is', () => {
    expect(sourceLabelsFingerprint(rated('opt-out', { Zeta: 0.5, Alpha: 1 }))).toBe(sourceLabelsFingerprint(rated('opt-out', { Alpha: 1, Zeta: 0.5 })));
    expect(sourceLabelsFingerprint(rated('opt-out', { [`/${'Café'.normalize('NFD')}/`]: 0.3 }))).toBe(
      sourceLabelsFingerprint(rated('opt-out', { ['Café'.normalize('NFC')]: 0.3 })),
    );
  });

  test('an untouched corpus fingerprints as the default, so adding the axis rebuilds nothing twice', async () => {
    const directory = await createTemporaryDirectory('vkb-reliability-fingerprint-');
    const labelsFilePath = join(directory, 'labels.json');
    await Bun.write(labelsFilePath, JSON.stringify({ mode: 'blacklist', labels: {} }));
    expect(sourceLabelsFingerprint(await loadSourceLabels(labelsFilePath))).toBe(sourceLabelsFingerprint(DEFAULT_SOURCE_LABELS));
  });
});

describe('migrateLabelsForRenames over both records', () => {
  async function labelsFileIn(prefix: string): Promise<string> {
    return join(await createTemporaryDirectory(prefix), 'labels.json');
  }

  /** Writes the labels where the migration reads them, then migrates: it reads the file, never a record. */
  async function migrateThroughFile(
    startingLabels: SourceLabels,
    renames: { oldPath: string; newPath: string }[],
    labelsFilePath: string,
  ): Promise<LabelsAfterMigration> {
    await Bun.write(labelsFilePath, JSON.stringify(startingLabels));
    return migrateLabelsForRenames(renames, labelsFilePath);
  }

  test('a rating follows the document, in its answer and on disk, and reports which record moved', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-');
    const { migrations, sourceLabels: afterMigration } = await migrateThroughFile(
      rated('opt-out', { 'Vendor/pitch.pptx': 0.4 }),
      [{ oldPath: 'Vendor/pitch.pptx', newPath: 'Vendor/pitch v2.pptx' }],
      labelsFilePath,
    );

    expect(migrations).toEqual([{
      record: 'reliability', oldPath: 'Vendor/pitch.pptx', newPath: 'Vendor/pitch v2.pptx', reliability: 0.4, blockedByExistingReliability: null
    }]);
    expect(afterMigration.reliability).toEqual({ 'Vendor/pitch v2.pptx': 0.4 });
    expect((JSON.parse(await Bun.file(labelsFilePath).text()) as SourceLabels).reliability).toEqual({ 'Vendor/pitch v2.pptx': 0.4 });
  });

  test('one rename moves both records and reports one migration each', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-');
    const { migrations, sourceLabels: afterMigration } = await migrateThroughFile(
      rated('opt-out', { 'Programma/teams.png': 0.9 }, { 'Programma/teams.png': 'data' }),
      [{ oldPath: 'Programma/teams.png', newPath: 'Programma/teams v2.png' }],
      labelsFilePath,
    );

    expect(migrations.map((migration) => migration.record)).toEqual(['label', 'reliability']);
    expect(afterMigration.labels).toEqual({ 'Programma/teams v2.png': 'data' });
    expect(afterMigration.reliability).toEqual({ 'Programma/teams v2.png': 0.9 });
  });

  test('a rating of 0 follows too, since the write is not decided by a truthiness test', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-');
    await migrateThroughFile(rated('opt-out', { 'Vendor/pitch.pptx': 0 }), [{ oldPath: 'Vendor/pitch.pptx', newPath: 'Vendor/pitch v2.pptx' }], labelsFilePath);
    expect((JSON.parse(await Bun.file(labelsFilePath).text()) as SourceLabels).reliability).toEqual({ 'Vendor/pitch v2.pptx': 0 });
  });

  test('an inherited rating is left alone — the rated folder still answers for the new path', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-');
    const startingLabels = rated('opt-out', { Vendor: 0.4 });
    const { migrations } = await migrateThroughFile(startingLabels, [{ oldPath: 'Vendor/pitch.pptx', newPath: 'Vendor/pitch v2.pptx' }], labelsFilePath);
    expect(migrations).toEqual([]);
    expect(await Bun.file(labelsFilePath).text()).toBe(JSON.stringify(startingLabels));
  });

  test('refuses to overwrite a rating the new path already carries, and reports it', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-');
    const startingLabels = rated('opt-out', { 'Vendor/a.pptx': 1, 'Vendor/b.pptx': 0.2 });
    const { migrations, sourceLabels: afterMigration } = await migrateThroughFile(startingLabels, [{ oldPath: 'Vendor/a.pptx', newPath: 'Vendor/b.pptx' }], labelsFilePath);

    expect(migrations).toEqual([{
      record: 'reliability', oldPath: 'Vendor/a.pptx', newPath: 'Vendor/b.pptx', reliability: 1, blockedByExistingReliability: 0.2
    }]);
    expect(afterMigration.reliability).toEqual({ 'Vendor/a.pptx': 1, 'Vendor/b.pptx': 0.2 });
    expect(await Bun.file(labelsFilePath).text()).toBe(JSON.stringify(startingLabels));
  });

  test('a blocked rating of 0 at the destination is still a refusal, not an empty destination', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-');
    const startingLabels = rated('opt-out', { 'Vendor/a.pptx': 1, 'Vendor/b.pptx': 0 });
    const { migrations: [migration], sourceLabels: afterMigration } = await migrateThroughFile(
      startingLabels,
      [{ oldPath: 'Vendor/a.pptx', newPath: 'Vendor/b.pptx' }],
      labelsFilePath,
    );

    expect(migration?.record === 'reliability' && migration.blockedByExistingReliability).toBe(0);
    expect(afterMigration.reliability).toEqual({ 'Vendor/a.pptx': 1, 'Vendor/b.pptx': 0 });
    // Separates `blockedBy === null` from `!blockedBy`: a 0 rating at the destination still blocks.
    expect(await Bun.file(labelsFilePath).text()).toBe(JSON.stringify(startingLabels));
  });

  /**
   * `__proto__` is a legal file name; assigning `record.__proto__ = 0.9` is a silent no-op, which is
   * why `moveExactEntry` rebuilds through `Object.fromEntries`.
   */
  test('a path spelled `__proto__` moves in and out as an ordinary entry, never as a prototype', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-proto-');
    const { sourceLabels: afterMigration } = await migrateThroughFile(rated('opt-out', Object.fromEntries([['__proto__', 0.5], ['Vendor/pitch.pptx', 0.9]])), [
      { oldPath: '__proto__', newPath: 'Vendor/archived proto' },
      { oldPath: 'Vendor/pitch.pptx', newPath: '__proto__' },
    ], labelsFilePath);

    const { reliability } = afterMigration;
    expect(Object.getPrototypeOf(reliability)).toBe(Object.prototype);
    // Own descriptor, because `reliability['__proto__']` would answer `Object.prototype` on a lost entry.
    expect(Object.getOwnPropertyDescriptor(reliability, '__proto__')?.value).toBe(0.9);
    expect(reliability['Vendor/archived proto']).toBe(0.5);
    expect(effectiveReliabilityOf(afterMigration, '__proto__')).toBe(0.9);
    const onDisk = JSON.parse(await Bun.file(labelsFilePath).text()) as SourceLabels;
    expect(Object.getOwnPropertyDescriptor(onDisk.reliability, '__proto__')?.value).toBe(0.9);
  });

  test('one record moving is enough to save, and the other is written as it stands', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-');
    await migrateThroughFile(
      rated('opt-out', { Vendor: 0.4 }, { 'Vendor/pitch.pptx': 'ignored' }),
      [{ oldPath: 'Vendor/pitch.pptx', newPath: 'Vendor/pitch v2.pptx' }],
      labelsFilePath,
    );

    const onDisk = JSON.parse(await Bun.file(labelsFilePath).text()) as SourceLabels;
    expect(onDisk.labels).toEqual({ 'Vendor/pitch v2.pptx': 'ignored' });
    expect(onDisk.reliability).toEqual({ Vendor: 0.4 });
  });

  test('answers a record of its own: the rating after a migration answers for the new path', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-');
    const labelsTheSyncLoaded = rated('opt-out', { 'Vendor/pitch.pptx': 0.4 });

    expect(effectiveReliabilityOf(labelsTheSyncLoaded, 'Vendor/pitch.pptx')).toBe(0.4);
    const fingerprintBefore = sourceLabelsFingerprint(labelsTheSyncLoaded);

    const { sourceLabels: afterMigration } = await migrateThroughFile(
      labelsTheSyncLoaded,
      [{ oldPath: 'Vendor/pitch.pptx', newPath: 'Vendor/pitch v2.pptx' }],
      labelsFilePath,
    );

    expect(afterMigration).not.toBe(labelsTheSyncLoaded);
    expect(effectiveReliabilityOf(afterMigration, 'Vendor/pitch v2.pptx')).toBe(0.4);
    expect(effectiveReliabilityOf(afterMigration, 'Vendor/pitch.pptx')).toBe(1);
    expect(normalizedReliabilityIndex(afterMigration).has('Vendor/pitch.pptx')).toBe(false);
    expect(sourceLabelsFingerprint(afterMigration)).not.toBe(fingerprintBefore);
  });

  test('moves the spelling resolution was actually using when two keys collide', async () => {
    const labelsFilePath = await labelsFileIn('vkb-reliability-rename-');
    const { migrations: [migration], sourceLabels: afterMigration } = await migrateThroughFile(
      rated('opt-out', { '/Vendor/a.pptx/': 1, 'Vendor/a.pptx': 0.2 }),
      [{ oldPath: 'Vendor/a.pptx', newPath: 'Vendor/b.pptx' }],
      labelsFilePath,
    );

    // Last spelling wins as the file is read, so that is the one that moves.
    expect(migration?.record === 'reliability' && migration.reliability).toBe(0.2);
    expect(afterMigration.reliability).toEqual({ 'Vendor/b.pptx': 0.2 });
  });
});
