/**
 * The Search tab: `vkb search` with `--also` and `--category`, over `GET /api/search`. A row shows
 * what the CLI's `printHit` prints, and quotes no card: a hit that matched on the summary card has an
 * empty snippet and says `matched on its summary`.
 */
import {
  useMemo,
  useReducer,
  useRef,
  useState,
  type FormEvent
} from 'react';
import type {
  CorpusCatalogEntry,
  DenseFallbackReason,
  SearchHit,
  SearchRequest,
  SearchResponse,
  SessionResponse,
  WeightedQueryToken
} from '../Contracts';
import { answerExchangeAfter, liveRegionTextOf, NOTHING_ASKED_YET } from './AnswerExchange';
import { searchCorpus, toApiError }                                 from './Api';
import {
  CardDialog,
  confidentialDocumentKeysOf,
  documentKeyOf,
  isConfidentialDocument,
  type CardDialogTarget
} from './CardDialog';
import { categoryAsSpelledIn, countOf } from './Format';
import {
  CardStatusBadge,
  HighlightedText,
  highlightTokensOf,
  matchedOnItsSummary,
  ProvenanceNote,
  ReliabilityRating
} from './ResultRowParts';
import {
  ConfidentialMark,
  EmptyState,
  ErrorNotice,
  LoadingLine
} from './SharedComponents';
import { useCorpusPayload }     from './SharedResources';
import type { TabProps }        from './TabNavigation';
import { useOperationFinished } from './UseOperation';

const TOP_CHOICES = ['5', '10', '20', '50'];

/** In a sentence naming what would change it. */
export const FALLBACK_SENTENCES: Record<DenseFallbackReason, string> = {
  'none':             '',
  'disabled':         'dense retrieval is off for this corpus (embedding_model is none)',
  'store-missing':    'the dense store has not been built — rebuild the index',
  'store-stale':      'the dense store is behind the search index — rebuild the index',
  'tool-missing':     'llama-server is not installed on this machine',
  'model-missing':    'the embedding model is not downloaded',
  'embedding-failed': 'the embedding model did not load',
};

function sessionRankingText(session: SessionResponse | null): string {
  if (!session) return '';
  const { dense } = session;
  if (dense.state === 'ready') return `Hybrid ranking — BM25 fused with dense retrieval${dense.model ? ` (${dense.model})` : ''}`;
  if (dense.state === 'store-missing') return 'Lexical ranking until the dense store is built';
  if (dense.state === 'store-stale') return 'Lexical ranking — the dense store is behind the index';
  return `Lexical ranking${dense.reason ? ` — ${dense.reason}` : ''}`;
}

/**
 * Said from a live region of its own, since a live result list is re-read whole. A corpus that chose no
 * dense retrieval (`disabled`) did not fall back from anything, so that is not announced.
 */
export function searchAnnouncementFor(results: SearchResponse, request: SearchRequest): string {
  const otherPhrasingCount = results.queries.length - 1;
  const askedFor = otherPhrasingCount > 0 ? `"${request.query}" and ${countOf(otherPhrasingCount, 'other phrasing')}` : `"${request.query}"`;
  const inCategory = request.category ? ` in category "${request.category}"` : '';
  const sentences = [`${countOf(results.documents.length, 'result')} for ${askedFor}${inCategory}.`];
  const expansionCount = results.queries.reduce((count, query) => count + (results.expansionsPerQuery[query]?.length ?? 0), 0);
  if (expansionCount) sentences.push(`The query was expanded with ${countOf(expansionCount, 'related spelling')}.`);
  if (results.ranking !== 'hybrid' && results.fallback !== 'none' && results.fallback !== 'disabled') {
    sentences.push(`Lexical ranking: ${FALLBACK_SENTENCES[results.fallback]}.`);
  }
  return sentences.join(' ');
}

interface ExpansionGroup {
  sourceSpelling: string;
  reason:         string;
  label:          string | null;
  weight:         number;
  tokens:         string[];
}

function expansionGroupsOf(query: string, expansions: readonly WeightedQueryToken[]): ExpansionGroup[] {
  const groupsByAttribution = new Map<string, ExpansionGroup>();
  for (const expansion of expansions) {
    const sourceSpelling = expansion.expandedFrom ?? query;
    const reason = expansion.reason ?? 'expansion';
    const label = expansion.label ?? null;
    const attribution = JSON.stringify([sourceSpelling, reason, label]);
    const group = groupsByAttribution.get(attribution);
    if (group) group.tokens.push(expansion.token);
    else {
      groupsByAttribution.set(attribution, {
        sourceSpelling, reason, label, weight: expansion.weight, tokens: [expansion.token]
      });
    }
  }
  return [...groupsByAttribution.values()];
}

