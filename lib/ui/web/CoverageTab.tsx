/**
 * The Coverage tab: `vkb coverage` over a pasted draft, one query per section, each candidate marked
 * `cited` or `UNCITED`. The draft is sent as a string and never becomes a file or a source. `notNear`
 * needs a category, and the closing line is part of the output: vkb authors no reading.
 */
import {
  useReducer,
  useRef,
  useState,
  type FormEvent
} from 'react';
import type { CoverageCandidateRow, CoverageRequest, CoverageResponse } from '../Contracts';
import { answerExchangeAfter, liveRegionTextOf, NOTHING_ASKED_YET }     from './AnswerExchange';
import { checkCoverage, toApiError }                                    from './Api';
import { CardDialog, type CardDialogTarget }                            from './CardDialog';
import { categoryAsSpelledIn, countOf }                                 from './Format';
import {
  CardStatusBadge,
  matchedOnItsSummary,
  ProvenanceNote,
  ReliabilityRating
} from './ResultRowParts';
import { FALLBACK_SENTENCES } from './SearchTab';
import {
  ConfidentialMark,
  EmptyState,
  ErrorNotice,
  LoadingLine
} from './SharedComponents';
import { useCorpusPayload } from './SharedResources';
import type { TabProps }    from './TabNavigation';

/** Word for word from `cli/coverage/CoverageCommand.ts`. */
export const CANDIDATES_NOT_FINDINGS = 'these are candidates, not findings — a reader decides whether an uncited passage belongs';

/** `vkb coverage`'s rule for `--depth`: 1 or more, null for empty, or the sentence refusing it. */
function wholeNumberOrNull(written: string, name: string): number | null | { problem: string } {
  const trimmed = written.trim();
  if (!trimmed) return null;
  if (!/^[1-9]\d*$/.test(trimmed)) return { problem: `${name} takes a whole number of 1 or more; got "${trimmed}".` };
  return Number(trimmed);
}

function CandidateRow({
  candidate, isHybrid, showReliability, onOpen,
}: { candidate: CoverageCandidateRow; isHybrid: boolean; showReliability: boolean; onOpen: () => void }) {
  // A summary-card match quotes nothing: a draft must not be checked against a reader's reading.
  const onItsSummary = matchedOnItsSummary(candidate);
  const location = onItsSummary ? 'matched on its summary' : candidate.anchor;
  return (
    <li className="candidate-row">
      <span className={`citation ${candidate.cited ? 'citation-cited' : 'citation-uncited'}`}>{candidate.cited ? 'cited' : 'UNCITED'}</span>
      <span className="candidate-rank" aria-label={`Rank ${candidate.rank}`}>#{candidate.rank}</span>
      <div className="candidate-body">
        <div className="hit-head">
          <button type="button" className="stretched-button hit-title" onClick={onOpen}>{candidate.doc}</button>
          {location ? <span className="hit-anchor">{location}</span> : null}
          <CardStatusBadge status={candidate.status} />
          {candidate.confidential ? <ConfidentialMark /> : null}
          <span className="muted">[{categoryAsSpelledIn(candidate.doc)}]</span>
          {showReliability ? <ReliabilityRating reliability={candidate.reliability} /> : null}
        </div>
        {isHybrid ? <div className="hit-meta"><span>rankers: {candidate.matchedRankers.join(', ')}</span></div> : null}
        <ProvenanceNote image={candidate.image} reading={candidate.reading} />
        {onItsSummary ? null : <p className="hit-snippet">{candidate.snippet}</p>}
      </div>
    </li>
  );
}

