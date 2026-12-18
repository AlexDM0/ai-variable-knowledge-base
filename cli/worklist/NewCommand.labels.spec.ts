// The label sweep is reproduced by hand: this suite is about what the readers make of the state it leaves.
import { mkdtemp, rm }            from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';
import { writeTestCardSync }      from '../../lib/knowledge/card/CardFixtures';
import { runVkb }                 from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';
const DOCUMENTS_DIRECTORY = '01 - Sources';
const TAKEN_OUT_FOLDER = 'Example Agency';
const KEPT_FOLDER = 'VWO';
const TAKEN_OUT_DOCUMENTS = [`${TAKEN_OUT_FOLDER}/Alex Example notes.docx`, `${TAKEN_OUT_FOLDER}/Quarterly deck.pptx`];
const KEPT_DOCUMENTS = [`${KEPT_FOLDER}/Annual plan.pptx`, `${KEPT_FOLDER}/Budget report.pdf`];
const REVIEW_CHECKPOINT = '2026-01-03T00:00:00Z';

/** Two folders of two carded documents, checkpointed: a finished corpus with nothing waiting. */
async function createProcessedCorpus(): Promise<string> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-new-labels-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Scratch',
      content_language: 'en',
      docs_dir:         DOCUMENTS_DIRECTORY,
      kb_dir:           KB_DIRECTORY,
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-new-labels-test',
    }),
  );
  const manifestFiles: Record<string, unknown> = {};
  const events: Record<string, unknown>[] = [];
  for (const [index, documentPath] of [...TAKEN_OUT_DOCUMENTS, ...KEPT_DOCUMENTS].entries()) {
    await Bun.write(join(workingDirectory, DOCUMENTS_DIRECTORY, documentPath), 'placeholder\n');
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', documentPath, 'text.txt'), '=== Slide 1 ===\nSome extracted text.\n');
    manifestFiles[documentPath] = {
      version: 1, size: 12, mtime: '2026-01-01T00:00:00Z', status: 'active'
    };
    events.push({
      ts: `2026-01-02T00:00:0${index}Z`, type: 'new', path: documentPath, version: 1
    });
    writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', documentPath.replace(/\.[a-z]+$/, '.json')), {
      title:         documentPath,
      sources:       [documentPath],
      date:          { text: '2026-01-01' },
      status:        { text: 'current', value: 'current' },
      purpose:       'A written reading of this document.',
      keyPoints:     '- The budget line moved to the treasury programme.',
      sourceVersion: 1,
    });
  }
  await Bun.write(join(workingDirectory, KB_DIRECTORY, 'manifest.json'), JSON.stringify({ last_sync: '2026-01-01T00:00:00Z', files: manifestFiles }));
  await Bun.write(join(workingDirectory, KB_DIRECTORY, 'changelog.jsonl'), events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  await Bun.write(join(workingDirectory, KB_DIRECTORY, 'review.json'), JSON.stringify({ lastReviewed: REVIEW_CHECKPOINT }));
  await rebuildIndex(workingDirectory);
  return workingDirectory;
}

async function rebuildIndex(workingDirectory: string): Promise<void> {
  const built = await runVkb(['index'], { workingDirectory });
  expect(built.exitCode, built.standardError).toBe(0);
}

async function writeLabels(workingDirectory: string, labels: Record<string, string>): Promise<void> {
  await Bun.write(join(workingDirectory, '.vkb', 'labels.json'), JSON.stringify({ mode: 'blacklist', labels }));
}

/** What the sweep leaves behind for an ignored folder: its cards gone, and every extraction folder with them. */
async function sweepTakenOutFolder(workingDirectory: string): Promise<void> {
  await rm(join(workingDirectory, KB_DIRECTORY, 'summaries', TAKEN_OUT_FOLDER), { recursive: true, force: true });
  await rm(join(workingDirectory, KB_DIRECTORY, '_extracted', TAKEN_OUT_FOLDER), { recursive: true, force: true });
}

interface WorklistRow {
  documentPath:      string;
  eventType:         string | null;
  cardState:         string;
  cardPath:          string | null;
  missingCardReason: string | null;
}

async function worklistOf(workingDirectory: string): Promise<{ documentsNeedingACard: WorklistRow[]; cardsNeedingProse: WorklistRow[]; changed: WorklistRow[] }> {
  const { standardOutput, standardError, exitCode } = await runVkb(['new', '--json'], { workingDirectory });
  expect(exitCode, standardError).toBe(0);
  return JSON.parse(standardOutput);
}

async function cardsAwaitingProseLineOf(workingDirectory: string): Promise<string> {
  const { standardOutput, standardError, exitCode } = await runVkb(['status'], { workingDirectory });
  expect(exitCode, standardError).toBe(0);
  return standardOutput.split('\n').find((line) => line.startsWith('Cards awaiting prose')) ?? '';
}

describe('a folder the labels take out and put back', () => {
  test('is never counted while ignored, and is card work once readmitted, in every reader alike', async () => {
    const workingDirectory = await createProcessedCorpus();
    try {
      const finished = await worklistOf(workingDirectory);
      expect(finished.changed).toEqual([]);
      expect(finished.documentsNeedingACard).toEqual([]);
      expect(finished.cardsNeedingProse).toEqual([]);
      expect(await cardsAwaitingProseLineOf(workingDirectory)).toBe('Cards awaiting prose  : none ✔');

      // Ignored and swept, with no sync since: the manifest still holds the folder's two documents.
      await writeLabels(workingDirectory, { [TAKEN_OUT_FOLDER]: 'ignored' });
      await sweepTakenOutFolder(workingDirectory);
      await rebuildIndex(workingDirectory);
      const whileIgnored = await worklistOf(workingDirectory);
      expect(whileIgnored.documentsNeedingACard).toEqual([]);
      expect(whileIgnored.cardsNeedingProse).toEqual([]);
      expect(await cardsAwaitingProseLineOf(workingDirectory)).toBe('Cards awaiting prose  : none ✔');

      // Readmitted: no document changed, so the review window stays empty.
      await writeLabels(workingDirectory, {});
      await rebuildIndex(workingDirectory);
      const readmitted = await worklistOf(workingDirectory);
      expect(readmitted.changed).toEqual([]);
      expect(readmitted.documentsNeedingACard.map((row) => row.documentPath)).toEqual(TAKEN_OUT_DOCUMENTS);
      for (const row of readmitted.documentsNeedingACard) {
        expect(row).toMatchObject({ eventType: null, cardState: 'none', cardPath: null });
        expect(row.missingCardReason).toContain('no extraction');
        expect(row.missingCardReason).toContain('vkb sync');
      }
      expect(await cardsAwaitingProseLineOf(workingDirectory)).toBe('Cards awaiting prose  : 2 document(s) without a card (run: vkb new)');

      const listing = await runVkb(['new'], { workingDirectory });
      expect(listing.exitCode, listing.standardError).toBe(0);
      expect(listing.standardOutput).toContain('Documents needing a card (whole corpus, checkpoint ignored) — 2:');
      for (const documentPath of TAKEN_OUT_DOCUMENTS) expect(listing.standardOutput).toContain(`  ${documentPath}\n`);
      for (const documentPath of KEPT_DOCUMENTS) expect(listing.standardOutput).not.toContain(documentPath);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});
