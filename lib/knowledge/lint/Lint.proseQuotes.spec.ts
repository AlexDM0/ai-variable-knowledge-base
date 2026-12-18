/** No `vkb lint` finding quotes card prose. The controls prove each rule fired on the marked phrases. */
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

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';

/** A word no finding's own vocabulary could contain, so finding it means a card's prose was quoted. */
const AUTHORED_MARKER = 'ZEPPELINHANGARPROSE';

const WORKBOOK_PATH = 'Finance/Budget.xlsx';
const WORKBOOK_TEXT = '=== Sheet: Orders ===\nRegion | Total\nNorth | 12\n';
const DECK_PATH = 'Finance/Deck.pptx';
const DECK_TEXT = '=== Slide 1 ===\nOpening.\n=== Slide 2 ===\nClosing.\n';

let corpusRoot = '';

interface LintFinding {
  subject:  string;
  rule:     string;
  severity: string;
  message:  string;
}

function runLint(asJson: boolean): { standardOutput: string; standardError: string } {
  const started = Bun.spawnSync(['bun', VKB_ENTRY_POINT, 'lint', ...(asJson ? ['--json'] : [])], { env: { PATH: process.env['PATH'] ?? '', VKB_WORK_ROOT: corpusRoot }, });
  return { standardOutput: started.stdout.toString(), standardError: started.stderr.toString() };
}

function lintFindings(): LintFinding[] {
  const { standardOutput, standardError } = runLint(true);
  try {
    return (JSON.parse(standardOutput) as { findings: LintFinding[] }).findings;
  } catch {
    throw new Error(`vkb lint --json did not return JSON:\n${standardOutput}${standardError}`);
  }
}

beforeAll(() => {
  corpusRoot = mkdtempSync(join(tmpdir(), 'vkb-lint-prose-quotes-'));
  mkdirSync(join(corpusRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(corpusRoot, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Lint', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY
    }),
  );
  const manifestFiles: Record<string, unknown> = {};
  for (const [documentPath, text] of [[WORKBOOK_PATH, WORKBOOK_TEXT], [DECK_PATH, DECK_TEXT]] as const) {
    const extractionPath = join(corpusRoot, KB_DIRECTORY, '_extracted', documentPath, 'text.txt');
    mkdirSync(dirname(extractionPath), { recursive: true });
    writeFileSync(extractionPath, text);
    manifestFiles[documentPath] = {
      path:    documentPath,
      version: 1,
      size:    text.length,
      sha256:  createHash('sha256').update(documentPath).digest('hex'),
      mtime:   '2026-01-01T00:00:00Z',
      status:  'active',
    };
  }
  writeFileSync(join(corpusRoot, KB_DIRECTORY, 'manifest.json'), JSON.stringify({ last_sync: '2026-01-01T00:00:00Z', files: manifestFiles }));

  // A workbook card: a worksheet the workbook does not have, cited by a delimited name; two
  // version-archive mentions, one in each spelling; and a process trace with prose around it.
  writeTestCardSync(join(corpusRoot, KB_DIRECTORY, SUMMARIES_DIRECTORY, 'Finance', 'Budget.json'), {
    sources:   [WORKBOOK_PATH],
    title:     'Budget',
    purpose:   `Says \`vkb diff\` meldt ${AUTHORED_MARKER} verschillen.`,
    keyPoints: [
      `- The totals sit on sheet "${AUTHORED_MARKER} prose words here".`,
      `- Earlier they were in ZQX${AUTHORED_MARKER}.pptx.v1 and in ZQXB${AUTHORED_MARKER}.docx/previous.v2.`,
    ].join('\n'),
  });
  // A deck card: a worksheet cited in a document that has none, and a slide the deck does not have,
  // with the marker written straight after the number.
  writeTestCardSync(join(corpusRoot, KB_DIRECTORY, SUMMARIES_DIRECTORY, 'Finance', 'Deck.json'), {
    sources:   [DECK_PATH],
    title:     'Deck',
    purpose:   'A written reading of this deck.',
    keyPoints: [
      `- See tabblad "${AUTHORED_MARKER} other words".`,
      `- The figure is on slide 99${AUTHORED_MARKER}.`,
    ].join('\n'),
  });
});

afterAll(() => {
  if (corpusRoot) rmSync(corpusRoot, { recursive: true, force: true });
});

describe('a finding names the rule, and never the words of the card', () => {
  test('every rule that reacts to prose fired on the marked phrases — the control', () => {
    const rulesOf = (cardName: string) => lintFindings().filter((finding) => finding.subject.includes(cardName)).map((finding) => finding.rule);
    expect(rulesOf('Budget.json')).toEqual(expect.arrayContaining(['anchor-unknown-sheet', 'cites-version-archive', 'process-trace']));
    expect(rulesOf('Deck.json')).toEqual(expect.arrayContaining(['anchor-unavailable', 'anchor-out-of-range']));
  });

  test('the JSON output carries no marker', () => {
    const { standardOutput, standardError } = runLint(true);
    expect(standardOutput).not.toContain(AUTHORED_MARKER);
    expect(standardError).not.toContain(AUTHORED_MARKER);
  });

  test('the output for a person carries no marker either', () => {
    const { standardOutput, standardError } = runLint(false);
    // The findings were printed at all, so an empty report cannot pass for a clean one.
    expect(standardOutput).toContain('(anchor-unknown-sheet)');
    expect(standardOutput).not.toContain(AUTHORED_MARKER);
    expect(standardError).not.toContain(AUTHORED_MARKER);
  });

  test('a worksheet finding still names the worksheets the DOCUMENT has', () => {
    const unknownSheet = lintFindings().find((finding) => finding.rule === 'anchor-unknown-sheet')!;
    expect(unknownSheet.message).toContain('its worksheets are: Orders');
  });
});
