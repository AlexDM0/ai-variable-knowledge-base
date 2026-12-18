/**
 * A probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
 * Fixtures mix v13 and v12 sidecars: a v12 record states no `kind`, `bytesSha256` or `furniture`.
 */
import { describe, expect, test } from 'bun:test';

import { runScratchCorpusProbe }                from '../tooling/dev/CompileScratchCorpus';
import { commandModulePath, libraryModulePath } from '../tooling/dev/LibraryModule';

const SHARED_CHART = `${'a'.repeat(63)}1`;
const SHARED_ORNAMENT = `${'b'.repeat(63)}2`;
const LONE_DIAGRAM = `${'c'.repeat(63)}3`;
const UNMEASURED_MARK = `${'d'.repeat(63)}4`;
const ORPHANED_DESCRIPTION = `${'e'.repeat(63)}5`;

interface FixtureRecord {
  sha256:       string;
  bytesSha256?: string | null;
  kind?:        string;
  coverage?:    number | null;
  placement?:   string | null;
  furniture?:   boolean;
}

function sidecar(records: FixtureRecord[]): string {
  return JSON.stringify({
    schemaVersion:    1,
    extractorVersion: 13,
    extension:        '.pptx',
    anchors:          { unit: 'slide', count: 1, sheetNames: [] },
    units:            [
      {
        anchor:         'slide 1',
        textCharacters: 20,
        charts:         0,
        pictures:       records.length,
        diagrams:       0,
        tables:         0,
        flags:          [],
        pictureRecords: records,
      },
    ],
    tables: [],
  });
}

/** A stored description: `true` for a sound verdict, `'unsound'` for a rejected one, `false` for none. */
function description(key: string, verified: boolean | 'unsound'): string {
  return JSON.stringify({
    schemaVersion: 1,
    key,
    kind:          'chart',
    description:   'A bar chart of revenue by region.',
    text:          'Revenue North South Total',
    describedFrom: 'crop',
    describedAt:   '2026-09-11T10:00:00.000Z',
    verified:      verified === false
      ? null
      : { sound: verified === true, unresolved: verified === true ? [] : ['the bars are headcount, not revenue'], verifiedAt: '2026-09-11T11:00:00.000Z' },
  });
}

const CORPUS = {
  'kb/_extracted/Finance/Quarterly.pptx/text.txt':  '=== Slide 1 ===\nRevenue.\n',
  'kb/_extracted/Finance/Quarterly.pptx/meta.json': sidecar([
    {
      sha256: SHARED_CHART, bytesSha256: SHARED_CHART, kind: 'raster', coverage: 0.31, placement: 'a', furniture: false,
    },
    {
      sha256: SHARED_ORNAMENT, bytesSha256: SHARED_ORNAMENT, kind: 'raster', coverage: 0.02, placement: 'b', furniture: true,
    },
    {
      sha256: UNMEASURED_MARK, bytesSha256: UNMEASURED_MARK, kind: 'vector', coverage: null, placement: null, furniture: false,
    },
  ]),
  [`kb/_extracted/Finance/Quarterly.pptx/pictures/${SHARED_CHART}.json`]:         description(SHARED_CHART, true),
  // A description whose key this sidecar does not state: left on disk, counted nowhere.
  [`kb/_extracted/Finance/Quarterly.pptx/pictures/${ORPHANED_DESCRIPTION}.json`]: description(ORPHANED_DESCRIPTION, false),

  'kb/_extracted/Strategy/Roadmap.pptx/text.txt':  '=== Slide 1 ===\nRoadmap.\n',
  'kb/_extracted/Strategy/Roadmap.pptx/meta.json': sidecar([
    {
      sha256: SHARED_CHART, bytesSha256: SHARED_CHART, kind: 'vector', coverage: 0.44, placement: 'c', furniture: false,
    },
    {
      sha256: SHARED_ORNAMENT, bytesSha256: SHARED_ORNAMENT, kind: 'raster', coverage: 0.03, placement: 'd', furniture: true,
    },
    {
      sha256: UNMEASURED_MARK, bytesSha256: UNMEASURED_MARK, kind: 'vector', coverage: null, placement: null, furniture: false,
    },
  ]),

  'kb/_extracted/Strategy/Notes.pptx/text.txt':  '=== Slide 1 ===\nNotes.\n',
  'kb/_extracted/Strategy/Notes.pptx/meta.json': sidecar([
    {
      sha256: SHARED_ORNAMENT, bytesSha256: SHARED_ORNAMENT, kind: 'raster', coverage: 0.05, placement: 'e', furniture: true,
    },
    {
      sha256: UNMEASURED_MARK, bytesSha256: UNMEASURED_MARK, kind: 'vector', coverage: null, placement: null, furniture: false,
    },
  ]),

  'kb/_extracted/Legacy/Old deck.pptx/text.txt':  '=== Slide 1 ===\nOld.\n',
  'kb/_extracted/Legacy/Old deck.pptx/meta.json': sidecar([{ sha256: LONE_DIAGRAM, coverage: 0.6, placement: 'f' }]),
};

