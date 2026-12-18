/**
 * The layout module's contract, and the guard keeping it the only module with that knowledge:
 * `EXTRACTED` is named only by `Paths.ts` and `ExtractionLayout.ts` (`RENDERED` nowhere), and the
 * tree names appear as a string literal nowhere else under `lib/`, `cli/` or the fan-out script.
 * Comments and specs are not scanned. Read with the TypeScript parser, since a regex comment
 * stripper breaks on a string containing `//`.
 */
import { readFileSync }   from 'fs';
import { mkdtemp, rm }    from 'fs/promises';
import { tmpdir }         from 'os';
import { join, relative } from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import ts                             from 'typescript';
import { runScratchCorpusProbe }      from '../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }          from '../tooling/dev/LibraryModule';
import { typeScriptSourceFilesUnder } from '../tooling/dev/TypeScriptSourceFiles';
import {
  EXTRACTION_SIDECAR_BASENAME,
  EXTRACTION_TEXT_BASENAME,
  FULL_TEXT_BASENAME,
  PAGES_DIRECTORY_BASENAME,
  PICTURES_DIRECTORY_BASENAME,
  PREVIOUS_EXTRACTION_PATTERN,
  previousExtractionBasenameFor,
  walkExtractionFolders,
} from './ExtractionLayout';
import { LIB_ROOT, TOOL_ROOT } from './ToolRoot';

const temporaryDirectories: string[] = [];

async function temporaryExtractionTree(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'vkb-extraction-layout-'));
  temporaryDirectories.push(root);
  for (const [relativePath, contents] of Object.entries(files)) await Bun.write(join(root, relativePath), contents);
  return root;
}

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

describe('the names inside a document folder', () => {
  test('are the ones the Python half and the workflow script spell too', () => {
    expect([
      EXTRACTION_TEXT_BASENAME,
      EXTRACTION_SIDECAR_BASENAME,
      FULL_TEXT_BASENAME,
      PICTURES_DIRECTORY_BASENAME,
      PAGES_DIRECTORY_BASENAME,
    ]).toEqual(['text.txt', 'meta.json', 'full.txt', 'pictures', 'pages']);
  });

  test('the predecessor is written and read through one pair', () => {
    expect(previousExtractionBasenameFor(7)).toBe('previous.v7.txt');
    expect(PREVIOUS_EXTRACTION_PATTERN.exec(previousExtractionBasenameFor(7))?.[1]).toBe('7');
    expect(PREVIOUS_EXTRACTION_PATTERN.exec(previousExtractionBasenameFor(12))?.[1]).toBe('12');
    expect(PREVIOUS_EXTRACTION_PATTERN.test(EXTRACTION_TEXT_BASENAME)).toBe(false);
    expect(PREVIOUS_EXTRACTION_PATTERN.test('previous.txt')).toBe(false);
  });
});

describe('walkExtractionFolders', () => {
  test('yields one entry per document folder, sorted, and descends no further', async () => {
    const root = await temporaryExtractionTree({
      'Finance/deck.pptx/text.txt':         'x',
      'Finance/deck.pptx/meta.json':        '{}',
      'Finance/deck.pptx/previous.v3.txt':  'older',
      'Finance/deck.pptx/pages/page-1.png': 'not an image',
      'Finance/deck.pptx/pages/pages.json': '{}',
      'Archive/memo.docx/meta.json':        '{}',
      'Archive/memo.pdf/text.txt':          'y',
      // A directory holding neither is walked through, as a category folder is.
      'Empty/placeholder.txt':              'nothing derived here',
    });
    const found = walkExtractionFolders(root);
    expect(found.map((entry) => entry.relativeDocumentPath)).toEqual(['Archive/memo.docx', 'Archive/memo.pdf', 'Finance/deck.pptx']);
    expect(found.map((entry) => relative(root, entry.folder).split(/[\\/]/).join('/'))).toEqual([
      'Archive/memo.docx',
      'Archive/memo.pdf',
      'Finance/deck.pptx',
    ]);
  });

  test('a root that does not exist is an empty walk, never a throw', async () => {
    const root = await temporaryExtractionTree({});
    expect(walkExtractionFolders(join(root, 'never-synced'))).toEqual([]);
  });
});

