/**
 * Every shape `vkb open` speaks: each route's request and response, the operations the server is
 * handed, and the `--json` documents those routes return unchanged.
 *
 * Environment-neutral: the page's own project compiles this file with no Bun or Node types, so it may
 * only import modules that import nothing; anything else a response mirrors is a structural twin here,
 * held to its original by `lib/ui/Contracts.spec.ts`. Every request parser refuses with a 400 and
 * refuses unknown keys.
 */
import type {
  LabelCommitPipeline,
  WireImageReadingState,
  WireLabelMode,
  WireReliabilityMode
} from '../corpus/label/LabelPayloads';
import type { CardDocument, CardStatusValue } from '../knowledge/card/CardSchema';
import type { Finding }                       from '../knowledge/lint/FindingUtil';
import type { WeightedQueryToken }            from '../knowledge/search/util/QueryExpansionUtil';

export type {
  LabelCommitPipeline,
  LabelCommitRequest,
  LabelCommitResponse,
  LabelCommitStageReport,
  LabelEnforcementSummary,
  LabelPreviewRequest,
  LabelPreviewResponse,
  LabelsChangedOnDiskRefusal,
  LabelStateResponse,
  LabelTreeNode,
  WireImageReadingState,
  WireLabelMode,
  WireReliabilityMode,
  WireSourceLabel,
  WireSourceLabels
} from '../corpus/label/LabelPayloads';
export type { CardDocument, CardStatusValue } from '../knowledge/card/CardSchema';
export type { Finding }                       from '../knowledge/lint/FindingUtil';
export type { WeightedQueryToken } from '../knowledge/search/util/QueryExpansionUtil';
export { ROOT_CATEGORY } from '../constants/Category';

// Operations

/** Serialised corpus-wide: at most one runs at a time, and a second is refused with a 409. */
export const OPERATION_NAMES = ['sync', 'index', 'label-commit', 'extract-all', 'render', 'embed-install'] as const;
export type OperationName = (typeof OPERATION_NAMES)[number];

export interface OperationProgress {
  /** As a person would name it: "Rebuilding the search index". */
  stage:     string;
  /** Null when the step cannot count. */
  completed: number | null;
  total:     number | null;
}

export type OperationProgressReporter = (progress: OperationProgress) => void;

export interface OperationCompletion {
  summary: string;
}

export type OperationOutcome = { ok: true; summary: string } | { ok: false; error: string };

/** The registry keeps the last lines, not the first. */
export const OPERATION_LOG_LINE_LIMIT = 200;

/** `GET /api/operation`: the one operation running or last run. */
export interface OperationState {
  running:   boolean;
  name:      OperationName | null;
  /** Moves with every start, so a late report from a superseded run can be dropped. */
  sequence:  number;
  stage:     string | null;
  completed: number | null;
  total:     number | null;
  log:       string[];
  outcome:   OperationOutcome | null;
}

/** 202 answer of a route that starts an operation. */
export interface OperationStartedResponse {
  name:     OperationName;
  sequence: number;
}

/** The body of every refusal: one sentence for a person; a 409 also names the operation holding the corpus. */
export interface ApiErrorResponse {
  error:             string;
  runningOperation?: OperationName;
}

/**
 * A refusal carrying the HTTP status the server answers with. Thrown, never exited on: an exit inside
 * a server ends the process mid-request. The message is safe to show a person.
 */
export class OperationRefusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'OperationRefusal';
    this.status = status;
  }
}

// Structural twins of types whose modules are not environment-neutral

/** Twin of `HybridFallback` in `lib/knowledge/search/Hybrid.ts`. */
export type DenseFallbackReason = 'none' | 'disabled' | 'store-missing' | 'store-stale' | 'tool-missing' | 'model-missing' | 'embedding-failed';

/** Twin of `Ranker` in `lib/knowledge/search/Hybrid.ts`. */
export type SearchRanker = 'bm25' | 'dense';

/** Twin of `EmbeddingModelId` in `lib/content/Embedding.ts`, as a value so a parser can check against it. */
export const EMBEDDING_MODEL_NAMES = ['qwen3-embedding-0.6b', 'multilingual-e5-large-instruct', 'bge-m3'] as const;
export type EmbeddingModelName = (typeof EMBEDDING_MODEL_NAMES)[number];

/** Twin of `LanguageCode` in `lib/content/language/Language.ts`. */
export type LanguageCodeName = 'en' | 'nl';

/** Twin of `LabelResolutionRoute` in `lib/corpus/SourceLabels.ts`. */
export type ResolutionRoute = 'exact' | 'inherited' | 'default';

/** Twin of `LayoutRiskPriority` in `lib/content/extraction/ExtractionMeta.ts`. */
export type LayoutRiskPriorityName = 'high' | 'medium' | 'low' | 'none';

/** Twin of `PictureKind` in `lib/content/extraction/ExtractionMeta.ts`. */
export type PictureKindName = 'raster' | 'vector';

/** Twin of `Event['type']` in `lib/corpus/Changelog.ts`. */
export type HistoryEventType = 'new' | 'changed' | 'renamed' | 'deleted';

/** Twin of `Event` in `lib/corpus/Changelog.ts`. */
export interface HistoryEvent {
  ts:                 string;
  type:               HistoryEventType;
  path:               string;
  old_path?:          string;
  version?:           number;
  /** Renamed only. */
  moved_extractions?: string[];
}

