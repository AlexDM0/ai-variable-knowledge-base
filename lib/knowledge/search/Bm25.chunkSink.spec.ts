import { expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                  from '../../tooling/dev/LibraryModule';

const WORKBOOK = 'Finance/Workbook.xlsx';
const IGNORED_DECK = 'Finance/Ignored.pptx';

/** One worksheet long enough to be cut into two groups under one `sheet Example` anchor. */
const WORKBOOK_EXTRACTION = [
  '=== Sheet: Example ===',
  ...Array.from(
    { length: 24 },
    (_unusedSlot, paragraphIndex) =>
      `Row ${paragraphIndex + 1} of the example worksheet records the budget approved for that phase by the steering group in March.`,
  ),
].join('\n\n');

const IGNORED_EXTRACTION = 'The excluded deck says the steering group met in April.';

interface SinkEntryFacts {
  doc:              string;
  anchor:           string;
  ordinal:          number;
  textSha256:       string;
  /** The digest of the `text` the sink handed over, taken in the probe. */
  digestOfSinkText: string;
  category:         string;
  weight:           number;
  namesACard:       boolean;
  textLength:       number;
}

interface SinkFacts {
  sinkCallCount:          number;
  sinkEntries:            SinkEntryFacts[];
  indexKeys:              string[];
  indexDigests:           string[];
  indexChunksNamingACard: number;
}

const keyOf = (entry: SinkEntryFacts) => `${entry.doc}#${entry.anchor}#${entry.ordinal}`;

const PROBE = [
  'import { createHash } from \'crypto\';',
  `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  'const sinkCalls = [];',
  'const index = await buildIndex({ onChunks: (chunks) => sinkCalls.push(chunks) });',
  'console.log(JSON.stringify({',
  '  sinkCallCount: sinkCalls.length,',
  '  sinkEntries: (sinkCalls[0] ?? []).map((chunk) => ({',
  '    doc: chunk.doc, anchor: chunk.anchor, ordinal: chunk.ordinal, textSha256: chunk.textSha256,',
  '    digestOfSinkText: createHash(\'sha256\').update(chunk.text).digest(\'hex\'),',
  '    category: chunk.category, weight: chunk.weight, namesACard: Object.hasOwn(chunk, \'card\'), textLength: chunk.text.length,',
  '  })),',
  '  indexKeys: index.chunks.map((chunk) => `${chunk.doc}#${chunk.anchor}#${chunk.ordinal}`),',
  '  indexDigests: index.chunks.map((chunk) => chunk.textSha256),',
  '  indexChunksNamingACard: index.chunks.filter((chunk) => Object.hasOwn(chunk, \'card\')).length,',
  '}));',
].join('\n');

test('the sink fires once, with the index\'s own chunks in the index\'s own order', async () => {
  const facts = await runScratchCorpusProbe<SinkFacts>(
    {
      cards: { 'Finance - Workbook': cardStating(WORKBOOK) },
      files: { [`kb/_extracted/${WORKBOOK}/text.txt`]: WORKBOOK_EXTRACTION },
    },
    PROBE,
  );

  expect(facts.sinkCallCount, 'once for the whole build, not once per chunk').toBe(1);
  expect(facts.sinkEntries.map(keyOf), 'the same chunks, in `index.chunks` order').toEqual(facts.indexKeys);
  expect(facts.sinkEntries.map((entry) => entry.textSha256), 'and the same digests').toEqual(facts.indexDigests);

  // Only the sink can check this: the index keeps the digest and throws the text away.
  for (const entry of facts.sinkEntries) {
    expect(entry.digestOfSinkText, `${keyOf(entry)} hands over the text its digest names`).toBe(entry.textSha256);
    expect(entry.textLength, 'and hands over text at all').toBeGreaterThan(0);
  }

  // One document, one anchor, two chunks: a sink keyed on `doc` and `anchor` alone would collapse them.
  const worksheetEntries = facts.sinkEntries.filter((entry) => entry.doc === WORKBOOK && entry.anchor === 'sheet Example');
  expect(worksheetEntries.map((entry) => entry.ordinal), 'both groups of the worksheet, numbered').toEqual([0, 1]);
  expect(new Set(worksheetEntries.map((entry) => entry.textSha256)).size, 'and they are two different chunks').toBe(2);

  const cardEntry = facts.sinkEntries.find((entry) => entry.anchor === 'card');
  expect(cardEntry?.weight, 'a card chunk keeps its weight').toBe(2.5);
  expect(worksheetEntries[0]?.category).toBe('finance');
  expect(facts.sinkEntries.filter((entry) => entry.namesACard).map(keyOf), 'no enumerated chunk names a card file').toEqual([]);
  expect(facts.indexChunksNamingACard, 'and no chunk the index writes does').toBe(0);
});

test('a document the labels ignore, and the card resting only on it, reach the sink no more than they reach the index', async () => {
  const facts = await runScratchCorpusProbe<SinkFacts>(
    {
      cards: {
        'Finance - Workbook': cardStating(WORKBOOK),
        'Finance - Ignored':  cardStating(IGNORED_DECK),
      },
      files: {
        [`kb/_extracted/${WORKBOOK}/text.txt`]:     WORKBOOK_EXTRACTION,
        [`kb/_extracted/${IGNORED_DECK}/text.txt`]: IGNORED_EXTRACTION,
        '.vkb/labels.json':                         JSON.stringify({ mode: 'blacklist', labels: { [IGNORED_DECK]: 'ignored' } }),
      },
    },
    PROBE,
  );

  expect(facts.sinkCallCount).toBe(1);
  expect(facts.sinkEntries.map(keyOf), 'the sink and the index still agree').toEqual(facts.indexKeys);
  expect(facts.sinkEntries.filter((entry) => entry.doc === IGNORED_DECK), 'nothing of the ignored document').toEqual([]);
  expect(facts.indexKeys.some((key) => key.startsWith(IGNORED_DECK)), 'and the index holds none of it either').toBe(false);
  // Catches the card: an unskipped card resting only on ignored documents is indexed under its own path.
  expect(new Set(facts.sinkEntries.map((entry) => entry.doc)), 'and every chunk belongs to the allowed document').toEqual(new Set([WORKBOOK]));
});
