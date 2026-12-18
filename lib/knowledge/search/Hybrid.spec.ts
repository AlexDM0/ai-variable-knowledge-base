import { createHash }                                from 'crypto';
import { expect, test }                              from 'bun:test';
import { tokenize }                                  from '../../content/language/Tokenize';
import type { CardStatusValue }                      from '../card/CardSchema';
import { searchMany, type Bm25Index, type FusedHit } from './Bm25';
import type { DenseNeighbour }                       from './DenseIndexFile';
import {
  hybridSearch,
  type DensePort,
  type HybridFallback,
  type HybridSearchResults
} from './Hybrid';

interface FixtureChunk {
  doc:           string;
  anchor?:       string;
  reliability?:  number;
  status?:       CardStatusValue;
  confidential?: true;
  image?:        string;
  text:          string;
}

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
      weight:      1,
      reliability: chunk.reliability ?? 1,
      tokenCount:  tokens.length,
      termFrequencies,
      snippet:     chunk.text,
      ...(chunk.status ? { status: chunk.status } : {}),
      ...(chunk.confidential ? { confidential: chunk.confidential } : {}),
      ...(chunk.image ? { image: chunk.image } : {}),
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
    builtAt:                        '2026-09-09T00:00:00.000Z',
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

const neighbourOf = (doc: string, anchor = 'page 1', ordinal = 0): DenseNeighbour => ({ doc, anchor, ordinal });

interface RecordedNeighbourCall {
  query:    string;
  depth:    number;
  category: string | undefined;
}

/** A fake port: each vector carries the position of the phrasing it embeds, so `neighbours` knows which ranking to return. */
function fakeDensePort(rankingFor: (query: string) => DenseNeighbour[]): {
  port:            DensePort;
  queriesEmbedded: string[];
  embedCalls:      string[][];
  neighbourCalls:  RecordedNeighbourCall[];
} {
  const queriesEmbedded: string[] = [];
  const embedCalls: string[][] = [];
  const neighbourCalls: RecordedNeighbourCall[] = [];
  const port: DensePort = {
    model:        'qwen3-embedding-0.6b',
    embedQueries: (texts: string[]) => {
      embedCalls.push([...texts]);
      return Promise.resolve(
        texts.map((text) => {
          const position = queriesEmbedded.length;
          queriesEmbedded.push(text);
          return Float32Array.from([position]);
        }),
      );
    },
    neighbours: (vector: Float32Array, depth: number, category?: string): DenseNeighbour[] => {
      const query = queriesEmbedded[vector[0] ?? 0] ?? '';
      neighbourCalls.push({ query, depth, category });
      return rankingFor(query).slice(0, depth);
    },
  };
  return {
    port, queriesEmbedded, embedCalls, neighbourCalls
  };
}

/**
 * BM25 ranks Budget first and never finds Journey; dense ranks Both first, then Journey. Both is the
 * agreement the fusion should reward.
 */
const HYBRID_INDEX = indexOver([
  { doc: 'Finance/Budget.docx', text: 'begroting begroting begroting' },
  { doc: 'Finance/Journey.docx', text: 'klantreis customer journey' },
  { doc: 'Finance/Both.docx', text: 'begroting notitie' },
]);

const DENSE_RANKING_FOR_BEGROTING = [neighbourOf('Finance/Both.docx'), neighbourOf('Finance/Journey.docx')];

const documentPaths = (hits: { doc: string }[]) => hits.map((hit) => hit.doc);

async function hybridOver(
  index: Bm25Index,
  queries: string[],
  rankingFor: (query: string) => DenseNeighbour[],
  options: { top?: number; category?: string } = {},
): Promise<{
    results:         HybridSearchResults;
    queriesEmbedded: string[];
    embedCalls:      string[][];
    neighbourCalls:  RecordedNeighbourCall[];
  }> {
  const {
    port, queriesEmbedded, embedCalls, neighbourCalls 
  } = fakeDensePort(rankingFor);
  const results = await hybridSearch(index, queries, { ...options, hybrid: true, dense: port });
  return {
    results, queriesEmbedded, embedCalls, neighbourCalls
  };
}

test('without a dense side the answer is `searchMany` with the ranker and language fields added', async () => {
  const options = { top: 5 };
  const lexical = searchMany(HYBRID_INDEX, ['begroting', 'planning'], options);
  const hybrid = await hybridSearch(HYBRID_INDEX, ['begroting', 'planning'], { ...options, hybrid: false });

  expect(hybrid.documents.map(({ matchedRankers: unusedRankers, matchedLanguages: unusedLanguages, ...hit }) => hit)).toEqual(lexical.documents);
  expect(hybrid.languagesPerQuery).toEqual({ begroting: [], planning: [] });
  expect(hybrid.documents.every((hit) => hit.matchedLanguages.length === 0)).toBe(true);
  expect(hybrid.queries).toEqual(lexical.queries);
  expect(hybrid.documentMatchCount).toBe(lexical.documentMatchCount);
  expect(hybrid.expansionsPerQuery).toEqual(lexical.expansionsPerQuery);
  expect(hybrid.documents.every((hit) => hit.matchedRankers.length === 1 && hit.matchedRankers[0] === 'bm25')).toBe(true);
  expect(hybrid.ranking).toBe('lexical');
  expect(hybrid.denseModel).toBeNull();
  expect(hybrid.denseOnlyDocumentCount).toBe(0);
});