/** Twin of `ManifestRecord` in `lib/corpus/Manifest.ts`. */
export interface DocumentManifestRecord {
  path:        string;
  sha256:      string;
  size:        number;
  mtime:       string;
  version:     number;
  /** "deleted" once the document disappeared from the source. */
  status?:     string;
  deleted_at?: string;
  history?:    { version: number; sha256: string; seen: string; summarized: boolean }[];
}

/** Twin of `ResolvedReliability` in `lib/corpus/SourceLabels.ts`. */
export interface ResolvedReliabilityFacts {
  reliability: number;
  route:       ResolutionRoute;
  /** Set for `inherited` alone. */
  viaPath:     string | null;
}

/** Twin of `ExtractionCoverageGap` in `lib/content/extraction/ExtractionMeta.ts`. */
export interface ExtractionCoverageGapFacts {
  extension:     string;
  reason:        string;
  documentPaths: string[];
}

// GET /api/session

/** The Operations panel is not a tab: it is always visible. */
export const OPEN_TAB_NAMES = ['corpus', 'search', 'worklist', 'quality', 'coverage', 'glossary', 'labels', 'sources', 'config'] as const;
export type OpenTabName = (typeof OPEN_TAB_NAMES)[number];

/** `unavailable` covers every reason the machine or corpus cannot embed; `reason` then says what would change it. */
export type DenseSessionState = 'ready' | 'store-missing' | 'store-stale' | 'unavailable';

export interface SessionResponse {
  corpusName:      string | null;
  contentLanguage: string;
  dense: {
    state:  DenseSessionState;
    model:  EmbeddingModelName | null;
    reason: string | null;
  };
  /**
   * Found or not, never where: a path is not the page's business. A found org tool that cannot answer
   * a lookup is as off as one not found.
   */
  tools: {
    soffice:     boolean;
    pdftoppm:    boolean;
    llamaServer: boolean;
    orgTool:     OrgchartToolStateName;
  };
  tabs: OpenTabName[];
}

// GET /api/corpus

export interface CorpusCatalogEntry {
  title:        string;
  sources:      string[];
  category:     string;
  type:         string;
  date:         string;
  /** current | archived | draft | duplicate | unknown */
  status:       string;
  confidential: boolean;
  /** The first 280 characters, whitespace collapsed. */
  purpose:      string;
  /** KB-relative. */
  card:         string;
  markdown:     string;
}

/** A changelog event since the review checkpoint. */
export interface PendingChange extends HistoryEvent {
  /** Null for a deleted document. */
  extraction: boolean | null;
  card:       boolean | null;
}

export interface CorpusCategoryCount {
  category:      string;
  documentCount: number;
}

export interface CorpusResponse {
  lastSync:                 string | null;
  sinceReview:              string | null;
  /** Label-allowed active documents. */
  activeDocuments:          number;
  /** Non-zero only between a label edit and a sync. */
  documentsIgnoredByLabels: number;
  reliabilityInUse:         boolean;
  pending:                  PendingChange[];
  /** Largest first. */
  categories:               CorpusCategoryCount[];
  catalog:                  CorpusCatalogEntry[];
}

// GET /api/search — the `vkb search --json` document

/** Always the hybrid ranking, and no language parameters: one search box asks in one language. */
export interface SearchRequest {
  query:    string;
  /** Further phrasings, fused by rank with the first. */
  also:     string[];
  top:      number | null;
  category: string | null;
}

/** Twin of `HybridHit` in `lib/knowledge/search/Hybrid.ts`. No hit carries card prose or names a card file. */
export interface SearchHit {
  doc:                    string;
  anchor:                 string;
  ordinal:                number;
  category:               string;
  language:               string;
  /** Empty for a hit that matched on the summary card. */
  snippet:                string;
  /** Null when no card describes the document. Labels the hit; ranks nothing. */
  status:                 CardStatusValue | null;
  confidential:           boolean;
  /** In [0, 1]; an unrated document reports its mode default. */
  reliability:            number;
  reading?:               true;
  image?:                 string;
  /** Single-query lexical runs only. */
  score?:                 number;
  rank:                   number;
  matchedQueries:         string[];
  matchedRankers:         SearchRanker[];
  matchedLanguages:       LanguageCodeName[];
  /** On a card hit, the document's own anchors its matched key points cite; empty otherwise. */
  matchedKeyPointAnchors: string[];
}

/** Twin of `HybridSearchResults` in `lib/knowledge/search/Hybrid.ts`. */
export interface SearchResults {
  queries:                string[];
  documents:              SearchHit[];
  documentMatchCount:     number;
  expansionsPerQuery:     Record<string, WeightedQueryToken[]>;
  /** `dense` is `--embedding-only`'s and never served. */
  ranking:                'lexical' | 'hybrid' | 'dense';
  fallback:               DenseFallbackReason;
  denseModel:             EmbeddingModelName | null;
  denseOnlyDocumentCount: number;
  languagesPerQuery:      Record<string, LanguageCodeName[]>;
}

/** What `vkb search --json` prints. No `schemaVersion`. */
export interface SearchJsonDocument extends SearchResults {
  query: string;
}

export type SearchResponse = SearchJsonDocument;

