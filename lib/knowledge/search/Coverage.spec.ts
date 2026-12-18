import { createHash }             from 'crypto';
import { expect, test }           from 'bun:test';
import { tokenize }               from '../../content/language/Tokenize';
import type { CardStatusValue }   from '../card/CardSchema';
import { search, type Bm25Index } from './Bm25';
import {
  CoverageRefusedError,
  coverageOf,
  type CoverageDraftVersion,
  type CoverageReport
} from './Coverage';
import type { DenseNeighbour } from './DenseIndexFile';
import type { DensePort }      from './Hybrid';

const untagged = (text: string): CoverageDraftVersion[] => [{ language: null, text }];

interface FixtureChunk {
  doc:           string;
  anchor?:       string;
  reliability?:  number;
  status?:       CardStatusValue;
  confidential?: true;
  text:          string;
}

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
      weight:      1,
      reliability: chunk.reliability ?? 1,
      tokenCount:  tokens.length,
      termFrequencies,
      snippet:     chunk.text,
      ...(chunk.status ? { status: chunk.status } : {}),
      ...(chunk.confidential ? { confidential: chunk.confidential } : {}),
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
    builtAt:                        '2026-09-09T00:00:00.000Z',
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

const BUDGET = 'Finance/Budget-2026.docx';
const JOURNEY = 'Finance/Customer-journey.pptx';
const ROSTER = 'Operations/Roster.xlsx';

/** Budget holds two chunks, for the per-document deduplication; Roster is what a category scope leaves out. */
const COVERAGE_INDEX = indexOver([
  { doc: BUDGET, anchor: 'slide 1', text: 'begroting mandaat goedkeuring' },
  { doc: BUDGET, anchor: 'slide 2', text: 'begroting kosten begroting' },
  { doc: JOURNEY, text: 'klantreis touchpoints doorlooptijd' },
  { doc: ROSTER, text: 'rooster bezetting planning' },
]);

/** The first section cites Budget-2026 by basename; the second cites nothing. */
const DRAFT = [
  '# Mandaat',
  '',
  'De begroting en het mandaat bepalen wie de goedkeuring geeft, en dat staat beschreven in ' +
    'Budget-2026 met de bijbehorende toelichting die hier verder wordt samengevat voor de lezer.',
  '',
  '# Klantreis',
  '',
  'De klantreis en de doorlooptijd van de touchpoints zijn hier beschreven in voldoende woorden ' +
    'om als een eigen sectie te blijven staan in plaats van te worden samengevoegd met de vorige.',
].join('\n');

interface RecordedDenseUse {
  embedCalls:         string[][];
  neighboursForTexts: string[];
}

/** A fake port: each vector carries the position of the text it embeds, so `neighbours` knows which text it answers. */
function fakeDensePort(rankingFor: (text: string) => DenseNeighbour[]): { port: DensePort; recorded: RecordedDenseUse } {
  const embeddedTexts: string[] = [];
  const recorded: RecordedDenseUse = { embedCalls: [], neighboursForTexts: [] };
  const port: DensePort = {
    model:        'qwen3-embedding-0.6b',
    embedQueries: (texts: string[]) => {
      recorded.embedCalls.push([...texts]);
      return Promise.resolve(
        texts.map((text) => {
          const position = embeddedTexts.length;
          embeddedTexts.push(text);
          return Float32Array.from([position]);
        }),
      );
    },
    neighbours: (vector: Float32Array): DenseNeighbour[] => {
      const text = embeddedTexts[vector[0] ?? 0] ?? '';
      recorded.neighboursForTexts.push(text);
      return rankingFor(text);
    },
  };
  return { port, recorded };
}

const neighbourOf = (doc: string, anchor = 'page 1', ordinal = 0): DenseNeighbour => ({ doc, anchor, ordinal });

const candidateDocumentsOf = (report: CoverageReport): string[][] =>
  report.sections.map((section) => section.candidates.map((candidate) => candidate.doc));

