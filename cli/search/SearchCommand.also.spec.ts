import { existsSync }  from 'fs';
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
import { writeTestCardSync } from '../../lib/knowledge/card/CardFixtures';
import { runVkb }            from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';

// "forecasts" is absent while "forecast" is present: the suffix fallback's case.
const EXTRACTIONS: Record<string, string> = {
  'Finance/one.pdf': 'The treasury forecast for the programme, with the approval meeting recorded.\n',
  'Finance/two.pdf': 'Governance notes about the steering committee and its decision rights.\n',
};

async function createSearchCorpus(additionalExtractions: Record<string, string> = {}): Promise<string> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-search-also-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Scratch',
      content_language: 'en',
      docs_dir:         '01 - Sources',
      kb_dir:           KB_DIRECTORY,
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-search-also-test',
    }),
  );
  const manifestFiles: Record<string, unknown> = {};
  for (const [documentPath, text] of Object.entries({ ...EXTRACTIONS, ...additionalExtractions })) {
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', documentPath, 'text.txt'), text);
    await Bun.write(join(workingDirectory, '01 - Sources', documentPath), 'placeholder\n');
    manifestFiles[documentPath] = {
      version: 1, size: 12, mtime: '2026-01-01T00:00:00Z', status: 'active'
    };
    writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', documentPath.replace(/\.pdf$/, '.json')), {
      title:   documentPath,
      sources: [documentPath],
      date:    { text: '2026-01-01' },
      purpose: 'A written reading of this report.',
    });
  }
  await Bun.write(join(workingDirectory, KB_DIRECTORY, 'manifest.json'), JSON.stringify({ last_sync: '2026-01-01T00:00:00Z', files: manifestFiles }));
  await runVkb(['index'], { workingDirectory });
  return workingDirectory;
}

interface SearchJson {
  query:              string;
  queries:            string[];
  documents:          { doc: string; score?: number; rank: number; matchedQueries: string[] }[];
  documentMatchCount: number;
  expansionsPerQuery: Record<string, {
    token: string; weight: number; expandedFrom?: string; reason?: string; label?: string
  }[]>;
}

function expansionGroupsPrintedFor(standardOutput: string, query: string): string[] {
  const prefix = `expanded "${query}": `;
  const line = standardOutput.split('\n').find((candidate) => candidate.startsWith(prefix));
  return line === undefined ? [] : line.slice(prefix.length).split('; ');
}