/** `expanded "klanten acm": klanten → klant (suffix ×0.35); …`, or null when nothing was added. */
export function expansionLineFor(query: string, expansions: readonly WeightedQueryToken[]): string | null {
  if (!expansions.length) return null;
  const groups = expansionGroupsOf(query, expansions).map((group) => {
    const source = group.label ? `${group.reason} "${group.label}"` : group.reason;
    return `${group.sourceSpelling} → ${group.tokens.join(' ')} (${source} ×${String(Number(group.weight.toFixed(2)))})`;
  });
  return `expanded "${query}": ${groups.join('; ')}`;
}

/**
 * No hit names a card file, so the card is found in the catalog: a text hit by its document; a summary
 * hit by the card at its `doc` path, else the card whose first source it is, else any card resting on it.
 */
function cardPathOf(hit: SearchHit, catalog: readonly CorpusCatalogEntry[] | null): string | null {
  if (!matchedOnItsSummary(hit)) return null;
  if (!catalog) return null;
  const documentKey = documentKeyOf(hit.doc);
  const entry = catalog.find((candidate) => candidate.card === hit.doc)
    ?? catalog.find((candidate) => candidate.sources[0] !== undefined && documentKeyOf(candidate.sources[0]) === documentKey)
    ?? catalog.find((candidate) => candidate.sources.some((source) => documentKeyOf(source) === documentKey));
  return entry?.card ?? null;
}

/** `klanttevredenheid [nl]`, as the CLI's `matched:` line spells it. */
function phrasingWithItsLanguages(results: SearchResponse, matchedQuery: string): string {
  const languages = Object.hasOwn(results.languagesPerQuery, matchedQuery) ? results.languagesPerQuery[matchedQuery]! : [];
  return languages.length ? `${matchedQuery} [${languages.join('/')}]` : matchedQuery;
}

interface HitRowProps {
  hit:             SearchHit;
  results:         SearchResponse;
  isHybrid:        boolean;
  isFused:         boolean;
  showLanguage:    boolean;
  showReliability: boolean;
  isConfidential:  boolean;
  highlightTokens: readonly string[];
  onOpen:          () => void;
}

function HitRow({
  hit, results, isHybrid, isFused, showLanguage, showReliability, isConfidential, highlightTokens, onOpen,
}: HitRowProps) {
  const onItsSummary = matchedOnItsSummary(hit);
  const location = onItsSummary ? 'matched on its summary' : hit.anchor;
  return (
    <li className="hit">
      <span className="hit-rank" aria-label={`Rank ${hit.rank}`}>#{hit.rank}</span>
      <div className="hit-body">
        <div className="hit-head">
          <button type="button" className="stretched-button hit-title" onClick={onOpen}>{hit.doc}</button>
          {location ? <span className="hit-anchor">{location}</span> : null}
          <CardStatusBadge status={hit.status} />
          {isConfidential ? <ConfidentialMark /> : null}
        </div>
        <div className="hit-meta">
          <span>{categoryAsSpelledIn(hit.doc)}</span>
          {showLanguage ? <span>{hit.language}</span> : null}
          {hit.score !== undefined ? <span>score {hit.score.toFixed(1)}</span> : null}
          {isFused ? <span>matched: {hit.matchedQueries.map((matchedQuery) => phrasingWithItsLanguages(results, matchedQuery)).join(', ')}</span> : null}
          {isHybrid ? <span>rankers: {hit.matchedRankers.join(', ')}</span> : null}
          {showReliability ? <ReliabilityRating reliability={hit.reliability} /> : null}
          {/* `status` is null exactly when no card describes the document. */}
          {onItsSummary ? null : <span>{hit.status !== null ? 'has a card' : 'no card yet'}</span>}
        </div>
        <ProvenanceNote image={hit.image} reading={hit.reading} />
        {onItsSummary ? null : <p className="hit-snippet"><HighlightedText text={hit.snippet} tokens={highlightTokens} /></p>}
      </div>
    </li>
  );
}