test('a draft becomes one section per heading, each with the corpus passages nearest to it', async () => {
  const report = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: false });
  expect(report.schemaVersion).toBe(1);
  expect(report.sectionCount).toBe(2);
  expect(report.sections.map((section) => section.heading)).toEqual(['Mandaat', 'Klantreis']);
  expect(candidateDocumentsOf(report)[0], 'the budget section finds the budget document').toContain(BUDGET);
  expect(candidateDocumentsOf(report)[1], 'and the journey section finds the journey document').toContain(JOURNEY);
  expect(report.sections[0]!.excerpt.startsWith('De begroting en het mandaat')).toBe(true);
  expect(report.sections[0]!.characters).toBeGreaterThan(0);
});

test('candidates are deduplicated by document, keeping its best rank', async () => {
  const report = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: false });
  const budgetSection = report.sections[0]!;
  expect(budgetSection.candidates.filter((candidate) => candidate.doc === BUDGET).length).toBe(1);
  expect(budgetSection.candidates.find((candidate) => candidate.doc === BUDGET)?.rank).toBe(1);
  const budget = budgetSection.candidates.find((candidate) => candidate.doc === BUDGET)!;
  expect(budget.anchor).toBe('slide 1');
  expect(budget.category).toBe('finance');
  expect(budget.snippet).toBe('begroting mandaat goedkeuring');
  expect(budget.matchedRankers).toEqual(['bm25']);
});

test('a candidate states its card\'s status and confidentiality, and one reached through the card quotes none of it', async () => {
  // The section's terms occur only in the budget card chunk, so the card is the best chunk.
  const cardOnlyProse = 'begroting mandaat goedkeuring samenvatting';
  const index = indexOver([
    {
      doc: BUDGET, anchor: 'slide 1', text: 'kosten overzicht', status: 'archived', confidential: true
    },
    {
      doc: BUDGET, anchor: 'card', text: cardOnlyProse, status: 'archived', confidential: true
    },
    { doc: JOURNEY, text: 'klantreis touchpoints doorlooptijd' },
  ]);
  const report = await coverageOf(index, untagged(DRAFT), { hybrid: false });
  const budget = report.sections[0]!.candidates.find((candidate) => candidate.doc === BUDGET);
  expect(budget?.anchor, 'the section reached the document through its card').toBe('card');
  expect(budget?.snippet, 'and quotes nothing of it').toBe('');
  expect(JSON.stringify(report)).not.toContain(cardOnlyProse);
  expect(budget?.status).toBe('archived');
  expect(budget?.confidential).toBe(true);
  const journey = report.sections[1]!.candidates.find((candidate) => candidate.doc === JOURNEY);
  expect(journey?.status).toBeNull();
  expect(journey?.confidential).toBe(false);
});

test('a document whose basename starts a cited one is not cited, and stays an UNCITED candidate', async () => {
  // `document-1` is a prefix of `document-12`; a plain substring match would cite both.
  const citedDeck = 'Folder 0/document-12.pdf';
  const prefixDeck = 'Folder 1/document-1.pptx';
  const index = indexOver([
    { doc: citedDeck, text: 'bezetting rooster planning' },
    { doc: prefixDeck, text: 'bezetting rooster doorlooptijd' },
  ]);
  const draft = 'De bezetting en het rooster voor de planning staan beschreven in [Folder 0/document-12.pdf].';
  const report = await coverageOf(index, untagged(draft), { hybrid: false });
  expect(report.citedDocuments).toEqual([citedDeck]);
  const prefixCandidate = report.sections[0]!.candidates.find((candidate) => candidate.doc === prefixDeck);
  expect(prefixCandidate, 'the section came near the uncited deck').toBeDefined();
  expect(prefixCandidate?.cited).toBe(false);
});

test('`cited` is read off the whole draft, not off the section the row appears under', async () => {
  const report = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: false });
  expect(report.citedDocuments).toEqual([BUDGET]);
  for (const section of report.sections) {
    for (const candidate of section.candidates) {
      expect(candidate.cited, `${candidate.doc} under "${section.heading}"`).toBe(candidate.doc === BUDGET);
    }
  }
});

