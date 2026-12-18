import { createHash }   from 'crypto';
import { expect, test } from 'bun:test';

import { tokenize }                           from '../../content/language/Tokenize';
import { search, searchMany, type Bm25Index } from './Bm25';
import { RankFusionUtil }                     from './util/RankFusionUtil';
import { ReliabilityWeightUtil }              from './util/ReliabilityWeightUtil';

interface FixtureChunk {
  doc:          string;
  anchor?:      string;
  reliability?: number;
  text:         string;
  weight?:      number;
}

/** A `Bm25Index` accumulated exactly as `buildIndex` accumulates, so ranks are ones this file can state. */
function indexOver(chunks: FixtureChunk[]): Bm25Index {
  const noStopwords = new Set<string>();
  const chunksWrittenPerAnchor = new Map<string, number>();
  const indexedChunks = chunks.map((chunk) => {
    const tokens = tokenize(chunk.text, noStopwords);
    const termFrequencies: Record<string, number> = {};
    for (const token of tokens) termFrequencies[token] = (termFrequencies[token] ?? 0) + 1;
    const anchor = chunk.anchor ?? 'page 1';
    const anchorKey = `${chunk.doc}#${anchor}`;
    const ordinal = chunksWrittenPerAnchor.get(anchorKey) ?? 0;
    chunksWrittenPerAnchor.set(anchorKey, ordinal + 1);
    return {
      doc:         chunk.doc,
      anchor,
      ordinal,
      category:    chunk.doc.split('/')[0]?.toLowerCase() ?? '',
      textSha256:  createHash('sha256').update(chunk.text).digest('hex'),
      language:    'nl',
      weight:      chunk.weight ?? 1,
      reliability: chunk.reliability ?? 1,
      tokenCount:  tokens.length,
      termFrequencies,
      snippet:     chunk.text,
    };
  });
  const documentsPerToken = new Map<string, Set<string>>();
  let tokenCount = 0;
  for (const chunk of indexedChunks) {
    tokenCount += chunk.tokenCount;
    for (const token of Object.keys(chunk.termFrequencies)) {
      const documents = documentsPerToken.get(token) ?? new Set<string>();
      documents.add(chunk.doc);
      documentsPerToken.set(token, documents);
    }
  }
  const documentFrequencies: Record<string, number> = {};
  for (const [token, documents] of documentsPerToken) documentFrequencies[token] = documents.size;
  return {
    formatVersion:                  22,
    builtAt:                        '2026-09-08T00:00:00.000Z',
    readPhaseStartedAtMs:           0,
    chunkCount:                     indexedChunks.length,
    sourceLabelsFingerprint:        'fixture',
    confidentialMarkersFingerprint: 'fixture',
    contentLanguage:                'nl',
    stopwords:                      [],
    documentCount:                  new Set(indexedChunks.map((chunk) => chunk.doc)).size,
    averageDocumentLength:          tokenCount / Math.max(1, indexedChunks.length),
    documentFrequencies,
    chunks:                         indexedChunks,
  };
}

/** BudgetOnly and PlanningOnly each rank first under one query; Both ranks second under each. */
const TWO_QUERY_INDEX = indexOver([
  { doc: 'Finance/BudgetOnly.docx', text: 'begroting begroting begroting' },
  { doc: 'Finance/PlanningOnly.docx', text: 'planning planning planning' },
  { doc: 'Finance/Both.docx', text: 'begroting planning notitie' },
]);

const documentPaths = (hits: { doc: string }[]) => hits.map((hit) => hit.doc);

test('one query is `search` with matchedQueries added — same hits, same order, same scores', () => {
  const index = TWO_QUERY_INDEX;
  const single = search(index, 'begroting');
  const fused = searchMany(index, ['begroting']);

  expect(fused.queries).toEqual(['begroting']);
  expect(fused.documents.map((hit) => ({ doc: hit.doc, anchor: hit.anchor, score: hit.score })))
    .toEqual(single.documents.map((hit) => ({ doc: hit.doc, anchor: hit.anchor, score: hit.score })));
  expect(fused.documentMatchCount).toBe(single.documentMatchCount);
  expect(fused.documents.every((hit) => hit.matchedQueries.length === 1 && hit.matchedQueries[0] === 'begroting')).toBe(true);
  expect(fused.expansionsPerQuery).toEqual({ begroting: single.expansions });
  expect(fused.documents.every((hit) => typeof hit.score === 'number')).toBe(true);
  expect(fused.documents.map((hit) => hit.rank)).toEqual(fused.documents.map((_unusedHit, position) => position + 1));
});

