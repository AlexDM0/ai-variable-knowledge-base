/**
 * The retrieval evaluation harness: asks a hand-written question set through several arms and
 * reports what each found. Dev-only; nothing that ships may import it.
 *
 * ```
 * VKB_WORK_ROOT=<corpus> bun run lib/tooling/dev/RetrievalEval.ts \
 *   --questions <file> --judgments <file> --arms bm25,bm25also[,dense,rrf] \
 *   [--model <id>] [--depth 20] [--k 60] [--out <report.md>] [--pool-out <file>]
 * ```
 *
 * Metrics are per document, not per chunk. The baseline is `bm25also`, the tool as the skill uses it.
 * Every aggregate is printed pessimistic/optimistic (unjudged read as not relevant / relevant), and
 * arms are compared on the pessimistic column only. The dense ranker here is a float32 in-memory
 * reference, not the shipped int8 store.
 */
import { join, relative } from 'path';

import {
  EMBEDDING_MODEL_IDS,
  EmbeddingError,
  documentAffixesOf,
  embedQueries,
  embedderFor,
  embeddingModelById,
  readRunningServer,
  withEmbeddingServer,
  type Embedder,
  type EmbeddingModel,
  type EmbeddingServerOptions
} from '../../content/Embedding';
import { anchorUniverseKeyOf, anchorUniverseOfExtraction, type AnchorUniverse } from '../../content/extraction/Anchors';
import { chunkExtraction }                                                      from '../../content/extraction/Text';
import { isDocumentAllowed, loadSourceLabels }                                  from '../../corpus/SourceLabels';
import { cardRestsOnlyOnIgnoredDocuments }                                      from '../../corpus/label/LabelEnforcement';
import { walkCards }                                                            from '../../knowledge/card/CardFiles';
import { loadCard }                                                             from '../../knowledge/card/CardIo';
import { searchableTextOf }                                                     from '../../knowledge/card/CardRender';
import {
  buildIndex,
  loadIndex,
  search,
  searchMany,
  type Bm25Index
} from '../../knowledge/search/Bm25';
import { readExpansionTableIfCurrent }                     from '../../knowledge/search/ExpansionTableFile';
import type { ExpansionTable }                             from '../../knowledge/search/util/QueryExpansionUtil';
import { RankFusionUtil, type FusedItem }                  from '../../knowledge/search/util/RankFusionUtil';
import { EXTRACTION_TEXT_BASENAME, walkExtractionFolders } from '../../platform/ExtractionLayout';
import { KB, SUMMARIES, requireConfig }                    from '../../platform/Paths';
import { toPosixPath }                                     from '../../platform/Platform';
import {
  emptyJudgmentSet,
  knownRelevantDocumentsOf,
  loadJudgmentSet,
  loadQuestionSet,
  poolUnjudged,
  type ArmCandidateLists,
  type EvaluationQuestion,
  type JudgmentSet,
  type QuestionLanguage,
  type UnjudgedCandidate
} from './RetrievalEvalSet';

/**
 *  - `bm25` — one phrasing, expansion and fallbacks on.
 *  - `bm25also` — the agent's phrasings fused by rank.
 *  - `dense` — the dense ranker alone on the raw query (no expansion).
 *  - `rrf` — the `bm25also` rankings and the dense ranking fused by reciprocal rank.
 */
export const ARM_NAMES = ['bm25', 'bm25also', 'dense', 'rrf'] as const;

export type ArmName = (typeof ARM_NAMES)[number];

export const BASELINE_ARM: ArmName = 'bm25also';

const ARMS_NEEDING_A_DENSE_RANKER: readonly ArmName[] = ['dense', 'rrf'];

/** Recall@20 is the gate metric. */
export const DEFAULT_RETRIEVAL_DEPTH = 20;

export const RANK_QUALITY_DEPTH = 10;

/** `capChunksPerDocument` admits three chunks per document, so a chunk list must be 3× the document depth. */
const CHUNKS_PER_DOCUMENT_CAP = 3;

/** One chunk a dense ranker returns, keyed exactly as the BM25 index keys its own chunks. */
export interface DenseCandidate {
  doc:     string;
  anchor:  string;
  ordinal: number;
}

/** A dense ranking of the corpus for one query, best first, at most `depth` candidates. */
export type DenseRanker = (query: string, depth: number) => Promise<DenseCandidate[]>;

export interface DenseRankerRequest {
  model: string | null;
}

export type DenseRankerFactory = (request: DenseRankerRequest) => Promise<DenseRanker>;

/** Refuses: a silently empty dense ranking would read as a dense arm that scored zero. */
export const denseRankerNotAvailable: DenseRankerFactory = (request) => Promise.reject(new EmbeddingError(
  `the dense arms need an embedding model and none was named${request.model ? ` (the run asked for "${request.model}")` : ''}: `
  + `pass --model <${EMBEDDING_MODEL_IDS.join('|')}>, run --arms bm25,bm25also, or hand a factory in from a caller that has one.`,
));

export interface RankableChunk {
  doc:     string;
  anchor:  string;
  ordinal: number;
  text:    string;
}

