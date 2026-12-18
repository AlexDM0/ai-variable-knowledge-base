import { createHash }   from 'crypto';
import { expect, test } from 'bun:test';

import { tokenize } from '../../content/language/Tokenize';
import {
  search,
  expandedQueryFor,
  isIndexedTermIn,
  type Bm25Index
} from './Bm25';
import { Bm25Util }                                                     from './util/Bm25Util';
import { QueryExpansionUtil, type ExpansionEntry, type ExpansionTable } from './util/QueryExpansionUtil';

/** One chunk of the fixture index: a document as a bag of words. */
interface FixtureChunk {
  doc:          string;
  anchor?:      string;
  reliability?: number;
  text:         string;
  weight?:      number;
}

/**
 * A complete `Bm25Index` with no stopwords, accumulated as `buildIndex` does: document frequency is
 * counted over distinct documents, not chunks.
 */
function indexOver(chunks: FixtureChunk[]): Bm25Index {
  const noStopwords = new Set<string>();
  const chunksWrittenPerAnchor = new Map<string, number>();
  const indexedChunks = chunks.map((chunk) => {
    const tokens = tokenize(chunk.text, noStopwords);
    const termFrequencies: Record<string, number> = {};
    for (const token of tokens) termFrequencies[token] = (termFrequencies[token] ?? 0) + 1;
    const anchor = chunk.anchor ?? 'page 1';
    const anchorKey = `${chunk.doc}#${anchor}`;
    const ordinal = chunksWrittenPerAnchor.get(anchorKey) ?? 0;
    chunksWrittenPerAnchor.set(anchorKey, ordinal + 1);
    return {
      doc:         chunk.doc,
      anchor,
      ordinal,
      category:    chunk.doc.split('/')[0]?.toLowerCase() ?? '',
      textSha256:  createHash('sha256').update(chunk.text).digest('hex'),
      language:    'nl',
      weight:      chunk.weight ?? 1,
      reliability: chunk.reliability ?? 1,
      tokenCount:  tokens.length,
      termFrequencies,
      snippet:     chunk.text,
    };
  });
  const documentsPerToken = new Map<string, Set<string>>();
  let tokenCount = 0;
  for (const chunk of indexedChunks) {
    tokenCount += chunk.tokenCount;
    for (const token of Object.keys(chunk.termFrequencies)) {
      const documents = documentsPerToken.get(token) ?? new Set<string>();
      documents.add(chunk.doc);
      documentsPerToken.set(token, documents);
    }
  }
  const documentFrequencies: Record<string, number> = {};
  for (const [token, documents] of documentsPerToken) documentFrequencies[token] = documents.size;
  return {
    formatVersion:                  22,
    builtAt:                        '2026-09-08T00:00:00.000Z',
    readPhaseStartedAtMs:           0,
    chunkCount:                     indexedChunks.length,
    sourceLabelsFingerprint:        'fixture',
    confidentialMarkersFingerprint: 'fixture',
    contentLanguage:                'nl',
    stopwords:                      [],
    documentCount:                  new Set(indexedChunks.map((chunk) => chunk.doc)).size,
    averageDocumentLength:          tokenCount / Math.max(1, indexedChunks.length),
    documentFrequencies,
    chunks:                         indexedChunks,
  };
}

/** One entry per key; `GLOSSARY_WEIGHT` is shared across an expansion's tokens, as the real compiler does. */
function glossaryTable(entriesByKey: Record<string, { tokens: string[]; label: string }>): ExpansionTable {
  const entries: Record<string, ExpansionEntry[]> = {};
  for (const [key, entry] of Object.entries(entriesByKey)) {
    entries[key] = [{
      tokens: entry.tokens, weight: QueryExpansionUtil.GLOSSARY_WEIGHT / entry.tokens.length, reason: 'glossary', label: entry.label
    }];
  }
  return {
    version: 1, glossarySha256: 'c'.repeat(64), tokenizerSha256: 'd'.repeat(64), entries
  };
}

const documentPaths = (hits: { doc: string }[]) => hits.map((hit) => hit.doc);
const scoreOf = (hits: { doc: string; score: number }[], doc: string) => hits.find((hit) => hit.doc === doc)?.score;

