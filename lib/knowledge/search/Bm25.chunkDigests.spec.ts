import { expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                  from '../../tooling/dev/LibraryModule';

const FIRST_NOTE = 'Finance/FirstNote.docx';
const SECOND_NOTE = 'Finance/SecondNote.docx';
const OTHER_NOTE = 'Finance/OtherNote.docx';

/** Two documents whose extracted text is byte-identical — the same boilerplate exported twice. */
const SHARED_EXTRACTION = 'The steering group approved the budget in March.';
const OTHER_EXTRACTION = 'The steering group deferred the planning until June.';

interface ChunkFacts {
  doc:        string;
  anchor:     string;
  ordinal:    number;
  textSha256: string;
}

test('every chunk the real buildIndex writes carries the digest of its own text', async () => {
  const chunks = await runScratchCorpusProbe<ChunkFacts[]>(
    {
      cards: {
        'Finance - FirstNote':  cardStating(FIRST_NOTE),
        'Finance - SecondNote': cardStating(SECOND_NOTE),
        'Finance - OtherNote':  cardStating(OTHER_NOTE),
      },
      files: {
        [`kb/_extracted/${FIRST_NOTE}/text.txt`]:  SHARED_EXTRACTION,
        [`kb/_extracted/${SECOND_NOTE}/text.txt`]: SHARED_EXTRACTION,
        [`kb/_extracted/${OTHER_NOTE}/text.txt`]:  OTHER_EXTRACTION,
      },
    },
    [
      `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      'const index = await buildIndex();',
      'console.log(JSON.stringify(index.chunks.map((chunk) => ({',
      '  doc: chunk.doc, anchor: chunk.anchor, ordinal: chunk.ordinal, textSha256: chunk.textSha256,',
      '}))));',
    ].join('\n'),
  );

  expect(chunks.length, 'three extractions and three cards').toBe(6);
  for (const chunk of chunks) {
    expect(chunk.textSha256, `${chunk.doc}#${chunk.anchor}#${chunk.ordinal} states a digest`).toMatch(/^[0-9a-f]{64}$/);
  }

  const digestOf = (doc: string, anchor: string) => chunks.find((chunk) => chunk.doc === doc && chunk.anchor === anchor)?.textSha256;

  // Across two documents, so the document's identity cannot have reached the hash.
  expect(digestOf(FIRST_NOTE, ''), 'the two identical extractions hash alike').toBe(digestOf(SECOND_NOTE, ''));
  expect(digestOf(OTHER_NOTE, ''), 'and different text does not').not.toBe(digestOf(FIRST_NOTE, ''));
  expect(digestOf(FIRST_NOTE, 'card'), 'a card chunk is hashed as itself, not as its document').not.toBe(digestOf(FIRST_NOTE, ''));
  expect(digestOf(FIRST_NOTE, 'card')).not.toBe(digestOf(SECOND_NOTE, 'card'));
});

interface VersionGateFacts {
  builtVersion:             number;
  theIndexJustBuiltLoads:   boolean;
  loadsAfterDowngradeToV18: boolean;
}

test('an index written before the digest existed reads as absent', async () => {
  const facts = await runScratchCorpusProbe<VersionGateFacts>(
    {
      cards: { 'Finance - FirstNote': cardStating(FIRST_NOTE) },
      files: { [`kb/_extracted/${FIRST_NOTE}/text.txt`]: SHARED_EXTRACTION },
    },
    [
      `import { buildIndex, loadIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      `import { BM25_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'const built = await buildIndex();',
      'const theIndexJustBuiltLoads = (await loadIndex()) !== null;',
      'const onDisk = await Bun.file(BM25_FILE).json();',
      'const withoutDigests = { ...onDisk, formatVersion: 18, chunks: onDisk.chunks.map(({ textSha256, ...rest }) => rest) };',
      'await Bun.write(BM25_FILE, JSON.stringify(withoutDigests));',
      'console.log(JSON.stringify({',
      '  builtVersion: built.formatVersion,',
      '  theIndexJustBuiltLoads,',
      '  loadsAfterDowngradeToV18: (await loadIndex()) !== null,',
      '}));',
    ].join('\n'),
  );

  expect(facts.builtVersion, 'a freshly built index states the current format').toBe(23);
  expect(facts.theIndexJustBuiltLoads, 'a freshly built index loads, or the case below proves nothing').toBe(true);
  expect(facts.loadsAfterDowngradeToV18, 'and a v18 index is absent rather than a chunk list without digests').toBe(false);
});