/** `doc#anchor#ordinal`, the key `searchMany` fuses on. */
export function chunkKeyOf(chunk: DenseCandidate): string {
  return `${chunk.doc}#${chunk.anchor}#${chunk.ordinal}`;
}

/**
 * The corpus's chunks composed exactly as `buildIndex` composes them — same walk, label filters,
 * anchors and ordinals — so the dense arm ranks the same population. Re-reads the corpus because
 * `bm25.json` stores no chunk text.
 */
export async function corpusChunksForDenseRanking(): Promise<RankableChunk[]> {
  const sourceLabels = await loadSourceLabels();
  const composed: { doc: string, anchor: string, text: string }[] = [];
  // `searchableTextOf` strips only citations the document's units resolve, so record each document's
  // anchor universe for its card, keyed as `buildIndex` keys it.
  const anchorUniversePerDocument = new Map<string, AnchorUniverse>();
  const documentWithNoExtraction: AnchorUniverse = { numberedUnit: null, highestNumber: 0, sheetNames: [] };

  for (const { relativeDocumentPath, folder } of walkExtractionFolders()) {
    const documentPath = relativeDocumentPath.normalize('NFC');
    if (!isDocumentAllowed(sourceLabels, documentPath)) continue;
    const extractionFile = Bun.file(join(folder, EXTRACTION_TEXT_BASENAME));
    // A failed extraction leaves a sidecar and no text.
    if (!(await extractionFile.exists())) continue;
    const text = await extractionFile.text();
    anchorUniversePerDocument.set(anchorUniverseKeyOf(documentPath), anchorUniverseOfExtraction(text));
    for (const chunk of chunkExtraction(documentPath, text)) composed.push({ doc: chunk.doc, anchor: chunk.anchor, text: chunk.text });
  }

  for await (const file of walkCards(SUMMARIES)) {
    let card;
    try {
      card = await loadCard(file);
    } catch {
      continue;
    }
    if (cardRestsOnlyOnIgnoredDocuments(card, sourceLabels)) continue;
    const cardSources = card.sources.map((source) => source.normalize('NFC')).filter((source) => isDocumentAllowed(sourceLabels, source));
    const primarySource = cardSources[0] ?? toPosixPath(relative(KB, file));
    composed.push({
      doc:    primarySource,
      anchor: 'card',
      text:   searchableTextOf(card, anchorUniversePerDocument.get(anchorUniverseKeyOf(primarySource)) ?? documentWithNoExtraction),
    });
  }

  const chunksWrittenPerAnchor = new Map<string, number>();
  return composed.map((chunk) => {
    const anchorKey = `${chunk.doc}#${chunk.anchor}`;
    const ordinal = chunksWrittenPerAnchor.get(anchorKey) ?? 0;
    chunksWrittenPerAnchor.set(anchorKey, ordinal + 1);
    return {
      doc: chunk.doc, anchor: chunk.anchor, ordinal, text: chunk.text
    };
  });
}

export interface InMemoryDenseRankerOptions {
  /** The vectors for `chunks`, in order, when already embedded; otherwise embedded on the first query. */
  chunkVectors?:             readonly Float32Array[];
  /** Whose document/query affixes wrap each side; `null` embeds the raw text (a test fake). */
  model?:                    EmbeddingModel | null;
  onQueryEmbedMilliseconds?: (milliseconds: number) => void;
}

/**
 * Reference dense ranker: embeds every chunk once and brute-forces cosine per query. Ties break on
 * the chunk key so two runs compare.
 */
export function createInMemoryDenseRanker(
  embed: Embedder,
  chunks: readonly RankableChunk[],
  options: InMemoryDenseRankerOptions = {},
): DenseRanker {
  const model = options.model ?? null;
  let embeddedChunks: Promise<Float32Array[]> | null = null;
  const embedChunksOnce = (): Promise<Float32Array[]> => {
    embeddedChunks ??= (options.chunkVectors
      ? Promise.resolve([...options.chunkVectors])
      : embed(chunks.map((chunk) => chunk.text), model ? documentAffixesOf(model) : undefined)
    ).then((vectors) => {
      if (vectors.length !== chunks.length) {
        throw new Error(`the embedder returned ${vectors.length} vectors for ${chunks.length} chunks`);
      }
      return vectors.map(normalizedVector);
    });
    return embeddedChunks;
  };

  return async (query: string, depth: number): Promise<DenseCandidate[]> => {
    const chunkVectors = await embedChunksOnce();
    const queryEmbedStartedAt = performance.now();
    const [queryVector] = model ? await embedQueries(embed, model, [query]) : await embed([query]);
    options.onQueryEmbedMilliseconds?.(performance.now() - queryEmbedStartedAt);
    if (!queryVector) throw new Error('the embedder returned no vector for the query');
    const normalizedQuery = normalizedVector(queryVector);
    const scored = chunks.map((chunk, chunkIndex) => ({ chunk, similarity: dotProduct(normalizedQuery, chunkVectors[chunkIndex]!) }));
    scored.sort((left, right) => right.similarity - left.similarity || (chunkKeyOf(left.chunk) < chunkKeyOf(right.chunk) ? -1 : 1));
    return scored.slice(0, Math.max(0, depth)).map(({ chunk }) => ({ doc: chunk.doc, anchor: chunk.anchor, ordinal: chunk.ordinal }));
  };
}

