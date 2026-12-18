// A document's language decides the tokenizer's stopwords, never a separate statistics population.
// A probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir }      from 'os';
import { join }        from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';

import { resolveLanguagePack, stopwordFormsOf } from '../../content/language/Language';
import { libraryModulePath }                    from '../../tooling/dev/LibraryModule';
import { emptyCardDocument, type CardDocument } from '../card/CardSchema';

/** The same tag folding `lib/knowledge/search/Bm25.ts` applies. */
function statisticsLanguageOfTag(languageTag: string): string {
  return (languageTag.split('-')[0] ?? '').toLowerCase() || 'und';
}

const dutchPackSize = stopwordFormsOf(resolveLanguagePack('nl').stopwords).length;
const englishPackSize = stopwordFormsOf(resolveLanguagePack('en').stopwords).length;
const unionSize = stopwordFormsOf([...resolveLanguagePack('nl').stopwords, ...resolveLanguagePack('en').stopwords]).length;

const temporaryDirectories: string[] = [];
afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

interface IndexedChunkSummary {
  doc:      string;
  anchor:   string;
  language: string;
}
interface HitSummary {
  doc:      string;
  anchor:   string;
  score:    number;
  language: string;
}
interface IndexSnapshot {
  contentLanguage:      string;
  chunks:               IndexedChunkSummary[];
  documentCount:        number;
  stopwordCount:        number;
  documentHitsPerQuery: Record<string, HitSummary[]>;
}

interface CorpusDocument {
  path:                string;
  extraction:          string;
  cardLanguage?:       string | undefined;
  detectedLanguage?:   string;
  /** Makes this document's card a bundled card. */
  alsoCovers?:         string[];
  cardSourceSpelling?: string;
  withoutCard?:        boolean;
  secondCardLanguage?: string;
}

function cardFor(sources: string[], language: string | undefined, title: string): CardDocument {
  return {
    ...emptyCardDocument(),
    title,
    sources,
    sourceVersion: 1,
    ...(language === undefined ? {} : { language }),
    purpose:       `A card about ${title}.`,
    // Without both prose fields the card is a scaffold (`isStubCard`) and contributes no chunk.
    keyPoints:     '- One point.',
  };
}

