// The index is cut from the join: every fenced block is a chunk, and no fence word or label becomes a token.
// A probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
import { expect, test } from 'bun:test';

import { runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }     from '../../tooling/dev/LibraryModule';

const DECK = 'Marketing/Deck.pptx';
/** Carries the chart, reference, link and outline blocks, so their scaffolding words have a source to be stripped from. */
const REPORT = 'Beleid/Rapportage.pdf';

const DESCRIBED_KEY = `${'a'.repeat(63)}1`;
const ORNAMENT_KEY = `${'b'.repeat(63)}2`;
const UNDESCRIBED_KEY = `${'c'.repeat(63)}3`;
const UNSOUND_KEY = `${'d'.repeat(63)}4`;
/** The only sound verification, so the `verified` fence word is actually written somewhere. */
const SOUND_KEY = `${'e'.repeat(63)}5`;

const DESCRIBED_LABEL = DESCRIBED_KEY.slice(0, 12);
const SOUND_LABEL = SOUND_KEY.slice(0, 12);

/** Slide 2 carries no text, so only the join can give it a chunk. */
const DECK_EXTRACTION = ['=== Slide 1 ===', 'De programmaopzet noemt de fases van maart.', '', '=== Slide 2 ===', ''].join('\n');

/** Four pictures: one described, one furniture, one bare, one rejected. */
const DECK_SIDECAR = JSON.stringify({
  schemaVersion:    1,
  extractorVersion: 13,
  extension:        '.pptx',
  anchors:          { unit: 'slide', count: 2, sheetNames: [] },
  units:            [
    {
      anchor:         'slide 1',
      textCharacters: 43,
      charts:         0,
      pictures:       2,
      diagrams:       0,
      tables:         0,
      flags:          [],
      pictureRecords: [
        {
          sha256: DESCRIBED_KEY, bytesSha256: DESCRIBED_KEY, kind: 'raster', coverage: 0.4, placement: 'a', furniture: false,
        },
        {
          sha256: ORNAMENT_KEY, bytesSha256: ORNAMENT_KEY, kind: 'raster', coverage: 0.02, placement: 'b', furniture: true,
        },
      ],
    },
    {
      anchor:         'slide 2',
      textCharacters: 0,
      charts:         0,
      pictures:       2,
      diagrams:       0,
      tables:         0,
      flags:          [],
      pictureRecords: [
        {
          sha256: UNDESCRIBED_KEY, bytesSha256: UNDESCRIBED_KEY, kind: 'vector', coverage: 0.5, placement: 'c', furniture: false,
        },
        {
          sha256: UNSOUND_KEY, bytesSha256: UNSOUND_KEY, kind: 'raster', coverage: 0.3, placement: 'd', furniture: false,
        },
      ],
    },
  ],
  comments: [{
    anchor: 'slide 1', author: 'Alex Example', date: '2026-05-04', text: 'Welke teams leveren dit op?', anchoredText: 'de fases van maart',
  }],
});

/** The prose never says `chart` or `crop`, so those tokens can only come from a tokenized fence line. */
function descriptionFile(key: string, prose: string, verified: unknown): string {
  return JSON.stringify({
    schemaVersion: 1,
    key,
    kind:          'chart',
    description:   prose,
    text:          'Noord 41% Zuid 22%',
    describedFrom: 'crop',
    describedAt:   '2026-09-11T10:00:00.000Z',
    verified,
  }, null, 1);
}

const REPORT_EXTRACTION = 'De bijlage bevat de onderbouwing.\fDe tweede bladzijde.';

/** An unnamed series, a roleless reference and a textless link: no stand-in word may reach a block's body. */
const REPORT_SIDECAR = JSON.stringify({
  schemaVersion:    1,
  extractorVersion: 13,
  extension:        '.pdf',
  anchors:          { unit: 'page', count: 2, sheetNames: [] },
  units:            [1, 2].map((pageNumber) => ({
    anchor:         `page ${pageNumber}`,
    textCharacters: 30,
    charts:         0,
    pictures:       pageNumber === 1 ? 1 : 0,
    diagrams:       0,
    tables:         0,
    flags:          [],
    ...(pageNumber === 1
      ? {
        pictureRecords: [{
          sha256: SOUND_KEY, bytesSha256: SOUND_KEY, kind: 'raster', coverage: 0.5, placement: 'e', furniture: false,
        }],
      }
      : {}),
  })),
  charts: [{
    anchor:    'page 1',
    index:     1,
    chartType: 'COLUMN_STACKED',
    title:     'Verzuim per regio',
    plotCount: 1,
    truncated: false,
    plots:     [{
      chartType:     'COLUMN_STACKED',
      categoryCount: 2,
      categories:    ['Noordwijk', 'Zuidbroek'],
      seriesCount:   1,
      series:        [{ name: null, pointCount: 2, values: [41, 22] }],
    }],
  }],
  spreadsheet: {
    charts: [{
      anchor: 'page 1', index: 1, title: null, referenceCount: 1, truncated: false, references: [{ ref: 'Grondslag!$A$1:$A$9', sheet: null, role: null }],
    }] 
  },
  links: {
    targets:            [{ anchor: 'page 2', text: '', url: 'https://example.invalid/verzuimbeleid' }],
    omitted:            0,
    intraDocumentJumps: 0,
    unreadable:         0,
  },
  outline: { items: [{ title: 'Inleiding', page: 1, level: 0 }], omitted: 0 },
});