test('a document ranked under both queries beats one ranked first under a single query', () => {
  const fused = searchMany(TWO_QUERY_INDEX, ['begroting', 'planning']);
  // 1/62 + 1/62 beats 1/61.
  expect(documentPaths(search(TWO_QUERY_INDEX, 'begroting').documents)[0]).toBe('Finance/BudgetOnly.docx');
  expect(documentPaths(search(TWO_QUERY_INDEX, 'planning').documents)[0]).toBe('Finance/PlanningOnly.docx');
  expect(documentPaths(fused.documents)[0]).toBe('Finance/Both.docx');
});

test('several queries publish a rank and no score at all', () => {
  const fused = searchMany(TWO_QUERY_INDEX, ['begroting', 'planning']);
  // A fused number beside a single-query BM25 score would invite a comparison that means nothing.
  expect(fused.documents.every((hit) => hit.score === undefined), 'no fused hit carries a score').toBe(true);
  expect(fused.documents.every((hit) => !Object.hasOwn(hit, 'score')), 'and the key is not even there, so JSON omits it').toBe(true);
  expect(fused.documents.map((hit) => hit.rank), '1-based over the whole ranking').toEqual([1, 2, 3]);
  expect(2 / (RankFusionUtil.RECIPROCAL_RANK_CONSTANT + 2)).toBeGreaterThan(1 / (RankFusionUtil.RECIPROCAL_RANK_CONSTANT + 1));
});

test('matchedQueries names the queries a hit ranked under, in input order', () => {
  const fused = searchMany(TWO_QUERY_INDEX, ['begroting', 'planning']);
  const matchedQueriesOf = (doc: string) => fused.documents.find((hit) => hit.doc === doc)?.matchedQueries;
  expect(matchedQueriesOf('Finance/Both.docx')).toEqual(['begroting', 'planning']);
  expect(matchedQueriesOf('Finance/BudgetOnly.docx')).toEqual(['begroting']);
  expect(matchedQueriesOf('Finance/PlanningOnly.docx')).toEqual(['planning']);
});

test('the match count is the union across queries, before any limit', () => {
  const fused = searchMany(TWO_QUERY_INDEX, ['begroting', 'planning'], { top: 1 });
  expect(fused.documents.length, 'the limit still applies to what is returned').toBe(1);
  expect(fused.documentMatchCount, 'every document matching either query is counted once').toBe(3);
});

test('the cap of three chunks per document survives the fusion', () => {
  const index = indexOver([
    ...['page 1', 'page 2', 'page 3', 'page 4', 'page 5'].map((anchor) => ({ doc: 'Finance/Rich.docx', anchor, text: 'begroting planning' })),
    { doc: 'Finance/Other.docx', text: 'begroting planning notitie' },
  ]);
  const fused = searchMany(index, ['begroting', 'planning']);
  const chunksOfTheRichDocument = fused.documents.filter((hit) => hit.doc === 'Finance/Rich.docx');
  expect(chunksOfTheRichDocument.length, 'one rich document never crowds out the corpus, fused or not').toBe(3);
  expect(documentPaths(fused.documents)).toContain('Finance/Other.docx');
});

test('each query keeps its own expansions, keyed by the query text', () => {
  const index = indexOver([
    { doc: 'Finance/Klant.docx', text: 'klant contract' },
    { doc: 'Finance/Kosten.docx', text: 'kosten overzicht' },
  ]);
  const fused = searchMany(index, ['klanten', 'kostenoverzicht']);
  expect(fused.expansionsPerQuery['klanten']?.map((expansion) => expansion.token)).toEqual(['klant']);
  expect(fused.expansionsPerQuery['kostenoverzicht']?.map((expansion) => expansion.token)).toEqual(['kosten', 'overzicht']);
  expect(documentPaths(fused.documents).sort()).toEqual(['Finance/Klant.docx', 'Finance/Kosten.docx']);
});

test('two chunks of one document sharing an anchor are two hits, not one', () => {
  const index = indexOver([
    { doc: 'Finance/Workbook.xlsx', anchor: 'sheet Begroting', text: 'begroting planning eerste helft' },
    { doc: 'Finance/Workbook.xlsx', anchor: 'sheet Begroting', text: 'begroting planning tweede helft' },
    { doc: 'Finance/Other.docx', text: 'notitie' },
  ]);
  expect(index.chunks.filter((chunk) => chunk.doc === 'Finance/Workbook.xlsx').map((chunk) => chunk.ordinal), 'the build numbers them').toEqual([0, 1]);

  const fused = searchMany(index, ['begroting', 'planning']);
  const chunksOfTheWorkbook = fused.documents.filter((hit) => hit.doc === 'Finance/Workbook.xlsx');
  expect(chunksOfTheWorkbook.length, 'both halves of the worksheet survive the fusion').toBe(2);
  expect(chunksOfTheWorkbook.map((hit) => hit.ordinal).sort()).toEqual([0, 1]);
  expect(new Set(chunksOfTheWorkbook.map((hit) => hit.snippet)).size, 'and they are different chunks, not one repeated').toBe(2);
});