interface IndexEntryReport {
  folders:             string[];
  documentCount:       number;
  bytesSha256:         string | null;
  kinds:               string[];
  coverage:            { min: number; max: number } | null;
  furnitureCorpusWide: boolean;
  described:           boolean;
  verified:            boolean;
  unsound:             boolean;
}

interface ProbeReport {
  entryKeys:                          string[];
  sharedChart:                        IndexEntryReport;
  sharedOrnament:                     IndexEntryReport;
  loneDiagram:                        IndexEntryReport;
  unmeasured:                         IndexEntryReport;
  buildResult:                        { keyCount: number; documentCount: number; describedCount: number; verifiedCount: number };
  readBackMatches:                    boolean;
  secondBuildIsByteIdentical:         boolean;
  indexFileExistsBeforeTheFirstBuild: boolean;
}

const PROBE = [
  `import { ensurePictureIndex, readPictureIndex } from ${JSON.stringify(libraryModulePath('pipeline/PictureIndex.ts'))};`,
  `import { PICTURE_INDEX_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
  'const indexFileExistsBeforeTheFirstBuild = await Bun.file(PICTURE_INDEX_FILE).exists();',
  'const first = await ensurePictureIndex();',
  'const firstBytes = await Bun.file(PICTURE_INDEX_FILE).text();',
  'const readBack = await readPictureIndex();',
  'await ensurePictureIndex();',
  'const secondBytes = await Bun.file(PICTURE_INDEX_FILE).text();',
  'const entries = first.index.entries;',
  'console.log(JSON.stringify({',
  '  entryKeys: Object.keys(entries),',
  `  sharedChart: entries[${JSON.stringify(SHARED_CHART)}],`,
  `  sharedOrnament: entries[${JSON.stringify(SHARED_ORNAMENT)}],`,
  `  loneDiagram: entries[${JSON.stringify(LONE_DIAGRAM)}],`,
  `  unmeasured: entries[${JSON.stringify(UNMEASURED_MARK)}],`,
  '  buildResult: {',
  '    keyCount: first.keyCount, documentCount: first.documentCount,',
  '    describedCount: first.describedCount, verifiedCount: first.verifiedCount,',
  '  },',
  '  readBackMatches: JSON.stringify(readBack) === JSON.stringify(first.index),',
  '  secondBuildIsByteIdentical: firstBytes === secondBytes,',
  '  indexFileExistsBeforeTheFirstBuild,',
  '}));',
].join('\n');

let report: ProbeReport;

describe('ensurePictureIndex', () => {
  test('builds the corpus-wide picture index from every extraction folder', async () => {
    report = await runScratchCorpusProbe<ProbeReport>({ files: CORPUS }, PROBE);
    expect(report.indexFileExistsBeforeTheFirstBuild).toBe(false);
    expect(report.entryKeys).toEqual([SHARED_CHART, SHARED_ORNAMENT, LONE_DIAGRAM, UNMEASURED_MARK].sort());
    expect(report.buildResult).toEqual({
      keyCount: 4, documentCount: 4, describedCount: 1, verifiedCount: 1,
    });
  });

  test('a key two documents place carries both of them, both kinds and the coverage range', () => {
    expect(report.sharedChart.folders).toEqual(['Finance/Quarterly.pptx', 'Strategy/Roadmap.pptx']);
    expect(report.sharedChart.documentCount).toBe(2);
    expect(report.sharedChart.bytesSha256).toBe(SHARED_CHART);
    expect(report.sharedChart.kinds).toEqual(['raster', 'vector']);
    expect(report.sharedChart.coverage).toEqual({ min: 0.31, max: 0.44 });
    expect(report.sharedChart.described).toBe(true);
    expect(report.sharedChart.verified).toBe(true);
    expect(report.sharedChart.unsound).toBe(false);
    expect(report.sharedChart.furnitureCorpusWide).toBe(false);
  });

  test('the corpus-wide furniture rule needs three documents AND a largest coverage under the ceiling', () => {
    expect(report.sharedOrnament.documentCount).toBe(3);
    expect(report.sharedOrnament.coverage).toEqual({ min: 0.02, max: 0.05 });
    expect(report.sharedOrnament.furnitureCorpusWide).toBe(true);
    // Each case fails the rule on one condition alone, so none passes by the rule never firing.
    expect(report.loneDiagram.documentCount).toBe(1);
    expect(report.loneDiagram.furnitureCorpusWide).toBe(false);
  });

  test('a key nobody could measure is never furniture — unmeasured is unknown, never small', () => {
    expect(report.unmeasured.documentCount).toBe(3);
    expect(report.unmeasured.coverage).toBeNull();
    expect(report.unmeasured.furnitureCorpusWide).toBe(false);
    expect(report.unmeasured.described).toBe(false);
  });

  test('a v12 record reads as a raster picture keyed on its own bytes', () => {
    expect(report.loneDiagram.bytesSha256).toBe(LONE_DIAGRAM);
    expect(report.loneDiagram.kinds).toEqual(['raster']);
    expect(report.loneDiagram.coverage).toEqual({ min: 0.6, max: 0.6 });
  });

  test('readPictureIndex answers with what was written, and a rebuild writes the same bytes', () => {
    expect(report.readBackMatches).toBe(true);
    expect(report.secondBuildIsByteIdentical).toBe(true);
  });
});

describe('readPictureIndex', () => {
  test('answers null for every way of not having a usable index, and builds nothing', async () => {
    const outcome = await runScratchCorpusProbe<{
      absent: boolean; unparseable: boolean; wrongVersion: boolean; writtenBeforeUnsound: boolean; stillAbsent: boolean;
    }>(
      { files: { 'kb/_extracted/A.pptx/meta.json': sidecar([{ sha256: LONE_DIAGRAM, coverage: 0.6 }]) } },
      [
        `import { readPictureIndex } from ${JSON.stringify(libraryModulePath('pipeline/PictureIndex.ts'))};`,
        `import { PICTURE_INDEX_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
        'const absent = (await readPictureIndex()) === null;',
        'await Bun.write(PICTURE_INDEX_FILE, "{ not json");',
        'const unparseable = (await readPictureIndex()) === null;',
        'await Bun.write(PICTURE_INDEX_FILE, JSON.stringify({ version: 99, entries: {} }));',
        'const wrongVersion = (await readPictureIndex()) === null;',
        'await Bun.write(PICTURE_INDEX_FILE, JSON.stringify({ version: 1, entries: {} }));',
        'const writtenBeforeUnsound = (await readPictureIndex()) === null;',
        'await Bun.file(PICTURE_INDEX_FILE).delete();',
        'const stillAbsent = !(await Bun.file(PICTURE_INDEX_FILE).exists());',
        'console.log(JSON.stringify({ absent, unparseable, wrongVersion, writtenBeforeUnsound, stillAbsent }));',
      ].join('\n'),
    );
    expect(outcome).toEqual({
      absent: true, unparseable: true, wrongVersion: true, writtenBeforeUnsound: true, stillAbsent: true,
    });
  });
});

