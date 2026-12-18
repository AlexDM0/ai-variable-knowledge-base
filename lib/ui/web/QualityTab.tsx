/**
 * The Quality tab: `vkb lint`'s findings and exit code, `vkb status`'s five notices, and Re-extract
 * everything and Render this document. Every notice is shown, clear or not, so the tab reads as a
 * checklist; where the page can apply the remedy, the notice carries it.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import type {
  LintReport,
  OperationName,
  StatusFacts,
  StatusNotices
} from '../Contracts';
import {
  getLint,
  getStatus,
  toApiError,
  type ApiError
} from './Api';
import { FindingList, findingRowFactsOf } from './FindingList';
import { countOf, formatPercentage }      from './Format';
import {
  Chip,
  ConfirmButton,
  EmptyState,
  ErrorNotice,
  LoadingLine,
  SectionHeading
} from './SharedComponents';
import { useCorpusPayload }                                     from './SharedResources';
import type { TabProps }                                        from './TabNavigation';
import { useApiResource, type ApiResource }                     from './UseApiResource';
import { OPERATION_TITLES, useOperation, useOperationFinished } from './UseOperation';

/** As `vkb status` stops at five. */
const PATHS_SHOWN = 5;

function PathList({ paths }: { paths: readonly string[] }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? paths : paths.slice(0, PATHS_SHOWN);
  return (
    <div className="notice-paths">
      {shown.map((documentPath) => <span key={documentPath} className="path-code">{documentPath}</span>)}
      {paths.length > PATHS_SHOWN ? (
        <button type="button" className="link-button muted" style={{ fontSize: '11.5px' }} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show fewer' : `…and ${paths.length - PATHS_SHOWN} more`}
        </button>
      ) : null}
    </div>
  );
}

function LintSection({ lint, onScope }: { lint: ApiResource<LintReport>; onScope: (subfolder: string | null) => void }) {
  const [subfolderText, setSubfolderText] = useState('');
  const [showErrors, setShowErrors] = useState(true);
  const [showWarnings, setShowWarnings] = useState(true);
  const report = lint.data;
  const errorCount = report ? report.findings.filter((finding) => finding.severity === 'error').length : 0;
  const warningCount = report ? report.findings.length - errorCount : 0;
  const visible = report
    ? report.findings.filter((finding) => (finding.severity === 'error' ? showErrors : showWarnings)).map(findingRowFactsOf)
    : [];

  function scope(formEvent: FormEvent<HTMLFormElement>): void {
    formEvent.preventDefault();
    onScope(subfolderText.trim() || null);
  }

  return (
    <section className="panel" aria-labelledby="lint-heading">
      <SectionHeading
        id="lint-heading"
        title="Card lint"
        detail={report ? `${countOf(report.cardCount, 'card')} · ${countOf(errorCount, 'error')} · ${countOf(warningCount, 'warning')}` : null}
      >
        {report ? (
          <span className={`exit-code ${report.exitCode ? 'exit-code-failing' : 'exit-code-clean'}`}>vkb lint would exit {report.exitCode}</span>
        ) : null}
      </SectionHeading>
      <div className="filter-bar">
        <form className="action-controls" onSubmit={scope} aria-label="Lint scope">
          <label className="visually-hidden" htmlFor="lint-subfolder">Subfolder of the summaries to lint</label>
          <input
            id="lint-subfolder"
            className="text-input"
            placeholder="A subfolder, or empty for the whole corpus"
            value={subfolderText}
            onChange={(changeEvent) => setSubfolderText(changeEvent.target.value)}
          />
          <button type="submit" className="button button-small">Lint</button>
        </form>
        {report ? (
          <div className="chip-group" role="group" aria-label="Severity">
            <Chip pressed={showErrors} onToggle={() => setShowErrors(!showErrors)}>Errors ({errorCount})</Chip>
            <Chip pressed={showWarnings} onToggle={() => setShowWarnings(!showWarnings)}>Warnings ({warningCount})</Chip>
          </div>
        ) : null}
      </div>
      {lint.error ? <ErrorNotice error={lint.error} onRetry={lint.reload} /> : null}
      {!report && lint.loading ? <LoadingLine label="Linting the cards…" /> : null}
      {report && report.findings.length === 0 ? <EmptyState>No findings. ✔</EmptyState> : null}
      {report && report.findings.length > 0 && visible.length === 0 ? <EmptyState>Every finding is filtered out.</EmptyState> : null}
      {visible.length ? <FindingList rows={visible} label="Lint findings" /> : null}
      {report && report.extractionCoverageGaps === null ? (
        <p className="field-hint" style={{ marginTop: '8px' }}>A scoped run does not check the extraction gap; it is corpus-wide, and listed below.</p>
      ) : null}
    </section>
  );
}

