type Props = {
  toolName: string;
  /** True while a change to this request is being sent. */
  busy: boolean;
  onReturn: () => void;
};

/*
 * The "Mark returned" control for one approved loan. Shown by the views only for
 * an approved request; the server decides whether the caller may use it, and
 * its answer is shown by the view. The accessible name starts with the visible
 * label ("Mark returned") so a speech-control user who says the label reaches it
 * (WCAG 2.5.3), and then names the tool.
 */
export function ReturnLoanButton({ toolName, busy, onReturn }: Props) {
  return (
    <button type="button" aria-label={`Mark returned: ${toolName}`} disabled={busy} onClick={onReturn}>
      Mark returned
    </button>
  );
}
