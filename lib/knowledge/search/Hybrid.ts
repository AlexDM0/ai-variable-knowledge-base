/**
 * Dense retrieval as one more ranked list, fused with the BM25 lists by reciprocal rank: a BM25 score
 * and a cosine similarity have no honest conversion, so positions are fused rather than numbers.
 * Without a dense side this delegates to `searchMany` and must stay byte-identical to it.
 * A search never writes: an absent or stale dense store is a reported fallback, never a rebuild.
 */
import {
  embeddingModelById,
  embedderFor,
  embedQueries,
  MissingEmbeddingModelError,
  MissingEmbeddingToolError,
  requireEmbeddingTool,
  requireModelFile,
  type EmbeddingModelId
} from '../../content/Embedding';
import { LANGUAGE_CODES, type LanguageCode } from '../../content/language/Language';
import { CORPUS_CONFIG, categoryOf }         from '../../platform/Paths';
import {
  capChunksPerDocument,
  capChunksPerDocumentKeepingReserved,
  fusionKeyOf,
  hitFromChunk,
  languagesPerQueryOf,
  mergedKeyPointAnchorsOf,
  reliabilityWeightFor,
  reservedDocumentsPerLanguage,
  scoreQuery,
  searchMany,
  DEFAULT_SEARCH_RESULT_LIMIT,
  type Bm25Index,
  type FusedHit,
  type FusedSearchResults,
  type Hit,
  type SearchManyOptions
} from './Bm25';
import {
  denseNeighbours,
  denseStoreStateFor,
  type DenseChunkRef,
  type DenseNeighbour
} from './DenseIndexFile';
import { Bm25Util }       from './util/Bm25Util';
import { RankFusionUtil } from './util/RankFusionUtil';

export type Ranker = 'bm25' | 'dense';

/**
 * Why a run that asked for hybrid answered lexically, or `'none'`. Kept distinct because each has a
 * different remedy; none of them is a failed search.
 */
export type HybridFallback =
  | 'none'
  | 'disabled'
  | 'store-missing'
  | 'store-stale'
  | 'tool-missing'
  | 'model-missing'
  | 'embedding-failed';

/** A fused hit plus which rankers found it. Under hybrid there is never a `score`. */
export type HybridHit = FusedHit & {
  /** Always in the fixed order `bm25`, `dense`. */
  matchedRankers:   Ranker[];
  /** Derived from `matchedQueries`, in `LANGUAGE_CODES` order; empty when no matched phrasing named a language. */
  matchedLanguages: LanguageCode[];
};

export interface HybridSearchResults extends Omit<FusedSearchResults, 'documents'> {
  documents:              HybridHit[];
  /** What actually produced this ranking — read this rather than inferring it from the flags or the query count. */
  ranking:                'lexical' | 'hybrid' | 'dense';
  fallback:               HybridFallback;
  denseModel:             EmbeddingModelId | null;
  /** Counted over the returned documents, not the candidate pool. */
  denseOnlyDocumentCount: number;
  languagesPerQuery:      Record<string, LanguageCode[]>;
}

/** The dense side as a port, so a test can inject neighbours without a model, server or store. */
export interface DensePort {
  model: EmbeddingModelId;
  embedQueries(texts: string[]): Promise<Float32Array[]>;
  /** The `depth` nearest chunks to `vector`, best first, restricted to `category` when given. */
  neighbours(vector: Float32Array, depth: number, category?: string): DenseNeighbour[];
}

export interface HybridSearchOptions extends SearchManyOptions {
  hybrid:                  boolean;
  dense?:                  DensePort | null;
  fallback?:               HybridFallback;
  /**
   * The text the dense side embeds per requested query position (before deduplication); the BM25 side
   * never sees it. A phrasing written twice keeps every distinct dense text its positions carry, each
   * as its own dense list.
   */
  denseQueryTextOverride?: string[];
  /**
   * Rank by the dense lists alone. Without a dense side the answer is still the lexical one with a
   * fallback; refusing it is the caller's decision.
   */
  embeddingOnly?:          boolean;
  // `reliabilityWeighting` and `queryLanguages` are declared on the parent options and must be honoured
  // on both the fused and the lexical path. The dense list itself is never weighted.
}

function matchedLanguagesOf(matchedQueries: readonly string[], languagesPerQuery: ReadonlyMap<string, LanguageCode[]>): LanguageCode[] {
  return LANGUAGE_CODES.filter((code) => matchedQueries.some((query) => languagesPerQuery.get(query)?.includes(code)));
}

function configuredEmbeddingModelId(): string {
  return CORPUS_CONFIG.embedding_model ?? 'none';
}

/**
 * The dense side for this corpus and index, or the reason there is none. The checks are ordered so a
 * reader is never told to fix something upstream of what actually blocks them.
 */
