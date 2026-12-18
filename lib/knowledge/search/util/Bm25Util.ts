/** The BM25 formula, pure and corpus-agnostic; the one implementation every ranking uses. */

/** Term-frequency saturation. */
const BM25_K1 = 1.5;

/** Document-length normalization. */
const BM25_B = 0.75;

/**
 * The `1 +` keeps the value non-negative for a term in every document; `+ 0.5` keeps it defined for
 * a term in none. IDF is only meaningful within one population, so the corpus is scored as one.
 */
function inverseDocumentFrequency(documentCount: number, documentFrequency: number): number {
  return Math.log(1 + (documentCount - documentFrequency + 0.5) / (documentFrequency + 0.5));
}

/** One term's contribution to one chunk's score: term frequency saturates, and longer-than-average chunks are penalised. */
function bm25TermScore(
  inverseDocumentFrequencyOfTerm: number,
  termFrequency: number,
  chunkTokenCount: number,
  averageDocumentLength: number,
): number {
  return (inverseDocumentFrequencyOfTerm * termFrequency * (BM25_K1 + 1))
    / (termFrequency + BM25_K1 * (1 - BM25_B + (BM25_B * chunkTokenCount) / averageDocumentLength));
}

/** A positive integer, or the fallback: fractions, NaN and Infinity would slice an array unpredictably. */
function wholeCountOr(requested: number | undefined, fallback: number): number {
  return typeof requested === 'number' && Number.isInteger(requested) && requested > 0 ? requested : fallback;
}

export const Bm25Util = {
  BM25_K1,
  BM25_B,
  inverseDocumentFrequency,
  bm25TermScore,
  wholeCountOr,
} as const;
