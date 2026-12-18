/**
 * End-to-end tests of guarantees only the Python scripts hold: source labelling (`--ignored-paths`
 * on `py/sync.py` and `py/extract.py`), the folder a rename moves, and what a PDF's sidecar may claim
 * about its pictures. An ignored document must leave no trace at all, and un-ignoring must return it
 * as new at version 1. Events are asserted through the `--json` `events` array, which is the whole
 * Python-side changelog contract. Fixtures are real `.docx` files, since extract.py supports no
 * plain-text format. Skips without a venv.
 */
import {
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'fs';
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  writeFile
} from 'fs/promises';
import { tmpdir }        from 'os';
import { dirname, join } from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';

import { TOOL_ROOT }                                              from '../platform/ToolRoot';
import { pythonVenvIsAvailable, TEST_VENV_PYTHON as VENV_PYTHON } from '../tooling/dev/TestPythonVenv';

const SYNC_SCRIPT = join(TOOL_ROOT, 'py', 'sync.py');
const EXTRACT_SCRIPT = join(TOOL_ROOT, 'py', 'extract.py');

/** Used to skip, never fail: a checkout without a venv must still run `bun test` green. */
const PYTHON_IS_AVAILABLE = pythonVenvIsAvailable('SyncPython.spec.ts');

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

interface TemporaryCorpus {
  /** Container of both roots, so a test can also put its ignore file somewhere neutral. */
  rootDirectory:     string;
  /** What `--docs-root` points at: the disconnected working copy. */
  documentsRoot:     string;
  /** What `--kb-root` points at: where `manifest.json` and `_extracted/` live. */
  knowledgeBaseRoot: string;
}

/** Real `.docx` via python-docx, so "skipped because ignored" cannot pass as "skipped because unreadable". */
const WRITE_DOCX_PROGRAM = [
  'import json, sys',
  'from pathlib import Path',
  'from docx import Document',
  'documents_root = Path(sys.argv[1])',
  'for relative_path, paragraph_text in json.loads(sys.argv[2]).items():',
  '    target = documents_root / relative_path',
  '    target.parent.mkdir(parents=True, exist_ok=True)',
  '    document = Document()',
  '    document.add_paragraph(paragraph_text)',
  '    document.save(str(target))',
].join('\n');

async function writeDocuments(corpus: TemporaryCorpus, paragraphTextByRelativePath: Record<string, string>): Promise<void> {
  const result = Bun.spawnSync([VENV_PYTHON, '-c', WRITE_DOCX_PROGRAM, corpus.documentsRoot, JSON.stringify(paragraphTextByRelativePath)]);
  if ((result.exitCode ?? 1) !== 0) throw new Error(`fixture .docx generation failed: ${result.stderr.toString()}`);
}

/**
 * Relocate the file rather than rewrite it: two python-docx runs differ in their ZIP timestamps, so
 * a regenerated document would make a rename test depend on the clock.
 */
async function moveDocument(corpus: TemporaryCorpus, fromRelativePath: string, toRelativePath: string): Promise<void> {
  const destination = join(corpus.documentsRoot, toRelativePath);
  await mkdir(dirname(destination), { recursive: true });
  await rename(join(corpus.documentsRoot, fromRelativePath), destination);
}

async function createCorpus(paragraphTextByRelativePath: Record<string, string> = {}): Promise<TemporaryCorpus> {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'vkb-sync-python-test-'));
  temporaryDirectories.push(rootDirectory);
  const corpus: TemporaryCorpus = {
    rootDirectory,
    documentsRoot:     join(rootDirectory, '01 - Sources'),
    knowledgeBaseRoot: join(rootDirectory, 'kb'),
  };
  await mkdir(corpus.documentsRoot, { recursive: true });
  await mkdir(corpus.knowledgeBaseRoot, { recursive: true });
  await writeDocuments(corpus, paragraphTextByRelativePath);
  return corpus;
}

/** UTF-8, one corpus-relative POSIX path per line; `lineEnding` because the file may come from Windows. */
async function writeIgnoreFile(corpus: TemporaryCorpus, lines: string[], lineEnding = '\n'): Promise<string> {
  const ignoreFilePath = join(corpus.rootDirectory, `ignored-${Math.random().toString(36).slice(2)}.txt`);
  await writeFile(ignoreFilePath, lines.join(lineEnding) + lineEnding, 'utf8');
  return ignoreFilePath;
}

/** The `--json` object, with only the keys `vkb.ts` actually reads named explicitly. */
interface SyncReport {
  unchanged: number;
  events:    Array<{ type: string; path: string; old_path?: string; version?: number; moved_extractions?: string[] }>;
  dry_run:   boolean;
  ignored?:  { count: number; dropped: number };
}

interface ScriptRun {
  exitCode:       number;
  standardOutput: string;
  standardError:  string;
}

function runSyncScript(corpus: TemporaryCorpus, extraArguments: string[] = []): ScriptRun {
  const result = Bun.spawnSync([
    VENV_PYTHON,
    SYNC_SCRIPT,
    '--docs-root',
    corpus.documentsRoot,
    '--kb-root',
    corpus.knowledgeBaseRoot,
    ...extraArguments,
  ]);
  return {
    exitCode:       result.exitCode ?? 0,
    standardOutput: result.stdout.toString(),
    standardError:  result.stderr.toString(),
  };
}

/** A `--json` sync that must have succeeded; the parsed report plus the raw run, for stderr checks. */
function syncAsJson(corpus: TemporaryCorpus, extraArguments: string[] = []): { report: SyncReport; run: ScriptRun } {
  const run = runSyncScript(corpus, ['--json', ...extraArguments]);
  if (run.exitCode !== 0) throw new Error(`sync.py exited with ${run.exitCode}:\n${run.standardError}`);
  return { report: JSON.parse(run.standardOutput.trim()) as SyncReport, run };
}

function runExtractScript(corpus: TemporaryCorpus, extraArguments: string[]): ScriptRun {
  const result = Bun.spawnSync([
    VENV_PYTHON,
    EXTRACT_SCRIPT,
    '--docs-root',
    corpus.documentsRoot,
    '--kb-root',
    corpus.knowledgeBaseRoot,
    ...extraArguments,
  ]);
  return {
    exitCode:       result.exitCode ?? 0,
    standardOutput: result.stdout.toString(),
    standardError:  result.stderr.toString(),
  };
}

interface ManifestRecordShape {
  path:        string;
  sha256:      string;
  size:        number;
  mtime:       string;
  version:     number;
  status?:     string;
  deleted_at?: string;
  history?:    Array<{ version: number; sha256: string; seen: string; summarized: boolean }>;
}

function readManifestRecords(corpus: TemporaryCorpus): Record<string, ManifestRecordShape> {
  const manifestPath = join(corpus.knowledgeBaseRoot, 'manifest.json');
  if (!existsSync(manifestPath)) return {};
  return (JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: Record<string, ManifestRecordShape> }).files;
}

/** A record the test expects to exist, failing with a readable message instead of yielding `undefined`. */
function manifestRecordAt(corpus: TemporaryCorpus, relativePath: string): ManifestRecordShape {
  const record = readManifestRecords(corpus)[relativePath];
  if (record === undefined) throw new Error(`the manifest holds no record for ${relativePath}`);
  return record;
}