test('`--per-section` is a ceiling on the documents reported, not on the pool behind them', async () => {
  const report = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: false, perSection: 1 });
  for (const documents of candidateDocumentsOf(report)) expect(documents.length).toBeLessThanOrEqual(1);
});

test('a draft over the section ceiling is refused with a message telling the reader to split it', async () => {
  const manySections = Array.from({ length: 6 }, (_unusedSlot, position) => `# Heading ${position}\n\nSomething about heading ${position}.`).join('\n\n');
  const refusal = coverageOf(COVERAGE_INDEX, untagged(manySections), { hybrid: false, maxSections: 3 });
  await expect(refusal).rejects.toThrow(CoverageRefusedError);
  await expect(refusal).rejects.toThrow(/split it/i);
});

test('a draft over the character ceiling is refused before it is even segmented', async () => {
  const enormous = 'begroting '.repeat(400);
  const refusal = coverageOf(COVERAGE_INDEX, untagged(enormous), { hybrid: false, maxCharacters: 100 });
  await expect(refusal).rejects.toThrow(CoverageRefusedError);
  await expect(refusal).rejects.toThrow(/split it/i);
});

test('`documentsNotNear` is the in-scope documents no section reached, and only under a category', async () => {
  const scopedToFinance = await coverageOf(COVERAGE_INDEX, untagged(['# Mandaat', '', 'De begroting, het mandaat en de goedkeuring.'].join('\n')), {
    hybrid:   false,
    notNear:  true,
    category: 'Finance',
  });
  expect(scopedToFinance.documentsInScope, 'the population is the category, not the corpus').toBe(2);
  // The roster shares no word either, but is out of scope.
  expect(scopedToFinance.documentsNotNear).toEqual([JOURNEY]);

  const unscoped = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: false, notNear: true });
  expect(unscoped.documentsNotNear, 'without a category the field is absent rather than empty').toBeUndefined();
  expect(unscoped.documentsInScope).toBe(3);

  const notAsked = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: false, category: 'Finance' });
  expect(notAsked.documentsNotNear).toBeUndefined();
});

test('without a dense port the ranking is lexical and nothing is embedded', async () => {
  const { port, recorded } = fakeDensePort(() => []);
  const report = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: false, dense: port });
  expect(report.ranking).toBe('lexical');
  expect(report.fallback).toBe('none');
  expect(recorded.embedCalls).toEqual([]);
  expect(report.sections.every((section) => section.candidates.length > 0)).toBe(true);
});

test('every section is embedded in ONE call, and the dense side is given the section text', async () => {
  const { port, recorded } = fakeDensePort((text) => (text.includes('klantreis') ? [neighbourOf(JOURNEY)] : [neighbourOf(BUDGET, 'slide 1')]));
  const report = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: true, dense: port });
  expect(report.ranking).toBe('hybrid');
  expect(recorded.embedCalls.length).toBe(1);
  expect(recorded.embedCalls[0]!.length, 'one text per section, in section order').toBe(report.sectionCount);
  expect(recorded.embedCalls[0]![0]).toContain('De begroting en het mandaat bepalen');
  expect(recorded.neighboursForTexts.map((text) => text.slice(0, 20))).toEqual(recorded.embedCalls[0]!.map((text) => text.slice(0, 20)));
  expect(report.sections[1]!.candidates.find((candidate) => candidate.doc === JOURNEY)?.matchedRankers).toEqual(['bm25', 'dense']);
});

test('a dense hit no lexical query reached is a candidate marked as found by meaning alone', async () => {
  // The roster shares no word with either section, so BM25 cannot have produced it.
  const { port } = fakeDensePort(() => [neighbourOf(ROSTER)]);
  const report = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: true, dense: port });
  const roster = report.sections[0]!.candidates.find((candidate) => candidate.doc === ROSTER);
  expect(roster?.matchedRankers).toEqual(['dense']);
  expect(roster?.cited).toBe(false);
  expect(roster?.snippet).toBe('rooster bezetting planning');
});

