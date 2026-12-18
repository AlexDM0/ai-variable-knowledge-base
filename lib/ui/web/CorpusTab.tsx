/**
 * The Corpus tab: `vkb status`'s figures as tiles, what changed since the review checkpoint, documents
 * per category, and the catalog of cards — a click opens the card dialog, a double click the document.
 * **Ignored files** lists the labels' ignored documents by filename alone, from the Labels tab's own tree.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent
} from 'react';
import type {
  CorpusCatalogEntry,
  CorpusCategoryCount,
  CorpusResponse,
  LabelStateResponse,
  LabelTreeNode,
  StatusFacts
} from '../Contracts';
import { getLabelState, getStatus }          from './Api';
import { CardDialog, type CardDialogTarget } from './CardDialog';
import { countOf, formatTimestamp }          from './Format';
import {
  Chip,
  ConfidentialMark,
  EmptyState,
  ErrorNotice,
  LoadingLine,
  OpenAttemptStatus,
  SectionHeading,
  useOpenInApplication
} from './SharedComponents';
import { useCorpusPayload }     from './SharedResources';
import { useApiResource }       from './UseApiResource';
import { useOperationFinished } from './UseOperation';

type Tone = 'ok' | 'warn' | 'bad' | null;

interface TileFigure {
  value:  string;
  label:  string;
  tone:   Tone;
  detail: string | null;
}

function corpusTiles(corpus: CorpusResponse, status: StatusFacts | null): TileFigure[] {
  const tiles: TileFigure[] = [
    {
      value:  corpus.activeDocuments.toLocaleString(),
      label:  'documents tracked',
      tone:   null,
      detail: corpus.documentsIgnoredByLabels ? `${corpus.documentsIgnoredByLabels.toLocaleString()} ignored by labels until the next sync` : null,
    },
    {
      value: corpus.catalog.length.toLocaleString(), label: 'summary cards', tone: null, detail: null
    },
    {
      value: corpus.pending.length.toLocaleString(), label: 'changes since the checkpoint', tone: corpus.pending.length ? 'warn' : 'ok', detail: null
    },
  ];
  if (!status) return tiles;
  const { cardsAwaitingProse, searchIndex } = status.figures;
  const awaiting = cardsAwaitingProse.withoutCard + cardsAwaitingProse.stubs + cardsAwaitingProse.stale;
  tiles.push({
    value:  awaiting.toLocaleString(),
    label:  'cards awaiting prose',
    tone:   awaiting ? 'warn' : 'ok',
    detail: awaiting ? `${cardsAwaitingProse.withoutCard} without a card · ${countOf(cardsAwaitingProse.stubs, 'stub')} · ${cardsAwaitingProse.stale} stale` : null,
  });
  tiles.push(searchIndex
    ? {
      value: searchIndex.chunkCount.toLocaleString(), label: 'search chunks', tone: null, detail: `built ${formatTimestamp(searchIndex.builtAt)}`
    }
    : {
      value: '—', label: 'no search index', tone: 'bad', detail: 'rebuild the index to search'
    });
  return tiles;
}

function Tiles({ tiles }: { tiles: TileFigure[] }) {
  return (
    <ul className="tiles" aria-label="Key figures">
      {tiles.map((tile) => (
        <li key={tile.label} className="tile">
          <span className={`tile-value${tile.tone ? ` tone-${tile.tone}` : ''}`}>{tile.value}</span>
          <span className="tile-label">{tile.label}</span>
          {tile.detail ? <span className="tile-detail">{tile.detail}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function CorpusMetaLine({ corpus, status }: { corpus: CorpusResponse; status: StatusFacts | null }) {
  const figures = status?.figures ?? null;
  return (
    <p className="meta-line">
      <span>Last sync <strong>{formatTimestamp(corpus.lastSync)}</strong></span>
      <span>Review checkpoint <strong>{corpus.sinceReview ? formatTimestamp(corpus.sinceReview) : 'not set'}</strong></span>
      {figures ? <span>Language <strong>{figures.contentLanguage}</strong></span> : null}
      {figures?.sourceLabels ? <span>Labels <strong>{figures.sourceLabels.mode}</strong></span> : null}
      {figures?.reliability ? (
        <span>Ratings <strong>{figures.reliability.mode}, {figures.reliability.rated} rated, {figures.reliability.unrated} unrated</strong></span>
      ) : null}
    </p>
  );
}

function PendingChanges({ corpus, onOpenDocument }: { corpus: CorpusResponse; onOpenDocument: (documentPath: string) => void }) {
  if (!corpus.pending.length) {
    return <EmptyState>No changes since {corpus.sinceReview ? formatTimestamp(corpus.sinceReview) : 'the start'}. ✔</EmptyState>;
  }
  return (
    <ul className="event-list">
      {corpus.pending.map((event, index) => (
        <li key={`${event.path}#${index}`} className="event-row">
          <span className={`event-type event-type-${event.type}`}>{event.type}</span>
          <span className="event-path">
            {event.old_path ? `${event.old_path} → ` : null}
            {event.type === 'deleted' ? event.path : <button type="button" className="link-button" onClick={() => onOpenDocument(event.path)}>{event.path}</button>}
            {event.version !== undefined && event.version > 1 ? <span className="muted"> (v{event.version})</span> : null}
          </span>
          <span className="event-state">
            {event.type === 'deleted' ? '' : `extraction ${event.extraction ? '✔' : '✘'} · card ${event.card ? '✔' : '✘'}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function CategoryBars({ categories }: { categories: CorpusCategoryCount[] }) {
  if (!categories.length) return <EmptyState>No card has been filed under a category yet.</EmptyState>;
  const largest = Math.max(1, ...categories.map((category) => category.documentCount));
  return (
    <ul className="category-bars">
      {categories.map((category) => (
        <li key={category.category} className="category-row">
          <span className="category-name" title={category.category}>{category.category}</span>
          <span className="category-bar" aria-hidden="true">
            <span className="category-fill" style={{ width: `${(category.documentCount / largest) * 100}%` }} />
          </span>
          <span className="category-count">{category.documentCount.toLocaleString()}</span>
        </li>
      ))}
    </ul>
  );
}

/** What the chips filter on: `current (superseded in May)` is a current card. */
function statusWordOf(entry: CorpusCatalogEntry): string {
  return entry.status.split('(')[0]?.trim() || 'unknown';
}