function CoverageReport({
  report, askedForHybrid, showReliability, onOpen,
}: { report: CoverageResponse; askedForHybrid: boolean; showReliability: boolean; onOpen: (target: CardDialogTarget) => void }) {
  const isHybrid = report.ranking === 'hybrid';
  return (
    <section aria-labelledby="coverage-results-heading">
      <div className="results-summary">
        <div className="results-heading">
          <h2 id="coverage-results-heading">Coverage</h2>
          <span className="summary-line">
            {countOf(report.sectionCount, 'section')} against {countOf(report.documentsInScope, 'document')} in scope · {isHybrid ? 'hybrid' : 'lexical'} ranking
          </span>
        </div>
        {askedForHybrid && !isHybrid && report.fallback !== 'none' ? (
          <p className="summary-line">Hybrid was asked for and the ranking fell back to lexical: {FALLBACK_SENTENCES[report.fallback]}.</p>
        ) : null}
        {report.citedDocuments.length ? <p className="summary-line">cited in this draft: {report.citedDocuments.join(', ')}</p> : null}
      </div>
      <ol className="coverage-sections">
        {report.sections.map((section) => (
          <li key={section.index} className="panel">
            <div className="coverage-section-head">
              <span className="coverage-section-index">§{section.index + 1}</span>
              <span className="coverage-section-title">{section.heading ?? '(no heading)'}</span>
              <span className="muted">{section.characters.toLocaleString()} chars</span>
            </div>
            <p className="coverage-excerpt">{section.excerpt}</p>
            {section.candidates.length ? (
              <ul className="candidate-list">
                {section.candidates.map((candidate) => (
                  <CandidateRow
                    key={`${candidate.doc}#${candidate.anchor}#${candidate.ordinal}`}
                    candidate={candidate}
                    isHybrid={isHybrid}
                    showReliability={showReliability}
                    onOpen={() => onOpen({ documentPath: candidate.doc, cardPath: null })}
                  />
                ))}
              </ul>
            ) : <EmptyState>Nothing in the corpus came near this section.</EmptyState>}
          </li>
        ))}
      </ol>
      {report.documentsNotNear ? (
        <section className="panel" aria-labelledby="coverage-not-near-heading" style={{ marginTop: '12px' }}>
          <h3 id="coverage-not-near-heading" className="work-group-title">
            not near — {countOf(report.documentsNotNear.length, 'in-scope document')} no section came near
          </h3>
          {report.documentsNotNear.length ? (
            <div className="notice-paths" style={{ paddingLeft: 0 }}>
              {report.documentsNotNear.map((documentPath) => <span key={documentPath} className="path-code">{documentPath}</span>)}
            </div>
          ) : <EmptyState>Every document in the category came near a section.</EmptyState>}
        </section>
      ) : null}
      <p className="closing-line">{CANDIDATES_NOT_FINDINGS}</p>
    </section>
  );
}

/** "3 sections checked, 12 candidates, 4 uncited.", plus the far-off documents and any fallback, when relevant. */
export function coverageAnnouncementFor(report: CoverageResponse, request: CoverageRequest): string {
  const candidates = report.sections.flatMap((section) => section.candidates);
  const uncitedCount = candidates.filter((candidate) => !candidate.cited).length;
  const sentences = [`${countOf(report.sectionCount, 'section')} checked, ${countOf(candidates.length, 'candidate')}, ${uncitedCount.toLocaleString()} uncited.`];
  if (report.documentsNotNear) sentences.push(`No section came near ${countOf(report.documentsNotNear.length, 'in-scope document')}.`);
  if (request.hybrid && report.ranking !== 'hybrid' && report.fallback !== 'none') sentences.push(`Lexical ranking: ${FALLBACK_SENTENCES[report.fallback]}.`);
  return sentences.join(' ');
}