describe('finding a folder whose name the filesystem spelled differently', () => {
  /**
   * Asserts the answer's spelling, not a deletion: APFS finds the folder whichever composition is
   * asked, so only the on-disk spelling fails on every platform when the composed search is removed.
   */
  test('answers with the spelling on disk rather than the one it was asked about', async () => {
    const decomposedName = 'Cafe\u0301.pptx';
    const composedName = 'Caf\u00e9.pptx';
    expect(decomposedName.normalize('NFC')).toBe(composedName);
    expect(decomposedName).not.toBe(composedName);

    const probeResult = await runScratchCorpusProbe<{ found: string | null; removed: string | null; folderIsGone: boolean }>(
      { files: { [`kb/_extracted/Finance/${decomposedName}/text.txt`]: 'x' } },
      `
      import { existsSync } from 'fs';
      import { basename } from 'path';
      import {
        existingExtractionFolderFor,
        extractionFolderFor,
        removeExtractionFolder,
      } from ${JSON.stringify(libraryModulePath('platform/ExtractionLayout.ts'))};
      const composedPath = ${JSON.stringify(`Finance/${composedName}`)};
      const found = existingExtractionFolderFor(composedPath);
      const removed = await removeExtractionFolder(composedPath);
      console.log(JSON.stringify({
        found:        found === null ? null : basename(found),
        removed:      removed === null ? null : basename(removed),
        folderIsGone: !existsSync(extractionFolderFor(composedPath)),
      }));
      `,
    );
    expect(probeResult.found).toBe(decomposedName);
    expect(probeResult.removed).toBe(decomposedName);
    expect(probeResult.folderIsGone).toBe(true);
  });

  // Exact-match-first is not asserted: on APFS both spellings are one entry, so it is unobservable here.

  test('refuses a path that escapes the tree, and a symlink standing where the folder should be', async () => {
    const probeResult = await runScratchCorpusProbe<{ escaping: string | null; link: string | null; linkTargetSurvives: boolean }>(
      { files: { 'kb/_extracted/Finance/real.pptx/text.txt': 'x', 'elsewhere/secrets.txt': 'not vkb\'s to delete' } },
      `
      import { existsSync, symlinkSync } from 'fs';
      import { join } from 'path';
      import { existingExtractionFolderFor, removeExtractionFolder } from ${JSON.stringify(libraryModulePath('platform/ExtractionLayout.ts'))};
      const workingDirectory = process.env.VKB_WORK_ROOT;
      symlinkSync(join(workingDirectory, 'elsewhere'), join(workingDirectory, 'kb', '_extracted', 'linked.pptx'));
      const link = existingExtractionFolderFor('linked.pptx');
      await removeExtractionFolder('linked.pptx');
      console.log(JSON.stringify({
        escaping:           existingExtractionFolderFor('../../../elsewhere'),
        link,
        linkTargetSurvives: existsSync(join(workingDirectory, 'elsewhere', 'secrets.txt')),
      }));
      `,
    );
    expect(probeResult.escaping).toBeNull();
    // The symlink is not a folder to act on, and the tree it points at is untouched.
    expect(probeResult.link).toBeNull();
    expect(probeResult.linkTargetSurvives).toBe(true);
  });
});

describe('the exact-spelling lookup, and archiving a text in place', () => {
  /** The folder is spelled composed and asked for decomposed, so only the listing can tell them apart. */
  test('finds a folder only under the spelling it was asked for, and removes nothing else', async () => {
    const decomposedPath = 'Finance/Cafe\u0301.pptx';
    const composedPath = 'Finance/Caf\u00e9.pptx';
    expect(decomposedPath.normalize('NFC')).toBe(composedPath);
    expect(decomposedPath).not.toBe(composedPath);
    const probeResult = await runScratchCorpusProbe<{ exact: string | null; composed: string | null; removed: string | null; survives: boolean }>(
      { files: { [`kb/_extracted/${composedPath}/text.txt`]: 'the live document\'s text' } },
      `
      import { existsSync } from 'fs';
      import { basename } from 'path';
      import { existingExtractionFolderFor, removeExtractionFolder } from ${JSON.stringify(libraryModulePath('platform/ExtractionLayout.ts'))};
      const decomposedPath = ${JSON.stringify(decomposedPath)};
      const exact = existingExtractionFolderFor(decomposedPath, { exactSpelling: true });
      const composed = existingExtractionFolderFor(decomposedPath);
      const removed = await removeExtractionFolder(decomposedPath, { exactSpelling: true });
      console.log(JSON.stringify({
        exact,
        composed: composed === null ? null : basename(composed),
        removed,
        survives: composed !== null && existsSync(composed),
      }));
      `,
    );
    expect(probeResult.exact).toBeNull();
    expect(probeResult.composed).toBe('Caf\u00e9.pptx');
    expect(probeResult.removed).toBeNull();
    expect(probeResult.survives).toBe(true);
  });

  test('archives the text as the version it was current for, and keeps the pictures and pages', async () => {
    const documentPath = 'Finance/Memo.docx';
    const probeResult = await runScratchCorpusProbe<{ archived: boolean; entries: string[]; predecessor: string }>(
      {
        files: {
          [`kb/_extracted/${documentPath}/text.txt`]:          'the text of version three',
          [`kb/_extracted/${documentPath}/meta.json`]:         '{}',
          [`kb/_extracted/${documentPath}/previous.v1.txt`]:   'the text of version one',
          [`kb/_extracted/${documentPath}/full.txt`]:          'the join',
          [`kb/_extracted/${documentPath}/pictures/key.json`]: '{}',
          [`kb/_extracted/${documentPath}/pages/page-1.png`]:  'png',
        },
      },
      `
      import { readdirSync, readFileSync } from 'fs';
      import { join } from 'path';
      import { archiveExtractionText, extractionFolderFor } from ${JSON.stringify(libraryModulePath('platform/ExtractionLayout.ts'))};
      const archived = archiveExtractionText(${JSON.stringify(documentPath)}, 3);
      const folder = extractionFolderFor(${JSON.stringify(documentPath)});
      const entries = readdirSync(folder, { recursive: true }).map(String).sort();
      console.log(JSON.stringify({ archived, entries, predecessor: readFileSync(join(folder, 'previous.v3.txt'), 'utf8') }));
      `,
    );
    expect(probeResult.archived).toBe(true);
    expect(probeResult.entries).toEqual(['full.txt', 'pages', 'pages/page-1.png', 'pictures', 'pictures/key.json', 'previous.v3.txt']);
    expect(probeResult.predecessor).toBe('the text of version three');
  });
});

