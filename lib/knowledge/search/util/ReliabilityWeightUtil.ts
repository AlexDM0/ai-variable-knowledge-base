/**
 * A person's reliability rating in `[0, 1]` as a rank-fusion multiplier in `[RELIABILITY_FLOOR, 1]`:
 * a list item contributes `m / (k + rank)`. Applied to ranks, never to BM25 scores, and never removes
 * a document. The floor is deliberately not a config key.
 */

export const ReliabilityWeightUtil = {
  /** The least reliable document a person chose to keep still counts half. */
  RELIABILITY_FLOOR: 0.5,

  /** Total: out-of-range input is clamped, and a non-finite one reads as unrated (1, which changes nothing). */
  multiplierOf(reliability: number): number {
    const clampedReliability = Number.isFinite(reliability) ? Math.min(1, Math.max(0, reliability)) : 1;
    return ReliabilityWeightUtil.RELIABILITY_FLOOR + (1 - ReliabilityWeightUtil.RELIABILITY_FLOOR) * clampedReliability;
  },
};