test('one phrasing asked twice is one query, and `queries` says so', () => {
  // Rank fusion assumes each list is an independent opinion; a repeated query would count twice.
  const asked = searchMany(TWO_QUERY_INDEX, ['begroting', '  begroting  ', 'planning']);
  const once = searchMany(TWO_QUERY_INDEX, ['begroting', 'planning']);
  expect(asked.queries, 'trimmed, deduplicated, first occurrence keeping its place').toEqual(['begroting', 'planning']);
  expect(documentPaths(asked.documents)).toEqual(documentPaths(once.documents));
  expect(asked.documents.map((hit) => hit.matchedQueries), 'and no hit claims to have matched a query twice')
    .toEqual(once.documents.map((hit) => hit.matchedQueries));
  const twiceTheSameQuery = searchMany(TWO_QUERY_INDEX, ['begroting', 'begroting']);
  expect(twiceTheSameQuery.queries).toEqual(['begroting']);
  expect(twiceTheSameQuery.documents.every((hit) => typeof hit.score === 'number')).toBe(true);
});

test('two hits the fusion scores equally are ordered by their key, ascending', () => {
  // Both score exactly 1/(60+1); Zulu comes from the first query's list and must still come second.
  const index = indexOver([
    { doc: 'Finance/Zulu.docx', text: 'begroting begroting begroting' },
    { doc: 'Finance/Alpha.docx', text: 'planning planning planning' },
  ]);
  expect(documentPaths(searchMany(index, ['begroting', 'planning']).documents), 'the key decides, not the order the lists were given in')
    .toEqual(['Finance/Alpha.docx', 'Finance/Zulu.docx']);
  expect(documentPaths(searchMany(index, ['planning', 'begroting']).documents), 'and reversing the queries changes nothing')
    .toEqual(['Finance/Alpha.docx', 'Finance/Zulu.docx']);
});

test('a document ranked deep under one query and first under another survives the caller\'s limit', () => {
  // Each query's list must reach deeper than `top`, or this hit is cut before the fusion sees it.
  const fillerDocuments = Array.from({ length: 69 }, (_unusedSlot, index) => ({
    doc:  `Finance/Filler ${String(index).padStart(2, '0')}.docx`,
    text: Array.from({ length: 70 - index }, () => 'begroting').join(' '),
  }));
  const deepUnderOneQuery = {
    doc:  'Finance/Deep.docx',
    text: `planning ${Array.from({ length: 40 }, () => 'notitie').join(' ')} begroting`,
  };
  const index = indexOver([...fillerDocuments, deepUnderOneQuery]);

  const underBudgetAlone = documentPaths(search(index, 'begroting', { top: 100 }).documents).indexOf(deepUnderOneQuery.doc) + 1;
  expect(underBudgetAlone, 'the fixture only means something while the document ranks far below the limit').toBeGreaterThan(50);
  expect(documentPaths(search(index, 'planning', { top: 100 }).documents), 'and is the only answer to the other query').toEqual([deepUnderOneQuery.doc]);

  const fused = searchMany(index, ['begroting', 'planning'], { top: 5 });
  expect(fused.documents.length, 'the caller still gets the five it asked for').toBe(5);
  expect(documentPaths(fused.documents)[0], 'and the document ranking under both is first').toBe(deepUnderOneQuery.doc);
  expect(fused.documents[0]?.matchedQueries, 'because both lists reached deep enough to hold it').toEqual(['begroting', 'planning']);
});

test('no queries at all is an empty answer, not a crash', () => {
  const fused = searchMany(TWO_QUERY_INDEX, []);
  expect(fused).toEqual({
    queries: [], documents: [], documentMatchCount: 0, expansionsPerQuery: {}
  });
});

// Source reliability: every index above rates nothing, so those cases would pass without a rating.

const multiplierOf = (reliability: number) => ReliabilityWeightUtil.multiplierOf(reliability);

/** Distinct ranks over tied scores, which shows the reorder reads positions rather than scores. */
function indexWithOneLeaderAndSixtyNineTies(leaderReliability: number): Bm25Index {
  return indexOver([
    { doc: 'Vendor decks/Deck.pptx', text: 'begroting begroting begroting', reliability: leaderReliability },
    ...Array.from({ length: 69 }, (_unusedSlot, position) => ({
      doc:  `Finance/Note ${String(position).padStart(2, '0')}.docx`,
      text: 'begroting',
    })),
  ]);
}

