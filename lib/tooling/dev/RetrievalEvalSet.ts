/**
 * The retrieval evaluation set: the hand-written questions (versioned, each with its paraphrases and
 * the language of the question and of every relevant document, since results are sliced into
 * language cells) and the judgment pool that accretes beside them. Every pair an arm retrieves that
 * nobody has judged is pooled for a person to rule on. Imports nothing, so a spec needs no corpus.
 */

/** The version this module writes and is willing to read, in both files. A different one is refused. */
export const RETRIEVAL_EVAL_SCHEMA_VERSION = 1;

/** Closed, so a typo cannot create a language cell nobody looks at. */
export type QuestionLanguage = 'nl' | 'en';

const QUESTION_LANGUAGES: readonly QuestionLanguage[] = ['nl', 'en'];

export interface RelevantDocument {
  /** Corpus-relative path, exactly as a hit reports it. */
  doc:      string;
  language: QuestionLanguage;
}

export interface EvaluationQuestion {
  /** Stable: the judgments file keys on it, so renaming an id orphans its judgments. */
  id:       string;
  query:    string;
  language: QuestionLanguage;
  /** The paraphrases the `bm25also` arm asks; `bm25` asks the query alone. */
  also:     string[];
  relevant: RelevantDocument[];
  notes?:   string;
}

export interface QuestionSet {
  schemaVersion: number;
  questions:     EvaluationQuestion[];
}

export type Judgment = 0 | 1;

/** Question id → document path → verdict. Absent means unjudged, never zero. */
export interface JudgmentSet {
  schemaVersion: number;
  judgments:     Record<string, Record<string, Judgment>>;
}

export interface ArmCandidateLists {
  arm:                    string;
  documentsPerQuestionId: Record<string, string[]>;
}

export interface UnjudgedCandidate {
  questionId: string;
  doc:        string;
  /** Every arm that retrieved it. */
  arms:       string[];
}

export class RetrievalEvalSetError extends Error {
  override readonly name = 'RetrievalEvalSetError';
}

/** A complaint naming the file, the place inside it, and what was found there. */
function complain(describedAs: string, at: string, complaint: string): RetrievalEvalSetError {
  return new RetrievalEvalSetError(`${describedAs}: ${at} ${complaint}`);
}

