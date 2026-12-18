/** The citation scan never reads `quality.basis`; the second test is the control showing the same sentence in ordinary prose still reports. */
import { createHash } from 'crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir }        from 'os';
import { dirname, join } from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';
import { VKB_ENTRY_POINT }   from '../../tooling/dev/CliProcess';
import { writeTestCardSync } from '../card/CardFixtures';
import type { CardDocument } from '../card/CardSchema';

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';

/** A three-slide deck, so "slide 30" is a number it certainly does not have. */
const DECK_PATH = 'Programma/Deck.pptx';
const ESTIMATE_PATH = 'Programma/Estimate.pptx';
const DECK_TEXT = '=== Slide 1 ===\nOpening.\n=== Slide 2 ===\nMiddle.\n=== Slide 3 ===\nClosing.\n';
const BASIS_NAMING_A_SLIDE_THE_DECK_LACKS = 'A **draft**: the totals on slide 30 do not add up, and no approver is named.';

let corpusRoot = '';

interface LintFinding {
  subject:  string;
  rule:     string;
  severity: string;
  message:  string;
}

function findingsFor(subjectFragment: string): LintFinding[] {
  const started = Bun.spawnSync(['bun', VKB_ENTRY_POINT, 'lint', '--json'], { env: { PATH: process.env['PATH'] ?? '', VKB_WORK_ROOT: corpusRoot }, });
  const output = started.stdout.toString();
  let reported: { findings: LintFinding[] };
  try {
    reported = JSON.parse(output) as { findings: LintFinding[] };
  } catch {
    throw new Error(`vkb lint --json did not return JSON:\n${output}${started.stderr.toString()}`);
  }
  return reported.findings.filter((finding) => finding.subject.includes(subjectFragment));
}

function writeCard(name: string, overrides: Partial<CardDocument>): void {
  writeTestCardSync(join(corpusRoot, KB_DIRECTORY, SUMMARIES_DIRECTORY, 'Programma', `${name}.json`), {
    title:     name,
    purpose:   'A written reading of this document.',
    keyPoints: '- One substantive point.',
    ...overrides,
  });
}

beforeAll(() => {
  corpusRoot = mkdtempSync(join(tmpdir(), 'vkb-lint-quality-'));
  mkdirSync(join(corpusRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(corpusRoot, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Lint', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY
    }),
  );

  const manifestFiles: Record<string, unknown> = {};
  // One document per card, so `duplicate-source` never fires.
  for (const documentPath of [DECK_PATH, ESTIMATE_PATH]) {
    const extractionPath = join(corpusRoot, KB_DIRECTORY, '_extracted', documentPath, 'text.txt');
    mkdirSync(dirname(extractionPath), { recursive: true });
    writeFileSync(extractionPath, DECK_TEXT);
    manifestFiles[documentPath] = {
      path:    documentPath,
      version: 1,
      size:    DECK_TEXT.length,
      sha256:  createHash('sha256').update(documentPath).digest('hex'),
      mtime:   '2026-01-01T00:00:00Z',
      status:  'active',
    };
  }
  writeFileSync(
    join(corpusRoot, KB_DIRECTORY, 'manifest.json'),
    JSON.stringify({ last_sync: '2026-01-01T00:00:00Z', files: manifestFiles }),
  );
});

afterAll(() => {
  if (corpusRoot) rmSync(corpusRoot, { recursive: true, force: true });
});

describe('a slide number inside `quality.basis`', () => {
  test('produces NOTHING — the estimate is not prose the card cites the document in', () => {
    writeCard('Estimate', {
      sources: [ESTIMATE_PATH],
      quality: { estimate: 0.2, basis: BASIS_NAMING_A_SLIDE_THE_DECK_LACKS },
    });
    expect(findingsFor('Estimate')).toEqual([]);
  });

  test('the very same sentence in the card\'s own prose still reports, so the scan itself is intact', () => {
    writeCard('Deck', {
      sources:   [DECK_PATH],
      keyPoints: `- ${BASIS_NAMING_A_SLIDE_THE_DECK_LACKS}`,
    });
    const [finding] = findingsFor('Deck').filter((each) => each.rule === 'anchor-out-of-range');
    expect(finding?.severity).toBe('error');
    expect(finding?.message).toContain('slide 30');
  });
});