// GET /api/documents, POST /api/documents/open — the `vkb doc --json` document

/** A query parameter, because corpus paths hold slashes and non-ASCII. */
export interface DocumentFactsRequest {
  /** Corpus-relative, NFC-normalised by the parser. */
  path: string;
}

/** Where a document's card is, and whether it trails the document — never what it says. */
export interface DocumentCardFacts {
  path:                string;
  absolutePath:        string;
  staleAgainstVersion: number | null;
}

/** What `vkb doc --json` prints: the facts and the card's path, never its fields. */
export interface DocumentFactsDocument {
  schemaVersion: 2;
  documentPath:  string;
  manifest:      DocumentManifestRecord | null;
  history:       HistoryEvent[];
  imageRead:     ImageReadFacts | null;
  reliability:   ResolvedReliabilityFacts;
  card:          DocumentCardFacts | null;
}

/** What `vkb doc --card --json` prints — no route serves it. The version moves whenever the card loses a field. */
export interface DocumentWithCardJsonDocument extends Omit<DocumentFactsDocument, 'schemaVersion' | 'card'> {
  schemaVersion: 4;
  card:          (DocumentCardFacts & { document: CardDocument }) | null;
}

/** Opens the working-copy file in the application the operating system picks. */
export interface OpenDocumentRequest {
  path: string;
}

/** 202 once the opener is spawned. */
export interface OpenDocumentResponse {
  opened: string;
}

// GET /api/worklist — the `vkb new --json` document, re-exported by the command

export type CardState = 'none' | 'stub' | 'adopted' | 'stale' | 'current';

export interface LayoutRiskAnchorFacts {
  anchor:           string | null;
  flags:            string[];
  priority:         LayoutRiskPriorityName;
  pictureCoverage:  number | null;
  templatePictures: number;
  /** Null when the document states nothing either way. */
  hidden:           boolean | null;
  /**
   * The `page-<N>.png` this anchor is really on, or null when there is none to open. Never derive the
   * page from the anchor when this says otherwise.
   */
  renderedPage:     number | null;
}

/** The sidecar's answers; every field degrades to null or empty rather than being absent. */
export interface ExtractionFacts {
  /** KB-relative. */
  metaPath:              string | null;
  /** Null when too short to judge or there is no sidecar. */
  detectedLanguage:      string | null;
  languageConfident:     boolean;
  /** `slide` / `page` / `sheet`, or null for a document with no citable anchors. */
  anchorUnit:            string | null;
  anchorCount:           number;
  renderStatus:          'rendered' | 'not-renderable' | 'failed' | 'unknown';
  /** KB-relative directory holding `page-1.png`…, or null when nothing was rendered. */
  renderDirectory:       string | null;
  renderedPageCount:     number;
  /** Highest `priority` first. `low` means furniture, never that the page holds nothing to check. */
  layoutRiskAnchors:     LayoutRiskAnchorFacts[];
  /** How many of `layoutRiskAnchors` rank `high`: the pages a reader has to open. */
  layoutRiskHighAnchors: number;
  /** Structural tables in the sidecar. `0` does not prove the document has none — read the sidecar. */
  tableCount:            number;
}

/**
 * `readPermitted` asks whether somebody labelled this file explicitly — the only consent to a model
 * read — not whether the document is allowed.
 */
export interface ImageReadFacts {
  labelRoute:       ResolutionRoute;
  /** Set for the inherited route only. */
  labelVia:         string | null;
  labelDescription: string;
  readPermitted:    boolean;
  /** `stale` — read against different bytes. */
  readingState:     WireImageReadingState;
  shape:            string | null;
  legibility:       string | null;
}

/**
 * A row of `vkb new --json`. Use its paths rather than rebuilding them: a card whose basename collides
 * with another's lives under a disambiguated name.
 */
export interface ChangedDocumentRecord {
  documentPath:           string;
  absolutePath:           string;
  category:               string;
  /** Null in the `allDocuments` listing. */
  eventType:              HistoryEventType | null;
  oldPath:                string | null;
  version:                number | null;
  manifestVersion:        number | null;
  changedInWindow:        boolean;
  hasExtraction:          boolean;
  /** KB-relative, "/"-separated; names `text.txt`. */
  extractionPath:         string | null;
  extractionAbsolutePath: string | null;
  /** The joined text's path, whether or not a join has been written; a reader computes a missing one. */
  fullTextPath:           string | null;
  cardState:              CardState;
  cardPath:               string | null;
  cardAbsolutePath:       string | null;
  /** Null for an unstamped card; 0 for an adopted one. */
  cardSourceVersion:      number | null;
  /** Null when there is a card. */
  missingCardReason:      string | null;
  diffSummary:            string | null;
  /** Null for every document that is not an image, so "not an image" differs from "an image nobody may read". */
  imageRead:              ImageReadFacts | null;
  extraction:             ExtractionFacts;
}

/** A card that exists but is not yet a finished reading. */
export interface CardNeedingProseRecord {
  documentPath:           string;
  absolutePath:           string;
  category:               string;
  cardState:              CardState;
  /** Verbatim from the human listing. */
  stateDescription:       string;
  cardPath:               string;
  cardAbsolutePath:       string;
  cardSourceVersion:      number | null;
  manifestVersion:        number | null;
  hasExtraction:          boolean;
  extractionPath:         string | null;
  extractionAbsolutePath: string | null;
  fullTextPath:           string | null;
}

