/**
 * The retrieval evaluation harness, on numbers a person can check by hand. The arms run against a
 * real corpus in a spawned process (`lib/platform/Paths.ts` resolves the working directory at module
 * load); the arithmetic runs in process. In the five-document fixture every query term occurs in
 * exactly one document, and no path shares a token with a query.
 */
import { expect, test } from 'bun:test';

import { EMBEDDING_MODEL_IDS }                from '../../content/Embedding';
import { RankFusionUtil }                     from '../../knowledge/search/util/RankFusionUtil';
import { cardStating, runScratchCorpusProbe } from './CompileScratchCorpus';
import { libraryModulePath }                  from './LibraryModule';
import {
  documentRankingOf,
  fuseRankedListsByReciprocalRank,
  metricsForRanking,
  pairedSignTestPValue,
  parseArmNames,
  withDenseRankerFactory,
  type DenseCandidate
} from './RetrievalEval';
import {
  parseQuestionSet,
  poolUnjudged,
  RetrievalEvalSetError,
  type ArmCandidateLists,
  type EvaluationQuestion,
  type JudgmentSet
} from './RetrievalEvalSet';

const DUTCH_DECK = 'Alpha/Deck.pptx';
const ENGLISH_NOTE = 'Alpha/Note.docx';
const DUTCH_POLICY = 'Beta/Deck.pptx';
const ENGLISH_POLICY = 'Beta/Note.pdf';
const UNRELATED_NOTE = 'Gamma/Note.docx';

/** Nothing says `klant` or `reis` alone, so the compound-split fallback cannot widen a query. */
const EXTRACTIONS: Record<string, string> = {
  [DUTCH_DECK]:     'De klantreis begint bij het eerste contactmoment.\n\nDe klantreis eindigt bij de nazorg.\n',
  [ENGLISH_NOTE]:   'The customer journey begins at the first point of contact and ends with aftercare.\n',
  [DUTCH_POLICY]:   'Het mandaat voor uitgaven ligt bij de directie.\n',
  [ENGLISH_POLICY]: 'Approval for spend above the threshold rests with the board.\n',
  [UNRELATED_NOTE]: 'The weather forecast for the coming week is unsettled.\n',
};

const QUESTIONS: EvaluationQuestion[] = [
  {
    id:       'q-journey',
    query:    'klantreis',
    language: 'nl',
    also:     ['customer journey'],
    relevant: [{ doc: DUTCH_DECK, language: 'nl' }, { doc: ENGLISH_NOTE, language: 'en' }],
  },
  {
    id:       'q-mandate',
    query:    'mandaat',
    language: 'nl',
    also:     ['spend approval'],
    relevant: [{ doc: DUTCH_POLICY, language: 'nl' }, { doc: ENGLISH_POLICY, language: 'en' }],
  },
  {
    // An English question whose answer is a Dutch word.
    id:       'q-aftercare',
    query:    'aftercare',
    language: 'en',
    also:     ['nazorg'],
    relevant: [{ doc: DUTCH_DECK, language: 'nl' }],
  },
  {
    // No arm can answer this lexically, so the sign test has a tie to drop.
    id:       'q-missing',
    query:    'zeppelin regulations',
    language: 'en',
    also:     [],
    relevant: [{ doc: UNRELATED_NOTE, language: 'en' }],
  },
];

const JUDGMENTS: JudgmentSet = { schemaVersion: 1, judgments: { 'q-journey': { [UNRELATED_NOTE]: 0 } } };

/** Read from the model table; the embedder is injected, but the id is resolved and its affixes applied. */
const A_REAL_MODEL_ID = EMBEDDING_MODEL_IDS[0]!;

interface ProbeResult {
  markdown: string;
  arms: {
    arm:         string;
    pessimistic: { recall: number, normalizedDiscountedCumulativeGain: number, meanReciprocalRank: number };
    optimistic:  { recall: number, normalizedDiscountedCumulativeGain: number, meanReciprocalRank: number };
    perQuestion: { id: string, documents: string[], pessimisticRecall: number, optimisticRecall: number }[];
    signTest:    { wins: number, losses: number, ties: number, pValue: number } | null;
    regressions: { questionId: string, baselineRank: number, armRank: number | null }[];
  }[];
  pool: { questionId: string, doc: string, arms: string[] }[];
}

