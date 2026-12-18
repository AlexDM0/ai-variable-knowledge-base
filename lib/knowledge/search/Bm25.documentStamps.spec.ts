import { expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                  from '../../tooling/dev/LibraryModule';
import type { CardDocument }                  from '../card/CardSchema';

/** Archived and confidential, with a described picture — the document every chunk kind is checked on. */
const PITCH = 'Vendor decks/Pitch.pptx';
/** A current card, not confidential: the ordinary case, which must state `current` and nothing else. */
const NOTE = 'Finance/Note.docx';
/** No card, and a filename marker: confidential through `confidentialMarkersIn` alone. */
const MINUTES = 'Finance/Minutes [conf].docx';
/** No card and no marker: neither field is stamped at all. */
const AGENDA = 'Finance/Agenda.docx';
/** A filename marker, and a card that says it is not confidential: the card is the authored answer. */
const MEMO = 'Finance/Memo [conf].docx';
/** Two cards name it, one of them confidential: "any card says so". */
const BRIEF = 'Finance/Brief.docx';

/** A described picture: its chunk comes from the join's blocks, not from `chunkExtraction`. */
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
      textCharacters: 26,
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
      anchor: 'slide 2', textCharacters: 38, charts: 0, pictures: 0, diagrams: 0, tables: 0, flags: [], pictureRecords: [],
    },
  ],
});

const PITCH_DESCRIPTION = JSON.stringify({
  schemaVersion: 1,
  key:           PITCH_PICTURE_KEY,
  kind:          'chart',
  description:   'Throughput per region, drawn as bars.',
  text:          'budget 41',
  describedFrom: 'crop',
  describedAt:   '2026-09-11T10:00:00.000Z',
  verified:      null,
}, null, 1);

const EXTRACTIONS = {
  [`kb/_extracted/${PITCH}/text.txt`]:                           '=== Slide 1 ===\nThe budget for the region.\n\n=== Slide 2 ===\nThe steering group decides in March.\n',
  [`kb/_extracted/${PITCH}/meta.json`]:                          PITCH_SIDECAR,
  [`kb/_extracted/${PITCH}/pictures/${PITCH_PICTURE_KEY}.json`]: PITCH_DESCRIPTION,
  [`kb/_extracted/${NOTE}/text.txt`]:                            'A note about the budget of the department.',
  [`kb/_extracted/${MINUTES}/text.txt`]:                         'Minutes of the budget meeting.',
  [`kb/_extracted/${AGENDA}/text.txt`]:                          'Agenda for the steering group.',
  [`kb/_extracted/${MEMO}/text.txt`]:                            'A memo on the budget.',
  [`kb/_extracted/${BRIEF}/text.txt`]:                           'A brief on the steering group budget.',
};

const CONFIG = { confidential_markers: ['conf'] };

function cardWith(sourceDocument: string, status: CardDocument['status']['value'], confidential: boolean): CardDocument {
  const card = cardStating(sourceDocument);
  card.status = { text: status, value: status };
  card.confidential = { text: confidential ? 'yes' : 'no', value: confidential, markers: [] };
  return card;
}

function cardsWithPitchAs(pitchStatus: CardDocument['status']['value'], pitchConfidential: boolean): Record<string, CardDocument> {
  const pitchCard = cardWith(PITCH, pitchStatus, pitchConfidential);
  return {
    'Vendor - Pitch':      pitchCard,
    'Finance - Note':      cardWith(NOTE, 'current', false),
    'Finance - Memo':      cardWith(MEMO, 'current', false),
    // Both current, so walk order cannot move the status; only the flag differs.
    'Finance - Brief':     cardWith(BRIEF, 'current', false),
    'Finance - Brief two': cardWith(BRIEF, 'current', true),
  };
}

/** One chunk as the index states it, with "absent" kept apart from any value it could hold. */
interface ChunkStamps {
  doc:          string;
  anchor:       string;
  image:        string | null;
  status:       string;
  confidential: boolean | 'absent';
}

