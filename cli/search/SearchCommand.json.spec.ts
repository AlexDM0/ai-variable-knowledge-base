import { mkdtemp, rm }            from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';
import { writeTestCardSync }      from '../../lib/knowledge/card/CardFixtures';
import { TOOL_ROOT }              from '../../lib/platform/ToolRoot';

const KB_DIRECTORY = '02 - Knowledgebase';
const DOCUMENT_PATH = 'Finance/Quarterly deck.pptx';

interface CommandResult {
  standardOutput: string;
  standardError:  string;
  exitCode:       number;
}

async function runVkb(workingDirectory: string, ...commandArguments: string[]): Promise<CommandResult> {
  const started = Bun.spawn(['bun', join(TOOL_ROOT, 'vkb.ts'), ...commandArguments], {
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

// Written into the card's key points and nowhere else, so finding it on stdout is card prose being shown.
const CARD_ONLY_PROSE = 'stewardship council signed off the escalation ladder';

/** One document with an extraction and a written card; `embedding_model` stays `none`, so fusion falls back. */
async function createSearchableCorpus(
  cardStatus: 'current' | 'archived' | 'draft' | 'duplicate' | 'unknown' = 'current',
  cardConfidential = false,
): Promise<string> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-search-json-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Scratch',
      content_language: 'en',
      docs_dir:         '01 - Sources',
      kb_dir:           KB_DIRECTORY,
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-search-json-test',
    }),
  );
  await Bun.write(
    join(workingDirectory, KB_DIRECTORY, '_extracted', DOCUMENT_PATH, 'text.txt'),
    '=== Slide 1 ===\nThe treasury programme absorbed the budget line for the quarter.\n\n=== Slide 2 ===\nThe steering group meets in March.\n',
  );
  writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Quarterly deck.json'), {
    title:         DOCUMENT_PATH,
    sources:       [DOCUMENT_PATH],
    date:          { text: '2026-01-01' },
    status:        { text: cardStatus, value: cardStatus },
    confidential:  { text: cardConfidential ? 'yes' : 'no', value: cardConfidential, markers: [] },
    purpose:       'A written reading of this deck.',
    // Each key point cites a different slide, so the matched anchor is attributable.
    keyPoints:     `- The treasury programme absorbed a budget line, slide 1.\n- The ${CARD_ONLY_PROSE}, slide 2.`,
    sourceVersion: 1,
  });
  return workingDirectory;
}

/** The card hit's row and the lines under it, up to the next hit: other hits legitimately name anchors. */
function cardHitBlockOf(standardOutput: string): string {
  const lines = standardOutput.split('\n');
  const rowIndex = lines.findIndex((line) => line.includes('(matched on its summary)'));
  if (rowIndex === -1) return '';
  const linesUnderIt = lines.slice(rowIndex + 1);
  const nextHit = linesUnderIt.findIndex((line) => line.startsWith('■'));
  return [lines[rowIndex], ...(nextHit === -1 ? linesUnderIt : linesUnderIt.slice(0, nextHit))].join('\n');
}

const EXPECTED_TOP_LEVEL_KEYS = [
  'query',
  'queries',
  'documents',
  'documentMatchCount',
  'expansionsPerQuery',
  'ranking',
  'fallback',
  'denseModel',
  'denseOnlyDocumentCount',
  'languagesPerQuery',
];

// `score` is present only because one query was asked; `reading` is absent because no chunk is an authored reading.
const EXPECTED_HIT_KEYS = [
  'doc',
  'anchor',
  'ordinal',
  'category',
  'score',
  'language',
  'snippet',
  'status',
  'confidential',
  'reliability',
  'matchedKeyPointAnchors',
  'rank',
  'matchedQueries',
  'matchedRankers',
  'matchedLanguages',
];

