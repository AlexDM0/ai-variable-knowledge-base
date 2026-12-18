import { createHash } from 'crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join }   from 'path';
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

let corpusRoot = '';

interface LintFinding {
  subject:  string;
  rule:     string;
  severity: string;
  message:  string;
}

function lintFindings(): LintFinding[] {
  const started = Bun.spawnSync(['bun', VKB_ENTRY_POINT, 'lint', '--json'], { env: { PATH: process.env['PATH'] ?? '', VKB_WORK_ROOT: corpusRoot }, });
  const output = started.stdout.toString();
  try {
    return (JSON.parse(output) as { findings: LintFinding[] }).findings;
  } catch {
    throw new Error(`vkb lint --json did not return JSON:\n${output}${started.stderr.toString()}`);
  }
}

const rulesFor = (subjectFragment: string): string[] =>
  lintFindings()
    .filter((finding) => finding.subject.includes(subjectFragment))
    .map((finding) => finding.rule);

function manifestRecord(documentPath: string, deleted: boolean): Record<string, unknown> {
  return {
    path:    documentPath,
    version: 1,
    size:    12,
    sha256:  createHash('sha256').update(documentPath).digest('hex'),
    mtime:   '2026-01-01T00:00:00Z',
    ...(deleted ? { status: 'deleted', deleted_at: '2026-01-02' } : { status: 'active' }),
  };
}

const LIVE_DOCUMENT = 'Programma/Interview.docx';
const GONE_DOCUMENT = 'Programma/Withdrawn.docx';

function card(name: string, overrides: Partial<CardDocument>): void {
  writeTestCardSync(join(corpusRoot, KB_DIRECTORY, SUMMARIES_DIRECTORY, 'Programma', `${name}.json`), {
    title:     name,
    purpose:   'A written reading of this document.',
    keyPoints: '- One substantive point.',
    ...overrides,
  });
}

beforeAll(() => {
  corpusRoot = mkdtempSync(join(tmpdir(), 'vkb-lint-source-'));
  mkdirSync(join(corpusRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(corpusRoot, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Lint', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY 
    }),
  );
  for (const documentPath of [LIVE_DOCUMENT, GONE_DOCUMENT]) {
    mkdirSync(join(corpusRoot, KB_DIRECTORY, '_extracted', documentPath), { recursive: true });
    writeFileSync(join(corpusRoot, KB_DIRECTORY, '_extracted', documentPath, 'text.txt'), 'Some extracted words.\n');
  }
  writeFileSync(
    join(corpusRoot, KB_DIRECTORY, 'manifest.json'),
    JSON.stringify({
      last_sync: '2026-01-01T00:00:00Z',
      files:     { [LIVE_DOCUMENT]: manifestRecord(LIVE_DOCUMENT, false), [GONE_DOCUMENT]: manifestRecord(GONE_DOCUMENT, true) },
    }),
  );
});

afterAll(() => {
  if (corpusRoot) rmSync(corpusRoot, { recursive: true, force: true });
});

describe('source-deleted', () => {
  test('reports a card that still calls itself current over a document that has left the corpus', () => {
    card('Withdrawn', { sources: [GONE_DOCUMENT], status: { text: '', value: 'current' } });
    card('Interview', { sources: [LIVE_DOCUMENT] });
    expect(rulesFor('Withdrawn')).toContain('source-deleted');
  });

  test('keeps reporting even once the card says `archived` — the staleness is the point', () => {
    card('Withdrawn', {
      sources: [GONE_DOCUMENT],
      status:  { text: 'The source document left the corpus on 2026-01-02.', value: 'archived' },
    });
    expect(rulesFor('Withdrawn')).toContain('source-deleted');
  });
});

describe('duplicate-source', () => {
  test('says nothing when each card describes its own document', () => {
    card('Interview', { sources: [LIVE_DOCUMENT] });
    card('Withdrawn', { sources: [GONE_DOCUMENT], status: { text: 'gone', value: 'archived' } });
    expect(rulesFor('Interview')).not.toContain('duplicate-source');
  });

  test('reports BOTH cards when two describe one document, and names the other in each', () => {
    card('Interview', { sources: [LIVE_DOCUMENT] });
    card('Interview (copy)', { sources: [LIVE_DOCUMENT], status: { text: '', value: 'duplicate' } });

    const duplicates = lintFindings().filter((finding) => finding.rule === 'duplicate-source');
    expect(duplicates).toHaveLength(2);
    expect(duplicates.find((finding) => finding.subject.includes('Interview (copy)'))!.message).toContain('Interview.json');
    expect(duplicates.find((finding) => !finding.subject.includes('(copy)'))!.message).toContain('Interview (copy).json');
    for (const finding of duplicates) expect(finding.severity).toBe('warning');
  });
});

/** Both archive spellings: `/previous.v<N>` as written now, and `.v<N>` as older cards still spell it. */
describe('cites-version-archive', () => {
  test('reports the archive path a card cites, in the folder spelling and in the retired one', () => {
    card('Interview', {
      sources:   [LIVE_DOCUMENT],
      keyPoints: `- The figure was still on page 4 in \`${LIVE_DOCUMENT}/previous.v1.txt\`.`,
    });
    const folderSpelling = lintFindings().filter((finding) => finding.rule === 'cites-version-archive' && finding.subject.includes('Interview.json'));
    expect(folderSpelling).toHaveLength(1);
    // Counted and named by field, never quoted.
    expect(folderSpelling[0]!.message).toContain('keyPoints cites a version archive');
    expect(folderSpelling[0]!.message).not.toContain(LIVE_DOCUMENT);
    expect(folderSpelling[0]!.severity).toBe('warning');

    card('Interview', {
      sources:   [LIVE_DOCUMENT],
      keyPoints: `- The figure was still on page 4 in \`${LIVE_DOCUMENT}.v1.txt\`.`,
    });
    const retiredSpelling = lintFindings().filter((finding) => finding.rule === 'cites-version-archive' && finding.subject.includes('Interview.json'));
    expect(retiredSpelling).toHaveLength(1);
    expect(retiredSpelling[0]!.message).toContain('keyPoints cites a version archive');
  });

  test('says nothing about a card citing the document itself', () => {
    card('Interview', { sources: [LIVE_DOCUMENT], keyPoints: `- The figure is on page 4 of \`${LIVE_DOCUMENT}\`.` });
    expect(rulesFor('Interview.json')).not.toContain('cites-version-archive');
  });
});
