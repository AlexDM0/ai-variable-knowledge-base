import { describe, expect, test } from 'bun:test';

import { RankFusionUtil }        from './RankFusionUtil';
import { ReliabilityWeightUtil } from './ReliabilityWeightUtil';

describe('reciprocalRankFusion', () => {
  const identity = (item: string) => item;
  const { RECIPROCAL_RANK_CONSTANT } = RankFusionUtil;

  test('scores each appearance 1 / (RECIPROCAL_RANK_CONSTANT + rank), rank counted from one', () => {
    expect(RECIPROCAL_RANK_CONSTANT).toBe(60);
    const fused = RankFusionUtil.reciprocalRankFusion([['first', 'second']], identity);
    expect(fused.map((fusedItem) => fusedItem.item)).toEqual(['first', 'second']);
    expect(fused[0]?.score).toBeCloseTo(1 / 61, 12);
    expect(fused[1]?.score).toBeCloseTo(1 / 62, 12);
  });

  test('sums an item\'s contributions across the lists it appears in, and records which', () => {
    const fused = RankFusionUtil.reciprocalRankFusion([['shared', 'onlyInTheFirst'], ['onlyInTheSecond', 'shared']], identity);
    const shared = fused.find((fusedItem) => fusedItem.item === 'shared');
    expect(shared?.score).toBeCloseTo(1 / 61 + 1 / 62, 12);
    expect(shared?.matchedListIndexes, 'list indexes, ascending').toEqual([0, 1]);
    expect(fused[0]?.item).toBe('shared');
    expect(fused.find((fusedItem) => fusedItem.item === 'onlyInTheSecond')?.matchedListIndexes).toEqual([1]);
  });

  test('counts an item appearing twice in one list at its best rank only', () => {
    const fused = RankFusionUtil.reciprocalRankFusion([['repeated', 'other', 'repeated']], identity);
    expect(fused.length).toBe(2);
    const repeated = fused.find((fusedItem) => fusedItem.item === 'repeated');
    expect(repeated?.score, 'the third position contributes nothing').toBeCloseTo(1 / 61, 12);
    expect(repeated?.matchedListIndexes, 'and the list is credited once').toEqual([0]);
  });

  test('breaks equal scores by key, ascending, so two runs cannot disagree', () => {
    const fused = RankFusionUtil.reciprocalRankFusion([['bravo'], ['alpha']], identity);
    expect(fused.map((fusedItem) => fusedItem.item)).toEqual(['alpha', 'bravo']);
    expect(fused[0]?.score).toBeCloseTo(fused[1]?.score ?? 0, 12);
  });

  test('fuses by the key it is given, not by object identity', () => {
    interface RankedHit { doc: string; anchor: string }
    const fromFirstQuery: RankedHit = { doc: 'Finance/Note.docx', anchor: 'page 2' };
    const fromSecondQuery: RankedHit = { doc: 'Finance/Note.docx', anchor: 'page 2' };
    const fused = RankFusionUtil.reciprocalRankFusion<RankedHit>(
      [[fromFirstQuery], [fromSecondQuery]],
      (hit) => `${hit.doc} ${hit.anchor}`,
    );
    expect(fused.length, 'two equal-keyed hits are one item').toBe(1);
    expect(fused[0]?.matchedListIndexes).toEqual([0, 1]);
  });

  test('returns nothing for no lists at all', () => {
    expect(RankFusionUtil.reciprocalRankFusion([], identity)).toEqual([]);
    expect(RankFusionUtil.reciprocalRankFusion([[], []], identity)).toEqual([]);
  });
});

describe('reciprocalRankFusion with weights', () => {
  const identity = (item: string) => item;
  const everythingWeighsOne = () => 1;

  test('weighing everything 1 is the identity, case for case, against the unweighted expectations', () => {
    const scenarios: readonly (readonly (readonly string[])[])[] = [
      [['first', 'second']],
      [['shared', 'onlyInTheFirst'], ['onlyInTheSecond', 'shared']],
      [['repeated', 'other', 'repeated']],
      [['bravo'], ['alpha']],
      [[], []],
      [],
    ];
    for (const rankedLists of scenarios) {
      expect(RankFusionUtil.reciprocalRankFusion(rankedLists, identity, everythingWeighsOne))
        .toEqual(RankFusionUtil.reciprocalRankFusion(rankedLists, identity));
    }
    const weighed = RankFusionUtil.reciprocalRankFusion([['first', 'second']], identity, everythingWeighsOne);
    expect(weighed[0]?.score).toBeCloseTo(1 / 61, 12);
    expect(weighed[1]?.score).toBeCloseTo(1 / 62, 12);
  });

  test('an item in two lists scores its unweighted sum times its weight', () => {
    const rankedLists = [['shared', 'onlyInTheFirst'], ['onlyInTheSecond', 'shared']];
    const weightOf = (item: string) => (item === 'shared' ? 0.4 : 1);
    const weighted = RankFusionUtil.reciprocalRankFusion(rankedLists, identity, weightOf);
    const unweighted = RankFusionUtil.reciprocalRankFusion(rankedLists, identity);
    const scoreOf = (fused: readonly { item: string; score: number }[], item: string) =>
      fused.find((fusedItem) => fusedItem.item === item)?.score ?? 0;

    expect(scoreOf(weighted, 'shared')).toBeCloseTo(0.4 * (1 / 61 + 1 / 62), 12);
    expect(scoreOf(weighted, 'shared')).toBeCloseTo(0.4 * scoreOf(unweighted, 'shared'), 12);
    expect(scoreOf(weighted, 'onlyInTheSecond')).toBeCloseTo(scoreOf(unweighted, 'onlyInTheSecond'), 12);
    expect(unweighted[0]?.item).toBe('shared');
    expect(weighted[0]?.item, 'demoted, not removed').not.toBe('shared');
    expect(weighted.map((fusedItem) => fusedItem.item)).toContain('shared');
  });

  test('records which lists a weighted item matched, exactly as an unweighted one does', () => {
    const fused = RankFusionUtil.reciprocalRankFusion(
      [['shared', 'other'], ['other', 'shared']],
      identity,
      () => ReliabilityWeightUtil.multiplierOf(0),
    );
    expect(fused.find((fusedItem) => fusedItem.item === 'shared')?.matchedListIndexes).toEqual([0, 1]);
  });
});

