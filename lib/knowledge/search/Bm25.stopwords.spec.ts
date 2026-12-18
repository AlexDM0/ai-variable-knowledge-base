// A mixed-language corpus drops the function words of every language present, matched before lower-casing.
// A probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
import { mkdtemp, rm }            from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { afterAll, expect, test } from 'bun:test';

import { resolveLanguagePack, stopwordFormsOf } from '../../content/language/Language';
import { libraryModulePath }                    from '../../tooling/dev/LibraryModule';
import { emptyCardDocument }                    from '../card/CardSchema';

const temporaryDirectories: string[] = [];
afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

interface CorpusDocument {
  path:          string;
  extraction:    string;
  /** A single-source card's `language` decides its document's language. */
  cardLanguage?: string;
}

interface HitSummary {
  doc:      string;
  score:    number;
  language: string;
}

interface IndexSnapshot {
  stopwords:                               string[];
  documentFrequencies:                     Record<string, number | null>;
  extractionTokenCountsByDocumentFragment: Record<string, number[]>;
  documentHitsPerQuery:                    Record<string, HitSummary[]>;
  queryTokens:                             Record<string, string[]>;
  loadableWithoutStopwords:                boolean;
}

const PROBED_TOKENS = ['the', 'budget', 'van', 'stuurgroep', 'it', 'as'];

async function indexCorpus(
  contentLanguage: string,
  documents: CorpusDocument[],
  queries: string[],
  documentFragments: string[] = [],
): Promise<IndexSnapshot> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-bm25-stopwords-test-'));
  temporaryDirectories.push(workingDirectory);

  await Bun.write(join(workingDirectory, '.vkb', 'config.json'), JSON.stringify({ content_language: contentLanguage, kb_dir: 'kb' }));
  for (const document of documents) {
    await Bun.write(join(workingDirectory, '01 - Sources', document.path), 'binary-ish placeholder');
    await Bun.write(join(workingDirectory, 'kb', '_extracted', document.path, 'text.txt'), document.extraction);
    const card = {
      ...emptyCardDocument(),
      title:         document.path,
      sources:       [document.path],
      sourceVersion: 1,
      ...(document.cardLanguage === undefined ? {} : { language: document.cardLanguage }),
      purpose:       `A card about ${document.path}.`,
    };
    await Bun.write(join(workingDirectory, 'kb', 'summaries', `${document.path.replace(/\.[^.]+$/, '')}.json`), `${JSON.stringify(card, null, 2)}\n`);
  }

  const probePath = join(workingDirectory, 'stopword-probe.ts');
  await Bun.write(
    probePath,
    [
      `import { buildIndex, loadIndex, queryTokensFor, search } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      `import { BM25_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'const index = await buildIndex();',
      'const documentHitsPerQuery = {}, queryTokens = {};',
      `for (const query of ${JSON.stringify(queries)}) {`,
      '  documentHitsPerQuery[query] = search(index, query, { top: 12 }).documents.map((hit) => ({ doc: hit.doc, score: hit.score, language: hit.language }));',
      '  queryTokens[query] = queryTokensFor(index, query);',
      '}',
      'const { stopwords: _removed, ...withoutStopwords } = JSON.parse(await Bun.file(BM25_FILE).text());',
      'await Bun.write(BM25_FILE, JSON.stringify(withoutStopwords));',
      'const loadableWithoutStopwords = (await loadIndex()) !== null;',
      'console.log(JSON.stringify({',
      '  stopwords: index.stopwords,',
      `  documentFrequencies: Object.fromEntries(${JSON.stringify(PROBED_TOKENS)}.map((token) => [token, index.documentFrequencies[token] ?? null])),`,
      // Extraction chunks only: the card chunks are this test's own identical English prose.
      `  extractionTokenCountsByDocumentFragment: Object.fromEntries(${JSON.stringify(documentFragments)}.map((fragment) =>`,
      '    [fragment, index.chunks.filter((chunk) => chunk.doc.includes(fragment) && chunk.anchor !== "card").map((chunk) => chunk.tokenCount)])),',
      '  documentHitsPerQuery, queryTokens, loadableWithoutStopwords,',
      '}));',
    ].join('\n'),
  );

  const probeProcess = Bun.spawn(['bun', 'run', probePath], { env: { ...process.env, VKB_WORK_ROOT: workingDirectory }, stdout: 'pipe', stderr: 'pipe' });
  const [standardOutput, standardError, exitCode] = await Promise.all([new Response(probeProcess.stdout).text(), new Response(probeProcess.stderr).text(), probeProcess.exited]);
  if (exitCode !== 0) throw new Error(`the stopword probe exited with ${exitCode}:\n${standardError}`);
  return JSON.parse(standardOutput.trimEnd().split('\n').at(-1) ?? '') as IndexSnapshot;
}