describe('the three path forms, in a real working directory', () => {
  test('name the folder, refuse one that escapes it, and spell the knowledge-base-relative one', async () => {
    const probeResult = await runScratchCorpusProbe<{
      folder:            string;
      contained:         string | null;
      escaping:          string | null;
      knowledgeRelative: string;
      textFile:          string;
    }>(
      { files: { 'kb/_extracted/Finance/deck.pptx/text.txt': 'x' } },
      `
      import {
        containedExtractionFolderFor,
        extractionFolderFor,
        knowledgeBaseRelativeExtractionFolderFor,
      } from ${JSON.stringify(libraryModulePath('platform/ExtractionLayout.ts'))};
      import { extractionAbsolutePathFor } from ${JSON.stringify(libraryModulePath('content/extraction/ExtractionFiles.ts'))};
      console.log(JSON.stringify({
        folder:            extractionFolderFor('Finance/deck.pptx'),
        contained:         containedExtractionFolderFor('Finance/deck.pptx'),
        escaping:          containedExtractionFolderFor('../../../elsewhere.pptx'),
        knowledgeRelative: knowledgeBaseRelativeExtractionFolderFor('Finance/deck.pptx'),
        textFile:          extractionAbsolutePathFor('Finance/deck.pptx'),
      }));
      `,
    );
    const posix = (path: string) => path.split(/[\\/]/).join('/');
    expect(posix(probeResult.folder).endsWith('kb/_extracted/Finance/deck.pptx')).toBe(true);
    expect(probeResult.contained).not.toBeNull();
    expect(posix(probeResult.contained!)).toBe(posix(probeResult.folder));
    expect(probeResult.escaping).toBeNull();
    expect(probeResult.knowledgeRelative).toBe('_extracted/Finance/deck.pptx');
    expect(posix(probeResult.textFile)).toBe(`${posix(probeResult.folder)}/text.txt`);
  });
});

// ---------------------------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------------------------

const NOT_OUR_SOURCE = new Set(['node_modules', '.git', '.venv', '.claude', 'templates']);

const TEST_FILE = /\.spec\.tsx?$/;

const PATHS_MODULE = join(LIB_ROOT, 'platform', 'Paths.ts');
const LAYOUT_MODULE = join(LIB_ROOT, 'platform', 'ExtractionLayout.ts');
const WORKFLOW_SCRIPT = join(TOOL_ROOT, 'skill', 'process-batch.workflow.js');

const ROOT_IDENTIFIERS = ['EXTRACTED', 'RENDERED'];
const TREE_NAMES = ['_extracted', '_rendered'];

/**
 * The two modules that may write a tree name as a literal, for a directory that does not exist yet
 * (`Init.ts`) or is being retired (`Update.ts`). One literal each, asserted exactly.
 */
const FILES_THAT_MAY_NAME_A_TREE: readonly { readonly path: string; readonly literalCount: number }[] = [
  { path: 'lib/tooling/Init.ts', literalCount: 1 },
  { path: 'lib/tooling/Update.ts', literalCount: 1 },
];