export async function densePortFor(index: Bm25Index): Promise<{ port: DensePort | null; fallback: HybridFallback }> {
  const configuredModelId = configuredEmbeddingModelId();
  if (configuredModelId === 'none' || !configuredModelId) return { port: null, fallback: 'disabled' };
  const model = embeddingModelById(configuredModelId);
  if (!model) return { port: null, fallback: 'disabled' };

  const storeState = await denseStoreStateFor(index);
  if (storeState.state !== 'current') {
    return { port: null, fallback: storeState.state === 'stale' ? 'store-stale' : 'store-missing' };
  }
  const { dense } = storeState;

  try {
    requireEmbeddingTool();
  } catch (error) {
    if (error instanceof MissingEmbeddingToolError) return { port: null, fallback: 'tool-missing' };
    throw error;
  }
  try {
    requireModelFile(model);
  } catch (error) {
    if (error instanceof MissingEmbeddingModelError) return { port: null, fallback: 'model-missing' };
    throw error;
  }

  const embed = embedderFor(model);
  return {
    fallback: 'none',
    port:     {
      model:        model.id,
      embedQueries: (texts: string[]) => embedQueries(embed, model, texts),
      neighbours:   (vector: Float32Array, depth: number, category?: string): DenseNeighbour[] => {
        // Filtered inside the scan, not after it, or the depth would be spent on out-of-scope chunks.
        const wantedCategory = category?.toLowerCase();
        return wantedCategory === undefined
          ? denseNeighbours(dense, vector, depth)
          : denseNeighbours(dense, vector, depth, (ref: DenseChunkRef) => categoryOf(ref.doc) === wantedCategory);
      },
    },
  };
}

interface RankedList {
  query:  string;
  ranker: Ranker;
  hits:   Hit[];
}

/** The score is a placeholder the fusion overwrites; no similarity ever reaches a caller. */
function hitFromDenseNeighbourChunk(chunk: Bm25Index['chunks'][number], defaultLanguage: string): Hit {
  return hitFromChunk(chunk, defaultLanguage, 0);
}

function lexicalResults(index: Bm25Index, requestedQueries: string[], options: HybridSearchOptions): HybridSearchResults {
  const lexical = searchMany(index, requestedQueries, options);
  const languagesPerQuery = languagesPerQueryOf(requestedQueries, options.queryLanguages);
  return {
    // Spread first so the `--json` key order stays the one `searchMany` produces.
    ...lexical,
    documents: lexical.documents.map((hit) => ({
      ...hit,
      matchedRankers:   ['bm25'] as Ranker[],
      matchedLanguages: matchedLanguagesOf(hit.matchedQueries, languagesPerQuery),
    })),
    ranking:                'lexical',
    fallback:               options.fallback ?? 'none',
    denseModel:             null,
    denseOnlyDocumentCount: 0,
    languagesPerQuery:      Object.fromEntries(languagesPerQuery),
  };
}

/**
 * BM25 and, when there is a dense side, dense retrieval fused into one ranking. Each phrasing
 * contributes its BM25 list and a dense list of the unexpanded phrasing.
 */
