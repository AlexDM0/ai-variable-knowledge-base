/** Spawned: `lib/platform/Paths.ts` resolves the working directory at module load. */
import { expect, test } from 'bun:test';

import { runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }     from '../../tooling/dev/LibraryModule';

const GLOSSARY = [
  '| Abbreviation | Meaning | Context |',
  '| --- | --- | --- |',
  '| EXA | Example Agency | the client |',
  '',
].join('\n');

const PREAMBLE = [
  `import * as ExpansionTableFile from ${JSON.stringify(libraryModulePath('knowledge/search/ExpansionTableFile.ts'))};`,
  `import { EXPANSION_FILE, GLOSSARY_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
  'const index = { stopwords: ["the", "The", "of", "Of"] } as never;',
  'const report: Record<string, unknown> = {};',
  // Current fingerprints, so only the field a case overrides can make it refused.
  'const currentTable = async (overrides: Record<string, unknown> = {}) => ({',
  '  version: 1,',
  '  ...(await ExpansionTableFile.expansionFingerprintsFor(index)),',
  '  entries: { exa: [{ tokens: ["example", "agency"], weight: 0.5, reason: "glossary", label: "Example Agency" }] },',
  '  ...overrides,',
  '});',
].join('\n');

async function probe<ProbeResult>(body: string[], files: Record<string, string> = { 'kb/glossary.md': GLOSSARY }): Promise<ProbeResult> {
  return runScratchCorpusProbe<ProbeResult>({ files }, [PREAMBLE, ...body, 'console.log(JSON.stringify(report));'].join('\n'));
}

test('the fingerprints are hashes of the glossary bytes and the stopword list, never of a clock', async () => {
  const report = await probe<{ glossaryMatchesBytes: boolean; tokenizerMatchesStopwords: boolean; movesWithTheGlossary: boolean }>([
    'import { createHash } from "crypto";',
    'const before = await ExpansionTableFile.expansionFingerprintsFor(index);',
    `report.glossaryMatchesBytes = before.glossarySha256 === createHash("sha256").update(${JSON.stringify(GLOSSARY)}).digest("hex");`,
    'report.tokenizerMatchesStopwords = before.tokenizerSha256 === createHash("sha256").update(["the", "The", "of", "Of"].join("\\n")).digest("hex");',
    // Same bytes, new mtime.
    `await Bun.write(GLOSSARY_FILE, ${JSON.stringify(GLOSSARY)});`,
    'const after = await ExpansionTableFile.expansionFingerprintsFor(index);',
    'report.movesWithTheGlossary = before.glossarySha256 === after.glossarySha256;',
  ]);
  expect(report.glossaryMatchesBytes).toBe(true);
  expect(report.tokenizerMatchesStopwords).toBe(true);
  expect(report.movesWithTheGlossary).toBe(true);
});

test('a corpus with no glossary fingerprints as the empty string rather than as a hash of nothing', async () => {
  const report = await probe<{ glossarySha256: string }>(
    ['report.glossarySha256 = (await ExpansionTableFile.expansionFingerprintsFor(index)).glossarySha256;'],
    {},
  );
  expect(report.glossarySha256).toBe('');
});

test('a table written now reads back as current, and a round trip changes nothing about it', async () => {
  const report = await probe<{ readBack: { entries: Record<string, unknown[]> } | null; fileExists: boolean }>([
    'await ExpansionTableFile.writeExpansionTable(await currentTable() as never);',
    'report.fileExists = await Bun.file(EXPANSION_FILE).exists();',
    'report.readBack = await ExpansionTableFile.readExpansionTableIfCurrent(index);',
  ]);
  expect(report.fileExists).toBe(true);
  expect(Object.keys(report.readBack?.entries ?? {})).toEqual(['exa']);
});

test('a table is refused once the glossary bytes move, which is the edit no index rebuild sees', async () => {
  const report = await probe<{ beforeEdit: boolean; afterEdit: boolean }>([
    'await ExpansionTableFile.writeExpansionTable(await currentTable() as never);',
    'report.beforeEdit = (await ExpansionTableFile.readExpansionTableIfCurrent(index)) !== null;',
    `await Bun.write(GLOSSARY_FILE, ${JSON.stringify(GLOSSARY)} + "| VWO | Vereniging Wonen en Omgeving | added |\\n");`,
    'report.afterEdit = (await ExpansionTableFile.readExpansionTableIfCurrent(index)) !== null;',
  ]);
  expect(report.beforeEdit).toBe(true);
  expect(report.afterEdit).toBe(false);
});

test('a table is refused once the index is tokenized differently, because its keys are index tokens', async () => {
  const report = await probe<{ sameIndex: boolean; retokenizedIndex: boolean }>([
    'await ExpansionTableFile.writeExpansionTable(await currentTable() as never);',
    'report.sameIndex = (await ExpansionTableFile.readExpansionTableIfCurrent(index)) !== null;',
    'const widerIndex = { stopwords: ["the", "The", "of", "Of", "en", "En"] } as never;',
    'report.retokenizedIndex = (await ExpansionTableFile.readExpansionTableIfCurrent(widerIndex)) !== null;',
  ]);
  expect(report.sameIndex).toBe(true);
  expect(report.retokenizedIndex).toBe(false);
});

test('absent, unparseable, wrong-version and wrong-shaped files all read as "not current", never as a throw', async () => {
  const report = await probe<Record<string, boolean>>([
    'report.absent = (await ExpansionTableFile.readExpansionTableIfCurrent(index)) === null;',
    'await Bun.write(EXPANSION_FILE, "{ not json at all");',
    'report.unparseable = (await ExpansionTableFile.readExpansionTableIfCurrent(index)) === null;',
    'await Bun.write(EXPANSION_FILE, JSON.stringify(await currentTable({ version: 2 })));',
    'report.wrongVersion = (await ExpansionTableFile.readExpansionTableIfCurrent(index)) === null;',
    'await Bun.write(EXPANSION_FILE, JSON.stringify(await currentTable({ entries: ["not an object"] })));',
    'report.entriesNotAnObject = (await ExpansionTableFile.readExpansionTableIfCurrent(index)) === null;',
    'await Bun.write(EXPANSION_FILE, JSON.stringify([1, 2, 3]));',
    'report.notAnObjectAtAll = (await ExpansionTableFile.readExpansionTableIfCurrent(index)) === null;',
  ]);
  expect(report).toEqual({
    absent:             true,
    unparseable:        true,
    wrongVersion:       true,
    entriesNotAnObject: true,
    notAnObjectAtAll:   true,
  });
});

test('removal deletes the file and is silent about one that was never there', async () => {
  const report = await probe<{ afterWrite: boolean; afterRemoval: boolean; secondRemovalThrew: boolean }>([
    'await ExpansionTableFile.writeExpansionTable(await currentTable() as never);',
    'report.afterWrite = await Bun.file(EXPANSION_FILE).exists();',
    'await ExpansionTableFile.removeExpansionTable();',
    'report.afterRemoval = await Bun.file(EXPANSION_FILE).exists();',
    'report.secondRemovalThrew = await ExpansionTableFile.removeExpansionTable().then(() => false, () => true);',
  ]);
  expect(report.afterWrite).toBe(true);
  expect(report.afterRemoval).toBe(false);
  expect(report.secondRemovalThrew).toBe(false);
});
