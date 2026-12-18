/**
 * Every `DEFAULTS` key in `CORPUS_CONFIG` holds a usable value whatever `config.json` states. Run
 * through the real binary, because `Paths.ts` builds `CORPUS_CONFIG` at load. Each assertion reads
 * the key's own rendered line of `vkb config`, so an unrelated mention cannot satisfy it.
 */
import { readFileSync } from 'fs';
import {
  mkdir,
  mkdtemp,
  rm,
  writeFile
}                                from 'fs/promises';
import { tmpdir }                     from 'os';
import { join, posix, win32 }         from 'path';
import { afterAll, expect, test }     from 'bun:test';
import { DEFAULTS }                   from '../constants/CorpusDefaults';
import { runVkb }                     from '../tooling/dev/CliProcess';
import { typeScriptSourceFilesUnder } from '../tooling/dev/TypeScriptSourceFiles';
import {
  POSIX_PATH_FLAVOUR,
  relativePathStaysStrictlyInsideOnPlatform,
  WINDOWS_PATH_FLAVOUR,
  type PathFlavour
}                                 from './Platform';
import { LIB_ROOT, TOOL_ROOT } from './ToolRoot';

const scratchDirectories: string[] = [];

async function corpusWithConfig(config: Record<string, unknown>): Promise<string> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-paths-'));
  scratchDirectories.push(workingDirectory);
  await mkdir(join(workingDirectory, '.vkb'), { recursive: true });
  await writeFile(join(workingDirectory, '.vkb', 'config.json'), JSON.stringify(config), 'utf8');
  return workingDirectory;
}

function resolvedConfigLine(key: string, value: unknown): string {
  return `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`;
}

afterAll(async () => {
  for (const directory of scratchDirectories) await rm(directory, { recursive: true, force: true });
});

/** Every unusable spelling reads as unstated, and the default stands. */
const unusableStatedValues: { label: string; statedValue: unknown }[] = [
  { label: 'null', statedValue: null },
  { label: 'a number', statedValue: 5 },
  { label: 'a list', statedValue: ['a'] },
  { label: 'an empty list', statedValue: [] },
  { label: 'an object', statedValue: {} },
  // Each of these joins onto the working directory itself or above it.
  { label: 'an empty string', statedValue: '' },
  { label: 'a lone dot', statedValue: '.' },
  { label: 'a trailing-slash dot', statedValue: './' },
  { label: 'an absolute root', statedValue: '/' },
  { label: 'a parent reference', statedValue: '..' },
  { label: 'a path that climbs back to the root', statedValue: 'a/..' },
];

for (const { label, statedValue } of unusableStatedValues) {
  test(`docs_dir stated as ${label} falls back to the default rather than becoming one`, async () => {
    const workingDirectory = await corpusWithConfig({ corpus_name: 'Example Agency', docs_dir: statedValue });

    const { exitCode, standardOutput } = await runVkb(['config'], { workingDirectory });

    expect(exitCode).toBe(0);
    expect(standardOutput).toContain(resolvedConfigLine('docs_dir', DEFAULTS.docs_dir));
  });
}

/** `null` states nothing and is not warned about; a value vkb must refuse is. */
test('a key stated as null falls back silently, because null states nothing rather than something unusable', async () => {
  const workingDirectory = await corpusWithConfig({ corpus_name: 'Example Agency', glossary_file: null });

  const { exitCode, standardError } = await runVkb(['config'], { workingDirectory });

  expect(exitCode).toBe(0);
  expect(standardError).not.toContain('glossary_file');
});

// Filtered rather than skipped inside the loop: this suite's skip count is read after every commit.
const valuesThatStateSomethingUnusable = unusableStatedValues.filter(({ statedValue }) => statedValue !== null);

for (const { label, statedValue } of valuesThatStateSomethingUnusable) {
  test(`docs_dir stated as ${label} says so on stderr rather than falling back in silence`, async () => {
    // A silent fallback for `docs_dir` would let `vkb sync` mirror into a tree the config did not name.
    const workingDirectory = await corpusWithConfig({ corpus_name: 'Example Agency', docs_dir: statedValue });

    const { exitCode, standardError } = await runVkb(['config'], { workingDirectory });

    expect(exitCode).toBe(0);
    expect(standardError).toContain('docs_dir');
    expect(standardError).toContain(DEFAULTS.docs_dir);
  });
}

