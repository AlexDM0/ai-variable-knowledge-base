// One document of each kind: a written card, an unreadable card, a changed and an unchanged uncarded
// document (the latter with no extraction, as a readmitted folder leaves it), and an undecided image.
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir }      from 'os';
import { join }        from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';
import { writeTestCardSync }             from '../../lib/knowledge/card/CardFixtures';
import { runVkb, type VkbCommandResult } from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';
const DOCUMENTS_DIRECTORY = '01 - Sources';

const CARDED_DOCUMENT = 'Finance/Annual plan.pptx';
const DOCUMENT_WITH_UNREADABLE_CARD = 'Finance/Budget report.pdf';
const UNREADABLE_CARD_PATH = 'summaries/Finance/Budget report.json';
const CHANGED_DOCUMENT_WITHOUT_CARD = 'Operations/Quarterly deck.pptx';
const READMITTED_DOCUMENT_WITHOUT_CARD = 'Operations/Alex Example notes.docx';
const UNDECIDED_IMAGE = 'Operations/Whiteboard.png';

const DOCUMENTS_NEEDING_A_CARD = [READMITTED_DOCUMENT_WITHOUT_CARD, CHANGED_DOCUMENT_WITHOUT_CARD];

interface WorklistRow {
  documentPath:      string;
  eventType:         string | null;
  missingCardReason: string | null;
}

interface Corpus {
  workingDirectory: string;
  homeDirectory:    string;
}

async function createCorpus(): Promise<Corpus> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-unreadable-card-'));
  // Its own home, so nothing here touches the machine's `~/.vkb`.
  const homeDirectory = await mkdtemp(join(tmpdir(), 'vkb-unreadable-card-home-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Scratch',
      content_language: 'en',
      docs_dir:         DOCUMENTS_DIRECTORY,
      kb_dir:           KB_DIRECTORY,
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-unreadable-card-test',
    }),
  );
  // No entry for the image: the mode default is not consent to read it.
  await Bun.write(join(workingDirectory, '.vkb', 'labels.json'), JSON.stringify({ mode: 'blacklist', labels: {} }));

  const extractedDocuments = [CARDED_DOCUMENT, DOCUMENT_WITH_UNREADABLE_CARD, CHANGED_DOCUMENT_WITHOUT_CARD];
  const manifestFiles: Record<string, unknown> = {};
  for (const documentPath of [...extractedDocuments, READMITTED_DOCUMENT_WITHOUT_CARD, UNDECIDED_IMAGE]) {
    await Bun.write(join(workingDirectory, DOCUMENTS_DIRECTORY, documentPath), 'placeholder\n');
    manifestFiles[documentPath] = {
      version: 1, size: 12, mtime: '2026-01-01T00:00:00Z', status: 'active'
    };
  }
  for (const documentPath of extractedDocuments) {
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', documentPath, 'text.txt'), '=== Slide 1 ===\nSome extracted text.\n');
  }
  await Bun.write(join(workingDirectory, KB_DIRECTORY, 'manifest.json'), JSON.stringify({ last_sync: '2026-01-01T00:00:00Z', files: manifestFiles }));

  writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Annual plan.json'), {
    title:         CARDED_DOCUMENT,
    sources:       [CARDED_DOCUMENT],
    date:          { text: '2026-01-01' },
    status:        { text: 'current', value: 'current' },
    purpose:       'A written reading of this document.',
    keyPoints:     '- The budget line moved to the treasury programme.',
    sourceVersion: 1,
  });
  await Bun.write(join(workingDirectory, KB_DIRECTORY, UNREADABLE_CARD_PATH), '{ "title": "Budget report", "sources": [\n');

  // The readmitted document and the image have no event.
  const events = [CARDED_DOCUMENT, DOCUMENT_WITH_UNREADABLE_CARD, CHANGED_DOCUMENT_WITHOUT_CARD].map((documentPath, index) => ({
    ts: `2026-01-02T00:00:0${index}Z`, type: 'new', path: documentPath, version: 1
  }));
  await Bun.write(join(workingDirectory, KB_DIRECTORY, 'changelog.jsonl'), events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  return { workingDirectory, homeDirectory };
}

let corpus: Corpus;
let indexRun: VkbCommandResult;

function vkb(...args: string[]): Promise<VkbCommandResult> {
  return runVkb(args, { workingDirectory: corpus.workingDirectory, environment: { VKB_HOME: corpus.homeDirectory } });
}

beforeAll(async () => {
  corpus = await createCorpus();
  indexRun = await vkb('index');
});

afterAll(async () => {
  await rm(corpus.workingDirectory, { recursive: true, force: true });
  await rm(corpus.homeDirectory, { recursive: true, force: true });
});