export async function hybridSearch(
  index: Bm25Index,
  requestedQueries: string[],
  options: HybridSearchOptions,
): Promise<HybridSearchResults> {
  const densePort = options.dense ?? null;
  if (!options.hybrid || !densePort) return lexicalResults(index, requestedQueries, options);

  // Deduplicated as `searchMany` does: fusion counts lists, so a repeated phrasing would outvote the rest.
  const queries = [...new Set(requestedQueries.map((query) => query.trim()))];
  const languagesPerQuery = languagesPerQueryOf(requestedQueries, options.queryLanguages);
  const denseQueryTextsPerQuery = new Map<string, string[]>();
  requestedQueries.forEach((requestedQuery, position) => {
    const query = requestedQuery.trim();
    const denseText = options.denseQueryTextOverride?.[position] ?? query;
    const denseTexts = denseQueryTextsPerQuery.get(query) ?? [];
    if (!denseTexts.includes(denseText)) denseTexts.push(denseText);
    denseQueryTextsPerQuery.set(query, denseTexts);
  });
  const denseTextsPerQuery = queries.map((query) => denseQueryTextsPerQuery.get(query) ?? [query]);
  const denseListCount = denseTextsPerQuery.reduce((count, denseTexts) => count + denseTexts.length, 0);
  const limit = Bm25Util.wholeCountOr(options.top, DEFAULT_SEARCH_RESULT_LIMIT);
  // Under `embeddingOnly` BM25 is not scored at all, so there are no expansions to report either.
  const embeddingOnly = options.embeddingOnly === true;
  const scoredPerQuery: ReturnType<typeof scoreQuery>[] = embeddingOnly ? [] : queries.map((query) => scoreQuery(index, query, options));

  // Depth scales with the number of lists, as in `searchMany`. The dense list is deliberately never cut
  // to the BM25 list's length: a short lexical answer is exactly the query dense retrieval is for.
  const rankedListDepth = Math.max(limit, 50) * ((embeddingOnly ? 0 : queries.length) + denseListCount);
  const defaultLanguage = index.contentLanguage || 'und';
  const chunkByFusionKey = new Map(index.chunks.map((chunk) => [fusionKeyOf(chunk), chunk]));

  const denseQueryTexts = denseTextsPerQuery.flat();

  const rankedLists: RankedList[] = [];
  try {
    // One embedding call for every phrasing: without a running server each call is a model load, and a
    // single call is the only failure point. A partial dense side is never fused — failure falls back whole.
    const queryVectors = denseQueryTexts.length ? await densePort.embedQueries(denseQueryTexts) : [];
    let vectorPosition = 0;
    for (const [queryIndex, query] of queries.entries()) {
      if (!embeddingOnly) rankedLists.push({ query, ranker: 'bm25', hits: capChunksPerDocument(scoredPerQuery[queryIndex]!.hits, rankedListDepth) });
      for (let denseTextIndex = 0; denseTextIndex < denseTextsPerQuery[queryIndex]!.length; denseTextIndex++) {
        // Fewer vectors than texts leaves the rest lexical rather than ranked against another text's vector.
        const queryVector = queryVectors[vectorPosition++];
        if (!queryVector) continue;
        const denseHits: Hit[] = [];
        for (const neighbour of densePort.neighbours(queryVector, rankedListDepth, options.category)) {
          const chunk = chunkByFusionKey.get(fusionKeyOf(neighbour));
          // The store is only read when current, so an unknown chunk is a corrupted read; drop it.
          if (chunk) denseHits.push(hitFromDenseNeighbourChunk(chunk, defaultLanguage));
        }
        // Not capped per document here; the answer is capped after fusion for every ranker at once.
        rankedLists.push({ query, ranker: 'dense', hits: denseHits });
      }
    }
  } catch {
    return lexicalResults(index, requestedQueries, { ...options, fallback: 'embedding-failed' });
  }
  // With no lists at all, an empty dense ranking would read as "the model found nothing".
  if (embeddingOnly && rankedLists.length === 0) {
    return lexicalResults(index, requestedQueries, { ...options, fallback: 'embedding-failed' });
  }

  // The lists go in unweighted; the rating acts once, here, by the same rule as the lexical path.
  const weightOf = reliabilityWeightFor(options);
  const fused = RankFusionUtil.reciprocalRankFusion(rankedLists.map((list) => list.hits), fusionKeyOf, weightOf);
  const reservedDocuments = reservedDocumentsPerLanguage(
    rankedLists.map((list) => ({ hits: list.hits, languages: languagesPerQuery.get(list.query) ?? [] })),
    weightOf,
  );
  // A hit's appearances differ only in `matchedKeyPointAnchors`, so each list's copy is looked up again.
  const hitsByFusionKeyPerList = rankedLists.map((list) => new Map(list.hits.map((hit) => [fusionKeyOf(hit), hit])));
  const ordered = capChunksPerDocumentKeepingReserved(
    fused.map((fusedItem) => {
      const matchedLists = fusedItem.matchedListIndexes.map((listIndex) => rankedLists[listIndex]!);
      const matchedQueries = queries.filter((query) => matchedLists.some((list) => list.query === query));
      const rankers: Ranker[] = (['bm25', 'dense'] as const).filter((ranker) => matchedLists.some((list) => list.ranker === ranker));
      return {
        ...fusedItem.item,
        score:                  fusedItem.score,
        matchedQueries,
        matchedRankers:         rankers,
        matchedLanguages:       matchedLanguagesOf(matchedQueries, languagesPerQuery),
        matchedKeyPointAnchors: mergedKeyPointAnchorsOf(
          fusedItem.matchedListIndexes
            .map((listIndex) => hitsByFusionKeyPerList[listIndex]!.get(fusionKeyOf(fusedItem.item)))
            .filter((appearance) => appearance !== undefined),
        ),
      };
    }),
    limit,
    reservedDocuments,
  );
  const documents: HybridHit[] = ordered.map(({ score: fusedScoreUsedOnlyForOrdering, ...hit }, position) => ({ ...hit, rank: position + 1 }));

  const documentsFoundLexically = new Set(documents.filter((hit) => hit.matchedRankers.includes('bm25')).map((hit) => hit.doc));
  const documentsShown = new Set(documents.map((hit) => hit.doc));

  // BM25 contributes every document that scored; the dense side only what its bounded scan reached.
  const matchedDocuments = new Set<string>();
  for (const scored of scoredPerQuery) for (const hit of scored.hits) matchedDocuments.add(hit.doc);
  for (const list of rankedLists) for (const hit of list.hits) matchedDocuments.add(hit.doc);

  const expansionsPerQuery: Record<string, ReturnType<typeof scoreQuery>['expansions']> = {};
  queries.forEach((query, queryIndex) => {
    expansionsPerQuery[query] = scoredPerQuery[queryIndex]?.expansions ?? [];
  });

  return {
    queries:                [...queries],
    documents,
    documentMatchCount:     matchedDocuments.size,
    expansionsPerQuery,
    ranking:                embeddingOnly ? 'dense' : 'hybrid',
    fallback:               'none',
    denseModel:             densePort.model,
    denseOnlyDocumentCount: [...documentsShown].filter((doc) => !documentsFoundLexically.has(doc)).length,
    languagesPerQuery:      Object.fromEntries(languagesPerQuery),
  };
}
