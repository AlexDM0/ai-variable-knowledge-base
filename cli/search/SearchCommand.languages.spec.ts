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
import { runVkb } from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';
const DUTCH_DOCUMENT = 'Research/Onderzoek.pdf';
const ENGLISH_DOCUMENT = 'Research/Survey.pdf';

// One document per language, sharing no content word but `NPS`.
const EXTRACTIONS: Record<string, string> = {
  [DUTCH_DOCUMENT]:   'De klanttevredenheid steeg in het tweede kwartaal, gemeten met de NPS.\n',
  [ENGLISH_DOCUMENT]: 'Customer satisfaction rose in the second quarter, measured with the NPS.\n',
};

interface SearchJson {
  query:             string;
  queries:           string[];
  languagesPerQuery: Record<string, string[]>;
  documents:         { doc: string; matchedQueries: string[]; matchedLanguages: string[] }[];
}

describe('vkb search --en / --nl', () => {
  let workingDirectory = '';

  beforeAll(async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-search-languages-'));
    await Bun.write(
      join(workingDirectory, '.vkb', 'config.json'),
      JSON.stringify({
        corpus_name:      'Scratch',
        content_language: 'nl',
        docs_dir:         '01 - Sources',
        kb_dir:           KB_DIRECTORY,
        output_dir:       '03 - Output',
        summaries_dir:    'summaries',
        project_id:       'vkb-search-languages-test',
      }),
    );
    for (const [documentPath, text] of Object.entries(EXTRACTIONS)) {
      await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', documentPath, 'text.txt'), text);
    }
    // The first search builds the index, so every test below reads the same one.
    const firstSearch = await runVkb(['search', 'NPS'], { workingDirectory });
    expect(firstSearch.exitCode, firstSearch.standardError).toBe(0);
  }, 60000);

  afterAll(async () => {
    await rm(workingDirectory, { recursive: true, force: true });
  });

  test('an empty language flag is refused, in the words an empty --also is', async () => {
    for (const commandLine of [['search', '--en', ''], ['search', '--nl', '   '], ['search', 'NPS', '--nl', '']]) {
      const result = await runVkb(commandLine, { workingDirectory });
      expect(result.exitCode, commandLine.join(' ')).toBe(1);
      expect(result.standardError, commandLine.join(' ')).toMatch(/^--(en|nl) takes search terms; got "\s*"\./m);
      expect(result.standardOutput, 'and nothing was searched').toBe('');
    }
  }, 30000);

  test('with neither bare terms nor a language flag there is no question, and the usage says so', async () => {
    for (const commandLine of [['search'], ['search', '--json'], ['search', '--also', 'NPS']]) {
      const result = await runVkb(commandLine, { workingDirectory });
      expect(result.exitCode, commandLine.join(' ')).toBe(1);
      expect(result.standardError, commandLine.join(' ')).toContain('Usage: vkb search ["<terms>"] [--en "<terms>"]... [--nl "<terms>"]...');
    }
  }, 30000);

  test('the language flags alone are a question, and each phrasing is named with its language', async () => {
    const result = await runVkb(['search', '--nl', 'klanttevredenheid', '--en', 'customer satisfaction'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    expect(result.standardOutput).toContain('  matched: klanttevredenheid [nl]');
    expect(result.standardOutput).toContain('  matched: customer satisfaction [en]');
    expect(result.standardOutput).toContain('(#N is a fused rank across 2 queries, not a score; run one query for BM25 scores)');
  }, 30000);

  test('the phrasings are asked bare terms first, then by language in a fixed order, then --also', async () => {
    const result = await runVkb(
      ['search', 'kwartaal', '--nl', 'klanttevredenheid', '--also', 'quarter', '--en', 'customer satisfaction', '--json'],
      { workingDirectory },
    );
    expect(result.exitCode, result.standardError).toBe(0);
    const answer = JSON.parse(result.standardOutput) as SearchJson;
    expect(answer.query).toBe('kwartaal');
    expect(answer.queries).toEqual(['kwartaal', 'customer satisfaction', 'klanttevredenheid', 'quarter']);
    expect(answer.languagesPerQuery).toEqual({
      'kwartaal':              [],
      'customer satisfaction': ['en'],
      'klanttevredenheid':     ['nl'],
      'quarter':               [],
    });
    const dutchHit = answer.documents.find((hit) => hit.doc === DUTCH_DOCUMENT);
    expect(dutchHit?.matchedLanguages, 'the bare terms name no language, so only the Dutch phrasing counts').toEqual(['nl']);
  }, 30000);

  test('one text under both flags is one query carrying both languages', async () => {
    const asJson = await runVkb(['search', '--nl', 'NPS', '--en', 'NPS', '--json'], { workingDirectory });
    expect(asJson.exitCode, asJson.standardError).toBe(0);
    const answer = JSON.parse(asJson.standardOutput) as SearchJson;
    expect(answer.queries).toEqual(['NPS']);
    expect(answer.languagesPerQuery).toEqual({ NPS: ['en', 'nl'] });
    expect(answer.documents.map((hit) => hit.doc).sort()).toEqual([DUTCH_DOCUMENT, ENGLISH_DOCUMENT]);
    for (const hit of answer.documents) expect(hit.matchedLanguages).toEqual(['en', 'nl']);

    const human = await runVkb(['search', '--nl', 'NPS', '--en', 'NPS'], { workingDirectory });
    expect(human.standardOutput).toContain('score ');
    expect(human.standardOutput).not.toContain('fused rank');
    expect(human.standardOutput).not.toContain('matched: ');

    const fused = await runVkb(['search', '--nl', 'NPS', '--en', 'NPS', '--also', 'kwartaal'], { workingDirectory });
    expect(fused.standardOutput).toContain('  matched: NPS [en/nl], kwartaal');
  }, 30000);
});