/**
 * A deterministic bag-of-words stand-in for an embedding model: one dimension per distinct word. A
 * one-word query scores exactly the chunks using it; ties break on the chunk key.
 */
const FAKE_EMBEDDER_SOURCE = [
  'const DIMENSIONS = 256;',
  'const wordIndexes = new Map();',
  'const vectorFor = (text) => {',
  '  const vector = new Float32Array(DIMENSIONS);',
  '  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {',
  '    if (!wordIndexes.has(word)) wordIndexes.set(word, wordIndexes.size);',
  '    vector[wordIndexes.get(word) % DIMENSIONS] = 1;',
  '  }',
  '  return vector;',
  '};',
  'const fakeEmbedder = async (texts) => texts.map(vectorFor);',
].join('\n');

const PROBE_SOURCE = [
  `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  'import {',
  '  evaluateRetrievalArms, renderEvaluationReport, withDenseRankerFactory,',
  `} from ${JSON.stringify(libraryModulePath('tooling/dev/RetrievalEval.ts'))};`,
  FAKE_EMBEDDER_SOURCE,
  `const questions = ${JSON.stringify(QUESTIONS)};`,
  `const judgments = ${JSON.stringify(JUDGMENTS)};`,
  `const model = ${JSON.stringify(A_REAL_MODEL_ID)};`,
  'const index = await buildIndex();',
  // The dense path a command line takes, minus the model server.
  'const report = await withDenseRankerFactory(model, (denseRankerFactory, denseTiming) => evaluateRetrievalArms({',
  '  index, expansion: null, questions, judgments,',
  '  arms: [\'bm25\', \'bm25also\', \'dense\', \'rrf\'], depth: 20, reciprocalRankConstant: 60,',
  '  model, denseRankerFactory, denseTiming,',
  '}), { embedder: fakeEmbedder });',
  'console.log(JSON.stringify({',
  '  markdown: renderEvaluationReport(report),',
  '  arms: report.arms.map((armReport) => ({',
  '    arm: armReport.arm, pessimistic: armReport.pessimistic, optimistic: armReport.optimistic,',
  '    perQuestion: armReport.perQuestion.map((result) => ({',
  '      id: result.questionId, documents: result.documents,',
  '      pessimisticRecall: result.pessimistic.recall, optimisticRecall: result.optimistic.recall,',
  '    })),',
  '    signTest: armReport.signTestAgainstBaseline, regressions: armReport.rankOneRegressions,',
  '  })),',
  '  pool: report.unjudgedCandidates,',
  '}));',
].join('\n');

/** One probe run shared by every test, so both halves of an expectation read the same corpus. */
let theArms: Promise<ProbeResult> | null = null;

async function runTheArms(): Promise<ProbeResult> {
  theArms ??= runTheArmsOnce();
  return theArms;
}

async function runTheArmsOnce(): Promise<ProbeResult> {
  return runScratchCorpusProbe<ProbeResult>(
    {
      cards: {
        'Alpha - Deck': cardStating(DUTCH_DECK),
        'Alpha - Note': cardStating(ENGLISH_NOTE),
        'Beta - Deck':  cardStating(DUTCH_POLICY),
        'Beta - Note':  cardStating(ENGLISH_POLICY),
        'Gamma - Note': cardStating(UNRELATED_NOTE),
      },
      files: Object.fromEntries(Object.entries(EXTRACTIONS).map(([doc, text]) => [`kb/_extracted/${doc}/text.txt`, text])),
    },
    PROBE_SOURCE,
  );
}

const armNamed = (result: ProbeResult, arm: string) => result.arms.find((armReport) => armReport.arm === arm)!;
const questionNamed = (result: ProbeResult, arm: string, id: string) => armNamed(result, arm).perQuestion.find((entry) => entry.id === id)!;

test('the two BM25 arms score exactly what the fixture says they should', async () => {
  const result = await runTheArms();

  // `bm25` finds one of two relevant documents on the two Dutch-term questions and none on the other two.
  expect(armNamed(result, 'bm25').pessimistic.recall).toBeCloseTo(0.25, 10);
  // One relevant document at rank 1 out of two relevant.
  expect(armNamed(result, 'bm25').pessimistic.normalizedDiscountedCumulativeGain).toBeCloseTo((1 / (1 + 1 / Math.log2(3))) * 2 / 4, 10);
  expect(armNamed(result, 'bm25').pessimistic.meanReciprocalRank).toBeCloseTo(0.5, 10);

  // The paraphrases add each second document, and `nazorg` for the English question.
  expect(armNamed(result, 'bm25also').pessimistic.recall).toBeCloseTo(0.75, 10);
  expect(armNamed(result, 'bm25also').pessimistic.normalizedDiscountedCumulativeGain).toBeCloseTo(0.75, 10);
  expect(armNamed(result, 'bm25also').pessimistic.meanReciprocalRank).toBeCloseTo(0.75, 10);

  // Two single-match lists tied at rank 1 are ordered by the chunk key.
  expect(questionNamed(result, 'bm25also', 'q-journey').documents).toEqual([DUTCH_DECK, ENGLISH_NOTE]);
});

test('every arm is scored against the baseline, with a sign test and the rank-1 veto', async () => {
  const result = await runTheArms();

  expect(armNamed(result, 'bm25also').signTest, 'the baseline is not compared with itself').toBeNull();
  expect(armNamed(result, 'bm25').signTest).toEqual({
    wins: 0, losses: 3, ties: 1, pValue: 0.25
  });

  // The veto at its worst: the arm does not retrieve a relevant document at all.
  expect(armNamed(result, 'bm25').regressions).toEqual([{ questionId: 'q-aftercare', baselineRank: 1, armRank: null }]);
  expect(armNamed(result, 'bm25also').regressions).toEqual([]);
});

test('the dense arm retrieves the planted document first, through a fake embedder', async () => {
  const result = await runTheArms();

  // `klantreis` is in one document only; everything else ties at zero behind it.
  expect(questionNamed(result, 'dense', 'q-journey').documents[0]).toBe(DUTCH_DECK);
  expect(questionNamed(result, 'rrf', 'q-journey').documents[0]).toBe(DUTCH_DECK);
});

test('a dense run is refused before it starts when the model id names nothing', async () => {
  // Refused before a corpus is walked: a typo must not read as an empty dense ranking.
  await expect(withDenseRankerFactory('bge-m4', async () => 'never run', { embedder: async () => [] }))
    .rejects.toThrow('unknown embedding model "bge-m4"');
  await expect(withDenseRankerFactory('bge-m4', async () => 'never run', { embedder: async () => [] }))
    .rejects.toThrow(A_REAL_MODEL_ID);
});

test('the report states what the dense side cost in wall clock', async () => {
  const result = await runTheArms();

  expect(result.markdown).toContain('## Dense embedding cost');
  expect(result.markdown).toContain(`| model | \`${A_REAL_MODEL_ID}\` |`);
  expect(result.markdown).toContain('| embedding session | an injected embedder (a test fake, not a model) |');
  // The wall clock is the machine's; what is pinned is that each row carries a duration.
  expect(result.markdown).toMatch(/\| cold start \(spawn and model load\) \| \d+(\.\d+)? (ms|s) \|/);
  expect(result.markdown).toMatch(/\| corpus embed \([1-9]\d* chunks\) \| \d+(\.\d+)? (ms|s) \|/);
  // Four questions each for `dense` and `rrf`, all on one session.
  expect(result.markdown).toMatch(/\| warm query \(mean of 8\) \| \d+(\.\d+)? (ms|s) \|/);
  // Nothing can count truncation on a session it did not start.
  expect(result.markdown).toContain('| passages truncated to the model\'s context | not counted on this session |');
});

