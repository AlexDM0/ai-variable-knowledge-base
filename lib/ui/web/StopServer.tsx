/**
 * Stopping the `vkb open` server from the page, and the page it leaves behind. One component for the
 * Operations panel and the Config tab, so both ask and refuse alike. The stopped page is portalled
 * into `<body>`: the header's backdrop filter would confine a fixed overlay inside it.
 */
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import { createPortal }                                from 'react-dom';
import { stopServer, toApiError }                      from './Api';
import { ConfirmDialog }                               from './ConfirmDialog';
import { OPERATION_DESCRIPTIONS, useOperation }        from './UseOperation';
import { abandonStagedLabels, useLabelStagingIsDirty } from './UseStagedLabels';

let serverHasStopped = false;
const stopListeners = new Set<() => void>();

function subscribeToServerStop(listener: () => void): () => void {
  stopListeners.add(listener);
  return () => {
    stopListeners.delete(listener);
  };
}

function markServerStopped(): void {
  serverHasStopped = true;
  for (const listener of stopListeners) listener();
}

export function useServerHasStopped(): boolean {
  return useSyncExternalStore(subscribeToServerStop, () => serverHasStopped);
}

export function StopServerButton({ label = 'Stop server' }: { label?: string }) {
  const operation = useOperation();
  const labelStagingIsDirty = useLabelStagingIsDirty();
  const [asking, setAsking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const runningOperation = operation.isRunning ? operation.state?.name ?? null : null;

  async function stop(): Promise<void> {
    setStopping(true);
    setFailure(null);
    try {
      await stopServer();
      abandonStagedLabels();
      setAsking(false);
      markServerStopped();
    } catch (stopFailure) {
      setFailure(toApiError(stopFailure).message);
    } finally {
      setStopping(false);
    }
  }

  return (
    <span className="stop-server">
      <button
        type="button"
        className="button"
        disabled={runningOperation !== null || stopping}
        title={runningOperation ? `Waiting on ${OPERATION_DESCRIPTIONS[runningOperation]}: stopping the server now would cut it off.` : undefined}
        onClick={() => {
          setFailure(null);
          setAsking(true);
        }}
      >
        {stopping ? 'Stopping…' : `${label}…`}
      </button>
      {failure && !asking ? <span className="inline-error" role="alert">{failure}</span> : null}
      <ConfirmDialog
        open={asking}
        title="Stop the vkb open server?"
        confirmLabel="Stop server"
        tone="danger"
        confirmDisabled={stopping || runningOperation !== null}
        onConfirm={() => {
          void stop();
        }}
        onCancel={() => setAsking(false)}
      >
        <p>This page stops working until <code>vkb open</code> is run again in a terminal. Nothing on disk changes.</p>
        {labelStagingIsDirty ? <p className="tone-warn">The Labels tab has staged changes that are not committed. Stopping the server discards them.</p> : null}
        {failure ? <p className="inline-error" role="alert">{failure}</p> : null}
      </ConfirmDialog>
    </span>
  );
}

const PAGE_ROOT_ELEMENT_ID = 'root';

/**
 * Everything behind it is made `inert`, not only covered: `aria-modal` alone left controls reachable
 * with Tab on a page whose server is gone.
 */
export function ServerStoppedOverlay() {
  const stopped = useServerHasStopped();
  const headingReference = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!stopped) return undefined;
    const pageRoot = document.getElementById(PAGE_ROOT_ELEMENT_ID);
    pageRoot?.setAttribute('inert', '');
    headingReference.current?.focus();
    return () => pageRoot?.removeAttribute('inert');
  }, [stopped]);
  if (!stopped) return null;
  return createPortal(
    <div className="server-stopped" role="alertdialog" aria-modal="true" aria-labelledby="server-stopped-heading">
      <div className="server-stopped-card">
        <h2 id="server-stopped-heading" ref={headingReference} tabIndex={-1}>vkb open has stopped</h2>
        <p>
          The server this page talks to is no longer running. Run <code>vkb open</code> in a terminal to start it again, and open the address it prints. This tab
          can be closed.
        </p>
      </div>
    </div>,
    document.body,
  );
}