describe('one unreadable card among documents with none', () => {
  test('is not a document needing a card, and every row that is says scaffolding is blocked and names it', async () => {
    const { standardOutput, standardError, exitCode } = await vkb('new', '--json');
    expect(exitCode, standardError).toBe(0);
    const worklist = JSON.parse(standardOutput) as { changed: WorklistRow[]; documentsNeedingACard: WorklistRow[] };

    expect(worklist.documentsNeedingACard.map((row) => row.documentPath).sort()).toEqual(DOCUMENTS_NEEDING_A_CARD);
    for (const row of worklist.documentsNeedingACard) {
      expect(row.missingCardReason).toContain('scaffolding is blocked until the unreadable card');
      expect(row.missingCardReason).toContain(UNREADABLE_CARD_PATH);
      expect(row.missingCardReason).toContain('`vkb lint`');
    }

    const brokenRow = worklist.changed.find((row) => row.documentPath === DOCUMENT_WITH_UNREADABLE_CARD);
    expect(brokenRow?.missingCardReason).toContain(`its card ${UNREADABLE_CARD_PATH} cannot be read`);
    expect(brokenRow?.missingCardReason).toContain('`vkb lint`');
    expect(brokenRow?.missingCardReason).not.toContain('name collision');
  });

  test('is counted once, by the lint, and not in `vkb status`\'s figure', async () => {
    const lint = await vkb('lint', '--json');
    const { findings } = JSON.parse(lint.standardOutput) as { findings: { rule: string }[] };
    expect(findings.filter((finding) => finding.rule === 'card-unreadable')).toHaveLength(1);

    const status = await vkb('status');
    expect(status.exitCode, status.standardError).toBe(0);
    expect(status.standardOutput.split('\n').find((line) => line.startsWith('Cards awaiting prose')))
      .toBe('Cards awaiting prose  : 2 document(s) without a card (run: vkb new)');
  });

  test('`vkb index` and INDEX.md count by the rule `vkb status` counts by', async () => {
    expect(indexRun.exitCode, indexRun.standardError).toBe(0);
    // Not 4: the undecided image and the unreadable-card document are not waiting for a card.
    expect(indexRun.standardOutput).toContain('INDEX.md regenerated: 5 document(s), 2 without a card');
    const knowledgeBaseIndex = await Bun.file(join(corpus.workingDirectory, KB_DIRECTORY, 'INDEX.md')).text();
    expect(knowledgeBaseIndex).toContain('5 active document(s), 1 with a summary card, 2 needing one, 2 not ready for one yet');
    expect(knowledgeBaseIndex).toContain(`- \`${DOCUMENT_WITH_UNREADABLE_CARD}\` — card unreadable — (its card ${UNREADABLE_CARD_PATH} cannot be read`);
  });

  test('the human listing names the card, and its summary says which missing cards the window already counted', async () => {
    const { standardOutput, standardError, exitCode } = await vkb('new');
    expect(exitCode, standardError).toBe(0);
    expect(standardOutput).toContain(`Cards that cannot be read (whole corpus) — 1:\n  ${UNREADABLE_CARD_PATH}\n`);
    expect(standardOutput).toContain(
      '3 document(s) changed in this window; 1 card(s) cannot be read; ' +
        '2 document(s) still need a card (1 of them among those changed in this window).',
    );
  });

  test('`vkb batch prepare create` skips every document without a card, the window\'s and the rest, and says what to do', async () => {
    const { standardOutput, standardError, exitCode } = await vkb('batch', 'prepare', 'create', '--json');
    expect(exitCode, standardError).toBe(0);
    const prepared = JSON.parse(standardOutput) as { documents: unknown[]; skipped: { documentPath: string; reason: string }[]; nextSteps: string[] };

    expect(prepared.documents).toEqual([]);
    expect(prepared.skipped.map((entry) => entry.documentPath).sort()).toEqual([DOCUMENT_WITH_UNREADABLE_CARD, ...DOCUMENTS_NEEDING_A_CARD].sort());
    const readmitted = prepared.skipped.find((entry) => entry.documentPath === READMITTED_DOCUMENT_WITHOUT_CARD);
    expect(readmitted?.reason).toContain('scaffolding is blocked');
    expect(prepared.nextSteps[0]).toContain('settle every skipped document');
    expect(prepared.nextSteps.slice(1)).toEqual(['vkb lint', 'vkb new --done']);
  });

  test('`vkb new --done` refuses on the unreadable card once, as the lint error, and not again as a document nothing describes', async () => {
    const { standardOutput, exitCode } = await vkb('new', '--done');
    expect(exitCode).toBe(1);
    expect(standardOutput).toContain('card-unreadable');
    expect(standardOutput).toContain(`ERROR    ${CHANGED_DOCUMENT_WITHOUT_CARD}:`);
    expect(standardOutput).not.toContain(`ERROR    ${DOCUMENT_WITH_UNREADABLE_CARD}:`);
  });
});