/** A zero vector stays zero rather than becoming `NaN`. */
function normalizedVector(vector: Float32Array): Float32Array {
  let sumOfSquares = 0;
  for (const component of vector) sumOfSquares += component * component;
  const length = Math.sqrt(sumOfSquares);
  if (length === 0) return vector;
  const normalized = new Float32Array(vector.length);
  for (let position = 0; position < vector.length; position += 1) normalized[position] = vector[position]! / length;
  return normalized;
}

function dotProduct(left: Float32Array, right: Float32Array): number {
  if (left.length !== right.length) throw new Error(`cannot compare a ${left.length}-dimensional vector with a ${right.length}-dimensional one`);
  let total = 0;
  for (let position = 0; position < left.length; position += 1) total += left[position]! * right[position]!;
  return total;
}

/** Where the `Embedder` for a dense run came from; the timings mean different things per kind. */
export type DenseEmbeddingSessionKind = 'running-server' | 'server-started-for-this-run' | 'injected-embedder';

const DENSE_SESSION_DESCRIPTIONS: Record<DenseEmbeddingSessionKind, string> = {
  'running-server':              'a `vkb open` that was already running',
  'server-started-for-this-run': 'one `llama-server` child, started for this run',
  'injected-embedder':           'an injected embedder (a test fake, not a model)',
};

/** The dense side's wall clock, filled during the run and read when the report renders. */
export interface DenseRankerTiming {
  model:                    string;
  session:                  DenseEmbeddingSessionKind;
  /** Zero when no server was started. */
  sessionStartMilliseconds: number;
  chunkCount:               number;
  corpusEmbedMilliseconds:  number;
  queryCount:               number;
  queryEmbedMilliseconds:   number;
  /** `null` on a path that cannot count them (a reused server, a fake). */
  truncatedTextCount:       number | null;
}

export interface DenseRankerSessionOptions {
  /** An `Embedder` in place of a model server, for tests; the model's affixes are still applied. */
  embedder?:               Embedder;
  embeddingServerOptions?: EmbeddingServerOptions;
}

/**
 * Open one embedding session for the whole evaluation and close it however `run` ends. Opening one
 * per ranker would pay a model load per question; a running `vkb open` is reused.
 */
export async function withDenseRankerFactory<Outcome>(
  modelId: string,
  run: (denseRankerFactory: DenseRankerFactory, timing: DenseRankerTiming) => Promise<Outcome>,
  options: DenseRankerSessionOptions = {},
): Promise<Outcome> {
  const model = embeddingModelById(modelId);
  if (!model) {
    throw new EmbeddingError(`unknown embedding model "${modelId}"; the models are ${EMBEDDING_MODEL_IDS.join(', ')}.`);
  }
  const timing: DenseRankerTiming = {
    model:                    model.id,
    session:                  'injected-embedder',
    sessionStartMilliseconds: 0,
    chunkCount:               0,
    corpusEmbedMilliseconds:  0,
    queryCount:               0,
    queryEmbedMilliseconds:   0,
    truncatedTextCount:       null,
  };

  const denseRankerFactoryOver = (embed: Embedder): DenseRankerFactory => async (request) => {
    if (request.model !== null && request.model !== model.id) {
      throw new EmbeddingError(`the embedding session is open for "${model.id}", but the evaluation asked for "${request.model}".`);
    }
    const chunks = await corpusChunksForDenseRanking();
    const corpusEmbedStartedAt = performance.now();
    // One call: the client batches by character count itself.
    const chunkVectors = await embed(chunks.map((chunk) => chunk.text), documentAffixesOf(model));
    timing.chunkCount = chunks.length;
    timing.corpusEmbedMilliseconds = performance.now() - corpusEmbedStartedAt;
    return createInMemoryDenseRanker(embed, chunks, {
      chunkVectors,
      model,
      onQueryEmbedMilliseconds: (milliseconds) => {
        timing.queryCount += 1;
        timing.queryEmbedMilliseconds += milliseconds;
      },
    });
  };

  if (options.embedder) return run(denseRankerFactoryOver(options.embedder), timing);

  if (await readRunningServer(model, options.embeddingServerOptions)) {
    timing.session = 'running-server';
    return run(denseRankerFactoryOver(embedderFor(model, options.embeddingServerOptions)), timing);
  }

  timing.session = 'server-started-for-this-run';
  const sessionStartedAt = performance.now();
  const { value, truncatedTextCount } = await withEmbeddingServer(
    model,
    async (embed) => {
      timing.sessionStartMilliseconds = performance.now() - sessionStartedAt;
      return run(denseRankerFactoryOver(embed), timing);
    },
    options.embeddingServerOptions,
  );
  timing.truncatedTextCount = truncatedTextCount;
  return value;
}

/**
 * Reciprocal rank fusion at a chosen k. At the shipped constant it delegates to `RankFusionUtil`, so
 * the harness cannot measure a k it would not run; the local branch serves the k sweep.
 */
