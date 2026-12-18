import { describe, expect, test } from 'bun:test';
import { LabelKeyUtil }           from './LabelKeyUtil';

const { compareByCodePoint, normalizeLabelKey } = LabelKeyUtil;

describe('normalizeLabelKey', () => {
  test('a backslash in a filename survives, because off Windows it is part of the name', () => {
    const withBackslash = 'Finance/weird\\name.pdf';
    expect(normalizeLabelKey(withBackslash)).toBe(process.platform === 'win32' ? 'Finance/weird/name.pdf' : withBackslash);
  });

  test('leading and trailing separators are stripped', () => {
    expect(normalizeLabelKey('/Finance/')).toBe('Finance');
    expect(normalizeLabelKey('Finance')).toBe('Finance');
    expect(normalizeLabelKey('///Finance///')).toBe('Finance');
  });

  test('an interior double separator is left alone rather than guessed at', () => {
    expect(normalizeLabelKey('//Finance//Reports//')).toBe('Finance//Reports');
  });

  test('decomposed and precomposed spellings of one name become one key', () => {
    // Escapes, because the two spellings are indistinguishable in an editor.
    const decomposed = 'Cafe\u0301/report.pdf';
    const precomposed = 'Caf\u00e9/report.pdf';
    expect(decomposed).not.toBe(precomposed);
    expect(normalizeLabelKey(decomposed)).toBe(normalizeLabelKey(precomposed));
    expect(normalizeLabelKey(decomposed)).toBe(precomposed);
  });

  test('an empty or separator-only key normalises to nothing, so it never matches the root', () => {
    expect(normalizeLabelKey('')).toBe('');
    expect(normalizeLabelKey('/')).toBe('');
    expect(normalizeLabelKey('///')).toBe('');
  });

  test('it is idempotent, which every caller that stores a normalized key depends on', () => {
    for (const key of ['/Finance/', 'Café/report.pdf', 'a//b', '', 'Finance/weird\\name.pdf']) {
      expect(normalizeLabelKey(normalizeLabelKey(key)), key).toBe(normalizeLabelKey(key));
    }
  });

  test('case is not folded', () => {
    expect(normalizeLabelKey('Finance')).not.toBe(normalizeLabelKey('finance'));
  });
});

describe('compareByCodePoint', () => {
  test('orders by code point, so it does not depend on the machine\'s locale', () => {
    expect(['b', 'A', 'a', 'B', 'Z'].sort(compareByCodePoint)).toEqual(['A', 'B', 'Z', 'a', 'b']);
  });

  test('it disagrees with localeCompare, which is the whole reason it exists', () => {
    expect(compareByCodePoint('a', 'B')).toBeGreaterThan(0);
    expect('a'.localeCompare('B')).toBeLessThan(0);
  });

  test('equal strings compare equal, and the order is total and antisymmetric', () => {
    expect(compareByCodePoint('Finance', 'Finance')).toBe(0);
    const names = ['Étude', 'Zulu', 'alpha', 'Alpha', '0-first', 'ändern'];
    const sorted = [...names].sort(compareByCodePoint);
    expect([...names].reverse().sort(compareByCodePoint)).toEqual(sorted);
    for (const left of names) {
      for (const right of names) {
        // Summed rather than negated, so the pair (0, -0) does not read as a mismatch.
        expect(Math.sign(compareByCodePoint(left, right)) + Math.sign(compareByCodePoint(right, left)), `${left} vs ${right}`).toBe(0);
      }
    }
  });

  test('a prefix sorts before the string that extends it', () => {
    expect(['Finance/Reports', 'Finance'].sort(compareByCodePoint)).toEqual(['Finance', 'Finance/Reports']);
  });
});
