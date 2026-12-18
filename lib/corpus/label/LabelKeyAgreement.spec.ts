/**
 * The Labels tab and the pipeline must key a document the same way: a second copy of the normaliser
 * once drifted (it converted backslashes off Windows, where they are legal filename characters) and
 * silently kept an IGNORED document in the corpus. This suite keeps that copy from coming back.
 */
import { existsSync, readFileSync }   from 'fs';
import { join, relative }             from 'path';
import { describe, expect, test }     from 'bun:test';
import { LIB_ROOT }                   from '../../platform/ToolRoot';
import { typeScriptSourceFilesUnder } from '../../tooling/dev/TypeScriptSourceFiles';
import { isSkippableDocumentName }    from '../SourceLabels';
import { LabelKeyUtil }               from '../util/LabelKeyUtil';

const { compareByCodePoint, normalizeLabelKey } = LabelKeyUtil;

const CORPUS_DIRECTORY = join(LIB_ROOT, 'corpus');

/**
 * The page modules under `lib/ui/web/` that hold label keys exactly as the state route spells them
 * and must never re-spell one.
 */
const PAGE_DIRECTORY = join(LIB_ROOT, 'ui', 'web');
const PAGE_MODULES_HOLDING_LABEL_KEYS = [
  join(PAGE_DIRECTORY, 'LabelTree.ts'),
  join(PAGE_DIRECTORY, 'LabelTreeViewport.tsx'),
  join(PAGE_DIRECTORY, 'UseStagedLabels.ts'),
];

