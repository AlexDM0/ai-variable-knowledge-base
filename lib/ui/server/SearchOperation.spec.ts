/**
 * `createSearchOperation` against a real index in a scratch corpus, in a probe process because
 * `lib/platform/Paths.ts` resolves the working directory at module load. The handler records which
 * index object it was handed, the only outside view of the reload rule.
 */
import { describe, expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                  from '../../tooling/dev/LibraryModule';

const EXTRACTIONS: Record<string, string> = {
  'Finance/budget note.docx':   'The budget for this phase was approved in March by the steering group.',
  'Finance/budget memo.docx':   'A memo about the budget, the steering group and the approval in March.',
  'Finance/planning deck.pptx': '=== Slide 1 ===\nThe planning for the next phase, and the budget behind it.',
};

const DECK_WITH_A_DESCRIBED_PICTURE = 'Finance/planning deck.pptx';
const PLANTED_PICTURE_KEY = `${'e'.repeat(63)}1`;

/** In the description and in no extraction, so a hit on it can only have come through the join. */
const PICTURE_ONLY_WORD = 'throughput';

const PLANTED_SIDECAR = JSON.stringify({
  schemaVersion:    1,
  extractorVersion: 13,
  extension:        '.pptx',
  anchors:          { unit: 'slide', count: 1, sheetNames: [] },
  units:            [{
    anchor:         'slide 1',
    textCharacters: 0,
    charts:         0,
    pictures:       1,
    diagrams:       0,
    tables:         0,
    flags:          [],
    pictureRecords: [{
      sha256: PLANTED_PICTURE_KEY, bytesSha256: PLANTED_PICTURE_KEY, kind: 'raster', coverage: 0.4, placement: 'planted', furniture: false,
    }],
  }],
});

const PLANTED_DESCRIPTION = JSON.stringify({
  schemaVersion: 1,
  key:           PLANTED_PICTURE_KEY,
  kind:          'chart',
  description:   `A bar chart of quarterly ${PICTURE_ONLY_WORD} against the plan.`,
  text:          `${PICTURE_ONLY_WORD} per quarter`,
  describedFrom: 'crop',
  describedAt:   '2026-09-11T10:00:00.000Z',
  verified:      null,
}, null, 1);

const PROBE_SOURCE = [
  'import { readdir, rm, stat } from "fs/promises";',
  'import { dirname, join } from "path";',
  `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  `import { hybridSearch } from ${JSON.stringify(libraryModulePath('knowledge/search/Hybrid.ts'))};`,
  `import { BM25_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
  `import { createSearchOperation } from ${JSON.stringify(libraryModulePath('ui/server/SearchOperation.ts'))};`,
  '',
  'const workRoot = process.env["VKB_WORK_ROOT"];',
  'async function snapshotDirectory(directory, relativeDirectory = "") {',
  '  const snapshot = {};',
  '  for (const entry of await readdir(join(directory, relativeDirectory), { withFileTypes: true })) {',
  '    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;',
  '    if (entry.isDirectory()) Object.assign(snapshot, await snapshotDirectory(directory, relativePath));',
  '    else if (entry.isFile() && entry.name !== "scratch-corpus-probe.ts") {',
  '      const entryStat = await stat(join(directory, relativePath));',
  '      snapshot[relativePath] = `${entryStat.size}@${entryStat.mtimeMs}`;',
  '    }',
  '  }',
  '  return snapshot;',
  '}',
  '',
  'await buildIndex();',
  'const seenIndexes = [];',
  'const handlerCalls = [];',
  'const search = createSearchOperation(async (queries, request) => {',
  '  if (!seenIndexes.includes(request.index)) seenIndexes.push(request.index);',
  '  handlerCalls.push({ queries, top: request.top ?? null, category: request.category ?? null, carriesExpansion: "expansion" in request });',
  '  return hybridSearch(request.index, queries, {',
  '    expansion: request.expansion,',
  '    ...(request.top === undefined ? {} : { top: request.top }),',
  '    ...(request.category === undefined ? {} : { category: request.category }),',
  '    hybrid: false,',
  '    dense: null,',
  '    fallback: "disabled",',
  '  });',
  '});',
  '',
  'const beforeSearching = await snapshotDirectory(workRoot);',
  'const firstAnswer = await search({ query: "budget", also: [], top: null, category: null });',
  'await search({ query: "steering", also: ["approval"], top: 2, category: "finance" });',
  `const pictureAnswer = await search({ query: ${JSON.stringify(PICTURE_ONLY_WORD)}, also: [], top: null, category: null });`,
  'const afterSearching = await snapshotDirectory(workRoot);',
  'const distinctIndexesWhileUnmoved = seenIndexes.length;',
  '',
  // A rewritten index, the way `vkb index` leaves one.
  'const storedIndex = await Bun.file(BM25_FILE).json();',
  'const rewrittenIndex = { ...storedIndex, chunks: storedIndex.chunks.slice(0, -1) };',
  'await Bun.write(BM25_FILE, JSON.stringify(rewrittenIndex));',
  'await search({ query: "budget", also: [], top: null, category: null });',
  'const distinctIndexesAfterTheRewrite = seenIndexes.length;',
  'const chunkCountAnswering = seenIndexes.at(-1).chunks.length;',
  '',
  'await rm(dirname(BM25_FILE), { recursive: true, force: true });',
  'const withoutAnIndex = await snapshotDirectory(workRoot);',
  'let refusal = null;',
  'try {',
  '  await search({ query: "budget", also: [], top: null, category: null });',
  '} catch (error) {',
  '  refusal = { name: error.name, status: error.status, message: error.message };',
  '}',
  'const afterTheRefusal = await snapshotDirectory(workRoot);',
  '',
  'console.log(JSON.stringify({',
  '  answerKeys: Object.keys(firstAnswer),',
  '  firstAnswer: { query: firstAnswer.query, queries: firstAnswer.queries, ranking: firstAnswer.ranking, documentCount: firstAnswer.documents.length },',
  '  languagesPerQuery: firstAnswer.languagesPerQuery,',
  '  firstAnswerHits: firstAnswer.documents.map((hit) => ({',
  '    doc: hit.doc,',
  '    anchor: hit.anchor,',
  '    snippet: hit.snippet,',
  '    statesTheCardFacts: Object.hasOwn(hit, "status") && Object.hasOwn(hit, "confidential"),',
  '    namesACardFile: Object.hasOwn(hit, "card"),',
  '    matchedLanguages: hit.matchedLanguages,',
  '  })),',
  '  pictureHits: pictureAnswer.documents.map((hit) => ({',
  '    doc: hit.doc,',
  '    anchor: hit.anchor,',
  '    snippet: hit.snippet,',
  '    image: hit.image ?? null,',
  '  })),',
  '  handlerCalls,',
  '  searchingWroteNothing: JSON.stringify(beforeSearching) === JSON.stringify(afterSearching),',
  '  distinctIndexesWhileUnmoved,',
  '  distinctIndexesAfterTheRewrite,',
  '  chunkCountAnswering,',
  '  rewrittenChunkCount: rewrittenIndex.chunks.length,',
  '  refusal,',
  '  refusingWroteNothing: JSON.stringify(withoutAnIndex) === JSON.stringify(afterTheRefusal),',
  '}));',
  '',
].join('\n');

interface AnsweredHit {
  doc:                string;
  anchor:             string;
  snippet:            string;
  statesTheCardFacts: boolean;
  namesACardFile:     boolean;
  matchedLanguages:   string[];
}

interface ProbeResult {
  answerKeys:                     string[];
  firstAnswer:                    { query: string; queries: string[]; ranking: string; documentCount: number };
  languagesPerQuery:              Record<string, string[]>;
  firstAnswerHits:                AnsweredHit[];
  pictureHits:                    { doc: string; anchor: string; snippet: string; image: string | null }[];
  handlerCalls:                   { queries: string[]; top: number | null; category: string | null; carriesExpansion: boolean }[];
  searchingWroteNothing:          boolean;
  distinctIndexesWhileUnmoved:    number;
  distinctIndexesAfterTheRewrite: number;
  chunkCountAnswering:            number;
  rewrittenChunkCount:            number;
  refusal:                        { name: string; status: number; message: string } | null;
  refusingWroteNothing:           boolean;
}

describe('the search operation', () => {
  let result: ProbeResult;
  test('runs against a scratch corpus', async () => {
    const files: Record<string, string> = {};
    for (const [documentPath, extraction] of Object.entries(EXTRACTIONS)) {
      files[`01 - Sources/${documentPath}`] = 'binary-ish placeholder';
      files[`kb/_extracted/${documentPath}/text.txt`] = extraction;
    }
    files[`kb/_extracted/${DECK_WITH_A_DESCRIBED_PICTURE}/meta.json`] = PLANTED_SIDECAR;
    files[`kb/_extracted/${DECK_WITH_A_DESCRIBED_PICTURE}/pictures/${PLANTED_PICTURE_KEY}.json`] = PLANTED_DESCRIPTION;
    result = await runScratchCorpusProbe<ProbeResult>({ files, cards: { 'Finance/budget note': cardStating('Finance/budget note.docx') } }, PROBE_SOURCE);
  }, 60_000);

  test('answers with what `vkb search --json` prints: the query first, then the results', () => {
    expect(result.answerKeys).toEqual([
      'query',
      'queries',
      'documents',
      'documentMatchCount',
      'expansionsPerQuery',
      'ranking',
      'fallback',
      'denseModel',
      'denseOnlyDocumentCount',
      'languagesPerQuery',
    ]);
    expect(result.firstAnswer).toMatchObject({ query: 'budget', queries: ['budget'], ranking: 'lexical' });
    expect(result.firstAnswer.documentCount).toBeGreaterThan(0);
    expect(result.languagesPerQuery).toEqual({ budget: [] });
  });

  test('answers every hit as `vkb search --json` does: the card facts on each, and no card prose on any', () => {
    for (const hit of result.firstAnswerHits) {
      expect(hit.statesTheCardFacts, `${hit.doc} states the card facts`).toBe(true);
      expect(hit.namesACardFile, `${hit.doc} names no card file`).toBe(false);
      expect(hit.matchedLanguages, `${hit.doc} states its languages, none`).toEqual([]);
      if (hit.anchor === 'card') expect(hit.snippet, `${hit.doc}'s card is not quoted`).toBe('');
    }
    // Proves the card rule above was exercised.
    expect(result.firstAnswerHits.some((hit) => hit.anchor === 'card'), 'a card chunk matched').toBe(true);
  });

  test('answers a word only a picture description holds, marked as an authored reading of an image', () => {
    expect(result.pictureHits.map((hit) => `${hit.doc}#${hit.anchor}`)).toEqual([`${DECK_WITH_A_DESCRIBED_PICTURE}#slide 1`]);
    const pictureHit = result.pictureHits[0]!;
    // Without `image` the page would render the description as extracted text.
    expect(pictureHit.image, 'the hit names the picture it came from').toBe(PLANTED_PICTURE_KEY.slice(0, 12));
    expect(pictureHit.snippet).toContain(PICTURE_ONLY_WORD);
  });

  test('hands the handler every phrasing, and `top` and `category` only when they were asked for', () => {
    expect(result.handlerCalls.slice(0, 2)).toEqual([
      {
        queries: ['budget'], top: null, category: null, carriesExpansion: true
      },
      {
        queries: ['steering', 'approval'], top: 2, category: 'finance', carriesExpansion: true
      },
    ]);
  });

  test('keeps one index object while the artifacts are unmoved, and reads the new one after they move', () => {
    expect(result.distinctIndexesWhileUnmoved).toBe(1);
    expect(result.distinctIndexesAfterTheRewrite).toBe(2);
    expect(result.chunkCountAnswering).toBe(result.rewrittenChunkCount);
  });

  test('a corpus with no index is refused with a 503 naming `vkb index`, and is not given one', () => {
    expect(result.refusal).toMatchObject({ name: 'OperationRefusal', status: 503 });
    expect(result.refusal?.message).toContain('vkb index');
    expect(result.refusingWroteNothing).toBe(true);
  });

  test('searching writes nothing', () => {
    expect(result.searchingWroteNothing).toBe(true);
  });
});