export function fuseRankedListsByReciprocalRank<Item>(
  rankedLists: readonly (readonly Item[])[],
  keyOf: (item: Item) => string,
  reciprocalRankConstant: number,
): FusedItem<Item>[] {
  if (reciprocalRankConstant === RankFusionUtil.RECIPROCAL_RANK_CONSTANT) return RankFusionUtil.reciprocalRankFusion(rankedLists, keyOf);
  const fused = new Map<string, FusedItem<Item>>();
  rankedLists.forEach((rankedList, listIndex) => {
    const seenInThisList = new Set<string>();
    rankedList.forEach((item, position) => {
      const key = keyOf(item);
      if (seenInThisList.has(key)) return;
      seenInThisList.add(key);
      const contribution = 1 / (reciprocalRankConstant + position + 1);
      const existing = fused.get(key);
      if (existing) {
        existing.score += contribution;
        existing.matchedListIndexes.push(listIndex);
      } else {
        fused.set(key, { item, score: contribution, matchedListIndexes: [listIndex] });
      }
    });
  });
  return [...fused.entries()]
    .sort(([keyA, left], [keyB, right]) => right.score - left.score || (keyA < keyB ? -1 : keyA > keyB ? 1 : 0))
    .map(([, fusedItem]) => fusedItem);
}

export interface RankingMetrics {
  /** Zero when nothing is known relevant. */
  recall:                             number;
  normalizedDiscountedCumulativeGain: number;
  reciprocalRank:                     number;
  /** 1-based rank of the first relevant document anywhere, `null` when there is none. */
  bestRelevantRank:                   number | null;
}

export interface AggregateMetrics {
  questionCount:                      number;
  recall:                             number;
  normalizedDiscountedCumulativeGain: number;
  meanReciprocalRank:                 number;
}

/** Binary gains, so the ideal nDCG ranking is the relevant documents packed at the top. */
export function metricsForRanking(documents: readonly string[], relevantDocuments: ReadonlySet<string>, depth: number): RankingMetrics {
  const withinDepth = documents.slice(0, depth);
  const foundWithinDepth = withinDepth.filter((doc) => relevantDocuments.has(doc)).length;
  const firstRelevantPosition = documents.findIndex((doc) => relevantDocuments.has(doc));

  let discountedCumulativeGain = 0;
  withinDepth.slice(0, RANK_QUALITY_DEPTH).forEach((doc, position) => {
    if (relevantDocuments.has(doc)) discountedCumulativeGain += 1 / Math.log2(position + 2);
  });
  let idealDiscountedCumulativeGain = 0;
  for (let position = 0; position < Math.min(RANK_QUALITY_DEPTH, relevantDocuments.size); position += 1) {
    idealDiscountedCumulativeGain += 1 / Math.log2(position + 2);
  }

  return {
    recall:                             relevantDocuments.size === 0 ? 0 : foundWithinDepth / relevantDocuments.size,
    normalizedDiscountedCumulativeGain: idealDiscountedCumulativeGain === 0 ? 0 : discountedCumulativeGain / idealDiscountedCumulativeGain,
    reciprocalRank:                     firstRelevantPosition >= 0 && firstRelevantPosition < RANK_QUALITY_DEPTH ? 1 / (firstRelevantPosition + 1) : 0,
    bestRelevantRank:                   firstRelevantPosition >= 0 ? firstRelevantPosition + 1 : null,
  };
}

function meanOf(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;
}

function aggregateOf(perQuestion: readonly RankingMetrics[]): AggregateMetrics {
  return {
    questionCount:                      perQuestion.length,
    recall:                             meanOf(perQuestion.map((metrics) => metrics.recall)),
    normalizedDiscountedCumulativeGain: meanOf(perQuestion.map((metrics) => metrics.normalizedDiscountedCumulativeGain)),
    meanReciprocalRank:                 meanOf(perQuestion.map((metrics) => metrics.reciprocalRank)),
  };
}

export interface SignTestResult {
  wins:   number;
  losses: number;
  ties:   number;
  /** Two-sided exact binomial p over the non-tied questions; `1` when every question tied. */
  pValue: number;
}

/**
 * Two-sided exact sign test; ties dropped. Built by the ratio recurrence so no huge binomial
 * coefficient is formed and every intermediate value stays in [0, 1].
 */
export function pairedSignTestPValue(wins: number, losses: number): number {
  const trials = wins + losses;
  if (trials === 0) return 1;
  let probabilityOfExactly = 0.5 ** trials;
  let tail = probabilityOfExactly;
  const smallerSide = Math.min(wins, losses);
  for (let successes = 1; successes <= smallerSide; successes += 1) {
    probabilityOfExactly *= (trials - successes + 1) / successes;
    tail += probabilityOfExactly;
  }
  return Math.min(1, 2 * tail);
}

export interface ArmQuestionResult {
  questionId:  string;
  /** Cut to the evaluation depth. */
  documents:   string[];
  /** Unjudged read as not relevant; the column arms are compared on. */
  pessimistic: RankingMetrics;
  /**
   * A ceiling: only the unjudged candidates *this arm* retrieved count as relevant, so it is never
   * below `pessimistic`. Two arms' ceilings rest on different denominators and are not a comparison.
   */
  optimistic:  RankingMetrics;
}