const STAMPS_PROBE = [
  `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  'const index = await buildIndex();',
  'console.log(JSON.stringify(index.chunks.map((chunk) => ({',
  '  doc: chunk.doc, anchor: chunk.anchor, image: chunk.image ?? null,',
  '  status: Object.hasOwn(chunk, "status") ? chunk.status : "absent",',
  '  confidential: Object.hasOwn(chunk, "confidential") ? chunk.confidential : "absent",',
  '}))));',
].join('\n');

const chunksOf = (chunks: ChunkStamps[], doc: string): ChunkStamps[] => chunks.filter((chunk) => chunk.doc === doc);

test('every chunk of a document carries its card\'s status and confidentiality, cards and pictures included', async () => {
  const chunks = await runScratchCorpusProbe<ChunkStamps[]>(
    { cards: cardsWithPitchAs('archived', true), files: EXTRACTIONS, config: CONFIG },
    STAMPS_PROBE,
  );

  const pitchChunks = chunksOf(chunks, PITCH);
  expect(pitchChunks.some((chunk) => chunk.anchor === 'card'), 'the card chunk is there to be checked').toBe(true);
  expect(pitchChunks.some((chunk) => chunk.image === PITCH_PICTURE_LABEL), 'and so is the picture chunk').toBe(true);
  expect(pitchChunks.filter((chunk) => chunk.anchor.startsWith('slide') && chunk.image === null).length, 'and both slides').toBe(2);
  for (const chunk of pitchChunks) {
    expect(chunk.status, `${chunk.anchor} ${chunk.image ?? ''}`).toBe('archived');
    expect(chunk.confidential, `${chunk.anchor} ${chunk.image ?? ''}`).toBe(true);
  }

  // `confidential` is only ever set, never set to false.
  expect(chunksOf(chunks, NOTE).map((chunk) => [chunk.status, chunk.confidential])).toEqual([
    ['current', 'absent'], ['current', 'absent'],
  ]);
});

test('an uncarded document is confidential by its filename marker, and a card outranks the filename', async () => {
  const chunks = await runScratchCorpusProbe<ChunkStamps[]>(
    { cards: cardsWithPitchAs('current', false), files: EXTRACTIONS, config: CONFIG },
    STAMPS_PROBE,
  );
  expect(chunksOf(chunks, MINUTES).map((chunk) => [chunk.status, chunk.confidential]), 'the marker alone').toEqual([['absent', true]]);
  expect(chunksOf(chunks, AGENDA).map((chunk) => [chunk.status, chunk.confidential]), 'neither').toEqual([['absent', 'absent']]);
  expect(chunksOf(chunks, MEMO).every((chunk) => chunk.confidential === 'absent'), 'the card said no').toBe(true);
  expect(chunksOf(chunks, BRIEF).length, 'the extraction and both card chunks').toBe(3);
  expect(chunksOf(chunks, BRIEF).every((chunk) => chunk.confidential === true), 'any card saying so').toBe(true);
});

/** One hit of the comparison run, with the fields a score comparison and the stamps both need. */
interface RankedHit {
  doc:          string;
  anchor:       string;
  ordinal:      number;
  score:        number;
  snippet:      string;
  status:       string | null;
  confidential: boolean;
}

const RANKING_PROBE = [
  `import { buildIndex, search } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  'const index = await buildIndex();',
  'const { documents } = search(index, "budget region steering something", { top: 50 });',
  'console.log(JSON.stringify(documents.map((hit) => ({',
  '  doc: hit.doc, anchor: hit.anchor, ordinal: hit.ordinal, score: hit.score, snippet: hit.snippet,',
  '  status: hit.status, confidential: hit.confidential,',
  '}))));',
].join('\n');

test('an archived, confidential card moves no score and no position', async () => {
  const [current, archived] = await Promise.all([
    runScratchCorpusProbe<RankedHit[]>({ cards: cardsWithPitchAs('current', false), files: EXTRACTIONS, config: CONFIG }, RANKING_PROBE),
    runScratchCorpusProbe<RankedHit[]>({ cards: cardsWithPitchAs('archived', true), files: EXTRACTIONS, config: CONFIG }, RANKING_PROBE),
  ]);

  const pitchHitsOf = (hits: RankedHit[]) => hits.filter((hit) => hit.doc === PITCH);
  expect(pitchHitsOf(archived).length, 'the pitch scores on its slide, its card and its picture').toBe(3);
  expect(pitchHitsOf(archived).every((hit) => hit.status === 'archived' && hit.confidential), 'labelled on the hits').toBe(true);
  expect(pitchHitsOf(current).every((hit) => hit.status === 'current' && !hit.confidential), 'and not in the other run').toBe(true);

  const rankingOf = (hits: RankedHit[]) => hits.map((hit) => ({ key: `${hit.doc}#${hit.anchor}#${hit.ordinal}`, score: hit.score }));
  expect(rankingOf(archived)).toEqual(rankingOf(current));

  for (const hits of [current, archived]) {
    const cardHits = hits.filter((hit) => hit.anchor === 'card');
    expect(cardHits.length, 'card chunks are among the hits').toBeGreaterThan(0);
    expect(cardHits.every((hit) => hit.snippet === ''), 'with no snippet').toBe(true);
  }
});

interface VersionGateFacts {
  builtVersion:           number;
  theIndexJustBuiltLoads: boolean;
  loadsAsVersion20:       boolean;
}

test('a v20 index, which states neither field, reads as absent', async () => {
  // Absent fields read as "not confidential" and "no card", so a v20 index must be rebuilt, not read.
  const facts = await runScratchCorpusProbe<VersionGateFacts>(
    { cards: cardsWithPitchAs('archived', true), files: EXTRACTIONS, config: CONFIG },
    [
      `import { buildIndex, loadIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      `import { BM25_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'const built = await buildIndex();',
      'const theIndexJustBuiltLoads = (await loadIndex()) !== null;',
      'const onDisk = await Bun.file(BM25_FILE).json();',
      'const asVersion20 = { ...onDisk, formatVersion: 20, chunks: onDisk.chunks.map(({ status, confidential, ...rest }) => rest) };',
      'await Bun.write(BM25_FILE, JSON.stringify(asVersion20));',
      'console.log(JSON.stringify({',
      '  builtVersion: built.formatVersion,',
      '  theIndexJustBuiltLoads,',
      '  loadsAsVersion20: (await loadIndex()) !== null,',
      '}));',
    ].join('\n'),
  );
  expect(facts.builtVersion, 'a freshly built index states the current format').toBe(23);
  expect(facts.theIndexJustBuiltLoads, 'a freshly built index loads, or the case below proves nothing').toBe(true);
  expect(facts.loadsAsVersion20, 'a v20 file is absent').toBe(false);
});