/** The warning names this key's own rule, not the path rule. */
test('a wrong-shaped value for a list key is told about its shape, not about path containment', async () => {
  const workingDirectory = await corpusWithConfig({ corpus_name: 'Example Agency', confidential_markers: 'conf' });

  const { exitCode, standardError } = await runVkb(['config'], { workingDirectory });

  expect(exitCode).toBe(0);
  expect(standardError).toContain('confidential_markers');
  expect(standardError).toContain('list of strings');
  expect(standardError).not.toContain('inside the working directory');
});

/** A dropped `project_id` is derived, not "nothing": a different id loses the corpus its sources. */
test('a key absent from DEFAULTS reports what it actually falls back to, not "nothing"', async () => {
  const workingDirectory = await corpusWithConfig({ corpus_name: 'Example Agency', project_id: '..' });

  const { exitCode, standardError } = await runVkb(['config'], { workingDirectory });

  expect(exitCode).toBe(0);
  expect(standardError).toContain('project_id');
  expect(standardError).toContain('derived');
  expect(standardError).not.toContain('using nothing instead');
});

/** `summaries_dir` joins onto `kb_dir`; a command that uses it is checked, not only `vkb config`. */
test('a kb-relative key stated as null falls back to the default in the config and in a reader', async () => {
  const workingDirectory = await corpusWithConfig({ summaries_dir: null });

  const resolved = await runVkb(['config'], { workingDirectory });
  const scaffold = await runVkb(['card', 'new', 'Example Agency/Nothing Here.pptx'], { workingDirectory });

  expect(resolved.exitCode).toBe(0);
  expect(resolved.standardOutput).toContain(resolvedConfigLine('summaries_dir', DEFAULTS.summaries_dir));
  // Refused in the command's own words, not by a throw out of a `join`.
  expect(scaffold.standardError).not.toContain('lib/platform/Paths.ts');
});

/** A list key stated as a string survives import and would fail in `confidentialMarkersIn`. */
test('a list key stated as a string falls back to the default rather than reaching .filter', async () => {
  const workingDirectory = await corpusWithConfig({ confidential_markers: 'conf' });

  const resolved = await runVkb(['config'], { workingDirectory });
  const scaffold = await runVkb(['card', 'new', 'Example Agency/Nothing Here.pptx'], { workingDirectory });

  expect(resolved.standardOutput).toContain(resolvedConfigLine('confidential_markers', DEFAULTS.confidential_markers));
  // Refused in the command's own words, not by `.filter is not a function`.
  expect(scaffold.standardError).not.toContain('is not a function');
});

test('a config key the corpus does state still wins over the default', async () => {
  const workingDirectory = await corpusWithConfig({ docs_dir: 'Documents' });

  const { exitCode, standardOutput } = await runVkb(['config'], { workingDirectory });

  expect(exitCode).toBe(0);
  expect(standardOutput).toContain(resolvedConfigLine('docs_dir', 'Documents'));
  expect(standardOutput).not.toContain(resolvedConfigLine('docs_dir', DEFAULTS.docs_dir));
});

/** `""` is unstated only for path keys; `render_converter: ""` keeps its own named refusal. */
test('an empty string is kept for a key that is not a path segment', async () => {
  const workingDirectory = await corpusWithConfig({ render_converter: '' });

  const { exitCode, standardOutput } = await runVkb(['config'], { workingDirectory });

  expect(exitCode).toBe(0);
  expect(standardOutput).toContain(resolvedConfigLine('render_converter', ''));
});

/** An empty `project_id` would collapse onto `~/.vkb/config.json`, shared by every corpus. */
test('an empty project_id falls back to the derived one', async () => {
  const workingDirectory = await corpusWithConfig({ project_id: '' });

  const { exitCode, standardOutput } = await runVkb(['config'], { workingDirectory });

  expect(exitCode).toBe(0);
  expect(standardOutput).not.toContain(resolvedConfigLine('project_id', ''));
});

