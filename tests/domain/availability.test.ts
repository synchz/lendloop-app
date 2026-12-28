import { describe, expect, it } from "vitest";

import {
  checkApproval,
  checkCreateRequest,
  isToolCurrentlyAvailable,
  validateRequestDates,
  type Loan,
} from "../../convex/domain/availability";
import { addDays } from "../../convex/domain/dates";

/*
 * Request window and availability rules (REQ-020-AC1, REQ-020-AC2,
 * REQ-020-AC4, REQ-023-AC3). The fixed clock is 2026-12-28 UTC.
 */

const TODAY = "2026-12-28";
const YESTERDAY = "2026-12-27";
const TOMORROW = "2026-12-29";

function loan(id: string, startDate: string, endDate: string, status: Loan["status"] = "approved"): Loan {
  return { id, startDate, endDate, status };
}

function code(result: { ok: boolean; code?: string }): string | null {
  return result.ok ? null : (result.code ?? null);
}

describe("validateRequestDates: creation", () => {
  const create = (startDate: string, endDate: string, today = TODAY) =>
    validateRequestDates({ startDate, endDate, today, phase: "create" });

  it("accepts a same-day request starting today", () => {
    expect(create(TODAY, TODAY).ok).toBe(true);
  });

  it("accepts exactly 14 inclusive days and rejects 15", () => {
    expect(addDays(TODAY, 13)).toBe("2027-01-10");
    expect(create(TODAY, "2027-01-10").ok).toBe(true);
    expect(code(create(TODAY, "2027-01-11"))).toBe("INVALID_DATE_RANGE");
  });

  it("rejects an end date before the start date", () => {
    expect(code(create(TOMORROW, TODAY))).toBe("INVALID_DATE_RANGE");
  });

  it("rejects a start date in the past", () => {
    expect(code(create(YESTERDAY, TODAY))).toBe("INVALID_DATE_RANGE");
  });

  it("allows a start up to 90 days ahead and rejects 91", () => {
    const limit = addDays(TODAY, 90);
    expect(limit).toBe("2027-03-28");
    expect(create(limit, limit).ok).toBe(true);
    expect(code(create(addDays(TODAY, 91), addDays(TODAY, 91)))).toBe("INVALID_DATE_RANGE");
  });

  it("allows the latest start with the longest stay, ending 103 days ahead", () => {
    const start = addDays(TODAY, 90);
    const end = addDays(TODAY, 103);
    expect(create(start, end).ok).toBe(true);
    expect(code(create(start, addDays(TODAY, 104)))).toBe("INVALID_DATE_RANGE");
  });

  it("accepts a leap day and rejects the same date in a non-leap year", () => {
    expect(create("2028-02-29", "2028-02-29", "2028-02-20").ok).toBe(true);
    expect(code(create("2027-02-29", "2027-02-29", "2027-02-20"))).toBe("INVALID_DATE");
  });

  it("rejects malformed and impossible dates with INVALID_DATE", () => {
    expect(code(create("2026-13-01", TOMORROW))).toBe("INVALID_DATE");
    expect(code(create(TODAY, "2026-12-32"))).toBe("INVALID_DATE");
    expect(code(create("12/29/2026", "12/30/2026"))).toBe("INVALID_DATE");
    expect(code(create(TODAY, "2026-12-29T00:00:00Z"))).toBe("INVALID_DATE");
  });

  it("rejects dates that are not strings", () => {
    expect(code(create(undefined as never, TODAY))).toBe("INVALID_DATE");
    expect(code(create(TODAY, 20261229 as never))).toBe("INVALID_DATE");
  });

  it("checks the format before the range", () => {
    expect(code(create("2026-13-01", YESTERDAY))).toBe("INVALID_DATE");
  });
});

describe("validateRequestDates: approval revalidates the window", () => {
  const approve = (startDate: string, endDate: string) =>
    validateRequestDates({ startDate, endDate, today: TODAY, phase: "approve" });

  it("accepts a request that starts today", () => {
    expect(approve(TODAY, TODAY).ok).toBe(true);
  });

  it("returns REQUEST_WINDOW_EXPIRED once the start date has passed", () => {
    expect(code(approve(YESTERDAY, TODAY))).toBe("REQUEST_WINDOW_EXPIRED");
    expect(code(approve("2026-12-01", "2026-12-05"))).toBe("REQUEST_WINDOW_EXPIRED");
  });

  it("expires at 00:00 UTC on the day after the start date", () => {
    const request = { startDate: "2026-12-28", endDate: "2026-12-30" };
    expect(validateRequestDates({ ...request, today: "2026-12-28", phase: "approve" }).ok).toBe(true);
    expect(code(validateRequestDates({ ...request, today: "2026-12-29", phase: "approve" }))).toBe(
      "REQUEST_WINDOW_EXPIRED",
    );
  });

  it("still rejects a stored range that is invalid", () => {
    expect(code(approve(TOMORROW, TODAY))).toBe("INVALID_DATE_RANGE");
    expect(code(approve(TODAY, "2027-01-11"))).toBe("INVALID_DATE_RANGE");
    expect(code(approve("2026-02-30", TODAY))).toBe("INVALID_DATE");
  });
});