/**
 * An image whose read decision is still open. Not agent work: reading one needs a per-file yes only a
 * person can give, so it is kept apart from "needs a card".
 */
export interface ImageAwaitingReadDecision {
  documentPath:     string;
  absolutePath:     string;
  category:         string;
  labelRoute:       ResolutionRoute;
  labelVia:         string | null;
  /** Verbatim from the human listing. */
  labelDescription: string;
}

/** An image somebody has said yes to and nobody has read. Derived from state, whatever the checkpoint says. */
export interface ImageNeedingARead {
  documentPath: string;
  absolutePath: string;
  category:     string;
  readingState: 'none' | 'stale';
}

/** A deletion and a new document with a similar name: a hint, never acted on. */
export interface PossibleMoveFacts {
  oldPath: string;
  newPath: string;
}

/** Keyed on the picture, never a document: one chart in three decks is one description. */
export interface PictureNeedingWork {
  /** The 64-character sha256 — `vkb picture packet`'s argument. */
  key:             string;
  /** Its first twelve characters. */
  label:           string;
  /** What the document stores, not what the picture is of; null where no folder states one. */
  kind:            PictureKindName | null;
  /** The largest share of a unit it covers anywhere; null where no placement was measured. */
  largestCoverage: number | null;
  documentCount:   number;
  /** Corpus-relative, sorted. */
  folders:         string[];
  /** KB-relative; null when none was ever cut. */
  cropPath:        string | null;
}

/**
 * The machine-readable worklist. Bump `schemaVersion` for any key a consumer would misread as absent,
 * even an additive one: absent reads as "nothing to do".
 */
export interface WorklistDocument {
  schemaVersion:                4;
  since:                        string | null;
  workRoot:                     string;
  documentsDirectory:           string;
  knowledgeBaseDirectory:       string;
  extractedDirectory:           string;
  /** Absolute; `vkb new` has just installed it. */
  batchWorkflowScriptPath:      string;
  changed:                      ChangedDocumentRecord[];
  /**
   * Every in-scope document with no card at all, ignoring the checkpoint. A document whose card will not
   * load is not here — the lint reports it as `card-unreadable`.
   */
  documentsNeedingACard:        ChangedDocumentRecord[];
  cardsNeedingProse:            CardNeedingProseRecord[];
  /** Not agent work, and a runner must be able to skip these without reading a sentence. */
  imagesAwaitingReadDecision:   ImageAwaitingReadDecision[];
  /** Derived from state on every run, whatever the checkpoint says. */
  imagesNeedingARead:           ImageNeedingARead[];
  /** Undescribed, or judged not sound; one row per key, so each key goes to exactly one describer. */
  picturesAwaitingDescription:  PictureNeedingWork[];
  /** Described and not yet checked. */
  picturesAwaitingVerification: PictureNeedingWork[];
  /** Null when `--all` was not asked for, so "not requested" differs from "the corpus is empty". */
  allDocuments:                 ChangedDocumentRecord[] | null;
  possibleMoves:                PossibleMoveFacts[];
}

/**
 * `vkb new --done`, behind the same gate and with no `--force`. A holding gate is an answer, not a
 * refusal, so the page can show the findings. It fails closed when the picture index is unreadable.
 */
export type CheckpointResponse =
  | { checkpointSet: true; timestamp: string; reviewedEventCount: number }
  | {
    checkpointSet:                false;
    cardCount:                    number;
    lintErrors:                   Finding[];
    unprocessedDocuments:         { documentPath: string; reason: string }[];
    pictureIndexReadable:         boolean;
    picturesAwaitingDescription:  PictureNeedingWork[];
    picturesAwaitingVerification: PictureNeedingWork[];
  };

// GET /api/lint — the `vkb lint --json` document

/** The whole corpus when `subfolder` is absent. */
export interface LintRequest {
  subfolder: string | null;
}

/** What `vkb lint --json` prints. No `schemaVersion`. */
export interface LintJsonDocument {
  cardCount:              number;
  findings:               Finding[];
  /** Null on a scoped run: the gap check is corpus-wide. */
  extractionCoverageGaps: ExtractionCoverageGapFacts[] | null;
}

/** The document plus the exit code `vkb lint` would have returned. */
export interface LintReport extends LintJsonDocument {
  exitCode: 0 | 1;
}

// GET /api/status

/** Never a source path. */
export interface StatusFigures {
  corpusName:         string | null;
  contentLanguage:    string;
  /** Mounts only, never a path. `''` is the copy root. */
  sourceMounts:       { folder: string[]; orgchart: string[] };
  documents:          { active: number; total: number };
  /** Null when the corpus has no labels file. */
  sourceLabels:       { mode: WireLabelMode; ignoredOnDisk: number } | null;
  /** Null unless `reliabilityIsInUse`. */
  reliability:        { mode: WireReliabilityMode; rated: number; unrated: number } | null;
  lastSync:           string | null;
  searchIndex:        { chunkCount: number; builtAt: string } | null;
  changelog:          { total: number; sinceReview: number };
  reviewCheckpoint:   string | null;
  cards:              { count: number; brokenAnchors: number };
  cardsAwaitingProse: { withoutCard: number; stubs: number; stale: number };
}