test('asking for hybrid with no port is the same lexical answer, and says which it is', async () => {
  const lexical = searchMany(HYBRID_INDEX, ['begroting']);
  const asked = await hybridSearch(HYBRID_INDEX, ['begroting'], { hybrid: true, dense: null, fallback: 'store-missing' });
  expect(asked.documents.map(({ matchedRankers: unusedRankers, matchedLanguages: unusedLanguages, ...hit }) => hit)).toEqual(lexical.documents);
  expect(asked.documents.every((hit) => typeof hit.score === 'number')).toBe(true);
  expect(asked.ranking).toBe('lexical');
  expect(asked.fallback).toBe('store-missing');
});

test('every fallback reason answers lexically, names itself, and claims no model', async () => {
  const reasons: HybridFallback[] = [
    'none', 'disabled', 'store-missing', 'store-stale', 'tool-missing', 'model-missing', 'embedding-failed',
  ];
  for (const reason of reasons) {
    const answered = await hybridSearch(HYBRID_INDEX, ['begroting'], { hybrid: true, dense: null, fallback: reason });
    expect(answered.ranking, `${reason} still answers`).toBe('lexical');
    expect(answered.fallback).toBe(reason);
    expect(answered.denseModel).toBeNull();
    expect(answered.denseOnlyDocumentCount).toBe(0);
    expect(answered.documents.length, `${reason} answers with the corpus, not with an empty list`).toBeGreaterThan(0);
  }
});

test('an embedding that fails mid-query becomes a named fallback, not a failed search', async () => {
  const refusingPort: DensePort = {
    model:        'qwen3-embedding-0.6b',
    embedQueries: () => Promise.reject(new Error('the embedding server went away')),
    neighbours:   () => [],
  };
  const answered = await hybridSearch(HYBRID_INDEX, ['begroting'], { hybrid: true, dense: refusingPort });
  expect(answered.ranking).toBe('lexical');
  expect(answered.fallback).toBe('embedding-failed');
  expect(documentPaths(answered.documents)).toEqual(documentPaths(searchMany(HYBRID_INDEX, ['begroting']).documents));
});

test('a hit both rankers found outranks one that is first under either alone', async () => {
  const { results } = await hybridOver(HYBRID_INDEX, ['begroting'], () => DENSE_RANKING_FOR_BEGROTING);
  expect(documentPaths(searchMany(HYBRID_INDEX, ['begroting']).documents)[0]).toBe('Finance/Budget.docx');
  expect(documentPaths(results.documents)[0]).toBe('Finance/Both.docx');
  expect(results.ranking).toBe('hybrid');
  expect(results.denseModel).toBe('qwen3-embedding-0.6b');
  expect(results.documents[0]?.matchedRankers).toEqual(['bm25', 'dense']);
  expect(results.documents[0]?.matchedQueries).toEqual(['begroting']);
});

test('a dense-only hit is a full hit with no score, marked as found by meaning alone', async () => {
  const { results } = await hybridOver(HYBRID_INDEX, ['begroting'], () => DENSE_RANKING_FOR_BEGROTING);
  const denseOnly = results.documents.find((hit) => hit.doc === 'Finance/Journey.docx');
  expect(searchMany(HYBRID_INDEX, ['begroting']).documents.some((hit) => hit.doc === 'Finance/Journey.docx')).toBe(false);
  expect(denseOnly?.matchedRankers).toEqual(['dense']);
  expect(denseOnly?.anchor).toBe('page 1');
  expect(denseOnly?.ordinal).toBe(0);
  expect(denseOnly?.category).toBe('finance');
  expect(denseOnly?.language).toBe('nl');
  expect(denseOnly?.snippet).toBe('klantreis customer journey');
  expect(results.denseOnlyDocumentCount, 'and the result says how many such documents it is showing').toBe(1);
});

/** Every per-chunk stamp set, so a hit that drops one has something visible to drop. */
const PITCH = 'Vendor decks/Pitch.pptx';
const CARD_ONLY_PROSE = 'een samenvatting die niemand leest';
const FULLY_STAMPED_INDEX = indexOver([
  { doc: 'Finance/Budget.docx', text: 'begroting begroting begroting' },
  {
    doc:          PITCH,
    anchor:       'slide 3',
    text:         'doorlooptijd per regio staafdiagram',
    image:        'slide-3-throughput',
    reliability:  0.4,
    status:       'archived',
    confidential: true,
  },
  {
    doc: PITCH, anchor: 'card', text: CARD_ONLY_PROSE, reliability: 0.4, status: 'archived', confidential: true
  },
]);

function hitWithoutRanking(hit: FusedHit): Omit<FusedHit, 'score' | 'rank' | 'matchedQueries'> {
  const {
    score: unusedScore, rank: unusedRank, matchedQueries: unusedQueries, ...rest 
  } = hit;
  return rest;
}

test('a dense-only hit is built from its chunk exactly as a lexical hit is — picture, rating and card facts included', async () => {
  // The picture chunk shares no token with the query, so here only the dense side can find it.
  const { results } = await hybridOver(FULLY_STAMPED_INDEX, ['begroting'], () => [neighbourOf(PITCH, 'slide 3')]);
  const denseOnly = results.documents.find((hit) => hit.anchor === 'slide 3');
  expect(denseOnly?.matchedRankers, 'found by meaning alone').toEqual(['dense']);
  const lexical = searchMany(FULLY_STAMPED_INDEX, ['doorlooptijd']).documents.find((hit) => hit.anchor === 'slide 3');
  expect(lexical, 'and found by its words').toBeDefined();

  // Named rather than only compared: two hits that both dropped a field would still compare equal.
  expect(denseOnly?.image).toBe('slide-3-throughput');
  expect(denseOnly?.reliability).toBe(0.4);
  expect(denseOnly?.status).toBe('archived');
  expect(denseOnly?.confidential).toBe(true);
  expect(Object.hasOwn(denseOnly!, 'card'), 'and no hit names the card file').toBe(false);
  const { matchedRankers: unusedRankers, matchedLanguages: unusedLanguages, ...denseOnlyAsFused } = denseOnly!;
  expect(hitWithoutRanking(denseOnlyAsFused), 'one construction for both rankers').toEqual(hitWithoutRanking(lexical!));
});

