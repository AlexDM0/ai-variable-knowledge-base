/**
 * A modal confirmation for actions that cannot be taken back or that reach off the machine. The focus
 * trap is completed by hand because `showModal` alone lets Tab walk out to the browser chrome. Cancel
 * takes focus first, the safe answer to a stray Enter. The opener's containers are recorded on open,
 * since the opener may be gone on close (removing a source removes its row).
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode
} from 'react';
import { canHoldFocus, focusContainersAround, focusSomewhereStable } from './SharedComponents';

const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ConfirmDialogProps {
  open:             boolean;
  /** The dialog's heading. */
  title:            string;
  children:         ReactNode;
  confirmLabel:     string;
  cancelLabel?:     string;
  /** `danger` when the action deletes something or cannot be taken back. */
  tone?:            'default' | 'danger';
  confirmDisabled?: boolean;
  onConfirm():      void;
  onCancel():       void;
}

export function ConfirmDialog({
  open, title, children, confirmLabel, cancelLabel = 'Cancel', tone = 'default', confirmDisabled = false, onConfirm, onCancel,
}: ConfirmDialogProps) {
  const dialogReference = useRef<HTMLDialogElement>(null);
  const cancelButtonReference = useRef<HTMLButtonElement>(null);
  const focusToReturnTo = useRef<HTMLElement | null>(null);
  const containersAroundOpener = useRef<Element[]>([]);
  const titleId = useId();
  const bodyId = useId();

  useLayoutEffect(() => {
    const dialog = dialogReference.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      focusToReturnTo.current = opener;
      containersAroundOpener.current = opener ? focusContainersAround(opener) : [];
      dialog.showModal();
      cancelButtonReference.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
      returnFocus(focusToReturnTo.current, containersAroundOpener.current);
    }
  }, [open]);

  // Unmounted while open still gives focus back.
  useEffect(() => () => {
    if (dialogReference.current?.open) {
      dialogReference.current.close();
      returnFocus(focusToReturnTo.current, containersAroundOpener.current);
    }
  }, []);

  function keepFocusInside(keyEvent: KeyboardEvent<HTMLDialogElement>): void {
    if (keyEvent.key === 'Escape') {
      // Handled here so the parent decides whether to close, and stopped so an enclosing Operations panel stays open.
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      onCancel();
      return;
    }
    if (keyEvent.key !== 'Tab') return;
    const dialog = dialogReference.current;
    if (!dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((element) => element.offsetParent !== null);
    const firstFocusable = focusable[0];
    const lastFocusable = focusable[focusable.length - 1];
    if (!firstFocusable || !lastFocusable) return;
    if (keyEvent.shiftKey && document.activeElement === firstFocusable) {
      keyEvent.preventDefault();
      lastFocusable.focus();
    } else if (!keyEvent.shiftKey && document.activeElement === lastFocusable) {
      keyEvent.preventDefault();
      firstFocusable.focus();
    }
  }

  function cancelOnBackdrop(clickEvent: MouseEvent<HTMLDialogElement>): void {
    // The content fills the box, so a click targeting the dialog itself landed on the backdrop.
    if (clickEvent.target === dialogReference.current) onCancel();
  }

  return (
    <dialog
      ref={dialogReference}
      className="confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onKeyDown={keepFocusInside}
      onClick={cancelOnBackdrop}
      onCancel={(cancelEvent) => {
        cancelEvent.preventDefault();
        onCancel();
      }}
    >
      <div className="confirm-dialog-content">
        <h2 id={titleId} className="confirm-dialog-title">{title}</h2>
        <div id={bodyId} className="confirm-dialog-body">{children}</div>
        <div className="confirm-dialog-actions">
          <button ref={cancelButtonReference} type="button" className="button" onClick={onCancel}>{cancelLabel}</button>
          <button
            type="button"
            className={`button ${tone === 'danger' ? 'button-danger' : 'button-primary'}`}
            aria-disabled={confirmDisabled || undefined}
            onClick={() => {
              if (!confirmDisabled) onConfirm();
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function returnFocus(opener: HTMLElement | null, containersAroundOpener: readonly Element[]): void {
  if (canHoldFocus(opener)) opener.focus({ preventScroll: true });
  else focusSomewhereStable(containersAroundOpener);
}