/**
 * One badge per distinct kind in `type` (`presentation (pptx); spreadsheet (xlsx)`), without the
 * extension. Split on `; ` before cutting at the parenthesis, or a bundled card shows only its first kind.
 */
function documentKindsOf(entry: CorpusCatalogEntry): string[] {
  const kinds = entry.type.split(';').map((kind) => (kind.split('(')[0] ?? '').trim()).filter((kind) => kind !== '');
  return [...new Set(kinds)];
}

/**
 * The dialog a click opens is modal and would catch the second click, so a first click waits this long.
 * A keyboard activation (`detail` 0) opens at once.
 */
const DOUBLE_CLICK_WINDOW_MILLISECONDS = 300;

function useSingleOrDoubleClick(onSingleClick: () => void, onDoubleClick: () => void): (clickEvent: MouseEvent<HTMLButtonElement>) => void {
  const pendingSingleClick = useRef<number | null>(null);
  useEffect(() => () => {
    if (pendingSingleClick.current !== null) window.clearTimeout(pendingSingleClick.current);
  }, []);
  return (clickEvent) => {
    if (pendingSingleClick.current !== null) {
      window.clearTimeout(pendingSingleClick.current);
      pendingSingleClick.current = null;
    }
    if (clickEvent.detail === 0) {
      onSingleClick();
    } else if (clickEvent.detail === 1) {
      pendingSingleClick.current = window.setTimeout(() => {
        pendingSingleClick.current = null;
        onSingleClick();
      }, DOUBLE_CLICK_WINDOW_MILLISECONDS);
    } else if (clickEvent.detail === 2) {
      onDoubleClick();
    }
  };
}

/** In the tree's own display order. */
function ignoredDocumentPathsOf(labelState: LabelStateResponse): string[] {
  const ignoredDocumentPaths: string[] = [];
  const pendingNodes: LabelTreeNode[] = [...labelState.tree].reverse();
  while (pendingNodes.length) {
    const node = pendingNodes.pop()!;
    if (node.isDirectory) pendingNodes.push(...[...node.children].reverse());
    else if (node.effectiveLabel === 'ignored') ignoredDocumentPaths.push(node.relativePath);
  }
  return ignoredDocumentPaths;
}

function fileNameOf(documentPath: string): string {
  return documentPath.split('/').pop() || documentPath;
}

/** The rule `buildCatalog` in `lib/ui/CorpusPayload.ts` reads off a card's path, so a chip narrows both alike. */
function catalogCategoryOf(documentPath: string): string {
  const pathSegments = documentPath.split('/');
  return pathSegments.length > 1 && pathSegments[0] ? pathSegments[0] : 'other';
}

