/**
 * Two guards over what `grep` and the compiler cannot see: (1) every path the documentation and
 * source comments name — rooted (`py/sync.py`), relative (`../lib/…`) or bare (`sync.py`) — exists;
 * (2) no text file carries a NUL byte, which makes `grep -r` skip it silently. A broken reference is
 * reported, never repaired: repointing it and restoring the file are indistinguishable from here.
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { dirname, join, relative }             from 'path';
import { describe, expect, test }              from 'bun:test';
import { TOOL_ROOT }                           from './platform/ToolRoot';
import { typeScriptSourceFilesUnder }          from './tooling/dev/TypeScriptSourceFiles';

/**
 * `docs/decisions.md` is a dated decision log whose paths are as-of-then by design, so it is exempt
 * by name. Everything else that is acted on — the backlog and the design documents included — is
 * scanned.
 */
const SCANNED_ROOT_FILES = [
  'README.md', 'CLAUDE.md', 'setup.sh', 'setup.ps1', 'package.json', 'tsconfig.json', 'eslint.config.js',
];

const DOCUMENTS_EXEMPT_BY_NAME = ['docs/decisions.md'];

/** Discovered rather than listed, so a new subfolder `CLAUDE.md` is covered the day it is written. */
const FOLDERS_WITH_SUBFOLDER_INSTRUCTIONS = ['lib', 'cli'];

/**
 * The browser asset folder is scanned as code too, so the bare-name rule would read a property access
 * ending in `.ts` as a module; the page's code destructures such fields instead.
 */
const SCANNED_DOCUMENTATION_DIRECTORIES = [
  // `docs/images/` files are link targets, existence-checked when named but never read.
  { directory: 'docs',          recursive: true,  extensions: ['.md', '.html'] },
  { directory: 'py',            recursive: false, extensions: ['.py'] },
  { directory: 'skill',         recursive: true,  extensions: ['.md', '.js', '.sh'] },
  { directory: 'lib/ui/web',    recursive: false, extensions: ['.js', '.ts', '.tsx', '.css', '.html'] },
] as const;

function filesUnder(directory: string, recursive: boolean, extensions: readonly string[]): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(TOOL_ROOT, directory), { withFileTypes: true }).sort((left, right) => (left.name < right.name ? -1 : 1))) {
    const repositoryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (recursive) found.push(...filesUnder(repositoryPath, recursive, extensions));
      continue;
    }
    if (extensions.some((extension) => entry.name.endsWith(extension))) found.push(repositoryPath);
  }
  return found;
}

/** At any depth: `lib/corpus/label/CLAUDE.md` sits two levels under `lib/`. */
function subfolderInstructionsUnder(parentFolder: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(TOOL_ROOT, parentFolder), { withFileTypes: true }).sort((left, right) => (left.name < right.name ? -1 : 1))) {
    if (!entry.isDirectory()) continue;
    const subfolder = join(parentFolder, entry.name);
    const instructions = join(subfolder, 'CLAUDE.md');
    if (fileExists(join(TOOL_ROOT, instructions))) found.push(instructions);
    found.push(...subfolderInstructionsUnder(subfolder));
  }
  return found;
}

function documentationFiles(): string[] {
  const files = [...SCANNED_ROOT_FILES];

  for (const parentFolder of FOLDERS_WITH_SUBFOLDER_INSTRUCTIONS) {
    files.push(...subfolderInstructionsUnder(parentFolder));
  }

  for (const { directory, recursive, extensions } of SCANNED_DOCUMENTATION_DIRECTORIES) {
    files.push(...filesUnder(directory, recursive, extensions));
  }

  return files.filter((file) => !DOCUMENTS_EXEMPT_BY_NAME.includes(file));
}

/** `design-documents` no longer exists; kept so a stale citation starting with it still fails. */
const REPOSITORY_DIRECTORIES = ['lib', 'cli', 'py', 'skill', 'templates', 'docs', 'design-documents'];

const SOURCE_EXTENSIONS = ['ts', 'tsx', 'js', 'mjs', 'cjs', 'py', 'css', 'html', 'json', 'md', 'tmpl', 'sh', 'ps1', 'svg', 'png'];

const EXTENSION_ALTERNATION = SOURCE_EXTENSIONS.join('|');

/**
 * A repo-rooted path. The lookbehind stops `mylib/foo.ts` or `~/.claude/skills/vkb/SKILL.md` from
 * matching on their tails, and a `*` glob cannot match.
 */
const ROOTED_PATH_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_./-])(?:${REPOSITORY_DIRECTORIES.join('|')})/[A-Za-z0-9_@.\\-/]*[A-Za-z0-9_-]\\.(?:${EXTENSION_ALTERNATION})(?![A-Za-z0-9])`,
  'g',
);

const RELATIVE_PATH_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_.])\\.\\.?/[A-Za-z0-9_@.\\-/]*[A-Za-z0-9_-]\\.(?:${EXTENSION_ALTERNATION})(?![A-Za-z0-9])`,
  'g',
);