test('a stated fallback travels onto the report, and a failed embedding becomes one', async () => {
  const withoutAStore = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: true, dense: null, fallback: 'store-missing' });
  expect(withoutAStore.ranking).toBe('lexical');
  expect(withoutAStore.fallback).toBe('store-missing');
  expect(withoutAStore.sections.every((section) => section.candidates.length > 0), 'and it still answers').toBe(true);

  const refusingPort: DensePort = {
    model:        'qwen3-embedding-0.6b',
    embedQueries: () => Promise.reject(new Error('the embedding server went away')),
    neighbours:   () => [],
  };
  const failed = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: true, dense: refusingPort });
  expect(failed.fallback).toBe('embedding-failed');
  expect(failed.ranking).toBe('lexical');
  expect(candidateDocumentsOf(failed)[0]).toContain(BUDGET);
});

test('a draft naming nothing in the corpus is an answer, not a crash', async () => {
  const report = await coverageOf(COVERAGE_INDEX, untagged('# Elders\n\nHier staat iets waarover het corpus niets heeft geschreven.'), { hybrid: false });
  expect(report.sectionCount).toBe(1);
  expect(report.citedDocuments).toEqual([]);
  expect(report.sections[0]!.candidates).toEqual([]);
});

const SECOND_OPINION = 'Finance/Mandaat-notitie.docx';

/** The second finance document gives the first section a pair whose order a rating would change. */
const coverageIndexWithBudgetRated = (reliability: number): Bm25Index => indexOver([
  {
    doc: BUDGET, anchor: 'slide 1', text: 'begroting mandaat goedkeuring', reliability 
  },
  {
    doc: BUDGET, anchor: 'slide 2', text: 'begroting kosten begroting', reliability 
  },
  { doc: SECOND_OPINION, text: 'mandaat goedkeuring toelichting' },
  { doc: JOURNEY, text: 'klantreis touchpoints doorlooptijd' },
  { doc: ROSTER, text: 'rooster bezetting planning' },
]);

test('a rating changes no coverage ranking, and every candidate states it', async () => {
  const ratedIndex = coverageIndexWithBudgetRated(0);
  // First, that an ordinary ranking over this index would reorder the pair, or the case below proves nothing.
  const rankedNormally = search(ratedIndex, 'begroting mandaat goedkeuring').documents.map((hit) => hit.doc);
  expect(rankedNormally.indexOf(SECOND_OPINION), '`search` demotes the rated document below the other one')
    .toBeLessThan(rankedNormally.indexOf(BUDGET));

  const unrated = await coverageOf(coverageIndexWithBudgetRated(1), untagged(DRAFT), { hybrid: false });
  const rated = await coverageOf(ratedIndex, untagged(DRAFT), { hybrid: false });
  expect(candidateDocumentsOf(rated), 'the same documents, in the same order').toEqual(candidateDocumentsOf(unrated));
  expect(candidateDocumentsOf(rated)[0]?.[0], 'and the rated document is still the first candidate').toBe(BUDGET);
  expect(rated.sections.map((section) => section.candidates.map((candidate) => candidate.rank)))
    .toEqual(unrated.sections.map((section) => section.candidates.map((candidate) => candidate.rank)));
  expect(rated.sections[0]!.candidates.find((candidate) => candidate.doc === BUDGET)?.reliability).toBe(0);
  expect(rated.sections[0]!.candidates.find((candidate) => candidate.doc === SECOND_OPINION)?.reliability, 'unrated documents report 1').toBe(1);
});

// Golden: what a single draft reported before versions existed, with the version fields removed.
const candidateAtHead = (fields: { doc: string; anchor: string; category: string; snippet: string; cited: boolean; rank: number; matchedRankers: string[] }) => ({
  doc:            fields.doc,
  anchor:         fields.anchor,
  ordinal:        0,
  category:       fields.category,
  snippet:        fields.snippet,
  status:         null,
  confidential:   false,
  reliability:    1,
  cited:          fields.cited,
  rank:           fields.rank,
  matchedRankers: fields.matchedRankers,
});

