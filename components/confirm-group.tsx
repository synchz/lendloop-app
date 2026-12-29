"use client";

import { useEffect, useRef, type ReactNode } from "react";

type Props = {
  /** Accessible name of the group, for example "Confirm decline of request for …". */
  label: string;
  /** The question shown above the buttons. */
  children: ReactNode;
  confirmText: string;
  confirmClassName: string;
  /** True while a change is being sent; both buttons wait. */
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Id of the button that opened this step. Focus goes back to it if the step closes with focus lost. */
  returnFocusId: string;
};

/*
 * A confirmation step shown in place of the button that asked for it, in the same
 * style as the listing removal step. When it opens, focus moves to the group, so a
 * screen reader reads the question and the next Tab reaches the confirm button.
 * When it closes and focus would be lost with it (Cancel, or the confirm button
 * going away), focus goes back to the button that opened it if that button is on
 * the page again. It decides nothing: the server checks every change.
 */
export function ConfirmGroup({
  label,
  children,
  confirmText,
  confirmClassName,
  busy,
  onConfirm,
  onCancel,
  returnFocusId,
}: Props) {
  const group = useRef<HTMLDivElement>(null);

  useEffect(() => {
    group.current?.focus();
    return () => {
      const active = document.activeElement;
      if (active === null || active === document.body || !active.isConnected) {
        document.getElementById(returnFocusId)?.focus();
      }
    };
  }, [returnFocusId]);

  return (
    <div ref={group} className="confirm-group" role="group" aria-label={label} tabIndex={-1}>
      <p>{children}</p>
      <div className="form-actions">
        <button type="button" className={confirmClassName} disabled={busy} onClick={onConfirm}>
          {confirmText}
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