describe("isToolCurrentlyAvailable", () => {
  it("is available when active with no loans", () => {
    expect(isToolCurrentlyAvailable({ toolStatus: "active", loans: [], today: TODAY })).toBe(true);
  });

  it("is never available once removed", () => {
    expect(isToolCurrentlyAvailable({ toolStatus: "removed", loans: [], today: TODAY })).toBe(false);
  });

  it("is unavailable while an approved loan covers today, at either end", () => {
    for (const [start, end] of [
      [TODAY, TODAY],
      [YESTERDAY, TOMORROW],
      [YESTERDAY, TODAY],
      [TODAY, TOMORROW],
    ]) {
      expect(
        isToolCurrentlyAvailable({ toolStatus: "active", loans: [loan("a", start, end)], today: TODAY }),
        `${start}..${end}`,
      ).toBe(false);
    }
  });

  it("stays available when the approved loan is in the future", () => {
    expect(
      isToolCurrentlyAvailable({
        toolStatus: "active",
        loans: [loan("a", TOMORROW, "2026-12-31")],
        today: TODAY,
      }),
    ).toBe(true);
  });

  it("is unavailable for an overdue unreturned loan", () => {
    expect(
      isToolCurrentlyAvailable({
        toolStatus: "active",
        loans: [loan("a", "2026-12-20", YESTERDAY)],
        today: TODAY,
      }),
    ).toBe(false);
  });

  it("becomes available again once the overdue loan is returned", () => {
    expect(
      isToolCurrentlyAvailable({
        toolStatus: "active",
        loans: [loan("a", "2026-12-20", YESTERDAY, "returned")],
        today: TODAY,
      }),
    ).toBe(true);
  });

  it("ignores pending and declined requests", () => {
    expect(
      isToolCurrentlyAvailable({
        toolStatus: "active",
        loans: [loan("a", TODAY, TODAY, "pending"), loan("b", YESTERDAY, TOMORROW, "declined")],
        today: TODAY,
      }),
    ).toBe(true);
  });

  it("switches at the UTC day boundary after the end date", () => {
    const loans = [loan("a", "2026-12-20", "2026-12-28")];
    // On the end date the loan still covers today.
    expect(isToolCurrentlyAvailable({ toolStatus: "active", loans, today: "2026-12-28" })).toBe(false);
    // The next day it is overdue, which also blocks.
    expect(isToolCurrentlyAvailable({ toolStatus: "active", loans, today: "2026-12-29" })).toBe(false);
  });
});

describe("checkCreateRequest", () => {
  const base = {
    toolStatus: "active" as const,
    ownerId: "u_owner",
    borrowerId: "u_borrower",
    startDate: "2026-12-30",
    endDate: "2027-01-02",
    approvedLoans: [] as Loan[],
    today: TODAY,
  };

  it("accepts a valid request on a free tool", () => {
    expect(checkCreateRequest(base).ok).toBe(true);
  });

  it("rejects a request on a removed tool", () => {
    expect(code(checkCreateRequest({ ...base, toolStatus: "removed" }))).toBe("TOOL_REMOVED");
  });

  it("rejects borrowing your own tool", () => {
    expect(code(checkCreateRequest({ ...base, borrowerId: "u_owner" }))).toBe("SELF_BORROW_FORBIDDEN");
  });

  it("rejects invalid dates before looking at loans", () => {
    expect(
      code(
        checkCreateRequest({
          ...base,
          startDate: "2026-13-01",
          approvedLoans: [loan("a", "2026-12-30", "2027-01-02")],
        }),
      ),
    ).toBe("INVALID_DATE");
  });

  it("rejects overlap with an approved loan, including same-day and shared end day", () => {
    expect(
      code(checkCreateRequest({ ...base, approvedLoans: [loan("a", "2027-01-02", "2027-01-05")] })),
    ).toBe("DATE_OVERLAP");
    expect(
      code(checkCreateRequest({ ...base, approvedLoans: [loan("a", "2026-12-28", "2026-12-30")] })),
    ).toBe("DATE_OVERLAP");
    expect(
      code(
        checkCreateRequest({
          ...base,
          startDate: "2026-12-30",
          endDate: "2026-12-30",
          approvedLoans: [loan("a", "2026-12-30", "2026-12-30")],
        }),
      ),
    ).toBe("DATE_OVERLAP");
  });

  it("allows adjacent dates", () => {
    expect(checkCreateRequest({ ...base, approvedLoans: [loan("a", "2027-01-03", "2027-01-05")] }).ok).toBe(true);
    expect(checkCreateRequest({ ...base, approvedLoans: [loan("a", "2026-12-28", "2026-12-29")] }).ok).toBe(true);
  });

  it("does not let pending requests reserve the tool", () => {
    const pending = loan("a", "2026-12-30", "2027-01-02", "pending");
    expect(checkCreateRequest({ ...base, approvedLoans: [pending] }).ok).toBe(true);
  });

  it("allows a non-overlapping request while an unreturned loan is overdue", () => {
    const overdue = loan("a", "2026-12-20", YESTERDAY);
    expect(checkCreateRequest({ ...base, approvedLoans: [overdue] }).ok).toBe(true);
    expect(
      checkCreateRequest({ ...base, startDate: "2027-02-01", endDate: "2027-02-01", approvedLoans: [overdue] }).ok,
    ).toBe(true);
  });

  it("still rejects an overlapping request while another loan is overdue", () => {
    const overdue = loan("a", "2026-12-20", YESTERDAY);
    const overlapping = loan("b", "2027-01-02", "2027-01-05");
    expect(code(checkCreateRequest({ ...base, approvedLoans: [overdue, overlapping] }))).toBe("DATE_OVERLAP");
  });

  it("does not treat a loan ending today as overdue", () => {
    const endsToday = loan("a", "2026-12-20", TODAY);
    expect(checkCreateRequest({ ...base, approvedLoans: [endsToday] }).ok).toBe(true);
  });

  it("is not blocked by a returned loan", () => {
    const returned = loan("a", "2026-12-20", YESTERDAY, "returned");
    expect(checkCreateRequest({ ...base, approvedLoans: [returned] }).ok).toBe(true);
  });

  it("allows a future approved loan on other dates", () => {
    expect(
      checkCreateRequest({ ...base, approvedLoans: [loan("a", "2027-02-01", "2027-02-05")] }).ok,
    ).toBe(true);
  });
});