test('with every rating at 1 the reorder is the identity, scores and all', () => {
  const index = indexWithOneLeaderAndSixtyNineTies(1);
  const results = search(index, 'begroting', { top: 70 });
  expect(documentPaths(results.documents)[0], 'the best-scoring document is still first').toBe('Vendor decks/Deck.pptx');
  const scores = results.documents.map((hit) => hit.score);
  expect(scores, 'and the whole list is still plain score order, ties included')
    .toEqual([...scores].sort((a, b) => b - a));
  // A stable identity: equal scores keep index order rather than being re-broken by the key.
  expect(documentPaths(results.documents).slice(1, 4)).toEqual(['Finance/Note 00.docx', 'Finance/Note 01.docx', 'Finance/Note 02.docx']);
});

test('a 0-star document found first lands where the displacement table says', () => {
  // 0.5 / 61 ranks as if found (60 + 1) / 0.5 - 60 = 62nd; the tie at 1 / 122 breaks on the key.
  const index = indexWithOneLeaderAndSixtyNineTies(0);
  expect(multiplierOf(0), 'the fixture is written against this number').toBe(0.5);
  const results = search(index, 'begroting', { top: 70 });
  expect(documentPaths(results.documents).indexOf('Vendor decks/Deck.pptx') + 1).toBe(62);
  expect(results.documentMatchCount, 'and the count of matching documents did not move at all').toBe(70);
});

test('the document limit is applied after the reorder, never before it', () => {
  const index = indexOver([
    ...Array.from({ length: 12 }, (_unusedSlot, position) => ({
      doc:         `Vendor decks/Deck ${String(position).padStart(2, '0')}.pptx`,
      text:        'begroting begroting begroting',
      reliability: 0,
    })),
    { doc: 'Finance/Trusted note.docx', text: 'begroting' },
  ]);
  const results = search(index, 'begroting', { top: 12 });
  expect(results.documents.length).toBe(12);
  expect(documentPaths(results.documents)[0], 'the trusted document rose from 13th into first place').toBe('Finance/Trusted note.docx');
});

/** Unweighted the deck wins on agreement (1/62 + 1/61 over 1/61); at 0 stars its halved sum loses. */
function indexWhereAgreementAndRatingDisagree(deckReliability: number): Bm25Index {
  return indexOver([
    { doc: 'Vendor decks/Deck.pptx', text: 'begroting planning', reliability: deckReliability },
    { doc: 'Finance/Note.docx', text: 'begroting' },
  ]);
}

test('a rating moves a hit under one query exactly as it moves it under several', () => {
  const oneQueryIndex = indexOver([
    { doc: 'Vendor decks/Deck.pptx', text: 'begroting begroting begroting', reliability: 0 },
    { doc: 'Finance/Note.docx', text: 'begroting planning' },
  ]);
  expect(documentPaths(search(oneQueryIndex, 'begroting').documents), 'the rated document is no longer first')
    .toEqual(['Finance/Note.docx', 'Vendor decks/Deck.pptx']);
  expect(documentPaths(searchMany(oneQueryIndex, ['begroting']).documents), 'one query is `search`, reorder included')
    .toEqual(['Finance/Note.docx', 'Vendor decks/Deck.pptx']);

  expect(documentPaths(searchMany(indexWhereAgreementAndRatingDisagree(1), ['begroting', 'planning']).documents), 'unrated, agreement wins')
    .toEqual(['Vendor decks/Deck.pptx', 'Finance/Note.docx']);
  expect(documentPaths(searchMany(indexWhereAgreementAndRatingDisagree(0), ['begroting', 'planning']).documents), 'at 0 stars the halved sum loses it')
    .toEqual(['Finance/Note.docx', 'Vendor decks/Deck.pptx']);
});

test('a caller may rank unweighted, and then a rating moves nothing', () => {
  const oneQueryIndex = indexOver([
    { doc: 'Vendor decks/Deck.pptx', text: 'begroting begroting begroting', reliability: 0 },
    { doc: 'Finance/Note.docx', text: 'begroting planning' },
  ]);
  expect(documentPaths(search(oneQueryIndex, 'begroting', { reliabilityWeighting: false }).documents))
    .toEqual(['Vendor decks/Deck.pptx', 'Finance/Note.docx']);
  expect(documentPaths(searchMany(indexWhereAgreementAndRatingDisagree(0), ['begroting', 'planning'], { reliabilityWeighting: false }).documents))
    .toEqual(['Vendor decks/Deck.pptx', 'Finance/Note.docx']);
  // The flag changes the ranking, not what a hit reports.
  expect(search(oneQueryIndex, 'begroting', { reliabilityWeighting: false }).documents.map((hit) => hit.reliability)).toEqual([0, 1]);
});