export interface CellReport {
  queryLanguage:    QuestionLanguage;
  documentLanguage: QuestionLanguage;
  metrics:          AggregateMetrics;
}

/** Baseline answered at rank 1, this arm no better than rank 5: the veto. */
export interface RankOneRegression {
  questionId:   string;
  baselineRank: number;
  /** `null` when the ranking holds no relevant document. */
  armRank:      number | null;
}

export interface ArmReport {
  arm:                     ArmName;
  pessimistic:             AggregateMetrics;
  optimistic:              AggregateMetrics;
  cells:                   CellReport[];
  perQuestion:             ArmQuestionResult[];
  signTestAgainstBaseline: SignTestResult | null;
  rankOneRegressions:      RankOneRegression[];
}

export interface RetrievalEvaluationReport {
  depth:                  number;
  reciprocalRankConstant: number;
  baselineArm:            ArmName;
  questionCount:          number;
  model:                  string | null;
  denseTiming:            DenseRankerTiming | null;
  unjudgedCandidates:     UnjudgedCandidate[];
  arms:                   ArmReport[];
}

/** The index and the expansion table are passed in, never opened here. */
export interface RetrievalEvaluationInput {
  index:                  Bm25Index;
  expansion:              ExpansionTable | null;
  questions:              readonly EvaluationQuestion[];
  judgments:              JudgmentSet;
  arms:                   readonly ArmName[];
  depth:                  number;
  reciprocalRankConstant: number;
  model:                  string | null;
  denseRankerFactory:     DenseRankerFactory;
  denseTiming?:           DenseRankerTiming | null;
}

function phrasingsOf(question: EvaluationQuestion): string[] {
  return [...new Set([question.query, ...question.also].map((phrasing) => phrasing.trim()).filter((phrasing) => phrasing.length > 0))];
}

/** A chunk ranking reduced to its documents, best chunk first, cut to `depth`. */
export function documentRankingOf(chunks: readonly DenseCandidate[], depth: number): string[] {
  const documents: string[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    if (seen.has(chunk.doc)) continue;
    seen.add(chunk.doc);
    documents.push(chunk.doc);
    if (documents.length >= depth) break;
  }
  return documents;
}

async function chunkRankingFor(
  arm: ArmName,
  question: EvaluationQuestion,
  input: RetrievalEvaluationInput,
  denseRanker: DenseRanker | null,
): Promise<DenseCandidate[]> {
  const chunkDepth = input.depth * CHUNKS_PER_DOCUMENT_CAP;
  const phrasings = phrasingsOf(question);
  if (arm === 'bm25') {
    return search(input.index, question.query, { top: chunkDepth, expansion: input.expansion, fallbacks: true }).documents;
  }
  if (arm === 'bm25also') {
    return searchMany(input.index, phrasings, { top: chunkDepth, expansion: input.expansion }).documents;
  }
  if (!denseRanker) throw new Error(`the ${arm} arm needs a dense ranker and none was supplied`);
  if (arm === 'dense') return denseRanker(question.query, chunkDepth);
  // `rrf`: one list per phrasing plus the dense list. Fusing the phrasings first would halve the
  // dense ranker's vote.
  const lexicalRankings = phrasings.map(
    (phrasing) => search(input.index, phrasing, { top: chunkDepth, expansion: input.expansion, fallbacks: true }).documents as DenseCandidate[],
  );
  const denseRanking = await denseRanker(question.query, chunkDepth);
  return fuseRankedListsByReciprocalRank<DenseCandidate>([...lexicalRankings, denseRanking], chunkKeyOf, input.reciprocalRankConstant)
    .map((fusedItem) => fusedItem.item);
}

/**
 * Run every arm, then pool the unjudged over all of them together, then score. A per-arm pool would
 * give each arm its own denominator.
 */
export async function evaluateRetrievalArms(input: RetrievalEvaluationInput): Promise<RetrievalEvaluationReport> {
  const denseRanker = input.arms.some((arm) => ARMS_NEEDING_A_DENSE_RANKER.includes(arm))
    ? await input.denseRankerFactory({ model: input.model })
    : null;

  const documentsPerArm = new Map<ArmName, Map<string, string[]>>();
  for (const arm of input.arms) {
    const perQuestion = new Map<string, string[]>();
    for (const question of input.questions) {
      perQuestion.set(question.id, documentRankingOf(await chunkRankingFor(arm, question, input, denseRanker), input.depth));
    }
    documentsPerArm.set(arm, perQuestion);
  }

  const candidatesPerArm: ArmCandidateLists[] = input.arms.map((arm) => {
    const documentsPerQuestionId = Object.fromEntries(documentsPerArm.get(arm) ?? new Map<string, string[]>());
    return { arm, documentsPerQuestionId };
  });
  const unjudgedCandidates = poolUnjudged(input.questions, input.judgments, candidatesPerArm);
  const unjudgedPerQuestion = new Map<string, Set<string>>();
  for (const candidate of unjudgedCandidates) {
    const pooled = unjudgedPerQuestion.get(candidate.questionId) ?? new Set<string>();
    pooled.add(candidate.doc);
    unjudgedPerQuestion.set(candidate.questionId, pooled);
  }

  const armReports = input.arms.map((arm) => armReportFor(arm, documentsPerArm, unjudgedPerQuestion, input));
  return {
    depth:                  input.depth,
    reciprocalRankConstant: input.reciprocalRankConstant,
    baselineArm:            BASELINE_ARM,
    questionCount:          input.questions.length,
    model:                  input.model,
    denseTiming:            input.denseTiming ?? null,
    unjudgedCandidates,
    arms:                   armReports,
  };
}

