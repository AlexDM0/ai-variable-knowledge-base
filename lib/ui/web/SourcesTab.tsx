/**
 * The Sources tab: mounts, adding and removing sources, and person lookups in an attached org chart.
 *
 * A source path is never shown: the add form is the one place one is typed, and a successful add
 * clears it. The org tool's answer arrives untouched; the documented `person` answer is drawn as cards
 * and anything else in a generic view, so a later tool version can only make this plainer. Every
 * `contact` key is removed at any depth before either view draws.
 */
import {
  useEffect,
  useId,
  useState,
  type FormEvent,
  type ReactNode
} from 'react';
import type {
  JsonValue,
  OrgchartLookupResponse,
  OrgchartToolStatus,
  OrgchartView,
  SourceChangeResponse,
  SourceKindName,
  SourceView
} from '../Contracts';
import {
  addSource,
  getOrgcharts,
  getSources,
  lookupPerson,
  removeSource,
  toApiError
} from './Api';
import { ConfirmDialog } from './ConfirmDialog';
import { countOf }       from './Format';
import {
  EmptyState,
  ErrorNotice,
  LoadingLine,
  SectionHeading
} from './SharedComponents';
import { useApiResource }                                             from './UseApiResource';
import { OPERATION_DESCRIPTIONS, useOperation, useOperationFinished } from './UseOperation';

/** A lookup is an org-tool process costing about half a second, so the page asks at a pause; one typed past is aborted. */
const LOOKUP_DEBOUNCE_MILLISECONDS = 300;

/** Only gives the type a value until `GET /api/orgcharts` answers; nothing reads it before. */
const ORG_TOOL_NOT_YET_KNOWN: OrgchartToolStatus = { state: 'absent', version: null, reason: '' };

const KIND_LABELS: Readonly<Record<SourceKindName, string>> = {
  folder:   'folder',
  orgchart: 'org chart',
};

/** Spoken as `vkb source list` prints it. */
function spokenMount(mount: string): string {
  return mount === '' ? '(copy root)' : mount;
}

interface ChangeReport {
  heading: string;
  notes:   string[];
}

