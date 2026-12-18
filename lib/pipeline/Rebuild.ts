/**
 * The derived-artifacts rebuild shared by `vkb index` and a label commit. The order matters: the
 * expansion table and dense store are keyed on the index just built, the picture index on the
 * extraction folders the join just pruned. Every stage is imported lazily.
 */
import type { Embedder }                   from '../content/Embedding';
import type { Bm25Index, EnumeratedChunk } from '../knowledge/search/Bm25';
import type { KnowledgeBaseIndexResult }   from '../publish/catalog/KbIndex';
import type { DenseIndexBuildResult }      from './DenseIndex';

export interface DerivedArtifactsRebuildResult {
  index:              Bm25Index;
  knowledgeBaseIndex: KnowledgeBaseIndexResult;
  /** `'failed'` is an outcome, never an exception, so the stages after it still run. */
  denseIndex:         DenseIndexBuildResult;
  /**
   * The dense stage's line, returned rather than printed so it lands under the caller's own summary.
   * It is the only place a dense failure is reported, so every caller must print it.
   */
  denseIndexLine:     string | null;
}

/** What `rebuildDerivedArtifacts` is doing now, for a caller that shows a person progress. */
export interface RebuildProgress {
  stage:     string;
  /** Only the embedding step can count; null otherwise. */
  completed: number | null;
  total:     number | null;
}

export interface RebuildOptions {
  reportProgress?: (progress: RebuildProgress) => void;
  /** When omitted, the dense stage finds a model through the server-record lookup. */
  embedder?:       Embedder;
}

export async function rebuildDerivedArtifacts(options: RebuildOptions = {}): Promise<DerivedArtifactsRebuildResult> {
  // A throwing progress callback must not stop a rebuild between `bm25.json` and `INDEX.md`.
  const report = (stage: string, completed: number | null = null, total: number | null = null): void => {
    try {
      options.reportProgress?.({ stage, completed, total });
    } catch {
      // Deliberately ignored.
    }
  };
  // The join goes first so a reader never opens a `full.txt` older than the index.
  report('Rebuilding the joined texts');
  await (await import('../content/extraction/FullText')).writeFullTextForEveryDocument();
  report('Rebuilding the search index');
  const { buildIndex } = await import('../knowledge/search/Bm25');
  // The dense store reuses these chunks rather than re-walking with a second copy of the label rules.
  let indexedChunks: EnumeratedChunk[] = [];
  const index = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });
  await (await import('./ExpansionTable')).ensureExpansionTable(index);
  let denseIndexLine: string | null = null;
  const denseIndex = await (await import('./DenseIndex')).ensureDenseIndex(index, indexedChunks, {
    announce:       (line) => { denseIndexLine = line; },
    reportProgress: report,
    ...(options.embedder === undefined ? {} : { embedder: options.embedder }),
  });
  await (await import('./PictureIndex')).ensurePictureIndex();
  report('Writing INDEX.md');
  const { buildKnowledgeBaseIndex } = await import('../publish/catalog/KbIndex');
  const knowledgeBaseIndex = await buildKnowledgeBaseIndex();
  return {
    index, knowledgeBaseIndex, denseIndex, denseIndexLine,
  };
}
