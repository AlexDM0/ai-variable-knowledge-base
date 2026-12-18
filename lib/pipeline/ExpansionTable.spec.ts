/**
 * `buildExpansionTable` runs in-process over real `parseAcronymEntries` output; `ensureExpansionTable`
 * runs in a probe process because `lib/platform/Paths.ts` resolves a working directory at load.
 */
import { expect, test } from 'bun:test';

import { stopwordsForLanguagesPresent } from '../content/language/Language';
import { tokenize }                     from '../content/language/Tokenize';
import { parseAcronymEntries }          from '../knowledge/glossary/Acronyms';
import type { ExpansionFingerprints }   from '../knowledge/search/ExpansionTableFile';
import { QueryExpansionUtil }           from '../knowledge/search/util/QueryExpansionUtil';
import { runScratchCorpusProbe }        from '../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }            from '../tooling/dev/LibraryModule';
import { buildExpansionTable }          from './ExpansionTable';

/** One row per trap; the Dutch row shows the stopword union (`en` is a Dutch function word). */
const GLOSSARY = [
  '# Glossary',
  '',
  '| Abbreviation | Meaning | Context |',
  '| --- | --- | --- |',
  '| IT | Information Technology | the department |',
  '| API / api | Application Programming Interface | integration |',
  '| EXA | Example Agency for Regional Housing Policy | the client |',
  '| VWO | Vereniging Wonen en Omgeving | the Dutch member body |',
  '| Budget | budget | a row saying nothing |',
  '| -- | Something | a first cell of punctuation |',
  '| IN/OUT | Inbound Outbound | a slash inside one term, not between two |',
  '| AVG | Algemene Verordening Gegevensbescherming (the privacy regulation) | a meaning with a note on it |',
  '',
  '## Conflicts — one term, more than one meaning',
  '',
  '| WOZ | Waarde Onroerende Zaken | the tax base |',
  '| WOZ | Work Order Zone | conflicts with the tax reading |',
  '',
].join('\n');

const FINGERPRINTS: ExpansionFingerprints = { glossarySha256: 'a'.repeat(64), tokenizerSha256: 'b'.repeat(64) };

const indexStopwords = new Set(stopwordsForLanguagesPresent('en', ['nl']));
const tokenizeForIndex = (text: string) => tokenize(text, indexStopwords);

const compiledTable = buildExpansionTable(parseAcronymEntries(GLOSSARY, 'en'), tokenizeForIndex, FINGERPRINTS);
const tokensUnder = (key: string) => (compiledTable.entries[key] ?? []).map((entry) => entry.tokens);
const labelsUnder = (key: string) => (compiledTable.entries[key] ?? []).map((entry) => entry.label);

test('an abbreviation that is also a function word survives, because the raw cell is tokenized', () => {
  // `it` is an English stopword and `IT` is not; a lower-cased compile produces neither key.
  expect(tokensUnder('it')).toEqual([['information', 'technology']]);
  expect(tokensUnder('information technology')).toEqual([['it']]);
});

test('both directions are recorded, at the glossary weight, labelled with the other cell', () => {
  const forward = compiledTable.entries['api']![0]!;
  expect(forward).toEqual({
    tokens: ['application', 'programming', 'interface'],
    weight: QueryExpansionUtil.GLOSSARY_WEIGHT / 3,
    reason: 'glossary',
    label:  'Application Programming Interface',
  });
  expect(labelsUnder('application programming interface')).toEqual(['API / api']);
});

test('an expansion weighs GLOSSARY_WEIGHT in total, however many tokens it is made of', () => {
  const threeTokenExpansion = compiledTable.entries['api']![0]!;
  expect(threeTokenExpansion.tokens.length).toBe(3);
  expect(threeTokenExpansion.tokens.length * threeTokenExpansion.weight, 'three tokens share one expansion\'s weight')
    .toBeCloseTo(QueryExpansionUtil.GLOSSARY_WEIGHT, 12);

  const oneTokenExpansion = compiledTable.entries['application programming interface']![0]!;
  expect(oneTokenExpansion.tokens).toEqual(['api']);
  expect(oneTokenExpansion.weight, 'and a one-token expansion carries the whole of it').toBe(QueryExpansionUtil.GLOSSARY_WEIGHT);
});

test('a slash inside one term is kept as a form, beside the fragments either side of it', () => {
  expect(tokensUnder('in out'), 'the cell as written is a key, and only the whole-cell form makes it one').toEqual([['inbound', 'outbound']]);
  expect(tokensUnder('inbound outbound')).toEqual([['in'], ['out'], ['in', 'out']]);
  expect(tokensUnder('in')).toEqual([['inbound', 'outbound']]);
  // Not rescued: `I/O` tokenizes to single characters the tokenizer drops either way.
});

test('a parenthesised note is stripped from the meaning cell too, not only the abbreviation cell', () => {
  expect(tokensUnder('avg')).toEqual([['algemene', 'verordening', 'gegevensbescherming']]);
  expect(labelsUnder('avg')).toEqual(['Algemene Verordening Gegevensbescherming (the privacy regulation)']);
  expect(compiledTable.entries['algemene verordening gegevensbescherming the regulator'], 'and the note is in no key either').toBeUndefined();
});