export function SourcesTab() {
  const sources = useApiResource(getSources, []);
  const orgcharts = useApiResource(getOrgcharts, []);
  const operation = useOperation();
  const [changeReport, setChangeReport] = useState<ChangeReport | null>(null);
  const [removing, setRemoving] = useState<SourceView | null>(null);
  const [purge, setPurge] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeFailure, setRemoveFailure] = useState<string | null>(null);
  const sourcesHeadingId = useId();
  const orgchartsHeadingId = useId();

  // A sync changes reachability and copies an org chart for the first time.
  useOperationFinished(() => {
    sources.reload();
    orgcharts.reload();
  });

  const runningOperation = operation.isRunning ? operation.state?.name ?? null : null;
  // The server refuses a source change while an operation runs, so the page says so before the press.
  const busyReason = runningOperation ? `Waiting on ${OPERATION_DESCRIPTIONS[runningOperation]}: sources cannot change while it runs.` : null;

  function reloadBoth(): void {
    sources.reload();
    orgcharts.reload();
  }

  function recordChange(heading: string, response: SourceChangeResponse): void {
    setChangeReport({ heading, notes: response.notes });
    reloadBoth();
  }

  async function confirmRemove(): Promise<void> {
    if (!removing) return;
    setRemoveBusy(true);
    setRemoveFailure(null);
    try {
      const response = await removeSource(removing.mount, purge);
      setRemoving(null);
      recordChange(`Removed the ${KIND_LABELS[removing.kind]} at ${spokenMount(removing.mount)}`, response);
    } catch (failure) {
      setRemoveFailure(toApiError(failure).message);
    } finally {
      setRemoveBusy(false);
    }
  }

  // `--purge` on the copy root would delete the whole working copy, and the command refuses it.
  const purgeRefused = removing !== null && removing.kind === 'folder' && removing.mount === '';
  const orgTool: OrgchartToolStatus = orgcharts.data?.tool ?? ORG_TOOL_NOT_YET_KNOWN;

  return (
    <div className="tab-stack sources-tab">
      <section aria-labelledby={sourcesHeadingId}>
        <SectionHeading id={sourcesHeadingId} title="Sources" detail={sources.data ? countOf(sources.data.sources.length, 'source') : null} />
        <p className="field-hint sources-privacy">Where a source lives is never shown here: its path is kept in the private configuration outside this working directory.</p>
        {sources.error ? <ErrorNotice error={sources.error} onRetry={sources.reload} /> : null}
        {!sources.data && sources.loading ? <LoadingLine label="Reading the sources…" /> : null}
        {sources.data && !sources.data.sources.length ? <EmptyState>No source is configured yet. Add a folder below, then run a sync to mirror it.</EmptyState> : null}
        {sources.data && sources.data.sources.length ? (
          <ul className="source-list">
            {sources.data.sources.map((source) => (
              <li key={`${source.kind}:${source.mount}`} className="source-row">
                <span className="source-mount">{source.mount === '' ? <span className="muted">(copy root)</span> : <code>{source.mount}</code>}</span>
                <span className="badge">{KIND_LABELS[source.kind]}</span>
                <span className={`source-reachability ${source.reachable ? 'tone-ok' : 'tone-warn'}`}>
                  {source.reachable ? '● reachable' : '○ not reachable — a sync skips it and leaves its documents as they are'}
                </span>
                <button
                  type="button"
                  className="button button-small"
                  disabled={busyReason !== null}
                  title={busyReason ?? undefined}
                  aria-label={`Remove the ${KIND_LABELS[source.kind]} at ${spokenMount(source.mount)}`}
                  onClick={() => {
                    setPurge(false);
                    setRemoveFailure(null);
                    setRemoving(source);
                  }}
                >
                  Remove…
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {changeReport ? (
          <div className="notice notice-ok sources-change" role="status">
            <div className="notice-body">
              <p className="notice-title">{changeReport.heading}</p>
              {changeReport.notes.map((note) => <p key={note}>{note}</p>)}
            </div>
            <div className="notice-actions">
              <button type="button" className="icon-button" aria-label="Dismiss this report" onClick={() => setChangeReport(null)}>×</button>
            </div>
          </div>
        ) : null}
      </section>

      <div className="split">
        <AddSourceForm kind="folder" busyReason={busyReason} onAdded={(response) => recordChange(`Added a folder at ${spokenMount(response.mount)}`, response)} />
        <AddSourceForm kind="orgchart" busyReason={busyReason} onAdded={(response) => recordChange(`Attached an org chart at ${response.mount}`, response)} />
      </div>

      <section aria-labelledby={orgchartsHeadingId}>
        <SectionHeading id={orgchartsHeadingId} title="Org charts" detail={orgcharts.data ? countOf(orgcharts.data.orgcharts.length, 'attached', 'attached') : null} />
        {orgcharts.error ? <ErrorNotice error={orgcharts.error} onRetry={orgcharts.reload} /> : null}
        {!orgcharts.data && orgcharts.loading ? <LoadingLine label="Reading the org charts…" /> : null}
        {orgcharts.data ? (
          <>
            {orgcharts.data.tool ? <OrgToolNotice tool={orgcharts.data.tool} checking={orgcharts.loading} onCheckAgain={orgcharts.reload} /> : null}
            {orgcharts.data.orgcharts.length
              ? (
                <div className="orgchart-list">
                  {orgcharts.data.orgcharts.map((orgchart) => <OrgchartPanel key={orgchart.mount} orgchart={orgchart} tool={orgTool} />)}
                </div>
              )
              : <EmptyState>No org chart is attached. Attach one above; the next sync copies it.</EmptyState>}
          </>
        ) : null}
      </section>

      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove the ${KIND_LABELS[removing.kind]} at ${spokenMount(removing.mount)}?` : ''}
        confirmLabel={purge ? 'Remove and delete its copy' : 'Remove source'}
        tone={purge ? 'danger' : 'default'}
        confirmDisabled={removeBusy}
        onConfirm={() => {
          void confirmRemove();
        }}
        onCancel={() => setRemoving(null)}
      >
        {removing?.kind === 'orgchart' ? (
          <p>vkb stops copying this dataset and stops offering it for a person lookup. The copy it already made stays under the knowledge-base folder unless it is deleted too.</p>
        ) : (
          <p>vkb stops mirroring this folder. What was already copied stays in the working copy, with its extractions and cards, unless the copy is deleted too.</p>
        )}
        <label className="checkbox">
          <input type="checkbox" checked={purge && !purgeRefused} disabled={purgeRefused} onChange={(changeEvent) => setPurge(changeEvent.target.checked)} />
          Also delete its copy
        </label>
        {purgeRefused ? (
          <p className="field-hint">The copy root is the whole working copy, not a folder inside it, so deleting its copy is refused.</p>
        ) : removing?.kind === 'orgchart' ? (
          <p className="field-hint">Deletes the copied dataset and its snapshot as well.</p>
        ) : (
          <p className="field-hint">
            Deletes the copied folder from the working copy. The next sync then records its documents as deleted, and removes their cards and extractions with them.
          </p>
        )}
        {removeFailure ? <p className="inline-error" role="alert">{removeFailure}</p> : null}
      </ConfirmDialog>
    </div>
  );
}

function AddSourceForm({ kind, busyReason, onAdded }: { kind: SourceKindName; busyReason: string | null; onAdded(response: SourceChangeResponse): void }) {
  const headingId = useId();
  const pathId = useId();
  const mountId = useId();
  const [path, setPath] = useState('');
  const [mount, setMount] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const isOrgchart = kind === 'orgchart';
  const canSubmit = path.trim() !== '' && (!isOrgchart || mount.trim() !== '') && !submitting && busyReason === null;

  async function submit(formEvent: FormEvent<HTMLFormElement>): Promise<void> {
    formEvent.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setFailure(null);
    try {
      const response = await addSource({ kind, path: path.trim(), mount: mount.trim() ? mount.trim() : null });
      // The path leaves the page once the server has it.
      setPath('');
      setMount('');
      onAdded(response);
    } catch (addFailure) {
      setFailure(toApiError(addFailure).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      className="panel source-form"
      aria-labelledby={headingId}
      onSubmit={(formEvent) => {
        void submit(formEvent);
      }}
    >
      <SectionHeading id={headingId} title={isOrgchart ? 'Attach org chart' : 'Add folder'} />
      <p className="field-hint">
        {isOrgchart
          ? 'A dataset file the org tool reads. vkb copies it on the next sync, versions it by its content, and never parses it.'
          : 'A folder of documents. The next sync mirrors it into the working copy; nothing is copied until then.'}
      </p>
      <div className="form-field">
        <label className="field-label" htmlFor={pathId}>{isOrgchart ? 'Dataset file' : 'Folder'}</label>
        <input
          id={pathId}
          className="text-input"
          type="text"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder={isOrgchart ? 'The path of the dataset file' : 'The path of the folder'}
          value={path}
          onChange={(changeEvent) => setPath(changeEvent.target.value)}
        />
      </div>
      <div className="form-field">
        <label className="field-label" htmlFor={mountId}>{isOrgchart ? 'Mount' : 'Mount (optional)'}</label>
        <input
          id={mountId}
          className="text-input"
          type="text"
          required={isOrgchart}
          autoComplete="off"
          spellCheck={false}
          value={mount}
          onChange={(changeEvent) => setMount(changeEvent.target.value)}
        />
        <p className="field-hint">
          {isOrgchart
            ? 'The name its copy goes under — required, since an org chart has no copy-root form.'
            : 'The folder its copy goes under. Left empty, vkb names it after the folder.'}
        </p>
      </div>
      <div className="form-actions">
        <button type="submit" className="button button-primary" disabled={!canSubmit} title={busyReason ?? undefined}>
          {submitting ? (isOrgchart ? 'Attaching…' : 'Adding…') : isOrgchart ? 'Attach org chart' : 'Add folder'}
        </button>
      </div>
      {failure ? <p className="inline-error" role="alert">{failure}</p> : null}
    </form>
  );
}

/** Kept together so a dimmed old answer never borrows the new query's words. */
interface AnsweredLookup {
  query:  string;
  answer: OrgchartLookupResponse;
}

type LookupState =
  | { kind: 'idle' }
  | { kind: 'looking'; query: string; previous: AnsweredLookup | null }
  | { kind: 'answered'; query: string; answer: OrgchartLookupResponse }
  | { kind: 'failed'; query: string; message: string };

function answerShownBy(lookup: LookupState): AnsweredLookup | null {
  if (lookup.kind === 'answered') return { query: lookup.query, answer: lookup.answer };
  if (lookup.kind === 'looking') return lookup.previous;
  return null;
}

/** Only the server's sentence says why an `unsupported` tool is off, so this points at it. */
function lookupOffReason(tool: OrgchartToolStatus, copied: boolean): string | null {
  if (tool.state === 'absent') return 'Off: the org tool is not installed.';
  if (tool.state === 'unsupported') return 'Off: the org tool on this machine cannot answer a lookup — the notice above says why.';
  return copied ? null : 'Off until a sync has copied this chart.';
}

/**
 * **Check again** re-reads `GET /api/orgcharts`; the server re-probes a tool that timed out and finds
 * one newly installed. A tool replaced in place is noticed only after a restart.
 */
function OrgToolNotice({ tool, checking, onCheckAgain }: { tool: OrgchartToolStatus; checking: boolean; onCheckAgain(): void }) {
  if (tool.state === 'available') return <p className="field-hint">The org tool is installed: each chart below answers a person lookup from its copy.</p>;
  return (
    <div className="notice notice-warn">
      <div className="notice-body">
        <p>{tool.reason}</p>
        <p className="notice-hint">
          {tool.state === 'absent'
            ? 'Attaching, copying and removing a chart work without it. Check again looks for it once more.'
            : (
              <>
                Attaching, copying and removing a chart work without it. Check again asks the tool once more; a tool replaced at the path it
                already had is noticed only once <code>vkb open</code> restarts.
              </>
            )}
        </p>
      </div>
      <div className="notice-actions">
        {/* `aria-disabled` rather than `disabled`, so the focus it holds is not dropped. */}
        <button
          type="button"
          className="button button-small"
          aria-disabled={checking}
          onClick={() => {
            if (!checking) onCheckAgain();
          }}
        >
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </div>
    </div>
  );
}

function OrgchartPanel({ orgchart, tool }: { orgchart: OrgchartView; tool: OrgchartToolStatus }) {
  const inputId = useId();
  const [query, setQuery] = useState('');
  const [lookup, setLookup] = useState<LookupState>({ kind: 'idle' });
  const copied = orgchart.snapshotVersion !== null;
  const offReason = lookupOffReason(tool, copied);
  const lookupAvailable = offReason === null;

  // A lookup typed past is aborted — the server stops the tool's process with it — and its late answer is dropped.
  useEffect(() => {
    const trimmedQuery = query.trim();
    if (!trimmedQuery || !lookupAvailable) {
      setLookup({ kind: 'idle' });
      return undefined;
    }
    const lookupAbort = new AbortController();
    const timer = window.setTimeout(() => {
      // The previous answer stays, dimmed, so the panel does not blink empty on every keystroke.
      setLookup((current) => ({ kind: 'looking', query: trimmedQuery, previous: answerShownBy(current) }));
      lookupPerson(orgchart.mount, trimmedQuery, lookupAbort.signal).then(
        (answer) => {
          if (!lookupAbort.signal.aborted) setLookup({ kind: 'answered', query: trimmedQuery, answer });
        },
        (failure: unknown) => {
          if (!lookupAbort.signal.aborted) setLookup({ kind: 'failed', query: trimmedQuery, message: toApiError(failure).message });
        },
      );
    }, LOOKUP_DEBOUNCE_MILLISECONDS);
    return () => {
      lookupAbort.abort();
      window.clearTimeout(timer);
    };
  }, [query, orgchart.mount, lookupAvailable]);

  return (
    <div className="panel orgchart-panel">
      <div className="orgchart-head">
        <code className="orgchart-mount">{orgchart.mount}</code>
        <span className="meta-line">
          {copied ? (
            <>
              <span>snapshot version <strong>{orgchart.snapshotVersion}</strong></span>
              <span>hash <code>{orgchart.hashPrefix ?? '—'}</code></span>
            </>
          ) : <span>not copied yet — the next sync copies it</span>}
        </span>
      </div>
      <div className="form-field">
        <label className="field-label" htmlFor={inputId}>Look up a person</label>
        <input
          id={inputId}
          className="text-input"
          type="search"
          autoComplete="off"
          spellCheck={false}
          disabled={!lookupAvailable}
          placeholder="A name, an email address, an employee number or a person id"
          value={query}
          onChange={(changeEvent) => setQuery(changeEvent.target.value)}
        />
        {offReason !== null ? <p className="field-hint">{offReason}</p> : null}
      </div>
      <LookupResult lookup={lookup} />
    </div>
  );
}

function LookupResult({ lookup }: { lookup: LookupState }) {
  if (lookup.kind === 'idle') return null;
  if (lookup.kind === 'failed') return <p className="inline-error" role="alert">{lookup.message}</p>;
  const shown = answerShownBy(lookup);
  return (
    <div className={`lookup-result${lookup.kind === 'looking' ? ' stale' : ''}`} aria-busy={lookup.kind === 'looking'}>
      <p className="field-hint" role="status">{lookup.kind === 'looking' ? `Looking up "${lookup.query}"…` : `The org tool's answer for "${lookup.query}":`}</p>
      {shown !== null ? <OrgToolAnswer answer={shown.answer} query={shown.query} /> : null}
    </div>
  );
}

type JsonObject = { [key: string]: JsonValue };

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The tool's exit-4 answer (`NOT_FOUND` or `AMBIGUOUS` with candidates), recognised by shape alone. */
function toolErrorAnswerOf(answer: JsonValue): { code: string | null; message: string; candidateNames: string[] } | null {
  if (!isJsonObject(answer)) return null;
  const { error } = answer;
  if (!isJsonObject(error)) return null;
  const { message, code, candidates } = error;
  const candidateNames = Array.isArray(candidates)
    ? candidates.flatMap((candidate) => (isJsonObject(candidate) && typeof candidate['name'] === 'string' ? [candidate['name']] : []))
    : [];
  return {
    message: typeof message === 'string' ? message : 'The org tool found no one for this query.',
    code:    typeof code === 'string' ? code : null,
    candidateNames,
  };
}

/** vkb never passes `--contact`; removing the key anyway keeps the generic view free of contact details. */
function withoutContactDetails(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map((item) => withoutContactDetails(item));
  if (!isJsonObject(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'contact').map(([key, item]) => [key, withoutContactDetails(item)]));
}

function OrgToolAnswer({ answer: answerAsItCame, query }: { answer: JsonValue; query: string }) {
  const answer = withoutContactDetails(answerAsItCame);
  const toolError = toolErrorAnswerOf(answer);
  if (toolError) {
    return (
      <div className="notice notice-warn">
        <div className="notice-body">
          <p className="notice-title">{toolError.code === 'AMBIGUOUS' ? 'More than one match' : 'Not found'}</p>
          <p>{toolError.message}</p>
          {toolError.candidateNames.length ? <p>Candidates: {toolError.candidateNames.join(', ')}</p> : null}
          {toolError.code ? <p className="notice-hint">The org tool&apos;s code: <code>{toolError.code}</code></p> : null}
        </div>
      </div>
    );
  }
  const personAnswer = personAnswerOf(answer);
  if (personAnswer) return <PersonAnswerView personAnswer={personAnswer} query={query} />;
  // Not the documented person answer: the generic view, the answer first when it is in an envelope.
  if (isJsonObject(answer) && answer['result'] !== undefined) {
    return (
      <div className="lookup-answer">
        <JsonView value={answer['result']} />
        <ProvenanceDetails envelope={answer} />
      </div>
    );
  }
  return <div className="lookup-answer"><JsonView value={answer} /></div>;
}

/** What an agent cites rather than what a person reads, so it is a click away. */
function ProvenanceDetails({ envelope }: { envelope: JsonObject }) {
  const provenance = Object.entries(envelope).filter(([key]) => key !== 'result');
  if (!provenance.length) return null;
  return (
    <details className="lookup-provenance">
      <summary>About this answer</summary>
      <JsonView value={Object.fromEntries(provenance)} />
    </details>
  );
}

const PERSON_ANSWER_SCHEMA_VERSION = 1;

/** Its name, else its code — never a code dressed up as a name. */
interface UnitPathSegment {
  code: string | null;
  name: string | null;
}

interface TeamMembership {
  name: string;
  /** Null when the membership carried none. */
  role: string | null;
}

type ManagerFact = { kind: 'named'; name: string } | { kind: 'top-of-chain' };

/** `contact` is not among it, by construction. */
interface PersonMatch {
  id:            string;
  name:          string;
  position:      string | null;
  jobTitle:      string | null;
  /** Top-most first, then the person's own unit. */
  unitPath:      UnitPathSegment[];
  /** `top-of-chain` only for the documented `manager: null`; null when there is no usable fact. */
  manager:       ManagerFact | null;
  directReports: number | null;
  peopleBelow:   number | null;
  teams:         TeamMembership[];
  isExternal:    boolean;
  matchedOn:     string | null;
}

interface PersonAnswer {
  matches:         PersonMatch[];
  totalMatchCount: number;
  envelope:        JsonObject;
}

/** A `Map`, never an object: the key is another program's, and `__proto__` would hit the prototype. */
const MATCHED_ON_WORDS: ReadonlyMap<string, string> = new Map([
  ['id', 'person id'],
  ['email', 'email address'],
  ['employeeId', 'employee number'],
  ['name', 'name'],
]);

function textOrNull(value: JsonValue | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function countOrNull(value: JsonValue | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function unitPathSegmentOf(value: JsonValue | undefined): UnitPathSegment | null {
  if (!isJsonObject(value)) return null;
  const segment = { code: textOrNull(value['code']), name: textOrNull(value['name']) };
  return segment.code === null && segment.name === null ? null : segment;
}

/** The ancestry excludes the unit itself, by contract. */
function unitPathOf(unit: JsonValue | undefined): UnitPathSegment[] {
  if (!isJsonObject(unit)) return [];
  const ancestry = Array.isArray(unit['ancestry']) ? unit['ancestry'] : [];
  return [...ancestry, unit].flatMap((segmentValue) => {
    const segment = unitPathSegmentOf(segmentValue);
    return segment === null ? [] : [segment];
  });
}

function managerFactOf(value: JsonValue | undefined): ManagerFact | null {
  if (value === null) return { kind: 'top-of-chain' };
  if (!isJsonObject(value)) return null;
  const name = textOrNull(value['name']) ?? textOrNull(value['id']);
  return name === null ? null : { kind: 'named', name };
}

function teamMembershipsOf(value: JsonValue | undefined): TeamMembership[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((team) => {
    if (!isJsonObject(team)) return [];
    const name = textOrNull(team['name']) ?? textOrNull(team['id']);
    return name === null ? [] : [{ name, role: textOrNull(team['role']) }];
  });
}

/** A key of the wrong type is left off the card, so keys the tool adds later change nothing. */
function personMatchOf(value: JsonValue): PersonMatch | null {
  if (!isJsonObject(value)) return null;
  const { id, name } = value;
  if (typeof id !== 'string' || typeof name !== 'string') return null;
  return {
    id,
    name,
    position:      textOrNull(value['position']),
    jobTitle:      textOrNull(value['jobTitle']),
    unitPath:      unitPathOf(value['unit']),
    manager:       managerFactOf(value['manager']),
    directReports: countOrNull(value['directReports']),
    peopleBelow:   countOrNull(value['peopleBelow']),
    teams:         teamMembershipsOf(value['teams']),
    isExternal:    value['isExternal'] === true,
    matchedOn:     textOrNull(value['matchedOn']),
  };
}

/** Null for anything else; one match that is not a person makes the whole answer generic. */
function personAnswerOf(answer: JsonValue): PersonAnswer | null {
  if (!isJsonObject(answer) || answer['schemaVersion'] !== PERSON_ANSWER_SCHEMA_VERSION) return null;
  const { result } = answer;
  if (!isJsonObject(result) || !Array.isArray(result['matches'])) return null;
  const matches: PersonMatch[] = [];
  for (const matchValue of result['matches']) {
    const match = personMatchOf(matchValue);
    if (match === null) return null;
    matches.push(match);
  }
  // `matches` is the truncated page; `totalMatchCount` the whole count.
  const totalMatchCount = Math.max(countOrNull(result['totalMatchCount']) ?? matches.length, matches.length);
  return { matches, totalMatchCount, envelope: answer };
}

function PersonAnswerView({ personAnswer, query }: { personAnswer: PersonAnswer; query: string }) {
  const { matches, totalMatchCount, envelope } = personAnswer;
  const unshownCount = totalMatchCount - matches.length;
  return (
    <div className="lookup-answer">
      {matches.length
        ? (
          <ul className="person-list">
            {/* The tool's order is its answer, so the position is part of the key. */}
            {matches.map((match, matchIndex) => <PersonCard key={`${matchIndex}:${match.id}`} match={match} />)}
          </ul>
        )
        : <p className="person-none">No one in this org chart matches &quot;{query}&quot;.</p>}
      {matches.length && unshownCount > 0 ? <p className="person-more">and {unshownCount.toLocaleString()} more — refine the query</p> : null}
      <ProvenanceDetails envelope={envelope} />
    </div>
  );
}

/** The job title only when it says something the position does not. */
function roleLineOf(match: PersonMatch): ReactNode {
  const { position, jobTitle } = match;
  if (position === null) return jobTitle;
  if (jobTitle === null || jobTitle.trim().toLowerCase() === position.trim().toLowerCase()) return position;
  return (
    <>
      {position}
      <span className="muted"> · job title {jobTitle}</span>
    </>
  );
}

function reportsLineOf(match: PersonMatch): string | null {
  const { directReports, peopleBelow } = match;
  if (directReports === null && peopleBelow === null) return null;
  if (directReports === 0 && (peopleBelow === null || peopleBelow === 0)) return 'none';
  const parts = [
    directReports === null ? null : countOf(directReports, 'direct report'),
    peopleBelow === null ? null : `${countOf(peopleBelow, 'person', 'people')} below`,
  ];
  return parts.filter((part) => part !== null).join(' · ');
}

function PersonFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="person-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function PersonCard({ match }: { match: PersonMatch }) {
  const roleLine = roleLineOf(match);
  const unitPath = match.unitPath.map((segment) => segment.name ?? segment.code).join(' › ');
  const reportsLine = reportsLineOf(match);
  return (
    <li className="person-card">
      <div className="person-card-head">
        <span className="person-name">{match.name}</span>
        {match.isExternal ? <span className="badge">external</span> : null}
        {match.matchedOn ? <span className="person-matched-on">matched on {MATCHED_ON_WORDS.get(match.matchedOn) ?? match.matchedOn}</span> : null}
      </div>
      {roleLine ? <p className="person-role">{roleLine}</p> : null}
      <dl className="person-facts">
        {unitPath ? <PersonFact label="Unit">{unitPath}</PersonFact> : null}
        {match.manager === null
          ? null
          : (
            <PersonFact label="Manager">
              {match.manager.kind === 'named' ? match.manager.name : <span className="muted">none — the top of their chain</span>}
            </PersonFact>
          )}
        {reportsLine ? <PersonFact label="Reports">{reportsLine}</PersonFact> : null}
        {match.teams.length
          ? <PersonFact label="Teams">{match.teams.map((team) => (team.role ? `${team.name} (${team.role})` : team.name)).join(', ')}</PersonFact>
          : null}
      </dl>
    </li>
  );
}

function readableKey(key: string): string {
  const words = key.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

/** `null` means the dataset does not carry this; an empty list means there are none. */
function JsonView({ value }: { value: JsonValue }) {
  if (value === null) return <span className="json-absent">not recorded</span>;
  if (typeof value === 'boolean') return <span>{value ? 'yes' : 'no'}</span>;
  if (typeof value === 'number') return <span className="json-number">{value.toLocaleString()}</span>;
  if (typeof value === 'string') return <span className="json-text">{value || <span className="json-absent">empty</span>}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="json-absent">none</span>;
    return (
      <ol className="json-list">
        {value.map((item, itemIndex) => (
          // The tool's order is its answer, so the position is the key.
          <li key={itemIndex} className="json-list-item"><JsonView value={item} /></li>
        ))}
      </ol>
    );
  }
  const entries = Object.entries(value);
  if (!entries.length) return <span className="json-absent">nothing</span>;
  return (
    <dl className="json-object">
      {entries.map(([key, item]) => (
        <div key={key} className="json-entry">
          <dt>{readableKey(key)}</dt>
          <dd><JsonView value={item} /></dd>
        </div>
      ))}
    </dl>
  );
}
