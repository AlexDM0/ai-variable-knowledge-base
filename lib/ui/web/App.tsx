/**
 * The shell: the header, the page-wide notices and the tab panels. Tabs are lazy modules, kept mounted
 * but hidden once shown so their state survives a look elsewhere.
 *
 * Every failed request is handled here once for the statuses about the page: 401 (session gone), 0 (no
 * answer), 503 (missing artifact, with a button when the page can build it) and a 409 naming a running
 * operation. A 409 naming none is an ordinary refusal; other statuses are the tab's own.
 */
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type LazyExoticComponent
} from 'react';
import {
  OPEN_TAB_NAMES,
  type OpenTabName,
  type OperationName,
  type SessionResponse
} from '../Contracts';
import {
  getSession,
  subscribeToApiErrors,
  subscribeToApiSuccesses,
  toApiError,
  type ApiError
} from './Api';
import { OperationsPanel }                               from './OperationsPanel';
import { RenderErrorBoundary, tabModuleLoadFailureFrom } from './RenderErrorBoundary';
import { LoadingLine, useFocusKeptOnThePage }            from './SharedComponents';
import { TAB_LABELS, useActiveTab, type TabProps }       from './TabNavigation';
import { ThemeControl }                                  from './ThemeControl';
import {
  OPERATION_TITLES,
  refreshOperationState,
  useOperation,
  useOperationFinished
} from './UseOperation';

type LazyTab = LazyExoticComponent<ComponentType<TabProps>>;

/** A failed import shows Reload page, since a page loaded before a restart may ask for chunks that no longer exist. */
function lazyTab(loadTab: () => Promise<ComponentType<TabProps>>): LazyTab {
  return lazy(async () => {
    try {
      return { default: await loadTab() };
    } catch (failure) {
      throw await tabModuleLoadFailureFrom(failure);
    }
  });
}

const TAB_COMPONENTS: Record<OpenTabName, LazyTab> = {
  corpus:   lazyTab(async () => (await import('./CorpusTab')).CorpusTab),
  search:   lazyTab(async () => (await import('./SearchTab')).SearchTab),
  worklist: lazyTab(async () => (await import('./WorklistTab')).WorklistTab),
  quality:  lazyTab(async () => (await import('./QualityTab')).QualityTab),
  coverage: lazyTab(async () => (await import('./CoverageTab')).CoverageTab),
  glossary: lazyTab(async () => (await import('./GlossaryTab')).GlossaryTab),
  labels:   lazyTab(async () => (await import('./LabelsTab')).LabelsTab),
  sources:  lazyTab(async () => (await import('./SourcesTab')).SourcesTab),
  config:   lazyTab(async () => (await import('./ConfigTab')).ConfigTab),
};

type RemedyOperation = 'index' | 'sync' | 'extract-all';

const REMEDY_BUTTON_LABELS: Record<RemedyOperation, string> = {
  'index':       'Rebuild the index',
  'sync':        'Run a sync',
  'extract-all': 'Re-extract everything',
};

/** Read off the sentence the server wrote. */
export function remedyNamedIn(message: string): RemedyOperation | null {
  if (/\bvkb index\b/.test(message)) return 'index';
  if (/\bvkb extract --all\b/.test(message)) return 'extract-all';
  if (/\bvkb sync\b/.test(message)) return 'sync';
  return null;
}

type ShellNotice =
  | { key: string; kind: 'session'; message: string }
  | { key: string; kind: 'unreachable'; message: string }
  | { key: string; kind: 'unavailable'; message: string; remedy: RemedyOperation | null }
  | { key: string; kind: 'busy'; message: string; runningOperation: OperationName }
  | { key: string; kind: 'refused'; message: string };

function shellNoticeFor(error: ApiError): ShellNotice | null {
  if (error.status === 401) return { key: 'session', kind: 'session', message: error.message };
  if (error.status === 0) return { key: 'unreachable', kind: 'unreachable', message: error.message };
  if (error.status === 503) {
    return {
      key: `unavailable:${error.message}`, kind: 'unavailable', message: error.message, remedy: remedyNamedIn(error.message)
    };
  }
  if (error.status === 409 && error.runningOperation !== null) {
    return {
      key: 'busy', kind: 'busy', message: error.message, runningOperation: error.runningOperation
    };
  }
  if (error.status === 409) return { key: `refused:${error.message}`, kind: 'refused', message: error.message };
  return null;
}