test('two spellings of one abbreviation collapse to one entry rather than two identical ones', () => {
  expect(tokensUnder('api')).toEqual([['application', 'programming', 'interface']]);
  expect(tokensUnder('application programming interface')).toEqual([['api']]);
});

test('a key longer than the scanner ever looks for is dropped, while a long value is kept', () => {
  expect(tokensUnder('exa')).toEqual([['example', 'agency', 'regional', 'housing', 'policy']]);
  expect(compiledTable.entries['example agency regional housing policy']).toBeUndefined();
});

test('a Dutch row keys on the union tokenizer, so its function word is gone from the key', () => {
  expect(tokensUnder('vwo')).toEqual([['vereniging', 'wonen', 'omgeving']]);
  expect(tokensUnder('vereniging wonen omgeving')).toEqual([['vwo']]);
});

test('a row whose two sides tokenize the same, and one that tokenizes to nothing, are skipped', () => {
  expect(compiledTable.entries['budget']).toBeUndefined();
  expect(compiledTable.entries['something']).toBeUndefined();
});

test('a term with two readings keeps both, because reconciling one away is an authored reading', () => {
  expect(tokensUnder('woz')).toEqual([
    ['waarde', 'onroerende', 'zaken'],
    ['work', 'order', 'zone'],
  ]);
});

test('the table states its version and carries the fingerprints it was compiled under, keys sorted', () => {
  expect(compiledTable.version).toBe(1);
  expect(compiledTable.glossarySha256).toBe(FINGERPRINTS.glossarySha256);
  expect(compiledTable.tokenizerSha256).toBe(FINGERPRINTS.tokenizerSha256);
  const keys = Object.keys(compiledTable.entries);
  expect(keys).toEqual([...keys].sort());
});

interface RefreshReport {
  firstKeys:            string[] | null;
  fileAfterFirst:       boolean;
  secondKeptSentinel:   boolean;
  thirdHasNewRow:       boolean;
  thirdDroppedSentinel: boolean;
  fourth:               unknown;
  fileAfterFourth:      boolean;
}

test('the refresh writes, then leaves a current table alone, rebuilds on a glossary edit, and removes it when the glossary goes', async () => {
  const report = await runScratchCorpusProbe<RefreshReport>(
    { files: { 'kb/glossary.md': GLOSSARY } },
    [
      `import { ensureExpansionTable } from ${JSON.stringify(libraryModulePath('pipeline/ExpansionTable.ts'))};`,
      `import { EXPANSION_FILE, GLOSSARY_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      `import { stopwordsForLanguagesPresent } from ${JSON.stringify(libraryModulePath('content/language/Language.ts'))};`,
      'import { rm } from "fs/promises";',
      // Only `stopwords` is read of an index here.
      'const index = { stopwords: stopwordsForLanguagesPresent(\'en\', []) } as never;',
      'const report: Record<string, unknown> = {};',

      // 1. Nothing on disk: compile and write.
      'const first = await ensureExpansionTable(index);',
      'report.firstKeys = first ? Object.keys(first.entries) : null;',
      'report.fileAfterFirst = await Bun.file(EXPANSION_FILE).exists();',

      // 2. Current: a planted key no glossary could produce survives, so nothing was rebuilt.
      'const stored = JSON.parse(await Bun.file(EXPANSION_FILE).text());',
      'stored.entries["sentinel key"] = [];',
      'await Bun.write(EXPANSION_FILE, JSON.stringify(stored));',
      'const second = await ensureExpansionTable(index);',
      'report.secondKeptSentinel = second !== null && "sentinel key" in second.entries;',

      // 3. The glossary changes without any document changing.
      `await Bun.write(GLOSSARY_FILE, ${JSON.stringify(GLOSSARY)} + "| VKB | Variable Knowledge Base | added later |\\n");`,
      'const third = await ensureExpansionTable(index);',
      'report.thirdHasNewRow = third !== null && "vkb" in third.entries;',
      'report.thirdDroppedSentinel = third !== null && !("sentinel key" in third.entries);',

      // 4. The glossary is deleted: no table, and the stale file goes with it.
      'await rm(GLOSSARY_FILE, { force: true });',
      'report.fourth = await ensureExpansionTable(index);',
      'report.fileAfterFourth = await Bun.file(EXPANSION_FILE).exists();',

      'console.log(JSON.stringify(report));',
    ].join('\n'),
  );

  expect(report.fileAfterFirst).toBe(true);
  expect(report.firstKeys).toContain('it');
  expect(report.secondKeptSentinel).toBe(true);
  expect(report.thirdHasNewRow).toBe(true);
  expect(report.thirdDroppedSentinel).toBe(true);
  expect(report.fourth).toBeNull();
  expect(report.fileAfterFourth).toBe(false);
});
