// The fixture holds more matching documents than either limit returns, so the total and the page differ.
// A probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
import { describe, expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                  from '../../tooling/dev/LibraryModule';
import { DEFAULT_SEARCH_RESULT_LIMIT }        from './Bm25';

/** Must stay above `DEFAULT_SEARCH_RESULT_LIMIT`, or every assertion here is trivially true. */
const MATCHING_DOCUMENT_COUNT = 20;

const documentPathOf = (documentNumber: number): string => `Finance/Note ${documentNumber}.docx`;

function twentyDocumentsAboutTheProgramme(): { cards: Record<string, ReturnType<typeof cardStating>>; files: Record<string, string> } {
  const cards: Record<string, ReturnType<typeof cardStating>> = {};
  const files: Record<string, string> = {};
  for (let documentNumber = 1; documentNumber <= MATCHING_DOCUMENT_COUNT; documentNumber++) {
    const documentPath = documentPathOf(documentNumber);
    cards[`Finance/Note ${documentNumber}`] = cardStating(documentPath);
    files[`01 - Sources/${documentPath}`] = 'binary-ish placeholder';
    files[`kb/_extracted/${documentPath}/text.txt`] =
      `The budget for phase ${documentNumber} of the programme is held at the level approved in March.`;
  }
  return { cards, files };
}

interface MatchCountReport {
  atTheDefaultLimit: { shown: number; matched: number };
  atAnExplicitLimit: { shown: number; matched: number };
}

async function searchTwentyDocuments(): Promise<MatchCountReport> {
  const { cards, files } = twentyDocumentsAboutTheProgramme();
  return runScratchCorpusProbe<MatchCountReport>(
    { cards, files },
    [
      `import { buildIndex, search } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      'const index = await buildIndex();',
      'const page = (results) => ({ shown: new Set(results.documents.map((hit) => hit.doc)).size, matched: results.documentMatchCount });',
      'console.log(JSON.stringify({',
      '  atTheDefaultLimit: page(search(index, "programme")),',
      '  atAnExplicitLimit: page(search(index, "programme", { top: 4 })),',
      '}));',
    ].join('\n'),
  );
}

describe('the match total counts the corpus, not the page', () => {
  test('every matching document is counted, however few are returned', async () => {
    const report = await searchTwentyDocuments();

    expect(report.atAnExplicitLimit.matched, 'every document that scored above zero').toBe(MATCHING_DOCUMENT_COUNT);
    expect(report.atAnExplicitLimit.shown, '`--top 4` means four documents').toBe(4);

    expect(report.atTheDefaultLimit.matched).toBe(MATCHING_DOCUMENT_COUNT);
    expect(report.atTheDefaultLimit.shown).toBe(DEFAULT_SEARCH_RESULT_LIMIT);
    expect(
      DEFAULT_SEARCH_RESULT_LIMIT,
      'the fixture is only interesting while it holds more documents than the limit returns',
    ).toBeLessThan(MATCHING_DOCUMENT_COUNT);
  }, 30000);
});