/**
 * A bare module name. Limited to `.ts`/`.tsx`/`.py` because vkb writes other extensions into a corpus
 * (`INDEX.md`, `bm25.json`), a namespace this guard cannot tell apart. Known gap, left open on
 * purpose: a partially-rooted citation (`arguments/ArgumentParser.ts`) is seen by neither pattern.
 */
const BARE_MODULE_NAME_PATTERN = /(?<![A-Za-z0-9_@.\-/])[A-Za-z0-9_@-]+(?:\.[A-Za-z0-9_@-]+)*\.(?:ts|tsx|py)(?![A-Za-z0-9])/g;

interface DocumentedPathReference {
  path:      string;
  document:  string;
  /** Exactly as written, which is what a person has to search for to fix it. */
  asWritten: string;
}

/**
 * Documented paths that do not exist and could not be resolved confidently: deferred questions, not
 * pardons. Exact in both directions.
 */
const UNRESOLVED_DOCUMENTED_PATHS: readonly string[] = [];

/**
 * Paths a design names on purpose for a file not built yet. Exact in both directions: an entry that
 * starts existing, or that no document names any more, fails.
 */
const PROPOSED_PATHS_NOT_YET_BUILT: readonly string[] = [
  'lib/corpus/Confluence.ts',
  'lib/corpus/Confluence.spec.ts',
  'py/make_confluence_fixture.py',
];

function fileExists(absolutePath: string): boolean {
  try {
    return statSync(absolutePath).isFile();
  } catch {
    return false;
  }
}

/** Through `fs`, because `grep -r` drops a file containing a NUL. */
function readTextFile(absolutePath: string): string {
  return readFileSync(absolutePath, 'utf8');
}

function documentedPathReferences(): DocumentedPathReference[] {
  const references: DocumentedPathReference[] = [];

  for (const document of documentationFiles()) {
    const text = readTextFile(join(TOOL_ROOT, document));

    for (const match of text.matchAll(ROOTED_PATH_PATTERN)) {
      references.push({ path: match[0], document, asWritten: match[0] });
    }

    for (const match of text.matchAll(RELATIVE_PATH_PATTERN)) {
      // `join` normalises the `..` segments away, so this lands on a repo-relative path.
      const resolved = relative(TOOL_ROOT, join(TOOL_ROOT, dirname(document), match[0]));
      // A `../../..`-style path that climbs out of the checkout is not a claim about this repo.
      if (resolved.startsWith('..')) continue;
      references.push({ path: resolved, document, asWritten: match[0] });
    }
  }

  return references;
}

/** The bare module names the documentation cites, paired with the document citing each. */
function bareModuleReferences(): { name: string, document: string }[] {
  const references: { name: string, document: string }[] = [];
  for (const document of documentationFiles()) {
    const text = readTextFile(join(TOOL_ROOT, document));
    // The pattern's lookbehind already rejects rooted and relative spellings.
    for (const match of text.matchAll(BARE_MODULE_NAME_PATTERN)) {
      references.push({ name: match[0], document });
    }
  }
  return references;
}

/** Untracked files count too: `grep -r` reads a file the moment it is on disk. */
function trackedAndUntrackedPaths(): string[] {
  const listing = Bun.spawnSync(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: TOOL_ROOT });
  expect(listing.exitCode, 'git ls-files must succeed').toBe(0);

  const paths = new TextDecoder().decode(listing.stdout).split('\0').filter((path) => path.length > 0);
  return [...new Set(paths)];
}

/** A bare citation names a module, not a location, so it only has to exist somewhere. */
function repositoryFileNames(): Set<string> {
  return new Set(trackedAndUntrackedPaths().map((path) => path.slice(path.lastIndexOf('/') + 1)));
}

function describeReference(reference: DocumentedPathReference): string {
  return reference.asWritten === reference.path
    ? `${reference.document} names ${reference.path}`
    : `${reference.document} names ${reference.asWritten} (= ${reference.path})`;
}

