// The ordinal as the real `buildIndex` writes it: a worksheet cut into two chunks shares one doc and anchor.
// A probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
import { expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                  from '../../tooling/dev/LibraryModule';

const WORKBOOK = 'Finance/Workbook.xlsx';
const NOTE = 'Finance/Note.docx';

/** Twenty-four ~100-character paragraphs: over `MAX_CHUNK_CHARS` once and under it twice, so exactly two chunks. */
const WORKBOOK_EXTRACTION = [
  '=== Sheet: Example ===',
  ...Array.from(
    { length: 24 },
    (_unusedSlot, paragraphIndex) =>
      `Row ${paragraphIndex + 1} of the example worksheet records the budget approved for that phase by the steering group in March.`,
  ),
].join('\n\n');

const NOTE_EXTRACTION = 'The steering group approved the budget in March.';

interface ChunkFacts {
  doc:     string;
  anchor:  string;
  ordinal: number;
  snippet: string;
}

test('buildIndex numbers a document\'s chunks per anchor, from zero', async () => {
  const chunks = await runScratchCorpusProbe<ChunkFacts[]>(
    {
      cards: { 'Finance - Workbook': cardStating(WORKBOOK), 'Finance - Note': cardStating(NOTE) },
      files: {
        [`kb/_extracted/${WORKBOOK}/text.txt`]: WORKBOOK_EXTRACTION,
        [`kb/_extracted/${NOTE}/text.txt`]:     NOTE_EXTRACTION,
      },
    },
    [
      `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      'const index = await buildIndex();',
      'console.log(JSON.stringify(index.chunks.map((chunk) => ({',
      '  doc: chunk.doc, anchor: chunk.anchor, ordinal: chunk.ordinal, snippet: chunk.snippet,',
      '}))));',
    ].join('\n'),
  );

  const under = (doc: string, anchor: string) => chunks.filter((chunk) => chunk.doc === doc && chunk.anchor === anchor);

  const worksheetChunks = under(WORKBOOK, 'sheet Example');
  expect(worksheetChunks.length, 'the fixture is only interesting while the sheet is cut in two').toBe(2);
  expect(worksheetChunks.map((chunk) => chunk.ordinal), 'numbered in the order they were written').toEqual([0, 1]);
  expect(new Set(worksheetChunks.map((chunk) => chunk.snippet)).size, 'and they are two different chunks').toBe(2);

  // A single-chunk document's anchor is blanked by `chunkExtraction`.
  expect(under(NOTE, '').map((chunk) => chunk.ordinal), 'a single-chunk document is chunk zero of its anchor').toEqual([0]);

  expect(under(WORKBOOK, 'card').map((chunk) => chunk.ordinal), 'the card of a two-chunk document is still zero').toEqual([0]);
  expect(under(NOTE, 'card').map((chunk) => chunk.ordinal)).toEqual([0]);

  const chunksPerAnchor = new Map<string, number>();
  for (const chunk of chunks) {
    const anchorKey = `${chunk.doc}#${chunk.anchor}`;
    chunksPerAnchor.set(anchorKey, (chunksPerAnchor.get(anchorKey) ?? 0) + 1);
  }
  for (const chunk of chunks) {
    expect(chunk.ordinal, `${chunk.doc}#${chunk.anchor} is numbered within its own anchor`)
      .toBeLessThan(chunksPerAnchor.get(`${chunk.doc}#${chunk.anchor}`)!);
  }
});
