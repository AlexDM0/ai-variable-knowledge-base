/**
 * `vkb acronym`: the batch form and its `--json` shape, and the single-term output it must not move.
 * Driven through the real CLI, since `lib/platform/Paths.ts` resolves the working directory at load.
 */
import { createHash }             from 'crypto';
import { mkdirSync }              from 'fs';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import {
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';
import { VKB_ENTRY_POINT as VKB } from '../../tooling/dev/CliProcess';
import { writeTestCardSync }      from '../card/CardFixtures';

const KB_DIRECTORY = 'kb';

interface CommandResult {
  exitCode:       number;
  standardOutput: string;
  standardError:  string;
}

interface AcronymCorpus {
  root: string;
  run:  (...args: string[]) => CommandResult;
}

const FIXTURE_GLOSSARY = [
  '# Example Corpus — glossary',
  '',
  '## Finance',
  '',
  '| Abbreviation | Meaning | Context |',
  '|---|---|---|',
  '| TCO | Total Cost of Ownership | Used in the treasury programme\'s business case |',
  '| KPI | Key Performance Indicator |  |',
  '',
].join('\n');

/** "TAM" is used by the documents and unknown to the glossary: the corpus fallback's case. */
const FIXTURE_EXTRACTIONS: Record<string, string> = {
  'Finance/one.pdf': 'The TAM figure drives the treasury programme forecast, and TAM is restated every quarter.\n',
  'Finance/two.pdf': 'Governance notes about the approval meeting; the TAM assumption was challenged there.\n',
};

async function acronymCorpus(): Promise<AcronymCorpus> {
  const root = await mkdtemp(join(tmpdir(), 'vkb-acronym-batch-'));
  mkdirSync(join(root, '.vkb'), { recursive: true });
  await writeFile(
    join(root, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Example Corpus',
      content_language: 'en',
      docs_dir:         '01 - Sources',
      kb_dir:           KB_DIRECTORY,
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      glossary_file:    'glossary.md',
      project_id:       'vkb-acronym-batch-test',
    }),
  );
  mkdirSync(join(root, KB_DIRECTORY), { recursive: true });
  await writeFile(join(root, KB_DIRECTORY, 'glossary.md'), FIXTURE_GLOSSARY);

  const manifestFiles: Record<string, unknown> = {};
  for (const [documentPath, text] of Object.entries(FIXTURE_EXTRACTIONS)) {
    await Bun.write(join(root, KB_DIRECTORY, '_extracted', documentPath, 'text.txt'), text);
    await Bun.write(join(root, '01 - Sources', documentPath), 'placeholder\n');
    manifestFiles[documentPath] = {
      version: 1,
      size:    12,
      sha256:  createHash('sha256').update('placeholder\n').digest('hex'),
      mtime:   '2026-01-01T00:00:00Z',
      status:  'active',
    };
    writeTestCardSync(join(root, KB_DIRECTORY, 'summaries', documentPath.replace(/\.pdf$/, '.json')), {
      title:     documentPath,
      sources:   [documentPath],
      // Must not mention the terms under test, or a card chunk would join the corpus occurrences.
      purpose:   'A written reading of this report.',
      keyPoints: '- One substantive point.',
    });
  }
  await Bun.write(join(root, KB_DIRECTORY, 'manifest.json'), JSON.stringify({ last_sync: '2026-01-01T00:00:00Z', files: manifestFiles }));

  return {
    root,
    run: (...args: string[]) => {
      const command = Bun.spawnSync(['bun', VKB, ...args], { env: { ...process.env, VKB_WORK_ROOT: root }, stdout: 'pipe', stderr: 'pipe' });
      return { exitCode: command.exitCode, standardOutput: command.stdout.toString(), standardError: command.stderr.toString() };
    },
  };
}

interface AcronymJsonPayload {
  schemaVersion:      number;
  glossaryFile:       string;
  glossaryEntryCount: number;
  results: {
    term:            string;
    outcome:         string;
    glossaryMatches: { abbreviation: string; meaning: string; section: string; context: string }[];
    nearMatches:     { abbreviation: string }[];
    corpusSearch:    string;
    documents:       { doc: string; snippet: string; score: number; collection: string }[];
  }[];
}

let corpus: AcronymCorpus;