describe('paths named in the documentation', () => {
  const references = documentedPathReferences();

  test('the scan finds documentation, and finds paths in it', () => {
    // Prove the scan found something before asserting anything about what it did not find.
    const documents = documentationFiles();
    expect(documents).toContain('README.md');
    expect(documents).toContain('CLAUDE.md');
    expect(documents).toContain('lib/publish/copilot/CLAUDE.md');
    expect(documents).toContain('lib/corpus/label/CLAUDE.md');
    expect(documents).toContain('docs/vkb-copilot-explainer.html');
    expect(documents).toContain('docs/design/copilot-bridge.md');
    expect(documents).toContain('docs/backlog.md');
    expect(documents).toContain('skill/SKILL.md');
    expect(documents).toContain('py/sync.py');
    expect(documents).toContain('skill/agents/vkb-document.md');
    expect(documents).toContain('skill/check-workflow-syntax.sh');
    expect(documents).toContain('lib/ui/web/LabelTree.ts');
    expect(documents).toContain('lib/ui/web/Theme.css');
    expect(documents).toContain('lib/ui/web/OpenPage.html');
    expect(documents).toContain('setup.sh');

    const distinctPaths = new Set(references.map((reference) => reference.path));
    expect(distinctPaths.size).toBeGreaterThan(40);
    // One of each shape, so a pattern that quietly stopped matching one of them is caught.
    expect(distinctPaths).toContain('py/sync.py');            // rooted, from prose
    expect(distinctPaths).toContain('templates/CLAUDE.md.tmpl'); // two dots in the file name
    expect(distinctPaths).toContain('lib/content/extraction/Anchors.ts');
    expect(distinctPaths).toContain('lib/ui/web/Theme.css');
  });

  test('historical records are out of scope, by name', () => {
    const documents = documentationFiles();
    expect(fileExists(join(TOOL_ROOT, 'docs/decisions.md'))).toBe(true);
    expect(documents).not.toContain('docs/decisions.md');
    for (const exemptDocument of DOCUMENTS_EXEMPT_BY_NAME) {
      expect(fileExists(join(TOOL_ROOT, exemptDocument))).toBe(true);
    }
    // Asserted absent so a restore is a decision.
    expect(fileExists(join(TOOL_ROOT, 'FINDINGS.md'))).toBe(false);
    expect(fileExists(join(TOOL_ROOT, 'DECISIONS.md'))).toBe(false);
    expect(fileExists(join(TOOL_ROOT, 'IMPROVEMENTS.md'))).toBe(false);
    expect(documents).toContain('docs/design/copilot-bridge.md');
    expect(documents).toContain('docs/design/confluence-support.md');
    expect(documents).toContain('docs/design/dense-retrieval.md');
    expect(documents).toContain('docs/backlog.md');
  });

  test('every documented source path exists', () => {
    const broken = references
      .filter((reference) => !fileExists(join(TOOL_ROOT, reference.path)))
      .filter((reference) => !UNRESOLVED_DOCUMENTED_PATHS.includes(reference.path))
      .filter((reference) => !PROPOSED_PATHS_NOT_YET_BUILT.includes(reference.path))
      .map(describeReference)
      .sort();

    expect(broken).toEqual([]);
  });

  test('every bare module name in the documentation exists', () => {
    const bareReferences = bareModuleReferences();
    expect(bareReferences.length).toBeGreaterThan(40);
    // An anchor outside `lib/`, which no reorganisation of `lib/` can rename.
    expect(bareReferences.map((reference) => reference.name)).toContain('sync.py');

    const fileNames = repositoryFileNames();
    const broken = [...new Set(
      bareReferences
        .filter((reference) => !fileNames.has(reference.name))
        .map((reference) => `${reference.document} names ${reference.name}`),
    )].sort();

    // A corpus artifact name here means the extension list is wrong, not the reference.
    expect(broken).toEqual([]);
  });

  test('nothing on the unresolved list has quietly come back', () => {
    const resurrected = UNRESOLVED_DOCUMENTED_PATHS
      .filter((documentedPath) => fileExists(join(TOOL_ROOT, documentedPath)));
    expect(resurrected).toEqual([]);

    const stillNamed = new Set(references.map((reference) => reference.path));
    const unnamed = UNRESOLVED_DOCUMENTED_PATHS.filter((documentedPath) => !stillNamed.has(documentedPath));
    expect(unnamed).toEqual([]);
  });

  test('nothing on the proposed list has been built, and every entry is still proposed', () => {
    const built = PROPOSED_PATHS_NOT_YET_BUILT.filter((proposedPath) => fileExists(join(TOOL_ROOT, proposedPath)));
    expect(
      built,
      'A proposed path now exists — the feature was built, so its design names real modules and the exemption must go.',
    ).toEqual([]);

    const stillProposed = new Set(references.map((reference) => reference.path));
    const orphaned = PROPOSED_PATHS_NOT_YET_BUILT.filter((proposedPath) => !stillProposed.has(proposedPath));
    expect(
      orphaned,
      'No document proposes this path any more — the exemption is excusing nothing.',
    ).toEqual([]);
  });
});

/** Files allowed to contain a NUL byte, each with an assertion naming its sentinel. None today. */
const FILES_ALLOWED_TO_CONTAIN_NUL_BYTES: string[] = [];

/** Extensions whose files are genuinely binary, and whose NULs mean nothing. */
const BINARY_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.ico', '.pdf', '.zip', '.woff', '.woff2', '.ttf', '.otf', '.docx', '.pptx', '.xlsx'];

