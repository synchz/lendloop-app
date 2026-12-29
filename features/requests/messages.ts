import { GENERIC_ERROR_MESSAGE } from "@/features/tools/messages";

/*
 * Plain-language text for the stable error codes the request and return
 * functions give. The server decides; the UI only shows its answer. Unknown
 * codes and errors without a code get one generic message, so no technical
 * detail is shown. A missing request and someone else's request give the same
 * code, so there is only one sentence for both.
 */
const MESSAGES: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Your session has ended. Please sign in again.",
  USER_NOT_FOUND: "Your account is not ready yet. Please try again.",
  TOOL_NOT_FOUND: "That tool can't be requested.",
  TOOL_REMOVED: "This tool has been removed, so it can't be borrowed or approved.",
  SELF_BORROW_FORBIDDEN: "You can't borrow your own tool.",
  DATE_OVERLAP: "Those dates overlap a loan that is already approved. Choose different dates.",
  INVALID_DATE: "Enter real calendar dates.",
  INVALID_DATE_RANGE:
    "Choose dates that start no earlier than today and no later than 90 days ahead, end on or after the start, and cover no more than 14 days.",
  REQUEST_NOT_FOUND: "That request is not available to you.",
  FORBIDDEN: "You can't do that with this request.",
  INVALID_STATE_TRANSITION: "This request has already moved on, so that step is no longer possible.",
  REQUEST_WINDOW_EXPIRED:
    "The start date has passed, so this request can no longer be approved. You can decline it.",
  OVERDUE_LOAN_BLOCKING:
    "An earlier loan of this tool has not been returned yet, so no new request can be approved until it is.",
};

export function describeRequestError(code: unknown): string {
  if (typeof code === "string" && Object.hasOwn(MESSAGES, code)) return MESSAGES[code];
  return GENERIC_ERROR_MESSAGE;
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: "Pending decision",
  approved: "Approved",
  declined: "Declined",
  returned: "Returned",
};

/** The status in words, so it never rests on colour alone. */
export function statusLabel(status: string): string {
  return Object.hasOwn(STATUS_LABELS, status) ? STATUS_LABELS[status] : "Unknown";
}

const STATUS_BADGE_CLASSES: Readonly<Record<string, string>> = {
  pending: "badge badge-pending",
  approved: "badge badge-approved",
  declined: "badge badge-declined",
  returned: "badge badge-returned",
};

/**
 * The badge classes for a request or loan status. The one mapping for every view
 * that shows a status; an unknown status gets the muted badge. The badge always
 * carries the status in words as well (see statusLabel).
 */
export function statusBadgeClass(status: string): string {
  return Object.hasOwn(STATUS_BADGE_CLASSES, status) ? STATUS_BADGE_CLASSES[status] : "badge badge-declined";
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** How long ago an instant was, in whole minutes, hours or days: "just now", "1 hour ago", "2 days ago". */
export function timeAgo(instantMs: number, nowMs: number): string {
  const elapsed = nowMs - instantMs;
  // A clock a little behind the server's must not show a time in the future.
  if (elapsed < MINUTE_MS) return "just now";
  if (elapsed < HOUR_MS) return `${plural(Math.floor(elapsed / MINUTE_MS), "minute", "minutes")} ago`;
  if (elapsed < DAY_MS) return `${plural(Math.floor(elapsed / HOUR_MS), "hour", "hours")} ago`;
  return `${plural(Math.floor(elapsed / DAY_MS), "day", "days")} ago`;
}

/** An instant as a UTC date and time to the minute: "2026-12-27 09:00 UTC". */
export function utcMinute(instantMs: number): string {
  const iso = new Date(instantMs).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}
