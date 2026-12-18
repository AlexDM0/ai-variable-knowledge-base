/** The small parts every tab is built from, and where keyboard focus goes when the control holding it disappears. */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { openDocumentInApplication, toApiError, type ApiError }      from './Api';
import { OPERATIONS_STATUS_ELEMENT_ID, operationWasJustStartedHere } from './UseOperation';

// Keeping keyboard focus on the page

/** Nearest first when matched against ancestors: an open dialog, the Operations panel, a tab panel. */
const FOCUS_CONTAINER_SELECTOR = 'dialog[open], [data-focus-container], [role="tabpanel"]';

const FOCUSABLE_SELECTOR = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** Attached, enabled, laid out, and not inside something inert. */
export function canHoldFocus(element: Element | null | undefined): element is HTMLElement {
  return element instanceof HTMLElement
    && element.isConnected
    && !element.matches(':disabled')
    && element.closest('[inert]') === null
    && element.getClientRects().length > 0;
}

/** Nearest first. Ask while the element is still attached: a removed element has no ancestors. */
export function focusContainersAround(element: Element): Element[] {
  const containers: Element[] = [];
  let container = element.parentElement?.closest(FOCUS_CONTAINER_SELECTOR) ?? null;
  while (container !== null) {
    containers.push(container);
    container = container.parentElement?.closest(FOCUS_CONTAINER_SELECTOR) ?? null;
  }
  return containers;
}

function focusTargetIn(container: Element | null): HTMLElement | null {
  if (container === null) return null;
  if (container.hasAttribute('tabindex') && canHoldFocus(container)) return container;
  return [...container.querySelectorAll(FOCUSABLE_SELECTOR)].find(canHoldFocus) ?? null;
}

/**
 * Focus lent on behalf of a control that was only disabled, handed back when it can hold focus again,
 * as long as focus has not moved meanwhile. Never lent to the Operations status, which lasts as long
 * as the operation.
 */
let focusLoan: { owner: HTMLElement; lentTo: HTMLElement } | null = null;

/**
 * Moves focus to the Operations status when this page has just started an operation from a tab, else
 * to the nearest container still showing, else to the visible tab panel — never `<body>`, where a
 * keyboard or screen-reader user has to start over. While `owner` is still in the page, focus is lent.
 */
export function focusSomewhereStable(recordedContainers: readonly Element[], owner: HTMLElement | null = null): void {
  const nearestContainer = recordedContainers.find((container) => focusTargetIn(container) !== null) ?? null;
  const operationsStatus = document.getElementById(OPERATIONS_STATUS_ELEMENT_ID);
  const wasInATab = nearestContainer === null || nearestContainer.matches('[role="tabpanel"]');
  const sentToTheOperation = wasInATab && operationWasJustStartedHere() && canHoldFocus(operationsStatus);
  const target = (sentToTheOperation ? operationsStatus : null)
    ?? focusTargetIn(nearestContainer)
    ?? focusTargetIn(document.querySelector('[role="tabpanel"]:not([hidden])'));
  target?.focus({ preventScroll: true });
  focusLoan = target !== null && owner !== null && owner.isConnected && !sentToTheOperation ? { owner, lentTo: target } : null;
}

/**
 * Keeps keyboard focus on the page when the control holding it is disabled or removed; installed once,
 * by the shell. It rescues only what the person did not choose: a pointer press or focus leaving a
 * usable control forgets the control. Containers are recorded on focus, since a removed control has none.
 */
