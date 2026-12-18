// Through the exported pass on hand-written sidecars: a real sync would need the venv and two decks
// the extractor gives one picture key.
import { describe, expect, test } from 'bun:test';

import { runScratchCorpusProbe }                from '../../lib/tooling/dev/CompileScratchCorpus';
import { commandModulePath, libraryModulePath } from '../../lib/tooling/dev/LibraryModule';

const SHARED_CHART = `${'a'.repeat(63)}1`;
const LONE_PICTURE = `${'b'.repeat(63)}2`;

const DESCRIBED_DOCUMENT = 'Finance/Described.pptx';
const FRESH_DOCUMENT = 'Strategy/Fresh.pptx';
const UNTOUCHED_DOCUMENT = 'Strategy/Untouched.pptx';
const ALREADY_DESCRIBED_DOCUMENT = 'Strategy/Its own reading.pptx';

function sidecar(keys: string[]): string {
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
        pictures:       keys.length,
        diagrams:       0,
        tables:         0,
        flags:          [],
        pictureRecords: keys.map((sha256) => ({
          sha256, bytesSha256: sha256, kind: 'raster', coverage: 0.3, placement: sha256.slice(0, 8), furniture: false,
        })),
      },
    ],
    tables: [],
  });
}

function description(key: string, prose: string, verified: boolean): string {
  return `${JSON.stringify({
    schemaVersion: 1,
    key,
    kind:          'chart',
    description:   prose,
    text:          'Revenue North South Total',
    describedFrom: 'crop',
    describedAt:   '2026-09-11T10:00:00.000Z',
    verified:      verified ? { sound: true, unresolved: ['the legend is cut off'], verifiedAt: '2026-09-11T11:00:00.000Z' } : null,
  }, null, 1)}\n`;
}

const CORPUS = {
  [`kb/_extracted/${DESCRIBED_DOCUMENT}/text.txt`]:                      '=== Slide 1 ===\nDescribed.\n',
  [`kb/_extracted/${DESCRIBED_DOCUMENT}/meta.json`]:                     sidecar([SHARED_CHART]),
  [`kb/_extracted/${DESCRIBED_DOCUMENT}/pictures/${SHARED_CHART}.json`]: description(SHARED_CHART, 'A bar chart of revenue by region.', true),

  // Extracted this run; holds the shared chart and one undescribed picture.
  [`kb/_extracted/${FRESH_DOCUMENT}/text.txt`]:  '=== Slide 1 ===\nFresh.\n',
  [`kb/_extracted/${FRESH_DOCUMENT}/meta.json`]: sidecar([SHARED_CHART, LONE_PICTURE]),

  // Holds the shared chart and was not extracted this run.
  [`kb/_extracted/${UNTOUCHED_DOCUMENT}/text.txt`]:  '=== Slide 1 ===\nUntouched.\n',
  [`kb/_extracted/${UNTOUCHED_DOCUMENT}/meta.json`]: sidecar([SHARED_CHART]),

  // Extracted this run and already holding its own reading of the shared chart.
  [`kb/_extracted/${ALREADY_DESCRIBED_DOCUMENT}/text.txt`]:                      '=== Slide 1 ===\nIts own.\n',
  [`kb/_extracted/${ALREADY_DESCRIBED_DOCUMENT}/meta.json`]:                     sidecar([SHARED_CHART]),
  [`kb/_extracted/${ALREADY_DESCRIBED_DOCUMENT}/pictures/${SHARED_CHART}.json`]: description(SHARED_CHART, 'Something a describer wrote here.', false),
};

interface ProbeReport {
  copied:             { documentPath: string; key: string; from: string }[];
  freshCopyBytes:     string | null;
  originalBytes:      string;
  freshLonePicture:   string | null;
  untouchedCopyBytes: string | null;
  alreadyDescribed:   string;
}

const PROBE = [
  `import { ensurePictureIndex } from ${JSON.stringify(libraryModulePath('pipeline/PictureIndex.ts'))};`,
  `import { copyDescriptionsIntoFreshlyExtractedDocuments } from ${JSON.stringify(commandModulePath('sync/SyncCommand.ts'))};`,
  `import { extractionFolderFor } from ${JSON.stringify(libraryModulePath('platform/ExtractionLayout.ts'))};`,
  'import { join } from "path";',
  'const built = await ensurePictureIndex();',
  `const copied = await copyDescriptionsIntoFreshlyExtractedDocuments([${JSON.stringify(FRESH_DOCUMENT)}, ${JSON.stringify(ALREADY_DESCRIBED_DOCUMENT)}], built.index);`,
  'const descriptionAt = (documentPath, key) =>',
  '  Bun.file(join(extractionFolderFor(documentPath), "pictures", key + ".json")).text().catch(() => null);',
  'console.log(JSON.stringify({',
  '  copied,',
  `  freshCopyBytes: await descriptionAt(${JSON.stringify(FRESH_DOCUMENT)}, ${JSON.stringify(SHARED_CHART)}),`,
  `  originalBytes: await descriptionAt(${JSON.stringify(DESCRIBED_DOCUMENT)}, ${JSON.stringify(SHARED_CHART)}),`,
  `  freshLonePicture: await descriptionAt(${JSON.stringify(FRESH_DOCUMENT)}, ${JSON.stringify(LONE_PICTURE)}),`,
  `  untouchedCopyBytes: await descriptionAt(${JSON.stringify(UNTOUCHED_DOCUMENT)}, ${JSON.stringify(SHARED_CHART)}),`,
  `  alreadyDescribed: await descriptionAt(${JSON.stringify(ALREADY_DESCRIBED_DOCUMENT)}, ${JSON.stringify(SHARED_CHART)}),`,
  '}));',
].join('\n');

describe('copy-at-sync', () => {
  test('gives a freshly extracted document the description the corpus already holds, verdict and all', async () => {
    const report = await runScratchCorpusProbe<ProbeReport>({ files: CORPUS }, PROBE);

    expect(report.copied).toEqual([{ documentPath: FRESH_DOCUMENT, key: SHARED_CHART, from: DESCRIBED_DOCUMENT }]);
    // Byte-identical: `vkb picture fill` reads differing copies as two describers and refuses.
    expect(report.freshCopyBytes).toBe(report.originalBytes);
    const copiedDescription = JSON.parse(report.freshCopyBytes!) as Record<string, unknown>;
    expect((copiedDescription['verified'] as Record<string, unknown>)['unresolved']).toEqual(['the legend is cut off']);

    expect(report.freshLonePicture).toBeNull();

    expect(report.untouchedCopyBytes).toBeNull();

    expect(JSON.parse(report.alreadyDescribed)['description']).toBe('Something a describer wrote here.');
  });
});