/** A double click opens the first document the card rests on, as the dialog lists them. */
function CatalogCard({ entry, onOpenCard }: { entry: CorpusCatalogEntry; onOpenCard: (entry: CorpusCatalogEntry) => void }) {
  const primaryDocumentPath = entry.sources[0] ?? null;
  const { attempt, open } = useOpenInApplication(primaryDocumentPath ?? '');
  const handleClick = useSingleOrDoubleClick(
    () => onOpenCard(entry),
    () => {
      if (primaryDocumentPath !== null) void open();
    },
  );
  return (
    <li className="catalog-card">
      <button
        type="button"
        className="stretched-button catalog-card-title"
        title={primaryDocumentPath ? 'Click for the card, double-click to open the document' : undefined}
        aria-busy={attempt.kind === 'opening'}
        onClick={handleClick}
      >
        {entry.title || entry.card}
      </button>
      {entry.purpose ? <p className="catalog-card-purpose">{entry.purpose}</p> : <p className="catalog-card-purpose muted">No purpose written yet.</p>}
      <div className="badges">
        <span className="badge">{entry.category}</span>
        <span className={`badge badge-status-${statusWordOf(entry)}`}>{statusWordOf(entry)}</span>
        {documentKindsOf(entry).map((kind) => <span key={kind} className="badge">{kind}</span>)}
        {entry.date ? <span className="badge">{entry.date.split('(')[0]?.trim()}</span> : null}
        {entry.confidential ? <ConfidentialMark /> : null}
      </div>
      <OpenAttemptStatus attempt={attempt} />
    </li>
  );
}

function IgnoredDocumentCard({ documentPath, onOpenDocument }: { documentPath: string; onOpenDocument: (documentPath: string) => void }) {
  const { attempt, open } = useOpenInApplication(documentPath);
  const handleClick = useSingleOrDoubleClick(() => onOpenDocument(documentPath), () => void open());
  return (
    <li className="catalog-card catalog-card-ignored">
      <button
        type="button"
        className="stretched-button catalog-card-title"
        title={`${documentPath} — ignored by labels. Click for its facts, double-click to open it`}
        aria-label={`${fileNameOf(documentPath)}, ignored by labels`}
        aria-busy={attempt.kind === 'opening'}
        onClick={handleClick}
      >
        {fileNameOf(documentPath)}
      </button>
      <OpenAttemptStatus attempt={attempt} />
    </li>
  );
}

