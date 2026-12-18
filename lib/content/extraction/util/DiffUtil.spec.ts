import { describe, expect, test } from 'bun:test';
import { DiffUtil }               from './DiffUtil';

const {
  alignIdenticalEntries, compareAnchors, contentSimilarity, diffLines
} = DiffUtil;

describe('diffLines', () => {
  test('reports only what actually changed', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual({ addedLines: ['x'], removedLines: ['b'] });
  });

  test('an unchanged block moved past an insertion is not reported as changed', () => {
    expect(diffLines(['b', 'c'], ['a', 'b', 'c'])).toEqual({ addedLines: ['a'], removedLines: [] });
  });

  test('a pure deletion and a pure insertion each report one side', () => {
    expect(diffLines(['a', 'b'], [])).toEqual({ addedLines: [], removedLines: ['a', 'b'] });
    expect(diffLines([], ['a', 'b'])).toEqual({ addedLines: ['a', 'b'], removedLines: [] });
    expect(diffLines([], [])).toEqual({ addedLines: [], removedLines: [] });
  });

  test('identical input reports nothing', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual({ addedLines: [], removedLines: [] });
  });

  test('a repeated line deleted twice is reported twice', () => {
    expect(diffLines(['x', 'x', 'x'], ['x'])).toEqual({ addedLines: [], removedLines: ['x', 'x'] });
  });

  /** Above 600 lines on either side the comparison is a set difference, blind to a changed count. */
  test('above the threshold it finds the same distinct lines', () => {
    const shared = Array.from({ length: 601 }, (_unusedSlot, index) => `line ${index}`);
    const result = diffLines([...shared, 'gone'], [...shared, 'new']);
    expect(result).toEqual({ addedLines: ['new'], removedLines: ['gone'] });
  });

  test('above the threshold a line whose count changed is reported as unchanged', () => {
    const padding = Array.from({ length: 601 }, (_unusedSlot, index) => `line ${index}`);
    expect(diffLines([...padding, 'x', 'x', 'x'], [...padding, 'x']).removedLines).toEqual([]);
    const shortPadding = padding.slice(0, 300);
    expect(diffLines([...shortPadding, 'x', 'x', 'x'], [...shortPadding, 'x']).removedLines).toEqual(['x', 'x']);
  });
});

describe('alignIdenticalEntries', () => {
  test('an inserted entry leaves every other entry matched to the one it really is', () => {
    expect(alignIdenticalEntries(['one', 'two', 'three'], ['one', 'inserted', 'two', 'three'])).toEqual([[0, 0], [1, 2], [2, 3]]);
  });

  test('a removed entry shifts the alignment the other way', () => {
    expect(alignIdenticalEntries(['one', 'two', 'three'], ['one', 'three'])).toEqual([[0, 0], [2, 1]]);
  });

  test('a reordering can only be aligned one way round, and it takes the longer run', () => {
    expect(alignIdenticalEntries(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual([[0, 1], [1, 2]]);
  });

  test('an edited entry is not aligned at all — the comparison is byte-identical', () => {
    expect(alignIdenticalEntries(['one', 'two'], ['one', 'two edited'])).toEqual([[0, 0]]);
  });

  test('empty input on either side aligns nothing', () => {
    expect(alignIdenticalEntries([], ['a'])).toEqual([]);
    expect(alignIdenticalEntries(['a'], [])).toEqual([]);
  });

  test('indexes are into the arrays as given, so duplicates do not collapse', () => {
    expect(alignIdenticalEntries(['x', 'x'], ['x', 'x'])).toEqual([[0, 0], [1, 1]]);
  });
});

describe('contentSimilarity', () => {
  test('the corrected figure, which is what line comparison could not see', () => {
    expect(contentSimilarity('Revenue grew 10%', 'Revenue grew 12%')).toBeGreaterThan(0.25);
  });

  test('identical vocabulary scores 1, disjoint vocabulary 0', () => {
    expect(contentSimilarity('the steering group met', 'the steering group met')).toBe(1);
    expect(contentSimilarity('alpha bravo', 'charlie delta')).toBe(0);
  });

  test('two empty texts are called identical rather than undefined', () => {
    // 0/0 would be NaN, which silently compares as "not similar".
    expect(contentSimilarity('', '')).toBe(1);
    expect(contentSimilarity('   \n  ', '')).toBe(1);
  });

  test('an empty text against a non-empty one shares nothing', () => {
    expect(contentSimilarity('', 'anything at all')).toBe(0);
  });

  test('case and punctuation do not count, and a repeated word counts once', () => {
    expect(contentSimilarity('Budget, budget; BUDGET!', 'budget')).toBe(1);
  });

  test('it is symmetric and is a proper Jaccard ratio', () => {
    expect(contentSimilarity('a b c d', 'a b')).toBe(contentSimilarity('a b', 'a b c d'));
    expect(contentSimilarity('a b c d', 'a b')).toBe(0.5);
  });
});

describe('compareAnchors', () => {
  test('slide 2 comes before slide 10, which a string sort gets backwards', () => {
    expect(['slide 10', 'slide 2', 'slide 1'].sort(compareAnchors)).toEqual(['slide 1', 'slide 2', 'slide 10']);
  });

  test('different units sort by name, so a deck and a workbook do not interleave by number', () => {
    expect(['sheet 2', 'slide 1'].sort(compareAnchors)).toEqual(['sheet 2', 'slide 1']);
  });

  test('an anchor with no trailing number sorts by name', () => {
    expect(['sheet Summary', 'sheet Budget'].sort(compareAnchors)).toEqual(['sheet Budget', 'sheet Summary']);
  });

  test('a numeric tie-break only applies within one unit', () => {
    expect(compareAnchors('page 2', 'slide 1')).toBeLessThan(0);
    expect(compareAnchors('slide 2', 'slide 2')).toBe(0);
  });

  test('the sort is a total order over a mixed set', () => {
    const anchors = ['slide 10', 'sheet Budget', 'slide 2', 'page 1', 'slide 1', 'sheet Summary'];
    const sorted = [...anchors].sort(compareAnchors);
    expect([...anchors].reverse().sort(compareAnchors)).toEqual(sorted);
  });
});