beforeAll(async () => {
  corpus = await acronymCorpus();
  const indexBuild = corpus.run('index');
  expect(indexBuild.exitCode, indexBuild.standardError).toBe(0);
});

describe('vkb acronym, one term', () => {
  // The literals below are the pre-batch output; a diff here is a regression, not a test to update.
  test('a glossary hit prints the entry and nothing else', () => {
    const { exitCode, standardOutput } = corpus.run('acronym', 'TCO');
    expect(exitCode).toBe(0);
    expect(standardOutput).toBe(
      ['', 'TCO — Total Cost of Ownership', '  section: Finance', '  Used in the treasury programme\'s business case', ''].join('\n'),
    );
  });

  test('a term with an empty context cell prints no context line', () => {
    const { standardOutput } = corpus.run('acronym', 'KPI');
    expect(standardOutput).toBe(['', 'KPI — Key Performance Indicator', '  section: Finance', ''].join('\n'));
  });

  test('an unknown term falls back to the corpus, exits 0, and prints no batch decoration', () => {
    const { exitCode, standardOutput } = corpus.run('acronym', 'TAM');
    expect(exitCode).toBe(0);
    expect(standardOutput).toContain('Not in the glossary: "TAM".');
    expect(standardOutput).toContain('Corpus occurrences (via search index):');
    expect(standardOutput).toContain('Finance/one.pdf');
    expect(standardOutput).toContain('vkb glossary add "TAM" "<meaning>" --context "<where it is used>"');
    expect(standardOutput).not.toContain('─── ');
    expect(standardOutput).not.toContain('term(s):');
  });

  test('a term that survives no tokenization declines the corpus search instead of denying occurrences', () => {
    const { exitCode, standardOutput } = corpus.run('acronym', 'R&D');
    expect(exitCode).toBe(0);
    expect(standardOutput).toContain('(Cannot search the corpus for this abbreviation — it is too short after tokenization.)');
  });
});

describe('vkb acronym, several terms', () => {
  test('answers every term, under a heading that says which answer belongs to which term', () => {
    const { exitCode, standardOutput } = corpus.run('acronym', 'TCO', 'KPI', 'TAM');
    expect(exitCode).toBe(0);
    expect(standardOutput).toContain('─── "TCO"  (1 of 3) ───');
    expect(standardOutput).toContain('─── "KPI"  (2 of 3) ───');
    expect(standardOutput).toContain('─── "TAM"  (3 of 3) ───');
    expect(standardOutput).toContain('TCO — Total Cost of Ownership');
    expect(standardOutput).toContain('KPI — Key Performance Indicator');
    expect(standardOutput).toContain('Not in the glossary: "TAM".');
    expect(standardOutput.indexOf('"TCO"')).toBeLessThan(standardOutput.indexOf('"KPI"'));
    expect(standardOutput.indexOf('"KPI"')).toBeLessThan(standardOutput.indexOf('"TAM"'));
  });

  test('the corpus fallback runs for every unknown term in the batch, not only the first', () => {
    const { standardOutput } = corpus.run('acronym', 'TAM', 'governance');
    const occurrenceHeadings = standardOutput.match(/Corpus occurrences \(via search index\):/g) ?? [];
    expect(occurrenceHeadings).toHaveLength(2);
    expect(standardOutput).toContain('Finance/two.pdf');
  });

  test('closes with a tally of what still needs working out', () => {
    const { standardOutput } = corpus.run('acronym', 'TCO', 'TAM', 'zzzunusedterm');
    expect(standardOutput).toContain('3 term(s): 1 in the glossary, 1 with corpus occurrences only, 1 unknown.');
  });

  test('a batch where nothing at all is found still exits 0 — a lookup that finds nothing ran', () => {
    const { exitCode, standardOutput } = corpus.run('acronym', 'zzzunusedterm', 'qqqunusedterm');
    expect(exitCode).toBe(0);
    expect(standardOutput).toContain('No corpus occurrences found either.');
    expect(standardOutput).toContain('2 term(s): 0 in the glossary, 0 with corpus occurrences only, 2 unknown.');
  });
});

