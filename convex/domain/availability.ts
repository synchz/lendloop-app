/*
 * Request window and availability rules. Pure functions: no framework imports.
 *
 * All dates are UTC calendar dates (YYYY-MM-DD) and ranges are inclusive.
 * `today` is always derived by the server clock (see ./dates todayUtc); it is
 * never read from a client or from n8n.
 *
 * - Pending requests do not reserve a tool and may overlap each other, with one
 *   exception (Decision 0012): one borrower may not hold two overlapping pending
 *   requests for the same tool, and may hold at most
 *   LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER pending requests across all tools.
 *   Different borrowers may still hold overlapping pending requests.
 * - Only approved loans block overlapping requests.
 * - An approved loan whose end date is before today and that is not returned is
 *   overdue. It makes the tool unavailable and blocks every approval for that
 *   tool, including future ranges, until it is returned. Request creation is
 *   not blocked by it; creation only rejects overlap with approved loans.
 * - A future approved loan does not make the tool unavailable today.
 */
import { LIMITS, type BorrowStatus, type ToolStatus } from "./catalog";
import {
  addDays,
  inclusiveDays,
  isBefore,
  isOverdueOn,
  isValidDateString,
  rangesOverlap,
} from "./dates";
import { fail, ok, type Result } from "./errors";

export type Loan = { id: string; startDate: string; endDate: string; status: BorrowStatus };

export type RequestPhase = "create" | "approve";

/*
 * Checks a requested range against the request window.
 *
 * INVALID_DATE         a value is not a real YYYY-MM-DD date
 * INVALID_DATE_RANGE   end before start, longer than 14 inclusive days, or a
 *                      start date more than 90 days ahead (and, on creation, a
 *                      start date in the past)
 * REQUEST_WINDOW_EXPIRED  on approval only: the start date is now in the past
 */
export function validateRequestDates(input: {
  startDate: string;
  endDate: string;
  today: string;
  phase: RequestPhase;
}): Result<true> {
  const { startDate, endDate, today, phase } = input;
  if (!isValidDateString(startDate) || !isValidDateString(endDate)) return fail("INVALID_DATE");
  if (isBefore(endDate, startDate)) return fail("INVALID_DATE_RANGE");
  if (inclusiveDays(startDate, endDate) > LIMITS.MAX_LOAN_DAYS) return fail("INVALID_DATE_RANGE");
  if (isBefore(startDate, today)) {
    return fail(phase === "approve" ? "REQUEST_WINDOW_EXPIRED" : "INVALID_DATE_RANGE");
  }
  if (isBefore(addDays(today, LIMITS.MAX_START_DAYS_AHEAD), startDate)) return fail("INVALID_DATE_RANGE");
  return ok(true);
}

/** An approved loan that has not been returned and ended before today. */
export function isOverdueLoan(loan: Loan, today: string): boolean {
  return loan.status === "approved" && isOverdueOn(loan.endDate, today);
}

/** True when any loan in the list is overdue. */
export function hasOverdueLoan(loans: readonly Loan[], today: string): boolean {
  return loans.some((loan) => isOverdueLoan(loan, today));
}

/*
 * Whether a tool can be lent right now: active, no approved loan that covers
 * today, and no overdue unreturned loan.
 */
export function isToolCurrentlyAvailable(input: {
  toolStatus: ToolStatus;
  loans: readonly Loan[];
  today: string;
}): boolean {
  const { toolStatus, loans, today } = input;
  if (toolStatus !== "active") return false;
  if (hasOverdueLoan(loans, today)) return false;
  return !loans.some(
    (loan) =>
      loan.status === "approved" &&
      rangesOverlap({ startDate: loan.startDate, endDate: loan.endDate }, { startDate: today, endDate: today }),
  );
}

function overlapResult(loans: readonly Loan[], range: { startDate: string; endDate: string }): Result<true> {
  const conflict = loans.some((loan) => loan.status === "approved" && rangesOverlap(loan, range));
  return conflict ? fail("DATE_OVERLAP") : ok(true);
}

function approvalBlockingResult(
  loans: readonly Loan[],
  range: { startDate: string; endDate: string },
  today: string,
): Result<true> {
  if (hasOverdueLoan(loans, today)) return fail("OVERDUE_LOAN_BLOCKING");
  return overlapResult(loans, range);
}

/*
 * Rules for creating a request. `approvedLoans` are the tool's loans as read
 * by the server; non-approved entries are ignored. Creation checks only
 * overlap with approved unreturned loans; an overdue loan blocks approval,
 * not creation.
 */
export function checkCreateRequest(input: {
  toolStatus: ToolStatus;
  ownerId: string;
  borrowerId: string;
  startDate: string;
  endDate: string;
  approvedLoans: readonly Loan[];
  today: string;
}): Result<true> {
  if (input.toolStatus !== "active") return fail("TOOL_REMOVED");
  if (input.ownerId === input.borrowerId) return fail("SELF_BORROW_FORBIDDEN");
  const dates = validateRequestDates({
    startDate: input.startDate,
    endDate: input.endDate,
    today: input.today,
    phase: "create",
  });
  if (!dates.ok) return dates;
  return overlapResult(input.approvedLoans, input);
}

export type PendingRequest = { toolId: string; startDate: string; endDate: string };

/*
 * Pending-request limits for one borrower (Decision 0012). `pending` are the
 * caller's own open (pending) requests as read by the server, at most one more
 * than the cap is needed. A pending request for the same tool with an overlapping
 * inclusive range is DUPLICATE_PENDING_REQUEST; reaching the cap is
 * PENDING_REQUEST_LIMIT_REACHED. Declined, approved and returned requests are
 * not open and must not be passed in.
 *
 * A pending request that has expired (its start date is before `today`, a UTC date)
 * can no longer be approved, so it is left out of both checks: it does not count
 * toward the cap and it is not a duplicate. A request that starts today is not
 * expired. When `today` is not given nothing is left out.
 */
export function checkPendingRequestLimits(input: {
  toolId: string;
  startDate: string;
  endDate: string;
  pending: readonly PendingRequest[];
  today?: string;
}): Result<true> {
  const today = input.today;
  const open = today === undefined ? input.pending : input.pending.filter((request) => !isBefore(request.startDate, today));
  const duplicate = open.some(
    (request) =>
      request.toolId === input.toolId &&
      rangesOverlap(
        { startDate: request.startDate, endDate: request.endDate },
        { startDate: input.startDate, endDate: input.endDate },
      ),
  );
  if (duplicate) return fail("DUPLICATE_PENDING_REQUEST");
  if (open.length >= LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER) {
    return fail("PENDING_REQUEST_LIMIT_REACHED");
  }
  return ok(true);
}

/*
 * Rules for approving a request, rechecked at approval time. `otherLoans` are
 * the tool's other loans; the request itself is ignored if it appears.
 */
export function checkApproval(input: {
  toolStatus: ToolStatus;
  request: { id: string; status: BorrowStatus; startDate: string; endDate: string };
  otherLoans: readonly Loan[];
  today: string;
}): Result<true> {
  const { toolStatus, request, otherLoans, today } = input;
  if (request.status !== "pending") return fail("INVALID_STATE_TRANSITION");
  if (toolStatus !== "active") return fail("TOOL_REMOVED");
  const dates = validateRequestDates({
    startDate: request.startDate,
    endDate: request.endDate,
    today,
    phase: "approve",
  });
  if (!dates.ok) return dates;
  return approvalBlockingResult(
    otherLoans.filter((loan) => loan.id !== request.id),
    request,
    today,
  );
}
