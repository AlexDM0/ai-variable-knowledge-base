// Asserted against files on disk, since a run that went a step further would print the same.
// The venv guard is per test: a mirror-only run never spawns `py/sync.py`.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';

import { runVkb, type VkbCommandResult }           from '../../lib/tooling/dev/CliProcess';
import { pythonVenvIsAvailable, TEST_VENV_PYTHON } from '../../lib/tooling/dev/TestPythonVenv';

const PYTHON_IS_AVAILABLE = pythonVenvIsAvailable('SyncCommand.mirrorOnly.spec.ts', 'skipped the test that syncs afterwards');

/** The one document format the extractor supports that a test can produce, written by python-docx. */
const WRITE_DOCX_PROGRAM = [
  'import sys',
  'from docx import Document',
  'document = Document()',
  'document.add_paragraph("The mirror-only run must not extract this sentence.")',
  'document.save(sys.argv[1])',
].join('\n');

let temporaryRoot = '';
let workRoot = '';
let vkbHome = '';
let sourceRoot = '';

// `VKB_TEST_SKIP_RENDERING`: nothing here opens a rendered page.
function runVkbInCorpus(commandArguments: readonly string[]): Promise<VkbCommandResult> {
  return runVkb(commandArguments, {
    workingDirectory: workRoot,
    environment:      { VKB_HOME: vkbHome, VKB_TEST_SKIP_RENDERING: '1' },
  });
}

function knowledgeBasePath(...segments: string[]): string {
  return join(workRoot, '02 - Knowledgebase', ...segments);
}

function activeManifestPaths(): string[] {
  const manifestFile = knowledgeBasePath('manifest.json');
  if (!existsSync(manifestFile)) return [];
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as { files: Record<string, { status?: string }> };
  return Object.entries(manifest.files)
    .filter(([, record]) => record.status !== 'deleted')
    .map(([documentPath]) => documentPath)
    .sort();
}

beforeEach(async () => {
  temporaryRoot = mkdtempSync(join(tmpdir(), 'vkb-mirror-only-test-'));
  workRoot = join(temporaryRoot, 'work');
  vkbHome = join(temporaryRoot, 'home');
  sourceRoot = join(temporaryRoot, 'source');

  mkdirSync(sourceRoot, { recursive: true });
  writeFileSync(join(sourceRoot, 'notes.txt'), 'The alpha budget is EUR 2M.\n');
  if (PYTHON_IS_AVAILABLE) {
    const written = Bun.spawnSync([TEST_VENV_PYTHON, '-c', WRITE_DOCX_PROGRAM, join(sourceRoot, 'deck.docx')]);
    if ((written.exitCode ?? 1) !== 0) throw new Error(`fixture .docx generation failed: ${written.stderr.toString()}`);
  }

  // The knowledge-base directories are left uncreated, so their absence is asserted, not their emptiness.
  mkdirSync(join(workRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(workRoot, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Mirror-only test corpus', content_language: 'en' }, null, 2),
  );
  expect((await runVkbInCorpus(['config', 'set-source', sourceRoot])).exitCode).toBe(0);
});

afterEach(() => {
  if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true });
});

describe('vkb sync --mirror-only', () => {
  test('mirrors the sources and leaves every other artifact untouched', async () => {
    const mirrored = await runVkbInCorpus(['sync', '--mirror-only']);

    expect(mirrored.exitCode).toBe(0);
    expect(mirrored.standardOutput).toContain('Mirroring 1 source(s) → working copy');
    expect(mirrored.standardOutput).toContain('changed, 0 removed.');
    expect(existsSync(join(workRoot, '01 - Sources', 'notes.txt'))).toBe(true);

    expect(existsSync(knowledgeBasePath('manifest.json'))).toBe(false);
    expect(existsSync(knowledgeBasePath('changelog.jsonl'))).toBe(false);
    expect(existsSync(knowledgeBasePath('_extracted'))).toBe(false);
    expect(existsSync(knowledgeBasePath('index'))).toBe(false);
    expect(existsSync(knowledgeBasePath('summaries'))).toBe(false);
    expect(existsSync(knowledgeBasePath('INDEX.md'))).toBe(false);
    expect(mirrored.standardOutput).not.toContain('Unchanged:');
  });

  test.skipIf(!PYTHON_IS_AVAILABLE)('a plain sync afterwards classifies, extracts and indexes what the mirror left', async () => {
    expect((await runVkbInCorpus(['sync', '--mirror-only'])).exitCode).toBe(0);

    const synced = await runVkbInCorpus(['sync']);
    expect(synced.exitCode).toBe(0);
    expect(activeManifestPaths()).toEqual(['deck.docx', 'notes.txt']);
    expect(existsSync(knowledgeBasePath('_extracted', 'deck.docx', 'text.txt'))).toBe(true);
    // `render` absent rather than `failed`, since a machine with no converter records `failed` either way.
    const sidecar = JSON.parse(readFileSync(knowledgeBasePath('_extracted', 'deck.docx', 'meta.json'), 'utf8')) as { render?: unknown };
    expect(sidecar.render, 'deck.docx was rendered — VKB_TEST_SKIP_RENDERING no longer reaches `vkb sync`').toBeUndefined();
    expect(existsSync(knowledgeBasePath('index', 'bm25.json'))).toBe(true);
  });

  test('is refused together with --no-copy', async () => {
    const refused = await runVkbInCorpus(['sync', '--mirror-only', '--no-copy']);

    expect(refused.exitCode).toBe(1);
    expect(refused.standardError).toContain('--mirror-only cannot be combined with --no-copy');
    expect(refused.standardError).toContain('Usage: vkb sync');
    expect(existsSync(join(workRoot, '01 - Sources', 'notes.txt'))).toBe(false);
  });

  test('composes with --dry-run: it names what the mirror would copy and copies nothing', async () => {
    const previewed = await runVkbInCorpus(['sync', '--mirror-only', '--dry-run']);

    expect(previewed.exitCode).toBe(0);
    expect(previewed.standardOutput).toContain('Would copy into the working copy');
    expect(previewed.standardOutput).toContain('notes.txt');
    expect(existsSync(join(workRoot, '01 - Sources', 'notes.txt'))).toBe(false);
    expect(existsSync(knowledgeBasePath('manifest.json'))).toBe(false);
  });
});
