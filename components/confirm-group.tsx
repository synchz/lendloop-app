"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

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
  /**
   * Id of an element that stays on the page when the step is done, such as the
   * request card. Focus goes there when the opening button is gone too (the change
   * went through, so the request no longer offers it).
   */
  fallbackFocusId?: string;
};

/*
 * A confirmation step shown in place of the button that asked for it, in the same
 * style as the listing removal step. When it opens, focus moves to the group, so a
 * screen reader reads the question and the next Tab reaches the confirm button.
 * The question is the group's description (aria-describedby), so it is read with
 * the group's name. When it closes and focus would be lost with it (Cancel, or the
 * confirm button going away), focus goes back to the button that opened it if that
 * button is on the page again, else to the fallback element, if one is given. After
 * a change that went through, the button is gone: a Convex mutation resolves only
 * once the queries show its result, so the step closes after the row has changed.
 * It decides nothing: the server checks every change.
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
  fallbackFocusId,
}: Props) {
  const group = useRef<HTMLDivElement>(null);
  const questionId = useId();

  useEffect(() => {
    group.current?.focus();
    return () => {
      const active = document.activeElement;
      if (active === null || active === document.body || !active.isConnected) {
        const target =
          document.getElementById(returnFocusId) ??
          (fallbackFocusId === undefined ? null : document.getElementById(fallbackFocusId));
        target?.focus();
      }
    };
  }, [returnFocusId, fallbackFocusId]);

  return (
    <div
      ref={group}
      className="confirm-group"
      role="group"
      aria-label={label}
      aria-describedby={questionId}
      tabIndex={-1}
    >
      <p id={questionId}>{children}</p>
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
