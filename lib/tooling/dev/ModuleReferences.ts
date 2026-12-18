/**
 * Which modules a TypeScript source file references, as the TypeScript parser sees them — read by
 * `lib/ImportDirection.spec.ts`. A regex misses bare side-effect imports, `require`, `import()` and
 * multi-line re-exports; `preProcessFile` mishandles regex literals and `Bun.Transpiler.scanImports`
 * drops type-only imports.
 *
 * A specifier that cannot be read statically (`import(variable)`, concatenation, a template with a
 * substitution, `require(variable)`) is reported as `computed` rather than skipped, and callers fail
 * on it: an edge nobody can resolve is worse than a forbidden one. Known limit: a loader reached
 * indirectly (`const load = require; load(x)`, `import.meta.require(x)`) is not seen.
 */
import { readFileSync } from 'fs';
import { relative }     from 'path';
import * as ts          from 'typescript';

import { typeScriptSourceFilesUnder } from './TypeScriptSourceFiles';

export interface LiteralModuleReference {
  readonly file:      string;
  readonly specifier: string;
  readonly line:      number;
}

/** A module reference whose specifier is computed; nothing static can say what it loads. */
export interface ComputedModuleReference {
  readonly file:       string;
  readonly expression: string;
  readonly line:       number;
}

export interface ModuleReferences {
  readonly literal:  LiteralModuleReference[];
  readonly computed: ComputedModuleReference[];
}

/**
 * A `.tsx` file must be parsed as TSX: under TS, `<Panel>require('x')</Panel>` becomes a type
 * assertion on a real call and invents a module reference.
 */
function scriptKindFor(fileName: string): ts.ScriptKind {
  return fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

/**
 * Whether `node` loads a module. `undefined`: not a module reference. A `specifier` of `undefined`:
 * a module reference whose specifier could not be read. Exported so the spec can drive the walk
 * under the wrong script kind.
 */
export function moduleReferenceOf(node: ts.Node): { specifier: string | undefined } | undefined {
  if (ts.isImportDeclaration(node)) return { specifier: literalTextOf(node.moduleSpecifier) };
  if (ts.isExportDeclaration(node)) {
    const { moduleSpecifier } = node;
    return moduleSpecifier === undefined ? undefined : { specifier: literalTextOf(moduleSpecifier) };
  }
  if (ts.isImportEqualsDeclaration(node)) {
    return ts.isExternalModuleReference(node.moduleReference)
      ? { specifier: literalTextOf(node.moduleReference.expression) }
      : undefined;
  }
  if (ts.isImportTypeNode(node)) {
    return { specifier: ts.isLiteralTypeNode(node.argument) ? literalTextOf(node.argument.literal) : undefined, };
  }
  if (ts.isCallExpression(node)) {
    const callsAModuleLoader = node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require');
    if (!callsAModuleLoader) return undefined;
    const firstArgument = node.arguments[0];
    return { specifier: firstArgument === undefined ? undefined : literalTextOf(firstArgument) };
  }
  return undefined;
}

/** The text of a string literal (including a substitution-free template), or `undefined`. */
function literalTextOf(node: ts.Node): string | undefined {
  return ts.isStringLiteralLike(node) ? node.text : undefined;
}

/** One line, so a multi-line call still reads as a single entry in a failure list. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Every module `source` references, in source order, split into literal and computed specifiers. */
export function moduleReferencesOf(source: string, fileNameForDiagnostics: string): ModuleReferences {
  const literal: LiteralModuleReference[] = [];
  const computed: ComputedModuleReference[] = [];
  const parsed = ts.createSourceFile(
    fileNameForDiagnostics,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(fileNameForDiagnostics),
  );
  const visit = (node: ts.Node): void => {
    const reference = moduleReferenceOf(node);
    if (reference !== undefined) {
      const line = ts.getLineAndCharacterOfPosition(parsed, node.getStart(parsed)).line + 1;
      if (reference.specifier !== undefined) {
        literal.push({ file: fileNameForDiagnostics, specifier: reference.specifier, line });
      } else {
        computed.push({ file: fileNameForDiagnostics, expression: oneLine(node.getText(parsed)), line });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return { literal, computed };
}

/** Every module reference a TypeScript file under `directory` makes, `file` relative to `directory`. */
export function moduleReferencesUnder(directory: string): ModuleReferences {
  const literal: LiteralModuleReference[] = [];
  const computed: ComputedModuleReference[] = [];
  for (const filePath of typeScriptSourceFilesUnder(directory)) {
    const references = moduleReferencesOf(readFileSync(filePath, 'utf8'), relative(directory, filePath));
    literal.push(...references.literal);
    computed.push(...references.computed);
  }
  return { literal, computed };
}

/** What a computed reference prints when it fails a rule: the file, the line, and the expression. */
export function computedReferenceComplaint(reference: ComputedModuleReference): string {
  return `${reference.file}:${reference.line}: ${reference.expression} — a computed module specifier`
    + ' cannot be checked statically and must not be used here';
}

/** The sentence a guard attaches to its computed-specifier assertion, so all of them say it once. */
export const COMPUTED_SPECIFIER_EXPLANATION = 'A module reference assembled at run time is invisible'
  + ' to this check, to tsc, and to any bundler or import rewriter — so the rule cannot be audited'
  + ' across it. Spell the specifier as a literal.';