describe("checkApproval", () => {
  const request = { id: "r1", status: "pending" as const, startDate: "2026-12-30", endDate: "2027-01-02" };
  const base = { toolStatus: "active" as const, request, otherLoans: [] as Loan[], today: TODAY };

  it("approves a pending request on a free active tool", () => {
    expect(checkApproval(base).ok).toBe(true);
  });

  it.each(["approved", "declined", "returned"] as const)("rejects a request that is already %s", (status) => {
    expect(code(checkApproval({ ...base, request: { ...request, status } }))).toBe("INVALID_STATE_TRANSITION");
  });

  it("rejects approval on a removed tool", () => {
    expect(code(checkApproval({ ...base, toolStatus: "removed" }))).toBe("TOOL_REMOVED");
  });

  it("rejects approval once the start date has passed", () => {
    expect(
      code(checkApproval({ ...base, request: { ...request, startDate: YESTERDAY, endDate: TOMORROW } })),
    ).toBe("REQUEST_WINDOW_EXPIRED");
  });

  it("rejects approval while another loan is overdue and unreturned", () => {
    expect(code(checkApproval({ ...base, otherLoans: [loan("x", "2026-12-20", YESTERDAY)] }))).toBe(
      "OVERDUE_LOAN_BLOCKING",
    );
  });

  it("blocks approval of a future range while a loan is overdue, and unblocks after return", () => {
    const future = { ...request, startDate: "2027-02-01", endDate: "2027-02-01" };
    const overdue = loan("x", "2026-12-20", YESTERDAY);
    expect(code(checkApproval({ ...base, request: future, otherLoans: [overdue] }))).toBe("OVERDUE_LOAN_BLOCKING");
    expect(checkApproval({ ...base, request: future, otherLoans: [{ ...overdue, status: "returned" }] }).ok).toBe(true);
  });

  it("rejects approval that overlaps an approved loan", () => {
    expect(code(checkApproval({ ...base, otherLoans: [loan("x", "2027-01-02", "2027-01-04")] }))).toBe(
      "DATE_OVERLAP",
    );
  });

  it("approves next to an approved loan", () => {
    expect(checkApproval({ ...base, otherLoans: [loan("x", "2027-01-03", "2027-01-04")] }).ok).toBe(true);
  });

  it("allows overlapping pending requests to be approved one at a time", () => {
    const otherPending = loan("x", "2026-12-30", "2027-01-02", "pending");
    expect(checkApproval({ ...base, otherLoans: [otherPending] }).ok).toBe(true);
    // Once the first is approved, the second can no longer be approved.
    const firstApproved = loan("x", "2026-12-30", "2027-01-02", "approved");
    expect(code(checkApproval({ ...base, otherLoans: [firstApproved] }))).toBe("DATE_OVERLAP");
  });

  it("ignores the request itself when it appears in the loan list", () => {
    const self = loan("r1", "2026-12-30", "2027-01-02", "approved");
    expect(checkApproval({ ...base, otherLoans: [self] }).ok).toBe(true);
  });
});
