import { labelFor } from "@/features/tools/messages";

import { statusBadgeClass, statusLabel, timeAgo, utcMinute } from "./messages";

type Props = {
  toolName: string;
  category: string;
  startDate: string;
  endDate: string;
  status: string;
  overdue: boolean;
  /** Incoming requests only: a short, non-contact label for the borrower. */
  borrowerRef?: string;
  /** Overdue loans: when the latest reminder was recorded as sent (epoch ms), or null. */
  lastReminderAt?: number | null;
  /** The clock for "… ago" (epoch ms). Without it only the UTC time is shown. */
  now?: number;
};

/*
 * The text of one request row. Fields are read by name, so extra properties
 * (an id, an owner, contact data) are never rendered. The status and the
 * overdue note are words, not colour. For an overdue loan, the latest reminder
 * recorded as sent is shown as "… ago" with its UTC date and time alongside.
 */
export function RequestSummary({
  toolName,
  category,
  startDate,
  endDate,
  status,
  overdue,
  borrowerRef,
  lastReminderAt,
  now,
}: Props) {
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
      {overdue && typeof lastReminderAt === "number" ? (
        <p className="reminder-note">
          {`${borrowerRef === undefined ? "Reminder" : "Reminder to the borrower"} recorded `}
          {now === undefined ? (
            <time dateTime={new Date(lastReminderAt).toISOString()}>{`on ${utcMinute(lastReminderAt)}`}</time>
          ) : (
            <>
              {`${timeAgo(lastReminderAt, now)} `}
              <time dateTime={new Date(lastReminderAt).toISOString()}>{`(${utcMinute(lastReminderAt)})`}</time>
            </>
          )}
          .
        </p>
      ) : null}
    </>
  );
}