const reportAtHead = (ranking: string, mandateCandidates: object[], journeyCandidates: object[]) => ({
  schemaVersion:    1,
  ranking,
  fallback:         'none',
  sectionCount:     2,
  citedDocuments:   [BUDGET],
  documentsInScope: 3,
  sections:         [
    {
      index:   0,
      heading: 'Mandaat',
      excerpt: 'De begroting en het mandaat bepalen wie de goedkeuring geeft, en dat staat beschreven in ' +
        'Budget-2026 met de bijbehorende toelichting die hier verder wordt samen…',
      characters: 180,
      candidates: mandateCandidates,
    },
    {
      index:   1,
      heading: 'Klantreis',
      excerpt: 'De klantreis en de doorlooptijd van de touchpoints zijn hier beschreven in voldoende woorden ' +
        'om als een eigen sectie te blijven staan in plaats van te worden sa…',
      characters: 185,
      candidates: journeyCandidates,
    },
  ],
});

function withoutVersionFields(report: CoverageReport): string {
  const copy = JSON.parse(JSON.stringify(report)) as { versions?: unknown; sections: { pairing?: unknown; versions?: unknown; candidates: { matchedLanguages?: unknown }[] }[] };
  delete copy.versions;
  for (const section of copy.sections) {
    delete section.pairing;
    delete section.versions;
    for (const candidate of section.candidates) delete candidate.matchedLanguages;
  }
  return JSON.stringify(copy);
}

test('one version reports byte for byte what a single draft reported before versions existed', async () => {
  const budgetHit = {
    doc: BUDGET, anchor: 'slide 1', category: 'finance', snippet: 'begroting mandaat goedkeuring', cited: true, rank: 1 
  };
  const journeyHit = {
    doc: JOURNEY, anchor: 'page 1', category: 'finance', snippet: 'klantreis touchpoints doorlooptijd', cited: false, rank: 1 
  };

  const lexical = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: false });
  expect(withoutVersionFields(lexical)).toBe(JSON.stringify(reportAtHead(
    'lexical',
    [candidateAtHead({ ...budgetHit, matchedRankers: ['bm25'] })],
    [candidateAtHead({ ...journeyHit, matchedRankers: ['bm25'] })],
  )));

  const { port } = fakeDensePort((text) => (text.includes('klantreis') ? [neighbourOf(JOURNEY)] : [neighbourOf(BUDGET, 'slide 1'), neighbourOf(ROSTER)]));
  const hybrid = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: true, dense: port, perSection: 2 });
  expect(withoutVersionFields(hybrid)).toBe(JSON.stringify(reportAtHead(
    'hybrid',
    [
      candidateAtHead({ ...budgetHit, matchedRankers: ['bm25', 'dense'] }),
      candidateAtHead({
        doc: ROSTER, anchor: 'page 1', category: 'operations', snippet: 'rooster bezetting planning', cited: false, rank: 3, matchedRankers: ['dense']
      }),
    ],
    [candidateAtHead({ ...journeyHit, matchedRankers: ['bm25', 'dense'] })],
  )));
});

test('and what versions add to one version is exactly what one version implies', async () => {
  const report = await coverageOf(COVERAGE_INDEX, untagged(DRAFT), { hybrid: false });
  expect(report.versions).toEqual([{ language: null, sectionCount: 2 }]);
  for (const section of report.sections) {
    expect(section.pairing).toBe('section');
    expect(section.versions).toEqual([{
      language: null, heading: section.heading, excerpt: section.excerpt, characters: section.characters, startLine: section.index === 0 ? 3 : 7
    }]);
    for (const candidate of section.candidates) expect(candidate.matchedLanguages).toEqual([]);
  }
});

// The same outline in English and Dutch; the headings are translations, so none of them are equal.
const ENGLISH_ONLY = 'Finance/Mandate-approval.docx';
const DUTCH_ONLY = 'Finance/Mandaat-goedkeuring.docx';
const BOTH_LANGUAGES = 'Finance/Budget-begroting.pptx';

const BILINGUAL_INDEX = indexOver([
  { doc: ENGLISH_ONLY, text: 'mandate approval budget' },
  { doc: DUTCH_ONLY, text: 'mandaat goedkeuring begroting' },
  { doc: BOTH_LANGUAGES, text: 'budget begroting mandate mandaat' },
  { doc: ROSTER, text: 'rooster bezetting planning' },
]);