function SearchResults({
  results, request, showReliability, confidentialKeys, onOpen,
}: {
  results:          SearchResponse;
  request:          SearchRequest;
  showReliability:  boolean;
  confidentialKeys: ReadonlySet<string>;
  onOpen:           (hit: SearchHit) => void;
}) {
  const isHybrid = results.ranking === 'hybrid';
  const severalQueries = results.queries.length > 1;
  // A hybrid run is fused even with one phrasing, so `matched:` shows under hybrid too.
  const isFused = severalQueries || isHybrid;
  const showLanguage = new Set(results.documents.map((hit) => hit.language)).size > 1;
  const highlightTokens = useMemo(() => highlightTokensOf(results.queries), [results.queries]);
  const documentsShown = new Set(results.documents.map((hit) => hit.doc)).size;
  const rowCount = results.documents.length === documentsShown ? '' : ` (${results.documents.length} hits)`;
  const denseOnlyNote = isHybrid && results.denseOnlyDocumentCount > 0 ? ` (${results.denseOnlyDocumentCount} found only by meaning)` : '';
  const summary = results.documents.length
    ? `showing ${documentsShown} of ${results.documentMatchCount}${rowCount}${denseOnlyNote}`
    : request.category ? `nothing in category "${request.category}"` : 'nothing matched';
  const rankingLine = isHybrid
    ? `Hybrid ranking — BM25 fused with dense retrieval${results.denseModel ? ` (${results.denseModel})` : ''}.`
    : `Lexical ranking${results.fallback !== 'none' ? ` — dense retrieval unavailable: ${FALLBACK_SENTENCES[results.fallback]}` : ''}.`;
  const expansionLines = results.queries
    .map((query) => expansionLineFor(query, results.expansionsPerQuery[query] ?? []))
    .filter((line): line is string => line !== null);
  const legend = isHybrid
    ? '#N is a fused rank of BM25 and dense retrieval, not a score.'
    : severalQueries ? `#N is a fused rank across ${results.queries.length} queries, not a score; run one query for BM25 scores.` : null;

  return (
    <section aria-labelledby="search-results-heading">
      <div className="results-summary">
        <div className="results-heading">
          <h2 id="search-results-heading">Documents</h2>
          <span className="summary-line">{summary}</span>
        </div>
        <p className="summary-line">{rankingLine}</p>
        {expansionLines.map((line) => <p key={line} className="summary-line">{line}</p>)}
      </div>
      {results.documents.length ? (
        <ul className="hit-list">
          {results.documents.map((hit) => (
            <HitRow
              key={`${hit.doc}#${hit.anchor}#${hit.ordinal}`}
              hit={hit}
              results={results}
              isHybrid={isHybrid}
              isFused={isFused}
              showLanguage={showLanguage}
              showReliability={showReliability}
              isConfidential={hit.confidential || isConfidentialDocument(confidentialKeys, hit.doc)}
              highlightTokens={highlightTokens}
              onOpen={() => onOpen(hit)}
            />
          ))}
        </ul>
      ) : (
        <EmptyState>No document answered this search.</EmptyState>
      )}
      {legend && results.documents.length ? <p className="summary-line" style={{ marginTop: '10px' }}>{legend}</p> : null}
    </section>
  );
}

interface PhrasingRow {
  id:   number;
  text: string;
}

