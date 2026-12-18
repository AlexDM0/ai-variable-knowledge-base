/**
 * The Worklist tab: the sections `vkb new` prints, in its order, and **Set checkpoint** — `vkb new
 * --done` behind the same gate. A holding gate is an answer shown as its findings, not a refusal. Rows
 * name the card's real path, never one rebuilt from the document name.
 */
import { useState, type ReactNode } from 'react';
import type {
  CardNeedingProseRecord,
  ChangedDocumentRecord,
  CheckpointResponse,
  ImageAwaitingReadDecision,
  ImageNeedingARead,
  ImageReadFacts,
  PictureNeedingWork,
  PossibleMoveFacts,
  WorklistDocument
} from '../Contracts';
import {
  getWorklist,
  setReviewCheckpoint,
  toApiError,
  type ApiError
} from './Api';
import { CardDialog, type CardDialogTarget }             from './CardDialog';
import { FindingList, findingRowFactsOf }                from './FindingList';
import { categoryAsSpelledIn, countOf, formatTimestamp } from './Format';
import {
  ConfirmButton,
  EmptyState,
  ErrorNotice,
  LoadingLine,
  SectionHeading
} from './SharedComponents';
import { corpusPayloadResource } from './SharedResources';
import type { TabProps }         from './TabNavigation';
import { useApiResource }        from './UseApiResource';
import { useOperationFinished }  from './UseOperation';

type Tone = 'ok' | 'warn' | 'bad';

interface StateToken {
  text: string;
  tone: Tone;
}

function imageReadToken(imageRead: ImageReadFacts): StateToken {
  if (!imageRead.readPermitted) return { text: 'awaiting a read decision', tone: 'warn' };
  if (imageRead.readingState === 'current') return { text: 'reading ✔', tone: 'ok' };
  if (imageRead.readingState === 'stale') return { text: 'reading stale', tone: 'warn' };
  return { text: 'not read yet', tone: 'warn' };
}

function cardToken(row: ChangedDocumentRecord): StateToken {
  if (row.cardState === 'current') return { text: 'card ✔', tone: 'ok' };
  if (row.cardState === 'stub') return { text: 'card stub', tone: 'warn' };
  if (row.cardState === 'stale') return { text: 'card stale', tone: 'warn' };
  if (row.cardState === 'adopted') return { text: 'card adopted, not re-read', tone: 'warn' };
  return { text: row.missingCardReason ?? 'no card', tone: 'warn' };
}

/** None for a deletion. */
function stateTokensOf(row: ChangedDocumentRecord): StateToken[] {
  if (row.eventType === 'deleted') return [];
  const tokens: StateToken[] = [
    row.imageRead ? imageReadToken(row.imageRead) : row.hasExtraction ? { text: 'extraction ✔', tone: 'ok' } : { text: 'extraction ✘', tone: 'bad' },
    cardToken(row),
  ];
  if (row.diffSummary) tokens.push({ text: `diff: ${row.diffSummary}`, tone: 'warn' });
  if (row.extraction.layoutRiskHighAnchors) tokens.push({ text: `${countOf(row.extraction.layoutRiskHighAnchors, 'page')} to open`, tone: 'warn' });
  return tokens;
}

function StateTokens({ tokens }: { tokens: StateToken[] }) {
  if (!tokens.length) return null;
  return (
    <div className="state-tokens">
      {tokens.map((token) => <span key={token.text} className={`state-token tone-${token.tone}`}>{token.text}</span>)}
    </div>
  );
}

function DocumentButton({ documentPath, cardPath, onOpen }: { documentPath: string; cardPath: string | null; onOpen: (target: CardDialogTarget) => void }) {
  return <button type="button" className="link-button" onClick={() => onOpen({ documentPath, cardPath })}>{documentPath}</button>;
}

function WorkSection({
  id, title, detail, children,
}: { id: string; title: string; detail: ReactNode; children: ReactNode }) {
  return (
    <section className="panel" aria-labelledby={id}>
      <SectionHeading id={id} title={title} detail={detail} />
      {children}
    </section>
  );
}