interface ChunkFacts {
  doc:     string;
  anchor:  string;
  ordinal: number;
  weight:  number;
  image:   string | null;
  snippet: string;
  terms:   string[];
}

interface ProbeReport {
  formatVersion:           number;
  chunks:                  ChunkFacts[];
  reportPictureChunks:     { image: string | null; snippet: string }[];
  vocabulary:              string[];
  hitsWithDescriptions:    { doc: string; anchor: string; image: string | null }[];
  hitsWithoutDescriptions: { doc: string; anchor: string; image: string | null }[];
  matchCountWithThem:      number;
  matchCountWithoutThem:   number;
  fusedHitsWithoutThem:    { image: string | null }[];
}

const PROBE = [
  `import { buildIndex, search, searchMany } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  'const index = await buildIndex();',
  // "omzet" is written only in descriptions.
  'const withThem = search(index, "omzet");',
  'const withoutThem = search(index, "omzet", { excludeImageChunks: true });',
  'const fusedWithoutThem = searchMany(index, ["omzet", "programmaopzet"], { excludeImageChunks: true });',
  'const asFacts = (hit) => ({ doc: hit.doc, anchor: hit.anchor, image: hit.image ?? null });',
  'console.log(JSON.stringify({',
  '  formatVersion: index.formatVersion,',
  `  chunks: index.chunks.filter((chunk) => chunk.doc === ${JSON.stringify(DECK)}).map((chunk) => ({`,
  '    doc: chunk.doc, anchor: chunk.anchor, ordinal: chunk.ordinal, weight: chunk.weight,',
  '    image: chunk.image ?? null, snippet: chunk.snippet, terms: Object.keys(chunk.termFrequencies),',
  '  })),',
  `  reportPictureChunks: index.chunks.filter((chunk) => chunk.doc === ${JSON.stringify(REPORT)} && chunk.image)`,
  '    .map((chunk) => ({ image: chunk.image ?? null, snippet: chunk.snippet })),',
  '  vocabulary: Object.keys(index.documentFrequencies).sort(),',
  '  hitsWithDescriptions: withThem.documents.map(asFacts),',
  '  hitsWithoutDescriptions: withoutThem.documents.map(asFacts),',
  '  matchCountWithThem: withThem.documentMatchCount,',
  '  matchCountWithoutThem: withoutThem.documentMatchCount,',
  '  fusedHitsWithoutThem: fusedWithoutThem.documents.map((hit) => ({ image: hit.image ?? null })),',
  '}));',
].join('\n');

let report: ProbeReport;

test('buildIndex cuts the join: one chunk per fenced block, under the unit it sits on', async () => {
  report = await runScratchCorpusProbe<ProbeReport>(
    {
      files: {
        [`kb/_extracted/${REPORT}/text.txt`]:                     REPORT_EXTRACTION,
        [`kb/_extracted/${REPORT}/meta.json`]:                    REPORT_SIDECAR,
        [`kb/_extracted/${DECK}/text.txt`]:                       DECK_EXTRACTION,
        [`kb/_extracted/${DECK}/meta.json`]:                      DECK_SIDECAR,
        [`kb/_extracted/${DECK}/pictures/${DESCRIBED_KEY}.json`]: descriptionFile(
          DESCRIBED_KEY,
          'Een staafgrafiek van de omzet per regio, met het noorden het hoogst.',
          null,
        ),
        [`kb/_extracted/${DECK}/pictures/${UNSOUND_KEY}.json`]: descriptionFile(
          UNSOUND_KEY,
          'Een tweede grafiek over de omzet die de controle niet doorstond.',
          { sound: false, unresolved: ['de middelste staaf'], verifiedAt: '2026-09-11T11:00:00.000Z' },
        ),
        [`kb/_extracted/${REPORT}/pictures/${SOUND_KEY}.json`]: descriptionFile(
          SOUND_KEY,
          'Een kostenverdeling per afdeling, met de grootste post bij beheer.',
          { sound: true, unresolved: [], verifiedAt: '2026-09-11T12:00:00.000Z' },
        ),
      },
    },
    PROBE,
  );

  expect(report.formatVersion, 'a freshly built index states the current format').toBe(23);

  // Slide 2 has no text, a rejected description and a marker, so it contributes nothing.
  expect(report.chunks.map((chunk) => [chunk.anchor, chunk.image])).toEqual([
    ['slide 1', null],
    ['slide 1', null],
    ['slide 1', DESCRIBED_LABEL],
  ]);
  const [extraction, comment, picture] = report.chunks as [ChunkFacts, ChunkFacts, ChunkFacts];

  // `searchMany` fuses on `doc#anchor#ordinal`, so the ordinal keeps these three distinct.
  expect([extraction.ordinal, comment.ordinal, picture.ordinal]).toEqual([0, 1, 2]);
  expect([extraction.weight, comment.weight, picture.weight]).toEqual([1, 1, 1]);

  expect(comment.snippet).toBe('Welke teams leveren dit op?');
  expect(comment.image, 'a comment is not somebody\'s reading of a picture').toBeNull();

  expect(picture.image).toBe(DESCRIBED_LABEL);
  expect(picture.snippet).toContain('staafgrafiek van de omzet per regio');
  expect(picture.snippet).toContain('Noord 41%');
});

test('a marker and a rejected description contribute no chunk', () => {
  expect(report.chunks.filter((chunk) => chunk.image !== null).length).toBe(1);
  expect(report.chunks.some((chunk) => chunk.snippet.includes('de controle niet doorstond'))).toBe(false);
  expect(report.chunks.some((chunk) => chunk.anchor === 'slide 2')).toBe(false);
  // By name: an indexed marker would carry no `image`, so the count above would not notice it.
  expect(report.chunks.some((chunk) => chunk.snippet.includes('recurring ornament'))).toBe(false);
  expect(report.chunks.some((chunk) => chunk.terms.includes('ornament'))).toBe(false);
});

test('no fence word and no label enters the vocabulary', () => {
  expect(report.vocabulary).toContain('omzet');
  expect(report.vocabulary).toContain('programmaopzet');
  expect(report.reportPictureChunks.map((chunk) => chunk.image)).toEqual([SOUND_LABEL]);
  expect(report.reportPictureChunks[0]!.snippet).toContain('kostenverdeling per afdeling');
  for (const fenceWord of [
    'picture',
    'chart',
    'crop',
    'ornament',
    'verified',
    'unverified',
    'unsound',
    'vkb',
    'comment',
    'slide',
    'categories',
    'series',
    'role',
    'page',
    'text',
  ]) {
    expect(report.vocabulary, `"${fenceWord}" is fence scaffolding and must not be a term`).not.toContain(fenceWord);
  }
  for (const label of [DESCRIBED_LABEL, ORNAMENT_KEY.slice(0, 12), UNDESCRIBED_KEY.slice(0, 12), UNSOUND_KEY.slice(0, 12)]) {
    expect(report.vocabulary, `the label ${label} is a file name, not a word anybody wrote`).not.toContain(label);
  }
  const picture = report.chunks.find((chunk) => chunk.image !== null)!;
  expect(picture.terms).not.toContain('chart');
  expect(picture.terms).not.toContain('crop');

  for (const value of ['noordwijk', 'grondslag', 'verzuimbeleid', 'inleiding']) {
    expect(report.vocabulary, `"${value}" is a value somebody wrote, and the block carrying it has to be indexed`).toContain(value);
  }
});

test('excludeImageChunks drops a description from search, searchMany and the match count', () => {
  expect(report.hitsWithDescriptions.map((hit) => hit.image)).toEqual([DESCRIBED_LABEL]);
  expect(report.matchCountWithThem).toBe(1);

  expect(report.hitsWithoutDescriptions, 'the brief\'s view of the same query').toEqual([]);
  expect(report.matchCountWithoutThem).toBe(0);
  expect(report.fusedHitsWithoutThem.some((hit) => hit.image !== null), 'and the fused path honours it too').toBe(false);
});