function noticeTitle(notice: ShellNotice): string {
  if (notice.kind === 'session') return 'This page has lost its session.';
  if (notice.kind === 'unreachable') return 'The server is not answering.';
  if (notice.kind === 'unavailable') return 'Not available yet.';
  if (notice.kind === 'refused') return 'Refused.';
  return `Waiting on the ${OPERATION_TITLES[notice.runningOperation].toLowerCase()}.`;
}

function ShellNotices({ notices, onDismiss }: { notices: ShellNotice[]; onDismiss: (key: string) => void }) {
  const operation = useOperation();
  const [remedyError, setRemedyError] = useState<string | null>(null);
  if (!notices.length) return null;

  async function startRemedy(remedy: RemedyOperation): Promise<void> {
    setRemedyError(null);
    try {
      if (remedy === 'index') await operation.startIndex();
      else if (remedy === 'extract-all') await operation.startExtractAll();
      else await operation.startSync({ mode: 'full', acceptDeletions: false });
    } catch (failure) {
      // A 409 has already become a notice of its own.
      const error = toApiError(failure);
      if (error.status !== 409) setRemedyError(error.message);
    }
  }

  return (
    <div className="shell-notices">
      {notices.map((notice) => {
        const tone = notice.kind === 'busy' ? 'notice-warn' : 'notice-bad';
        const remedy = notice.kind === 'unavailable' ? notice.remedy : null;
        const remedyIsRunning = remedy !== null && operation.state?.running === true && operation.state.name === remedy;
        return (
          <div key={notice.key} className={`notice ${tone}`} role={notice.kind === 'busy' ? 'status' : 'alert'}>
            <div className="notice-body">
              <p className="notice-title">{noticeTitle(notice)}</p>
              <p>{notice.message}</p>
              {remedy !== null && remedyError ? <p className="inline-error">{remedyError}</p> : null}
            </div>
            <div className="notice-actions">
              {remedy !== null ? (
                <button
                  type="button"
                  className="button button-primary button-small"
                  disabled={operation.isRunning}
                  onClick={() => {
                    void startRemedy(remedy);
                  }}
                >
                  {remedyIsRunning ? `${OPERATION_TITLES[remedy]} running…` : REMEDY_BUTTON_LABELS[remedy]}
                </button>
              ) : null}
              {notice.kind !== 'session' ? (
                <button type="button" className="icon-button" aria-label={`Dismiss: ${noticeTitle(notice)}`} onClick={() => onDismiss(notice.key)}>×</button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function App() {
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [sessionFailed, setSessionFailed] = useState(false);
  const [notices, setNotices] = useState<ShellNotice[]>([]);
  const operation = useOperation();
  useFocusKeptOnThePage();

  useEffect(() => {
    let isCurrent = true;
    getSession().then(
      (answer) => {
        if (isCurrent) setSession(answer);
      },
      () => {
        // Already announced; the header falls back to the tool's own name.
        if (isCurrent) setSessionFailed(true);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, []);

  // The next answered request takes the "not answering" notice down.
  const clearUnreachableNotice = useCallback(() => {
    setNotices((current) => (current.some((notice) => notice.kind === 'unreachable') ? current.filter((notice) => notice.kind !== 'unreachable') : current));
  }, []);
  useEffect(() => subscribeToApiSuccesses(clearUnreachableNotice), [clearUnreachableNotice]);

  useEffect(() => subscribeToApiErrors((error) => {
    // A refusal is an answer too.
    if (error.status > 0) clearUnreachableNotice();
    const notice = shellNoticeFor(error);
    if (!notice) return;
    setNotices((current) => [...current.filter((existing) => existing.key !== notice.key), notice]);
    // A 409 from a non-operation action still names a running operation: ask the registry so the notice can clear.
    if (notice.kind === 'busy') void refreshOperationState();
  }), [clearUnreachableNotice]);

  useEffect(() => {
    if (operation.state && !operation.state.running) setNotices((current) => current.filter((notice) => notice.kind !== 'busy'));
  }, [operation.state]);

  // Its tab reloads on the same event and says so if it is still missing.
  useOperationFinished((finished) => {
    if (!finished.outcome.ok) return;
    setNotices((current) => current.filter((notice) => !(notice.kind === 'unavailable' && notice.remedy === finished.name)));
  });

  const dismissNotice = useCallback((key: string) => setNotices((current) => current.filter((notice) => notice.key !== key)), []);

  const availableTabs = useMemo<readonly OpenTabName[]>(() => (session && session.tabs.length ? session.tabs : OPEN_TAB_NAMES), [session]);
  const [activeTab, setActiveTab] = useActiveTab(availableTabs);
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<OpenTabName>>(() => new Set([activeTab]));
  useEffect(() => {
    setVisitedTabs((current) => (current.has(activeTab) ? current : new Set([...current, activeTab])));
  }, [activeTab]);

  const corpusName = session ? (session.corpusName ?? 'Untitled corpus') : sessionFailed ? 'vkb open' : '';
  useEffect(() => {
    document.title = corpusName && corpusName !== 'vkb open' ? `${corpusName} — vkb open` : 'vkb open';
  }, [corpusName]);

  const tabButtons = useRef(new Map<OpenTabName, HTMLButtonElement>());

  function moveBetweenTabs(keyEvent: KeyboardEvent<HTMLDivElement>): void {
    const currentIndex = availableTabs.indexOf(activeTab);
    const lastIndex = availableTabs.length - 1;
    let targetIndex: number;
    if (keyEvent.key === 'ArrowRight') targetIndex = currentIndex >= lastIndex ? 0 : currentIndex + 1;
    else if (keyEvent.key === 'ArrowLeft') targetIndex = currentIndex <= 0 ? lastIndex : currentIndex - 1;
    else if (keyEvent.key === 'Home') targetIndex = 0;
    else if (keyEvent.key === 'End') targetIndex = lastIndex;
    else return;
    keyEvent.preventDefault();
    const targetTab = availableTabs[targetIndex];
    if (targetTab === undefined) return;
    setActiveTab(targetTab);
    tabButtons.current.get(targetTab)?.focus();
  }

  const tabProps: TabProps = { session, showTab: setActiveTab };

  return (
    <>
      <header className="shell-header">
        <div className="shell-brand">
          <span className="shell-product" aria-hidden="true">vkb</span>
          <h1 className="shell-corpus-name" title={corpusName}>{corpusName || ' '}</h1>
        </div>
        <nav className="shell-tabs" aria-label="Views of this corpus">
          <div className="tablist" role="tablist" aria-label="Views" onKeyDown={moveBetweenTabs}>
            {availableTabs.map((tab) => (
              <button
                key={tab}
                ref={(element) => {
                  if (element) tabButtons.current.set(tab, element);
                  else tabButtons.current.delete(tab);
                }}
                type="button"
                role="tab"
                id={`tab-${tab}`}
                className="tab"
                aria-selected={tab === activeTab}
                aria-controls={`panel-${tab}`}
                tabIndex={tab === activeTab ? 0 : -1}
                onClick={() => setActiveTab(tab)}
              >
                {TAB_LABELS[tab]}
              </button>
            ))}
          </div>
        </nav>
        <div className="shell-actions">
          <div className="shell-operations">
            <OperationsPanel />
          </div>
          <ThemeControl />
        </div>
      </header>
      <ShellNotices notices={notices} onDismiss={dismissNotice} />
      <main className="shell-main">
        {availableTabs.filter((tab) => visitedTabs.has(tab) || tab === activeTab).map((tab) => {
          const TabComponent = TAB_COMPONENTS[tab];
          return (
            <section
              key={tab}
              role="tabpanel"
              id={`panel-${tab}`}
              aria-labelledby={`tab-${tab}`}
              className="tab-panel"
              hidden={tab !== activeTab}
              tabIndex={0}
            >
              {/* One boundary per tab, so a throwing tab leaves the others working. */}
              <RenderErrorBoundary whatFailed={`The ${TAB_LABELS[tab]} tab`} remedy="The other tabs keep working. Try again, or reload the page.">
                <Suspense fallback={<LoadingLine label={`Loading the ${TAB_LABELS[tab]} view…`} />}>
                  <TabComponent {...tabProps} />
                </Suspense>
              </RenderErrorBoundary>
            </section>
          );
        })}
      </main>
    </>
  );
}