function armReportFor(
  arm: ArmName,
  documentsPerArm: ReadonlyMap<ArmName, ReadonlyMap<string, string[]>>,
  unjudgedPerQuestion: ReadonlyMap<string, ReadonlySet<string>>,
  input: RetrievalEvaluationInput,
): ArmReport {
  const documentsFor = (armName: ArmName, questionId: string): string[] => documentsPerArm.get(armName)?.get(questionId) ?? [];

  const perQuestion: ArmQuestionResult[] = input.questions.map((question) => {
    const documents = documentsFor(arm, question.id);
    const knownRelevant = knownRelevantDocumentsOf(question, input.judgments);
    const pooledForQuestion = unjudgedPerQuestion.get(question.id) ?? new Set<string>();
    const optimisticallyRelevant = new Set([...knownRelevant, ...documents.filter((doc) => pooledForQuestion.has(doc))]);
    return {
      questionId:  question.id,
      documents,
      pessimistic: metricsForRanking(documents, knownRelevant, input.depth),
      optimistic:  metricsForRanking(documents, optimisticallyRelevant, input.depth),
    };
  });

  const cells: CellReport[] = [];
  for (const queryLanguage of ['nl', 'en'] as const) {
    for (const documentLanguage of ['nl', 'en'] as const) {
      // Only declared relevant documents carry a language, so the cells describe the hand-written set.
      const cellMetrics = input.questions
        .filter((question) => question.language === queryLanguage && question.relevant.some((document) => document.language === documentLanguage))
        .map((question) => metricsForRanking(
          documentsFor(arm, question.id),
          new Set(question.relevant.filter((document) => document.language === documentLanguage).map((document) => document.doc)),
          input.depth,
        ));
      cells.push({ queryLanguage, documentLanguage, metrics: aggregateOf(cellMetrics) });
    }
  }

  let wins = 0;
  let losses = 0;
  let ties = 0;
  const rankOneRegressions: RankOneRegression[] = [];
  if (arm !== BASELINE_ARM) {
    input.questions.forEach((question, questionIndex) => {
      const knownRelevant = knownRelevantDocumentsOf(question, input.judgments);
      const baseline = metricsForRanking(documentsFor(BASELINE_ARM, question.id), knownRelevant, input.depth);
      const measured = perQuestion[questionIndex]!.pessimistic;
      if (measured.recall > baseline.recall) wins += 1;
      else if (measured.recall < baseline.recall) losses += 1;
      else ties += 1;
      // The veto; "worse than 5" includes not retrieved at all.
      if (baseline.bestRelevantRank === 1 && (measured.bestRelevantRank === null || measured.bestRelevantRank > 5)) {
        rankOneRegressions.push({ questionId: question.id, baselineRank: 1, armRank: measured.bestRelevantRank });
      }
    });
  }

  return {
    arm,
    pessimistic:             aggregateOf(perQuestion.map((result) => result.pessimistic)),
    optimistic:              aggregateOf(perQuestion.map((result) => result.optimistic)),
    cells,
    perQuestion,
    signTestAgainstBaseline: arm === BASELINE_ARM ? null : {
      wins, losses, ties, pValue: pairedSignTestPValue(wins, losses)
    },
    rankOneRegressions,
  };
}

function formatMetric(value: number): string {
  return value.toFixed(3);
}

function formatSignedMetric(value: number): string {
  return `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(3)}`;
}

function formatWallClock(milliseconds: number): string {
  return milliseconds < 1000 ? `${Math.round(milliseconds)} ms` : `${(milliseconds / 1000).toFixed(2)} s`;
}

function denseCostLines(timing: DenseRankerTiming): string[] {
  const warmQueryMilliseconds = timing.queryCount === 0 ? 0 : timing.queryEmbedMilliseconds / timing.queryCount;
  return [
    '## Dense embedding cost',
    '',
    'Wall clock for the dense side of this run. The corpus is embedded **once per run per model**, before the first question is asked, '
    + 'and every query is embedded on the same session — so a dense run costs one cold start plus one corpus embed, not a model load per query. '
    + 'The ranking is the in-memory reference implementation\'s (float32, whole chunks), not the shipped store\'s.',
    '',
    '| what | value |',
    '| --- | --- |',
    `| model | \`${timing.model}\` |`,
    `| embedding session | ${DENSE_SESSION_DESCRIPTIONS[timing.session]} |`,
    `| cold start (spawn and model load) | ${formatWallClock(timing.sessionStartMilliseconds)} |`,
    `| corpus embed (${timing.chunkCount} chunks) | ${formatWallClock(timing.corpusEmbedMilliseconds)} |`,
    `| warm query (mean of ${timing.queryCount}) | ${formatWallClock(warmQueryMilliseconds)} |`,
    `| passages truncated to the model's context | ${timing.truncatedTextCount ?? 'not counted on this session'} |`,
    '',
  ];
}