describe('vkb acronym --json', () => {
  test('emits one result per term, in the order asked, with the outcome and the fallback\'s fate named', () => {
    const { exitCode, standardOutput } = corpus.run('acronym', 'TCO', 'TAM', 'zzzunusedterm', 'R&D', '--json');
    expect(exitCode).toBe(0);
    const payload = JSON.parse(standardOutput) as AcronymJsonPayload;
    expect(payload.schemaVersion).toBe(1);
    expect(payload.glossaryFile).toBe('glossary.md');
    expect(payload.glossaryEntryCount).toBe(2);
    expect(payload.results.map((result) => result.term)).toEqual(['TCO', 'TAM', 'zzzunusedterm', 'R&D']);
    // "R&D" never reached the index: `not-checked`, not the finding `unknown`.
    expect(payload.results.map((result) => result.outcome)).toEqual(['glossary', 'corpus', 'unknown', 'not-checked']);
    expect(payload.results.map((result) => result.corpusSearch)).toEqual(['not-attempted', 'searched', 'searched', 'term-too-short']);
  });

  test('a glossary hit carries the row\'s own fields and no corpus documents', () => {
    const { standardOutput } = corpus.run('acronym', 'TCO', '--json');
    const [result] = (JSON.parse(standardOutput) as AcronymJsonPayload).results;
    expect(result!.glossaryMatches).toEqual([
      {
        abbreviation: 'TCO', meaning: 'Total Cost of Ownership', section: 'Finance', context: 'Used in the treasury programme\'s business case' 
      },
    ]);
    expect(result!.nearMatches).toEqual([]);
    expect(result!.documents).toEqual([]);
  });

  test('an unknown term\'s documents are the same Hit objects `search --json` returns under that key', () => {
    const { standardOutput } = corpus.run('acronym', 'TAM', '--json');
    const [result] = (JSON.parse(standardOutput) as AcronymJsonPayload).results;
    expect(result!.documents.length).toBeGreaterThan(0);
    const [best] = result!.documents;
    expect(best!.doc).toBe('Finance/one.pdf');
    expect(typeof best!.score).toBe('number');
    expect(best!.snippet).toContain('TAM');

    const searchOutput = corpus.run('search', 'TAM', '--json').standardOutput;
    const searchDocuments = (JSON.parse(searchOutput) as { documents: { doc: string }[] }).documents;
    expect(result!.documents.map((document) => document.doc)).toEqual(searchDocuments.slice(0, 3).map((document) => document.doc));
  });

  test('prints nothing but JSON — no prose on stdout for a parser to trip over', () => {
    const { standardOutput } = corpus.run('acronym', 'TCO', 'TAM', '--json');
    expect(() => JSON.parse(standardOutput)).not.toThrow();
  });
});

describe('vkb acronym, refusals', () => {
  test('no term at all is a usage error', () => {
    const { exitCode, standardError } = corpus.run('acronym');
    expect(exitCode).toBe(1);
    expect(standardError).toContain('vkb acronym "<abbreviation>"');
  });

  test('a misspelled option stops the command rather than vanishing', () => {
    const { exitCode, standardError } = corpus.run('acronym', 'TCO', '--jsonn');
    expect(exitCode).toBe(1);
    expect(standardError).toContain('Unknown option(s): --jsonn.');
  });
});

describe('vkb acronym, a corpus with no glossary rows yet', () => {
  test('says the glossary is empty once, then searches the corpus for every term', async () => {
    const emptyGlossaryCorpus = await acronymCorpus();
    await writeFile(
      join(emptyGlossaryCorpus.root, KB_DIRECTORY, 'glossary.md'),
      ['# Example Corpus — glossary', '', '| Abbreviation | Meaning | Context |', '|---|---|---|', ''].join('\n'),
    );
    expect(emptyGlossaryCorpus.run('index').exitCode).toBe(0);
    const { exitCode, standardOutput } = emptyGlossaryCorpus.run('acronym', 'TAM', 'TCO');
    expect(exitCode).toBe(0);
    expect(standardOutput.match(/has no entries yet/g) ?? []).toHaveLength(1);
    expect(standardOutput).toContain('Not in the glossary: "TAM".');
    expect(standardOutput).toContain('Not in the glossary: "TCO".');
    const jsonRun = emptyGlossaryCorpus.run('acronym', 'TAM', '--json');
    expect((JSON.parse(jsonRun.standardOutput) as AcronymJsonPayload).glossaryEntryCount).toBe(0);
    await rm(emptyGlossaryCorpus.root, { recursive: true, force: true });
  });
});

