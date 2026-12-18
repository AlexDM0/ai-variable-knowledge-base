/**
 * `OpenOperations.search`: the index on disk, loaded as fresh as the disk and never built.
 *
 * Nothing here writes: a missing index is a 503 naming `vkb index`, and the glossary table is read,
 * never compiled. The index is reloaded behind a size-and-mtime key over files vkb itself wrote — a
 * hash per keystroke would cost more than the search. While the key is unmoved the same `Bm25Index`
 * object is returned, so a handler may memoise derived state on it.
 */
import { stat }                        from 'fs/promises';
import { loadIndex, type Bm25Index }   from '../../knowledge/search/Bm25';
import { readExpansionTableIfCurrent } from '../../knowledge/search/ExpansionTableFile';
import type { HybridSearchResults }    from '../../knowledge/search/Hybrid';
import type { ExpansionTable }         from '../../knowledge/search/util/QueryExpansionUtil';
import {
  BM25_FILE,
  DENSE_MANIFEST_FILE,
  DENSE_SCALES_FILE,
  DENSE_VECTORS_FILE,
  EXPANSION_FILE
} from '../../platform/Paths';
import {
  OperationRefusal,
  type OpenOperations,
  type SearchRequest,
  type SearchResponse
} from '../Contracts';

/** The identity of `index` signals that nothing has moved since the last call. */
export interface OpenSearchRequest {
  index:     Bm25Index;
  /** Null when there is no table current for this index. */
  expansion: ExpansionTable | null;
  top?:      number;
  category?: string;
}

/** Supplied by the command, which holds the embedding model this module cannot know about. */
export type OpenSearchHandler = (queries: string[], request: OpenSearchRequest) => Promise<HybridSearchResults>;

interface LoadedSearchArtifacts {
  fingerprint: string;
  index:       Bm25Index;
  expansion:   ExpansionTable | null;
}

/**
 * The dense store's files are included although this module never opens them: a store rewritten
 * under an unmoved index must still produce a new index object for the handler to re-derive from.
 */
const SEARCH_ARTIFACT_FILES = [BM25_FILE, EXPANSION_FILE, DENSE_MANIFEST_FILE, DENSE_VECTORS_FILE, DENSE_SCALES_FILE];

/** A missing file contributes its absence, so a store appearing or disappearing moves the key. */
async function searchArtifactsFingerprint(): Promise<string> {
  const parts = await Promise.all(
    SEARCH_ARTIFACT_FILES.map(async (artifactFile) => {
      if (!artifactFile) return 'unconfigured';
      try {
        const artifactStat = await stat(artifactFile);
        return `${artifactStat.size}@${artifactStat.mtimeMs}`;
      } catch {
        return 'absent';
      }
    }),
  );
  return parts.join('|');
}

export const NO_SEARCH_INDEX_SENTENCE = 'This corpus has no search index yet — run `vkb index`, then search again.';

export function createSearchOperation(handler: OpenSearchHandler): OpenOperations['search'] {
  let loadedArtifacts: LoadedSearchArtifacts | null = null;
  /** Keyed on the fingerprint it loads for, so a call after a further change starts its own load. */
  let loadInFlight: { fingerprint: string; work: Promise<LoadedSearchArtifacts | null> } | null = null;

  async function currentSearchArtifacts(): Promise<LoadedSearchArtifacts | null> {
    const fingerprint = await searchArtifactsFingerprint();
    if (loadedArtifacts && loadedArtifacts.fingerprint === fingerprint) return loadedArtifacts;
    if (loadInFlight && loadInFlight.fingerprint === fingerprint) return loadInFlight.work;
    const work = (async (): Promise<LoadedSearchArtifacts | null> => {
      // Null for an absent, unreadable or outdated index; builds nothing.
      const index = await loadIndex();
      if (!index) return null;
      const expansion = await readExpansionTableIfCurrent(index);
      const loaded: LoadedSearchArtifacts = { fingerprint, index, expansion };
      loadedArtifacts = loaded;
      return loaded;
    })();
    loadInFlight = { fingerprint, work };
    try {
      return await work;
    } finally {
      if (loadInFlight?.work === work) loadInFlight = null;
    }
  }

  return async (request: SearchRequest): Promise<SearchResponse> => {
    const artifacts = await currentSearchArtifacts();
    if (!artifacts) throw new OperationRefusal(503, NO_SEARCH_INDEX_SENTENCE);
    const results = await handler([request.query, ...request.also], {
      index:     artifacts.index,
      expansion: artifacts.expansion,
      ...(request.top === null ? {} : { top: request.top }),
      ...(request.category === null ? {} : { category: request.category }),
    });
    // The same object `vkb search --json` prints.
    return { query: request.query, ...results };
  };
}