/** The Markdown report. Deltas, the sign test and regressions read the pessimistic column. */
export function renderEvaluationReport(report: RetrievalEvaluationReport): string {
  const lines: string[] = [];
  lines.push('# Retrieval evaluation');
  lines.push('');
  lines.push(`Questions: ${report.questionCount}. Depth: ${report.depth}. Baseline arm: \`${report.baselineArm}\`.`);
  lines.push(`Rank fusion constant k: ${report.reciprocalRankConstant}.${report.model ? ` Dense model: \`${report.model}\`.` : ''}`);
  lines.push(`Unjudged candidates in the pool: **${report.unjudgedCandidates.length}**`
    + `${report.unjudgedCandidates.length ? ' — judge them (`--pool-out`) before reading the optimistic column as anything but a ceiling.' : '.'}`);
  lines.push('');

  lines.push(`## Overall (nDCG and MRR at ${RANK_QUALITY_DEPTH})`);
  lines.push('');
  lines.push('Pessimistic reads an unjudged candidate as not relevant. Optimistic reads the unjudged candidates **this arm retrieved** as relevant, '
    + 'which makes it a per-arm ceiling rather than a comparison — every delta below is on the pessimistic column.');
  lines.push('');
  lines.push(`| arm | Recall@${report.depth} pess. | Recall@${report.depth} opt. | nDCG@${RANK_QUALITY_DEPTH} pess. `
    + `| nDCG@${RANK_QUALITY_DEPTH} opt. | MRR@${RANK_QUALITY_DEPTH} pess. | MRR@${RANK_QUALITY_DEPTH} opt. |`);
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const armReport of report.arms) {
    lines.push(`| \`${armReport.arm}\` | ${formatMetric(armReport.pessimistic.recall)} | ${formatMetric(armReport.optimistic.recall)} `
      + `| ${formatMetric(armReport.pessimistic.normalizedDiscountedCumulativeGain)} | ${formatMetric(armReport.optimistic.normalizedDiscountedCumulativeGain)} `
      + `| ${formatMetric(armReport.pessimistic.meanReciprocalRank)} | ${formatMetric(armReport.optimistic.meanReciprocalRank)} |`);
  }
  lines.push('');

  if (report.denseTiming) lines.push(...denseCostLines(report.denseTiming));

  lines.push('## Language cells');
  lines.push('');
  lines.push('Declared relevant documents only — a judgment records a verdict on a path and states no language.');
  lines.push('');
  lines.push(`| arm | query → document | questions | Recall@${report.depth} | nDCG@${RANK_QUALITY_DEPTH} | MRR@${RANK_QUALITY_DEPTH} |`);
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const armReport of report.arms) {
    for (const cell of armReport.cells) {
      lines.push(`| \`${armReport.arm}\` | ${cell.queryLanguage} → ${cell.documentLanguage} | ${cell.metrics.questionCount} `
        + `| ${formatMetric(cell.metrics.recall)} | ${formatMetric(cell.metrics.normalizedDiscountedCumulativeGain)} | ${formatMetric(cell.metrics.meanReciprocalRank)} |`);
    }
  }
  lines.push('');

  lines.push(`## Against \`${report.baselineArm}\``);
  lines.push('');
  lines.push('| arm | wins | losses | ties | paired sign test p |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const armReport of report.arms) {
    const signTest = armReport.signTestAgainstBaseline;
    if (!signTest) continue;
    lines.push(`| \`${armReport.arm}\` | ${signTest.wins} | ${signTest.losses} | ${signTest.ties} | ${signTest.pValue.toFixed(4)} |`);
  }
  lines.push('');

  lines.push('### Rank-1 regressions (baseline rank 1, this arm worse than 5)');
  lines.push('');
  const regressionLines = report.arms.flatMap((armReport) => armReport.rankOneRegressions.map(
    (regression) => `- \`${armReport.arm}\`: **${regression.questionId}** — rank 1 → ${regression.armRank === null ? 'not retrieved' : `rank ${regression.armRank}`}`,
  ));
  lines.push(...(regressionLines.length ? regressionLines : ['None.']));
  lines.push('');

  lines.push('## Per question, against the baseline');
  lines.push('');
  const baselineReport = report.arms.find((armReport) => armReport.arm === report.baselineArm) ?? null;
  lines.push(`| question | arm | Recall@${report.depth} | ΔRecall | nDCG@${RANK_QUALITY_DEPTH} | ΔnDCG | RR@${RANK_QUALITY_DEPTH} | ΔRR |`);
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const armReport of report.arms) {
    armReport.perQuestion.forEach((result, questionIndex) => {
      const baseline = baselineReport?.perQuestion[questionIndex]?.pessimistic ?? null;
      const delta = (measured: number, reference: number | undefined): string => (reference === undefined ? '—' : formatSignedMetric(measured - reference));
      lines.push(`| ${result.questionId} | \`${armReport.arm}\` | ${formatMetric(result.pessimistic.recall)} | ${delta(result.pessimistic.recall, baseline?.recall)} `
        + `| ${formatMetric(result.pessimistic.normalizedDiscountedCumulativeGain)} `
        + `| ${delta(result.pessimistic.normalizedDiscountedCumulativeGain, baseline?.normalizedDiscountedCumulativeGain)} `
        + `| ${formatMetric(result.pessimistic.reciprocalRank)} | ${delta(result.pessimistic.reciprocalRank, baseline?.reciprocalRank)} |`);
    });
  }
  lines.push('');
  return lines.join('\n');
}

