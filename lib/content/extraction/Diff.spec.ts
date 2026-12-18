/**
 * A version bump whose extracted text is identical must still say what it caught, and name where an
 * invisible change could be; the staleness trigger itself (the whole-file hash) is not under test.
 */
import { mkdtemp, rm }            from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { TOOL_ROOT }                          from '../../platform/ToolRoot';
import { summarizeDiff, type ExtractionDiff } from './Diff';

const KB_DIRECTORY = '02 - Knowledgebase';

function diffWith(overrides: Partial<ExtractionDiff> = {}): ExtractionDiff {
  return {
    document:          'Finance/Quarterly deck.pptx',
    archivedVersion:   2,
    archivedFile:      '_extracted/Finance/Quarterly deck.pptx/previous.v2.txt',
    currentFile:       '_extracted/Finance/Quarterly deck.pptx/text.txt',
    anchors:           [],
    unchangedAnchors:  3,
    renumberedAnchors: [],
    textIdentical:     false,
    ...overrides,
  };
}

describe('the sentence a caller prints for a diff that found no differing anchor', () => {
  test('identical text says so, and names the version it is identical to', () => {
    const summary = summarizeDiff(diffWith({ textIdentical: true }));
    expect(summary).toBe('extracted text identical to v2 — the change is outside the text layer');
  });

  test('text that moved without moving an anchor is distinguished from text that did not move at all', () => {
    const identical = summarizeDiff(diffWith({ textIdentical: true }));
    const moved = summarizeDiff(diffWith({ textIdentical: false }));
    expect(moved).not.toBe(identical);
    expect(moved).toContain('no anchor changed');
    expect(moved).toContain('outside the anchors');
  });

  test('neither sentence is empty, because a caller prints whatever comes back', () => {
    for (const textIdentical of [true, false]) expect(summarizeDiff(diffWith({ textIdentical })).length).toBeGreaterThan(0);
  });
});

describe('the sentence for a diff that did find something', () => {
  test('counts are unaffected by the classification, and name their own unit', () => {
    const summary = summarizeDiff(
      diffWith({
        anchors: [{
          anchor: 'slide 4', kind: 'changed', addedLines: ['new'], removedLines: ['old']
        }],
        renumberedAnchors: [{ anchor: 'slide 5', previousAnchor: 'slide 4' }],
      }),
    );
    expect(summary).toBe('1 slide changed, 1 renumbered');
  });
});

// Through the real binary: `diffExtraction` resolves `_extracted/` at module load.

describe('vkb diff', () => {
  const EXTRACTION = '=== Slide 1 ===\nThe programme moved to the treasury in March.\n';

  async function corpusWithArchive(archivedText: string): Promise<string> {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-diff-cli-'));
    await Bun.write(
      join(workingDirectory, '.vkb', 'config.json'),
      JSON.stringify({
        corpus_name: 'Scratch', content_language: 'en', docs_dir: '01 - Sources', kb_dir: KB_DIRECTORY, project_id: 'vkb-diff-test'
      }),
    );
    const extractionFolder = join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance', 'Quarterly deck.pptx');
    await Bun.write(join(extractionFolder, 'text.txt'), EXTRACTION);
    await Bun.write(join(extractionFolder, 'previous.v1.txt'), archivedText);
    return workingDirectory;
  }

  async function runVkbDiff(workingDirectory: string, ...extraArguments: string[]) {
    const started = Bun.spawn(['bun', join(TOOL_ROOT, 'vkb.ts'), 'diff', 'Finance/Quarterly deck.pptx', ...extraArguments], {
      env:    { ...Bun.env, VKB_WORK_ROOT: workingDirectory },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [standardOutput, standardError, exitCode] = await Promise.all([
      new Response(started.stdout).text(),
      new Response(started.stderr).text(),
      started.exited,
    ]);
    return { standardOutput, standardError, exitCode };
  }

  test('an unchanged text layer is stated, with the places worth opening instead', async () => {
    const workingDirectory = await corpusWithArchive(EXTRACTION);
    try {
      const { standardOutput, exitCode } = await runVkbDiff(workingDirectory);
      expect(exitCode).toBe(0);
      expect(standardOutput).toContain('0 anchor(s) differ');
      expect(standardOutput).toContain('identical to v1');
      expect(standardOutput).toContain('document properties, tracked changes, headers/footers, or the layout');
      expect(standardOutput).toContain('still stale');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a text layer that did change is not told it is identical', async () => {
    const workingDirectory = await corpusWithArchive('=== Slide 1 ===\nThe programme moved to the treasury in April.\n');
    try {
      const { standardOutput, exitCode } = await runVkbDiff(workingDirectory);
      expect(exitCode).toBe(0);
      expect(standardOutput).toContain('1 anchor(s) differ');
      expect(standardOutput).not.toContain('identical to v1');
      expect(standardOutput).not.toContain('outside the text layer');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--json carries the classification as a field, so a script need not read the prose', async () => {
    const workingDirectory = await corpusWithArchive(EXTRACTION);
    try {
      const { standardOutput, exitCode } = await runVkbDiff(workingDirectory, '--json');
      expect(exitCode).toBe(0);
      const result = JSON.parse(standardOutput);
      expect(result).toMatchObject({
        document: 'Finance/Quarterly deck.pptx', archivedVersion: 1, textIdentical: true, anchors: []
      });
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});