test('the pool lists exactly the (question, document) pairs nobody has judged', async () => {
  const result = await runTheArms();

  // Declared relevant documents count as judged, and one verdict removes the unrelated note from `q-journey`.
  expect(result.pool.map((candidate) => `${candidate.questionId} ${candidate.doc}`)).toEqual([
    `q-aftercare ${ENGLISH_NOTE}`,
    `q-aftercare ${DUTCH_POLICY}`,
    `q-aftercare ${ENGLISH_POLICY}`,
    `q-aftercare ${UNRELATED_NOTE}`,
    `q-journey ${DUTCH_POLICY}`,
    `q-journey ${ENGLISH_POLICY}`,
    `q-mandate ${DUTCH_DECK}`,
    `q-mandate ${ENGLISH_NOTE}`,
    `q-mandate ${UNRELATED_NOTE}`,
    `q-missing ${DUTCH_DECK}`,
    `q-missing ${ENGLISH_NOTE}`,
    `q-missing ${DUTCH_POLICY}`,
    `q-missing ${ENGLISH_POLICY}`,
  ]);
  expect(result.pool.find((candidate) => candidate.questionId === 'q-aftercare' && candidate.doc === ENGLISH_NOTE)?.arms)
    .toEqual(['bm25', 'bm25also', 'dense', 'rrf']);
});