function NoticeItem({
  name, attention, children, actions,
}: { name: string; attention: boolean; children: ReactNode; actions?: ReactNode }) {
  return (
    <li className="notice-item">
      <span className={`notice-marker ${attention ? 'tone-warn' : 'tone-ok'}`} aria-hidden="true">{attention ? '!' : '✔'}</span>
      <span className="notice-name">
        {name}
        <span className="visually-hidden">{attention ? ', needs attention' : ', clear'}</span>
      </span>
      <div className="notice-text">{children}</div>
      <div className="notice-actions">{actions}</div>
    </li>
  );
}

interface NoticeActions {
  showTab:          TabProps['showTab'];
  startIndex:       () => void;
  startExtractAll:  () => void;
  operationRunning: boolean;
}

function LanguageNotice({ notices, actions }: { notices: StatusNotices; actions: NoticeActions }) {
  const suggestion = notices.languageSuggestion;
  if (!suggestion) return <NoticeItem name="Language" attention={false}>The extracted text matches the configured content language.</NoticeItem>;
  return (
    <NoticeItem
      name="Language"
      attention
      actions={<button type="button" className="button button-small" onClick={() => actions.showTab('config')}>Open Config</button>}
    >
      <p>
        The extracted text looks like &quot;{suggestion.detected}&quot; ({suggestion.detected} {formatPercentage(suggestion.detectedRatio)} vs{' '}
        {suggestion.configured} {formatPercentage(suggestion.configuredRatio)} stopword hits).
      </p>
      <p>If that is right, set <code>content_language</code> to <code>{suggestion.detected}</code>.</p>
    </NoticeItem>
  );
}

function ExtractionGapNotice({ notices }: { notices: StatusNotices }) {
  const total = notices.extractionGaps.reduce((sum, gap) => sum + gap.documentPaths.length, 0);
  if (!total) return <NoticeItem name="Extraction gap" attention={false}>Every document holds text an extractor reads.</NoticeItem>;
  return (
    <NoticeItem name="Extraction gap" attention>
      <p>{countOf(total, 'document')} {total === 1 ? 'holds text no extractor reads, so it is' : 'hold text no extractor reads, so they are'} absent from search:</p>
      {notices.extractionGaps.map((gap) => (
        <div key={gap.extension}>
          <p><code>{gap.extension}</code> ×{gap.documentPaths.length} — {gap.reason}</p>
          <PathList paths={gap.documentPaths} />
        </div>
      ))}
    </NoticeItem>
  );
}

function ImagesNotice({ notices, actions }: { notices: StatusNotices; actions: NoticeActions }) {
  const images = notices.imageReadings;
  const total = images ? images.awaitingDecision.length + images.awaitingRead.length + images.stale.length : 0;
  if (!images || !total) {
    return <NoticeItem name="Images" attention={false}>{images ? `Every image is read (${images.read}).` : 'No image is waiting on a decision or a read.'}</NoticeItem>;
  }
  return (
    <NoticeItem
      name="Images"
      attention
      actions={images.awaitingDecision.length ? <button type="button" className="button button-small" onClick={() => actions.showTab('labels')}>Open Labels</button> : null}
    >
      <p>{total} of {total + images.read} hold content nothing has read yet — an image has no text layer to extract.</p>
      {images.awaitingDecision.length ? (
        <div>
          <p>{images.awaitingDecision.length} awaiting a read decision — nobody has labelled the file itself, so nothing may read it. Settle each in the Labels tab.</p>
          <PathList paths={images.awaitingDecision} />
        </div>
      ) : null}
      {images.awaitingRead.length ? (
        <div>
          <p>
            {images.awaitingRead.length} labelled <code>data</code> and not yet read. Read each, then store what you wrote:{' '}
            <code>vkb extract fill &quot;&lt;relpath&gt;&quot;</code>.
          </p>
          <PathList paths={images.awaitingRead} />
        </div>
      ) : null}
      {images.stale.length ? (
        <div>
          <p>{images.stale.length} read against bytes the image no longer has — read again and re-run <code>vkb extract fill</code>.</p>
          <PathList paths={images.stale} />
        </div>
      ) : null}
    </NoticeItem>
  );
}