/** Four answers, and a fifth for a model id vkb does not know. */
export type DenseIndexNotice =
  | { state: 'unknown-model'; configuredModel: string }
  | { state: 'tool-missing'; installHint: string }
  | { state: 'model-missing'; model: EmbeddingModelName }
  | { state: 'not-built' }
  | { state: 'built'; model: EmbeddingModelName; embeddedChunks: number; totalChunks: number };

/** Each null or empty when `vkb status` would print nothing. */
export interface StatusNotices {
  languageSuggestion:  { detected: string; detectedRatio: number; configured: string; configuredRatio: number } | null;
  extractionGaps:      ExtractionCoverageGapFacts[];
  imageReadings:       { awaitingDecision: string[]; awaitingRead: string[]; stale: string[]; read: number } | null;
  outdatedExtractions: { outdated: number; current: number; extractorVersion: number } | null;
  /** Null without `embedding_model`, or with no index to measure against. */
  denseIndex:          DenseIndexNotice | null;
}

/**
 * `unsupported`: on `PATH` but cannot answer `query person … --json`. Anything but `available` turns
 * the lookup off. Twin of `OrgchartToolDescription` in `lib/corpus/Orgchart.ts`.
 */
export type OrgchartToolStatus =
  | { state: 'absent'; version: null; reason: string }
  | { state: 'unsupported'; version: string | null; reason: string }
  | { state: 'available'; version: null; reason: null };

export type OrgchartToolStateName = OrgchartToolStatus['state'];

export interface OrgchartStatus {
  mount:           string;
  snapshotVersion: number | null;
  hashPrefix:      string | null;
  tool:            OrgchartToolStatus;
  queryCommand:    string;
}

export interface StatusFacts {
  figures:   StatusFigures;
  notices:   StatusNotices;
  orgcharts: OrgchartStatus[];
}

// POST /api/coverage — the `vkb coverage --json` document, minus `file`

export interface CoverageReportOptions {
  perSection: number | null;
  depth:      number | null;
  category:   string | null;
  /** Refused without `category`. */
  notNear:    boolean;
  hybrid:     boolean;
}

/** One pasted draft, read as a version given without a language. */
export interface CoverageRequest extends CoverageReportOptions {
  text: string;
}

/** Twin of `CoverageCandidate` in `lib/knowledge/search/Coverage.ts`. Empty snippet for a card match. */
export interface CoverageCandidateRow {
  doc:              string;
  anchor:           string;
  ordinal:          number;
  category:         string;
  snippet:          string;
  status:           CardStatusValue | null;
  confidential:     boolean;
  reading?:         true;
  image?:           string;
  reliability:      number;
  cited:            boolean;
  rank:             number;
  matchedRankers:   SearchRanker[];
  matchedLanguages: LanguageCodeName[];
}

/** Twin of `CoverageSectionVersion` in `lib/knowledge/search/Coverage.ts`. */
export interface CoverageSectionVersionRow {
  language:   LanguageCodeName | null;
  heading:    string | null;
  excerpt:    string;
  characters: number;
  startLine:  number;
}

/** Twin of `CoverageSection` in `lib/knowledge/search/Coverage.ts`. */
export interface CoverageSectionRow {
  index:      number;
  heading:    string | null;
  excerpt:    string;
  characters: number;
  candidates: CoverageCandidateRow[];
  pairing:    'section' | 'heading';
  versions:   CoverageSectionVersionRow[];
}

/** Twin of `CoverageReport` in `lib/knowledge/search/Coverage.ts`; pasted text has no file, so the key is absent. */
export interface CoverageResponse {
  schemaVersion:     1;
  ranking:           'lexical' | 'hybrid';
  fallback:          DenseFallbackReason;
  sectionCount:      number;
  citedDocuments:    string[];
  documentsInScope:  number;
  sections:          CoverageSectionRow[];
  documentsNotNear?: string[];
  versions:          { language: LanguageCodeName | null; sectionCount: number }[];
}

/** What `vkb coverage --json` prints: every version carries its path as written. */
export interface CoverageJsonDocument extends Omit<CoverageResponse, 'versions'> {
  file:     string;
  versions: { language: LanguageCodeName | null; file: string; sectionCount: number }[];
}

// GET /api/glossary

export interface GlossaryEntry {
  /** The raw first cell, e.g. "API / api". */
  abbreviation: string;
  meaning:      string;
  context:      string;
  section:      string;
  /** In a "still to verify" section. */
  uncertain:    boolean;
  /** One of two readings a conflicts section holds. */
  disputed:     boolean;
}

export interface GlossaryResponse {
  entries:      GlossaryEntry[];
  /** In the glossary file's own order. */
  sectionOrder: string[];
}

// Sources and org charts

export const SOURCE_KIND_NAMES = ['folder', 'orgchart'] as const;
export type SourceKindName = (typeof SOURCE_KIND_NAMES)[number];

/** Never its path. */
export interface SourceView {
  /** `''` is the copy root, which only a folder source may take. */
  mount:     string;
  kind:      SourceKindName;
  reachable: boolean;
}

export interface SourcesResponse {
  sources: SourceView[];
}