test('a document holding the literal outranks one holding only the expansion', () => {
  // Same length and document frequency, so nothing but the weight separates them.
  const index = indexOver([
    { doc: 'Finance/Literal.docx', text: 'klant contract voorbeeld' },
    { doc: 'Finance/Expansion.docx', text: 'afnemer contract voorbeeld' },
  ]);
  const table = glossaryTable({ klant: { tokens: ['afnemer'], label: 'klant / afnemer' } });
  const results = search(index, 'klant', { expansion: table });
  expect(documentPaths(results.documents)).toEqual(['Finance/Literal.docx', 'Finance/Expansion.docx']);
  const literalScore = scoreOf(results.documents, 'Finance/Literal.docx') ?? 0;
  const expansionScore = scoreOf(results.documents, 'Finance/Expansion.docx') ?? 0;
  expect(expansionScore / literalScore, 'the expansion is scored at exactly its weight').toBeCloseTo(QueryExpansionUtil.GLOSSARY_WEIGHT, 12);
});

test('a query token the index holds is never suffix-stripped or split', () => {
  const index = indexOver([
    { doc: 'Finance/Klanten.docx', text: 'klanten klant afspraak' },
    { doc: 'Finance/Kosten.docx', text: 'kostenoverzicht kosten overzicht' },
  ]);
  expect(isIndexedTermIn(index)('klanten')).toBe(true);
  expect(search(index, 'klanten').expansions, 'a plural the index holds is left alone').toEqual([]);
  expect(search(index, 'kostenoverzicht').expansions, 'and so is a compound the index holds').toEqual([]);
});

test('an unmatched plural finds the stem, at the fallback weight, and says it did', () => {
  const index = indexOver([{ doc: 'Finance/Klant.docx', text: 'klant contract voorbeeld' }]);
  expect(isIndexedTermIn(index)('klanten'), 'the fixture is only interesting while the plural is absent').toBe(false);

  const expanded = search(index, 'klanten');
  expect(documentPaths(expanded.documents)).toEqual(['Finance/Klant.docx']);
  expect(expanded.expansions).toEqual([{
    token: 'klant', weight: 0.35, expandedFrom: 'klanten', reason: 'suffix'
  }]);

  const literal = search(index, 'klant');
  expect(
    (scoreOf(expanded.documents, 'Finance/Klant.docx') ?? 0) / (scoreOf(literal.documents, 'Finance/Klant.docx') ?? 0),
    'a guess scores the same document at FALLBACK_WEIGHT of what the literal would',
  ).toBeCloseTo(QueryExpansionUtil.FALLBACK_WEIGHT, 12);
});

test('a compound splits only when the index holds both halves', () => {
  const bothHalves = indexOver([
    { doc: 'Finance/Kosten.docx', text: 'kosten begroting' },
    { doc: 'Finance/Overzicht.docx', text: 'overzicht begroting' },
  ]);
  const splitResults = search(bothHalves, 'kostenoverzicht');
  expect(splitResults.expansions.map((expansion) => expansion.token)).toEqual(['kosten', 'overzicht']);
  expect(splitResults.expansions.every((expansion) => expansion.reason === 'compound' && expansion.weight === 0.35)).toBe(true);
  expect(documentPaths(splitResults.documents).sort()).toEqual(['Finance/Kosten.docx', 'Finance/Overzicht.docx']);

  const onlyOneHalf = indexOver([{ doc: 'Finance/Kosten.docx', text: 'kosten begroting' }]);
  const unsplitResults = search(onlyOneHalf, 'kostenoverzicht');
  expect(unsplitResults.expansions, 'half a compound is not evidence of a compound').toEqual([]);
  expect(unsplitResults.documents, 'so the query matches nothing at all').toEqual([]);
});

test('a glossary entry reaches documents that spell the abbreviation out, and back again', () => {
  const index = indexOver([
    { doc: 'Regulator/Spelled.docx', text: 'algemene verordening gegevensbescherming houdt toezicht' },
    { doc: 'Regulator/Abbreviated.docx', text: 'avg houdt toezicht' },
  ]);
  const table = glossaryTable({
    avg:                                        { tokens: ['algemene', 'verordening', 'gegevensbescherming'], label: 'AVG — Algemene Verordening Gegevensbescherming' },
    'algemene verordening gegevensbescherming': { tokens: ['avg'], label: 'AVG — Algemene Verordening Gegevensbescherming' },
  });

  // Reachability, not order: one literal against three expanded tokens may legitimately sum either way.
  const fromTheAbbreviation = search(index, 'AVG', { expansion: table });
  expect(documentPaths(fromTheAbbreviation.documents).sort(), 'the spelled-out document is reachable from the abbreviation')
    .toEqual(['Regulator/Abbreviated.docx', 'Regulator/Spelled.docx']);

  const fromTheName = search(index, 'algemene verordening gegevensbescherming', { expansion: table });
  expect(documentPaths(fromTheName.documents).sort(), 'and the abbreviated document from the name')
    .toEqual(['Regulator/Abbreviated.docx', 'Regulator/Spelled.docx']);
  expect(fromTheName.expansions).toEqual([{
    token: 'avg', weight: 0.5, expandedFrom: 'algemene verordening gegevensbescherming', reason: 'glossary', label: 'AVG — Algemene Verordening Gegevensbescherming'
  }]);
});