describe('vkb search --json', () => {
  test('states the whole shape without flags, and on a corpus that opted out says the ranking is lexical and why', async () => {
    const workingDirectory = await createSearchableCorpus();
    try {
      const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'search', 'treasury', '--json');
      expect(exitCode).toBe(0);
      expect(standardError).toContain('No index found');
      expect(standardError).not.toContain('lexically');
      const answer = JSON.parse(standardOutput);

      expect(Object.keys(answer)).toEqual(EXPECTED_TOP_LEVEL_KEYS);
      expect(answer.query).toBe('treasury');
      expect(answer.queries).toEqual(['treasury']);
      expect(answer.ranking).toBe('lexical');
      expect(answer.fallback).toBe('disabled');
      expect(answer.denseModel).toBeNull();
      expect(answer.denseOnlyDocumentCount).toBe(0);

      expect(answer.documents.length).toBeGreaterThan(0);
      const extractionHit = answer.documents.find((hit: { anchor: string }) => hit.anchor !== 'card');
      expect(Object.keys(extractionHit)).toEqual(EXPECTED_HIT_KEYS);
      expect(extractionHit.reliability).toBe(1);
      expect(extractionHit.doc).toBe(DOCUMENT_PATH);
      expect(extractionHit.status, 'the card\'s status, on the extraction\'s hit').toBe('current');
      expect(extractionHit.confidential).toBe(false);
      expect(extractionHit.matchedKeyPointAnchors, 'the key is kept, and empty').toEqual([]);
      const cardHit = answer.documents.find((hit: { anchor: string }) => hit.anchor === 'card');
      expect(cardHit.matchedKeyPointAnchors).toEqual(['slide 1']);
      const human = await runVkb(workingDirectory, 'search', 'treasury');
      expect(human.exitCode, human.standardError).toBe(0);
      const cardRow = cardHitBlockOf(human.standardOutput);
      expect(cardRow, 'the card placed its document, and the row says how').toContain(`${DOCUMENT_PATH} (matched on its summary)`);
      expect(cardRow, 'no anchor under the card row').not.toContain('slide');
      expect(answer.documents.some((hit: { anchor: string }) => hit.anchor === 'card'), 'the card chunk is a hit here').toBe(true);
      for (const hit of answer.documents) expect(Object.keys(hit), `${hit.doc} ${hit.anchor}`).toEqual(EXPECTED_HIT_KEYS);
      expect(extractionHit.matchedQueries).toEqual(['treasury']);
      expect(answer.documents.every((hit: { matchedRankers: string[] }) => JSON.stringify(hit.matchedRankers) === '["bm25"]')).toBe(true);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--hybrid on a corpus that opted out keeps the shape, names the fallback, and exits 0', async () => {
    const workingDirectory = await createSearchableCorpus();
    try {
      const withoutHybrid = await runVkb(workingDirectory, 'search', 'treasury', '--json');
      const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'search', 'treasury', '--hybrid', '--json');
      expect(exitCode).toBe(0);
      const answer = JSON.parse(standardOutput);

      expect(Object.keys(answer), 'the same document, field for field and in the same order').toEqual(EXPECTED_TOP_LEVEL_KEYS);
      expect(answer.ranking).toBe('lexical');
      expect(answer.fallback).toBe('disabled');
      expect(answer.denseModel).toBeNull();
      expect(answer.denseOnlyDocumentCount).toBe(0);
      expect(answer.documents).toEqual(JSON.parse(withoutHybrid.standardOutput).documents);
      expect(Object.keys(answer.documents.find((hit: { anchor: string }) => hit.anchor !== 'card'))).toEqual(EXPECTED_HIT_KEYS);

      const notices = standardError.split('\n').filter((line) => line.includes('lexically'));
      expect(notices.length, 'exactly one fallback line').toBe(1);
      expect(notices[0]).toContain('embedding_model');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('standard output is JSON and nothing else, in both modes', async () => {
    const workingDirectory = await createSearchableCorpus();
    try {
      for (const commandArguments of [['search', 'treasury', '--json'], ['search', 'treasury', '--hybrid', '--json']]) {
        const { standardOutput } = await runVkb(workingDirectory, ...commandArguments);
        expect(standardOutput.trimStart().startsWith('{'), `${commandArguments.join(' ')} emits a document`).toBe(true);
        expect(() => JSON.parse(standardOutput)).not.toThrow();
      }
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('the key sets are the same plain, with --en and --nl, and with --hybrid', async () => {
    const workingDirectory = await createSearchableCorpus();
    try {
      // No field may appear only for one flag combination.
      const commandLines = [
        ['search', 'treasury', '--json'],
        ['search', '--nl', 'treasury', '--en', 'budget', '--json'],
        ['search', 'treasury', '--hybrid', '--json'],
        ['search', 'treasury', '--nl', 'begroting', '--en', 'budget', '--hybrid', '--json'],
      ];
      for (const commandLine of commandLines) {
        const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, ...commandLine);
        expect(exitCode, standardError).toBe(0);
        const answer = JSON.parse(standardOutput);
        expect(Object.keys(answer), commandLine.join(' ')).toEqual(EXPECTED_TOP_LEVEL_KEYS);
        expect(answer.documents.length, commandLine.join(' ')).toBeGreaterThan(0);
        // `score` depends on the query count; compared as a set, since fused and single-query hits order `rank` differently.
        const expectedKeySet = EXPECTED_HIT_KEYS.filter((key) => key !== 'score').sort();
        for (const hit of answer.documents) {
          expect(Object.keys(hit).filter((key) => key !== 'score').sort(), `${commandLine.join(' ')}: ${hit.doc} ${hit.anchor}`)
            .toEqual(expectedKeySet);
        }
      }

      const untagged = JSON.parse((await runVkb(workingDirectory, 'search', 'treasury', '--json')).standardOutput);
      expect(untagged.languagesPerQuery, 'present with no language flag, and empty').toEqual({ treasury: [] });
      expect(untagged.documents.every((hit: { matchedLanguages: string[] }) => hit.matchedLanguages.length === 0)).toBe(true);

      const tagged = JSON.parse((await runVkb(workingDirectory, 'search', '--nl', 'treasury', '--en', 'budget', '--json')).standardOutput);
      expect(tagged.queries).toEqual(['budget', 'treasury']);
      expect(tagged.query).toBe('budget');
      expect(tagged.languagesPerQuery).toEqual({ budget: ['en'], treasury: ['nl'] });
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a document found only through its card is named, and not one word of the card is shown', async () => {
    const workingDirectory = await createSearchableCorpus();
    try {
      // `stewardship` is written only in the card, so every hit of this query is the card's.
      for (const extraArguments of [[], ['--hybrid']]) {
        const human = await runVkb(workingDirectory, 'search', 'stewardship', ...extraArguments);
        expect(human.exitCode, human.standardError).toBe(0);
        expect(human.standardOutput, 'the document is named, and says how it was found').toContain(`${DOCUMENT_PATH} (matched on its summary)`);
        expect(human.standardOutput, 'no card prose').not.toContain(CARD_ONLY_PROSE);
        expect(human.standardOutput, 'not even the purpose').not.toContain('A written reading of this deck');
        expect(human.standardOutput, 'no line naming the card').not.toMatch(/^\s*card:/m);
        expect(human.standardOutput, 'nor its path anywhere').not.toContain('summaries/');

        const machine = await runVkb(workingDirectory, 'search', 'stewardship', '--json', ...extraArguments);
        expect(machine.exitCode, machine.standardError).toBe(0);
        expect(machine.standardOutput, 'no card prose in --json either').not.toContain(CARD_ONLY_PROSE);
        expect(machine.standardOutput, 'nor the card\'s path').not.toContain('summaries/');
        const answer = JSON.parse(machine.standardOutput);
        expect(answer.documents.length, 'the card did find the document').toBeGreaterThan(0);
        for (const hit of answer.documents) {
          expect(hit.anchor, 'every hit is the card\'s').toBe('card');
          expect(hit.snippet, 'the key is kept, and empty').toBe('');
          expect(Object.hasOwn(hit, 'card'), 'and no hit names the card file').toBe(false);
          expect(hit.matchedKeyPointAnchors, 'where to open the document').toEqual(['slide 2']);
        }
        expect(human.standardOutput, 'no anchor list under the card row').not.toContain('slide 2');
      }
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a card\'s status and confidentiality are shown beside the document only when they say something', async () => {
    const flaggedDirectory = await createSearchableCorpus('archived', true);
    const plainDirectory = await createSearchableCorpus();
    try {
      const flagged = await runVkb(flaggedDirectory, 'search', 'treasury');
      expect(flagged.exitCode, flagged.standardError).toBe(0);
      const flaggedTitles = flagged.standardOutput.split('\n').filter((line) => line.startsWith('■ '));
      expect(flaggedTitles.length).toBeGreaterThan(0);
      for (const title of flaggedTitles) expect(title, 'every hit of the document says so').toContain('[archived]  confidential');
      const flaggedJson = JSON.parse((await runVkb(flaggedDirectory, 'search', 'treasury', '--json')).standardOutput);
      expect(flaggedJson.documents.every((hit: { status: string; confidential: boolean }) => hit.status === 'archived' && hit.confidential)).toBe(true);

      const plain = await runVkb(plainDirectory, 'search', 'treasury');
      expect(plain.standardOutput).not.toContain('[current]');
      expect(plain.standardOutput).not.toContain('confidential');
    } finally {
      await rm(flaggedDirectory, { recursive: true, force: true });
      await rm(plainDirectory, { recursive: true, force: true });
    }
  });

  test('the human output of --hybrid says which ranking it is, even when it fell back', async () => {
    const workingDirectory = await createSearchableCorpus();
    try {
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'search', 'treasury', '--hybrid');
      expect(exitCode).toBe(0);
      expect(standardOutput).toContain('score ');
      expect(standardOutput).not.toContain('rankers:');
      expect(standardOutput).not.toContain('fused rank of BM25 and dense retrieval');
      expect(standardOutput).not.toContain('found only by meaning');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--embedding-only on a corpus with no dense side refuses: exit 1, nothing on stdout, the state and the remedy on stderr', async () => {
    const workingDirectory = await createSearchableCorpus();
    try {
      for (const extraArguments of [[], ['--json']]) {
        const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'search', 'treasury', '--embedding-only', ...extraArguments);
        expect(exitCode, `with ${extraArguments.join(' ') || 'no extra flags'}`).toBe(1);
        expect(standardOutput).toBe('');
        expect(standardError).toContain('--embedding-only');
        expect(standardError).toContain('embedding_model');
        expect(standardError).not.toContain('searching lexically');
      }
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--hybrid and --embedding-only together are refused before anything is searched', async () => {
    const workingDirectory = await createSearchableCorpus();
    try {
      const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'search', 'treasury', '--hybrid', '--embedding-only', '--json');
      expect(exitCode).toBe(1);
      expect(standardOutput).toBe('');
      expect(standardError).toContain('contradict');
      expect(standardError).toContain('--hybrid');
      expect(standardError).toContain('--embedding-only');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--lexical is BM25 alone: no fallback to report, no notice, and it contradicts the two dense flags', async () => {
    const workingDirectory = await createSearchableCorpus();
    try {
      const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'search', 'treasury', '--lexical', '--json');
      expect(exitCode).toBe(0);
      expect(standardError).not.toContain('lexically');
      const answer = JSON.parse(standardOutput);
      expect(Object.keys(answer)).toEqual(EXPECTED_TOP_LEVEL_KEYS);
      expect(answer.ranking).toBe('lexical');
      expect(answer.fallback).toBe('none');
      expect(answer.denseModel).toBeNull();
      const byDefault = JSON.parse((await runVkb(workingDirectory, 'search', 'treasury', '--json')).standardOutput);
      expect(answer.documents).toEqual(byDefault.documents);

      for (const contradiction of [['--lexical', '--embedding-only'], ['--lexical', '--hybrid']]) {
        const refused = await runVkb(workingDirectory, 'search', 'treasury', ...contradiction, '--json');
        expect(refused.exitCode, contradiction.join(' ')).toBe(1);
        expect(refused.standardOutput).toBe('');
        expect(refused.standardError).toContain('contradict');
        for (const flagName of contradiction) expect(refused.standardError, `${contradiction.join(' ')} names ${flagName}`).toContain(flagName);
      }
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});