function Catalog({ catalog, onOpenCard, onOpenIgnoredDocument }: {
  catalog:               CorpusCatalogEntry[];
  onOpenCard:            (entry: CorpusCatalogEntry) => void;
  onOpenIgnoredDocument: (documentPath: string) => void;
}) {
  const [filterText, setFilterText] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confidentialOnly, setConfidentialOnly] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  const ignoredDocuments = useApiResource(
    () => (showIgnored ? getLabelState().then(ignoredDocumentPathsOf) : Promise.resolve(null)),
    [showIgnored],
  );
  useOperationFinished(() => {
    if (showIgnored) ignoredDocuments.reload();
  });
  const ignoredDocumentPaths = showIgnored ? ignoredDocuments.data : null;
  const categories = useMemo(() => [...new Set(catalog.map((entry) => entry.category))].sort((a, b) => a.localeCompare(b)), [catalog]);
  const statuses = useMemo(() => [...new Set(catalog.map(statusWordOf))].sort(), [catalog]);
  const needle = filterText.trim().toLowerCase();
  const visible = useMemo(() => catalog.filter((entry) => (category === null || entry.category === category)
      && (status === null || statusWordOf(entry) === status)
      && (!confidentialOnly || entry.confidential)
      && (!needle || `${entry.title}\n${entry.purpose}\n${entry.sources.join('\n')}\n${entry.card}`.toLowerCase().includes(needle))),
  [catalog, category, status, confidentialOnly, needle]);
  // No card, so no status and no confidential mark: either filter leaves it out.
  const visibleIgnored = useMemo(() => (ignoredDocumentPaths ?? []).filter((documentPath) => status === null
      && !confidentialOnly
      && (category === null || catalogCategoryOf(documentPath) === category)
      && (!needle || documentPath.toLowerCase().includes(needle))), [ignoredDocumentPaths, category, status, confidentialOnly, needle]);

  const cardDetail = visible.length === catalog.length ? countOf(catalog.length, 'card') : `${visible.length.toLocaleString()} of ${countOf(catalog.length, 'card')}`;
  const ignoredDetail = ignoredDocumentPaths === null
    ? null
    : visibleIgnored.length === ignoredDocumentPaths.length
      ? countOf(ignoredDocumentPaths.length, 'ignored file')
      : `${visibleIgnored.length.toLocaleString()} of ${countOf(ignoredDocumentPaths.length, 'ignored file')}`;

  return (
    <section aria-labelledby="catalog-heading">
      <SectionHeading
        id="catalog-heading"
        title="Catalog"
        detail={ignoredDetail ? `${cardDetail} · ${ignoredDetail}` : cardDetail}
      />
      <div className="filter-bar">
        <input
          type="search"
          className="text-input"
          placeholder="Filter by title, purpose or path"
          aria-label="Filter the catalog"
          value={filterText}
          onChange={(changeEvent) => setFilterText(changeEvent.target.value)}
        />
        <div className="chip-group" role="group" aria-label="Category">
          {categories.map((name) => (
            <Chip key={name} pressed={category === name} onToggle={() => setCategory(category === name ? null : name)}>{name}</Chip>
          ))}
        </div>
        <div className="chip-group" role="group" aria-label="Status">
          {statuses.map((name) => (
            <Chip key={name} pressed={status === name} onToggle={() => setStatus(status === name ? null : name)}>{name}</Chip>
          ))}
          <Chip pressed={confidentialOnly} onToggle={() => setConfidentialOnly(!confidentialOnly)}>🔒 confidential</Chip>
        </div>
        <div className="chip-group" role="group" aria-label="Ignored files">
          <Chip pressed={showIgnored} onToggle={() => setShowIgnored(!showIgnored)}>ignored files</Chip>
        </div>
      </div>
      {showIgnored && ignoredDocuments.loading && !ignoredDocuments.data ? <LoadingLine label="Reading which files the labels ignore…" /> : null}
      {showIgnored && ignoredDocuments.error ? <ErrorNotice error={ignoredDocuments.error} onRetry={ignoredDocuments.reload} /> : null}
      {visible.length || visibleIgnored.length ? (
        <ul className="card-grid">
          {visible.map((entry) => <CatalogCard key={entry.card} entry={entry} onOpenCard={onOpenCard} />)}
          {visibleIgnored.map((documentPath) => <IgnoredDocumentCard key={`ignored:${documentPath}`} documentPath={documentPath} onOpenDocument={onOpenIgnoredDocument} />)}
        </ul>
      ) : (
        <EmptyState>
          {catalog.length || ignoredDocumentPaths?.length ? 'Nothing matches these filters.' : 'No cards yet — the worklist says which documents are waiting for one.'}
        </EmptyState>
      )}
    </section>
  );
}

export function CorpusTab() {
  const corpus = useCorpusPayload();
  const status = useApiResource(getStatus, []);
  useOperationFinished(() => status.reload());
  const [cardTarget, setCardTarget] = useState<CardDialogTarget | null>(null);

  if (!corpus.data) return corpus.error ? <ErrorNotice error={corpus.error} onRetry={corpus.reload} /> : <LoadingLine label="Reading the corpus…" />;
  const corpusData = corpus.data;

  return (
    <div className="tab-stack">
      <section aria-label="Key figures" className="tab-stack" style={{ gap: '10px' }}>
        <Tiles tiles={corpusTiles(corpusData, status.data)} />
        <CorpusMetaLine corpus={corpusData} status={status.data} />
        {status.error ? <ErrorNotice error={status.error} onRetry={status.reload} /> : null}
      </section>
      <div className="split">
        <section className="panel" aria-labelledby="pending-heading">
          <SectionHeading id="pending-heading" title="Since the checkpoint" detail={countOf(corpusData.pending.length, 'change')} />
          <PendingChanges corpus={corpusData} onOpenDocument={(documentPath) => setCardTarget({ documentPath, cardPath: null })} />
        </section>
        <section className="panel" aria-labelledby="categories-heading">
          <SectionHeading id="categories-heading" title="Documents per category" detail={countOf(corpusData.categories.length, 'category', 'categories')} />
          <CategoryBars categories={corpusData.categories} />
        </section>
      </div>
      <Catalog
        catalog={corpusData.catalog}
        onOpenCard={(entry) => setCardTarget({ documentPath: null, cardPath: entry.card })}
        onOpenIgnoredDocument={(documentPath) => setCardTarget({ documentPath, cardPath: null, ignoredByLabels: true })}
      />
      <CardDialog target={cardTarget} onClose={() => setCardTarget(null)} />
    </div>
  );
}
