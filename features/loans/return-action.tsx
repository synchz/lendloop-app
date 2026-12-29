import { useId } from "react";

import { ConfirmGroup } from "@/components/confirm-group";

import { ReturnLoanButton, returnLabel } from "./return-loan-button";

type Props = {
  toolName: string;
  startDate: string;
  endDate: string;
  /** True while any change is being sent; every button waits. */
  busy: boolean;
  /** True while this loan's return waits for confirmation. */
  confirming: boolean;
  onAsk: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  /** Id of the request card, for focus once the loan is returned. */
  cardId?: string;
};

/*
 * "Mark returned" for one approved loan, with its confirmation step: marking a
 * loan returned is final, so the button first opens a confirmation in its place.
 * The button's element id comes from useId, so no request id reaches the page.
 */
export function ReturnAction({
  toolName,
  startDate,
  endDate,
  busy,
  confirming,
  onAsk,
  onConfirm,
  onCancel,
  cardId,
}: Props) {
  const triggerId = useId();
  if (confirming) {
    return (
      <ConfirmGroup
        label={`Confirm return of ${returnLabel(toolName, startDate, endDate)}`}
        confirmText="Confirm return"
        confirmClassName="btn btn-primary"
        busy={busy}
        onConfirm={onConfirm}
        onCancel={onCancel}
        returnFocusId={triggerId}
        fallbackFocusId={cardId}
      >
        Mark &ldquo;{toolName}&rdquo; ({startDate} to {endDate}) as returned? This ends the loan and can&apos;t be
        undone.
      </ConfirmGroup>
    );
  }
  return (
    <div className="card-actions">
      <ReturnLoanButton
        id={triggerId}
        toolName={toolName}
        startDate={startDate}
        endDate={endDate}
        busy={busy}
        onReturn={onAsk}
      />
    </div>
  );
}
