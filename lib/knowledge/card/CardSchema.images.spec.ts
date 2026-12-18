/** The retired `images` map: a card still carrying it must load, and legacy citations must strip cleanly. */
import { describe, expect, test }                       from 'bun:test';
import { testCard }                                     from './CardFixtures';
import { validateCardDocument, withoutImageReferences } from './CardSchema';

describe('a card that still states an `images` map', () => {
  test('validates, because the key is dropped rather than judged', () => {
    const card = { ...testCard(), images: { 'slide-7-revenue-chart': { anchor: 'slide 7', kind: 'chart' } } };
    expect(validateCardDocument(card).map((problem) => problem.location)).toEqual([]);
  });
});

describe('image citations in prose', () => {
  test('removal leaves every other character exactly where it was', () => {
    expect(withoutImageReferences('- North leads [image: slide-7-revenue-chart], south trails.')).toBe('- North leads , south trails.');
  });

  test('a bracketed word that is not a citation is left alone', () => {
    const prose = '- See [image] and [images: two] and [image: NotAnId].';
    expect(withoutImageReferences(prose)).toBe(prose);
  });

  test('removal over prose with no citation changes nothing', () => {
    const prose = '- A paragraph with [a bracket], a *figure* and\n  a wrapped line.';
    expect(withoutImageReferences(prose)).toBe(prose);
  });

  test('every citation goes, not only the first', () => {
    const prose = '- North leads [image: slide-7-revenue-chart].\n- The map agrees [image: page-2-map].';
    expect(withoutImageReferences(prose)).toBe('- North leads .\n- The map agrees .');
  });

  test('the stripper carries no state between calls', () => {
    const prose = 'One [image: slide-2-chart] here.';
    expect(withoutImageReferences(prose)).toBe(withoutImageReferences(prose));
  });
});