/** `budget` is spelled the same in both languages. */
function dutchDocuments(count: number): CorpusDocument[] {
  return Array.from({ length: count }, (_unusedSlot, index) => ({
    path:         `Finance/Dutch memo ${index + 1}.docx`,
    extraction:   `De stuurgroep heeft besloten dat het budget voor fase ${index + 1} blijft staan op het bedrag van maart.`,
    cardLanguage: 'nl',
  }));
}

function englishDocuments(count: number): CorpusDocument[] {
  return Array.from({ length: count }, (_unusedSlot, index) => ({
    path:         `Finance/English note ${index + 1}.docx`,
    extraction:   `The budget for phase ${index + 1} is held at the level that the steering group approved in March.`,
    cardLanguage: 'en',
  }));
}

/** `IT` lower-cases to `it`, an English function word. */
function dutchDocumentsAboutInformationTechnology(count: number): CorpusDocument[] {
  return Array.from({ length: count }, (_unusedSlot, index) => ({
    path:         `IT/Afdeling ${index + 1}.docx`,
    extraction:   `De IT-afdeling heeft fase ${index + 1} van het programma besproken. Het gesprek ging over de samenwerking tussen business en IT.`,
    cardLanguage: 'nl',
  }));
}

const dutchPack = new Set(stopwordFormsOf(resolveLanguagePack('nl').stopwords));
const englishPack = new Set(stopwordFormsOf(resolveLanguagePack('en').stopwords));

test('a monolingual corpus tokenizes with its own pack and nothing else', async () => {
  const snapshot = await indexCorpus('nl', dutchDocuments(10), []);
  expect(new Set(snapshot.stopwords)).toEqual(dutchPack);
  expect(snapshot.stopwords, 'recorded sorted, so two builds of one corpus write the same bytes').toEqual([...snapshot.stopwords].sort());
});

test('a corpus holding both languages tokenizes with both packs', async () => {
  const snapshot = await indexCorpus('nl', [...dutchDocuments(10), ...englishDocuments(5)], []);
  expect(new Set(snapshot.stopwords)).toEqual(new Set([...dutchPack, ...englishPack]));
});

test('a language vkb ships no pack for contributes nothing, rather than falling back to English', async () => {
  // `resolveLanguagePack` answers an unknown code with the English pack, which must not reach the stopwords.
  const snapshot = await indexCorpus(
    'nl',
    [
      ...dutchDocuments(10),
      {
        path:         'Finance/Deutsche Notiz.docx',
        extraction:   'Das Budget für die Phase bleibt auf dem im März genehmigten Betrag.',
        cardLanguage: 'de',
      },
    ],
    [],
  );
  expect(new Set(snapshot.stopwords)).toEqual(dutchPack);
});

test('the foreign function words are gone from the IDF table entirely', async () => {
  const snapshot = await indexCorpus('nl', [...dutchDocuments(45), ...englishDocuments(5)], []);
  expect(snapshot.documentFrequencies['the'], 'no document frequency at all, in either direction').toBeNull();
  expect(snapshot.documentFrequencies['van'], 'and the Dutch side is stripped as it always was').toBeNull();
  expect(snapshot.documentFrequencies['budget'], 'while the word the corpus is about survives').toBe(50);
  expect(snapshot.documentFrequencies['stuurgroep']).toBe(45);
});

