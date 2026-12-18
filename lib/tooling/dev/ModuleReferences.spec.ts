/**
 * The specifier reader's self-test: every import form, the unanalysable forms it must report as
 * computed, a `.tsx` fixture, and decoys it must not report. Needs no corpus.
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs';
import { tmpdir }         from 'os';
import { join, relative } from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import * as ts                                                               from 'typescript';
import { computedReferenceComplaint, moduleReferenceOf, moduleReferencesOf } from './ModuleReferences';
import { typeScriptSourceFilesUnder }                                        from './TypeScriptSourceFiles';

describe('the specifier reader', () => {
  /** One fixture rather than six tests, so a form removed from it is visible as a removal. */
  const everyImportForm = [
    'import { Plain } from \'../graph/Plain\';',
    'import type { TypeOnly } from \'../graph/TypeOnly\';',
    'import \'../graph/SideEffect\';',
    'import * as Namespace from "../graph/DoubleQuoted";',
    'const required = require(\'../graph/Required\');',
    'const dynamic = await import(\'../graph/Dynamic\');',
    'const templated = await import(`../graph/NoSubstitution`);',
    'export { Reexported } from \'../graph/Reexported\';',
    'export * from \'../graph/Star\';',
    'export type { TypeReexported } from \'../graph/TypeReexported\';',
    'import {\n  MultiLineImport,\n} from \'../graph/MultiLineImport\';',
    'export {\n  MultiLineExport,\n} from \'../graph/MultiLineExport\';',
    'import { Deeper } from \'../../graph/Deeper\';',
    'import Equals = require(\'../graph/Equals\');',
    'type InTypePosition = import(\'../graph/InTypePosition\').Thing;',
    '// import { InAComment } from \'../graph/InAComment\';',
    'const inAStringLiteral = "import { X } from \'../graph/InAStringLiteral\';";',
    'const inARegexLiteral = /import { X } from \'..\\/graph\\/InARegexLiteral\'/;',
    'export { NoSpecifier };',
    'import AliasedNamespace = Some.Namespace;',
  ].join('\n');
  // Every row's outer quotes are single, so `eslint --fix` cannot turn the double-quoted specifier
  // into a single-quoted one and leave this test no longer covering that form. The last two rows are
  // decoys for `moduleReferenceOf`'s two "not a module reference" returns.

  test('sees every import form, including the six that evaded the regexes', () => {
    const references = moduleReferencesOf(everyImportForm, 'fixture.ts');
    expect(references.literal.map((entry) => entry.specifier)).toEqual([
      '../graph/Plain',
      '../graph/TypeOnly',
      '../graph/SideEffect',
      '../graph/DoubleQuoted',
      '../graph/Required',
      '../graph/Dynamic',
      '../graph/NoSubstitution',
      '../graph/Reexported',
      '../graph/Star',
      '../graph/TypeReexported',
      '../graph/MultiLineImport',
      '../graph/MultiLineExport',
      '../../graph/Deeper',
      '../graph/Equals',
      '../graph/InTypePosition',
    ]);
    expect(references.computed).toEqual([]);
  });

  /** Forms the previous reader returned nothing for. Line numbers are asserted, since failures name them. */
  const everyComputedForm = [
    'const fromAVariable = await import(graphModule);',
    'const fromAConcatenation = await import(\'../graph/\' + suffix);',
    'const fromATemplate = await import(`../graph/${moduleName}`);',
    'const fromRequire = require(graphModule);',
    'const fromAnAwaitedCall = await import(pathOf(\'GraphQuery\'));',
  ].join('\n');

  test('reports a computed specifier instead of silently seeing nothing', () => {
    const references = moduleReferencesOf(everyComputedForm, 'Computed.ts');
    expect(references.literal).toEqual([]);
    expect(references.computed).toEqual([
      { file: 'Computed.ts', expression: 'import(graphModule)', line: 1 },
      { file: 'Computed.ts', expression: 'import(\'../graph/\' + suffix)', line: 2 },
      { file: 'Computed.ts', expression: 'import(`../graph/${moduleName}`)', line: 3 },
      { file: 'Computed.ts', expression: 'require(graphModule)', line: 4 },
      { file: 'Computed.ts', expression: 'import(pathOf(\'GraphQuery\'))', line: 5 },
    ]);
  });

  test('the complaint names the file, the line and the expression', () => {
    const complaints = moduleReferencesOf('const x = 1;\nawait import(graphModule);\n', 'card/Evasion.ts')
      .computed.map(computedReferenceComplaint);
    expect(complaints).toEqual([
      'card/Evasion.ts:2: import(graphModule) — a computed module specifier cannot be checked statically and must not be used here',
    ]);
  });

  test('reports nothing for a file that references no module', () => {
    expect(moduleReferencesOf('export const value = 1;\n', 'fixture.ts')).toEqual({ literal: [], computed: [] });
  });

  /** Under `ScriptKind.TS`, `<Panel>` becomes a type assertion on the `require(…)` and invents an edge. */
  const jsxComponent = [
    'import { Real } from \'../search/Bm25\';',
    'export const panel = <Panel>require(\'../graph/PhantomFromJsxText\')</Panel>;',
    'const late = await import(\'../search/Bm25Util\');',
  ].join('\n');

  test('parses a .tsx file as TSX, so JSX text is not read as a module reference', () => {
    const references = moduleReferencesOf(jsxComponent, 'Component.tsx');
    expect(references.literal.map((entry) => entry.specifier)).toEqual([
      '../search/Bm25',
      '../search/Bm25Util',
    ]);
    expect(references.computed).toEqual([]);
  });

  test('the same source under the wrong script kind would have invented an edge', () => {
    // Proves the fixture is load-bearing: if TS and TSX ever agree here, replace the fixture.
    const asTypeScript = ts.createSourceFile('Component.tsx', jsxComponent, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const specifiers: string[] = [];
    const visit = (node: ts.Node): void => {
      const reference = moduleReferenceOf(node);
      if (reference?.specifier !== undefined) specifiers.push(reference.specifier);
      ts.forEachChild(node, visit);
    };
    visit(asTypeScript);
    expect(specifiers).toContain('../graph/PhantomFromJsxText');
  });
});