describe('vkb search --also', () => {
  let workingDirectory = '';

  beforeAll(async () => {
    workingDirectory = await createSearchCorpus();
  }, 60000);

  afterAll(async () => {
    await rm(workingDirectory, { recursive: true, force: true });
  });

  test('an empty --also value is refused rather than fused in as a query nobody typed', async () => {
    const result = await runVkb(['search', 'treasury', '--also', ''], { workingDirectory });
    expect(result.exitCode).toBe(1);
    expect(result.standardError).toContain('--also takes search terms');
  }, 30000);

  test('several queries print a rank where the score was, and no fused number anywhere', async () => {
    const result = await runVkb(['search', 'treasury', '--also', 'governance'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    expect(result.standardOutput).toContain('  matched: ');
    expect(result.standardOutput).toMatch(/ {2}#1$/m);
    // The label followed by a number: the footer's own sentence says "score".
    expect(result.standardOutput).not.toMatch(/score \d/);
    expect(result.standardOutput).not.toContain('fused 0.');
    expect(result.standardOutput).toContain('(#N is a fused rank across 2 queries, not a score; run one query for BM25 scores)');
  }, 30000);

  test('one query is a BM25 score and says nothing about matching', async () => {
    const result = await runVkb(['search', 'treasury'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    expect(result.standardOutput).toContain('score ');
    expect(result.standardOutput).not.toContain('fused ');
    expect(result.standardOutput).not.toContain('matched: ');
    expect(result.standardOutput).not.toMatch(/ {2}#\d/);
  }, 30000);

  test('--json carries every query, the queries each hit matched, and still the first query as `query`', async () => {
    const result = await runVkb(['search', 'treasury', '--also', 'governance', '--json'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.standardOutput) as SearchJson;
    expect(parsed.query).toBe('treasury');
    expect(parsed.queries).toEqual(['treasury', 'governance']);
    expect(parsed.documents.length).toBeGreaterThan(0);
    for (const hit of parsed.documents) {
      expect(hit.matchedQueries.length).toBeGreaterThan(0);
      for (const matchedQuery of hit.matchedQueries) expect(parsed.queries).toContain(matchedQuery);
      expect(hit.score, 'no fused hit carries a score').toBeUndefined();
      expect(typeof hit.rank).toBe('number');
    }
    expect(parsed.documents.map((hit) => hit.rank)).toEqual(parsed.documents.map((_unusedHit, position) => position + 1));
    expect(parsed.documents.map((hit) => hit.doc).sort()).toEqual(['Finance/one.pdf', 'Finance/two.pdf']);
    expect(Object.keys(parsed.expansionsPerQuery).sort()).toEqual(['governance', 'treasury']);
  }, 30000);

  test('a query asked twice is one query, and the matched: line names it once', async () => {
    const result = await runVkb(['search', 'treasury', '--also', 'governance', '--also', 'governance'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    const matchedLines = result.standardOutput.split('\n').filter((line) => line.trim().startsWith('matched: '));
    expect(matchedLines.length, 'the fused run labels its hits').toBeGreaterThan(0);
    for (const matchedLine of matchedLines) {
      const queriesNamed = matchedLine.trim().slice('matched: '.length).split(', ');
      expect(queriesNamed, 'each query is named once').toEqual([...new Set(queriesNamed)]);
    }
  }, 30000);

  test('a word the index has no document for is retried without its suffix, and the retry is printed', async () => {
    const result = await runVkb(['search', 'forecasts'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    expect(result.standardOutput).toContain('expanded "forecasts": forecasts → forecast (suffix ×0.35)');

    const asJson = await runVkb(['search', 'forecasts', '--json'], { workingDirectory });
    const parsed = JSON.parse(asJson.standardOutput) as SearchJson;
    expect(parsed.expansionsPerQuery['forecasts']).toEqual([{
      token: 'forecast', weight: 0.35, expandedFrom: 'forecasts', reason: 'suffix'
    }]);
  }, 30000);

  test('a query nothing expanded prints no expanded line at all', async () => {
    const result = await runVkb(['search', 'treasury'], { workingDirectory });
    expect(result.standardOutput).not.toContain('expanded "');
  }, 30000);
});

// The glossary is written after `vkb index`: a glossary to expand from and no compiled table.
describe('vkb search builds nothing', () => {
  let workingDirectory = '';

  beforeAll(async () => {
    workingDirectory = await createSearchCorpus();
    await Bun.write(
      join(workingDirectory, KB_DIRECTORY, 'glossary.md'),
      '# Glossary\n\n| Abbreviation | Meaning |\n| --- | --- |\n| EXA | Example Agency |\n',
    );
  }, 60000);

  afterAll(async () => {
    await rm(workingDirectory, { recursive: true, force: true });
  });

  test('an uncompiled expansion table is reported on stderr and not built', async () => {
    const expansionFile = join(workingDirectory, KB_DIRECTORY, 'index', 'expansion.json');
    expect(existsSync(expansionFile), 'the fixture starts with no compiled table').toBe(false);

    const result = await runVkb(['search', 'treasury'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    expect(result.standardError).toContain('Glossary expansions are not built for this index — run `vkb index`; searching without them.');
    expect(result.standardOutput).toContain('Finance/one.pdf');
    expect(existsSync(expansionFile), 'and the query wrote nothing').toBe(false);
  }, 30000);

  test('--json still emits a JSON document, with the notice on stderr where it cannot corrupt it', async () => {
    const result = await runVkb(['search', 'treasury', '--json'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    expect(result.standardError).toContain('Glossary expansions are not built for this index');
    expect(() => JSON.parse(result.standardOutput) as SearchJson).not.toThrow();
  }, 30000);

  test('`vkb index` is what builds it, and search then says nothing', async () => {
    const indexResult = await runVkb(['index'], { workingDirectory });
    expect(indexResult.exitCode).toBe(0);
    expect(existsSync(join(workingDirectory, KB_DIRECTORY, 'index', 'expansion.json')), 'the writing command wrote it').toBe(true);

    const result = await runVkb(['search', 'treasury'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    expect(result.standardError).not.toContain('Glossary expansions are not built');
  }, 60000);
});

// One document only spells the term out, the other only abbreviates it; each is reached by the other's spelling.
describe('vkb search expands through the glossary', () => {
  let workingDirectory = '';

  // The conflicting readings are about a term no document mentions: the attribution line prints regardless.
  const GLOSSARY_EXTRACTIONS: Record<string, string> = {
    'Finance/spelled-out.pdf': 'The Example Agency published its annual compliance report.\n',
    'Finance/abbreviated.pdf': 'EXA issued a supervisory ruling this quarter.\n',
  };

  beforeAll(async () => {
    workingDirectory = await createSearchCorpus(GLOSSARY_EXTRACTIONS);
    await Bun.write(
      join(workingDirectory, KB_DIRECTORY, 'glossary.md'),
      // Two readings under one key; the printed line must keep them apart.
      '# Glossary\n\n' +
        '| Abbreviation | Meaning |\n| --- | --- |\n| EXA | Example Agency |\n\n' +
        '## Conflicting readings\n\n' +
        '| Abbreviation | Meaning |\n| --- | --- |\n' +
        '| VWO | Vereniging Wonen en Omgeving |\n| VWO | Regional Housing Alliance |\n',
    );
    const indexResult = await runVkb(['index'], { workingDirectory });
    expect(indexResult.exitCode).toBe(0);
  }, 90000);

  afterAll(async () => {
    await rm(workingDirectory, { recursive: true, force: true });
  });

  test('the abbreviation reaches the document that only spells the name out', async () => {
    const result = await runVkb(['search', 'EXA'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    const printedGroups = expansionGroupsPrintedFor(result.standardOutput, 'EXA');
    expect(printedGroups.length).toBe(1);
    expect(printedGroups[0]).toMatch(/^exa → example agency \(glossary "Example Agency" ×/);

    const asJson = await runVkb(['search', 'EXA', '--json'], { workingDirectory });
    const parsed = JSON.parse(asJson.standardOutput) as SearchJson;
    expect(parsed.documents.map((hit) => hit.doc)).toContain('Finance/spelled-out.pdf');
    const expansions = parsed.expansionsPerQuery['EXA'] ?? [];
    expect(expansions.map((expansion) => expansion.token).sort()).toEqual(['agency', 'example']);
    for (const expansion of expansions) {
      expect(expansion.reason).toBe('glossary');
      expect(expansion.expandedFrom, 'the table is keyed on the index-tokenized spelling').toBe('exa');
      expect(expansion.label).toBe('Example Agency');
      expect(expansion.weight).toBeGreaterThan(0);
      expect(expansion.weight).toBeLessThan(1);
    }
  }, 30000);

  test('and the spelled-out name reaches the document that only abbreviates it', async () => {
    const result = await runVkb(['search', 'Example Agency'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    const printedGroups = expansionGroupsPrintedFor(result.standardOutput, 'Example Agency');
    expect(printedGroups.length).toBe(1);
    expect(printedGroups[0]).toMatch(/^example agency → exa \(glossary "EXA" ×/);

    const asJson = await runVkb(['search', 'Example Agency', '--json'], { workingDirectory });
    const parsed = JSON.parse(asJson.standardOutput) as SearchJson;
    expect(parsed.documents.map((hit) => hit.doc)).toContain('Finance/abbreviated.pdf');
    expect((parsed.expansionsPerQuery['Example Agency'] ?? []).map((expansion) => expansion.token)).toEqual(['exa']);
  }, 30000);

  test('two readings of one key print under their own cells, not both under the first', async () => {
    const result = await runVkb(['search', 'VWO'], { workingDirectory });
    expect(result.exitCode).toBe(0);
    // One group per glossary cell, so the second reading is not printed under the first reading's label.
    const printedGroups = expansionGroupsPrintedFor(result.standardOutput, 'VWO');
    expect(printedGroups.length, 'one group per glossary cell').toBe(2);
    expect(printedGroups[0]).toMatch(/^vwo → vereniging wonen en omgeving \(glossary "Vereniging Wonen en Omgeving" ×/);
    expect(printedGroups[1]).toMatch(/^vwo → regional housing alliance \(glossary "Regional Housing Alliance" ×/);

    const asJson = await runVkb(['search', 'VWO', '--json'], { workingDirectory });
    const parsed = JSON.parse(asJson.standardOutput) as SearchJson;
    const labelPerToken = Object.fromEntries((parsed.expansionsPerQuery['VWO'] ?? []).map((expansion) => [expansion.token, expansion.label]));
    expect(labelPerToken['omgeving']).toBe('Vereniging Wonen en Omgeving');
    expect(labelPerToken['alliance']).toBe('Regional Housing Alliance');
  }, 30000);
});
