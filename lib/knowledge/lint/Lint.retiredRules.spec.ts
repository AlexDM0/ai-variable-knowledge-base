/** The rules retired with card verification and the card changelog stay silent; `card-stale` is the control. */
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
  expect,
  test
} from 'bun:test';
import { VKB_ENTRY_POINT } from '../../tooling/dev/CliProcess';
import { testCard }        from '../card/CardFixtures';

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';
const RETIRED_RULES = ['verification-unsound', 'verification-stale', 'verification-extraction-replaced', 'missing-changelog'];

const RESTAMPED_DOCUMENT = 'Programma/Restamped.docx';
const BEHIND_DOCUMENT = 'Programma/Behind.docx';

let corpusRoot = '';

interface LintFinding {
  subject:  string;
  rule:     string;
  severity: string;
  message:  string;
}

function lintFindings(): LintFinding[] {
  const started = Bun.spawnSync(['bun', VKB_ENTRY_POINT, 'lint', '--json'], { env: { PATH: process.env['PATH'] ?? '', VKB_WORK_ROOT: corpusRoot } });
  const output = started.stdout.toString();
  try {
    return (JSON.parse(output) as { findings: LintFinding[] }).findings;
  } catch {
    throw new Error(`vkb lint --json did not return JSON:\n${output}${started.stderr.toString()}`);
  }
}

function manifestRecord(documentPath: string): Record<string, unknown> {
  return {
    path:    documentPath,
    version: 2,
    size:    12,
    sha256:  createHash('sha256').update(documentPath).digest('hex'),
    mtime:   '2026-01-01T00:00:00Z',
    status:  'active',
  };
}

/** Raw JSON, because the card type no longer has `verified` and a typed fixture would not compile. */
function writeLegacyCard(name: string, sourceDocument: string, sourceVersion: number, verified: Record<string, unknown>): void {
  const cardPath = join(corpusRoot, KB_DIRECTORY, SUMMARIES_DIRECTORY, 'Programma', `${name}.json`);
  const legacy: Record<string, unknown> = {
    ...testCard({
      title:     name,
      sources:   [sourceDocument],
      purpose:   'A written reading of this document.',
      keyPoints: '- One substantive point.',
      sourceVersion,
    }),
    changelog: [],
    verified,
  };
  mkdirSync(dirname(cardPath), { recursive: true });
  writeFileSync(cardPath, `${JSON.stringify(legacy, null, 2)}\n`);
}

beforeAll(() => {
  corpusRoot = mkdtempSync(join(tmpdir(), 'vkb-lint-retired-'));
  mkdirSync(join(corpusRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(corpusRoot, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Lint', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY
    }),
  );
  for (const documentPath of [RESTAMPED_DOCUMENT, BEHIND_DOCUMENT]) {
    mkdirSync(join(corpusRoot, KB_DIRECTORY, '_extracted', documentPath), { recursive: true });
    writeFileSync(join(corpusRoot, KB_DIRECTORY, '_extracted', documentPath, 'text.txt'), 'Some extracted words.\n');
  }
  writeFileSync(
    join(corpusRoot, KB_DIRECTORY, 'manifest.json'),
    JSON.stringify({
      last_sync: '2026-01-01T00:00:00Z',
      files:     { [RESTAMPED_DOCUMENT]: manifestRecord(RESTAMPED_DOCUMENT), [BEHIND_DOCUMENT]: manifestRecord(BEHIND_DOCUMENT) },
    }),
  );
  // Restamped at v2 while an unsound verification over a digest the extraction lacks stands on v1.
  writeLegacyCard('Restamped', RESTAMPED_DOCUMENT, 2, {
    sourceVersion: 1, extractionSha256: 'f'.repeat(64), extractorVersion: 7, sound: false, unresolved: []
  });
  // Still at v1 against a v2 document, with no changelog to say what moved.
  writeLegacyCard('Behind', BEHIND_DOCUMENT, 1, {
    sourceVersion: 1, extractionSha256: null, extractorVersion: 7, sound: true, unresolved: null
  });
});

afterAll(() => {
  if (corpusRoot) rmSync(corpusRoot, { recursive: true, force: true });
});

test('a card with an unsound, stale, replaced verification and no changelog raises none of the retired rules', () => {
  const findings = lintFindings();
  expect(findings.map((finding) => finding.rule).filter((rule) => RETIRED_RULES.includes(rule))).toEqual([]);
  expect(findings.filter((finding) => finding.subject.includes('Restamped'))).toEqual([]);
  // The control: the lint still compared cards with the manifest.
  expect(findings.filter((finding) => finding.subject.includes('Behind')).map((finding) => finding.rule)).toEqual(['card-stale']);
}, 60000);