/** Only what is on disk: a tracked path can be listed while deleted in the working tree. */
function repositoryTextFiles(): string[] {
  return trackedAndUntrackedPaths()
    .filter((path) => !BINARY_EXTENSIONS.some((extension) => path.toLowerCase().endsWith(extension)))
    .filter((path) => fileExists(join(TOOL_ROOT, path)));
}

describe('files invisible to grep', () => {
  test('no file contains a NUL byte except the ones that say why', () => {
    const textFiles = repositoryTextFiles();
    // Matters most here, because the expected answer is the empty list.
    expect(textFiles.length).toBeGreaterThan(50);
    expect(textFiles).toContain('lib/DocumentedPaths.spec.ts');

    const filesContainingNul = textFiles
      .filter((path) => readFileSync(join(TOOL_ROOT, path)).includes(0))
      .sort();

    expect(
      filesContainingNul,
      'A text file in this repository contains a NUL byte. `grep -r` classifies such a file as binary and '
      + 'skips it silently — no warning, no exit code — so repo-wide searches, audits and codemods '
      + 'will not see it. Use `grep -a`, `git grep`, or a Bun/Node scan on that file. If the NUL is '
      + 'deliberate and load-bearing, add the file to FILES_ALLOWED_TO_CONTAIN_NUL_BYTES with the '
      + 'reason it is there.',
    ).toEqual([...FILES_ALLOWED_TO_CONTAIN_NUL_BYTES].sort());
  });

  // Restore a per-file sentinel test with the first entry that goes back on the NUL list.
});

/** The same existence rule applied to paths named in `lib/` and `cli/` source comments. */
const SOURCE_COMMENT_DIRECTORIES = ['lib', 'cli'];

/**
 * Source-comment paths that deliberately do not exist — constructed examples and historical
 * references — per file. Exact in both directions.
 */
/** Excluded from its own scan: it names every exempted path by construction. */
const THIS_SUITE_FILE = 'lib/DocumentedPaths.spec.ts';

const DELIBERATELY_ABSENT_SOURCE_PATHS: ReadonlyMap<string, readonly string[]> = new Map([
  // A constructed edge, a file that deliberately does not exist, and where an assertion moved from.
  ['lib/ImportDirection.spec.ts',           ['lib/CLAUDE.md', 'lib/a/B.ts', 'lib/knowledge/CardGraphStratification.spec.ts']],
]);

function sourceFilesNamingPaths(): string[] {
  const found: string[] = [];
  for (const directory of SOURCE_COMMENT_DIRECTORIES) {
    for (const absolutePath of typeScriptSourceFilesUnder(join(TOOL_ROOT, directory))) {
      const repositoryPath = relative(TOOL_ROOT, absolutePath);
      if (repositoryPath === THIS_SUITE_FILE) continue;
      found.push(repositoryPath);
    }
  }
  return found.sort();
}

describe('paths named in source comments', () => {
  test('the scan reaches enough source files for its silence to mean anything', () => {
    const files = sourceFilesNamingPaths();
    // A floor to fail a walk of the wrong directory, not an inventory.
    expect(files.length).toBeGreaterThan(120);
    expect(files).toContain('lib/knowledge/card/CardSchema.ts');
  });

  test('every repo-rooted path named in a source comment exists', () => {
    const broken: string[] = [];
    for (const file of sourceFilesNamingPaths()) {
      const allowed = DELIBERATELY_ABSENT_SOURCE_PATHS.get(file) ?? [];
      const named = new Set(
        [...readTextFile(join(TOOL_ROOT, file)).matchAll(ROOTED_PATH_PATTERN)].map((match) => match[0]!),
      );
      for (const namedPath of [...named].sort()) {
        if (fileExists(join(TOOL_ROOT, namedPath))) continue;
        if (allowed.includes(namedPath)) continue;
        broken.push(`${file} names ${namedPath}`);
      }
    }
    expect(broken.sort()).toEqual([]);
  });

  test('no exemption outlives what it excuses', () => {
    const stale: string[] = [];
    for (const [file, allowedPaths] of DELIBERATELY_ABSENT_SOURCE_PATHS) {
      // Matched with the scanner's own pattern: an exemption is only earned if the scan would flag the path.
      const named = new Set(
        [...readTextFile(join(TOOL_ROOT, file)).matchAll(ROOTED_PATH_PATTERN)].map((match) => match[0]!),
      );
      for (const allowedPath of allowedPaths) {
        if (fileExists(join(TOOL_ROOT, allowedPath))) stale.push(`${file}: ${allowedPath} exists now — drop the exemption`);
        else if (!named.has(allowedPath)) stale.push(`${file}: the scan does not flag ${allowedPath} — drop the exemption`);
      }
    }
    expect(stale.sort()).toEqual([]);
  });
});