test('a card chunk reached by meaning alone names its document and quotes none of the card', async () => {
  const { results } = await hybridOver(FULLY_STAMPED_INDEX, ['begroting'], () => [neighbourOf(PITCH, 'card')]);
  const cardHit = results.documents.find((hit) => hit.anchor === 'card');
  expect(cardHit?.matchedRankers, 'the dense side is the only one that found it').toEqual(['dense']);
  expect(cardHit?.snippet, 'the key is kept, and empty').toBe('');
  expect(JSON.stringify(results), 'no card prose anywhere in the answer').not.toContain(CARD_ONLY_PROSE);
  const lexicalCardHit = searchMany(FULLY_STAMPED_INDEX, ['samenvatting']).documents[0];
  expect(lexicalCardHit?.anchor).toBe('card');
  expect(lexicalCardHit?.snippet).toBe('');
});

test('no hit of a hybrid ranking carries a score at all', async () => {
  const { results } = await hybridOver(HYBRID_INDEX, ['begroting'], () => DENSE_RANKING_FOR_BEGROTING);
  expect(results.documents.every((hit) => !Object.hasOwn(hit, 'score')), 'the key is not there, so JSON omits it').toBe(true);
  expect(results.documents.map((hit) => hit.rank)).toEqual(results.documents.map((_unusedHit, position) => position + 1));
});

test('two hits the fusion scores equally are ordered by their key, ascending', async () => {
  // Both score exactly 1/61, so only the `doc#anchor#ordinal` key may separate them.
  const index = indexOver([
    { doc: 'Finance/Zulu.docx', text: 'begroting begroting begroting' },
    { doc: 'Finance/Alpha.docx', text: 'klantreis' },
  ]);
  const { results } = await hybridOver(index, ['begroting'], () => [neighbourOf('Finance/Alpha.docx')]);
  expect(documentPaths(results.documents)).toEqual(['Finance/Alpha.docx', 'Finance/Zulu.docx']);
});