function parseTopLevelObject(fileText: string, describedAs: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileText);
  } catch (error) {
    throw new RetrievalEvalSetError(`${describedAs} is not readable JSON: ${(error as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw complain(describedAs, 'the file', 'must hold a JSON object at the top level');
  }
  return parsed as Record<string, unknown>;
}

function requireSupportedSchemaVersion(container: Record<string, unknown>, describedAs: string): number {
  const statedVersion = container['schemaVersion'];
  if (statedVersion !== RETRIEVAL_EVAL_SCHEMA_VERSION) {
    throw complain(describedAs, 'schemaVersion', `must be ${RETRIEVAL_EVAL_SCHEMA_VERSION}; got ${JSON.stringify(statedVersion)}`);
  }
  return RETRIEVAL_EVAL_SCHEMA_VERSION;
}

function requireNonEmptyString(value: unknown, describedAs: string, at: string): string {
  if (typeof value !== 'string' || !value.trim()) throw complain(describedAs, at, `must be a non-empty string; got ${JSON.stringify(value)}`);
  return value;
}

function requireQuestionLanguage(value: unknown, describedAs: string, at: string): QuestionLanguage {
  if (typeof value !== 'string' || !QUESTION_LANGUAGES.includes(value as QuestionLanguage)) {
    throw complain(describedAs, at, `must be one of ${QUESTION_LANGUAGES.map((language) => JSON.stringify(language)).join(', ')}; got ${JSON.stringify(value)}`);
  }
  return value as QuestionLanguage;
}

function parseRelevantDocument(value: unknown, describedAs: string, at: string): RelevantDocument {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw complain(describedAs, at, 'must be an object with a doc and a language');
  const stated = value as Record<string, unknown>;
  return {
    doc:      requireNonEmptyString(stated['doc'], describedAs, `${at}.doc`),
    language: requireQuestionLanguage(stated['language'], describedAs, `${at}.language`),
  };
}

function parseQuestion(value: unknown, describedAs: string, at: string): EvaluationQuestion {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw complain(describedAs, at, 'must be an object');
  const stated = value as Record<string, unknown>;
  const { also, relevant, notes } = stated;
  if (!Array.isArray(also)) throw complain(describedAs, `${at}.also`, 'must be an array of paraphrases (write [] when there are none)');
  if (!Array.isArray(relevant)) throw complain(describedAs, `${at}.relevant`, 'must be an array of { doc, language } entries');
  if (notes !== undefined && typeof notes !== 'string') throw complain(describedAs, `${at}.notes`, `must be a string when it is stated; got ${JSON.stringify(notes)}`);
  return {
    id:       requireNonEmptyString(stated['id'], describedAs, `${at}.id`),
    query:    requireNonEmptyString(stated['query'], describedAs, `${at}.query`),
    language: requireQuestionLanguage(stated['language'], describedAs, `${at}.language`),
    also:     also.map((paraphrase, index) => requireNonEmptyString(paraphrase, describedAs, `${at}.also[${index}]`)),
    relevant: relevant.map((document, index) => parseRelevantDocument(document, describedAs, `${at}.relevant[${index}]`)),
    ...(notes === undefined ? {} : { notes }),
  };
}

/** The question file, validated. Ids must be unique because the judgments key on them. */
export function parseQuestionSet(fileText: string, describedAs: string): QuestionSet {
  const container = parseTopLevelObject(fileText, describedAs);
  const schemaVersion = requireSupportedSchemaVersion(container, describedAs);
  const statedQuestions = container['questions'];
  if (!Array.isArray(statedQuestions)) throw complain(describedAs, 'questions', 'must be an array');
  if (statedQuestions.length === 0) throw complain(describedAs, 'questions', 'must hold at least one question');
  const questions = statedQuestions.map((question, index) => parseQuestion(question, describedAs, `questions[${index}]`));
  const seenIds = new Set<string>();
  for (const question of questions) {
    if (seenIds.has(question.id)) {
      throw complain(describedAs, `questions[].id ${JSON.stringify(question.id)}`, 'is used by two questions; ids key the judgments and must be unique');
    }
    seenIds.add(question.id);
  }
  return { schemaVersion, questions };
}

/** The judgment file, validated. An empty `judgments` object is the starting state, not an error. */
export function parseJudgmentSet(fileText: string, describedAs: string): JudgmentSet {
  const container = parseTopLevelObject(fileText, describedAs);
  const schemaVersion = requireSupportedSchemaVersion(container, describedAs);
  const statedJudgments = container['judgments'];
  if (typeof statedJudgments !== 'object' || statedJudgments === null || Array.isArray(statedJudgments)) {
    throw complain(describedAs, 'judgments', 'must be an object of question id → { document: 0 | 1 }');
  }
  const judgments: Record<string, Record<string, Judgment>> = {};
  for (const [questionId, perDocument] of Object.entries(statedJudgments as Record<string, unknown>)) {
    if (typeof perDocument !== 'object' || perDocument === null || Array.isArray(perDocument)) {
      throw complain(describedAs, `judgments[${JSON.stringify(questionId)}]`, 'must be an object of document → 0 | 1');
    }
    const verdicts: Record<string, Judgment> = {};
    for (const [doc, verdict] of Object.entries(perDocument as Record<string, unknown>)) {
      if (verdict !== 0 && verdict !== 1) {
        throw complain(describedAs, `judgments[${JSON.stringify(questionId)}][${JSON.stringify(doc)}]`, `must be 0 or 1; got ${JSON.stringify(verdict)}`);
      }
      verdicts[doc] = verdict;
    }
    judgments[questionId] = verdicts;
  }
  return { schemaVersion, judgments };
}

export async function loadQuestionSet(filePath: string): Promise<QuestionSet> {
  return parseQuestionSet(await readTextFile(filePath), filePath);
}

/** An absent file is an empty pool, not a failure. */
export async function loadJudgmentSet(filePath: string): Promise<JudgmentSet> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) return emptyJudgmentSet();
  return parseJudgmentSet(await file.text(), filePath);
}

export function emptyJudgmentSet(): JudgmentSet {
  return { schemaVersion: RETRIEVAL_EVAL_SCHEMA_VERSION, judgments: {} };
}

async function readTextFile(filePath: string): Promise<string> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) throw new RetrievalEvalSetError(`${filePath}: no such file`);
  return file.text();
}

/**
 * `1` relevant, `0` not, `null` unjudged. The question's own `relevant` list counts as 1 and wins over
 * the judgment file.
 */
export function judgedRelevanceOf(question: EvaluationQuestion, judgments: JudgmentSet, doc: string): Judgment | null {
  if (question.relevant.some((relevantDocument) => relevantDocument.doc === doc)) return 1;
  return judgments.judgments[question.id]?.[doc] ?? null;
}

export function knownRelevantDocumentsOf(question: EvaluationQuestion, judgments: JudgmentSet): Set<string> {
  const relevant = new Set(question.relevant.map((relevantDocument) => relevantDocument.doc));
  for (const [doc, verdict] of Object.entries(judgments.judgments[question.id] ?? {})) if (verdict === 1) relevant.add(doc);
  return relevant;
}

/**
 * Every `(question, document)` an arm retrieved that carries no judgment yet. The lists are already
 * cut to the pooling depth; an unknown question id is skipped. Sorted so the pool file diffs cleanly.
 */
export function poolUnjudged(
  questions: readonly EvaluationQuestion[],
  judgments: JudgmentSet,
  candidatesPerArm: readonly ArmCandidateLists[],
): UnjudgedCandidate[] {
  const questionsById = new Map(questions.map((question) => [question.id, question]));
  const armsPerPair = new Map<string, { questionId: string, doc: string, arms: string[] }>();
  for (const armCandidates of candidatesPerArm) {
    for (const [questionId, documents] of Object.entries(armCandidates.documentsPerQuestionId)) {
      const question = questionsById.get(questionId);
      if (!question) continue;
      for (const doc of documents) {
        if (judgedRelevanceOf(question, judgments, doc) !== null) continue;
        // JSON, not a joined string: a separator character may occur in a document path.
        const pairKey = JSON.stringify([questionId, doc]);
        const pooled = armsPerPair.get(pairKey);
        if (pooled) {
          if (!pooled.arms.includes(armCandidates.arm)) pooled.arms.push(armCandidates.arm);
        } else {
          armsPerPair.set(pairKey, { questionId, doc, arms: [armCandidates.arm] });
        }
      }
    }
  }
  return [...armsPerPair.values()].sort(
    (left, right) => (left.questionId < right.questionId ? -1 : left.questionId > right.questionId ? 1 : left.doc < right.doc ? -1 : left.doc > right.doc ? 1 : 0),
  );
}
