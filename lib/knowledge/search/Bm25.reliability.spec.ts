// A rating belongs to a document: a card chunk carries its `primarySource`'s rating. Runs the real builder in a
// probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
import { expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                  from '../../tooling/dev/LibraryModule';

const PITCH = 'Vendor decks/Pitch.pptx';
const SIGNED_CONTRACT = 'Vendor decks/Signed contract.pdf';
const NOTE = 'Finance/Note.docx';

/** A described picture: its chunk comes from the join rather than `chunkExtraction`, so it is stamped separately. */
const PITCH_PICTURE_KEY = `${'c'.repeat(63)}1`;
const PITCH_PICTURE_LABEL = PITCH_PICTURE_KEY.slice(0, 12);

const PITCH_SIDECAR = JSON.stringify({
  schemaVersion:    1,
  extractorVersion: 13,
  extension:        '.pptx',
  anchors:          { unit: 'slide', count: 2, sheetNames: [] },
  units:            [
    {
      anchor:         'slide 1',
      textCharacters: 27,
      charts:         0,
      pictures:       1,
      diagrams:       0,
      tables:         0,
      flags:          [],
      pictureRecords: [{
        sha256: PITCH_PICTURE_KEY, bytesSha256: PITCH_PICTURE_KEY, kind: 'raster', coverage: 0.4, placement: 'a', furniture: false,
      }],
    },
    {
      anchor: 'slide 2', textCharacters: 30, charts: 0, pictures: 0, diagrams: 0, tables: 0, flags: [], pictureRecords: [],
    },
  ],
});

const PITCH_DESCRIPTION = JSON.stringify({
  schemaVersion: 1,
  key:           PITCH_PICTURE_KEY,
  kind:          'chart',
  description:   'Throughput per region, drawn as bars.',
  text:          'Noordwest 41 Zuidoost 22',
  describedFrom: 'crop',
  describedAt:   '2026-09-11T10:00:00.000Z',
  verified:      null,
}, null, 1);

/** A rated folder, a document inside it rated back up, and an unrated document: every route of `resolveReliability`. */
const RATED_LABELS = JSON.stringify({
  mode:            'blacklist',
  labels:          {},
  reliabilityMode: 'opt-out',
  reliability:     { 'Vendor decks': 0.4, [SIGNED_CONTRACT]: 1 },
});

const EXTRACTIONS = {
  [`kb/_extracted/${PITCH}/text.txt`]:                           '=== Slide 1 ===\nDe begroting voor de regio.\n\n=== Slide 2 ===\nDe stuurgroep besluit in maart.\n',
  [`kb/_extracted/${PITCH}/meta.json`]:                          PITCH_SIDECAR,
  [`kb/_extracted/${PITCH}/pictures/${PITCH_PICTURE_KEY}.json`]: PITCH_DESCRIPTION,
  [`kb/_extracted/${SIGNED_CONTRACT}/text.txt`]:                 'Het getekende contract met de leverancier.',
  [`kb/_extracted/${NOTE}/text.txt`]:                            'Een notitie over de begroting van de afdeling.',
};

/** The bundled card names the 1-rated note first and the 0.4-rated pitch second, so it must carry 1. */
function ratedCards() {
  const pitchCard = cardStating(PITCH);
  const bundledCard = cardStating(NOTE);
  bundledCard.sources = [NOTE, PITCH];
  return { 'Vendor - Pitch': pitchCard, 'Finance - Bundled': bundledCard };
}

interface ChunkRating {
  doc:         string;
  anchor:      string;
  image:       string | null;
  reliability: number;
}

const RATING_PROBE = [
  `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  'const index = await buildIndex();',
  'console.log(JSON.stringify(index.chunks.map((chunk) => ({',
  '  doc: chunk.doc, anchor: chunk.anchor, image: chunk.image ?? null, reliability: chunk.reliability,',
  '}))));',
].join('\n');

const ratingsOf = (chunks: ChunkRating[], doc: string): number[] =>
  chunks.filter((chunk) => chunk.doc === doc).map((chunk) => chunk.reliability);

test('every chunk of a document carries its document\'s rating, cards and images included', async () => {
  const chunks = await runScratchCorpusProbe<ChunkRating[]>(
    { cards: ratedCards(), files: { ...EXTRACTIONS, '.vkb/labels.json': RATED_LABELS } },
    RATING_PROBE,
  );

  // Two extraction chunks, one card chunk and one picture chunk.
  expect(ratingsOf(chunks, PITCH), 'the pitch inherits 0.4 from "Vendor decks"').toEqual([0.4, 0.4, 0.4, 0.4]);
  expect(chunks.find((chunk) => chunk.image === PITCH_PICTURE_LABEL), 'the picture chunk is there to be checked').toBeDefined();
  expect(chunks.find((chunk) => chunk.image === PITCH_PICTURE_LABEL)?.reliability).toBe(0.4);
  expect(chunks.find((chunk) => chunk.doc === PITCH && chunk.anchor === 'card')?.reliability, 'and so does the card chunk').toBe(0.4);

  expect(ratingsOf(chunks, SIGNED_CONTRACT), 'the contract keeps its own rating').toEqual([1]);

  expect(ratingsOf(chunks, NOTE), 'the note\'s extraction and the bundled card written about it').toEqual([1, 1]);
  expect(chunks.filter((chunk) => chunk.doc === NOTE && chunk.anchor === 'card').length, 'the bundled card is indexed here').toBe(1);
  expect(chunks.every((chunk) => !chunk.doc.endsWith('.json')), 'and no chunk is indexed under a card path').toBe(true);
});

test('a corpus that rated nothing stamps 1 on every chunk', async () => {
  // No `.vkb/labels.json` at all.
  const chunks = await runScratchCorpusProbe<ChunkRating[]>(
    { cards: ratedCards(), files: EXTRACTIONS },
    RATING_PROBE,
  );
  expect(chunks.length, 'three extractions, two cards and one picture').toBeGreaterThan(0);
  expect(chunks.every((chunk) => chunk.reliability === 1), 'every chunk, including the picture chunk').toBe(true);
});

test('under `opt-in` an unrated document is stamped 0, not left at 1', async () => {
  const chunks = await runScratchCorpusProbe<ChunkRating[]>(
    {
      cards: ratedCards(),
      files: {
        ...EXTRACTIONS,
        '.vkb/labels.json': JSON.stringify({
          mode: 'blacklist', labels: {}, reliabilityMode: 'opt-in', reliability: { [SIGNED_CONTRACT]: 1 }
        }),
      },
    },
    RATING_PROBE,
  );
  expect(ratingsOf(chunks, SIGNED_CONTRACT), 'the one rated document').toEqual([1]);
  expect(ratingsOf(chunks, PITCH), 'and everything else is at the bottom of the scale').toEqual([0, 0, 0, 0]);
  expect(ratingsOf(chunks, NOTE)).toEqual([0, 0]);
});

interface VersionGateFacts {
  builtVersion:                number;
  theIndexJustBuiltLoads:      boolean;
  loadsWithoutRatingsOnChunks: boolean;
  loadsAfterDowngradeToV19:    boolean;
}

test('an index claiming the current format whose chunks state no rating reads as absent', async () => {
  // A missing rating is clamped to 1 when ranking, so an index without them would silently rank everything as trusted.
  const facts = await runScratchCorpusProbe<VersionGateFacts>(
    { cards: ratedCards(), files: { ...EXTRACTIONS, '.vkb/labels.json': RATED_LABELS } },
    [
      `import { buildIndex, loadIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      `import { BM25_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'const built = await buildIndex();',
      'const theIndexJustBuiltLoads = (await loadIndex()) !== null;',
      'const onDisk = await Bun.file(BM25_FILE).json();',
      'const withoutRatings = { ...onDisk, chunks: onDisk.chunks.map(({ reliability, ...rest }) => rest) };',
      'await Bun.write(BM25_FILE, JSON.stringify(withoutRatings));',
      'const loadsWithoutRatingsOnChunks = (await loadIndex()) !== null;',
      'await Bun.write(BM25_FILE, JSON.stringify({ ...withoutRatings, formatVersion: 19 }));',
      'console.log(JSON.stringify({',
      '  builtVersion: built.formatVersion,',
      '  theIndexJustBuiltLoads,',
      '  loadsWithoutRatingsOnChunks,',
      '  loadsAfterDowngradeToV19: (await loadIndex()) !== null,',
      '}));',
    ].join('\n'),
  );

  expect(facts.builtVersion, 'a freshly built index states the current format').toBe(23);
  expect(facts.theIndexJustBuiltLoads, 'a freshly built index loads, or the cases below prove nothing').toBe(true);
  expect(facts.loadsWithoutRatingsOnChunks, 'a current-format file with no rating on its chunks is absent').toBe(false);
  expect(facts.loadsAfterDowngradeToV19, 'and so is a v19 one, on the version gate alone').toBe(false);
});
