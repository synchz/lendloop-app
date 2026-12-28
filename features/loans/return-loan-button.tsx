type Props = {
  toolName: string;
  /** True while a change to this request is being sent. */
  busy: boolean;
  onReturn: () => void;
};

/*
 * The "Mark returned" control for one approved loan. Shown by the views only for
 * an approved request; the server decides whether the caller may use it, and
 * its answer is shown by the view.
 */
export function ReturnLoanButton({ toolName, busy, onReturn }: Props) {
  return (
    <button type="button" aria-label={`Mark ${toolName} as returned`} disabled={busy} onClick={onReturn}>
      Mark returned
    </button>
  );
}
