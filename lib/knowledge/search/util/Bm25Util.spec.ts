import { describe, expect, test } from 'bun:test';
import { Bm25Util }               from './Bm25Util';

const {
  BM25_B, BM25_K1, bm25TermScore, inverseDocumentFrequency, wholeCountOr
} = Bm25Util;

describe('inverseDocumentFrequency', () => {
  test('a rarer term scores higher than a common one, in the same population', () => {
    expect(inverseDocumentFrequency(250, 1)).toBeGreaterThan(inverseDocumentFrequency(250, 101));
    expect(inverseDocumentFrequency(250, 101)).toBeGreaterThan(inverseDocumentFrequency(250, 243));
  });

  test('a term in no document is defined, and is the highest value the population offers', () => {
    expect(Number.isFinite(inverseDocumentFrequency(250, 0))).toBe(true);
    expect(inverseDocumentFrequency(250, 0)).toBeGreaterThan(inverseDocumentFrequency(250, 1));
  });

  test('a term in every document scores at or above zero, never below it', () => {
    expect(inverseDocumentFrequency(250, 250)).toBeGreaterThan(0);
    expect(inverseDocumentFrequency(1, 1)).toBeGreaterThan(0);
  });

  test('one term in two populations has two values, so the two are not comparable', () => {
    expect(inverseDocumentFrequency(50, 10)).not.toBeCloseTo(inverseDocumentFrequency(250, 10), 3);
    expect(inverseDocumentFrequency(250, 10), 'rarer among the larger population').toBeGreaterThan(inverseDocumentFrequency(50, 10));
  });
});

describe('bm25TermScore', () => {
  test('term frequency saturates, so repeating a word cannot buy rank without limit', () => {
    const scoreAt = (termFrequency: number) => bm25TermScore(1, termFrequency, 200, 200);
    const firstStep = scoreAt(2) - scoreAt(1);
    const laterStep = scoreAt(10) - scoreAt(9);
    expect(scoreAt(10)).toBeGreaterThan(scoreAt(2));
    expect(laterStep).toBeGreaterThan(0);
    expect(laterStep).toBeLessThan(firstStep);
    // The ceiling the saturation approaches is `idf * (k1 + 1)`, never reached.
    expect(scoreAt(1_000_000)).toBeLessThan(1 * (BM25_K1 + 1));
  });

  test('a chunk longer than the population average is penalised, a shorter one rewarded', () => {
    const short = bm25TermScore(1, 3, 91, 246);
    const average = bm25TermScore(1, 3, 246, 246);
    const long = bm25TermScore(1, 3, 500, 246);
    expect(short).toBeGreaterThan(average);
    expect(average).toBeGreaterThan(long);
  });

  test('the score is linear in the term\'s IDF, which is what makes the population the whole story', () => {
    expect(bm25TermScore(2, 3, 200, 200)).toBeCloseTo(2 * bm25TermScore(1, 3, 200, 200), 12);
  });

  test('a term that does not occur contributes nothing', () => {
    expect(bm25TermScore(3.04, 0, 200, 200)).toBe(0);
  });

  test('the two constants are the textbook values every ranking rests on', () => {
    expect(BM25_K1).toBe(1.5);
    expect(BM25_B).toBe(0.75);
  });

  test('at BM25_B = 0.75 the length term is three-quarters normalized', () => {
    // At average length the length factor is 1, so the score reduces to the plain saturating form.
    expect(bm25TermScore(1, 3, 200, 200)).toBeCloseTo((1 * 3 * (BM25_K1 + 1)) / (3 + BM25_K1), 12);
  });
});

describe('wholeCountOr', () => {
  test('takes a positive whole number', () => {
    expect(wholeCountOr(20, 12)).toBe(20);
    expect(wholeCountOr(1, 12)).toBe(1);
  });

  test('refuses the fraction that sliced an array to an unpredictable length', () => {
    expect(wholeCountOr(2.5, 12)).toBe(12);
    expect(wholeCountOr(0.9, 12)).toBe(12);
  });

  test('refuses zero, a negative, and nothing at all', () => {
    expect(wholeCountOr(0, 12)).toBe(12);
    expect(wholeCountOr(-3, 12)).toBe(12);
    expect(wholeCountOr(undefined, 12)).toBe(12);
  });

  test('refuses NaN and Infinity, which are numbers and are not counts', () => {
    expect(wholeCountOr(Number.NaN, 12)).toBe(12);
    expect(wholeCountOr(Number.POSITIVE_INFINITY, 12)).toBe(12);
  });
});
