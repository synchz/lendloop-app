import { labelFor } from "@/features/tools/messages";

import { statusLabel } from "./messages";

type Props = {
  toolName: string;
  category: string;
  startDate: string;
  endDate: string;
  status: string;
  overdue: boolean;
  /** Incoming requests only: a short, non-contact label for the borrower. */
  borrowerRef?: string;
};

function statusBadgeClass(status: string): string {
  switch (status) {
    case "pending": return "badge badge-pending";
    case "approved": return "badge badge-approved";
    case "declined": return "badge badge-declined";
    case "returned": return "badge badge-returned";
    default: return "badge badge-declined";
  }
}

/*
 * The text of one request row. Fields are read by name, so extra properties
 * (an id, an owner, contact data) are never rendered. The status and the
 * overdue note are words, not colour.
 */
export function RequestSummary({ toolName, category, startDate, endDate, status, overdue, borrowerRef }: Props) {
  return (
    <>
      <strong className="card-heading">{toolName}</strong>
      <div className="card-meta">
        <span className="badge badge-category">{`Category: ${labelFor(category)}`}</span>
        <span>{`Dates: ${startDate} to ${endDate}`}</span>
        <span className={statusBadgeClass(status)}>{`Status: ${statusLabel(status)}`}</span>
        {borrowerRef === undefined ? null : (
          <span>{`Requested by ${borrowerRef}`}</span>
        )}
      </div>
      {overdue ? <p className="overdue-note">Overdue: the end date has passed. Please return the tool.</p> : null}
    </>
  );
}
