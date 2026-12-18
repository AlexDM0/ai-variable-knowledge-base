/**
 * The card dialog: a card as its catalog entry renders it, and each document it rests on with its
 * `vkb doc` facts and **Open in application**. A document no card describes still opens. Focus goes
 * back to the opener on close, which not every browser does for a native dialog.
 */
import {
  useEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import type { CorpusCatalogEntry, DocumentFactsDocument, ResolvedReliabilityFacts } from '../Contracts';
import { getDocumentFacts }                                                         from './Api';
import { CardMarkdown }                                                             from './CardMarkdown';
import { countOf, formatBytes, formatTimestamp }                                    from './Format';
import { ReliabilityRating }                                                        from './ResultRowParts';
import { ConfidentialMark, LoadingLine, OpenInApplicationButton }                   from './SharedComponents';
import { useCorpusPayload }                                                         from './SharedResources';
import { useApiResource }                                                           from './UseApiResource';

export interface CardDialogTarget {
  /** Null when opened from a catalog card. */
  documentPath:     string | null;
  /** KB-relative. */
  cardPath:         string | null;
  /** vkb keeps no card for the document, and the dialog says why. */
  ignoredByLabels?: boolean;
}

/** Authors type paths with any composition and case. */
export function documentKeyOf(documentPath: string): string {
  return documentPath.normalize('NFC').toLowerCase();
}

/** By card path first, else the first card resting on the document. */
export function catalogEntryFor(catalog: readonly CorpusCatalogEntry[], target: CardDialogTarget): CorpusCatalogEntry | null {
  if (target.cardPath !== null) {
    const byCard = catalog.find((entry) => entry.card === target.cardPath);
    if (byCard) return byCard;
  }
  if (target.documentPath === null) return null;
  const documentKey = documentKeyOf(target.documentPath);
  return catalog.find((entry) => entry.sources.some((source) => documentKeyOf(source) === documentKey)) ?? null;
}

export function confidentialDocumentKeysOf(catalog: readonly CorpusCatalogEntry[]): Set<string> {
  const keys = new Set<string>();
  for (const entry of catalog) {
    if (!entry.confidential) continue;
    for (const source of entry.sources) keys.add(documentKeyOf(source));
  }
  return keys;
}

export function isConfidentialDocument(keys: ReadonlySet<string>, documentPath: string): boolean {
  return keys.has(documentKeyOf(documentPath));
}

function describeRatingRoute(reliability: ResolvedReliabilityFacts): string {
  if (reliability.route === 'exact') return 'rated on this document';
  if (reliability.route === 'inherited') return reliability.viaPath ? `inherited from ${reliability.viaPath}` : 'inherited';
  return 'the mode default';
}

function DocumentFactsLine({ facts, showReliability }: { facts: DocumentFactsDocument; showReliability: boolean }) {
  const parts: ReactNode[] = [];
  const { manifest } = facts;
  if (manifest) {
    parts.push(<span key="version">v{manifest.version}{manifest.status === 'deleted' ? ', deleted from the source' : ''}</span>);
    parts.push(<span key="size">{formatBytes(manifest.size)}</span>);
    parts.push(<span key="hash" title={`sha256 ${manifest.sha256}`}>sha256 {manifest.sha256.slice(0, 12)}</span>);
  } else {
    parts.push(<span key="manifest">not in the manifest</span>);
  }
  const latestHistoryEntry = facts.history.at(-1);
  if (latestHistoryEntry) {
    // Destructured so `lib/DocumentedPaths.spec.ts` does not read a property access as a file name.
    const { type: latestEventType, ts: latestEventTimestamp } = latestHistoryEntry;
    parts.push(<span key="history">{countOf(facts.history.length, 'event')}, last {latestEventType} {formatTimestamp(latestEventTimestamp)}</span>);
  }
  if (showReliability) {
    parts.push(
      <span key="reliability">
        <ReliabilityRating reliability={facts.reliability.reliability} /> {describeRatingRoute(facts.reliability)}
      </span>,
    );
  }
  if (facts.card && facts.card.staleAgainstVersion !== null) parts.push(<span key="stale" className="tone-warn">card is behind v{facts.card.staleAgainstVersion}</span>);
  if (facts.imageRead) parts.push(<span key="image">{facts.imageRead.labelDescription}</span>);
  return <p className="document-facts">{parts}</p>;
}

function DocumentRow({ documentPath, showReliability }: { documentPath: string; showReliability: boolean }) {
  const facts = useApiResource(() => getDocumentFacts(documentPath), [documentPath]);
  return (
    <li className="document-row">
      <div className="document-row-main">
        <span className="document-path">{documentPath}</span>
        <OpenInApplicationButton documentPath={documentPath} />
      </div>
      {facts.data ? <DocumentFactsLine facts={facts.data} showReliability={showReliability} /> : null}
      {!facts.data && facts.loading ? <p className="document-facts">Reading what vkb knows about it…</p> : null}
      {facts.error ? <p className="document-facts inline-error">{facts.error.message}</p> : null}
    </li>
  );
}

const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function CardDialog({ target, onClose }: { target: CardDialogTarget | null; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusTo = useRef<HTMLElement | null>(null);
  const corpus = useCorpusPayload();
  const entry = target && corpus.data ? catalogEntryFor(corpus.data.catalog, target) : null;
  const documentPaths = entry ? entry.sources : target?.documentPath ? [target.documentPath] : [];
  const showReliability = corpus.data?.reliabilityInUse ?? false;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (target && !dialog.open) {
      returnFocusTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      const body = dialog.querySelector('.dialog-body');
      if (body) body.scrollTop = 0;
    } else if (!target && dialog.open) {
      dialog.close();
    }
  }, [target]);

  function handleClose(): void {
    const opener = returnFocusTo.current;
    returnFocusTo.current = null;
    onClose();
    if (opener && opener.isConnected) opener.focus();
  }

  function keepFocusInside(keyEvent: KeyboardEvent<HTMLDialogElement>): void {
    // Also handled here: a synthetic Escape was not honoured by the native dialog, and closing twice is harmless.
    if (keyEvent.key === 'Escape') {
      keyEvent.preventDefault();
      dialogRef.current?.close();
      return;
    }
    if (keyEvent.key !== 'Tab' || !dialogRef.current) return;
    const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (keyEvent.shiftKey && document.activeElement === first) {
      keyEvent.preventDefault();
      last.focus();
    } else if (!keyEvent.shiftKey && document.activeElement === last) {
      keyEvent.preventDefault();
      first.focus();
    }
  }

  const title = entry ? (entry.title || entry.card) : (target?.documentPath ?? '');
  const missingCardSentence = target?.ignoredByLabels
    ? 'Ignored by labels, so vkb keeps no card for it.'
    : corpus.loading && !corpus.data ? 'Looking for its card…' : 'No card describes this document yet.';

  return (
    <dialog ref={dialogRef} className="card-dialog" aria-labelledby="card-dialog-title" onClose={handleClose} onKeyDown={keepFocusInside}>
      {target ? (
        <>
          <div className="dialog-head">
            <div className="dialog-heading">
              <h2 id="card-dialog-title" className="dialog-title">{title}</h2>
              <p className="dialog-subtitle">
                {entry
                  ? <span className="path-code">{entry.card}</span>
                  : <span>{missingCardSentence}</span>}
                {entry?.confidential ? <ConfidentialMark /> : null}
              </p>
            </div>
            <button type="button" className="icon-button" aria-label="Close the card" onClick={() => dialogRef.current?.close()}>×</button>
          </div>
          <div className="dialog-body">
            <section aria-labelledby="card-dialog-documents">
              <h3 id="card-dialog-documents" className="dialog-section-title">{documentPaths.length === 1 ? 'Document' : 'Documents'}</h3>
              <ul className="document-list">
                {documentPaths.map((documentPath) => <DocumentRow key={documentPath} documentPath={documentPath} showReliability={showReliability} />)}
              </ul>
            </section>
            {entry ? <CardMarkdown markdown={entry.markdown} omitTitle /> : null}
            {!entry && corpus.loading && !corpus.data ? <LoadingLine label="Reading the catalog…" /> : null}
          </div>
        </>
      ) : null}
    </dialog>
  );
}