/** The containment predicate under both path grammars, in process, so the Windows half runs everywhere. */
const posixContainmentCases: { label: string; value: string; staysInside: boolean }[] = [
  { label: 'a plain directory name',            value: '01 - Sources',       staysInside: true  },
  { label: 'a name with spaces and digits',     value: '02 - Knowledgebase', staysInside: true  },
  { label: 'a nested path',                     value: 'a/b',                staysInside: true  },
  { label: 'a dotfile name',                    value: '.hidden',            staysInside: true  },
  // A backslash is an ordinary filename character here: one directory named `a\..`.
  { label: 'a name containing a backslash',     value: 'a\\..',              staysInside: true  },
  // So is a colon, which is why the drive check uses each flavour's own `parse`.
  { label: 'a name containing a colon',         value: 'C:foo',              staysInside: true  },
  { label: 'a name ending in a space',          value: '.. ',                staysInside: true  },
  { label: 'the empty string',                  value: '',                   staysInside: false },
  { label: 'a lone dot',                        value: '.',                  staysInside: false },
  { label: 'a trailing-slash dot',              value: './',                 staysInside: false },
  { label: 'a dot under a dot',                 value: './.',                staysInside: false },
  { label: 'the filesystem root',               value: '/',                  staysInside: false },
  { label: 'a doubled root',                    value: '//',                 staysInside: false },
  { label: 'an absolute path',                  value: '/abs',               staysInside: false },
  { label: 'a parent reference',                value: '..',                 staysInside: false },
  { label: 'a path that climbs back',           value: 'a/..',               staysInside: false },
  { label: 'a path that climbs past the root',  value: 'a/../..',            staysInside: false },
  { label: 'a path that climbs through a dot',  value: 'a/./..',             staysInside: false },
];

for (const { label, value, staysInside } of posixContainmentCases) {
  test(`on POSIX, ${label} ${staysInside ? 'stays strictly inside' : 'does not stay strictly inside'}`, () => {
    expect(relativePathStaysStrictlyInsideOnPlatform(POSIX_PATH_FLAVOUR, value)).toBe(staysInside);
  });
}

const windowsContainmentCases: { label: string; value: string; staysInside: boolean }[] = [
  { label: 'a plain directory name',            value: '01 - Sources',       staysInside: true  },
  { label: 'a name with spaces and digits',     value: '02 - Knowledgebase', staysInside: true  },
  { label: 'a nested path with slashes',        value: 'a/b',                staysInside: true  },
  { label: 'a nested path with backslashes',    value: 'a\\b',               staysInside: true  },
  { label: 'a name merely ending in a space',   value: 'Sources ',           staysInside: true  },
  { label: 'the empty string',                  value: '',                   staysInside: false },
  { label: 'a lone dot',                        value: '.',                  staysInside: false },
  { label: 'a trailing-slash dot',              value: './',                 staysInside: false },
  { label: 'a dot under a dot',                 value: './.',                staysInside: false },
  { label: 'a drive-less root',                 value: '\\',                 staysInside: false },
  { label: 'a slash root',                      value: '/',                  staysInside: false },
  { label: 'a drive-less absolute path',        value: '\\abs',              staysInside: false },
  { label: 'a parent reference',                value: '..',                 staysInside: false },
  { label: 'a path that climbs back',           value: 'a/..',               staysInside: false },
  { label: 'a backslash path that climbs back', value: 'a\\..',              staysInside: false },
  { label: 'another drive entirely',            value: 'D:\\elsewhere',      staysInside: false },
  // Drive-relative: "wherever this process stands on drive C", not a child of anything.
  { label: 'a drive-relative path',             value: 'C:foo',              staysInside: false },
  { label: 'a lower-case drive-relative path',  value: 'c:foo',              staysInside: false },
  { label: 'a drive-relative path on D:',       value: 'D:foo',              staysInside: false },
  { label: 'an absolute path on C:',            value: 'C:\\abs',            staysInside: false },
  { label: 'a UNC share',                       value: '\\\\server\\share',  staysInside: false },
  // Windows trims trailing spaces and dots, so each of these means the parent, or nothing.
  { label: 'a parent reference with a space',   value: '.. ',                staysInside: false },
  { label: 'a nested parent with a space',      value: 'a\\.. ',             staysInside: false },
  { label: 'a nested parent, slash-spelled',    value: 'a/.. ',              staysInside: false },
  { label: 'a current reference with a space',  value: '. ',                 staysInside: false },
  { label: 'a segment of only spaces',          value: '  ',                 staysInside: false },
  { label: 'a segment of three dots',           value: '...',                staysInside: false },
];

