import { expect, test } from 'bun:test';

import { VectorUtil } from './VectorUtil';

/** Deterministic, so a failing case is reproducible. */
function randomNumberGenerator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomUnitVector(nextRandom: () => number, dimensions: number): Float32Array {
  const vector = new Float32Array(dimensions);
  // Box–Muller, so components take both signs.
  for (let position = 0; position < dimensions; position++) {
    const uniform = Math.max(nextRandom(), Number.MIN_VALUE);
    vector[position] = Math.sqrt(-2 * Math.log(uniform)) * Math.cos(2 * Math.PI * nextRandom());
  }
  return VectorUtil.normalise(vector);
}

function floatCosine(left: Float32Array, right: Float32Array): number {
  let total = 0;
  for (let position = 0; position < left.length; position++) total += left[position]! * right[position]!;
  return total;
}

test('normalisation gives unit length, leaves an already-unit vector alone, and copies rather than mutates', () => {
  const original = Float32Array.from([3, 4, 0]);
  const normalised = VectorUtil.normalise(original);
  expect(floatCosine(normalised, normalised)).toBeCloseTo(1, 6);
  expect([...original], 'the caller still holds what it handed over').toEqual([3, 4, 0]);
  const twice = VectorUtil.normalise(normalised);
  expect([...twice]).toEqual([...normalised]);
});

test('a zero vector normalises to zeros rather than to NaN', () => {
  expect([...VectorUtil.normalise(new Float32Array(4))]).toEqual([0, 0, 0, 0]);
  const { values, scale } = VectorUtil.quantiseInt8(new Float32Array(4));
  expect([...values]).toEqual([0, 0, 0, 0]);
  expect(scale).toBe(1);
});

test('the quantised cosine stays within 1e-2 of the float cosine on random unit vectors', () => {
  const nextRandom = randomNumberGenerator(20_260_909);
  let largestDifference = 0;
  for (let trial = 0; trial < 200; trial++) {
    const document = randomUnitVector(nextRandom, 256);
    const query = randomUnitVector(nextRandom, 256);
    const { values, scale } = VectorUtil.quantiseInt8(document);
    // What a scan does: the stored scale is the reciprocal of the quantisation factor.
    const storedScale = 1 / scale;
    const quantisedCosine = VectorUtil.dotInt8(values, query) * storedScale;
    largestDifference = Math.max(largestDifference, Math.abs(quantisedCosine - floatCosine(document, query)));
  }
  expect(largestDifference).toBeLessThan(0.01);
});

test('the quantisation factor and the stored scale are exact reciprocals, and dequantise the row', () => {
  const vector = VectorUtil.normalise(Float32Array.from([0.9, -0.2, 0.05, 0.4]));
  const { values, scale } = VectorUtil.quantiseInt8(vector);
  for (let position = 0; position < vector.length; position++)
    expect(values[position]! / scale).toBeCloseTo(vector[position]!, 2);
  expect(VectorUtil.dotInt8(values, vector) * (1 / scale)).toBeCloseTo(floatCosine(vector, vector), 2);
  expect(Math.max(...[...values].map(Math.abs))).toBe(127);
});

test('a row scored against a query of another width is refused rather than scored on a prefix', () => {
  expect(() => VectorUtil.dotInt8(new Int8Array(4), new Float32Array(3))).toThrow(/4-dimensional row/);
});

test('topK returns the best k positions, best first, breaking ties by the lower position', () => {
  const scores = Float32Array.from([1, 5, 5, 2, 5]);
  expect(VectorUtil.topK(scores, 3)).toEqual([1, 2, 4]);
  expect(VectorUtil.topK(scores, 5)).toEqual([1, 2, 4, 3, 0]);
});

test('topK is bounded by the array and answers nothing for a k at or below zero', () => {
  const scores = Float32Array.from([3, 1, 2]);
  expect(VectorUtil.topK(scores, 99)).toEqual([0, 2, 1]);
  expect(VectorUtil.topK(scores, 0)).toEqual([]);
  expect(VectorUtil.topK(scores, -1)).toEqual([]);
  expect(VectorUtil.topK(new Float32Array(0), 5)).toEqual([]);
});

test('negative scores rank below positive ones rather than by magnitude', () => {
  expect(VectorUtil.topK(Float32Array.from([-9, 0.1, -0.5]), 3)).toEqual([1, 2, 0]);
});