function OutdatedExtractionsNotice({ notices, actions }: { notices: StatusNotices; actions: NoticeActions }) {
  const outdated = notices.outdatedExtractions;
  if (!outdated) return <NoticeItem name="Extractions" attention={false}>Every extraction is from the current extractor.</NoticeItem>;
  return (
    <NoticeItem
      name="Extractions"
      attention
      actions={(
        <ConfirmButton
          label="Re-extract everything"
          confirmLabel="Re-extract"
          prompt="Re-extract every document now?"
          disabled={actions.operationRunning}
          onConfirm={actions.startExtractAll}
        />
      )}
    >
      <p>
        {outdated.outdated} of {outdated.current + outdated.outdated} predate the current extractor (v{outdated.extractorVersion}) — no reading-order
        fix, ranked layout-risk flags, structured tables or pre-rendered pages.
      </p>
      <p>Redo them once, now rather than as documents trickle in. It changes no version, writes no changelog entry and touches no card.</p>
    </NoticeItem>
  );
}

function DenseIndexNoticeItem({ notices, actions }: { notices: StatusNotices; actions: NoticeActions }) {
  const notice = notices.denseIndex;
  const openConfig = <button type="button" className="button button-small" onClick={() => actions.showTab('config')}>Open Config</button>;
  if (!notice) {
    return <NoticeItem name="Dense index" attention={false}>Dense retrieval is off for this corpus, or there is no search index to measure it against.</NoticeItem>;
  }
  if (notice.state === 'built') {
    const complete = notice.embeddedChunks === notice.totalChunks;
    return (
      <NoticeItem name="Dense index" attention={!complete}>
        Built — {notice.embeddedChunks.toLocaleString()} of {notice.totalChunks.toLocaleString()} chunks ({notice.model}).
      </NoticeItem>
    );
  }
  if (notice.state === 'not-built') {
    return (
      <NoticeItem
        name="Dense index"
        attention
        actions={<button type="button" className="button button-small" disabled={actions.operationRunning} onClick={actions.startIndex}>Rebuild the index</button>}
      >
        Not built for this index — a hybrid search falls back to lexical.
      </NoticeItem>
    );
  }
  if (notice.state === 'tool-missing') {
    return <NoticeItem name="Dense index" attention>Not built — llama-server is not installed, so nothing can embed. Install it: <code>{notice.installHint}</code></NoticeItem>;
  }
  if (notice.state === 'model-missing') {
    return <NoticeItem name="Dense index" attention actions={openConfig}>Not built — the {notice.model} model is not downloaded. Install it in the Config tab.</NoticeItem>;
  }
  return (
    <NoticeItem name="Dense index" attention actions={openConfig}>
      This corpus is configured for &quot;{notice.configuredModel}&quot;, which is not a model vkb has. Set <code>embedding_model</code> in the Config tab.
    </NoticeItem>
  );
}

function NoticesSection({ status, actions }: { status: ApiResource<StatusFacts>; actions: NoticeActions }) {
  const notices = status.data?.notices ?? null;
  const attentionCount = notices
    ? [
      notices.languageSuggestion !== null,
      notices.extractionGaps.length > 0,
      notices.imageReadings !== null && notices.imageReadings.awaitingDecision.length + notices.imageReadings.awaitingRead.length + notices.imageReadings.stale.length > 0,
      notices.outdatedExtractions !== null,
      notices.denseIndex !== null && !(notices.denseIndex.state === 'built' && notices.denseIndex.embeddedChunks === notices.denseIndex.totalChunks),
    ].filter(Boolean).length
    : 0;
  return (
    <section className="panel" aria-labelledby="notices-heading">
      <SectionHeading id="notices-heading" title="Corpus notices" detail={notices ? (attentionCount ? `${attentionCount} of 5 need attention` : 'all clear') : null} />
      {status.error ? <ErrorNotice error={status.error} onRetry={status.reload} /> : null}
      {!notices && status.loading ? <LoadingLine label="Reading the corpus's state…" /> : null}
      {notices ? (
        <ul className="notice-list">
          <LanguageNotice notices={notices} actions={actions} />
          <ExtractionGapNotice notices={notices} />
          <ImagesNotice notices={notices} actions={actions} />
          <OutdatedExtractionsNotice notices={notices} actions={actions} />
          <DenseIndexNoticeItem notices={notices} actions={actions} />
        </ul>
      ) : null}
    </section>
  );
}