test('a multi-token expansion cannot outrank the literal it was expanded from', () => {
  const index = indexOver([
    { doc: 'Regulator/Abbreviated.docx', text: 'avg houdt toezicht op de gegevensbescherming' },
    { doc: 'Regulator/Spelled.docx', text: 'algemene verordening gegevensbescherming houdt toezicht' },
  ]);
  const table = glossaryTable({ avg: { tokens: ['algemene', 'verordening', 'gegevensbescherming'], label: 'AVG — Algemene Verordening Gegevensbescherming' } });
  const results = search(index, 'AVG', { expansion: table });
  expect(documentPaths(results.documents)[0], 'the document that says what the reader typed comes first').toBe('Regulator/Abbreviated.docx');
  expect(results.expansions.map((expansion) => expansion.weight), 'a third of the glossary weight each')
    .toEqual([0.5 / 3, 0.5 / 3, 0.5 / 3]);
});

test('a caller counting occurrences can switch the fallbacks off, and the glossary stays on', () => {
  // `vkb acronym` counts occurrences, where a suffix-strip guess would report a word nobody wrote.
  const index = indexOver([{ doc: 'Finance/Report.docx', text: 'report begroting voorbeeld' }]);
  const table = glossaryTable({ reporting: { tokens: ['begroting'], label: 'reporting / begroting' } });

  const guessing = search(index, 'reporting', { expansion: table });
  expect(guessing.expansions.map((expansion) => expansion.reason)).toEqual(['glossary', 'suffix']);
  expect(guessing.documents.length, 'the guess answers the query').toBe(1);

  const literal = search(index, 'reporting', { expansion: table, fallbacks: false });
  expect(literal.expansions.map((expansion) => expansion.reason), 'the corpus\'s own glossary is not a guess').toEqual(['glossary']);

  const withoutTheTable = search(index, 'reporting', { fallbacks: false });
  expect(withoutTheTable.expansions, 'and with nothing but the literal left').toEqual([]);
  expect(withoutTheTable.documents, 'a word the corpus never writes has no occurrences').toEqual([]);

  expect(search(index, 'reporting').expansions.map((expansion) => expansion.reason), 'the default is still on').toEqual(['suffix']);
});

test('a query that expands to nothing scores exactly as unweighted BM25 always did', () => {
  const index = indexOver([
    { doc: 'Finance/One.docx', text: 'begroting begroting plan' },
    { doc: 'Finance/Two.docx', text: 'begroting plan voorbeeld tekst' },
  ]);
  const results = search(index, 'begroting');
  expect(results.expansions).toEqual([]);
  const inverseDocumentFrequency = Bm25Util.inverseDocumentFrequency(index.documentCount, index.documentFrequencies['begroting'] ?? 0);
  for (const hit of results.documents) {
    const chunk = index.chunks.find((candidate) => candidate.doc === hit.doc);
    const expectedScore = Bm25Util.bm25TermScore(
      inverseDocumentFrequency,
      chunk?.termFrequencies['begroting'] ?? 0,
      chunk?.tokenCount ?? 0,
      index.averageDocumentLength,
    ) * (chunk?.weight ?? 1);
    expect(hit.score, `${hit.doc} scores what it scored before expansion existed`).toBe(expectedScore);
  }
});

test('no expansion table means no glossary expansion, and the fallbacks still run', () => {
  const index = indexOver([{ doc: 'Finance/Klant.docx', text: 'klant contract' }]);
  // Both spellings of "no table"; `exactOptionalPropertyTypes` rules out an explicit `undefined`.
  for (const options of [{}, { expansion: null }]) {
    const results = search(index, 'klanten', options);
    expect(results.expansions.map((expansion) => expansion.reason)).toEqual(['suffix']);
  }
});

test('expandedQueryFor tokenizes the query the way the index was tokenized', () => {
  const index = indexOver([{ doc: 'Regulator/Abbreviated.docx', text: 'avg houdt toezicht' }]);
  const expansion = expandedQueryFor(index, 'AVG Toezicht', null);
  expect(expansion.tokens.map((queryToken) => queryToken.token), 'lower-cased, exactly as the chunks are').toEqual(['avg', 'toezicht']);
  expect(expansion.tokens.every((queryToken) => queryToken.weight === 1)).toBe(true);
});