export function SearchTab({ session }: TabProps) {
  const corpus = useCorpusPayload();
  const [queryText, setQueryText] = useState('');
  const [phrasings, setPhrasings] = useState<PhrasingRow[]>([]);
  const nextPhrasingId = useRef(1);
  const [category, setCategory] = useState('');
  const [top, setTop] = useState('');
  // Question and answer held together, so nothing pairs an answer with a query asked since.
  const [exchange, dispatch] = useReducer(answerExchangeAfter<SearchRequest, SearchResponse>, NOTHING_ASKED_YET);
  const { answered, error, waiting: searching } = exchange;
  const [cardTarget, setCardTarget] = useState<CardDialogTarget | null>(null);
  const latestTicket = useRef(0);

  const categories = corpus.data?.categories.map((entry) => entry.category) ?? [];
  const confidentialKeys = useMemo(() => confidentialDocumentKeysOf(corpus.data?.catalog ?? []), [corpus.data]);

  async function runSearch(searchRequest: SearchRequest): Promise<void> {
    latestTicket.current += 1;
    const ticket = latestTicket.current;
    dispatch({ kind: 'asked', ticket, question: searchRequest });
    try {
      const answer = await searchCorpus(searchRequest);
      dispatch({ kind: 'answered', ticket, answer });
    } catch (failure) {
      dispatch({ kind: 'failed', ticket, error: toApiError(failure) });
    }
  }

  function submit(formEvent: FormEvent<HTMLFormElement>): void {
    formEvent.preventDefault();
    const query = queryText.trim();
    if (!query || searching) return;
    const searchRequest: SearchRequest = {
      query,
      also:     phrasings.map((phrasing) => phrasing.text.trim()).filter(Boolean),
      top:      top ? Number(top) : null,
      category: category || null,
    };
    void runSearch(searchRequest);
  }

  // A rebuilt index answers differently, so the last search is asked again.
  useOperationFinished((finished) => {
    if (exchange.asked && finished.outcome.ok && ['index', 'sync', 'label-commit'].includes(finished.name)) void runSearch(exchange.asked);
  });

  function addPhrasing(): void {
    const id = nextPhrasingId.current;
    nextPhrasingId.current += 1;
    setPhrasings((current) => [...current, { id, text: '' }]);
    window.setTimeout(() => document.getElementById(`search-also-${id}`)?.focus(), 0);
  }

  return (
    <div className="tab-stack" style={{ gap: '0' }}>
      <form className="search-form" role="search" aria-label="Search the corpus" onSubmit={submit}>
        <div className="search-row">
          <label className="visually-hidden" htmlFor="search-query">Search terms</label>
          <input
            id="search-query"
            type="search"
            className="text-input text-input-large"
            placeholder="Search the cards and the documents' text"
            autoComplete="off"
            spellCheck={false}
            value={queryText}
            onChange={(changeEvent) => setQueryText(changeEvent.target.value)}
          />
          {/* `aria-disabled`, not `disabled`: disabling under the key that pressed it drops keyboard focus. */}
          <button type="submit" className="button button-primary" style={{ height: '38px' }} disabled={!queryText.trim()} aria-disabled={searching || undefined}>
            {searching ? 'Searching…' : 'Search'}
          </button>
        </div>
        {phrasings.map((phrasing, index) => (
          <div key={phrasing.id} className="search-row">
            <label className="also-label" htmlFor={`search-also-${phrasing.id}`}>also</label>
            <input
              id={`search-also-${phrasing.id}`}
              type="text"
              className="text-input"
              placeholder="Another phrasing of the same question"
              autoComplete="off"
              value={phrasing.text}
              onChange={(changeEvent) => {
                const { value } = changeEvent.target;
                setPhrasings((current) => current.map((row) => (row.id === phrasing.id ? { ...row, text: value } : row)));
              }}
            />
            <button
              type="button"
              className="icon-button"
              aria-label={`Remove phrasing ${index + 1}`}
              onClick={() => setPhrasings((current) => current.filter((row) => row.id !== phrasing.id))}
            >
              ×
            </button>
          </div>
        ))}
        <div className="search-options">
          <button type="button" className="button button-quiet button-small" onClick={addPhrasing}>+ Add a phrasing</button>
          {/* Beside rather than around the select: a wrapping label would put the selected option into its name. */}
          <span className="field-inline">
            <label htmlFor="search-category">Category</label>
            <select id="search-category" className="select" value={category} onChange={(changeEvent) => setCategory(changeEvent.target.value)}>
              <option value="">All categories</option>
              {categories.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </span>
          <span className="field-inline">
            <label htmlFor="search-top">Show</label>
            <select id="search-top" className="select" value={top} onChange={(changeEvent) => setTop(changeEvent.target.value)}>
              <option value="">the default</option>
              {TOP_CHOICES.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
            </select>
          </span>
          {/* What the machine can do, until an answer says what it did. */}
          <span className="ranking-state">{answered ? '' : sessionRankingText(session)}</span>
        </div>
      </form>
      {/* Always mounted: a live region inserted with its text already in it is not reliably announced. */}
      <p className="visually-hidden" role="status">{liveRegionTextOf(exchange, searchAnnouncementFor)}</p>
      {error ? <div style={{ marginTop: '16px' }}><ErrorNotice error={error} /></div> : null}
      {searching && !answered ? <LoadingLine label="Searching…" /> : null}
      {answered ? (
        <SearchResults
          results={answered.answer}
          request={answered.question}
          showReliability={corpus.data?.reliabilityInUse ?? false}
          confidentialKeys={confidentialKeys}
          onOpen={(hit) => setCardTarget({ documentPath: hit.doc, cardPath: cardPathOf(hit, corpus.data?.catalog ?? null) })}
        />
      ) : null}
      {!answered && !error && !searching ? (
        <p className="empty-state" style={{ marginTop: '18px' }}>
          Search the corpus as <code>vkb search --hybrid</code> does. Add a phrasing to ask the same question in other words; the rankings are
          fused by rank, so a hit several phrasings agree on rises.
        </p>
      ) : null}
      <CardDialog target={cardTarget} onClose={() => setCardTarget(null)} />
    </div>
  );
}