test('a query is tokenized with the index\'s list, so an article contributes nothing to the ranking', async () => {
  const snapshot = await indexCorpus('nl', [...dutchDocuments(45), ...englishDocuments(5)], ['the budget', 'budget', 'the']);
  expect(snapshot.queryTokens['the budget']).toEqual(['budget']);
  expect(snapshot.queryTokens['the'], 'a query of nothing but articles tokenizes to nothing').toEqual([]);
  expect(snapshot.documentHitsPerQuery['the'], 'and therefore matches nothing, rather than every English document').toEqual([]);
  expect(
    snapshot.documentHitsPerQuery['the budget']!.map((hit) => `${hit.doc} ${hit.score.toFixed(6)}`),
    'adding an article changes neither the documents nor their scores',
  ).toEqual(snapshot.documentHitsPerQuery['budget']!.map((hit) => `${hit.doc} ${hit.score.toFixed(6)}`));
});

test('the minority language\'s documents are no longer read as long by the length normalization', async () => {
  const snapshot = await indexCorpus('nl', [...dutchDocuments(45), ...englishDocuments(5)], [], ['English note', 'Dutch memo']);
  const englishExtractionTokens = snapshot.extractionTokenCountsByDocumentFragment['English note']![0]!;
  const dutchExtractionTokens = snapshot.extractionTokenCountsByDocumentFragment['Dutch memo']![0]!;
  expect(Math.abs(englishExtractionTokens - dutchExtractionTokens), 'comparable sentences now count comparable numbers of tokens').toBeLessThanOrEqual(2);
});

test('an all-capital spelling is never a function word, so an abbreviation survives', async () => {
  const snapshot = await indexCorpus(
    'nl',
    [...dutchDocumentsAboutInformationTechnology(6), ...dutchDocuments(10), ...englishDocuments(5)],
    ['IT', 'it'],
  );
  expect(new Set(snapshot.stopwords).has('it'), 'the pronoun is still a function word').toBe(true);
  expect(new Set(snapshot.stopwords).has('It'), 'and so is the sentence-initial spelling').toBe(true);
  expect(new Set(snapshot.stopwords).has('IT'), 'but the shouted one is not — that is the rule').toBe(false);

  expect(snapshot.queryTokens['IT'], 'the query survives tokenization').toEqual(['it']);
  expect(snapshot.documentFrequencies['it'], 'and the six documents that write it are countable').toBe(6);
  expect(snapshot.documentHitsPerQuery['IT']!.length, 'so the search answers').toBeGreaterThan(0);
  for (const hit of snapshot.documentHitsPerQuery['IT']!) expect(hit.doc.startsWith('IT/')).toBe(true);

  expect(snapshot.queryTokens['it'], 'the lower-case query is a function word and reaches nothing').toEqual([]);
  expect(snapshot.documentHitsPerQuery['it']).toEqual([]);
});

test('a capitalized function word at the start of a sentence is still a function word', async () => {
  const snapshot = await indexCorpus('nl', [...dutchDocuments(45), ...englishDocuments(5)], ['The budget', 'De stuurgroep']);
  expect(snapshot.documentFrequencies['the'], '`The` opens every English fixture sentence').toBeNull();
  expect(snapshot.queryTokens['The budget']).toEqual(['budget']);
  expect(snapshot.queryTokens['De stuurgroep']).toEqual(['stuurgroep']);
});

test('an index that cannot say how it was tokenized is not read', async () => {
  // Scoring against term frequencies counted under another tokenizer returns a confident, wrong list.
  const snapshot = await indexCorpus('nl', dutchDocuments(3), []);
  expect(snapshot.loadableWithoutStopwords).toBe(false);
});