/** The one request that carries a source path, and nothing ever echoes it. */
export interface AddSourceRequest {
  kind:  SourceKindName;
  path:  string;
  /** Null lets the command choose; an org chart needs one. */
  mount: string | null;
}

/** With `purge`, the copy is removed too. */
export interface RemoveSourceRequest {
  mount: string;
  purge: boolean;
}

export interface SourceChangeResponse {
  mount: string;
  notes: string[];
}

export interface OrgchartView {
  mount:           string;
  /** Null before the first sync has copied it. */
  snapshotVersion: number | null;
  hashPrefix:      string | null;
}

export interface OrgchartsResponse {
  /** Null when no org chart is attached, so the tool is not asked. */
  tool:      OrgchartToolStatus | null;
  orgcharts: OrgchartView[];
}

export interface OrgchartLookupRequest {
  mount: string;
  query: string;
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** The org tool's own answer, passed through unreshaped. */
export type OrgchartLookupResponse = JsonValue;

// GET/POST /api/config, and the embedding model

export type ConfigValue = string | number | string[] | null;

export interface ConfigKeyView {
  key:        string;
  value:      ConfigValue;
  constraint: string;
}

/** `project_id` is not settable; sources are the Sources tab's. */
export interface ConfigView {
  keys: ConfigKeyView[];
}

export interface EmbeddingModelView {
  id:             EmbeddingModelName;
  configured:     boolean;
  /** Null when the model file is not on this machine. */
  installedBytes: number | null;
  fileName:       string;
  license:        string;
  /** False when no pinned download is verified, and nothing may fetch it. */
  downloadable:   boolean;
  serverNote:     string | null;
}

/** Machine state: never where the tool or the models directory is. */
export interface EmbedStatusView {
  toolFound:       boolean;
  toolInstallHint: string;
  configuredModel: string | null;
  models:          EmbeddingModelView[];
}

export interface ConfigResponse extends ConfigView {
  embedding: EmbedStatusView;
}

export interface SetConfigRequest {
  key:   string;
  value: string;
}

export interface SetConfigResponse {
  key:             string;
  value:           ConfigValue;
  /** Each key is read once at module load, so a running `vkb open` keeps the old value until restarted. */
  restartRequired: boolean;
}

// The operation routes

export const SYNC_MODES = ['full', 'mirror-only', 'dry-run'] as const;
export type SyncMode = (typeof SYNC_MODES)[number];

/** Refused with 409 when no source is configured. */
export interface SyncRequest {
  mode:            SyncMode;
  acceptDeletions: boolean;
}

export interface RenderRequest {
  path: string;
}

/** The one network action in the tool. Null installs this build's default model. */
export interface EmbedInstallRequest {
  model: EmbeddingModelName | null;
}

export interface ShutdownResponse {
  stopping: true;
}

// OpenOperations — what the server is handed

/**
 * Every operation the server may run, injected by the command because this layer may not import
 * `cli/`. A refusal throws `OperationRefusal`, never exits. Methods taking a progress reporter are the
 * mutating ones the registry serialises.
 */
export interface OpenOperations {
  session(): Promise<SessionResponse>;
  corpusPayload(): Promise<CorpusResponse>;
  /** Loads the index behind this call, so a fixture can answer without one. */
  search(request: SearchRequest): Promise<SearchResponse>;
  documentFacts(path: string): Promise<DocumentFactsDocument>;
  /** Resolves once the opener is spawned; 400 outside the working copy, 404 for no file. */
  openDocument(path: string): Promise<OpenDocumentResponse>;
  worklistDocument(): Promise<WorklistDocument>;
  checkpointWorklist(): Promise<CheckpointResponse>;
  lintReport(subfolder: string | null): Promise<LintReport>;
  statusFacts(): Promise<StatusFacts>;
  coverageReport(text: string, options: CoverageReportOptions): Promise<CoverageResponse>;
  glossaryEntries(): Promise<GlossaryResponse>;
  /** Runs after a label commit has saved and enforced. */
  runLabelPipeline: LabelCommitPipeline;
  sourceList(): Promise<SourcesResponse>;
  addSource(request: AddSourceRequest): Promise<SourceChangeResponse>;
  removeSource(mount: string, purge: boolean): Promise<SourceChangeResponse>;
  describeOrgcharts(): Promise<OrgchartsResponse>;
  /** `signal` aborts when the page drops a lookup, and the org tool's process is then stopped. */
  lookupPerson(mount: string, query: string, signal: AbortSignal): Promise<OrgchartLookupResponse>;
  configView(): Promise<ConfigView>;
  setConfigKey(key: string, value: string): Promise<SetConfigResponse>;
  embedStatus(): Promise<EmbedStatusView>;
  installModel(model: EmbeddingModelName | null, reportProgress: OperationProgressReporter): Promise<OperationCompletion>;
  runSync(request: SyncRequest, reportProgress: OperationProgressReporter): Promise<OperationCompletion>;
  /** Uses the running embedder. */
  rebuildDerivedArtifacts(reportProgress: OperationProgressReporter): Promise<OperationCompletion>;
  extractAll(reportProgress: OperationProgressReporter): Promise<OperationCompletion>;
  renderDocument(path: string, reportProgress: OperationProgressReporter): Promise<OperationCompletion>;
}

// ---------------------------------------------------------------------------------------------
// The parsers
// ---------------------------------------------------------------------------------------------

function refuse(message: string): never {
  throw new OperationRefusal(400, message);
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'nothing';
  return JSON.stringify(value) ?? String(value);
}

function quotedList(names: readonly string[]): string {
  return names.map((name) => JSON.stringify(name)).join(', ');
}

function bodyObjectOf(body: unknown, route: string): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) refuse(`${route} takes a JSON object as its body; got ${describeValue(body)}.`);
  return body as Record<string, unknown>;
}

