import { describe, expect, test } from 'bun:test';

import { ReliabilityWeightUtil } from './ReliabilityWeightUtil';

describe('multiplierOf', () => {
  const { RELIABILITY_FLOOR, multiplierOf } = ReliabilityWeightUtil;

  test('spans exactly [RELIABILITY_FLOOR, 1], with 1 exact at the top', () => {
    expect(RELIABILITY_FLOOR).toBe(0.5);
    expect(multiplierOf(1)).toBe(1);
    expect(multiplierOf(0)).toBe(RELIABILITY_FLOOR);
    expect(multiplierOf(0)).toBe(0.5);
  });

  test('is the floor plus the rated half: the midpoint is halfway between the floor and 1', () => {
    expect(multiplierOf(0.5)).toBeCloseTo(0.75, 12);
    expect(multiplierOf(0.8)).toBeCloseTo(0.9, 12);
    expect(multiplierOf(0.1)).toBeCloseTo(0.55, 12);
  });

  test('is monotone over the whole range, so a higher rating never ranks lower', () => {
    const ratings = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
    const multipliers = ratings.map(multiplierOf);
    for (let index = 1; index < multipliers.length; index++) {
      expect(multipliers[index]!, `${ratings[index]} must weigh more than ${ratings[index - 1]}`)
        .toBeGreaterThan(multipliers[index - 1]!);
    }
  });

  test('clamps both sides rather than refusing, because the range is enforced where a rating is stored', () => {
    expect(multiplierOf(1.5)).toBe(1);
    expect(multiplierOf(Number.MAX_VALUE)).toBe(1);
    expect(multiplierOf(-0.4)).toBe(RELIABILITY_FLOOR);
    expect(multiplierOf(-Number.MAX_VALUE)).toBe(RELIABILITY_FLOOR);
    expect(multiplierOf(Number.POSITIVE_INFINITY), 'not finite, so it reads as unrated').toBe(1);
    expect(multiplierOf(Number.NEGATIVE_INFINITY), 'and so does the other infinity').toBe(1);
  });

  test('reads a value that is not a number at all as fully reliable', () => {
    expect(multiplierOf(Number.NaN)).toBe(1);
    expect(multiplierOf(undefined as unknown as number)).toBe(1);
  });
});
