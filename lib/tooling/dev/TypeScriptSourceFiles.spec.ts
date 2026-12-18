/**
 * The shared whole-tree walk, tested on its own: the structural guards that use it keep passing when
 * the walk goes blind, so they cannot catch that themselves. Proved against a scratch tree, since the
 * checkout has no `.tsx`, no symlink outside `.venv`, and no name pair separating a collator from byte order.
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs';
import { tmpdir }                     from 'os';
import { isAbsolute, join, relative } from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import { typeScriptSourceFilesUnder } from './TypeScriptSourceFiles';

/**
 * One tree carrying every property at once, so a change fixing one by breaking another cannot pass.
 *
 * ```
 * Elsewhere/Outside.ts          a real directory, reached by name
 * Excluded/Ignored.ts           a directory the caller's exclusion set names
 * Nested/Component.tsx          the extension this repository has no example of
 * Nested/Deeper/Excluded/…      the exclusion set applies at every depth, not just the top
 * Nested/Deeper/Deep.ts         two levels down, so "recursion" means more than one level
 * LinkedAway -> Elsewhere       a symlinked directory, never descended
 * LinkedFile.ts -> Outside.ts   a symlinked file, which IS yielded (see the test)
 * Excluded.ts                   a FILE whose name is in the exclusion set
 * Zebra.ts / apple.ts           a pair a collator and a byte comparison order differently
 * Notes.md / Data.json          not TypeScript
 * ```
 */
const scratchRoot = mkdtempSync(join(tmpdir(), 'vkb-typescript-source-files-'));
mkdirSync(join(scratchRoot, 'Elsewhere'));
mkdirSync(join(scratchRoot, 'Excluded'));
mkdirSync(join(scratchRoot, 'Nested', 'Deeper', 'Excluded'), { recursive: true });
writeFileSync(join(scratchRoot, 'Top.ts'), 'export const top = 1;\n');
writeFileSync(join(scratchRoot, 'Zebra.ts'), 'export const zebra = 1;\n');
writeFileSync(join(scratchRoot, 'apple.ts'), 'export const apple = 1;\n');
writeFileSync(join(scratchRoot, 'Notes.md'), 'not source\n');
writeFileSync(join(scratchRoot, 'Data.json'), '{}\n');
writeFileSync(join(scratchRoot, 'Excluded.ts'), 'export const excludedFile = 1;\n');
writeFileSync(join(scratchRoot, 'Elsewhere', 'Outside.ts'), 'export const outside = 1;\n');
writeFileSync(join(scratchRoot, 'Excluded', 'Ignored.ts'), 'export const ignored = 1;\n');
writeFileSync(join(scratchRoot, 'Nested', 'Component.tsx'), 'export const component = 1;\n');
writeFileSync(join(scratchRoot, 'Nested', 'Deeper', 'Deep.ts'), 'export const deep = 1;\n');
writeFileSync(join(scratchRoot, 'Nested', 'Deeper', 'Excluded', 'Buried.ts'), 'export const buried = 1;\n');
symlinkSync(join(scratchRoot, 'Elsewhere'), join(scratchRoot, 'LinkedAway'));
symlinkSync(join(scratchRoot, 'Elsewhere', 'Outside.ts'), join(scratchRoot, 'LinkedFile.ts'));

afterAll(() => {
  // `rmSync` removes a symlink, never its target (which is inside this tree anyway).
  rmSync(scratchRoot, { recursive: true, force: true });
});

function walk(options?: Parameters<typeof typeScriptSourceFilesUnder>[1]): string[] {
  return typeScriptSourceFilesUnder(scratchRoot, options).map((filePath) => relative(scratchRoot, filePath));
}