test('the optimistic reading is a ceiling and never falls below the pessimistic one', async () => {
  const result = await runTheArms();

  for (const armReport of result.arms) {
    for (const question of armReport.perQuestion) {
      expect(question.optimisticRecall, `${armReport.arm} / ${question.id}`).toBeGreaterThanOrEqual(question.pessimisticRecall);
    }
  }
  // Unjudged English note: recall 0 pessimistically, one of two optimistically.
  expect(questionNamed(result, 'bm25', 'q-aftercare').pessimisticRecall).toBe(0);
  expect(questionNamed(result, 'bm25', 'q-aftercare').optimisticRecall).toBeCloseTo(0.5, 10);
});

test('the paired sign test gives the known two-sided exact p', () => {
  // 2 × (1/2)^5.
  expect(pairedSignTestPValue(5, 0)).toBeCloseTo(0.0625, 12);
  // 2 × (C(10,0) + C(10,1) + C(10,2)) / 2^10 = 112/1024.
  expect(pairedSignTestPValue(8, 2)).toBeCloseTo(0.109375, 12);
  expect(pairedSignTestPValue(2, 8)).toBeCloseTo(0.109375, 12);
  // The doubled tail is capped at 1.
  expect(pairedSignTestPValue(2, 2)).toBe(1);
  expect(pairedSignTestPValue(0, 0)).toBe(1);
  // Where a factored binomial coefficient would lose precision.
  expect(pairedSignTestPValue(60, 40)).toBeCloseTo(0.0569, 3);
});

test('the metrics are computed at document level, at the depths the plan states', () => {
  const ranking = ['A', 'B', 'C', 'D'];

  const bothFound = metricsForRanking(ranking, new Set(['A', 'C']), 20);
  expect(bothFound.recall).toBe(1);
  expect(bothFound.reciprocalRank).toBe(1);
  expect(bothFound.bestRelevantRank).toBe(1);
  // Gains at ranks 1 and 3 over the ideal at ranks 1 and 2.
  expect(bothFound.normalizedDiscountedCumulativeGain).toBeCloseTo((1 + 1 / 2) / (1 + 1 / Math.log2(3)), 10);

  expect(metricsForRanking(ranking, new Set(['D']), 2).recall).toBe(0);
  expect(metricsForRanking(ranking, new Set(['D']), 2).bestRelevantRank, 'the rank is still reported, for the regression check').toBe(4);
  // Reciprocal rank is capped at 10 whatever the depth.
  expect(metricsForRanking([...Array.from({ length: 10 }, (_unusedSlot, position) => `X${position}`), 'A'], new Set(['A']), 20).reciprocalRank).toBe(0);
  expect(metricsForRanking(ranking, new Set<string>(), 20)).toEqual({
    recall: 0, normalizedDiscountedCumulativeGain: 0, reciprocalRank: 0, bestRelevantRank: null
  });
});

test('a chunk ranking becomes a document ranking by first appearance', () => {
  const chunkAt = (doc: string, ordinal: number): DenseCandidate => ({ doc, anchor: 'slide 1', ordinal });
  expect(documentRankingOf([chunkAt('A', 0), chunkAt('A', 1), chunkAt('B', 0), chunkAt('A', 2)], 20)).toEqual(['A', 'B']);
  expect(documentRankingOf([chunkAt('A', 0), chunkAt('B', 0), chunkAt('C', 0)], 2)).toEqual(['A', 'B']);
});