export function CoverageTab({ session }: TabProps) {
  const corpus = useCorpusPayload();
  const [draft, setDraft] = useState('');
  const [perSectionText, setPerSectionText] = useState('');
  const [depthText, setDepthText] = useState('');
  const [category, setCategory] = useState('');
  const [notNear, setNotNear] = useState(false);
  const [hybridChoice, setHybridChoice] = useState<boolean | null>(null);
  const [exchange, dispatch] = useReducer(answerExchangeAfter<CoverageRequest, CoverageResponse>, NOTHING_ASKED_YET);
  const { answered, error, waiting: checking } = exchange;
  const latestTicket = useRef(0);
  const [formProblem, setFormProblem] = useState<string | null>(null);
  const [cardTarget, setCardTarget] = useState<CardDialogTarget | null>(null);

  // Follows the session until the reader chooses.
  const hybrid = hybridChoice ?? session?.dense.state === 'ready';
  const categories = corpus.data?.categories.map((entry) => entry.category) ?? [];

  async function submit(formEvent: FormEvent<HTMLFormElement>): Promise<void> {
    formEvent.preventDefault();
    const perSection = wholeNumberOrNull(perSectionText, 'Per section');
    const depth = wholeNumberOrNull(depthText, 'Depth');
    const problem = [perSection, depth].find((value): value is { problem: string } => typeof value === 'object' && value !== null);
    if (problem) {
      setFormProblem(problem.problem);
      return;
    }
    setFormProblem(null);
    const coverageRequest: CoverageRequest = {
      text:       draft,
      perSection: perSection as number | null,
      depth:      depth as number | null,
      category:   category || null,
      notNear:    notNear && category !== '',
      hybrid,
    };
    latestTicket.current += 1;
    const ticket = latestTicket.current;
    dispatch({ kind: 'asked', ticket, question: coverageRequest });
    try {
      const answer = await checkCoverage(coverageRequest);
      dispatch({ kind: 'answered', ticket, answer });
    } catch (failure) {
      dispatch({ kind: 'failed', ticket, error: toApiError(failure) });
    }
  }

  return (
    <div className="tab-stack" style={{ gap: '0' }}>
      <form
        className="coverage-form"
        aria-label="Check a draft's coverage"
        onSubmit={(formEvent) => {
          void submit(formEvent);
        }}
      >
        <label className="field-label" htmlFor="coverage-draft">Draft or outline</label>
        <textarea
          id="coverage-draft"
          className="text-area"
          rows={12}
          placeholder="Paste a draft or an outline. Its Markdown headings split it into sections, and each section is searched on its own."
          value={draft}
          onChange={(changeEvent) => setDraft(changeEvent.target.value)}
        />
        <div className="coverage-options">
          <label className="field-inline">
            Per section
            <input
              className="number-input"
              inputMode="numeric"
              placeholder="default"
              value={perSectionText}
              onChange={(changeEvent) => setPerSectionText(changeEvent.target.value)}
            />
          </label>
          <label className="field-inline">
            Depth
            <input className="number-input" inputMode="numeric" placeholder="default" value={depthText} onChange={(changeEvent) => setDepthText(changeEvent.target.value)} />
          </label>
          <label className="field-inline">
            Category
            <select
              className="select"
              value={category}
              onChange={(changeEvent) => {
                setCategory(changeEvent.target.value);
                if (!changeEvent.target.value) setNotNear(false);
              }}
            >
              <option value="">All categories</option>
              {categories.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="checkbox" title={category ? undefined : 'Not near needs a category.'}>
            <input type="checkbox" checked={notNear && category !== ''} disabled={!category} onChange={(changeEvent) => setNotNear(changeEvent.target.checked)} />
            Not near
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={hybrid} onChange={(changeEvent) => setHybridChoice(changeEvent.target.checked)} />
            Hybrid
          </label>
          {/* `aria-disabled`, not `disabled`, to keep keyboard focus; refused here since Enter in a field clicks it too. */}
          <button
            type="submit"
            className="button button-primary"
            disabled={!draft.trim()}
            aria-disabled={checking || undefined}
            onClick={(clickEvent) => {
              if (checking) clickEvent.preventDefault();
            }}
          >
            {checking ? 'Checking…' : 'Check coverage'}
          </button>
        </div>
        <p className="field-hint">
          Not near lists the documents in the chosen category that no section came near. It needs a category: unscoped it names most of the corpus on
          any draft.
        </p>
        {formProblem ? <p className="inline-error" role="alert">{formProblem}</p> : null}
      </form>
      {/* Always mounted, so an answer changes the text of a live region that already exists. */}
      <p className="visually-hidden" role="status">{liveRegionTextOf(exchange, coverageAnnouncementFor)}</p>
      {error ? <div style={{ marginTop: '16px' }}><ErrorNotice error={error} /></div> : null}
      {checking && !answered ? <LoadingLine label="Reading the draft against the corpus…" /> : null}
      {answered ? (
        <CoverageReport
          report={answered.answer}
          askedForHybrid={answered.question.hybrid}
          showReliability={corpus.data?.reliabilityInUse ?? false}
          onOpen={setCardTarget}
        />
      ) : null}
      <CardDialog target={cardTarget} onClose={() => setCardTarget(null)} />
    </div>
  );
}