function ChangedSection({ worklist, onOpen }: { worklist: WorklistDocument; onOpen: (target: CardDialogTarget) => void }) {
  const groups = new Map<string, ChangedDocumentRecord[]>();
  for (const row of worklist.changed) groups.set(row.category, [...(groups.get(row.category) ?? []), row]);
  const title = worklist.since ? 'Since the last review' : 'Since the start';
  const detail = worklist.since ? `checkpoint ${formatTimestamp(worklist.since)} · ${countOf(worklist.changed.length, 'document')}` : 'no review checkpoint yet';
  return (
    <WorkSection id="worklist-changed" title={title} detail={detail}>
      {worklist.changed.length ? [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([category, rows]) => (
        <div key={category} className="work-group">
          {/* Grouped by the lower-case key, titled as the first row's path spells its folder. */}
          <h3 className="work-group-title">{rows[0] ? categoryAsSpelledIn(rows[0].documentPath) : category}</h3>
          <ul className="work-list">
            {rows.map((row) => (
              <li key={row.documentPath} className="work-row">
                <div className="work-row-main">
                  {row.eventType ? <span className={`event-type event-type-${row.eventType}`}>{row.eventType}</span> : null}
                  {row.oldPath ? <span className="muted">{row.oldPath} →</span> : null}
                  {row.eventType === 'deleted' ? <span>{row.documentPath}</span> : <DocumentButton documentPath={row.documentPath} cardPath={row.cardPath} onOpen={onOpen} />}
                  {row.version !== null && row.version > 1 ? <span className="muted">v{row.version}</span> : null}
                </div>
                <StateTokens tokens={stateTokensOf(row)} />
                {row.cardPath ? <span className="path-code">card: {row.cardPath}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )) : <EmptyState>Nothing changed in this window. ✔</EmptyState>}
    </WorkSection>
  );
}

interface ImagesAwaitingDecisionSectionProps {
  images:  ImageAwaitingReadDecision[];
  onOpen:  (target: CardDialogTarget) => void;
  showTab: TabProps['showTab'];
}

function ImagesAwaitingDecisionSection({ images, onOpen, showTab }: ImagesAwaitingDecisionSectionProps) {
  return (
    <WorkSection id="worklist-images-awaiting" title="Images awaiting a read decision" detail={`whole corpus, checkpoint ignored · ${images.length}`}>
      {images.length ? (
        <>
          <ul className="work-list">
            {images.map((image) => (
              <li key={image.documentPath} className="work-row">
                <div className="work-row-main"><DocumentButton documentPath={image.documentPath} cardPath={null} onOpen={onOpen} /></div>
                <span className="work-row-note">resolves to {image.labelDescription} — nobody has chosen this file, so nothing may read it</span>
              </li>
            ))}
          </ul>
          <p className="field-hint" style={{ marginTop: '8px' }}>
            Settle each in the Labels tab: <code>data</code> to have it read, <code>ignored</code> to leave it out.{' '}
            <button type="button" className="button button-quiet button-small" onClick={() => showTab('labels')}>Open Labels</button>
          </p>
        </>
      ) : <EmptyState>None. ✔</EmptyState>}
    </WorkSection>
  );
}

function ImagesNeedingReadSection({ images, onOpen }: { images: ImageNeedingARead[]; onOpen: (target: CardDialogTarget) => void }) {
  return (
    <WorkSection id="worklist-images-read" title="Images needing a read" detail={`whole corpus, checkpoint ignored · ${images.length}`}>
      {images.length ? (
        <ul className="work-list">
          {images.map((image) => (
            <li key={image.documentPath} className="work-row">
              <div className="work-row-main"><DocumentButton documentPath={image.documentPath} cardPath={null} onOpen={onOpen} /></div>
              <span className="work-row-note">
                {image.readingState === 'stale' ? 'its reading describes bytes the image no longer has' : 'nothing has read it yet'} — read it, then store what you wrote:{' '}
                <code>vkb extract fill &quot;{image.documentPath}&quot;</code>
              </span>
            </li>
          ))}
        </ul>
      ) : <EmptyState>None. ✔</EmptyState>}
    </WorkSection>
  );
}

/** Documents are listed rather than counted: "in 4 documents" reads as four pieces of work where it is one. */
const PICTURE_DOCUMENTS_LISTED = 3;

function PictureRow({ picture }: { picture: PictureNeedingWork }) {
  const shown = picture.folders.slice(0, PICTURE_DOCUMENTS_LISTED);
  const remaining = picture.folders.length - shown.length;
  const coverage = picture.largestCoverage === null
    ? 'coverage unmeasured'
    : `${(picture.largestCoverage * 100).toFixed(1)}% of its unit at most`;
  return (
    <li className="work-row">
      <div className="work-row-main"><code>{picture.label}</code></div>
      <span className="work-row-note">
        {picture.kind ?? 'unknown'}, {coverage}, in {countOf(picture.documentCount, 'document')}
      </span>
      <span className="work-row-note">{shown.join(', ')}{remaining > 0 ? `, and ${remaining} more` : ''}</span>
      <span className="path-code">{picture.cropPath ? `crop: ${picture.cropPath}` : 'no crop was cut for it'}</span>
    </li>
  );
}

function PicturesAwaitingDescriptionSection({ pictures }: { pictures: PictureNeedingWork[] }) {
  return (
    <WorkSection
      id="worklist-pictures-describe"
      title="Pictures awaiting a description"
      detail={`whole corpus, checkpoint ignored · ${pictures.length}`}
    >
      {pictures.length ? (
        <>
          <ul className="work-list">{pictures.map((picture) => <PictureRow key={picture.key} picture={picture} />)}</ul>
          <p className="field-hint" style={{ marginTop: '8px' }}>
            A picture carries no text layer, so its content reaches the corpus only when somebody looks at the crop and
            writes down what it shows. Fan the batch out with <code>vkb batch prepare describe --json</code> rather than
            describing them one at a time; raise <code>picture_coverage_floor</code> on the Config tab to offer fewer. A
            picture whose description a checker judged not sound is listed here too; its packet shows what did not hold.
          </p>
        </>
      ) : <EmptyState>None. ✔</EmptyState>}
    </WorkSection>
  );
}

function PicturesAwaitingVerificationSection({ pictures }: { pictures: PictureNeedingWork[] }) {
  return (
    <WorkSection
      id="worklist-pictures-verify"
      title="Picture descriptions awaiting a check"
      detail={`whole corpus, checkpoint ignored · ${pictures.length}`}
    >
      {pictures.length ? (
        <>
          <ul className="work-list">{pictures.map((picture) => <PictureRow key={picture.key} picture={picture} />)}</ul>
          <p className="field-hint" style={{ marginTop: '8px' }}>
            A description is a claim about pixels, checked against them by an agent that did not write it — the rule every
            authored reading in this corpus follows. <code>vkb batch prepare verify-pictures --json</code> prepares that pass.
          </p>
        </>
      ) : <EmptyState>None. ✔</EmptyState>}
    </WorkSection>
  );
}

/** The note is the CLI's reason word for word, because the next step differs from row to row. */
function DocumentsNeedingACardSection({ rows, onOpen }: { rows: ChangedDocumentRecord[]; onOpen: (target: CardDialogTarget) => void }) {
  return (
    <WorkSection id="worklist-no-card" title="Documents needing a card" detail={`whole corpus, checkpoint ignored · ${rows.length}`}>
      {rows.length ? (
        <ul className="work-list">
          {rows.map((row) => (
            <li key={row.documentPath} className="work-row">
              <div className="work-row-main"><DocumentButton documentPath={row.documentPath} cardPath={null} onOpen={onOpen} /></div>
              <span className="work-row-note">{row.missingCardReason ?? 'no card'}</span>
            </li>
          ))}
        </ul>
      ) : <EmptyState>None. ✔</EmptyState>}
    </WorkSection>
  );
}

function CardsNeedingProseSection({ rows, onOpen }: { rows: CardNeedingProseRecord[]; onOpen: (target: CardDialogTarget) => void }) {
  return (
    <WorkSection id="worklist-prose" title="Cards needing prose" detail={`whole corpus, checkpoint ignored · ${rows.length}`}>
      {rows.length ? (
        <ul className="work-list">
          {rows.map((row) => (
            <li key={row.documentPath} className="work-row">
              <div className="work-row-main"><DocumentButton documentPath={row.documentPath} cardPath={row.cardPath} onOpen={onOpen} /></div>
              <span className="work-row-note">{row.stateDescription}</span>
              <span className="path-code">card: {row.cardPath}</span>
            </li>
          ))}
        </ul>
      ) : <EmptyState>None. ✔</EmptyState>}
    </WorkSection>
  );
}

function PossibleMovesSection({ moves }: { moves: PossibleMoveFacts[] }) {
  if (!moves.length) return null;
  return (
    <WorkSection id="worklist-moves" title="Possible move and edit" detail="a deletion and a new document with a similar name">
      <ul className="work-list">
        {moves.map((move) => <li key={`${move.oldPath}→${move.newPath}`} className="work-row">{move.oldPath} → {move.newPath}</li>)}
      </ul>
      <p className="field-hint" style={{ marginTop: '8px' }}>
        If they are the same document, its card and history belong to the new path: <code>vkb card move &quot;&lt;old&gt;&quot; &quot;&lt;new&gt;&quot;</code>. If not, ignore this.
        Decide before the checkpoint: the old card and extraction are kept until it, and the first sync after it removes them.
      </p>
    </WorkSection>
  );
}

function pronounFor(count: number): string {
  return count === 1 ? 'it' : 'them';
}

const SECOND_OPINION = 'A description its own author signed off is not a second opinion.';

function CheckpointResult({ result }: { result: CheckpointResponse }) {
  if (result.checkpointSet) {
    return (
      <div className="notice notice-ok checkpoint-result" role="status">
        <p className="notice-body">
          Checkpoint set: {formatTimestamp(result.timestamp)} ({countOf(result.reviewedEventCount, 'event')} marked as reviewed).
        </p>
      </div>
    );
  }
  const unprocessedRows = result.unprocessedDocuments.map((unprocessed) => ({
    severity: 'error' as const, subject: unprocessed.documentPath, message: unprocessed.reason, rule: null
  }));
  // An unreadable index is its own row: the gate fails closed on it rather than reading silence as zero.
  const pictureRows = [
    ...(result.pictureIndexReadable
      ? []
      : [{
        severity: 'error' as const,
        subject:  'index/pictures.json',
        message:  'the picture index could not be read, so what is described is unknown — run the Rebuild index operation',
        rule:     null,
      }]),
    ...(result.picturesAwaitingDescription.length
      ? [{
        severity: 'error' as const,
        subject:  countOf(result.picturesAwaitingDescription.length, 'picture'),
        message:  'awaiting a description — undescribed, or judged unsound — `vkb batch prepare describe --json`',
        rule:     null,
      }]
      : []),
    ...(result.picturesAwaitingVerification.length
      ? [{
        severity: 'error' as const,
        subject:  countOf(result.picturesAwaitingVerification.length, 'picture description'),
        message:  `nobody has checked ${pronounFor(result.picturesAwaitingVerification.length)} — \`vkb batch prepare verify-pictures --json\`. ${SECOND_OPINION}`,
        rule:     null,
      }]
      : []),
  ];
  const findingRows = [...result.lintErrors.map(findingRowFactsOf), ...unprocessedRows, ...pictureRows];
  // One count per kind, summing to the rows listed below.
  const refusedOn = [
    `${countOf(result.lintErrors.length, 'card error')} from linting ${countOf(result.cardCount, 'card')}`,
    unprocessedRows.length ? `${countOf(unprocessedRows.length, 'pending document')} nothing describes yet` : '',
    pictureRows.length ? countOf(pictureRows.length, 'picture finding') : '',
  ].filter(Boolean).join(', ');
  return (
    <div className="notice notice-bad checkpoint-result" role="alert">
      <div className="notice-body">
        <p className="notice-title">Checkpoint not set.</p>
        <p>Refused on {countOf(findingRows.length, 'finding')}: {refusedOn}. Fix these, then set it again.</p>
        <FindingList rows={findingRows} label="What the checkpoint refused on" />
        {/* Picture findings are not on the Quality tab, so the sentence says where they are. */}
        <p className="notice-hint">
          The worklist below lists what is left, work from before the last checkpoint included, and every picture in its own section;
          the Quality tab shows every card finding, warnings included.
        </p>
      </div>
    </div>
  );
}

function CheckpointPanel({ since, onSet }: { since: string | null; onSet: () => void }) {
  const [result, setResult] = useState<CheckpointResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [setting, setSetting] = useState(false);

  async function setCheckpoint(): Promise<void> {
    setSetting(true);
    setError(null);
    setResult(null);
    try {
      const answer = await setReviewCheckpoint();
      setResult(answer);
      if (answer.checkpointSet) onSet();
    } catch (failure) {
      setError(toApiError(failure));
    } finally {
      setSetting(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="checkpoint-heading">
      <div className="checkpoint-row">
        <div className="checkpoint-text">
          <h2 id="checkpoint-heading">Review checkpoint</h2>
          <p>{since ? `Set ${formatTimestamp(since)}. What changed after it is listed below.` : 'Not set yet — the window runs from the first sync.'}</p>
        </div>
        <ConfirmButton
          label="Set checkpoint"
          prompt="Mark every change in this window as reviewed? The card lint must pass first, as it must for vkb new --done."
          disabled={setting}
          onConfirm={() => {
            void setCheckpoint();
          }}
        />
      </div>
      {setting ? <LoadingLine label="Running the card lint and setting the checkpoint…" /> : null}
      {result ? <CheckpointResult result={result} /> : null}
      {error ? <div className="checkpoint-result"><ErrorNotice error={error} /></div> : null}
    </section>
  );
}

function stillNeed(count: number): string {
  return count === 1 ? 'still needs' : 'still need';
}

function pendingSummaryOf(worklist: WorklistDocument): string {
  const {
    imagesNeedingARead, picturesAwaitingDescription, picturesAwaitingVerification, documentsNeedingACard, cardsNeedingProse,
  } = worklist;
  // A new document with no card is a row in both sections; the count says how many the window already counted.
  const alsoChangedInWindow = documentsNeedingACard.filter((row) => row.eventType !== null).length;
  const parts = [
    worklist.changed.length ? `${countOf(worklist.changed.length, 'document')} changed in this window` : '',
    imagesNeedingARead.length ? `${countOf(imagesNeedingARead.length, 'image')} ${stillNeed(imagesNeedingARead.length)} a read` : '',
    picturesAwaitingDescription.length
      ? `${countOf(picturesAwaitingDescription.length, 'picture')} ${stillNeed(picturesAwaitingDescription.length)} describing`
      : '',
    picturesAwaitingVerification.length
      ? `${countOf(picturesAwaitingVerification.length, 'picture description')} ${stillNeed(picturesAwaitingVerification.length)} checking`
      : '',
    documentsNeedingACard.length
      ? `${countOf(documentsNeedingACard.length, 'document')} ${stillNeed(documentsNeedingACard.length)} a card` +
        (alsoChangedInWindow ? ` (${alsoChangedInWindow} of them among those changed in this window)` : '')
      : '',
    cardsNeedingProse.length ? `${countOf(cardsNeedingProse.length, 'card')} ${stillNeed(cardsNeedingProse.length)} prose` : '',
  ].filter(Boolean);
  return parts.length ? `${parts.join('; ')}. After processing — cards written, the index rebuilt — set the checkpoint.` : 'Nothing is waiting. ✔';
}

export function WorklistTab({ showTab }: TabProps) {
  const worklist = useApiResource(getWorklist, []);
  useOperationFinished(() => worklist.reload());
  const [cardTarget, setCardTarget] = useState<CardDialogTarget | null>(null);

  if (!worklist.data) return worklist.error ? <ErrorNotice error={worklist.error} onRetry={worklist.reload} /> : <LoadingLine label="Reading the worklist…" />;
  const worklistData = worklist.data;

  return (
    <div className="tab-stack" style={{ gap: '14px' }}>
      <CheckpointPanel
        since={worklistData.since}
        onSet={() => {
          worklist.reload();
          corpusPayloadResource.reloadIfLoaded();
        }}
      />
      <p className="meta-line">{pendingSummaryOf(worklistData)}</p>
      {worklist.error ? <ErrorNotice error={worklist.error} onRetry={worklist.reload} /> : null}
      <ChangedSection worklist={worklistData} onOpen={setCardTarget} />
      <ImagesAwaitingDecisionSection images={worklistData.imagesAwaitingReadDecision} onOpen={setCardTarget} showTab={showTab} />
      <ImagesNeedingReadSection images={worklistData.imagesNeedingARead} onOpen={setCardTarget} />
      <PicturesAwaitingDescriptionSection pictures={worklistData.picturesAwaitingDescription} />
      <PicturesAwaitingVerificationSection pictures={worklistData.picturesAwaitingVerification} />
      <DocumentsNeedingACardSection rows={worklistData.documentsNeedingACard} onOpen={setCardTarget} />
      <CardsNeedingProseSection rows={worklistData.cardsNeedingProse} onOpen={setCardTarget} />
      <PossibleMovesSection moves={worklistData.possibleMoves} />
      <CardDialog target={cardTarget} onClose={() => setCardTarget(null)} />
    </div>
  );
}