const ENGLISH_DRAFT = [
  '# Approval',
  '',
  'Who gives the approval, under which mandate, and against which budget.',
  '',
  '# Staffing',
  '',
  'The planning of the shifts for the coming quarter.',
].join('\n');

/** Only this version cites a document, in its second section. */
const DUTCH_DRAFT = [
  '# Goedkeuring',
  '',
  'Wie geeft de goedkeuring, onder welk mandaat, en voor welke begroting.',
  '',
  '# Bezetting',
  '',
  'De planning van de diensten staat in Mandaat-goedkeuring.',
].join('\n');

const BOTH_VERSIONS: CoverageDraftVersion[] = [{ language: 'en', text: ENGLISH_DRAFT }, { language: 'nl', text: DUTCH_DRAFT }];

test('each section states every version it paired, and the report every version it read', async () => {
  const report = await coverageOf(BILINGUAL_INDEX, BOTH_VERSIONS, { hybrid: false });
  expect(report.versions).toEqual([{ language: 'en', sectionCount: 2 }, { language: 'nl', sectionCount: 2 }]);
  expect(report.sectionCount).toBe(2);
  expect(report.sections.map((section) => section.pairing)).toEqual(['section', 'section']);
  expect(report.sections.map((section) => section.versions.map((sectionVersion) => [sectionVersion.language, sectionVersion.heading])))
    .toEqual([[['en', 'Approval'], ['nl', 'Goedkeuring']], [['en', 'Staffing'], ['nl', 'Bezetting']]]);
  expect(report.sections[0]!.heading).toBe('Approval');
  expect(report.sections[0]!.excerpt).toBe(report.sections[0]!.versions[0]!.excerpt);
});

test('a document only the Dutch version reaches stays a candidate past the per-section cut', async () => {
  const report = await coverageOf(BILINGUAL_INDEX, BOTH_VERSIONS, { hybrid: false, perSection: 1 });
  const approval = report.sections[0]!;
  // Without the reservation a cut of one would keep only the document both languages reach.
  expect(approval.candidates[0]?.doc).toBe(BOTH_LANGUAGES);
  expect(approval.candidates[0]?.matchedLanguages).toEqual(['en', 'nl']);
  const dutchOnly = approval.candidates.find((candidate) => candidate.doc === DUTCH_ONLY);
  expect(dutchOnly, 'the Dutch text\'s best document is still among the candidates').toBeDefined();
  expect(dutchOnly?.matchedLanguages).toEqual(['nl']);
  expect(dutchOnly!.rank, 'at the rank the fusion gave it, which is past the cut').toBeGreaterThan(1);
  expect(approval.candidates.find((candidate) => candidate.doc === ENGLISH_ONLY)?.matchedLanguages).toEqual(['en']);
});

test('a document cited only in the Dutch version is cited — citations are read per version and unioned', async () => {
  const report = await coverageOf(BILINGUAL_INDEX, BOTH_VERSIONS, { hybrid: false });
  expect(report.citedDocuments).toEqual([DUTCH_ONLY]);
  const dutchOnlyRows = report.sections.flatMap((section) => section.candidates.filter((candidate) => candidate.doc === DUTCH_ONLY));
  expect(dutchOnlyRows.length, 'the fixture is only interesting while the document is a candidate').toBeGreaterThan(0);
  for (const row of dutchOnlyRows) expect(row.cited).toBe(true);
});

test('every version of every section is embedded in ONE call', async () => {
  const { port, recorded } = fakeDensePort(() => []);
  const report = await coverageOf(BILINGUAL_INDEX, BOTH_VERSIONS, { hybrid: true, dense: port });
  expect(report.ranking).toBe('hybrid');
  expect(recorded.embedCalls.length, 'one call for two versions of two sections').toBe(1);
  const embedded = recorded.embedCalls[0]!;
  expect(embedded.length).toBe(4);
  for (const opening of ['Who gives the approval', 'The planning of the shifts', 'Wie geeft de goedkeuring', 'De planning van de diensten']) {
    expect(embedded.some((text) => text.startsWith(opening)), `"${opening}…" was embedded`).toBe(true);
  }
  expect(new Set(recorded.neighboursForTexts)).toEqual(new Set(embedded));
});