describe('the shared file walk', () => {
  /** The walk's load-bearing properties, proved against a built tree since the checkout has no `.tsx` or symlink. */
  const scratchRoot = mkdtempSync(join(tmpdir(), 'vkb-file-walk-'));
  mkdirSync(join(scratchRoot, 'Nested'));
  mkdirSync(join(scratchRoot, 'Excluded'));
  mkdirSync(join(scratchRoot, 'Elsewhere'));
  writeFileSync(join(scratchRoot, 'Top.ts'), 'export const top = 1;\n');
  writeFileSync(join(scratchRoot, 'Notes.md'), 'not source\n');
  writeFileSync(join(scratchRoot, 'Nested', 'Component.tsx'), 'export const nested = 1;\n');
  writeFileSync(join(scratchRoot, 'Excluded', 'Ignored.ts'), 'export const ignored = 1;\n');
  writeFileSync(join(scratchRoot, 'Elsewhere', 'Outside.ts'), 'export const outside = 1;\n');
  symlinkSync(join(scratchRoot, 'Elsewhere'), join(scratchRoot, 'LinkedAway'));

  afterAll(() => {
    // `rmSync` removes a symlink, never its target (which is inside this tree anyway).
    rmSync(scratchRoot, { recursive: true, force: true });
  });

  test('descends, sees both TypeScript extensions, and honours the exclusion set', () => {
    const found = typeScriptSourceFilesUnder(scratchRoot, { excludedEntryNames: new Set(['Excluded']) })
      .map((filePath) => relative(scratchRoot, filePath));
    expect(found).toEqual([
      join('Elsewhere', 'Outside.ts'),
      join('Nested', 'Component.tsx'),
      'Top.ts',
    ]);
  });

  /** Deliberate: `.venv` and `skill/` are reached through symlinks; `Outside.ts` must not appear twice. */
  test('does not descend a symlinked directory', () => {
    const found = typeScriptSourceFilesUnder(scratchRoot).map((filePath) => relative(scratchRoot, filePath));
    expect(found.filter((filePath) => filePath.startsWith('LinkedAway'))).toEqual([]);
    expect(found).toContain(join('Elsewhere', 'Outside.ts'));
  });
});