// No readable index must report `not-checked`, never `unknown`: an agent would file non-answers as findings.
describe('vkb acronym, a corpus whose search index cannot be read', () => {
  async function corpusWithNoIndexFile(): Promise<AcronymCorpus> {
    return acronymCorpus();
  }

  async function corpusWithAStaleFormatIndex(): Promise<AcronymCorpus> {
    const staleCorpus = await acronymCorpus();
    expect(staleCorpus.run('index').exitCode).toBe(0);
    const indexFile = join(staleCorpus.root, KB_DIRECTORY, 'index', 'bm25.json');
    const index = (await Bun.file(indexFile).json()) as { formatVersion: number };
    await Bun.write(indexFile, JSON.stringify({ ...index, formatVersion: index.formatVersion + 1 }));
    return staleCorpus;
  }

  test('every term reports not-checked rather than unknown — the last as much as the first', async () => {
    const unindexedCorpus = await corpusWithNoIndexFile();
    // The glossary hit leads so the index-needing terms are the later ones, served from the memoised load.
    const { exitCode, standardOutput } = unindexedCorpus.run('acronym', 'TCO', 'TAM', 'governance', 'zzzunusedterm', '--json');
    expect(exitCode).toBe(0);
    const payload = JSON.parse(standardOutput) as AcronymJsonPayload;
    expect(payload.results.map((result) => result.term)).toEqual(['TCO', 'TAM', 'governance', 'zzzunusedterm']);
    expect(payload.results.map((result) => result.outcome)).toEqual(['glossary', 'not-checked', 'not-checked', 'not-checked']);
    expect(payload.results.map((result) => result.corpusSearch)).toEqual(['not-attempted', 'no-index', 'no-index', 'no-index']);
    for (const result of payload.results.slice(1)) {
      expect(result.outcome, `${result.term}: a fallback that never ran cannot report a finding`).not.toBe('unknown');
      expect(result.documents).toEqual([]);
    }
    expect(payload.results[0]!.glossaryMatches.map((match) => match.meaning)).toEqual(['Total Cost of Ownership']);
    await rm(unindexedCorpus.root, { recursive: true, force: true });
  });

  test('a stale index format reads as no-index for every term, not as an empty corpus', async () => {
    const staleCorpus = await corpusWithAStaleFormatIndex();
    const { standardOutput } = staleCorpus.run('acronym', 'TAM', 'governance', '--json');
    const payload = JSON.parse(standardOutput) as AcronymJsonPayload;
    expect(payload.results.map((result) => result.outcome)).toEqual(['not-checked', 'not-checked']);
    expect(payload.results.map((result) => result.corpusSearch)).toEqual(['no-index', 'no-index']);
    expect(staleCorpus.run('index').exitCode).toBe(0);
    const afterRebuild = JSON.parse(staleCorpus.run('acronym', 'TAM', 'governance', '--json').standardOutput) as AcronymJsonPayload;
    expect(afterRebuild.results.map((result) => result.outcome)).toEqual(['corpus', 'corpus']);
    await rm(staleCorpus.root, { recursive: true, force: true });
  });

  test('the human listing says so per term, and the tally counts them apart from unknown', async () => {
    const unindexedCorpus = await corpusWithNoIndexFile();
    const { standardOutput } = unindexedCorpus.run('acronym', 'TCO', 'TAM', 'governance');
    const declinedLines = standardOutput.match(/No readable search index, so the corpus was not searched/g) ?? [];
    expect(declinedLines).toHaveLength(2);
    expect(standardOutput).toContain('3 term(s): 1 in the glossary, 0 with corpus occurrences only, 0 unknown, 2 not checked against the corpus.');
    await rm(unindexedCorpus.root, { recursive: true, force: true });
  });

  test('a term that survives no tokenization is counted as not checked too', () => {
    const { standardOutput } = corpus.run('acronym', 'TCO', 'R&D');
    expect(standardOutput).toContain('2 term(s): 1 in the glossary, 0 with corpus occurrences only, 0 unknown, 1 not checked against the corpus.');
  });
});