/** Built by hand: `lib/platform/ExtractionLayout.ts` resolves against this process's working directory. */
function extractionFolder(corpus: TemporaryCorpus, relativePath: string): string {
  return join(corpus.knowledgeBaseRoot, '_extracted', relativePath);
}

function extractionExists(corpus: TemporaryCorpus, relativePath: string): boolean {
  return existsSync(join(extractionFolder(corpus, relativePath), 'text.txt'));
}

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/sync.py treats an ignored document as if it were not on disk', () => {
  test('a document ignored from the very first sync never earns a manifest record or an event', async () => {
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    const records = readManifestRecords(corpus);
    expect(Object.keys(records)).toEqual(['keep.docx']);
    expect(report.events.map((event) => event.path)).toEqual(['keep.docx']);
    expect(report.ignored).toEqual({ count: 1, dropped: 0 });
  });

  test('an existing record is dropped outright — no `deleted` status, no `deleted_at`, no event', async () => {
    // Not "gone from search": the key is absent and no event is emitted, unlike a `deleted` record.
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Secret content' });
    syncAsJson(corpus);
    expect(Object.keys(readManifestRecords(corpus))).toEqual(['Drafts/secret.docx']);

    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);
    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(readManifestRecords(corpus)).toEqual({});
    expect(report.events).toEqual([]);
    expect(report.ignored).toEqual({ count: 1, dropped: 1 });
  });

  test('the document stays invisible on every later sync, not just the one that hid it', async () => {
    // A one-shot drop would let the second sync resurrect the document as NEW.
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);
    syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(readManifestRecords(corpus)).toEqual({});
    expect(report.events).toEqual([]);
    expect(report.unchanged).toBe(0);
  });

  test('`unchanged` counts the documents the ignore list left alone, and only those', async () => {
    // Something to count, so `unchanged` cannot pass by being hardwired to zero.
    const corpus = await createCorpus({
      'keep.docx':          'Kept content',
      'stable.docx':        'Stable content',
      'Drafts/secret.docx': 'Secret content',
    });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);
    syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(report.unchanged).toBe(2);
    expect(report.events).toEqual([]);
    expect(report.ignored).toEqual({ count: 1, dropped: 0 });
    expect(Object.keys(readManifestRecords(corpus)).sort()).toEqual(['keep.docx', 'stable.docx']);
  });

  test('a dry run reports the suppression without touching the manifest', async () => {
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Secret content' });
    syncAsJson(corpus);
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath, '--dry-run']);

    expect(report.dry_run).toBe(true);
    expect(report.ignored).toEqual({ count: 1, dropped: 1 });
    expect(report.events).toEqual([]);
    expect(Object.keys(readManifestRecords(corpus))).toEqual(['Drafts/secret.docx']);
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/sync.py hands an un-ignored document back as brand new', () => {
  test('the document returns at version 1 with a single history entry and a `new` event', async () => {
    // A surviving record would come back at a bumped version and let an old card certify new content.
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Secret content' });
    syncAsJson(corpus);
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);
    syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    const { report } = syncAsJson(corpus);

    const record = manifestRecordAt(corpus, 'Drafts/secret.docx');
    expect(record.version).toBe(1);
    expect(record.history).toHaveLength(1);
    expect(record.status).toBeUndefined();
    expect(report.events).toEqual([{ type: 'new', path: 'Drafts/secret.docx', version: 1 }]);
  });

  test('a document that was edited while ignored still comes back as new, not as changed', async () => {
    // No previous version was tracked while hidden, so there is nothing to diff against.
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Original content' });
    syncAsJson(corpus);
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);
    syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);
    await writeDocuments(corpus, { 'Drafts/secret.docx': 'Rewritten while nobody was looking' });

    const { report } = syncAsJson(corpus);

    expect(report.events).toEqual([{ type: 'new', path: 'Drafts/secret.docx', version: 1 }]);
    expect(manifestRecordAt(corpus, 'Drafts/secret.docx').version).toBe(1);
  });

  test('py/extract.py extracts it again once it is no longer ignored', async () => {
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);
    runExtractScript(corpus, ['--missing', '--ignored-paths', ignoreFilePath]);
    expect(extractionExists(corpus, 'Drafts/secret.docx')).toBe(false);

    const run = runExtractScript(corpus, ['--missing']);

    expect(run.exitCode).toBe(0);
    expect(extractionExists(corpus, 'Drafts/secret.docx')).toBe(true);
    expect(readFileSync(join(extractionFolder(corpus, 'Drafts/secret.docx'), 'text.txt'), 'utf8')).toContain('Secret content');
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/sync.py keeps ignored paths out of rename and delete classification', () => {
  test('an ignored path is never the source of a rename', async () => {
    // An ignored document that also moved must not carry its old record to the new path.
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Content that moves house' });
    syncAsJson(corpus);
    await moveDocument(corpus, 'Drafts/secret.docx', 'Public/moved.docx');
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(report.events.map((event) => event.type)).not.toContain('renamed');
    expect(report.events).toEqual([{ type: 'new', path: 'Public/moved.docx', version: 1 }]);
    expect(Object.keys(readManifestRecords(corpus))).toEqual(['Public/moved.docx']);
  });

  test('an ignored path is never the target of a rename — the old path is simply gone', async () => {
    const corpus = await createCorpus({ 'Public/report.docx': 'Content that moves house' });
    syncAsJson(corpus);
    await moveDocument(corpus, 'Public/report.docx', 'Drafts/report.docx');
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/report.docx']);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(report.events).toEqual([{ type: 'deleted', path: 'Public/report.docx' }]);
    expect(readManifestRecords(corpus)['Drafts/report.docx']).toBeUndefined();
  });

  test('a document deleted from disk and ignored in the same run vanishes instead of being marked deleted', async () => {
    // The record is dropped before the missing-path pass, or it would leave a permanent `deleted` event.
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Secret content', 'keep.docx': 'Kept content' });
    syncAsJson(corpus);
    await rm(join(corpus.documentsRoot, 'Drafts', 'secret.docx'));
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(report.events).toEqual([]);
    expect(Object.keys(readManifestRecords(corpus))).toEqual(['keep.docx']);
    expect(report.ignored).toEqual({ count: 0, dropped: 1 });
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/sync.py\'s empty-corpus guard tests the pre-ignore scan', () => {
  test('labelling every document ignored is allowed and empties the manifest', async () => {
    // A corpus whose every document is ignored is legitimate, so the guard must read the unfiltered count.
    const corpus = await createCorpus({ 'one.docx': 'First', 'two.docx': 'Second' });
    syncAsJson(corpus);
    const ignoreFilePath = await writeIgnoreFile(corpus, ['one.docx', 'two.docx']);

    const { report, run } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(run.exitCode).toBe(0);
    expect(readManifestRecords(corpus)).toEqual({});
    expect(report.ignored).toEqual({ count: 2, dropped: 2 });
  });

  test('a working copy that really holds no files still refuses to mark everything deleted', async () => {
    const corpus = await createCorpus({ 'one.docx': 'First' });
    syncAsJson(corpus);
    await rm(join(corpus.documentsRoot, 'one.docx'));

    const run = runSyncScript(corpus, ['--json']);

    expect(run.exitCode).not.toBe(0);
    expect(run.standardError).toContain('refusing to mark everything deleted');
    expect(manifestRecordAt(corpus, 'one.docx').status).toBeUndefined();
  });

  test('the guard still fires for an empty working copy when an unrelated ignore list is supplied', async () => {
    // `--ignored-paths` must not switch the safety off.
    const corpus = await createCorpus({ 'one.docx': 'First' });
    syncAsJson(corpus);
    await rm(join(corpus.documentsRoot, 'one.docx'));
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Somewhere/else.docx']);

    const run = runSyncScript(corpus, ['--json', '--ignored-paths', ignoreFilePath]);

    expect(run.exitCode).not.toBe(0);
    expect(run.standardError).toContain('refusing to mark everything deleted');
  });

  test('records are dropped before the guard counts them, so ignoring the last missing document is quiet', async () => {
    // Pins the order: the drop runs before the guard.
    const corpus = await createCorpus({ 'one.docx': 'First' });
    syncAsJson(corpus);
    await rm(join(corpus.documentsRoot, 'one.docx'));
    const ignoreFilePath = await writeIgnoreFile(corpus, ['one.docx']);

    const { report, run } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(run.exitCode).toBe(0);
    expect(report.events).toEqual([]);
    expect(readManifestRecords(corpus)).toEqual({});
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/sync.py\'s ignore-file parsing', () => {
  test('a decomposed on-disk name matches a composed entry, and the other way round', async () => {
    // macOS hands out NFD filenames while the label routes write NFC.
    const composedName = 'Café.docx'.normalize('NFC');
    const decomposedName = 'Café-report.docx'.normalize('NFD');
    expect(composedName).not.toBe(composedName.normalize('NFD')); // meaningless if these coincide

    const corpus = await createCorpus({ [composedName]: 'Composed on disk', [decomposedName]: 'Decomposed on disk' });
    // Each document is listed under the *opposite* normalization to the one its filename uses.
    const ignoreFilePath = await writeIgnoreFile(corpus, [composedName.normalize('NFD'), decomposedName.normalize('NFC')]);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(readManifestRecords(corpus)).toEqual({});
    expect(report.ignored).toEqual({ count: 2, dropped: 0 });
  });

  test('blank and whitespace-only lines are skipped instead of ignoring the corpus root', async () => {
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['', '   ', 'Drafts/secret.docx', '\t', '']);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(Object.keys(readManifestRecords(corpus))).toEqual(['keep.docx']);
    expect(report.ignored).toEqual({ count: 1, dropped: 0 });
  });

  test('an ignore file written with CRLF line endings still matches', async () => {
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx'], '\r\n');

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(Object.keys(readManifestRecords(corpus))).toEqual(['keep.docx']);
    expect(report.ignored).toEqual({ count: 1, dropped: 0 });
  });

  test.skipIf(process.platform === 'win32')('a leading space in a filename is part of the path, not padding to be trimmed', async () => {
    // Filenames may begin or end with a space, so lines must not be stripped.
    const spacedName = ' leading-space.docx';
    const corpus = await createCorpus({ [spacedName]: 'Spaced content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, [spacedName]);

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(readManifestRecords(corpus)).toEqual({});
    expect(report.ignored).toEqual({ count: 1, dropped: 0 });
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/sync.py degrades to \'nothing is ignored\' when the list cannot be read', () => {
  /** Every failure mode must behave identically: warn, continue, index everything. */
  function expectSyncContinuedWithoutIgnoring(corpus: TemporaryCorpus, ignoreFilePath: string): void {
    const run = runSyncScript(corpus, ['--json', '--ignored-paths', ignoreFilePath]);
    expect(run.exitCode).toBe(0);
    expect(run.standardError).toContain('could not read --ignored-paths file');
    const report = JSON.parse(run.standardOutput.trim()) as SyncReport;
    expect(report.ignored).toEqual({ count: 0, dropped: 0 });
    expect(Object.keys(readManifestRecords(corpus))).toEqual(['keep.docx']);
  }

  test('a missing ignore file warns on stderr and exits 0', async () => {
    // Warnings go to stderr because stdout carries the JSON the CLI parses.
    const corpus = await createCorpus({ 'keep.docx': 'Kept content' });
    expectSyncContinuedWithoutIgnoring(corpus, join(corpus.rootDirectory, 'does-not-exist.txt'));
  });

  test('an ignore file that is not valid UTF-8 warns on stderr and exits 0', async () => {
    const corpus = await createCorpus({ 'keep.docx': 'Kept content' });
    const ignoreFilePath = join(corpus.rootDirectory, 'mis-encoded.txt');
    await writeFile(ignoreFilePath, Buffer.from([0xff, 0xfe, 0xfd, 0x0a]));
    expectSyncContinuedWithoutIgnoring(corpus, ignoreFilePath);
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('an unreadable ignore file warns on stderr and exits 0', async () => {
    const corpus = await createCorpus({ 'keep.docx': 'Kept content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['keep.docx']);
    chmodSync(ignoreFilePath, 0o000);
    try {
      expectSyncContinuedWithoutIgnoring(corpus, ignoreFilePath);
    } finally {
      chmodSync(ignoreFilePath, 0o600);
    }
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/sync.py\'s --json output keeps the keys vkb.ts parses', () => {
  test('the pre-existing keys are unchanged and the new `ignored` key is purely additive', async () => {
    // The CLI reads these fields; renaming one breaks it silently.
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'stable.docx': 'Stable content' });
    syncAsJson(corpus);
    await writeDocuments(corpus, { 'keep.docx': 'Kept content, revised' });

    const { report } = syncAsJson(corpus);

    expect(typeof report.unchanged).toBe('number');
    expect(report.unchanged).toBe(1);
    expect(report.dry_run).toBe(false);
    expect(Array.isArray(report.events)).toBe(true);
    expect(report.events).toEqual([{ type: 'changed', path: 'keep.docx', version: 2 }]);
    expect(report.ignored).toEqual({ count: 0, dropped: 0 });
  });

  test('a rename still reports old_path and moved_extractions while an ignore list is in force', async () => {
    const corpus = await createCorpus({ 'Public/report.docx': 'Movable content', 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);
    syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);
    runExtractScript(corpus, ['--missing', '--ignored-paths', ignoreFilePath]);
    await moveDocument(corpus, 'Public/report.docx', 'Public/renamed.docx');

    const { report } = syncAsJson(corpus, ['--ignored-paths', ignoreFilePath]);

    expect(report.events).toEqual([
      {
        type:              'renamed',
        old_path:          'Public/report.docx',
        path:              'Public/renamed.docx',
        // One folder move: the sidecar, the archived predecessor and the rendered pages travel with it.
        moved_extractions: ['Public/renamed.docx/meta.json', 'Public/renamed.docx/text.txt'],
      },
    ]);
  });

  test('the human-readable output reports both counters, and says nothing when no list is supplied', async () => {
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'Drafts/secret.docx': 'Secret content' });
    syncAsJson(corpus);
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const labelledRun = runSyncScript(corpus, ['--ignored-paths', ignoreFilePath]);
    expect(labelledRun.exitCode).toBe(0);
    expect(labelledRun.standardOutput).toContain('Ignored by labels: 1 (1 manifest record(s) dropped)');

    const plainRun = runSyncScript(corpus, []);
    expect(plainRun.standardOutput).not.toContain('Ignored by labels');
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py --ignored-paths', () => {
  test('--missing skips an ignored document and extracts the rest', async () => {
    // Otherwise every sync re-extracts what enforcement then deletes again.
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const run = runExtractScript(corpus, ['--missing', '--ignored-paths', ignoreFilePath]);

    expect(run.exitCode).toBe(0);
    expect(extractionExists(corpus, 'keep.docx')).toBe(true);
    expect(extractionExists(corpus, 'Drafts/secret.docx')).toBe(false);
    expect(run.standardOutput).toContain('Ignored by labels: 1 (not extracted)');
  });

  test('--all skips an ignored document too, so it cannot undo what --missing skipped', async () => {
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const run = runExtractScript(corpus, ['--all', '--ignored-paths', ignoreFilePath]);

    expect(run.exitCode).toBe(0);
    expect(extractionExists(corpus, 'keep.docx')).toBe(true);
    expect(extractionExists(corpus, 'Drafts/secret.docx')).toBe(false);
  });

  test('--all does not re-create an extraction that already exists for an ignored document', async () => {
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Secret content' });
    runExtractScript(corpus, ['--all']);
    expect(extractionExists(corpus, 'Drafts/secret.docx')).toBe(true);
    await rm(extractionFolder(corpus, 'Drafts/secret.docx'), { recursive: true });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    runExtractScript(corpus, ['--all', '--ignored-paths', ignoreFilePath]);

    expect(extractionExists(corpus, 'Drafts/secret.docx')).toBe(false);
  });

  test('the `Done: {counts}` line still matches the regex vkb.ts greps for', async () => {
    // The CLI parses the count off this exact line with /'ok': (\d+)/; reformatting it silently yields 0.
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'other.docx': 'Other content' });

    const run = runExtractScript(corpus, ['--all']);

    expect(run.standardOutput).toContain('Done: {');
    expect(Number(run.standardOutput.match(/'ok': (\d+)/)?.[1] ?? 0)).toBe(2);
  });

  test('a run in which every document is ignored still prints its Done line and exits 0', async () => {
    // A run with no targets prints no `Done:` line.
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const run = runExtractScript(corpus, ['--missing', '--ignored-paths', ignoreFilePath]);

    expect(run.exitCode).toBe(0);
    expect(run.standardOutput).toContain('Ignored by labels: 1 (not extracted)');
    expect(Number(run.standardOutput.match(/'ok': (\d+)/)?.[1] ?? 0)).toBe(0);
  });

  test('a broken document still exits non-zero, and ignoring it makes the run clean again', async () => {
    const corpus = await createCorpus({ 'keep.docx': 'Kept content' });
    writeFileSync(join(corpus.documentsRoot, 'broken.docx'), 'this is not an Office Open XML package');

    const failingRun = runExtractScript(corpus, ['--all']);
    expect(failingRun.exitCode).toBe(1);
    expect(failingRun.standardOutput).toContain('[error] broken.docx');

    const ignoreFilePath = await writeIgnoreFile(corpus, ['broken.docx']);
    const cleanRun = runExtractScript(corpus, ['--all', '--ignored-paths', ignoreFilePath]);
    expect(cleanRun.exitCode).toBe(0);
    expect(Number(cleanRun.standardOutput.match(/'ok': (\d+)/)?.[1] ?? 0)).toBe(1);
  });

  test('an explicitly named ignored document is still extracted, but says so', async () => {
    // An explicit target is honoured, with a notice that the next sync will undo it.
    const corpus = await createCorpus({ 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const run = runExtractScript(corpus, ['--ignored-paths', ignoreFilePath, 'Drafts/secret.docx']);

    expect(run.exitCode).toBe(0);
    expect(extractionExists(corpus, 'Drafts/secret.docx')).toBe(true);
    expect(run.standardOutput).toContain('currently labelled ignored');
  });

  test('the notice on an explicitly named ignored document states the whole consequence', async () => {
    // Asserted whole: which document, that it is extracted anyway, and that the next sync undoes it.
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = await writeIgnoreFile(corpus, ['Drafts/secret.docx']);

    const ignoredRun = runExtractScript(corpus, ['--ignored-paths', ignoreFilePath, 'Drafts/secret.docx']);
    expect(ignoredRun.exitCode).toBe(0);
    expect(ignoredRun.standardOutput).toContain(
      'Note: Drafts/secret.docx is currently labelled ignored — extracting it because it was named explicitly, ' +
        'but the next `vkb sync` will remove the extraction again.',
    );

    const unlabelledRun = runExtractScript(corpus, ['--ignored-paths', ignoreFilePath, 'keep.docx']);
    expect(unlabelledRun.exitCode).toBe(0);
    expect(unlabelledRun.standardOutput).not.toContain('currently labelled ignored');
  });

  test('a decomposed on-disk name is withheld by a composed ignore entry, and the other way round', async () => {
    // extract.py normalizes separately from sync.py; without it an accented document's text stays indexed.
    const composedName = 'Café.docx'.normalize('NFC');
    const decomposedName = 'Café-report.docx'.normalize('NFD');
    expect(composedName).not.toBe(composedName.normalize('NFD')); // meaningless if these coincide

    const corpus = await createCorpus({
      [composedName]:   'Composed on disk',
      [decomposedName]: 'Decomposed on disk',
      'keep.docx':      'Kept content',
    });
    // Each document is listed under the *opposite* normalization to the one its filename uses.
    const ignoreFilePath = await writeIgnoreFile(corpus, [composedName.normalize('NFD'), decomposedName.normalize('NFC')]);

    const run = runExtractScript(corpus, ['--all', '--ignored-paths', ignoreFilePath]);

    expect(run.exitCode).toBe(0);
    expect(run.standardOutput).toContain('Ignored by labels: 2 (not extracted)');
    expect(extractionExists(corpus, composedName)).toBe(false);
    expect(extractionExists(corpus, decomposedName)).toBe(false);
    expect(extractionExists(corpus, 'keep.docx')).toBe(true);
    expect(Number(run.standardOutput.match(/'ok': (\d+)/)?.[1] ?? 0)).toBe(1);
  });
});

/**
 * extract.py parses the ignore list separately, and degrading into an abort would leave a corpus with
 * no extracted text, so an unusable list is only a warning.
 */
describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py degrades to \'nothing is ignored\' when the list cannot be read', () => {
  /** Every failure mode must behave identically: warn on stderr, extract everything, exit 0. */
  function expectExtractionContinuedWithoutIgnoring(corpus: TemporaryCorpus, ignoreFilePath: string): void {
    const run = runExtractScript(corpus, ['--all', '--ignored-paths', ignoreFilePath]);
    expect(run.exitCode).toBe(0);
    expect(run.standardError).toContain('could not read --ignored-paths file');
    // An unreadable list leaves the empty ignore set: nothing withheld, no suppression line.
    expect(run.standardOutput).not.toContain('Ignored by labels');
    expect(extractionExists(corpus, 'keep.docx')).toBe(true);
    expect(extractionExists(corpus, 'Drafts/secret.docx')).toBe(true);
  }

  test('a missing ignore file warns on stderr and extracts everything anyway', async () => {
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'Drafts/secret.docx': 'Secret content' });
    expectExtractionContinuedWithoutIgnoring(corpus, join(corpus.rootDirectory, 'does-not-exist.txt'));
  });

  test('an ignore file that is not valid UTF-8 warns on stderr and extracts everything anyway', async () => {
    // A corrupt file raises `UnicodeDecodeError`, not `FileNotFoundError`.
    const corpus = await createCorpus({ 'keep.docx': 'Kept content', 'Drafts/secret.docx': 'Secret content' });
    const ignoreFilePath = join(corpus.rootDirectory, 'mis-encoded.txt');
    await writeFile(ignoreFilePath, Buffer.from([0xff, 0xfe, 0xfd, 0x0a]));
    expectExtractionContinuedWithoutIgnoring(corpus, ignoreFilePath);
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/sync.py classifies on content alone', () => {
  test('a rewrite that preserves the size and the mtime is still seen as changed', async () => {
    // Same size and restored mtime, different bytes: must be versioned.
    const corpus = await createCorpus({ 'Finance/report.docx': 'de eerste versie' });
    expect(syncAsJson(corpus).report.events.map((event) => event.type)).toEqual(['new']);
    const before = manifestRecordAt(corpus, 'Finance/report.docx');

    const documentPath = join(corpus.documentsRoot, 'Finance/report.docx');
    const { atimeMs, mtimeMs } = statSync(documentPath);
    const bytes = readFileSync(documentPath);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
    writeFileSync(documentPath, bytes);
    utimesSync(documentPath, atimeMs / 1000, mtimeMs / 1000);
    expect(statSync(documentPath).size).toBe(before.size);

    const { report } = syncAsJson(corpus);
    expect(report.events.map((event) => event.type)).toEqual(['changed']);
    const after = manifestRecordAt(corpus, 'Finance/report.docx');
    expect(after.version).toBe(before.version + 1);
    expect(after.sha256).not.toBe(before.sha256);
  });

  test('a touched file whose bytes are identical is unchanged, and the new mtime is recorded anyway', async () => {
    // Clock moved, content did not: nothing is versioned, though the manifest records the new mtime.
    const corpus = await createCorpus({ 'Finance/report.docx': 'de eerste versie' });
    syncAsJson(corpus);
    const before = manifestRecordAt(corpus, 'Finance/report.docx');

    const documentPath = join(corpus.documentsRoot, 'Finance/report.docx');
    const movedForward = Date.now() / 1000 + 5000;
    utimesSync(documentPath, movedForward, movedForward);

    const { report } = syncAsJson(corpus);
    expect(report.events).toEqual([]);
    expect(report.unchanged).toBe(1);
    const after = manifestRecordAt(corpus, 'Finance/report.docx');
    expect(after.version).toBe(before.version);
    expect(after.sha256).toBe(before.sha256);
    expect(after.mtime).not.toBe(before.mtime);
  });
});

/**
 * `py/sync.py` alone moves and archives a document's `_extracted/<relpath>/` folder; both rules below
 * fail quietly when an implementation keeps what it found instead of replacing it.
 */
describe.skipIf(!PYTHON_IS_AVAILABLE)('py/sync.py keeps one folder per document', () => {
  /** Everything in a document's folder, as relative POSIX paths, sorted. */
  function folderContents(corpus: TemporaryCorpus, relativePath: string): string[] {
    const folder = extractionFolder(corpus, relativePath);
    if (!existsSync(folder)) return [];
    return readdirSync(folder, { recursive: true, encoding: 'utf8' }).map((entry) => entry.split('\\').join('/')).sort();
  }

  test('a second version bump replaces the archived predecessor instead of keeping both', async () => {
    // One predecessor, never a series; the rendered pages are untouched by an archive.
    const corpus = await createCorpus({ 'Alpha/note.docx': 'de eerste versie' });
    syncAsJson(corpus);
    runExtractScript(corpus, ['--missing']);
    await mkdir(join(extractionFolder(corpus, 'Alpha/note.docx'), 'pages'), { recursive: true });
    await writeFile(join(extractionFolder(corpus, 'Alpha/note.docx'), 'pages', 'page-1.png'), 'not really a png', 'utf8');

    await writeDocuments(corpus, { 'Alpha/note.docx': 'de tweede versie' });
    syncAsJson(corpus);
    expect(folderContents(corpus, 'Alpha/note.docx')).toEqual(['pages', 'pages/page-1.png', 'previous.v1.txt']);
    runExtractScript(corpus, ['--missing']);

    await writeDocuments(corpus, { 'Alpha/note.docx': 'de derde versie' });
    syncAsJson(corpus);

    expect(folderContents(corpus, 'Alpha/note.docx')).toEqual(['pages', 'pages/page-1.png', 'previous.v2.txt']);
    expect(readFileSync(join(extractionFolder(corpus, 'Alpha/note.docx'), 'previous.v2.txt'), 'utf8')).toContain('de tweede versie');
  });

  test('a rename replaces a folder already standing at the new path, and never nests one inside it', async () => {
    // `shutil.move` onto an existing directory nests the source inside it, so the destination is replaced.
    const corpus = await createCorpus({ 'Alpha/note.docx': 'inhoud die verhuist' });
    syncAsJson(corpus);
    runExtractScript(corpus, ['--missing']);
    const staleFolder = extractionFolder(corpus, 'Alpha/renamed.docx');
    await mkdir(join(staleFolder, 'pages'), { recursive: true });
    await writeFile(join(staleFolder, 'text.txt'), 'text of a document that used to be here', 'utf8');
    await writeFile(join(staleFolder, 'pages', 'page-9.png'), 'not really a png', 'utf8');

    await moveDocument(corpus, 'Alpha/note.docx', 'Alpha/renamed.docx');
    const { report } = syncAsJson(corpus);

    expect(report.events).toEqual([{
      type:              'renamed',
      old_path:          'Alpha/note.docx',
      path:              'Alpha/renamed.docx',
      moved_extractions: ['Alpha/renamed.docx/meta.json', 'Alpha/renamed.docx/text.txt'],
    }]);
    expect(existsSync(extractionFolder(corpus, 'Alpha/note.docx'))).toBe(false);
    expect(folderContents(corpus, 'Alpha/renamed.docx')).toEqual(['meta.json', 'text.txt']);
    expect(readFileSync(join(staleFolder, 'text.txt'), 'utf8')).toContain('inhoud die verhuist');
  });

  /** Case-insensitive temp directory? The two collision cases below are skipped where no rename can produce one. */
  const VOLUME_IS_CASE_INSENSITIVE = (() => {
    const probe = join(tmpdir(), `vkb-case-probe-${Math.random().toString(36).slice(2)}`);
    writeFileSync(probe, 'probe', 'utf8');
    try {
      return existsSync(probe.toUpperCase()) && probe !== probe.toUpperCase();
    } finally {
      rmSync(probe, { force: true });
    }
  })();

  test.skipIf(!VOLUME_IS_CASE_INSENSITIVE)('a case-only rename keeps the folder it is moving instead of deleting it', async () => {
    // A case-only rename: destination and source folder are one directory, so removing the destination
    // first would delete the extraction and its authored descriptions.
    const corpus = await createCorpus({ 'Alpha/Deck.docx': 'inhoud die alleen van hoofdletter verandert' });
    syncAsJson(corpus);
    runExtractScript(corpus, ['--missing']);
    await mkdir(join(extractionFolder(corpus, 'Alpha/Deck.docx'), 'pictures'), { recursive: true });
    await writeFile(
      join(extractionFolder(corpus, 'Alpha/Deck.docx'), 'pictures', 'abc123.json'),
      JSON.stringify({ key: 'abc123', description: 'een beschrijving die niemand opnieuw kan schrijven' }),
      'utf8',
    );

    await moveDocument(corpus, 'Alpha/Deck.docx', 'Alpha/deck.docx');
    const { report } = syncAsJson(corpus);

    expect(report.events.map((event) => event.type)).toEqual(['renamed']);
    expect(report.events[0]?.old_path).toBe('Alpha/Deck.docx');
    expect(report.events[0]?.path).toBe('Alpha/deck.docx');
    expect(folderContents(corpus, 'Alpha/deck.docx'))
      .toEqual(['meta.json', 'pictures', 'pictures/abc123.json', 'text.txt']);
    expect(readFileSync(join(extractionFolder(corpus, 'Alpha/deck.docx'), 'text.txt'), 'utf8'))
      .toContain('inhoud die alleen van hoofdletter verandert');
    expect(manifestRecordAt(corpus, 'Alpha/deck.docx').version).toBe(1);
  });

  test.skipIf(!VOLUME_IS_CASE_INSENSITIVE)('two renames that trade a folder name in one run keep both folders', async () => {
    // A swap onto the same directory: no destination may be removed before every source is out of the way.
    const corpus = await createCorpus({
      'Alpha/Deck.docx':  'de inhoud van het eerste document',
      'Alpha/notes.docx': 'de inhoud van het tweede document',
    });
    syncAsJson(corpus);
    runExtractScript(corpus, ['--missing']);

    // Sorted walk order, so the rename into the contested name comes first.
    await moveDocument(corpus, 'Alpha/Deck.docx', 'Alpha/zebra.docx');
    await moveDocument(corpus, 'Alpha/notes.docx', 'Alpha/deck.docx');
    const { report } = syncAsJson(corpus);

    expect(report.events.map((event) => event.type).sort()).toEqual(['renamed', 'renamed']);
    expect(folderContents(corpus, 'Alpha/zebra.docx')).toEqual(['meta.json', 'text.txt']);
    expect(folderContents(corpus, 'Alpha/deck.docx')).toEqual(['meta.json', 'text.txt']);
    expect(readFileSync(join(extractionFolder(corpus, 'Alpha/zebra.docx'), 'text.txt'), 'utf8'))
      .toContain('de inhoud van het eerste document');
    expect(readFileSync(join(extractionFolder(corpus, 'Alpha/deck.docx'), 'text.txt'), 'utf8'))
      .toContain('de inhoud van het tweede document');
    expect(readdirSync(join(corpus.knowledgeBaseRoot, '_extracted', 'Alpha')).sort())
      .toEqual(['deck.docx', 'zebra.docx']);
  });
});

/**
 * Needs the real interpreter: a `sitecustomize.py` on `PYTHONPATH` hides `pymupdf`, makes a page's
 * graphics read raise, or counts calls, while the production `py/extract.py` runs unchanged.
 */
const WRITE_PDF_PROGRAM = [
  'import io, json, sys',
  'from pathlib import Path',
  '',
  'def assemble(objects):',
  '    out = bytearray(b"%PDF-1.7\\n")',
  '    offsets = []',
  '    for number, body in enumerate(objects, 1):',
  '        offsets.append(len(out))',
  '        out += b"%d 0 obj\\n" % number + body + b"\\nendobj\\n"',
  '    start_of_table = len(out)',
  '    out += b"xref\\n0 %d\\n0000000000 65535 f \\n" % (len(objects) + 1)',
  '    for offset in offsets:',
  '        out += b"%010d 00000 n \\n" % offset',
  '    out += b"trailer\\n<< /Size %d /Root 1 0 R >>\\nstartxref\\n%d\\n%%%%EOF\\n" % (len(objects) + 1, start_of_table)',
  '    return bytes(out)',
  '',
  '# An inline image: written into the content stream as `BI ... ID ... EI`, so it is in no xref and',
  '# `get_images` lists nothing at all. No library writes one, which is why this is assembled by hand.',
  'def write_inline_image_pdf(target):',
  '    content = (b"q\\n200 0 0 100 50 600 cm\\n"',
  '               b"BI /W 4 /H 2 /CS /RGB /BPC 8 /F /AHx ID\\n"',
  '               b"ff0000 00ff00 0000ff ffffff 000000 ff00ff 00ffff ffff00>\\nEI Q\\n"',
  '               b"BT /F1 12 Tf 50 500 Td (Een pagina met een inline afbeelding erboven.) Tj ET\\n")',
  '    target.write_bytes(assemble([',
  '        b"<< /Type /Catalog /Pages 2 0 R >>",',
  '        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",',
  '        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources "',
  '        b"<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>",',
  '        b"<< /Length %d >>\\nstream\\n" % len(content) + content + b"\\nendstream",',
  '    ]))',
  '',
  '# One page the size of a 16:9 slide, which is what LibreOffice leaves at `pages/source.pdf`.',
  'def write_slide_page_pdf(target):',
  '    import pymupdf',
  '    document = pymupdf.open()',
  '    page = document.new_page(width=960, height=540)',
  '    page.draw_rect(pymupdf.Rect(100, 200, 400, 400), color=(0, 0, 1), fill=(0, 0, 1))',
  '    document.save(str(target))',
  '    document.close()',
  '',
  'def write_repeated_image_pdf(target, page_count):',
  '    import pymupdf',
  '    from PIL import Image',
  '    picture = Image.new("RGB", (40, 40), (200, 30, 30))',
  '    buffer = io.BytesIO()',
  '    picture.save(buffer, format="PNG")',
  '    document = pymupdf.open()',
  '    for page_number in range(page_count):',
  '        page = document.new_page()',
  '        page.insert_image(pymupdf.Rect(50, 50, 150, 150), stream=buffer.getvalue())',
  '        page.insert_text((50, 300), "pagina %d met tekst eronder" % (page_number + 1))',
  '    document.save(str(target))',
  '    document.close()',
  '    with pymupdf.open(str(target)) as written:',
  '        xrefs = {image[0] for page in written for image in page.get_images(full=True)}',
  '    if len(xrefs) != 1:',
  '        raise SystemExit("fixture PDF holds %d image objects, not 1" % len(xrefs))',
  '',
  'documents_root = Path(sys.argv[1])',
  'for relative_path, specification in json.loads(sys.argv[2]).items():',
  '    target = documents_root / relative_path',
  '    target.parent.mkdir(parents=True, exist_ok=True)',
  '    if specification["kind"] == "inline-image":',
  '        write_inline_image_pdf(target)',
  '    elif specification["kind"] == "slide-page":',
  '        write_slide_page_pdf(target)',
  '    else:',
  '        write_repeated_image_pdf(target, specification["pages"])',
].join('\n');

interface PdfFixtureSpecification {
  kind:   'inline-image' | 'repeated-image' | 'slide-page';
  pages?: number;
}

async function writePdfDocuments(corpus: TemporaryCorpus, specificationByRelativePath: Record<string, PdfFixtureSpecification>): Promise<void> {
  const result = Bun.spawnSync([VENV_PYTHON, '-c', WRITE_PDF_PROGRAM, corpus.documentsRoot, JSON.stringify(specificationByRelativePath)]);
  if ((result.exitCode ?? 1) !== 0) throw new Error(`fixture .pdf generation failed: ${result.stderr.toString()}`);
}

/** A directory holding one `sitecustomize.py`, for `PYTHONPATH` to put ahead of the venv's own modules. */
async function writePythonShim(corpus: TemporaryCorpus, moduleName: string, source: string): Promise<string> {
  const shimDirectory = join(corpus.rootDirectory, `shim-${Math.random().toString(36).slice(2)}`);
  await mkdir(shimDirectory, { recursive: true });
  await writeFile(join(shimDirectory, `${moduleName}.py`), source, 'utf8');
  return shimDirectory;
}

function runExtractScriptWithEnvironment(corpus: TemporaryCorpus, extraArguments: string[], environment: Record<string, string>): ScriptRun {
  const result = Bun.spawnSync(
    [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', corpus.documentsRoot, '--kb-root', corpus.knowledgeBaseRoot, ...extraArguments],
    { env: { ...process.env, ...environment } },
  );
  return {
    exitCode:       result.exitCode ?? 0,
    standardOutput: result.stdout.toString(),
    standardError:  result.stderr.toString(),
  };
}

interface SidecarUnitShape {
  anchor:          string | null;
  pictures:        number | null;
  flags:           string[];
  pictureRecords?: Array<{ sha256: string; bytesSha256: string | null; kind: string; coverage: number | null; placement: string | null }>;
}

function readSidecarUnits(corpus: TemporaryCorpus, relativePath: string): SidecarUnitShape[] {
  const sidecarPath = join(extractionFolder(corpus, relativePath), 'meta.json');
  return (JSON.parse(readFileSync(sidecarPath, 'utf8')) as { units: SidecarUnitShape[] }).units;
}

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py never denies a picture it could not look for', () => {
  test('an inline image earns a record instead of an empty list', async () => {
    // An inline picture has no addressable bytes: the key is a size signature and `bytesSha256` is null.
    const corpus = await createCorpus();
    await writePdfDocuments(corpus, { 'Verslagen/inline.pdf': { kind: 'inline-image' } });
    runExtractScript(corpus, ['--all']);

    const [unit] = readSidecarUnits(corpus, 'Verslagen/inline.pdf');
    expect(unit?.pictures).toBe(1);
    expect(unit?.flags).toContain('picture');
    expect(unit?.pictureRecords).toHaveLength(1);
    expect(unit?.pictureRecords?.[0]?.bytesSha256).toBeNull();
    expect(unit?.pictureRecords?.[0]?.kind).toBe('raster');
    expect(unit?.pictureRecords?.[0]?.coverage).toBeGreaterThan(0);
    expect(unit?.pictureRecords?.[0]?.placement).toBe('50.0,92.0,250.0,192.0');
  });

  test('a page whose graphics read throws states no count and no records at all', async () => {
    // Unreadable means absent, never an affirmative `0` or `[]`.
    const corpus = await createCorpus();
    await writePdfDocuments(corpus, { 'Verslagen/herhaald.pdf': { kind: 'repeated-image', pages: 3 } });
    const shimDirectory = await writePythonShim(corpus, 'sitecustomize', [
      'import pymupdf',
      '',
      '',
      'def _refuse_to_read(self, *arguments, **keywords):',
      '    raise RuntimeError("injected by the test: this page\'s graphics cannot be read")',
      '',
      '',
      'pymupdf.Page.get_images = _refuse_to_read',
      '',
    ].join('\n'));

    const run = runExtractScriptWithEnvironment(corpus, ['--all'], { PYTHONPATH: shimDirectory });
    expect(run.exitCode).toBe(0);

    const units = readSidecarUnits(corpus, 'Verslagen/herhaald.pdf');
    expect(units).toHaveLength(3);
    for (const unit of units) {
      expect(unit.pictures).toBeNull();
      expect(unit.flags).not.toContain('picture');
      expect(Object.keys(unit)).not.toContain('pictureRecords');
    }
  });

  test('a venv without PyMuPDF fails the PDF and names setup.sh, rather than writing a sidecar', async () => {
    // A missing library must fail the document, not stamp a current sidecar denying every picture.
    const corpus = await createCorpus();
    await writePdfDocuments(corpus, { 'Verslagen/inline.pdf': { kind: 'inline-image' } });
    const shimDirectory = await writePythonShim(corpus, 'pymupdf', 'raise ImportError("hidden by the test")\n');

    const run = runExtractScriptWithEnvironment(corpus, ['--all'], { PYTHONPATH: shimDirectory });

    expect(run.exitCode).toBe(1);
    expect(run.standardOutput).toContain('[extracting] 1');
    expect(run.standardOutput).toMatch(/\[error\] Verslagen\/inline\.pdf .*setup\.sh/);
    expect(run.standardError).toContain('setup.sh');
    expect(existsSync(join(extractionFolder(corpus, 'Verslagen/inline.pdf'), 'meta.json'))).toBe(false);
    expect(extractionExists(corpus, 'Verslagen/inline.pdf')).toBe(false);
  });

  test('one image object is fetched and hashed once, however many pages place it', async () => {
    // One stored image on six pages; the shim records every `xref_stream_raw`.
    const corpus = await createCorpus();
    await writePdfDocuments(corpus, { 'Verslagen/herhaald.pdf': { kind: 'repeated-image', pages: 6 } });
    const callLogPath = join(corpus.rootDirectory, 'xref-stream-calls.json');
    const shimDirectory = await writePythonShim(corpus, 'sitecustomize', [
      'import atexit, json, os',
      '',
      'import pymupdf',
      '',
      '_requested_xrefs = []',
      '_original_xref_stream_raw = pymupdf.Document.xref_stream_raw',
      '',
      '',
      'def _recording_xref_stream_raw(self, xref, *arguments, **keywords):',
      '    _requested_xrefs.append(xref)',
      '    return _original_xref_stream_raw(self, xref, *arguments, **keywords)',
      '',
      '',
      'pymupdf.Document.xref_stream_raw = _recording_xref_stream_raw',
      'atexit.register(lambda: open(os.environ["VKB_TEST_XREF_LOG"], "w", encoding="utf-8").write(json.dumps(_requested_xrefs)))',
      '',
    ].join('\n'));

    const run = runExtractScriptWithEnvironment(corpus, ['--all'], { PYTHONPATH: shimDirectory, VKB_TEST_XREF_LOG: callLogPath });
    expect(run.exitCode).toBe(0);

    // One fetch, still one record per page.
    expect(JSON.parse(readFileSync(callLogPath, 'utf8')) as number[]).toHaveLength(1);
    const units = readSidecarUnits(corpus, 'Verslagen/herhaald.pdf');
    expect(units.map((unit) => unit.pictureRecords?.length)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(new Set(units.map((unit) => unit.pictureRecords?.[0]?.sha256)).size).toBe(1);
  });
});

/** An Office package holding exactly one picture, with its SHA-256 on stdout. */
const WRITE_OFFICE_PICTURE_PACKAGE_PROGRAM = [
  'import hashlib, io, sys, zipfile',
  'from PIL import Image',
  'buffer = io.BytesIO()',
  'Image.new("RGB", (24, 16), (10, 20, 30)).save(buffer, format="PNG")',
  'with zipfile.ZipFile(sys.argv[1], "w") as package:',
  '    package.writestr("ppt/media/image1.png", buffer.getvalue())',
  'print(hashlib.sha256(buffer.getvalue()).hexdigest())',
].join('\n');

interface PictureOutcomeLine {
  key:     string;
  written: string | null;
  reason:  string;
}

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/pictures.py answers for every record it was handed', () => {
  const PICTURES_SCRIPT = join(TOOL_ROOT, 'py', 'pictures.py');
  const PICTURE_KEY = 'a'.repeat(64);
  /** 100,200 pt at 300 × 200 pt on a 960 × 540 pt slide, in EMU — the placement the sidecar states. */
  const PICTURE_PLACEMENT = [100 * 12700, 200 * 12700, 300 * 12700, 200 * 12700].join(',');

  /**
   * The same picture on a hidden slide (no rendered page) and then a visible one: a bytes fallback for
   * the first must not lock the real crop out. Written by hand, since no buildable deck is as reliable.
   */
  async function buildDeckFolderPlacedTwice(corpus: TemporaryCorpus): Promise<{ folder: string; sourcePath: string }> {
    const folder = join(corpus.knowledgeBaseRoot, '_extracted', 'Decks', 'deck.pptx');
    await mkdir(join(folder, 'pages'), { recursive: true });
    await writePdfDocuments(corpus, { 'Decks/page.pdf': { kind: 'slide-page' } });
    await rename(join(corpus.documentsRoot, 'Decks/page.pdf'), join(folder, 'pages', 'source.pdf'));

    const sourcePath = join(corpus.documentsRoot, 'Decks', 'deck.pptx');
    await mkdir(dirname(sourcePath), { recursive: true });
    const packaging = Bun.spawnSync([VENV_PYTHON, '-c', WRITE_OFFICE_PICTURE_PACKAGE_PROGRAM, sourcePath]);
    if ((packaging.exitCode ?? 1) !== 0) throw new Error(`fixture .pptx generation failed: ${packaging.stderr.toString()}`);
    const storedPictureHash = packaging.stdout.toString().trim();

    const record = {
      sha256:      PICTURE_KEY,
      bytesSha256: storedPictureHash,
      kind:        'raster',
      coverage:    0.1157,
      placement:   PICTURE_PLACEMENT,
      paragraph:   null,
      furniture:   false,
    };
    await writeFile(join(folder, 'meta.json'), JSON.stringify({
      schemaVersion:    1,
      extractorVersion: 13,
      extension:        '.pptx',
      anchors:          { unit: 'slide', count: 2, sheetNames: [] },
      units:            [
        {
          anchor: 'slide 1', textCharacters: 400, charts: 0, pictures: 1, diagrams: 0, tables: 0, flags: ['picture'], hidden: true, renderedPage: null, pictureRecords: [record] 
        },
        {
          anchor: 'slide 2', textCharacters: 400, charts: 0, pictures: 1, diagrams: 0, tables: 0, flags: ['picture'], hidden: false, renderedPage: 1, pictureRecords: [record] 
        },
      ],
    }), 'utf8');
    return { folder, sourcePath };
  }

  function runPicturesScript(folder: string, sourcePath: string, environment: Record<string, string> = {}): { run: ScriptRun; lines: PictureOutcomeLine[] } {
    const result = Bun.spawnSync([VENV_PYTHON, PICTURES_SCRIPT, folder, '--source', sourcePath], { env: { ...process.env, ...environment } });
    const run: ScriptRun = {
      exitCode:       result.exitCode ?? 0,
      standardOutput: result.stdout.toString(),
      standardError:  result.stderr.toString(),
    };
    const lines = run.standardOutput.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as PictureOutcomeLine);
    return { run, lines };
  }

  test('a placement that could only fall back to bytes does not lock out a later crop', async () => {
    const corpus = await createCorpus();
    const { folder, sourcePath } = await buildDeckFolderPlacedTwice(corpus);

    const { run, lines } = runPicturesScript(folder, sourcePath);

    expect(run.exitCode).toBe(0);
    expect(lines).toEqual([
      { key: PICTURE_KEY, written: 'bytes', reason: 'no-rendered-page' },
      { key: PICTURE_KEY, written: 'crop', reason: 'placement-rendered' },
    ]);
    // The stored picture is 24 × 16 px; a crop is at least `PICTURE_CROP_MIN_WIDTH` wide.
    expect(readdirSync(join(folder, 'pictures'))).toEqual([`${PICTURE_KEY}.png`]);
    expect(statSync(join(folder, 'pictures', `${PICTURE_KEY}.png`)).size).toBeGreaterThan(2000);
  });

  test('a venv with no PyMuPDF reports every record and still exits 0', async () => {
    // Without Pillow the script must still report per record rather than exit with a traceback.
    const corpus = await createCorpus();
    const { folder, sourcePath } = await buildDeckFolderPlacedTwice(corpus);
    const shimDirectory = await writePythonShim(corpus, 'pymupdf', 'raise ImportError("hidden by the test")\n');

    const { run, lines } = runPicturesScript(folder, sourcePath, { PYTHONPATH: shimDirectory });

    expect(run.exitCode).toBe(0);
    expect(lines).toEqual([
      { key: PICTURE_KEY, written: 'bytes', reason: 'no-pymupdf' },
      { key: PICTURE_KEY, written: null, reason: 'already-written' },
    ]);
    expect(readdirSync(join(folder, 'pictures'))).toEqual([`${PICTURE_KEY}.png`]);
  });

  test('a venv with no Pillow says so, rather than calling the bytes undecodable', async () => {
    // Not `undecodable-bytes`: that is a statement about the picture, not the machine.
    const corpus = await createCorpus();
    const { folder, sourcePath } = await buildDeckFolderPlacedTwice(corpus);
    const shimDirectory = await writePythonShim(corpus, 'PIL', 'raise ImportError("hidden by the test")\n');

    const { run, lines } = runPicturesScript(folder, sourcePath, { PYTHONPATH: shimDirectory });

    expect(run.exitCode).toBe(0);
    expect(lines).toEqual([
      { key: PICTURE_KEY, written: null, reason: 'no-pillow' },
      { key: PICTURE_KEY, written: 'crop', reason: 'placement-rendered' },
    ]);
  });
});