export function useFocusKeptOnThePage(): void {
  useEffect(() => {
    let lastFocused: HTMLElement | null = null;
    let lastFocusedContainers: Element[] = [];

    const recordFocus = (focusEvent: FocusEvent): void => {
      if (!(focusEvent.target instanceof HTMLElement)) return;
      if (focusLoan !== null && focusEvent.target !== focusLoan.lentTo) focusLoan = null;
      lastFocused = focusEvent.target;
      lastFocusedContainers = focusContainersAround(focusEvent.target);
    };
    const forgetOnDeliberateBlur = (focusEvent: FocusEvent): void => {
      if (focusEvent.relatedTarget === null && focusEvent.target === lastFocused && canHoldFocus(lastFocused)) lastFocused = null;
    };
    const forgetOnPointerElsewhere = (pointerEvent: PointerEvent): void => {
      focusLoan = null;
      if (lastFocused && !(pointerEvent.target instanceof Node && lastFocused.contains(pointerEvent.target))) lastFocused = null;
    };
    // A window without focus moves focus without firing `focusin`, so a click records what holds focus too.
    const recordFocusOnClick = (): void => {
      const { activeElement } = document;
      if (!(activeElement instanceof HTMLElement) || activeElement === document.body || activeElement === lastFocused) return;
      lastFocused = activeElement;
      lastFocusedContainers = focusContainersAround(activeElement);
    };
    const returnLentFocus = (): boolean => {
      if (focusLoan === null) return false;
      const { owner, lentTo } = focusLoan;
      if (!owner.isConnected) focusLoan = null;
      if (!canHoldFocus(owner) || document.activeElement !== lentTo) return false;
      focusLoan = null;
      owner.focus({ preventScroll: true });
      return true;
    };
    const rescueFocus = (): void => {
      if (returnLentFocus()) return;
      const { activeElement } = document;
      const focusFell = activeElement === null || activeElement === document.body || activeElement === document.documentElement;
      if (!focusFell) {
        // Chrome can leave a disabled control as the active element: focus has not fallen, but is just as lost.
        if (activeElement instanceof HTMLElement && !canHoldFocus(activeElement)) focusSomewhereStable(focusContainersAround(activeElement), activeElement);
        return;
      }
      if (lastFocused !== null && !canHoldFocus(lastFocused)) focusSomewhereStable(lastFocusedContainers, lastFocused);
    };

    const observer = new MutationObserver(rescueFocus);
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'inert', 'open']
    });
    document.addEventListener('focusin', recordFocus);
    document.addEventListener('focusout', forgetOnDeliberateBlur);
    document.addEventListener('pointerdown', forgetOnPointerElsewhere, true);
    document.addEventListener('click', recordFocusOnClick, true);
    return () => {
      focusLoan = null;
      observer.disconnect();
      document.removeEventListener('focusin', recordFocus);
      document.removeEventListener('focusout', forgetOnDeliberateBlur);
      document.removeEventListener('pointerdown', forgetOnPointerElsewhere, true);
      document.removeEventListener('click', recordFocusOnClick, true);
    };
  }, []);
}

// The parts

export function LoadingLine({ label }: { label: string }) {
  return <p className="loading-line" role="status">{label}</p>;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="empty-state">{children}</p>;
}

