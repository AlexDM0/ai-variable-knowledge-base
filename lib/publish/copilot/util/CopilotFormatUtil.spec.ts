import { describe, expect, test } from 'bun:test';
import { CopilotFormatUtil }      from './CopilotFormatUtil';

const { chunkIntoBatches, formatByteSize } = CopilotFormatUtil;

describe('chunkIntoBatches', () => {
  test('cuts into runs of the requested size, in order', () => {
    expect(chunkIntoBatches([1, 2, 3, 4, 5, 6], 2)).toEqual([[1, 2], [3, 4], [5, 6]]);
  });

  test('the last run is short rather than padded or dropped', () => {
    expect(chunkIntoBatches([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
  });

  test('a batch larger than the input is one run', () => {
    expect(chunkIntoBatches([1, 2], 12)).toEqual([[1, 2]]);
  });

  test('no input is no runs, not one empty run', () => {
    expect(chunkIntoBatches([], 3)).toEqual([]);
  });

  test('a size of one gives a run per item', () => {
    expect(chunkIntoBatches(['a', 'b'], 1)).toEqual([['a'], ['b']]);
  });

  test('a size below one is refused instead of looping forever', () => {
    expect(() => chunkIntoBatches([1, 2], 0)).toThrow('at least 1');
    expect(() => chunkIntoBatches([1, 2], -3)).toThrow('at least 1');
    expect(() => chunkIntoBatches([1, 2], 2.5)).toThrow('whole number');
  });

  test('it copies rather than aliasing, so a caller cannot edit the input through a batch', () => {
    const items = [{ id: 1 }, { id: 2 }];
    const batches = chunkIntoBatches(items, 1);
    batches[0]!.push({ id: 3 });
    expect(items).toHaveLength(2);
  });
});

describe('formatByteSize', () => {
  test('below a kilobyte it is plain bytes', () => {
    expect(formatByteSize(0)).toBe('0 B');
    expect(formatByteSize(1)).toBe('1 B');
    expect(formatByteSize(1023)).toBe('1023 B');
  });

  test('one decimal below ten of a unit, none at ten and above', () => {
    expect(formatByteSize(1024)).toBe('1.0 kB');
    expect(formatByteSize(1024 * 9.5)).toBe('9.5 kB');
    expect(formatByteSize(1024 * 10)).toBe('10 kB');
    expect(formatByteSize(1024 * 1024 * 12.4)).toBe('12 MB');
  });

  test('it climbs through the units and stops at gigabytes', () => {
    expect(formatByteSize(1024 * 1024)).toBe('1.0 MB');
    expect(formatByteSize(1024 ** 3)).toBe('1.0 GB');
    expect(formatByteSize(1024 ** 4)).toBe('1024 GB');
  });

  test('the boundary between two units lands on the larger one', () => {
    expect(formatByteSize(1024 * 1024 - 1)).toBe('1024 kB');
    expect(formatByteSize(1024 * 1024)).toBe('1.0 MB');
  });
});