function OperationLine({ names }: { names: readonly OperationName[] }) {
  const { state } = useOperation();
  if (!state || state.name === null || !names.includes(state.name)) return null;
  if (state.running) {
    const counter = state.completed !== null && state.total !== null ? ` — ${state.completed} of ${state.total}` : '';
    return <p className="operation-line" role="status">{OPERATION_TITLES[state.name]}: {state.stage ?? 'starting'}{counter}</p>;
  }
  if (!state.outcome) return null;
  return (
    <p className={`operation-line ${state.outcome.ok ? 'tone-ok' : 'tone-bad'}`} role="status">
      {OPERATION_TITLES[state.name]}: {state.outcome.ok ? state.outcome.summary : state.outcome.error}
    </p>
  );
}

function ExtractionActions({ startError, onStart }: { startError: ApiError | null; onStart: (start: () => Promise<unknown>) => void }) {
  const operation = useOperation();
  const corpus = useCorpusPayload();
  const [renderPath, setRenderPath] = useState('');
  const knownDocuments = [...new Set((corpus.data?.catalog ?? []).flatMap((entry) => entry.sources))].sort((a, b) => a.localeCompare(b));

  function render(formEvent: FormEvent<HTMLFormElement>): void {
    formEvent.preventDefault();
    const documentPath = renderPath.trim();
    if (!documentPath) return;
    onStart(() => operation.startRender(documentPath));
  }

  return (
    <section className="panel" aria-labelledby="extraction-actions-heading">
      <SectionHeading id="extraction-actions-heading" title="Extraction and rendering" />
      <div className="action-row">
        <div className="action-text">
          <h3>Re-extract everything</h3>
          <p>
            <code>vkb extract --all</code>: every document&apos;s text and sidecar redone and its pages pre-rendered. It changes no version, writes no
            changelog entry and touches no card — and on a large corpus it takes a while.
          </p>
        </div>
        <div className="action-controls">
          <ConfirmButton
            label="Re-extract everything"
            confirmLabel="Re-extract"
            prompt="Re-extract every document now?"
            disabled={operation.isRunning}
            onConfirm={() => onStart(operation.startExtractAll)}
          />
        </div>
      </div>
      <form className="action-row" onSubmit={render} aria-labelledby="render-heading">
        <div className="action-text">
          <h3 id="render-heading"><label htmlFor="render-path">Render this document</label></h3>
          <p><code>vkb render</code>: the document&apos;s pages as images, the way a verifier sees them. A path inside the working copy, as the catalog spells it.</p>
        </div>
        <div className="action-controls">
          <input
            id="render-path"
            className="text-input"
            list="render-path-options"
            placeholder="Folder/Document.pptx"
            autoComplete="off"
            value={renderPath}
            onChange={(changeEvent) => setRenderPath(changeEvent.target.value)}
          />
          <datalist id="render-path-options">
            {knownDocuments.map((documentPath) => <option key={documentPath} value={documentPath} />)}
          </datalist>
          <button type="submit" className="button" disabled={!renderPath.trim() || operation.isRunning}>Render</button>
        </div>
      </form>
      {startError ? <ErrorNotice error={startError} /> : null}
      <OperationLine names={['extract-all', 'render']} />
    </section>
  );
}

export function QualityTab({ showTab }: TabProps) {
  const [subfolder, setSubfolder] = useState<string | null>(null);
  const lint = useApiResource(() => getLint(subfolder), [subfolder]);
  const status = useApiResource(getStatus, []);
  const operation = useOperation();
  const [startError, setStartError] = useState<ApiError | null>(null);
  useOperationFinished(() => {
    lint.reload();
    status.reload();
  });

  function startOperation(start: () => Promise<unknown>): void {
    setStartError(null);
    start().catch((failure: unknown) => setStartError(toApiError(failure)));
  }

  const actions: NoticeActions = {
    showTab,
    startIndex:       () => startOperation(operation.startIndex),
    startExtractAll:  () => startOperation(operation.startExtractAll),
    operationRunning: operation.isRunning,
  };

  return (
    <div className="tab-stack" style={{ gap: '16px' }}>
      <LintSection lint={lint} onScope={setSubfolder} />
      <NoticesSection status={status} actions={actions} />
      <ExtractionActions startError={startError} onStart={startOperation} />
    </div>
  );
}