function refuseUnknownKeys(body: Record<string, unknown>, knownKeys: readonly string[], route: string): void {
  const unknownKeys = Object.keys(body).filter((key) => !knownKeys.includes(key));
  if (!unknownKeys.length) return;
  refuse(`${route} does not take ${quotedList(unknownKeys)}; it takes ${knownKeys.length ? quotedList(knownKeys) : 'no keys at all'}.`);
}

function requiredText(body: Record<string, unknown>, key: string, route: string): string {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim()) refuse(`${route} needs "${key}" as a non-empty string; got ${describeValue(value)}.`);
  return value;
}

function optionalText(body: Record<string, unknown>, key: string, route: string): string | null {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim()) refuse(`${route} takes "${key}" as a non-empty string or null; got ${describeValue(value)}.`);
  return value;
}

function requiredFlag(body: Record<string, unknown>, key: string, route: string): boolean {
  const value = body[key];
  if (typeof value !== 'boolean') refuse(`${route} needs "${key}" as true or false; got ${describeValue(value)}.`);
  return value;
}

function optionalFlag(body: Record<string, unknown>, key: string, route: string): boolean {
  return body[key] === undefined ? false : requiredFlag(body, key, route);
}

/** A JSON number of 1 or more, or null when absent; `"5"` is refused rather than coerced. */
function optionalWholeNumber(body: Record<string, unknown>, key: string, route: string): number | null {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) refuse(`${route} takes "${key}" as a whole number of 1 or more; got ${describeValue(value)}.`);
  return value;
}

function oneOf<Choice extends string>(value: unknown, choices: readonly Choice[], key: string, route: string): Choice {
  if (typeof value !== 'string' || !(choices as readonly string[]).includes(value)) {
    refuse(`${route} takes "${key}" as one of ${quotedList(choices)}; got ${describeValue(value)}.`);
  }
  return value as Choice;
}

function refuseUnknownParameters(parameters: URLSearchParams, knownNames: readonly string[], route: string): void {
  const unknownNames = [...new Set([...parameters.keys()])].filter((name) => !knownNames.includes(name));
  if (!unknownNames.length) return;
  refuse(`${route} does not take ${quotedList(unknownNames)}; it takes ${knownNames.length ? quotedList(knownNames) : 'no parameters'}.`);
}

/** Null when absent, refused when repeated. */
function singleParameter(parameters: URLSearchParams, name: string, route: string): string | null {
  const values = parameters.getAll(name);
  if (values.length > 1) refuse(`${route} takes "${name}" once; got it ${values.length} times.`);
  return values[0] ?? null;
}

function optionalParameterText(parameters: URLSearchParams, name: string, route: string): string | null {
  const value = singleParameter(parameters, name, route);
  if (value === null) return null;
  if (!value.trim()) refuse(`${route} takes "${name}" as a non-empty value when it is given at all.`);
  return value;
}

function requiredParameterText(parameters: URLSearchParams, name: string, route: string): string {
  const value = optionalParameterText(parameters, name, route);
  if (value === null) refuse(`${route} needs "${name}".`);
  return value;
}

export function parseEmptyRequest(body: unknown, route: string): Record<string, never> {
  refuseUnknownKeys(bodyObjectOf(body, route), [], route);
  return {};
}

export function parseSearchRequest(parameters: URLSearchParams): SearchRequest {
  const route = 'GET /api/search';
  refuseUnknownParameters(parameters, ['q', 'also', 'top', 'category'], route);
  const query = (singleParameter(parameters, 'q', route) ?? '').trim();
  if (!query) refuse(`${route} needs search terms in "q".`);
  const also = parameters.getAll('also');
  for (const alsoQuery of also) {
    if (!alsoQuery.trim()) refuse('also takes search terms; got an empty one.');
  }
  const requestedTop = singleParameter(parameters, 'top', route);
  if (requestedTop !== null && !/^[1-9]\d*$/.test(requestedTop)) refuse(`top takes a whole number of 1 or more; got "${requestedTop}".`);
  return {
    query,
    also,
    top:      requestedTop === null ? null : Number(requestedTop),
    category: optionalParameterText(parameters, 'category', route),
  };
}

/** NFC-normalised so it is spelled as the manifest keys it. */
export function parseDocumentFactsRequest(parameters: URLSearchParams): DocumentFactsRequest {
  const route = 'GET /api/documents';
  refuseUnknownParameters(parameters, ['path'], route);
  return { path: requiredParameterText(parameters, 'path', route).normalize('NFC') };
}

export function parseOpenDocumentRequest(body: unknown): OpenDocumentRequest {
  const route = 'POST /api/documents/open';
  const request = bodyObjectOf(body, route);
  refuseUnknownKeys(request, ['path'], route);
  return { path: requiredText(request, 'path', route).normalize('NFC') };
}