describe('reorderSingleRankingByWeight', () => {
  const identity = (item: string) => item;

  // One 0-star item first, then 62 unrated: with k = 60 and m = 0.5 it lands at equivalent position 62.
  const ratedFirstAmongUnrated = (): string[] => [
    'rated-at-position-01',
    ...Array.from({ length: 62 }, (_, offset) => `unrated-at-position-${String(offset + 2).padStart(2, '0')}`),
  ];
  const zeroStarWeightOf = (item: string) =>
    (item.startsWith('rated') ? ReliabilityWeightUtil.multiplierOf(0) : ReliabilityWeightUtil.multiplierOf(1));

  test('leaves a list alone when everything weighs the same', () => {
    const ranking = ratedFirstAmongUnrated();
    expect(RankFusionUtil.reorderSingleRankingByWeight(ranking, identity, () => 1)).toEqual(ranking);
    expect(RankFusionUtil.reorderSingleRankingByWeight(ranking, identity, () => 0.5)).toEqual(ranking);
    expect(RankFusionUtil.reorderSingleRankingByWeight([], identity, () => 1)).toEqual([]);
  });

  test('displaces a 0-star hit past the neighbours the design table names', () => {
    const reordered = RankFusionUtil.reorderSingleRankingByWeight(ratedFirstAmongUnrated(), identity, zeroStarWeightOf);
    const slotOf = (item: string) => reordered.indexOf(item);

    expect(reordered.length, 'nothing is removed — a rating reorders, it does not exclude').toBe(63);
    expect(slotOf('unrated-at-position-61'), 'behind the unrated hit found 61st').toBeLessThan(slotOf('rated-at-position-01'));
    expect(slotOf('rated-at-position-01'), 'ahead of the unrated hit found 63rd').toBeLessThan(slotOf('unrated-at-position-63'));
  });

  test('lands on the table\'s equivalent position exactly, tie and all', () => {
    // An exact score tie with the unrated item at 62, broken by key: `r` sorts before `u`.
    expect(ReliabilityWeightUtil.multiplierOf(0) / 61).toBe(1 / 122);
    const reordered = RankFusionUtil.reorderSingleRankingByWeight(ratedFirstAmongUnrated(), identity, zeroStarWeightOf);
    // Slot 60, not 61: everything the demoted hit passed moved up one.
    expect(reordered[59]).toBe('unrated-at-position-61');
    expect(reordered[60]).toBe('rated-at-position-01');
    expect(reordered[61]).toBe('unrated-at-position-62');
    expect(reordered[62]).toBe('unrated-at-position-63');
  });

  test('promotes nothing above a better-placed item of the same weight', () => {
    const reordered = RankFusionUtil.reorderSingleRankingByWeight(
      ['lowRatedFirst', 'lowRatedSecond', 'trusted'],
      identity,
      (item) => (item.startsWith('lowRated') ? ReliabilityWeightUtil.multiplierOf(0) : 1),
    );
    expect(reordered).toEqual(['trusted', 'lowRatedFirst', 'lowRatedSecond']);
  });

  test('is the fusion over one list, so the two cannot disagree', () => {
    const ranking = ['alpha', 'bravo', 'charlie'];
    const weightOf = (item: string) => (item === 'alpha' ? ReliabilityWeightUtil.multiplierOf(0) : 1);
    const throughTheFusion = RankFusionUtil.reciprocalRankFusion([ranking], identity, weightOf)
      .map((fusedItem) => fusedItem.item);
    expect(RankFusionUtil.reorderSingleRankingByWeight(ranking, identity, weightOf)).toEqual(throughTheFusion);
    interface RankedHit { doc: string }
    const hit: RankedHit = { doc: 'Finance/Note.docx' };
    const [onlyHit] = RankFusionUtil.reorderSingleRankingByWeight<RankedHit>([hit], (item) => item.doc, () => 1);
    expect(onlyHit).toBe(hit);
  });
});