/**
 * A held deletion's folder stays on disk until `vkb new --done`; indexing it would list its pictures
 * and block the very checkpoint that releases it. The same corpus runs active first as the control.
 */
describe('a document the manifest records as deleted', () => {
  const HELD_DOCUMENT = 'Finance/Budget memo.pptx';
  const LIVE_DOCUMENT = 'Finance/Quarterly.pptx';
  const HELD_ONLY_UNDESCRIBED = `${'1'.repeat(63)}a`;
  const HELD_ONLY_UNVERIFIED = `${'2'.repeat(63)}b`;
  const SHARED_WITH_LIVE = `${'3'.repeat(63)}c`;

  interface PhaseReport {
    entryKeys:            string[];
    sharedFolders:        string[] | null;
    awaitingDescription:  string[];
    awaitingVerification: string[];
    checkpointSet:        boolean;
  }

  test('places no picture, so its folder neither lists work nor holds the checkpoint', async () => {
    const eligibleRecord = (key: string, placement: string): FixtureRecord => ({
      sha256: key, bytesSha256: key, kind: 'raster', coverage: 0.4, placement, furniture: false,
    });
    const manifestRecord = (documentPath: string, deleted: boolean) => ({
      path: documentPath, sha256: '0'.repeat(64), size: 1, mtime: '2026-09-01T00:00:00Z', version: 1, ...(deleted ? { status: 'deleted' } : {}),
    });
    const manifestStating = (heldIsDeleted: boolean): string => JSON.stringify({
      files: {
        [HELD_DOCUMENT]: manifestRecord(HELD_DOCUMENT, heldIsDeleted),
        [LIVE_DOCUMENT]: manifestRecord(LIVE_DOCUMENT, false),
      },
    });

    const outcome = await runScratchCorpusProbe<{ whileActive: PhaseReport; whileDeleted: PhaseReport }>(
      {
        files: {
          [`kb/_extracted/${HELD_DOCUMENT}/text.txt`]:  '=== Slide 1 ===\nBudget.\n',
          [`kb/_extracted/${HELD_DOCUMENT}/meta.json`]: sidecar([
            eligibleRecord(HELD_ONLY_UNDESCRIBED, 'a'),
            eligibleRecord(HELD_ONLY_UNVERIFIED, 'b'),
            eligibleRecord(SHARED_WITH_LIVE, 'c'),
          ]),
          [`kb/_extracted/${HELD_DOCUMENT}/pictures/${HELD_ONLY_UNVERIFIED}.json`]: description(HELD_ONLY_UNVERIFIED, false),
          [`kb/_extracted/${LIVE_DOCUMENT}/text.txt`]:                              '=== Slide 1 ===\nRevenue.\n',
          [`kb/_extracted/${LIVE_DOCUMENT}/meta.json`]:                             sidecar([eligibleRecord(SHARED_WITH_LIVE, 'd')]),
          [`kb/_extracted/${LIVE_DOCUMENT}/pictures/${SHARED_WITH_LIVE}.json`]:     description(SHARED_WITH_LIVE, true),
        },
      },
      [
        'import { writeFileSync } from "fs";',
        `import { ensurePictureIndex } from ${JSON.stringify(libraryModulePath('pipeline/PictureIndex.ts'))};`,
        `import { MANIFEST } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
        `import { collectPictureWork } from ${JSON.stringify(commandModulePath('worklist/WorklistRecords.ts'))};`,
        `import { checkpointWorklist } from ${JSON.stringify(commandModulePath('worklist/NewCommand.ts'))};`,
        'async function phase() {',
        '  const { index } = await ensurePictureIndex();',
        '  const work = await collectPictureWork();',
        '  const checkpoint = await checkpointWorklist();',
        '  return {',
        '    entryKeys: Object.keys(index.entries),',
        `    sharedFolders: index.entries[${JSON.stringify(SHARED_WITH_LIVE)}]?.folders ?? null,`,
        '    awaitingDescription: work.awaitingDescription.map((row) => row.key),',
        '    awaitingVerification: work.awaitingVerification.map((row) => row.key),',
        '    checkpointSet: checkpoint.checkpointSet,',
        '  };',
        '}',
        `writeFileSync(MANIFEST, ${JSON.stringify(manifestStating(false))});`,
        'const whileActive = await phase();',
        `writeFileSync(MANIFEST, ${JSON.stringify(manifestStating(true))});`,
        'const whileDeleted = await phase();',
        'console.log(JSON.stringify({ whileActive, whileDeleted }));',
      ].join('\n'),
    );

    // The control: nothing else in this corpus could refuse the gate.
    expect(outcome.whileActive.awaitingDescription).toEqual([HELD_ONLY_UNDESCRIBED]);
    expect(outcome.whileActive.awaitingVerification).toEqual([HELD_ONLY_UNVERIFIED]);
    expect(outcome.whileActive.checkpointSet).toBe(false);
    expect(outcome.whileActive.sharedFolders).toEqual([HELD_DOCUMENT, LIVE_DOCUMENT]);

    expect(outcome.whileDeleted.entryKeys).toEqual([SHARED_WITH_LIVE]);
    expect(outcome.whileDeleted.awaitingDescription).toEqual([]);
    expect(outcome.whileDeleted.awaitingVerification).toEqual([]);
    expect(outcome.whileDeleted.checkpointSet).toBe(true);
    expect(outcome.whileDeleted.sharedFolders).toEqual([LIVE_DOCUMENT]);
  });

  /** A folder from a decomposed path is spelled decomposed on disk while the manifest key composes. */
  test('whichever composition its folder is spelled in, and never a live document of the same name', async () => {
    const deletedDeck = 'Finance/Café deck.pptx'.normalize('NFC');
    const liveDeck = 'Finance/Crème deck.pptx'.normalize('NFC');
    const DELETED_ONLY = `${'4'.repeat(63)}d`;
    const LIVE_ONLY = `${'5'.repeat(63)}e`;
    const eligibleRecord = (key: string, placement: string): FixtureRecord => ({
      sha256: key, bytesSha256: key, kind: 'raster', coverage: 0.4, placement, furniture: false,
    });
    const manifestRecord = (documentPath: string, deleted: boolean) => ({
      path: documentPath, sha256: '0'.repeat(64), size: 1, mtime: '2026-09-01T00:00:00Z', version: 1, ...(deleted ? { status: 'deleted' } : {}),
    });
    const manifest = {
      files: {
        [deletedDeck]:               manifestRecord(deletedDeck, true),
        [liveDeck.normalize('NFD')]: manifestRecord(liveDeck.normalize('NFD'), true),
        [liveDeck]:                  manifestRecord(liveDeck, false),
      },
    };

    const outcome = await runScratchCorpusProbe<{ entryKeys: string[] }>(
      {
        files: {
          [`kb/_extracted/${deletedDeck.normalize('NFD')}/text.txt`]:  '=== Slide 1 ===\nBudget.\n',
          [`kb/_extracted/${deletedDeck.normalize('NFD')}/meta.json`]: sidecar([eligibleRecord(DELETED_ONLY, 'a')]),
          [`kb/_extracted/${liveDeck}/text.txt`]:                      '=== Slide 1 ===\nPlan.\n',
          [`kb/_extracted/${liveDeck}/meta.json`]:                     sidecar([eligibleRecord(LIVE_ONLY, 'b')]),
          'kb/manifest.json':                                          JSON.stringify(manifest),
        },
      },
      [
        `import { ensurePictureIndex } from ${JSON.stringify(libraryModulePath('pipeline/PictureIndex.ts'))};`,
        'const { index } = await ensurePictureIndex();',
        'console.log(JSON.stringify({ entryKeys: Object.keys(index.entries).sort() }));',
      ].join('\n'),
    );
    expect(outcome.entryKeys).toEqual([LIVE_ONLY]);
  });
});

describe('a description a newer vkb wrote', () => {
  test('counts as described and as verified, so nothing re-queues the key', async () => {
    const newerKey = `${'f'.repeat(63)}9`;
    const outcome = await runScratchCorpusProbe<{ newer: IndexEntryReport; control: IndexEntryReport }>(
      {
        files: {
          'kb/_extracted/Finance/Quarterly.pptx/text.txt':  '=== Slide 1 ===\nRevenue.\n',
          'kb/_extracted/Finance/Quarterly.pptx/meta.json': sidecar([
            {
              sha256: newerKey, bytesSha256: newerKey, kind: 'raster', coverage: 0.4, placement: 'a', furniture: false,
            },
            {
              sha256: LONE_DIAGRAM, bytesSha256: LONE_DIAGRAM, kind: 'raster', coverage: 0.4, placement: 'b', furniture: false,
            },
          ]),
          [`kb/_extracted/Finance/Quarterly.pptx/pictures/${newerKey}.json`]: JSON.stringify({
            ...(JSON.parse(description(newerKey, false)) as Record<string, unknown>),
            schemaVersion: 99,
          }),
          // The control: no verdict must still read as unverified.
          [`kb/_extracted/Finance/Quarterly.pptx/pictures/${LONE_DIAGRAM}.json`]: description(LONE_DIAGRAM, false),
        },
      },
      [
        `import { ensurePictureIndex } from ${JSON.stringify(libraryModulePath('pipeline/PictureIndex.ts'))};`,
        'const { index } = await ensurePictureIndex();',
        `console.log(JSON.stringify({ newer: index.entries[${JSON.stringify(newerKey)}], control: index.entries[${JSON.stringify(LONE_DIAGRAM)}] }));`,
      ].join('\n'),
    );
    expect(outcome.newer.described).toBe(true);
    expect(outcome.newer.verified).toBe(true);
    expect(outcome.control.described).toBe(true);
    expect(outcome.control.verified).toBe(false);
  });

  test('never counts as unsound, even when the file states a rejected verdict', async () => {
    const newerKey = `${'f'.repeat(63)}9`;
    const outcome = await runScratchCorpusProbe<{ newer: IndexEntryReport }>(
      {
        files: {
          'kb/_extracted/Finance/Quarterly.pptx/text.txt':  '=== Slide 1 ===\nRevenue.\n',
          'kb/_extracted/Finance/Quarterly.pptx/meta.json': sidecar([
            {
              sha256: newerKey, bytesSha256: newerKey, kind: 'raster', coverage: 0.4, placement: 'a', furniture: false,
            },
          ]),
          [`kb/_extracted/Finance/Quarterly.pptx/pictures/${newerKey}.json`]: JSON.stringify({
            ...(JSON.parse(description(newerKey, 'unsound')) as Record<string, unknown>),
            schemaVersion: 99,
          }),
        },
      },
      [
        `import { ensurePictureIndex } from ${JSON.stringify(libraryModulePath('pipeline/PictureIndex.ts'))};`,
        'const { index } = await ensurePictureIndex();',
        `console.log(JSON.stringify({ newer: index.entries[${JSON.stringify(newerKey)}] }));`,
      ].join('\n'),
    );
    expect(outcome.newer.verified).toBe(true);
    expect(outcome.newer.unsound).toBe(false);
  });
});

describe('a description a checker judged NOT sound', () => {
  const recordOf = (key: string, placement: string): FixtureRecord => ({
    sha256: key, bytesSha256: key, kind: 'raster', coverage: 0.4, placement, furniture: false,
  });

  const newerCopyOf = (key: string): string => JSON.stringify({
    ...(JSON.parse(description(key, 'unsound')) as Record<string, unknown>),
    schemaVersion: 99,
  });

  test('is published as unsound, in whichever folder the rejected copy sits, and a sound one is not', async () => {
    // One rejected key per walk order: the other folder's copy has no verdict, so a flag decided by
    // the first or the last copy met fails one of the two.
    const rejectedFirstKey = `${'1'.repeat(63)}a`;
    const rejectedSecondKey = `${'3'.repeat(63)}c`;
    const soundKey = `${'2'.repeat(63)}b`;
    const outcome = await runScratchCorpusProbe<{ rejectedFirst: IndexEntryReport; rejectedSecond: IndexEntryReport; sound: IndexEntryReport }>(
      {
        files: {
          'kb/_extracted/Finance/Quarterly.pptx/text.txt':  '=== Slide 1 ===\nRevenue.\n',
          'kb/_extracted/Finance/Quarterly.pptx/meta.json': sidecar([
            recordOf(rejectedFirstKey, 'a'), recordOf(rejectedSecondKey, 'b'), recordOf(soundKey, 'c'),
          ]),
          [`kb/_extracted/Finance/Quarterly.pptx/pictures/${rejectedFirstKey}.json`]:  description(rejectedFirstKey, 'unsound'),
          [`kb/_extracted/Finance/Quarterly.pptx/pictures/${rejectedSecondKey}.json`]: description(rejectedSecondKey, false),
          [`kb/_extracted/Finance/Quarterly.pptx/pictures/${soundKey}.json`]:          description(soundKey, true),
          'kb/_extracted/Strategy/Roadmap.pptx/text.txt':                              '=== Slide 1 ===\nRoadmap.\n',
          'kb/_extracted/Strategy/Roadmap.pptx/meta.json':                             sidecar([
            recordOf(rejectedFirstKey, 'd'), recordOf(rejectedSecondKey, 'e'),
          ]),
          [`kb/_extracted/Strategy/Roadmap.pptx/pictures/${rejectedFirstKey}.json`]:  description(rejectedFirstKey, false),
          [`kb/_extracted/Strategy/Roadmap.pptx/pictures/${rejectedSecondKey}.json`]: description(rejectedSecondKey, 'unsound'),
        },
      },
      [
        `import { ensurePictureIndex } from ${JSON.stringify(libraryModulePath('pipeline/PictureIndex.ts'))};`,
        'const { index } = await ensurePictureIndex();',
        'console.log(JSON.stringify({',
        `  rejectedFirst: index.entries[${JSON.stringify(rejectedFirstKey)}],`,
        `  rejectedSecond: index.entries[${JSON.stringify(rejectedSecondKey)}],`,
        `  sound: index.entries[${JSON.stringify(soundKey)}],`,
        '}));',
      ].join('\n'),
    );
    for (const rejected of [outcome.rejectedFirst, outcome.rejectedSecond]) {
      expect(rejected.described).toBe(true);
      expect(rejected.verified).toBe(true);
      expect(rejected.unsound).toBe(true);
    }
    expect(outcome.sound.verified).toBe(true);
    expect(outcome.sound.unsound).toBe(false);
  });

  test('is not published as unsound when any copy of the key was written by a newer vkb, in either folder order', async () => {
    const newerFirstKey = `${'4'.repeat(63)}d`;
    const newerSecondKey = `${'5'.repeat(63)}e`;
    const outcome = await runScratchCorpusProbe<{ newerFirst: IndexEntryReport; newerSecond: IndexEntryReport }>(
      {
        files: {
          'kb/_extracted/Finance/Quarterly.pptx/text.txt':                          '=== Slide 1 ===\nRevenue.\n',
          'kb/_extracted/Finance/Quarterly.pptx/meta.json':                         sidecar([recordOf(newerFirstKey, 'a'), recordOf(newerSecondKey, 'b')]),
          [`kb/_extracted/Finance/Quarterly.pptx/pictures/${newerFirstKey}.json`]:  newerCopyOf(newerFirstKey),
          [`kb/_extracted/Finance/Quarterly.pptx/pictures/${newerSecondKey}.json`]: description(newerSecondKey, 'unsound'),
          'kb/_extracted/Strategy/Roadmap.pptx/text.txt':                           '=== Slide 1 ===\nRoadmap.\n',
          'kb/_extracted/Strategy/Roadmap.pptx/meta.json':                          sidecar([recordOf(newerFirstKey, 'c'), recordOf(newerSecondKey, 'd')]),
          [`kb/_extracted/Strategy/Roadmap.pptx/pictures/${newerFirstKey}.json`]:   description(newerFirstKey, 'unsound'),
          [`kb/_extracted/Strategy/Roadmap.pptx/pictures/${newerSecondKey}.json`]:  newerCopyOf(newerSecondKey),
        },
      },
      [
        `import { ensurePictureIndex } from ${JSON.stringify(libraryModulePath('pipeline/PictureIndex.ts'))};`,
        'const { index } = await ensurePictureIndex();',
        'console.log(JSON.stringify({',
        `  newerFirst: index.entries[${JSON.stringify(newerFirstKey)}],`,
        `  newerSecond: index.entries[${JSON.stringify(newerSecondKey)}],`,
        '}));',
      ].join('\n'),
    );
    for (const entry of [outcome.newerFirst, outcome.newerSecond]) {
      expect(entry.described).toBe(true);
      expect(entry.verified).toBe(true);
      expect(entry.unsound).toBe(false);
    }
  });
});
