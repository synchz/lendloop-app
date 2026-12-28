type Props = {
  toolName: string;
  /** First day of the loan (UTC date). Named in the accessible name with endDate. */
  startDate?: string;
  /** Last day of the loan (UTC date). Named in the accessible name with startDate. */
  endDate?: string;
  /** True while a change to this request is being sent. */
  busy: boolean;
  onReturn: () => void;
};

/*
 * The "Mark returned" control for one approved loan. Shown by the views only for
 * an approved request; the server decides whether the caller may use it, and
 * its answer is shown by the view. The accessible name starts with the visible
 * label ("Mark returned") so a speech-control user who says the label reaches it
 * (WCAG 2.5.3), then names the tool and, when both dates are given, the date
 * range, so two loans of one tool are told apart.
 */
export function ReturnLoanButton({ toolName, startDate, endDate, busy, onReturn }: Props) {
  const range = startDate && endDate ? `, ${startDate} to ${endDate}` : "";
  return (
    <button
      type="button"
      className="btn btn-secondary"
      aria-label={`Mark returned: ${toolName}${range}`}
      disabled={busy}
      onClick={onReturn}
    >
      Mark returned
    </button>
  );
}