/**
 * Lexical only, since this file may not touch the filesystem: the operation still resolves the value
 * inside the cards directory.
 */
function subfolderEscapesTheCardsDirectory(subfolder: string): boolean {
  if (subfolder.startsWith('/') || subfolder.startsWith('\\') || /^[A-Za-z]:/.test(subfolder)) return true;
  return subfolder.split(/[\\/]/).some((segment) => segment === '..');
}

export function parseLintRequest(parameters: URLSearchParams): LintRequest {
  const route = 'GET /api/lint';
  refuseUnknownParameters(parameters, ['subfolder'], route);
  const subfolder = optionalParameterText(parameters, 'subfolder', route);
  if (subfolder !== null && subfolderEscapesTheCardsDirectory(subfolder)) {
    refuse(`${route} takes "subfolder" as a path inside the cards directory, with no ".." segment; got ${JSON.stringify(subfolder)}.`);
  }
  return { subfolder };
}

export function parseCoverageRequest(body: unknown): CoverageRequest {
  const route = 'POST /api/coverage';
  const request = bodyObjectOf(body, route);
  refuseUnknownKeys(request, ['text', 'perSection', 'depth', 'category', 'notNear', 'hybrid'], route);
  const category = optionalText(request, 'category', route);
  const notNear = optionalFlag(request, 'notNear', route);
  if (notNear && category === null) {
    refuse('"notNear" needs "category": unscoped it names most of the corpus on any draft, which says nothing about the draft.');
  }
  return {
    text:       requiredText(request, 'text', route),
    perSection: optionalWholeNumber(request, 'perSection', route),
    depth:      optionalWholeNumber(request, 'depth', route),
    category,
    notNear,
    hybrid:     optionalFlag(request, 'hybrid', route),
  };
}

export function parseAddSourceRequest(body: unknown): AddSourceRequest {
  const route = 'POST /api/sources';
  const request = bodyObjectOf(body, route);
  refuseUnknownKeys(request, ['kind', 'path', 'mount'], route);
  const kind = oneOf(request['kind'], SOURCE_KIND_NAMES, 'kind', route);
  const path = requiredText(request, 'path', route);
  const mount = request['mount'] ?? null;
  if (mount !== null && typeof mount !== 'string') refuse(`${route} takes "mount" as a string or null; got ${describeValue(mount)}.`);
  if (kind === 'orgchart' && (mount === null || !mount.trim())) refuse('An org chart needs a mount of its own; it has no copy-root form.');
  return { kind, path, mount };
}

/** The mount is a query parameter because the copy root's mount is `''`, which no path segment can carry. */
export function parseRemoveSourceRequest(parameters: URLSearchParams): RemoveSourceRequest {
  const route = 'DELETE /api/sources';
  refuseUnknownParameters(parameters, ['mount', 'purge'], route);
  const mount = singleParameter(parameters, 'mount', route);
  if (mount === null) refuse(`${route} needs "mount" — empty for the copy root, which is a mount like any other.`);
  const purgeValue = singleParameter(parameters, 'purge', route);
  if (purgeValue !== null && !['', 'true', 'false'].includes(purgeValue)) refuse(`${route} takes "purge" bare, as true or as false; got "${purgeValue}".`);
  return { mount, purge: purgeValue !== null && purgeValue !== 'false' };
}

export function parseOrgchartLookupRequest(mount: string, parameters: URLSearchParams): OrgchartLookupRequest {
  const route = 'GET /api/orgcharts/:mount/lookup';
  refuseUnknownParameters(parameters, ['q'], route);
  if (!mount.trim()) refuse(`${route} needs the mount of an attached org chart.`);
  return { mount, query: requiredParameterText(parameters, 'q', route).trim() };
}

export function parseSetConfigRequest(body: unknown): SetConfigRequest {
  const route = 'POST /api/config';
  const request = bodyObjectOf(body, route);
  refuseUnknownKeys(request, ['key', 'value'], route);
  const key = requiredText(request, 'key', route);
  if (key === 'source_root') refuse('source_root is not set here: sources are added and removed in the Sources tab.');
  return { key, value: requiredText(request, 'value', route) };
}

/** Both keys required, so a page cannot accept deletions by leaving a key out. */
export function parseSyncRequest(body: unknown): SyncRequest {
  const route = 'POST /api/operations/sync';
  const request = bodyObjectOf(body, route);
  refuseUnknownKeys(request, ['mode', 'acceptDeletions'], route);
  return {
    mode:            oneOf(request['mode'], SYNC_MODES, 'mode', route),
    acceptDeletions: requiredFlag(request, 'acceptDeletions', route),
  };
}

export function parseRenderRequest(body: unknown): RenderRequest {
  const route = 'POST /api/operations/render';
  const request = bodyObjectOf(body, route);
  refuseUnknownKeys(request, ['path'], route);
  return { path: requiredText(request, 'path', route).normalize('NFC') };
}

export function parseEmbedInstallRequest(body: unknown): EmbedInstallRequest {
  const route = 'POST /api/operations/embed-install';
  const request = bodyObjectOf(body, route);
  refuseUnknownKeys(request, ['model'], route);
  const model = request['model'] ?? null;
  return { model: model === null ? null : oneOf(model, EMBEDDING_MODEL_NAMES, 'model', route) };
}
