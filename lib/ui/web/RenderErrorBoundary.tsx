/**
 * A render error caught where it happened, so one broken view does not blank the whole page. A class,
 * because React has no hook for an error boundary. A tab whose module failed to load is offered Reload
 * page rather than Try again: `React.lazy` keeps its rejection and the browser will not refetch.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';

/** `unexplained`: the module failed for a reason of its own. */
export type TabModuleLoadCause = 'server-rebuilt' | 'server-unreachable' | 'unexplained';

export class TabModuleLoadFailure extends Error {
  readonly loadCause: TabModuleLoadCause;

  constructor(loadCause: TabModuleLoadCause, underlyingMessage: string) {
    super(underlyingMessage);
    this.name = 'TabModuleLoadFailure';
    this.loadCause = loadCause;
  }
}

/** Changes with every different build. */
const ENTRY_SCRIPT_PATTERN = /<script[^>]*\ssrc="([^"]+)"/;

/** `/` is public on loopback, so this needs no session — which a restarted server has replaced. */
async function causeOfTabModuleLoadFailure(): Promise<TabModuleLoadCause> {
  const entryThisPageRuns = document.querySelector('script[src]')?.getAttribute('src') ?? null;
  let servedDocument: string;
  try {
    const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) return 'unexplained';
    servedDocument = await response.text();
  } catch {
    return 'server-unreachable';
  }
  const entryServedNow = ENTRY_SCRIPT_PATTERN.exec(servedDocument)?.[1] ?? null;
  const pageWasRebuilt = entryThisPageRuns !== null && entryServedNow !== null && entryServedNow !== entryThisPageRuns;
  return pageWasRebuilt ? 'server-rebuilt' : 'unexplained';
}

export async function tabModuleLoadFailureFrom(failure: unknown): Promise<TabModuleLoadFailure> {
  const underlyingMessage = failure instanceof Error ? failure.message : String(failure);
  return new TabModuleLoadFailure(await causeOfTabModuleLoadFailure(), underlyingMessage);
}

const TAB_MODULE_LOAD_TITLES: Record<TabModuleLoadCause, (whatFailed: string) => string> = {
  'server-rebuilt':     () => 'vkb open was restarted since this page loaded.',
  'server-unreachable': (whatFailed) => `${whatFailed} could not be loaded: the server is not answering.`,
  'unexplained':        (whatFailed) => `${whatFailed} could not be loaded.`,
};

const TAB_MODULE_LOAD_EXPLANATIONS: Record<TabModuleLoadCause, (whatFailed: string, underlyingMessage: string) => string> = {
  'server-rebuilt':     (whatFailed) => `${whatFailed} comes with the page it belongs to, and the server running now built a different one, so it is no longer there to load.`,
  'server-unreachable': () => 'Once vkb open is running again, reload the page.',
  'unexplained':        (_whatFailed, underlyingMessage) => underlyingMessage,
};

/** A restarted server has a new session, which only the address it printed carries. */
const TAB_MODULE_LOAD_REMEDY = 'Reload the page to load it again. If the reloaded page says it has lost its session, open the address vkb open printed when it started.';

function TabModuleLoadPanel({ failure, whatFailed }: { failure: TabModuleLoadFailure; whatFailed: string }) {
  return (
    <div className="notice notice-bad" role="alert">
      <div className="notice-body">
        <p className="notice-title">{TAB_MODULE_LOAD_TITLES[failure.loadCause](whatFailed)}</p>
        <p>{TAB_MODULE_LOAD_EXPLANATIONS[failure.loadCause](whatFailed, failure.message)}</p>
        <p className="notice-hint">{TAB_MODULE_LOAD_REMEDY}</p>
      </div>
      <div className="notice-actions">
        <button type="button" className="button button-small" onClick={() => window.location.reload()}>Reload page</button>
      </div>
    </div>
  );
}

interface RenderErrorBoundaryProps {
  /** "The Search tab", "The page". */
  whatFailed: string;
  /** One sentence. */
  remedy:     string;
  children:   ReactNode;
}

interface RenderErrorBoundaryState {
  renderError: Error | null;
}

export class RenderErrorBoundary extends Component<RenderErrorBoundaryProps, RenderErrorBoundaryState> {
  override state: RenderErrorBoundaryState = { renderError: null };

  static getDerivedStateFromError(thrown: unknown): RenderErrorBoundaryState {
    return { renderError: thrown instanceof Error ? thrown : new Error(String(thrown)) };
  }

  override componentDidCatch(thrown: unknown, errorInfo: ErrorInfo): void {
    console.error(`${this.props.whatFailed} stopped on a render error:`, thrown, errorInfo.componentStack);
  }

  override render(): ReactNode {
    const { renderError } = this.state;
    if (renderError === null) return this.props.children;
    if (renderError instanceof TabModuleLoadFailure) return <TabModuleLoadPanel failure={renderError} whatFailed={this.props.whatFailed} />;
    return (
      <div className="notice notice-bad" role="alert">
        <div className="notice-body">
          <p className="notice-title">{this.props.whatFailed} stopped on an error.</p>
          <p>{renderError.message}</p>
          <p className="notice-hint">{this.props.remedy}</p>
        </div>
        <div className="notice-actions">
          <button type="button" className="button button-small" onClick={() => this.setState({ renderError: null })}>Try again</button>
        </div>
      </div>
    );
  }
}