/** In the sentence the server wrote for a person. */
export function ErrorNotice({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  return (
    <div className="notice notice-bad" role="alert">
      <p className="notice-body">{error.message}</p>
      {onRetry ? (
        <div className="notice-actions">
          <button type="button" className="button button-small" onClick={onRetry}>Try again</button>
        </div>
      ) : null}
    </div>
  );
}

export interface SectionHeadingProps {
  title:     string;
  /** So a region can be labelled by it. */
  id?:       string;
  detail?:   ReactNode;
  children?: ReactNode;
}

export function SectionHeading({
  title, id, detail, children,
}: SectionHeadingProps) {
  return (
    <div className="section-heading">
      <h2 id={id}>{title}</h2>
      {detail !== undefined && detail !== null ? <span className="section-detail">{detail}</span> : null}
      {children ? <div className="section-actions">{children}</div> : null}
    </div>
  );
}

/** `aria-pressed` carries its state, so a screen reader hears it. */
export function Chip({ pressed, onToggle, children }: { pressed: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button type="button" className="chip" aria-pressed={pressed} onClick={onToggle}>{children}</button>
  );
}

/** The one spelling of the mark. */
export function ConfidentialMark() {
  return <span className="confidential-mark" title="Marked confidential in the corpus.">🔒 confidential</span>;
}

export interface ConfirmButtonProps {
  label:         string;
  /** Says what it will do. */
  prompt:        string;
  /** The label when absent. */
  confirmLabel?: string;
  disabled?:     boolean;
  onConfirm():  void;
}

/**
 * An action that asks first, in place: the button becomes the question and two answers. The swap
 * removes the focused element, so asking moves focus to Cancel (the safe answer to a stray Enter) and
 * answering moves it back to the button — or, when the button returns disabled, to `focusSomewhereStable`.
 */
export function ConfirmButton({
  label, prompt, confirmLabel, disabled = false, onConfirm,
}: ConfirmButtonProps) {
  const [asking, setAsking] = useState(false);
  const actionButtonReference = useRef<HTMLButtonElement>(null);
  const cancelButtonReference = useRef<HTMLButtonElement>(null);
  /** Null when nothing was pressed, so a mount moves nothing. */
  const focusAfterSwap = useRef<'question' | 'button' | null>(null);
  const containersWhenAnswered = useRef<Element[]>([]);
  const promptId = useId();

  useLayoutEffect(() => {
    const destination = focusAfterSwap.current;
    focusAfterSwap.current = null;
    if (destination === 'question') cancelButtonReference.current?.focus();
    if (destination !== 'button') return;
    const actionButton = actionButtonReference.current;
    if (canHoldFocus(actionButton)) actionButton.focus();
    else focusSomewhereStable(actionButton ? focusContainersAround(actionButton) : containersWhenAnswered.current, actionButtonReference.current);
  }, [asking]);

  function answer(confirmed: boolean, answeringButton: Element): void {
    containersWhenAnswered.current = focusContainersAround(answeringButton);
    focusAfterSwap.current = 'button';
    setAsking(false);
    if (confirmed) onConfirm();
  }

  if (!asking) {
    return (
      <button
        ref={actionButtonReference}
        type="button"
        className="button"
        disabled={disabled}
        onClick={() => {
          focusAfterSwap.current = 'question';
          setAsking(true);
        }}
      >
        {label}…
      </button>
    );
  }
  return (
    <div
      className="confirm-row"
      role="group"
      aria-label={label}
      onKeyDown={(keyEvent) => {
        if (keyEvent.key !== 'Escape') return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        answer(false, keyEvent.currentTarget);
      }}
    >
      <span id={promptId} className="confirm-prompt">{prompt}</span>
      <button
        type="button"
        className="button button-primary"
        disabled={disabled}
        aria-describedby={promptId}
        onClick={(clickEvent) => answer(true, clickEvent.currentTarget)}
      >
        {confirmLabel ?? label}
      </button>
      <button
        ref={cancelButtonReference}
        type="button"
        className="button button-quiet"
        aria-describedby={promptId}
        onClick={(clickEvent) => answer(false, clickEvent.currentTarget)}
      >
        Cancel
      </button>
    </div>
  );
}

export type OpenAttempt = { kind: 'idle' } | { kind: 'opening' } | { kind: 'opened' } | { kind: 'failed'; message: string };

export interface OpenInApplication {
  attempt: OpenAttempt;
  open():  Promise<void>;
}

/** Shared so every control that opens a working-copy file says the same thing. */
export function useOpenInApplication(documentPath: string): OpenInApplication {
  const [attempt, setAttempt] = useState<OpenAttempt>({ kind: 'idle' });

  async function open(): Promise<void> {
    if (attempt.kind === 'opening') return;
    setAttempt({ kind: 'opening' });
    try {
      await openDocumentInApplication(documentPath);
      setAttempt({ kind: 'opened' });
    } catch (failure) {
      setAttempt({ kind: 'failed', message: toApiError(failure).message });
    }
  }

  return { attempt, open };
}

/** Empty, and hidden by the stylesheet, until there is something to say. */
export function OpenAttemptStatus({ attempt }: { attempt: OpenAttempt }) {
  return (
    <span className={attempt.kind === 'failed' ? 'inline-error' : 'inline-status'} role="status">
      {attempt.kind === 'opened' ? 'Opened in its application.' : attempt.kind === 'failed' ? attempt.message : ''}
    </span>
  );
}

/** Opens the working-copy file, never a source path, in the application the operating system picks. */
export function OpenInApplicationButton({ documentPath }: { documentPath: string }) {
  const { attempt, open } = useOpenInApplication(documentPath);

  return (
    <span className="open-in-application">
      {/* Busy rather than disabled: disabling under the pointer would drop keyboard focus. */}
      <button
        type="button"
        className="button button-small"
        aria-busy={attempt.kind === 'opening'}
        aria-label={`Open in application: ${documentPath}`}
        onClick={() => {
          void open();
        }}
      >
        Open in application
      </button>
      <OpenAttemptStatus attempt={attempt} />
    </span>
  );
}

export function PlaceholderPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="placeholder-panel" aria-label={title}>
      <h2>{title}</h2>
      <p>{children}</p>
    </section>
  );
}