async function indexAndSearch(contentLanguage: string, documents: CorpusDocument[], queries: string[], options: { top?: number } = {}): Promise<IndexSnapshot> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-bm25-language-test-'));
  temporaryDirectories.push(workingDirectory);

  await Bun.write(join(workingDirectory, '.vkb', 'config.json'), JSON.stringify({ content_language: contentLanguage, kb_dir: 'kb' }));
  for (const document of documents) {
    await Bun.write(join(workingDirectory, '01 - Sources', document.path), 'binary-ish placeholder');
    await Bun.write(join(workingDirectory, 'kb', '_extracted', document.path, 'text.txt'), document.extraction);
    if (document.detectedLanguage) {
      await Bun.write(
        join(workingDirectory, 'kb', '_extracted', document.path, 'meta.json'),
        JSON.stringify({
          schemaVersion:    1,
          extractorVersion: 3,
          extension:        '.docx',
          anchors:          { unit: null, count: 0, sheetNames: [] },
          units:            [],
          tables:           [],
          language:         {
            code: document.detectedLanguage, ratio: 0.4, sampleWords: 400, confident: true 
          },
        }),
      );
    }
    if (document.withoutCard) continue;
    const cardName = document.path.replace(/\.[^.]+$/, '');
    const sources = [document.cardSourceSpelling ?? document.path, ...(document.alsoCovers ?? [])];
    await Bun.write(
      join(workingDirectory, 'kb', 'summaries', `${cardName}.json`),
      `${JSON.stringify(cardFor(sources, document.cardLanguage, document.path), null, 2)}\n`,
    );
    if (document.secondCardLanguage !== undefined) {
      await Bun.write(
        join(workingDirectory, 'kb', 'summaries', `${cardName} (second reader).json`),
        `${JSON.stringify(cardFor([document.cardSourceSpelling ?? document.path], document.secondCardLanguage, `${document.path}, read again`), null, 2)}\n`,
      );
    }
  }

  const probePath = join(workingDirectory, 'index-probe.ts');
  await Bun.write(
    probePath,
    [
      `import { buildIndex, search } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      'const index = await buildIndex();',
      'const documentHitsPerQuery = {};',
      `for (const query of ${JSON.stringify(queries)}) {`,
      '  const rank = (hit) => ({ doc: hit.doc, anchor: hit.anchor, score: hit.score, language: hit.language });',
      `  const results = search(index, query, { top: ${options.top ?? 10} });`,
      '  documentHitsPerQuery[query] = results.documents.map(rank);',
      '}',
      'console.log(JSON.stringify({',
      '  contentLanguage: index.contentLanguage,',
      '  chunks: index.chunks.map((chunk) => ({ doc: chunk.doc, anchor: chunk.anchor, language: chunk.language })),',
      '  documentCount: index.documentCount,',
      '  stopwordCount: index.stopwords.length,',
      '  documentHitsPerQuery,',
      '}));',
    ].join('\n'),
  );

  const probeProcess = Bun.spawn(['bun', 'run', probePath], { env: { ...process.env, VKB_WORK_ROOT: workingDirectory }, stdout: 'pipe', stderr: 'pipe' });
  const [standardOutput, standardError, exitCode] = await Promise.all([new Response(probeProcess.stdout).text(), new Response(probeProcess.stderr).text(), probeProcess.exited]);
  if (exitCode !== 0) throw new Error(`the index probe exited with ${exitCode}:\n${standardError}`);
  return JSON.parse(standardOutput.trimEnd().split('\n').at(-1) ?? '') as IndexSnapshot;
}

/** "budget" is spelled the same in Dutch and English, so it discriminates nothing between them. */
function englishDocuments(count: number, options: { mentioningBudget?: boolean } = {}): CorpusDocument[] {
  return Array.from({ length: count }, (_unusedSlot, index) => ({
    path: `Finance/English note ${index + 1}.docx`,
    extraction:
      options.mentioningBudget === false
        ? `Phase ${index + 1} of the plan was agreed by the steering group at the meeting in March.`
        : `The budget for phase ${index + 1} is held at the level approved in March, and the steering group has agreed the plan.`,
    cardLanguage: 'en',
  }));
}

function dutchDocuments(count: number, options: { mentioningBudget?: boolean } = {}): CorpusDocument[] {
  return Array.from({ length: count }, (_unusedSlot, index) => ({
    path: `Finance/Dutch memo ${index + 1}.docx`,
    extraction:
      options.mentioningBudget === false
        ? `De stuurgroep heeft fase ${index + 1} van het plan besproken tijdens de vergadering in maart.`
        : `De stuurgroep heeft besloten dat het budget voor fase ${index + 1} blijft staan op het bedrag dat in maart is goedgekeurd.`,
    cardLanguage: 'nl',
  }));
}

describe('a corpus with two languages is one population', () => {
  // Shared through a promise so no test depends on the runner's order.
  let mixedCorpus: Promise<IndexSnapshot> | null = null;
  const mixedSnapshot = () => (mixedCorpus ??= indexAndSearch('en', [...englishDocuments(20), ...dutchDocuments(10)], ['budget', 'stuurgroep'], { top: 12 }));

  test('counts every document in one body of text, whatever language it is in', async () => {
    const mixed = await mixedSnapshot();
    expect(mixed.contentLanguage).toBe('en');
    expect(mixed.documentCount, 'all thirty documents are counted together').toBe(30);
  });

  test('still records which language each document is in, because the tokenizer needs it', async () => {
    const mixed = await mixedSnapshot();
    const dutchChunks = mixed.chunks.filter((chunk) => chunk.doc.includes('Dutch memo'));
    expect(dutchChunks.length, 'an extraction chunk and a card chunk for each of the ten').toBe(20);
    for (const chunk of dutchChunks) expect(chunk.language).toBe('nl');
    for (const chunk of mixed.chunks.filter((chunk) => chunk.doc.includes('English note'))) expect(chunk.language).toBe('en');
    expect(mixed.stopwordCount, 'and both packs are in force').toBe(unionSize);
  });

  test('returns one list in plain score order, with no slot reserved for a language', async () => {
    const mixed = await mixedSnapshot();
    const hits = mixed.documentHitsPerQuery['budget']!;
    expect(hits.length).toBe(12);
    const scores = hits.map((hit) => hit.score);
    expect(scores, 'no interleaving, no guaranteed slot — just the twelve best').toEqual([...scores].sort((a, b) => b - a));
  });

  test('a query only one language matches returns that language alone', async () => {
    const mixed = await mixedSnapshot();
    const hits = mixed.documentHitsPerQuery['stuurgroep']!;
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit.language).toBe('nl');
  });

  test('a single foreign document with a passing mention is beaten outright', async () => {
    const passingMention: CorpusDocument = {
      path: 'Facilities/Coffee machines.docx',
      extraction:
        'Die Kaffeemaschinen im dritten Stock werden jeden zweiten Dienstag gewartet, und die Leuchtmittel im Ostkorridor wurden im vergangenen Monat ersetzt. ' +
        'Das Facility-Team bewahrt Ersatzfilter im Schrank neben der Treppe auf. Eine budget line deckt die Verbrauchsmaterialien ab. ' +
        'Ersatzbecher treffen wöchentlich ein, und die Recyclingbehälter werden jeden Abend vom Reinigungsdienst geleert.',
      cardLanguage: 'de',
    };
    const snapshot = await indexAndSearch('nl', [...dutchDocuments(50), passingMention], ['budget'], { top: 12 });
    expect(snapshot.documentCount, 'no population is invented for one German document').toBe(51);
    expect(snapshot.stopwordCount, 'and vkb ships no German pack, so the tokenizer is unchanged').toBe(dutchPackSize);
    const hits = snapshot.documentHitsPerQuery['budget']!;
    const scores = hits.map((hit) => hit.score);
    expect(scores, 'one sorted run').toEqual([...scores].sort((a, b) => b - a));
    expect(hits.findIndex((hit) => hit.doc === passingMention.path), 'not rank 1, not a reserved rank 2 — nowhere in twelve').toBe(-1);
  });
});

describe('where a chunk\'s language comes from', () => {
  test('a confident sidecar detection settles a document whose card says nothing', async () => {
    const snapshot = await indexAndSearch(
      'en',
      [...englishDocuments(20), ...dutchDocuments(10).map((document) => ({ ...document, cardLanguage: undefined, detectedLanguage: 'nl' }))],
      ['budget'],
    );
    for (const chunk of snapshot.chunks.filter((chunk) => chunk.doc.includes('Dutch memo'))) expect(chunk.language).toBe('nl');
    expect(snapshot.stopwordCount, 'and the Dutch pack joins the tokenizer on the strength of it').toBe(unionSize);
  });

  test('a card about one document outranks its detection — a reader corrected it', async () => {
    const snapshot = await indexAndSearch(
      'en',
      [...englishDocuments(20), ...dutchDocuments(10).map((document) => ({ ...document, cardLanguage: 'nl', detectedLanguage: 'en' }))],
      ['budget'],
    );
    for (const chunk of snapshot.chunks.filter((chunk) => chunk.doc.includes('Dutch memo'))) expect(chunk.language, 'the card wins').toBe('nl');
    expect(snapshot.stopwordCount).toBe(unionSize);
  });

  /** A bundled card's language says nothing about which of its sources is in which. */
  test('a bundled card does not overrule the detection of the documents it merely also covers', async () => {
    const detectedDutch = dutchDocuments(10).map((document) => ({
      ...document, cardLanguage: undefined, detectedLanguage: 'nl', withoutCard: true 
    }));
    const bundlingCard: CorpusDocument = {
      path:         'Finance/Bundle note.docx',
      extraction:   'This bundle note covers the budget papers for the whole programme, and is written in English.',
      cardLanguage: 'en',
      alsoCovers:   detectedDutch.map((document) => document.path),
    };
    const snapshot = await indexAndSearch('en', [...englishDocuments(20), ...detectedDutch, bundlingCard], ['budget']);
    for (const chunk of snapshot.chunks.filter((chunk) => chunk.doc.includes('Dutch memo'))) expect(chunk.language).toBe('nl');
  });

  test('two cards disagreeing about one document fall through to its detection', async () => {
    const disputed: CorpusDocument = {
      path:               'Finance/Disputed.docx',
      extraction:         'De stuurgroep heeft het budget voor deze fase in maart vastgesteld.',
      cardLanguage:       'en',
      secondCardLanguage: 'de',
      detectedLanguage:   'nl',
    };
    const snapshot = await indexAndSearch('en', [...englishDocuments(20), disputed], ['budget']);
    const chunksOfTheDisputedDocument = snapshot.chunks.filter((chunk) => chunk.doc === disputed.path);
    expect(chunksOfTheDisputedDocument.length, 'its extraction and both cards').toBe(3);
    for (const chunk of chunksOfTheDisputedDocument) expect(chunk.language, 'neither claim is used; the detection is').toBe('nl');
  });

  /** The extraction walk NFC-normalizes its paths; a card's `sources` must land on the same `doc`. */
  test('a card whose source path is spelled NFD is about the same document, not a second one', async () => {
    const composedPath = 'Finance/Begéleiding.docx'.normalize('NFC');
    const decomposedPath = composedPath.normalize('NFD');
    const snapshot = await indexAndSearch(
      'en',
      [
        ...englishDocuments(20),
        {
          path: composedPath, extraction: 'De stuurgroep heeft het budget voor deze fase in maart vastgesteld.', cardLanguage: 'nl', cardSourceSpelling: decomposedPath 
        },
      ],
      ['budget'],
    );
    const chunksOfThatDocument = snapshot.chunks.filter((chunk) => chunk.doc.normalize('NFC') === composedPath);
    expect(chunksOfThatDocument.length, 'its extraction and its card').toBe(2);
    expect(new Set(chunksOfThatDocument.map((chunk) => chunk.doc)).size, 'under one spelling, not two').toBe(1);
    expect(new Set(chunksOfThatDocument.map((chunk) => chunk.language)).size, 'and therefore in one language').toBe(1);
  });

  test('a region subtag is the same language, and pulls in the same pack once', async () => {
    const dutchWithRegions = dutchDocuments(10).map((document, index) => ({ ...document, cardLanguage: index % 2 === 0 ? 'nl' : 'nl-NL' }));
    const snapshot = await indexAndSearch('en', [...englishDocuments(20), ...dutchWithRegions], ['budget']);
    expect(snapshot.stopwordCount, 'two packs, however the cards spell the tag').toBe(unionSize);
  });

  test('two cards writing the same language with and without a region subtag agree', async () => {
    const document: CorpusDocument = {
      path:               'Finance/Regio.docx',
      extraction:         'De stuurgroep heeft het budget voor deze fase in maart vastgesteld.',
      cardLanguage:       'nl',
      secondCardLanguage: 'nl-NL',
    };
    const snapshot = await indexAndSearch('en', [...englishDocuments(20), ...dutchDocuments(9), document], ['budget']);
    for (const chunk of snapshot.chunks.filter((chunk) => chunk.doc === document.path)) {
      expect(statisticsLanguageOfTag(chunk.language), 'the cards agree, so the claim stands').toBe('nl');
    }
  });

  /** `buildIndex` skips an unreadable card and carries on, so a rejected `NL` would vanish from search silently. */
  test('a card writing its language in capitals is still read, and still counted', async () => {
    const shouting = dutchDocuments(10).map((document) => ({ ...document, cardLanguage: 'NL' }));
    const snapshot = await indexAndSearch('en', [...englishDocuments(20), ...shouting], ['budget']);
    expect(snapshot.chunks.filter((chunk) => chunk.doc.includes('Dutch memo') && chunk.anchor === 'card').length, 'every card was read').toBe(10);
    expect(snapshot.stopwordCount, 'and its language claim was honoured').toBe(unionSize);
  });

  test('a document that says nothing falls to the corpus language', async () => {
    const snapshot = await indexAndSearch('nl', [{ path: 'Finance/Cijfers.xlsx', extraction: '=== Sheet: Overzicht ===\n1200000 | 340000 | 88000' }], ['1200000']);
    for (const chunk of snapshot.chunks) expect(chunk.language).toBe('nl');
    expect(snapshot.stopwordCount).toBe(dutchPackSize);
  });
});

describe('a monolingual corpus', () => {
  test('is ranked exactly as it was before any of this, and tokenized with its own pack alone', async () => {
    const monolingual = await indexAndSearch('en', englishDocuments(20), ['budget phase 3']);
    expect(monolingual.documentCount).toBe(20);
    expect(monolingual.stopwordCount, 'no second pack is pulled in').toBe(englishPackSize);
    const hits = monolingual.documentHitsPerQuery['budget phase 3']!;
    expect(hits.length).toBeGreaterThan(1);
    for (const hit of hits) expect(hit.language).toBe('en');
    const scores = hits.map((hit) => hit.score);
    expect(scores, 'plain score order').toEqual([...scores].sort((a, b) => b - a));
  });
});
