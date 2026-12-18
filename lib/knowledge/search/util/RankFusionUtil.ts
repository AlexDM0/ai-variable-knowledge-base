/**
 * Reciprocal rank fusion. Ranks, never scores: a BM25 score depends on the query's term count and
 * rarity, so two queries' scores are two scales, while a position means the same in every list.
 */

/** One item after fusion: where it ranked in each list and the score the ranks add up to. */
export interface FusedItem<T> {
  item:               T;
  /** The sum of `weightOf(item) / (k + rank)` over the lists the item appeared in. */
  score:              number;
  /** Indexes into the `rankedLists` argument, ascending, of every list the item appeared in. */
  matchedListIndexes: number[];
}

/**
 * An item's weight, the same in every list, so a weighted fusion equals the unweighted one with each
 * item's sum multiplied by its weight.
 */
export type WeightOf<T> = (item: T) => number;

const EVERY_ITEM_WEIGHS_ONE = (): number => 1;

export const RankFusionUtil = {
  /** Reciprocal rank fusion's smoothing constant, the literature's usual 60. */
  RECIPROCAL_RANK_CONSTANT: 60,

  /**
   * Each appearance contributes `weightOf(item) / (RECIPROCAL_RANK_CONSTANT + rank)`, rank 1-based;
   * sorted by score descending, then `keyOf` ascending for a stable order. An item repeated within one
   * list counts its best rank only.
   */
  reciprocalRankFusion<T>(
    rankedLists: readonly (readonly T[])[],
    keyOf: (item: T) => string,
    weightOf: WeightOf<T> = EVERY_ITEM_WEIGHS_ONE,
  ): FusedItem<T>[] {
    const fused = new Map<string, FusedItem<T>>();
    rankedLists.forEach((rankedList, listIndex) => {
      const seenInThisList = new Set<string>();
      rankedList.forEach((item, position) => {
        const key = keyOf(item);
        if (seenInThisList.has(key)) return;
        seenInThisList.add(key);
        const contribution = weightOf(item) / (RankFusionUtil.RECIPROCAL_RANK_CONSTANT + position + 1);
        const existing = fused.get(key);
        if (existing) {
          existing.score += contribution;
          existing.matchedListIndexes.push(listIndex);
        } else {
          fused.set(key, { item, score: contribution, matchedListIndexes: [listIndex] });
        }
      });
    });
    return [...fused.entries()]
      .sort(([keyA, a], [keyB, b]) => b.score - a.score || (keyA < keyB ? -1 : keyA > keyB ? 1 : 0))
      .map(([, fusedItem]) => fusedItem);
  },

  /**
   * The one-list case, delegated to the fusion so both break ties identically. With every weight 1 the
   * order is unchanged; a key repeated within the list collapses to its best rank.
   */
  reorderSingleRankingByWeight<T>(rankedList: readonly T[], keyOf: (item: T) => string, weightOf: WeightOf<T>): T[] {
    return RankFusionUtil.reciprocalRankFusion([rankedList], keyOf, weightOf).map((fusedItem) => fusedItem.item);
  },
};