test('both rankers reach the same depth, and the dense list is never cut to the lexical one', async () => {
  const index = indexOver([
    { doc: 'Finance/Lexical.docx', text: 'begroting' },
    ...['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((name) => ({ doc: `Finance/${name}.docx`, text: 'klantreis customer journey' })),
  ]);
  const denseRanking = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((name) => neighbourOf(`Finance/${name}.docx`));
  const { results, neighbourCalls } = await hybridOver(index, ['begroting'], () => denseRanking, { top: 10 });

  expect(searchMany(index, ['begroting'], { top: 10 }).documents.length, 'the lexical answer really is one document').toBe(1);
  expect(results.documents.length, 'and the fused answer is all six').toBe(6);
  expect(results.denseOnlyDocumentCount).toBe(5);
  // `max(top, 50)` per list, two lists per phrasing.
  expect(neighbourCalls.map((call) => call.depth)).toEqual([100]);
});

test('the cap of three chunks per document is applied after the fusion, not before it', async () => {
  const anchors = ['page 1', 'page 2', 'page 3', 'page 4', 'page 5'];
  const index = indexOver([
    ...anchors.map((anchor) => ({ doc: 'Finance/Rich.docx', anchor, text: `klantreis ${anchor}` })),
    { doc: 'Finance/Other.docx', text: 'begroting' },
  ]);
  const { results } = await hybridOver(index, ['begroting'], () => anchors.map((anchor) => neighbourOf('Finance/Rich.docx', anchor)));
  expect(results.documents.filter((hit) => hit.doc === 'Finance/Rich.docx').length).toBe(3);
  expect(documentPaths(results.documents)).toContain('Finance/Other.docx');
});

test('every `--also` phrasing is embedded and turned into its own dense list', async () => {
  const { results, queriesEmbedded, neighbourCalls } = await hybridOver(
    HYBRID_INDEX,
    ['begroting', 'klantreis'],
    (query) => (query === 'begroting' ? DENSE_RANKING_FOR_BEGROTING : [neighbourOf('Finance/Journey.docx')]),
  );
  expect(queriesEmbedded, 'every phrasing embedded, in input order').toEqual(['begroting', 'klantreis']);
  expect(neighbourCalls.map((call) => call.query)).toEqual(['begroting', 'klantreis']);
  expect(neighbourCalls.map((call) => call.depth)).toEqual([200, 200]);
  const journey = results.documents.find((hit) => hit.doc === 'Finance/Journey.docx');
  expect(journey?.matchedQueries, 'and a hit ranking under both phrasings says so').toEqual(['begroting', 'klantreis']);
});

test('every phrasing is embedded in one call, not one call each', async () => {
  const { results, embedCalls, neighbourCalls } = await hybridOver(
    HYBRID_INDEX,
    ['begroting', 'klantreis', 'notitie'],
    () => DENSE_RANKING_FOR_BEGROTING,
  );
  expect(embedCalls.length, 'one call').toBe(1);
  expect(embedCalls[0], 'carrying every phrasing, in input order').toEqual(['begroting', 'klantreis', 'notitie']);
  // A vector handed to the wrong phrasing would still pass a call count.
  expect(neighbourCalls.map((call) => call.query)).toEqual(['begroting', 'klantreis', 'notitie']);
  expect(results.ranking).toBe('hybrid');
});

test('a batch that fails takes the whole answer lexical, and no dense list survives it', async () => {
  const refusingPort: DensePort = {
    model:        'qwen3-embedding-0.6b',
    embedQueries: () => Promise.reject(new Error('the embedding server went away')),
    neighbours:   () => [neighbourOf('Finance/Journey.docx')],
  };
  const answered = await hybridSearch(HYBRID_INDEX, ['begroting', 'klantreis'], { hybrid: true, dense: refusingPort });
  expect(answered.ranking).toBe('lexical');
  expect(answered.fallback).toBe('embedding-failed');
  expect(answered.documents.every((hit) => hit.matchedRankers.length === 1 && hit.matchedRankers[0] === 'bm25')).toBe(true);
  expect(documentPaths(answered.documents)).toEqual(documentPaths(searchMany(HYBRID_INDEX, ['begroting', 'klantreis']).documents));
});

test('one phrasing asked twice is one query and one dense list', async () => {
  const { queriesEmbedded } = await hybridOver(HYBRID_INDEX, ['begroting', '  begroting  '], () => DENSE_RANKING_FOR_BEGROTING);
  expect(queriesEmbedded).toEqual(['begroting']);
});

test('the category filter reaches the dense scan rather than being applied to its result', async () => {
  const { neighbourCalls } = await hybridOver(HYBRID_INDEX, ['begroting'], () => DENSE_RANKING_FOR_BEGROTING, { category: 'finance' });
  expect(neighbourCalls.map((call) => call.category)).toEqual(['finance']);
});

test('the match count is the union over every list of both rankers', async () => {
  const { results } = await hybridOver(HYBRID_INDEX, ['begroting'], () => DENSE_RANKING_FOR_BEGROTING, { top: 1 });
  expect(results.documents.length, 'the limit still applies to what comes back').toBe(1);
  expect(results.documentMatchCount).toBe(3);
});

test('no queries at all is an empty answer, not a crash', async () => {
  const { results, queriesEmbedded } = await hybridOver(HYBRID_INDEX, [], () => DENSE_RANKING_FOR_BEGROTING);
  expect(results.documents).toEqual([]);
  expect(results.queries).toEqual([]);
  expect(results.documentMatchCount).toBe(0);
  expect(queriesEmbedded, 'and nothing is embedded for a question nobody asked').toEqual([]);
});

test('a caller may hand the dense side a different text for the same query', async () => {
  const sectionText = 'de hele alinea zoals de schrijver hem opschreef';
  const { port, queriesEmbedded, neighbourCalls } = fakeDensePort((query) =>
    (query === sectionText ? DENSE_RANKING_FOR_BEGROTING : []));
  const results = await hybridSearch(HYBRID_INDEX, ['begroting'], { hybrid: true, dense: port, denseQueryTextOverride: [sectionText], });
  expect(queriesEmbedded, 'the dense side embeds the override').toEqual([sectionText]);
  expect(neighbourCalls.map((call) => call.query)).toEqual([sectionText]);
  expect(results.queries).toEqual(['begroting']);
  expect(documentPaths(results.documents)[0], 'and the fusion is of that BM25 list with this dense one').toBe('Finance/Both.docx');
});

test('a query with no override embeds itself, as every search does', async () => {
  const { queriesEmbedded } = await hybridOver(HYBRID_INDEX, ['begroting'], () => DENSE_RANKING_FOR_BEGROTING);
  expect(queriesEmbedded).toEqual(['begroting']);
  const { port, queriesEmbedded: embeddedWithPartialOverride } = fakeDensePort(() => DENSE_RANKING_FOR_BEGROTING);
  await hybridSearch(HYBRID_INDEX, ['begroting', 'klantreis'], { hybrid: true, dense: port, denseQueryTextOverride: ['een hele alinea'], });
  expect(embeddedWithPartialOverride).toEqual(['een hele alinea', 'klantreis']);
});

test('one lexical query given two dense texts ranks by both dense lists and by its BM25 list once', async () => {
  // Only the second text reaches the journey document.
  const { port, embedCalls, neighbourCalls } = fakeDensePort((query) => (query === 'the second paragraph' ? [neighbourOf('Finance/Journey.docx')] : []));
  const sectionTexts = ['the first paragraph', 'the second paragraph'];
  const results = await hybridSearch(HYBRID_INDEX, ['begroting', 'begroting'], { hybrid: true, dense: port, denseQueryTextOverride: sectionTexts });
  expect(results.queries, 'still one query').toEqual(['begroting']);
  expect(embedCalls, 'both texts, in one call').toEqual([['the first paragraph', 'the second paragraph']]);
  expect(neighbourCalls.map((call) => call.query)).toEqual(['the first paragraph', 'the second paragraph']);
  // Were the BM25 list fused twice, Both would score 2/62 and pass Journey's 1/61.
  expect(documentPaths(results.documents)).toEqual(['Finance/Budget.docx', 'Finance/Journey.docx', 'Finance/Both.docx']);
  const journey = results.documents.find((hit) => hit.doc === 'Finance/Journey.docx');
  expect(journey?.matchedRankers).toEqual(['dense']);
  expect(journey?.matchedQueries).toEqual(['begroting']);

  const { port: samePort, embedCalls: sameEmbedCalls } = fakeDensePort(() => []);
  await hybridSearch(HYBRID_INDEX, ['begroting', 'begroting'], { hybrid: true, dense: samePort, denseQueryTextOverride: ['one paragraph', 'one paragraph'] });
  expect(sameEmbedCalls).toEqual([['one paragraph']]);
});

const hybridIndexWithBothRated = (reliability: number): Bm25Index => indexOver([
  { doc: 'Finance/Budget.docx', text: 'begroting begroting begroting' },
  { doc: 'Finance/Journey.docx', text: 'klantreis customer journey' },
  { doc: 'Finance/Both.docx', text: 'begroting notitie', reliability },
]);

test('a rating moves a fused hit, and the dense list it came from is untouched', async () => {
  // Rated 0, Both's 1/62 + 1/61 is halved to 0.016261, just below Budget's 1/61 (0.016393).
  const { results: unrated } = await hybridOver(hybridIndexWithBothRated(1), ['begroting'], () => DENSE_RANKING_FOR_BEGROTING);
  expect(documentPaths(unrated.documents)[0], 'unrated, agreement wins').toBe('Finance/Both.docx');

  const { results: rated, neighbourCalls } = await hybridOver(hybridIndexWithBothRated(0), ['begroting'], () => DENSE_RANKING_FOR_BEGROTING);
  expect(documentPaths(rated.documents)[0], 'rated 0, the unrated document BM25 found first takes it').toBe('Finance/Budget.docx');
  expect(neighbourCalls.map((call) => call.depth)).toEqual([100]);
  expect(rated.documents.every((hit) => typeof hit.reliability === 'number'), 'and every hit carries its rating').toBe(true);
  expect(rated.documents.find((hit) => hit.doc === 'Finance/Both.docx')?.reliability).toBe(0);
});

test('a rating demotes a dense-only hit exactly as it demotes a lexical one', async () => {
  // Both score 1/61 and the key puts Alpha first; only the rating can separate them on merit.
  const chunksOf = (alphaReliability: number) => [
    { doc: 'Finance/Zulu.docx', text: 'begroting begroting begroting' },
    { doc: 'Finance/Alpha.docx', text: 'klantreis', reliability: alphaReliability },
  ];
  const { results: unrated } = await hybridOver(indexOver(chunksOf(1)), ['begroting'], () => [neighbourOf('Finance/Alpha.docx')]);
  expect(documentPaths(unrated.documents)).toEqual(['Finance/Alpha.docx', 'Finance/Zulu.docx']);
  const { results: rated } = await hybridOver(indexOver(chunksOf(0)), ['begroting'], () => [neighbourOf('Finance/Alpha.docx')]);
  expect(documentPaths(rated.documents)).toEqual(['Finance/Zulu.docx', 'Finance/Alpha.docx']);
  expect(rated.documents.find((hit) => hit.doc === 'Finance/Alpha.docx')?.matchedRankers, 'still a dense-only hit').toEqual(['dense']);
});

test('`reliabilityWeighting: false` restores the unweighted order, fused and lexical alike', async () => {
  const ratedIndex = hybridIndexWithBothRated(0);
  const { port } = fakeDensePort(() => DENSE_RANKING_FOR_BEGROTING);
  const unweighted = await hybridSearch(ratedIndex, ['begroting'], { hybrid: true, dense: port, reliabilityWeighting: false });
  expect(unweighted.ranking).toBe('hybrid');
  expect(documentPaths(unweighted.documents)[0], 'the rating moved nothing').toBe('Finance/Both.docx');

  // Here the rated document is BM25's first answer, so the flag really changes the order.
  const lexicalIndex = indexOver([
    { doc: 'Vendor decks/Deck.pptx', text: 'begroting begroting begroting', reliability: 0 },
    { doc: 'Finance/Note.docx', text: 'begroting notitie' },
  ]);
  const lexical = await hybridSearch(lexicalIndex, ['begroting'], {
    hybrid: true, dense: null, fallback: 'store-missing', reliabilityWeighting: false
  });
  expect(lexical.ranking).toBe('lexical');
  expect(documentPaths(lexical.documents), 'the unweighted order').toEqual(['Vendor decks/Deck.pptx', 'Finance/Note.docx']);
  expect(lexical.documents.map(({ matchedRankers: unusedRankers, matchedLanguages: unusedLanguages, ...hit }) => hit), 'and it is `searchMany` under the same flag')
    .toEqual(searchMany(lexicalIndex, ['begroting'], { reliabilityWeighting: false }).documents);
  expect(documentPaths(await hybridSearch(lexicalIndex, ['begroting'], { hybrid: true, dense: null }).then((weighted) => weighted.documents)),
    'which is not what the same call ranks without the flag')
    .toEqual(['Finance/Note.docx', 'Vendor decks/Deck.pptx']);
});

const DUTCH_ONLY_DOCUMENT = 'Dutch/Only.docx';
const ENGLISH_THEN_DUTCH = ['customer satisfaction', 'klanttevredenheid'];

/** Shortest first, so BM25 ranks the shared documents 01 to 12 under both phrasings. */
const sharedDocumentChunks = Array.from({ length: 12 }, (_unusedEntry, documentNumber) => ({
  doc:  `Shared/Both ${String(documentNumber + 1).padStart(2, '0')}.docx`,
  text: `customer satisfaction klanttevredenheid survey ${'notes '.repeat(documentNumber)}`,
}));
const bothLanguagesIndexWithDutchRated = (reliability: number): Bm25Index => indexOver([
  ...sharedDocumentChunks,
  { doc: DUTCH_ONLY_DOCUMENT, text: 'klanttevredenheid klanttevredenheid klanttevredenheid', reliability },
]);
const BOTH_LANGUAGES_INDEX = bothLanguagesIndexWithDutchRated(1);

test('a document only the Dutch phrasing reaches, ranked first by it, survives twelve documents both reach', () => {
  // Untagged, the Dutch document is thirteenth (1/61 against 1/72 + 1/73), so the limit cuts it.
  expect(documentPaths(searchMany(BOTH_LANGUAGES_INDEX, ['klanttevredenheid']).documents)[0]).toBe(DUTCH_ONLY_DOCUMENT);
  const untagged = searchMany(BOTH_LANGUAGES_INDEX, ENGLISH_THEN_DUTCH);
  expect(untagged.documents).toHaveLength(12);
  expect(documentPaths(untagged.documents), 'untagged, the fusion cuts it').not.toContain(DUTCH_ONLY_DOCUMENT);

  const tagged = searchMany(BOTH_LANGUAGES_INDEX, ENGLISH_THEN_DUTCH, { queryLanguages: ['en', 'nl'] });
  expect(documentPaths(tagged.documents), 'tagged, Dutch keeps its best').toContain(DUTCH_ONLY_DOCUMENT);
  expect(tagged.documents, 'kept inside the same limit, not added past it').toHaveLength(12);
  expect(tagged.documents.at(-1)?.doc).toBe(DUTCH_ONLY_DOCUMENT);
  expect(tagged.documents.map((hit) => hit.rank)).toEqual(tagged.documents.map((_unusedHit, position) => position + 1));
  expect(tagged.documentMatchCount, 'the count of what matched does not move').toBe(untagged.documentMatchCount);
});

test('the reservation holds on the fused path and on the lexical path it falls back to', async () => {
  const lexical = await hybridSearch(BOTH_LANGUAGES_INDEX, ENGLISH_THEN_DUTCH, { hybrid: false, queryLanguages: ['en', 'nl'] });
  expect(documentPaths(lexical.documents)).toContain(DUTCH_ONLY_DOCUMENT);
  expect(lexical.documents.find((hit) => hit.doc === DUTCH_ONLY_DOCUMENT)?.matchedLanguages, 'found in Dutch alone').toEqual(['nl']);
  expect(lexical.documents.find((hit) => hit.doc === 'Shared/Both 01.docx')?.matchedLanguages, 'found in both').toEqual(['en', 'nl']);

  // Dense agrees on the shared documents and ranks the Dutch document first under the Dutch phrasing.
  const sharedNeighbours = sharedDocumentChunks.map((chunk) => neighbourOf(chunk.doc));
  const denseRankingFor = (query: string) => (query === 'klanttevredenheid' ? [neighbourOf(DUTCH_ONLY_DOCUMENT), ...sharedNeighbours] : sharedNeighbours);
  const { results: untagged } = await hybridOver(BOTH_LANGUAGES_INDEX, ENGLISH_THEN_DUTCH, denseRankingFor);
  expect(untagged.ranking).toBe('hybrid');
  expect(documentPaths(untagged.documents), 'untagged, the fusion cuts it here too').not.toContain(DUTCH_ONLY_DOCUMENT);
  const tagged = await hybridSearch(BOTH_LANGUAGES_INDEX, ENGLISH_THEN_DUTCH, { hybrid: true, dense: fakeDensePort(denseRankingFor).port, queryLanguages: ['en', 'nl'] });
  expect(tagged.ranking).toBe('hybrid');
  expect(documentPaths(tagged.documents)).toContain(DUTCH_ONLY_DOCUMENT);
  expect(tagged.documents).toHaveLength(12);
  expect(tagged.languagesPerQuery).toEqual({ 'customer satisfaction': ['en'], klanttevredenheid: ['nl'] });
});

test('the reservation reads each language\'s ranking after the rating has acted on it', () => {
  // Rated 0, the Dutch document falls out of Dutch's best three, so nothing reserves it.
  const ratedIndex = bothLanguagesIndexWithDutchRated(0);
  expect(documentPaths(searchMany(ratedIndex, ENGLISH_THEN_DUTCH, { queryLanguages: ['en', 'nl'] }).documents)).not.toContain(DUTCH_ONLY_DOCUMENT);
  expect(documentPaths(searchMany(ratedIndex, ENGLISH_THEN_DUTCH, { queryLanguages: ['en', 'nl'], reliabilityWeighting: false }).documents))
    .toContain(DUTCH_ONLY_DOCUMENT);
});

test('a limit too small for every reservation keeps each language\'s best before either language\'s second', () => {
  const answer = searchMany(BOTH_LANGUAGES_INDEX, ENGLISH_THEN_DUTCH, { top: 2, queryLanguages: ['en', 'nl'] });
  expect(documentPaths(answer.documents)).toEqual(['Shared/Both 01.docx', DUTCH_ONLY_DOCUMENT]);
});

// Each language's list is [its best, the shared document, its second, its third], so the fusion ranks
// the shared document first and the reservation must not evict it.
const FUSED_FIRST_DOCUMENT = 'Probe/Fused first.docx';
const ENGLISH_BEST_DOCUMENT = 'Probe/English best.docx';
const DUTCH_BEST_DOCUMENT = 'Probe/Nederlands best.docx';
const ENGLISH_AND_DUTCH_PROBE = ['alpha', 'beta'];

const FUSED_FIRST_INDEX = indexOver([
  { doc: ENGLISH_BEST_DOCUMENT, text: 'alpha' },
  { doc: FUSED_FIRST_DOCUMENT, text: 'alpha beta' },
  { doc: 'Probe/English second.docx', text: 'alpha filler filler' },
  { doc: 'Probe/English third.docx', text: 'alpha filler filler filler' },
  { doc: DUTCH_BEST_DOCUMENT, text: 'beta' },
  { doc: 'Probe/Nederlands second.docx', text: 'beta filler filler' },
  { doc: 'Probe/Nederlands third.docx', text: 'beta filler filler filler' },
]);

const fusedFirstDenseRankingFor = (query: string): DenseNeighbour[] => (query === 'alpha'
  ? [ENGLISH_BEST_DOCUMENT, FUSED_FIRST_DOCUMENT, 'Probe/English second.docx', 'Probe/English third.docx']
  : [DUTCH_BEST_DOCUMENT, FUSED_FIRST_DOCUMENT, 'Probe/Nederlands second.docx', 'Probe/Nederlands third.docx']
).map((doc) => neighbourOf(doc));

test('the reservation never evicts the fused first document at a small --top, on either path', async () => {
  expect(documentPaths(searchMany(FUSED_FIRST_INDEX, ENGLISH_AND_DUTCH_PROBE, { top: 3 }).documents))
    .toEqual([FUSED_FIRST_DOCUMENT, ENGLISH_BEST_DOCUMENT, DUTCH_BEST_DOCUMENT]);

  const expectedPerTop: Record<number, string[]> = {
    1: [FUSED_FIRST_DOCUMENT],
    2: [FUSED_FIRST_DOCUMENT, ENGLISH_BEST_DOCUMENT],
    3: [FUSED_FIRST_DOCUMENT, ENGLISH_BEST_DOCUMENT, DUTCH_BEST_DOCUMENT],
  };
  for (const [top, expectedDocuments] of Object.entries(expectedPerTop).map(([top, documents]) => [Number(top), documents] as const)) {
    const lexical = searchMany(FUSED_FIRST_INDEX, ENGLISH_AND_DUTCH_PROBE, { top, queryLanguages: ['en', 'nl'] });
    expect(documentPaths(lexical.documents), `lexical, --top ${top}`).toEqual(expectedDocuments);
    expect(lexical.documents.map((hit) => hit.rank), `lexical ranks, --top ${top}`).toEqual(expectedDocuments.map((_unusedDocument, position) => position + 1));

    const fused = await hybridSearch(FUSED_FIRST_INDEX, ENGLISH_AND_DUTCH_PROBE, {
      top, hybrid: true, dense: fakeDensePort(fusedFirstDenseRankingFor).port, queryLanguages: ['en', 'nl'],
    });
    expect(fused.ranking).toBe('hybrid');
    expect(documentPaths(fused.documents), `hybrid, --top ${top}`).toEqual(expectedDocuments);
  }
});

test('phrasings all in one language reserve nothing: that language\'s ranking is the fused one', () => {
  // Asking in one language is asking untagged, so nothing may be reserved.
  const deckIndex = indexOver([
    { doc: 'Finance/Deck.pptx', anchor: 'slide 1', text: 'klanttevredenheid onderzoek klanttevredenheid' },
    { doc: 'Finance/Deck.pptx', anchor: 'slide 2', text: 'klanttevredenheid onderzoek klanttevredenheid' },
    { doc: 'Finance/Note.docx', text: 'klanttevredenheid notitie over een onderzoek zonder meer' },
  ]);
  const queries = ['klanttevredenheid', 'onderzoek klanttevredenheid'];
  const untagged = searchMany(deckIndex, queries, { top: 2 });
  expect(documentPaths(untagged.documents), 'the fixture: two slides of one deck').toEqual(['Finance/Deck.pptx', 'Finance/Deck.pptx']);
  expect(searchMany(deckIndex, queries, { top: 2, queryLanguages: ['nl', 'nl'] }).documents).toEqual(untagged.documents);
});

test('one text given in both languages is one query, counted once, carrying both', async () => {
  const answer = await hybridSearch(BOTH_LANGUAGES_INDEX, ['klanttevredenheid', ' klanttevredenheid '], { hybrid: false, queryLanguages: ['nl', 'en'] });
  expect(answer.queries).toEqual(['klanttevredenheid']);
  expect(answer.languagesPerQuery).toEqual({ klanttevredenheid: ['en', 'nl'] });
  expect(answer.documents.every((hit) => JSON.stringify(hit.matchedLanguages) === '["en","nl"]')).toBe(true);
  expect(answer.documents.map(({ matchedRankers: unusedRankers, matchedLanguages: unusedLanguages, ...hit }) => hit))
    .toEqual(searchMany(BOTH_LANGUAGES_INDEX, ['klanttevredenheid']).documents);
  const { port, embedCalls } = fakeDensePort(() => []);
  const fused = await hybridSearch(BOTH_LANGUAGES_INDEX, ['klanttevredenheid', 'klanttevredenheid'], { hybrid: true, dense: port, queryLanguages: ['nl', 'en'] });
  expect(embedCalls).toEqual([['klanttevredenheid']]);
  expect(fused.languagesPerQuery).toEqual({ klanttevredenheid: ['en', 'nl'] });
});

test('a search naming no language ranks exactly as an untagged one and still states the fields', async () => {
  const untagged = await hybridSearch(BOTH_LANGUAGES_INDEX, ENGLISH_THEN_DUTCH, { hybrid: false });
  expect(untagged.languagesPerQuery).toEqual({ 'customer satisfaction': [], klanttevredenheid: [] });
  expect(untagged.documents.every((hit) => hit.matchedLanguages.length === 0)).toBe(true);
  expect((await hybridSearch(BOTH_LANGUAGES_INDEX, ENGLISH_THEN_DUTCH, { hybrid: false, queryLanguages: [null, null] })).documents)
    .toEqual(untagged.documents);
});

test('embeddingOnly ranks by the dense list alone: BM25 is not consulted, and the shape is hybrid\'s', async () => {
  const rankingFor = () => DENSE_RANKING_FOR_BEGROTING;
  const { port, neighbourCalls } = fakeDensePort(rankingFor);
  const denseOnly = await hybridSearch(HYBRID_INDEX, ['begroting'], { hybrid: true, embeddingOnly: true, dense: port });
  const hybrid = await hybridSearch(HYBRID_INDEX, ['begroting'], { hybrid: true, dense: fakeDensePort(rankingFor).port });

  expect(documentPaths(denseOnly.documents)).toEqual(['Finance/Both.docx', 'Finance/Journey.docx']);
  expect(denseOnly.ranking).toBe('dense');
  expect(denseOnly.fallback).toBe('none');
  expect(denseOnly.denseModel).toBe('qwen3-embedding-0.6b');
  expect(denseOnly.documents.every((hit) => hit.matchedRankers.length === 1 && hit.matchedRankers[0] === 'dense')).toBe(true);
  expect(denseOnly.denseOnlyDocumentCount).toBe(2);
  expect(denseOnly.expansionsPerQuery).toEqual({ begroting: [] });
  // `Budget.docx` would score under BM25 and is not counted: BM25 never ran.
  expect(denseOnly.documentMatchCount).toBe(2);
  expect(denseOnly.documents.every((hit) => hit.score === undefined)).toBe(true);
  expect(neighbourCalls.map((call) => call.depth)).toEqual([50]);
  expect(Object.keys(denseOnly)).toEqual(Object.keys(hybrid));
  expect(Object.keys(denseOnly.documents[0]!)).toEqual(Object.keys(hybrid.documents[0]!));
});

test('embeddingOnly with no dense side answers lexically and names the fallback — refusing it is the command\'s job', async () => {
  const lexical = searchMany(HYBRID_INDEX, ['begroting']);
  const asked = await hybridSearch(HYBRID_INDEX, ['begroting'], {
    hybrid: true, embeddingOnly: true, dense: null, fallback: 'store-stale' 
  });
  expect(asked.ranking).toBe('lexical');
  expect(asked.fallback).toBe('store-stale');
  expect(asked.documents.map(({ matchedRankers: unusedRankers, matchedLanguages: unusedLanguages, ...hit }) => hit)).toEqual(lexical.documents);

  const refusingPort: DensePort = {
    model:        'qwen3-embedding-0.6b',
    embedQueries: () => Promise.reject(new Error('the embedding server went away')),
    neighbours:   () => [],
  };
  const failed = await hybridSearch(HYBRID_INDEX, ['begroting'], { hybrid: true, embeddingOnly: true, dense: refusingPort });
  expect(failed.ranking).toBe('lexical');
  expect(failed.fallback).toBe('embedding-failed');

  // Fewer vectors than texts: under embeddingOnly nothing else carries the phrasing.
  const shortPort: DensePort = {
    model:        'qwen3-embedding-0.6b',
    embedQueries: () => Promise.resolve([]),
    neighbours:   () => DENSE_RANKING_FOR_BEGROTING,
  };
  const short = await hybridSearch(HYBRID_INDEX, ['begroting'], { hybrid: true, embeddingOnly: true, dense: shortPort });
  expect(short.ranking).toBe('lexical');
  expect(short.fallback).toBe('embedding-failed');
  const hybridShort = await hybridSearch(HYBRID_INDEX, ['begroting'], { hybrid: true, dense: shortPort });
  expect(hybridShort.ranking, 'hybrid with the same port still ranks, on its BM25 list').toBe('hybrid');
});

test('embeddingOnly with several phrasings fuses one dense list per phrasing, under the same cap', async () => {
  const rankingFor = (query: string): DenseNeighbour[] => (query === 'begroting'
    ? [neighbourOf('Finance/Both.docx'), neighbourOf('Finance/Journey.docx')]
    : [neighbourOf('Finance/Journey.docx'), neighbourOf('Finance/Budget.docx')]);
  const { port, queriesEmbedded, neighbourCalls } = fakeDensePort(rankingFor);
  const results = await hybridSearch(HYBRID_INDEX, ['begroting', 'customer journey'], { hybrid: true, embeddingOnly: true, dense: port });
  expect(queriesEmbedded).toEqual(['begroting', 'customer journey']);
  expect(neighbourCalls.map((call) => call.depth)).toEqual([100, 100]);
  expect(documentPaths(results.documents)[0]).toBe('Finance/Journey.docx');
  expect(new Set(documentPaths(results.documents))).toEqual(new Set(['Finance/Both.docx', 'Finance/Journey.docx', 'Finance/Budget.docx']));
  const journey = results.documents.find((hit) => hit.doc === 'Finance/Journey.docx')!;
  expect(journey.matchedQueries).toEqual(['begroting', 'customer journey']);
  expect(journey.matchedRankers).toEqual(['dense']);
  expect(results.ranking).toBe('dense');
});