for (const { label, value, staysInside } of windowsContainmentCases) {
  test(`on Windows, ${label} ${staysInside ? 'stays strictly inside' : 'does not stay strictly inside'}`, () => {
    expect(relativePathStaysStrictlyInsideOnPlatform(WINDOWS_PATH_FLAVOUR, value)).toBe(staysInside);
  });
}

/** Emulates a Windows host's `resolve`, which stamps the drive of a drive-less path; this host's names none. */
function resolveAsIfTheWorkingDirectoryWereOnDriveC(...pathSegments: string[]): string {
  const resolved = win32.resolve(...pathSegments);
  return win32.isAbsolute(resolved) && !/^[A-Za-z]:/.test(resolved) ? `C:${resolved}` : resolved;
}

const WINDOWS_FLAVOUR_ON_A_HOST_WITH_A_DRIVE: PathFlavour = {
  ...WINDOWS_PATH_FLAVOUR,
  paths: { resolve: resolveAsIfTheWorkingDirectoryWereOnDriveC, parse: win32.parse, sep: win32.sep }
};

/** Goes red the moment the probe root loses its drive. */
test('a Windows working directory on a drive does not make an ordinary name look like an escape', () => {
  expect(relativePathStaysStrictlyInsideOnPlatform(WINDOWS_FLAVOUR_ON_A_HOST_WITH_A_DRIVE, '01 - Sources')).toBe(true);
  expect(relativePathStaysStrictlyInsideOnPlatform(WINDOWS_FLAVOUR_ON_A_HOST_WITH_A_DRIVE, '02 - Knowledgebase')).toBe(true);
  expect(relativePathStaysStrictlyInsideOnPlatform(WINDOWS_FLAVOUR_ON_A_HOST_WITH_A_DRIVE, 'kb/summaries')).toBe(true);
});

/**
 * Only `C:foo` and `c:foo` prove the drive guard (they fold under the probe root's own letter);
 * `D:foo` fails on this POSIX host by accident. The rest cover the other two checks.
 */
test('a Windows working directory on a drive still refuses what escapes', () => {
  for (const value of ['', '.', '..', 'a\\..', '\\abs', 'D:\\elsewhere', '.. ', 'C:foo', 'c:foo', 'D:foo', 'C:\\abs']) {
    expect(relativePathStaysStrictlyInsideOnPlatform(WINDOWS_FLAVOUR_ON_A_HOST_WITH_A_DRIVE, value)).toBe(false);
  }
});

test('the Windows containment probe root names a drive, so no working directory is ever consulted', () => {
  expect(win32.parse(WINDOWS_PATH_FLAVOUR.probeRoot).root).toMatch(/^[A-Za-z]:\\$/);
  expect(posix.parse(POSIX_PATH_FLAVOUR.probeRoot).root).toBe('/');
});

/** One reader of `picture_coverage_floor`; the behaviour is pinned in `cli/worklist/NewCommand.json.spec.ts`. */
test('the picture coverage floor is read in one place, range-checked', () => {
  const notOurSource = new Set([
    'node_modules',
    '.git',
    '.venv',
    '.claude',
    'templates'
  ]);
  const scanned = typeScriptSourceFilesUnder(TOOL_ROOT, { excludedEntryNames: notOurSource })
    .filter((filePath) => !/[.]spec[.]tsx?$/.test(filePath));
  expect(scanned.length).toBeGreaterThan(100);
  // The property read, not the name, which prose and help text mention. A bracket access would evade this.
  const readingTheValue = scanned.filter((filePath) => readFileSync(filePath, 'utf8').includes('.picture_coverage_floor'));
  expect(readingTheValue).toEqual([join(LIB_ROOT, 'platform', 'Paths.ts')]);
});