interface SourcePosition {
  file: string;
  line: number;
  text: string;
}

function identifiersAndLiteralsOf(filePath: string): { identifiers: SourcePosition[]; literals: SourcePosition[] } {
  const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const identifiers: SourcePosition[] = [];
  const literals: SourcePosition[] = [];
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) identifiers.push({ file: filePath, line: lineOf(node), text: node.text });
    else if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      node.kind === ts.SyntaxKind.TemplateHead ||
      node.kind === ts.SyntaxKind.TemplateMiddle ||
      node.kind === ts.SyntaxKind.TemplateTail
    ) {
      literals.push({ file: filePath, line: lineOf(node), text: (node as ts.LiteralLikeNode).text });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { identifiers, literals };
}

function scannedSourceFiles(): string[] {
  return typeScriptSourceFilesUnder(TOOL_ROOT, { excludedEntryNames: NOT_OUR_SOURCE }).filter((filePath) => !TEST_FILE.test(filePath));
}

function describeOffenders(offenders: SourcePosition[]): string[] {
  return offenders.map((offender) => `${relative(TOOL_ROOT, offender.file)}:${offender.line} — ${offender.text}`);
}

describe('one module owns the extraction layout', () => {
  test('the scan opens enough files to mean anything', () => {
    // A walk that found nothing would also report no offenders.
    const scanned = scannedSourceFiles();
    expect(scanned.length).toBeGreaterThan(100);
    expect(scanned).toContain(PATHS_MODULE);
    expect(scanned).toContain(LAYOUT_MODULE);
  });

  test('EXTRACTED and RENDERED are named in Paths.ts and ExtractionLayout.ts alone', () => {
    // Positive control: the defining occurrence in `Paths.ts` must be found, or the reader is broken.
    expect(
      identifiersAndLiteralsOf(PATHS_MODULE).identifiers.filter((identifier) => identifier.text === 'EXTRACTED').length,
      'the collector no longer finds EXTRACTED where lib/platform/Paths.ts defines it — the sweep below proves nothing',
    ).toBeGreaterThan(0);

    const offenders: SourcePosition[] = [];
    for (const filePath of scannedSourceFiles()) {
      if (filePath === PATHS_MODULE || filePath === LAYOUT_MODULE) continue;
      offenders.push(...identifiersAndLiteralsOf(filePath).identifiers.filter((identifier) => ROOT_IDENTIFIERS.includes(identifier.text)));
    }
    expect(
      describeOffenders(offenders),
      'Reach a document\'s derived files through lib/platform/ExtractionLayout.ts; the roots themselves stay in lib/platform/Paths.ts.',
    ).toEqual([]);
  });

  test('no module builds a path out of the tree names', () => {
    const exemptPaths = new Set(FILES_THAT_MAY_NAME_A_TREE.map((exemption) => join(TOOL_ROOT, exemption.path)));
    const offenders: SourcePosition[] = [];
    for (const filePath of scannedSourceFiles()) {
      if (filePath === PATHS_MODULE || filePath === LAYOUT_MODULE || exemptPaths.has(filePath)) continue;
      offenders.push(...identifiersAndLiteralsOf(filePath).literals.filter((literal) => TREE_NAMES.some((treeName) => literal.text.includes(treeName))));
    }
    expect(
      describeOffenders(offenders),
      'A string literal naming the extraction tree is a second copy of the layout — derive the path from lib/platform/ExtractionLayout.ts instead.',
    ).toEqual([]);
  });

  test('each exempt module still has exactly the one literal its exemption is for', () => {
    for (const exemption of FILES_THAT_MAY_NAME_A_TREE) {
      const literals = identifiersAndLiteralsOf(join(TOOL_ROOT, exemption.path)).literals.filter((literal) =>
        TREE_NAMES.some((treeName) => literal.text.includes(treeName)),
      );
      expect(describeOffenders(literals).length, `${exemption.path} names a tree in a different number of places than its exemption states`).toBe(
        exemption.literalCount,
      );
    }
  });

  test('the shipped fan-out script derives no path of its own either', () => {
    const { literals } = identifiersAndLiteralsOf(WORKFLOW_SCRIPT);
    // A moved script parses as nothing, and nothing names no tree.
    expect(literals.length, `${WORKFLOW_SCRIPT} parsed to no string literal — the sweep below proves nothing`).toBeGreaterThan(0);

    const offenders = literals.filter((literal) => TREE_NAMES.some((treeName) => literal.text.includes(treeName)));
    expect(
      describeOffenders(offenders),
      'skill/process-batch.workflow.js is handed the paths it needs; it may not spell the extraction tree.',
    ).toEqual([]);
  });
});