const USAGE = 'VKB_WORK_ROOT=<corpus> bun run lib/tooling/dev/RetrievalEval.ts --questions <file> --judgments <file> '
  + '--arms bm25,bm25also[,dense,rrf] [--model <id>] [--depth 20] [--k 60] [--out <report.md>] [--pool-out <file>]';

const OPTIONS_TAKING_A_VALUE = new Set(['questions', 'judgments', 'arms', 'model', 'depth', 'k', 'out', 'pool-out']);

/** `--name value` pairs; anything else is refused. */
export function parseEvaluationArguments(argumentList: readonly string[]): Map<string, string> {
  const values = new Map<string, string>();
  for (let position = 0; position < argumentList.length; position += 1) {
    const argument = argumentList[position]!;
    if (!argument.startsWith('--')) throw new Error(`unexpected argument "${argument}".\nUsage: ${USAGE}`);
    const name = argument.slice(2);
    if (!OPTIONS_TAKING_A_VALUE.has(name)) throw new Error(`unknown option "--${name}".\nUsage: ${USAGE}`);
    const value = argumentList[position + 1];
    if (value === undefined) throw new Error(`--${name} takes a value.\nUsage: ${USAGE}`);
    values.set(name, value);
    position += 1;
  }
  return values;
}

export function parseArmNames(stated: string): ArmName[] {
  const requested = stated.split(',').map((name) => name.trim()).filter((name) => name.length > 0);
  for (const name of requested) {
    if (!(ARM_NAMES as readonly string[]).includes(name)) throw new Error(`unknown arm "${name}"; the arms are ${ARM_NAMES.join(', ')}.`);
  }
  // Deltas are measured against the baseline, so it is always in the run.
  const arms = requested as ArmName[];
  return arms.includes(BASELINE_ARM) ? arms : [BASELINE_ARM, ...arms];
}

function requireWholeCount(stated: string | undefined, optionName: string, fallback: number): number {
  if (stated === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(stated)) throw new Error(`--${optionName} takes a whole number of 1 or more; got "${stated}".`);
  return Number(stated);
}

/** Rebuilt when there is none, as `vkb search` does. */
async function openIndex(): Promise<Bm25Index> {
  const index = await loadIndex();
  if (index) return index;
  console.error('No index found — building first…');
  return buildIndex();
}

async function main(): Promise<void> {
  requireConfig();
  const options = parseEvaluationArguments(Bun.argv.slice(2));
  const questionsFile = options.get('questions');
  if (!questionsFile) throw new Error(`--questions names the question file.\nUsage: ${USAGE}`);
  const questionSet = await loadQuestionSet(questionsFile);
  const judgmentsFile = options.get('judgments');
  const judgments = judgmentsFile ? await loadJudgmentSet(judgmentsFile) : emptyJudgmentSet();
  const arms = parseArmNames(options.get('arms') ?? BASELINE_ARM);
  const model = options.get('model') ?? null;

  const index = await openIndex();
  const evaluationInput = {
    index,
    expansion:              await readExpansionTableIfCurrent(index),
    questions:              questionSet.questions,
    judgments,
    arms,
    depth:                  requireWholeCount(options.get('depth'), 'depth', DEFAULT_RETRIEVAL_DEPTH),
    reciprocalRankConstant: requireWholeCount(options.get('k'), 'k', RankFusionUtil.RECIPROCAL_RANK_CONSTANT),
    model,
  };
  const needsADenseRanker = arms.some((arm) => ARMS_NEEDING_A_DENSE_RANKER.includes(arm));
  const report = needsADenseRanker && model !== null
    ? await withDenseRankerFactory(model, (denseRankerFactory, denseTiming) => evaluateRetrievalArms({ ...evaluationInput, denseRankerFactory, denseTiming }))
    : await evaluateRetrievalArms({ ...evaluationInput, denseRankerFactory: denseRankerNotAvailable });

  const markdown = renderEvaluationReport(report);
  const reportFile = options.get('out');
  if (reportFile) {
    await Bun.write(reportFile, `${markdown}\n`);
    console.error(`Report written to ${reportFile}`);
  } else {
    console.log(markdown);
  }

  const poolFile = options.get('pool-out');
  if (poolFile) {
    await Bun.write(poolFile, `${JSON.stringify({ schemaVersion: 1, candidates: report.unjudgedCandidates }, null, 2)}\n`);
    console.error(`${report.unjudgedCandidates.length} unjudged candidates written to ${poolFile}`);
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