describe('what the walk yields', () => {
  /** An exact list, so a file yielded twice (through a symlink) or silently missing is caught. */
  test('every .ts and .tsx file at every depth, once each, in one deterministic order', () => {
    expect(walk()).toEqual([
      join('Elsewhere', 'Outside.ts'),
      join('Excluded', 'Ignored.ts'),
      'Excluded.ts',
      'LinkedFile.ts',
      join('Nested', 'Component.tsx'),
      join('Nested', 'Deeper', 'Deep.ts'),
      join('Nested', 'Deeper', 'Excluded', 'Buried.ts'),
      'Top.ts',
      'Zebra.ts',
      'apple.ts',
    ]);
  });

  test('recurses more than one level', () => {
    expect(walk()).toContain(join('Nested', 'Deeper', 'Deep.ts'));
  });

  test('opens .tsx, the extension this repository has no example of', () => {
    expect(walk()).toContain(join('Nested', 'Component.tsx'));
  });

  test('leaves anything that is not TypeScript alone', () => {
    const found = walk();
    expect(found).not.toContain('Notes.md');
    expect(found).not.toContain('Data.json');
  });

  test('returns absolute paths, which is what makes the callers\' `relative()` calls meaningful', () => {
    const found = typeScriptSourceFilesUnder(scratchRoot);
    expect(found.length).toBeGreaterThan(0);
    expect(found.every(isAbsolute)).toBe(true);
  });
});

describe('the exclusion set', () => {
  test('skips a directory it names, and its whole subtree', () => {
    const found = walk({ excludedEntryNames: new Set(['Excluded']) });
    expect(found).not.toContain(join('Excluded', 'Ignored.ts'));
    // An exclusion that took the whole walk down would also satisfy the line above.
    expect(found).toContain('Top.ts');
  });

  test('matches at every depth, not only at the top', () => {
    expect(walk({ excludedEntryNames: new Set(['Excluded']) }))
      .not.toContain(join('Nested', 'Deeper', 'Excluded', 'Buried.ts'));
  });

  test('skips a FILE of that name too, which is what the callers\' sets meant', () => {
    // Matched before the entry's type, so a file of that name is excluded too.
    expect(walk({ excludedEntryNames: new Set(['Excluded.ts']) })).not.toContain('Excluded.ts');
  });

  test('excludes nothing when the caller passes no set', () => {
    const found = walk();
    expect(found).toContain(join('Excluded', 'Ignored.ts'));
    expect(found).toContain('Excluded.ts');
  });
});

describe('the ordering', () => {
  /** The guards print offenders in failure messages, which must not differ between machines. */
  test('is byte order, not the host locale\'s collation', () => {
    // 'Z' (0x5A) before 'a' (0x61); every ICU collator folds case and orders them the other way.
    const found = walk();
    // Presence first, since `indexOf` returns -1 for a missing entry.
    expect(found).toContain('Zebra.ts');
    expect(found).toContain('apple.ts');
    expect(found.indexOf('Zebra.ts')).toBeLessThan(found.indexOf('apple.ts'));
    expect('Zebra.ts'.localeCompare('apple.ts')).toBeGreaterThan(0);
  });

  test('expands a directory in place, rather than after the files beside it', () => {
    // Depth-first in name order: `Elsewhere/Outside.ts` comes out before `Top.ts`.
    const found = walk();
    expect(found).toContain(join('Elsewhere', 'Outside.ts'));
    expect(found).toContain('Top.ts');
    expect(found.indexOf(join('Elsewhere', 'Outside.ts'))).toBeLessThan(found.indexOf('Top.ts'));
  });
});

describe('symlinks', () => {
  /** `.venv` and `skill/` are reached through symlinks, and following them scans a tree that is not the source (or loops). */
  test('does not descend a symlinked directory', () => {
    const found = walk();
    expect(found.filter((filePath) => filePath.startsWith('LinkedAway'))).toEqual([]);
    // Once, through the real directory: the link was skipped, the target was reachable.
    expect(found.filter((filePath) => filePath === join('Elsewhere', 'Outside.ts'))).toHaveLength(1);
  });

  test('does yield a symlink to a .ts file, since only descent is refused', () => {
    // `isDirectory()` is false for the link, so a symlinked file is yielded.
    expect(walk()).toContain('LinkedFile.ts');
  });
});
