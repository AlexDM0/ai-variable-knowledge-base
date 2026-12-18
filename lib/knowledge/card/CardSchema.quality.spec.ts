/** `quality` validation: absent or null must load (every older card), and the estimate must lie in [0, 1]. */
import { describe, expect, test }                                            from 'bun:test';
import { testCard }                                                          from './CardFixtures';
import { emptyCardDocument, validateCardDocument, type CardQualityEstimate } from './CardSchema';

function problemLocationsOf(card: unknown): string[] {
  return validateCardDocument(card).map((problem) => problem.location);
}

const ESTIMATE: CardQualityEstimate = {
  estimate: 0.85,
  basis:    'Signed and dated on its title page; every figure in the text matches the table on page 4.',
};

describe('a card with no quality estimate', () => {
  test('the empty card states null, which is what an unestimated card means', () => {
    expect(emptyCardDocument().quality).toBeNull();
  });

  test('validates with the field absent entirely — the card every corpus holds on upgrade day', () => {
    const beforeTheFieldExisted = testCard() as unknown as Record<string, unknown>;
    delete beforeTheFieldExisted['quality'];
    expect(problemLocationsOf(beforeTheFieldExisted)).toEqual([]);
  });

  test('validates with the field stated as null', () => {
    expect(problemLocationsOf(testCard({ quality: null }))).toEqual([]);
  });
});

describe('a card that states a quality estimate', () => {
  test('accepts an estimate with a basis', () => {
    expect(problemLocationsOf(testCard({ quality: ESTIMATE }))).toEqual([]);
  });

  test('accepts both ends of the scale, and an empty basis', () => {
    for (const estimate of [0, 0.5, 1]) {
      expect(problemLocationsOf(testCard({ quality: { estimate, basis: '' } })), `estimate ${estimate}`).toEqual([]);
    }
  });

  test('refuses a number outside 0..1 — a different scale, not a stronger opinion', () => {
    for (const estimate of [-0.1, 1.000_001, 8, 100]) {
      expect(problemLocationsOf(testCard({ quality: { estimate, basis: 'x' } })), `estimate ${estimate}`).toEqual(['quality.estimate']);
    }
  });

  test('refuses NaN and the infinities, which a bare comparison would let through', () => {
    for (const estimate of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(problemLocationsOf(testCard({ quality: { estimate, basis: 'x' } })), String(estimate)).toEqual(['quality.estimate']);
    }
  });

  test('refuses a missing or non-string basis, because the renderer trims it', () => {
    expect(problemLocationsOf(testCard({ quality: { estimate: 0.8 } as unknown as CardQualityEstimate }))).toEqual(['quality.basis']);
    expect(problemLocationsOf(testCard({ quality: { estimate: 0.8, basis: 42 } as unknown as CardQualityEstimate }))).toEqual(['quality.basis']);
  });

  test('refuses a bare number or a string where the object belongs', () => {
    for (const notAnObject of [0.8, '0.8', ['0.8']]) {
      expect(problemLocationsOf(testCard({ quality: notAnObject as unknown as CardQualityEstimate })), JSON.stringify(notAnObject)).toEqual(['quality']);
    }
  });

  test('reports both halves of a wholly malformed estimate, so one round trip settles it', () => {
    expect(problemLocationsOf(testCard({ quality: { estimate: 9, basis: null } as unknown as CardQualityEstimate })))
      .toEqual(['quality.estimate', 'quality.basis']);
  });
});