test('rank fusion puts a document two rankers found above one either found alone', () => {
  const item = (doc: string): DenseCandidate => ({ doc, anchor: '', ordinal: 0 });
  const lexical = [item('lexical-only'), item('agreed')];
  const dense = [item('dense-only'), item('agreed')];

  const fused = fuseRankedListsByReciprocalRank([lexical, dense], (candidate) => candidate.doc, RankFusionUtil.RECIPROCAL_RANK_CONSTANT);
  // Second in both lists (2 × 1/62) beats first in one (1/61).
  expect(fused.map((entry) => entry.item.doc)).toEqual(['agreed', 'dense-only', 'lexical-only']);
  expect(fused[0]!.matchedListIndexes).toEqual([0, 1]);
});

test('fusion at the shipped constant is the shipped fusion, and k is only variable away from it', () => {
  const item = (doc: string): DenseCandidate => ({ doc, anchor: '', ordinal: 0 });
  const lists = [[item('a'), item('b'), item('c')], [item('c'), item('a')], [item('b'), item('c'), item('a')]];
  const keyOf = (candidate: DenseCandidate) => candidate.doc;

  expect(fuseRankedListsByReciprocalRank(lists, keyOf, RankFusionUtil.RECIPROCAL_RANK_CONSTANT))
    .toEqual(RankFusionUtil.reciprocalRankFusion(lists, keyOf));

  const sweptScores = fuseRankedListsByReciprocalRank(lists, keyOf, 10).map((entry) => entry.score);
  expect(sweptScores[0]).toBeGreaterThan(fuseRankedListsByReciprocalRank(lists, keyOf, 60)[0]!.score);
});

test('the arms are named on the command line, and the baseline is always in the run', () => {
  expect(parseArmNames('bm25,bm25also')).toEqual(['bm25', 'bm25also']);
  expect(parseArmNames('dense')).toEqual(['bm25also', 'dense']);
  expect(() => parseArmNames('bm25,bm52')).toThrow('unknown arm "bm52"');
});

test('a question file with the wrong shape fails with a message naming the place', () => {
  const parse = (body: string) => () => parseQuestionSet(body, 'questions.json');

  expect(parse('{ nope')).toThrow(RetrievalEvalSetError);
  expect(parse('{ nope')).toThrow('questions.json is not readable JSON');
  expect(parse('{"schemaVersion":2,"questions":[]}')).toThrow('questions.json: schemaVersion must be 1; got 2');
  expect(parse('{"schemaVersion":1}')).toThrow('questions.json: questions must be an array');
  expect(parse(JSON.stringify({
    schemaVersion: 1,
    questions:     [{
      id: 'q1', query: 'x', language: 'de', also: [], relevant: []
    }],
  }))).toThrow('questions.json: questions[0].language must be one of "nl", "en"; got "de"');
  expect(parse(JSON.stringify({
    schemaVersion: 1,
    questions:     [{
      id: 'q1', query: 'x', language: 'nl', also: [], relevant: [{ doc: '', language: 'nl' }]
    }],
  }))).toThrow('questions.json: questions[0].relevant[0].doc must be a non-empty string; got ""');
  expect(parse(JSON.stringify({
    schemaVersion: 1,
    questions:     [
      {
        id: 'q1', query: 'x', language: 'nl', also: [], relevant: []
      },
      {
        id: 'q1', query: 'y', language: 'nl', also: [], relevant: []
      },
    ],
  }))).toThrow('is used by two questions');
});

test('pooling lists every unjudged pair an arm retrieved, and nothing already ruled on', () => {
  const questions: EvaluationQuestion[] = [{
    id:       'q1',
    query:    'x',
    language: 'nl',
    also:     [],
    relevant: [{ doc: 'Declared.pptx', language: 'nl' }],
  }];
  const judgments: JudgmentSet = { schemaVersion: 1, judgments: { q1: { 'Ruled out.pdf': 0, 'Ruled in.pdf': 1 } } };
  const arms: ArmCandidateLists[] = [
    { arm: 'bm25', documentsPerQuestionId: { q1: ['Declared.pptx', 'Ruled out.pdf', 'New.docx'] } },
    { arm: 'dense', documentsPerQuestionId: { q1: ['New.docx', 'Ruled in.pdf', 'Other.docx'], 'q-not-in-the-file': ['Ignored.pdf'] } },
  ];

  expect(poolUnjudged(questions, judgments, arms)).toEqual([
    { questionId: 'q1', doc: 'New.docx', arms: ['bm25', 'dense'] },
    { questionId: 'q1', doc: 'Other.docx', arms: ['dense'] },
  ]);
});