/** A key re-spelled in the page: a Unicode normalisation or the normaliser itself. Matched on raw source, comments included. */
const KEY_RESPELLING = /\.normalize\(|\bnormalizeLabelKey\s*[:=(]|function\s+normalizeLabelKey\b/;

/** The one module allowed to spell a label key, relative to `lib/corpus/`. */
const SOLE_NORMALIZER_FILE = 'util/LabelKeyUtil.ts';

/** The shared index builders the label routes must call rather than reimplement, one per axis. */
const SHARED_INDEX_CALLS_REQUIRED_IN_THE_ROUTES = ['normalizedLabelIndex(sourceLabels)', 'normalizedReliabilityIndex(sourceLabels)'];

/**
 * A second index builder in the routes: a named function declaration, or a `const`/`let`/`var` bound
 * directly to an arrow or `function` expression, whose name has `label`/`reliability` followed by
 * `Index`. The arrow alternative demands the `=>`, so a parenthesised expression is not a match.
 * Known limits: a builder named otherwise, returned by a call, written inline, with a single
 * unparenthesised parameter, or with a `)` inside its parameter list. It is a tripwire, not a proof.
 */
const SECOND_INDEX_BUILDER = /(?:function\s+|(?:const|let|var)\s+)\w*(?:[lL]abel|[rR]eliability)Index\w*\s*(?:\(|=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>))/;

/** Production sources only: this spec quotes the drifted copy and would find itself. */
function corpusSourcesByRelativePath(): Map<string, string> {
  const sources = new Map<string, string>();
  for (const absolutePath of typeScriptSourceFilesUnder(CORPUS_DIRECTORY)) {
    if (absolutePath.includes('.spec.')) continue;
    sources.set(relative(CORPUS_DIRECTORY, absolutePath).split('\\').join('/'), readFileSync(absolutePath, 'utf8'));
  }
  return sources;
}

/** The drifted copy's signature: a backslash converted unconditionally, whatever the function is called. */
const UNCONDITIONAL_BACKSLASH_CONVERSION = /\.replace\(\s*\/\\\\\/g\s*,\s*['"`]\/['"`]\s*\)|\.split\(\s*['"`]\\\\['"`]\s*\)\s*\.join\(\s*['"`]\/['"`]\s*\)/;

describe('label keys are normalised in exactly one place', () => {
  test('a backslash in a filename survives, because off Windows it is part of the name', () => {
    const withBackslash = 'Finance/weird\\name.pdf';
    expect(normalizeLabelKey(withBackslash)).toBe(process.platform === 'win32' ? 'Finance/weird/name.pdf' : withBackslash);
  });

  test('the spellings that mean the same folder collapse to one key', () => {
    expect(normalizeLabelKey('/Finance/')).toBe('Finance');
    expect(normalizeLabelKey('Finance')).toBe('Finance');
    expect(normalizeLabelKey('//Finance//Reports//')).toBe('Finance//Reports');
    expect(normalizeLabelKey('Café/report.pdf')).toBe('Café/report.pdf');
  });

  test('an empty or separator-only key normalises to nothing, and is dropped rather than matching the root', () => {
    expect(normalizeLabelKey('')).toBe('');
    expect(normalizeLabelKey('/')).toBe('');
    expect(normalizeLabelKey('///')).toBe('');
  });
});

/** A source scan is the only instrument that can see a second copy that should not exist. */
describe('the normalizer has exactly one definition, and deleting the copy stays done', () => {
  test('the scan reaches enough of lib/corpus/ for its silence to mean anything', () => {
    // Floor, so a scan of nothing cannot pass.
    const sources = corpusSourcesByRelativePath();
    expect(sources.size).toBeGreaterThan(10);
    expect([...sources.keys()]).toContain(SOLE_NORMALIZER_FILE);
    expect([...sources.keys()]).toContain('label/server/LabelRoutes.ts');
  });

  test('only LabelKeyUtil.ts defines a label-key normalizer', () => {
    const definers = [...corpusSourcesByRelativePath()]
      .filter(([, source]) => /function\s+normalizeLabelKey\b|normalizeLabelKey\s*[:=]\s*(\(|function)/.test(source))
      .map(([relativePath]) => relativePath);
    expect(definers).toEqual([SOLE_NORMALIZER_FILE]);
  });

  test('nothing under lib/corpus/, nor any module of the page, converts a backslash unconditionally', () => {
    const offenders = [...corpusSourcesByRelativePath()]
      .filter(([, source]) => UNCONDITIONAL_BACKSLASH_CONVERSION.test(source))
      .map(([relativePath]) => relativePath);

    // The whole page folder: a helper that keys a document can be written in any module.
    const pageModules = typeScriptSourceFilesUnder(PAGE_DIRECTORY);
    expect(pageModules.length, 'the page walk found its modules at all').toBeGreaterThan(10);
    for (const pageModulePath of pageModules) {
      if (UNCONDITIONAL_BACKSLASH_CONVERSION.test(readFileSync(pageModulePath, 'utf8'))) {
        offenders.push(relative(LIB_ROOT, pageModulePath).split('\\').join('/'));
      }
    }

    expect(offenders.sort()).toEqual([]);
  });

  test('the page modules that hold a label key never re-spell one', () => {
    const offenders = PAGE_MODULES_HOLDING_LABEL_KEYS
      .filter((modulePath) => KEY_RESPELLING.test(readFileSync(modulePath, 'utf8')))
      .map((modulePath) => relative(LIB_ROOT, modulePath).split('\\').join('/'));
    expect(offenders).toEqual([]);
  });

  test('the re-spelling pattern matches each form it claims, and leaves the wire conversion alone', () => {
    // An empty category proves nothing by counting offences, so the pattern is handed one of each form.
    const caught = [
      'const key = node.path.normalize(\'NFC\');',
      'const normalizeLabelKey = (path) => path.replace(/^\\/+/, \'\');',
      'function normalizeLabelKey(path) {',
      'staged.set(normalizeLabelKey(path), label);',
    ];
    for (const respelling of caught) {
      expect(KEY_RESPELLING.test(respelling), `a re-spelling written as \`${respelling}\` walks past the guard`).toBe(true);
    }
    const allowed = [
      'staged.set(node.path, label);',
      'labels: labelsRecordForServer(state.labels),',
      'const entries = labelsMapFromServerRecord(record);',
    ];
    for (const correct of allowed) {
      expect(KEY_RESPELLING.test(correct), `\`${correct}\` is correct code and must not be flagged`).toBe(false);
    }
  });

  test('the page modules this guard names are still there to be read', () => {
    // Named by path, and no compiler sees it: a rename would silently turn this into a read of nothing.
    for (const modulePath of PAGE_MODULES_HOLDING_LABEL_KEYS) {
      expect(existsSync(modulePath), `${modulePath} is read by name and must exist`).toBe(true);
    }
  });

  test('the label routes resolve through the pipeline\'s own index rather than building one', () => {
    const labelRoutes = corpusSourcesByRelativePath().get('label/server/LabelRoutes.ts') ?? '';
    // They must ask for the shared index...
    for (const sharedIndexCall of SHARED_INDEX_CALLS_REQUIRED_IN_THE_ROUTES) expect(labelRoutes).toContain(sharedIndexCall);
    // ...and must not have grown a second builder of its own, for either axis.
    expect(SECOND_INDEX_BUILDER.test(labelRoutes)).toBe(false);
  });

  /** The sweep above finds nothing today, so the classifier is handed one declaration of each shape. */
  test('the second-builder pattern matches each shape it claims, and leaves the correct code alone', () => {
    const caught = [
      'function labelIndexOf(sourceLabels) {',
      'const reliabilityIndexFor = (path) => new Map();',
      'let labelIndexBuilder = function (sourceLabels) {',
      'var reliabilityIndex = async (sourceLabels) => new Map();',
    ];
    for (const declaration of caught) {
      expect(SECOND_INDEX_BUILDER.test(declaration), `a second builder written as \`${declaration}\` walks past the guard`).toBe(true);
    }
    const allowed = [
      // Binding the shared builder's result, which is the correct thing to write.
      'const labelIndex = normalizedLabelIndex(sourceLabels);',
      'const reliabilityIndex = normalizedReliabilityIndex(sourceLabels);',
      // Calling one, in an expression rather than a declaration.
      'return normalizedLabelIndex(sourceLabels).get(key);',
      // Binding out of a parenthesised expression, which is not a parameter list.
      'const labelIndex = (await currentLabels()).index;',
      'const reliabilityIndex = (await currentLabels()).reliability;',
      'let labelIndexEntries = (sourceLabels.reliability ?? {});',
    ];
    for (const declaration of allowed) {
      expect(SECOND_INDEX_BUILDER.test(declaration), `\`${declaration}\` is correct code and must not be flagged`).toBe(false);
    }
  });
});

describe('the document-scope rules have one definition', () => {
  test('py/sync.py\'s skip list is applied the same way wherever it is asked', () => {
    for (const skipped of ['.DS_Store', '.hidden', '~$report.docx', '.vkb']) {
      expect(isSkippableDocumentName(skipped), `${skipped} must be skipped`).toBe(true);
    }
    for (const kept of ['report.docx', 'Finance', 'a~$b.docx', 'weird\\name.pdf']) {
      expect(isSkippableDocumentName(kept), `${kept} must be kept`).toBe(false);
    }
  });

  test('ordering is by code point, so it does not depend on the machine\'s locale', () => {
    const sorted = ['b', 'A', 'a', 'B', 'Z'].sort(compareByCodePoint);
    expect(sorted).toEqual(['A', 'B', 'Z', 'a', 'b']);
  });
});
