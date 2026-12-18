import { describe, expect, test } from 'bun:test';
import { ContextTextUtil }        from './ContextTextUtil';

const {
  isHighSurrogate, isLowSurrogate, windowEndOffSurrogateBoundary, windowStartOffSurrogateBoundary
} = ContextTextUtil;

const EMOJI = '\u{1F600}';

describe('the surrogate predicates', () => {
  test('know the two halves apart', () => {
    expect(isHighSurrogate(EMOJI.charCodeAt(0))).toBe(true);
    expect(isLowSurrogate(EMOJI.charCodeAt(0))).toBe(false);
    expect(isLowSurrogate(EMOJI.charCodeAt(1))).toBe(true);
    expect(isHighSurrogate(EMOJI.charCodeAt(1))).toBe(false);
  });

  test('the ranges are closed at both ends', () => {
    expect(isHighSurrogate(0xd800)).toBe(true);
    expect(isHighSurrogate(0xdbff)).toBe(true);
    expect(isHighSurrogate(0xdc00)).toBe(false);
    expect(isLowSurrogate(0xdc00)).toBe(true);
    expect(isLowSurrogate(0xdfff)).toBe(true);
    expect(isLowSurrogate(0xe000)).toBe(false);
  });

  test('an ordinary character is neither, and so is NaN from a read past the end', () => {
    expect(isHighSurrogate('a'.charCodeAt(0))).toBe(false);
    expect(isLowSurrogate('a'.charCodeAt(0))).toBe(false);
    // `charCodeAt` past the end is NaN, which makes the clamps safe at the end of a string.
    expect(isHighSurrogate('a'.charCodeAt(9))).toBe(false);
    expect(isLowSurrogate('a'.charCodeAt(9))).toBe(false);
  });
});

describe('the window clamps', () => {
  const text = `ab${EMOJI}cd`; // code units: a b <high> <low> c d

  test('a start landing on the low half moves inwards, past the character', () => {
    expect(windowStartOffSurrogateBoundary(text, 3)).toBe(4);
  });

  test('an end landing after the high half moves inwards, before the character', () => {
    expect(windowEndOffSurrogateBoundary(text, 3)).toBe(2);
  });

  test('a boundary that is already clean is left alone', () => {
    for (const offset of [0, 1, 2, 4, 5, 6]) {
      expect(windowStartOffSurrogateBoundary(text, offset), `start at ${offset}`).toBe(offset);
    }
    for (const offset of [0, 1, 2, 4, 5, 6]) {
      expect(windowEndOffSurrogateBoundary(text, offset), `end at ${offset}`).toBe(offset);
    }
  });

  test('the nudge is inwards, so a clamped window never grows back past its clamp', () => {
    // Only inwards: the window is already clamped to one anchor, and outwards would splice in the neighbour.
    expect(windowStartOffSurrogateBoundary(text, 3)).toBeGreaterThan(3);
    expect(windowEndOffSurrogateBoundary(text, 3)).toBeLessThan(3);
  });

  test('the pair either survives whole or is dropped whole — never half', () => {
    // A lone surrogate serializes to JSON that every parser then rejects.
    for (let start = 0; start <= text.length; start++) {
      for (let end = start; end <= text.length; end++) {
        const clampedStart = windowStartOffSurrogateBoundary(text, start);
        const clampedEnd = windowEndOffSurrogateBoundary(text, end);
        if (clampedEnd < clampedStart) continue;
        const window = text.slice(clampedStart, clampedEnd);
        expect(JSON.parse(JSON.stringify(window)), `[${start}, ${end})`).toBe(window);
        expect([...window].every((character) => !isHighSurrogate(character.charCodeAt(0)) || character.length === 2)).toBe(true);
      }
    }
  });

  test('an offset at or past the end of the string is left alone rather than moved past it', () => {
    expect(windowStartOffSurrogateBoundary(text, text.length)).toBe(text.length);
    expect(windowEndOffSurrogateBoundary(text, 0)).toBe(0);
  });

  test('a lone surrogate already in the text is treated as the half it is', () => {
    const damaged = 'ab\ud83dcd';
    expect(windowEndOffSurrogateBoundary(damaged, 3)).toBe(2);
  });
});