test('`--not-near` counts a document only the Dutch version reached as near', async () => {
  const dutchSecond = 'Finance/Begroting-kosten.xlsx';
  const untouched = 'Finance/Rooster-2026.xlsx';
  const index = indexOver([
    { doc: ENGLISH_ONLY, text: 'mandate approval' },
    { doc: DUTCH_ONLY, text: 'mandaat goedkeuring begroting' },
    { doc: dutchSecond, text: 'begroting kosten' },
    { doc: untouched, text: 'rooster bezetting' },
  ]);
  const report = await coverageOf(index, [
    { language: 'en', text: '# Approval\n\nWho gives the approval, and under which mandate.' },
    { language: 'nl', text: '# Goedkeuring\n\nWie geeft de goedkeuring, onder welk mandaat, voor welke begroting.' },
  ], {
    hybrid: false, notNear: true, category: 'Finance', depth: 2
  });
  // At depth two the fused search has no room for the Dutch text's second document.
  expect(report.sections[0]!.candidates.map((candidate) => candidate.doc)).not.toContain(dutchSecond);
  expect(report.documentsNotNear).toEqual([untouched]);
});

test('two versions whose terms agree still hand the section\'s search both texts', async () => {
  // Both versions select the same terms, so there is one lexical query; only the Dutch text's dense
  // neighbours reach the roster.
  const index = indexOver([
    { doc: BUDGET, text: 'begroting mandaat' },
    { doc: ROSTER, text: 'rooster bezetting planning' },
  ]);
  const { port, recorded } = fakeDensePort((text) => (text.includes('Nederlandse') ? [neighbourOf(ROSTER)] : []));
  const report = await coverageOf(index, [
    { language: 'en', text: '# Mandate\n\nThe begroting and the mandaat, written out in English words.' },
    { language: 'nl', text: '# Mandaat\n\nDe begroting en het mandaat, uitgeschreven in Nederlandse woorden.' },
  ], {
    hybrid: true, dense: port, notNear: true, category: 'Operations'
  });
  expect(recorded.embedCalls.length, 'still one embedding call').toBe(1);
  expect(report.documentsNotNear, 'the fixture: the Dutch text came near the roster').toEqual([]);
  const roster = report.sections[0]!.candidates.find((candidate) => candidate.doc === ROSTER);
  expect(roster, 'and the section lists it, rather than calling it near and naming it nowhere').toBeDefined();
  expect(roster?.matchedRankers).toEqual(['dense']);
});

test('versions whose headings do not line up are refused, naming the first difference', async () => {
  const refusal = coverageOf(BILINGUAL_INDEX, [
    { language: 'en', text: '# Approval\n\nThe approval.\n\n## Budget\n\nThe budget.' },
    { language: 'nl', text: '# Goedkeuring\n\nDe goedkeuring.\n\n# Begroting\n\nDe begroting.' },
  ], { hybrid: false });
  await expect(refusal).rejects.toThrow(CoverageRefusedError);
  await expect(refusal).rejects.toThrow('they first differ at heading 2 — en "## Budget" (level 2), nl "# Begroting" (level 1)');
});

test('two versions in one language are refused, and a version over the ceiling is named', async () => {
  const twiceDutch = coverageOf(BILINGUAL_INDEX, [{ language: 'nl', text: DUTCH_DRAFT }, { language: 'nl', text: DUTCH_DRAFT }], { hybrid: false });
  await expect(twiceDutch).rejects.toThrow(CoverageRefusedError);
  await expect(twiceDutch).rejects.toThrow('both nl');

  const tooLongDutch: CoverageDraftVersion = { language: 'nl', text: 'begroting '.repeat(400) };
  const tooLong = coverageOf(BILINGUAL_INDEX, [{ language: 'en', text: ENGLISH_DRAFT }, tooLongDutch], { hybrid: false, maxCharacters: 1_000 });
  await expect(tooLong).rejects.toThrow('The nl version of this draft is 4000 characters');
});
