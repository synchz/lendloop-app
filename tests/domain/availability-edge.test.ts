import { describe, expect, it } from "vitest";

import {
  checkApproval,
  checkCreateRequest,
  isOverdueLoan,
  isToolCurrentlyAvailable,
  validateRequestDates,
  type Loan,
} from "../../convex/domain/availability";
import { addDays, todayUtc } from "../../convex/domain/dates";

/*
 * Additional negative and boundary cases for request windows, overlap and
 * overdue blocking (REQ-020-AC1, REQ-020-AC2, REQ-020-AC4, REQ-023-AC3).
 * Clocks are fixed instants; no host time is read.
 */

const TODAY = "2026-12-28";

function loan(id: string, startDate: string, endDate: string, status: Loan["status"] = "approved"): Loan {
  return { id, startDate, endDate, status };
}

function code(result: { ok: boolean; code?: string }): string | null {
  return result.ok ? null : (result.code ?? null);
}

const create = (startDate: string, endDate: string, today = TODAY) =>
  validateRequestDates({ startDate, endDate, today, phase: "create" });
const approve = (startDate: string, endDate: string, today = TODAY) =>
  validateRequestDates({ startDate, endDate, today, phase: "approve" });

describe("14-day maximum is inclusive and calendar based", () => {
  it("accepts 14 and rejects 15 inclusive days across a leap February", () => {
    expect(create("2028-02-20", "2028-03-04", "2028-02-20").ok).toBe(true); // 10 + 4 days
    expect(code(create("2028-02-20", "2028-03-05", "2028-02-20"))).toBe("INVALID_DATE_RANGE");
  });

  it("accepts 14 and rejects 15 inclusive days across a non-leap February", () => {
    expect(create("2027-02-20", "2027-03-05", "2027-02-20").ok).toBe(true); // 9 + 5 days
    expect(code(create("2027-02-20", "2027-03-06", "2027-02-20"))).toBe("INVALID_DATE_RANGE");
  });

  it("applies the same limit at approval", () => {
    expect(approve(TODAY, "2027-01-10").ok).toBe(true);
    expect(code(approve(TODAY, "2027-01-11"))).toBe("INVALID_DATE_RANGE");
  });

  it("rejects a very long range", () => {
    expect(code(create(TODAY, "2028-12-28"))).toBe("INVALID_DATE_RANGE");
  });
});

describe("90-day start horizon", () => {
  it("allows a start on day 90 and rejects day 91 for several clocks", () => {
    for (const today of ["2026-12-28", "2028-02-29", "2100-01-01", "2027-12-31"]) {
      const last = addDays(today, 90);
      expect(create(last, last, today).ok, `${today} day 90`).toBe(true);
      const tooFar = addDays(today, 91);
      expect(code(create(tooFar, tooFar, today)), `${today} day 91`).toBe("INVALID_DATE_RANGE");
    }
  });

  it("computes the horizon with real calendar days", () => {
    expect(addDays("2100-01-01", 90)).toBe("2100-04-01"); // no leap day in 2100
    expect(addDays("2028-01-01", 90)).toBe("2028-03-31"); // leap day counted in 2028
  });

  it("ends the last allowed request on day 103 and rejects day 104", () => {
    for (const today of ["2026-12-28", "2028-02-29"]) {
      const start = addDays(today, 90);
      expect(create(start, addDays(today, 103), today).ok, today).toBe(true);
      expect(code(create(start, addDays(today, 104), today)), today).toBe("INVALID_DATE_RANGE");
    }
  });

  it("applies the horizon at approval too", () => {
    const far = addDays(TODAY, 91);
    expect(code(approve(far, far))).toBe("INVALID_DATE_RANGE");
    expect(approve(addDays(TODAY, 90), addDays(TODAY, 103)).ok).toBe(true);
  });

  it("does not let a long range start beyond the horizon through the range length", () => {
    expect(code(create(addDays(TODAY, 91), addDays(TODAY, 100)))).toBe("INVALID_DATE_RANGE");
  });
});

describe("start-date edge cases and error precedence", () => {
  it("rejects a past start at creation with INVALID_DATE_RANGE, not an expired window", () => {
    expect(code(create("2026-12-27", "2026-12-27"))).toBe("INVALID_DATE_RANGE");
    expect(code(create("2000-01-01", "2000-01-01"))).toBe("INVALID_DATE_RANGE");
  });

  it("reports an end before start before a past start", () => {
    expect(code(approve("2026-12-20", "2026-12-19"))).toBe("INVALID_DATE_RANGE");
    expect(code(approve("2026-12-01", "2026-12-30"))).toBe("INVALID_DATE_RANGE"); // 30 days
  });

  it("reports an expired window only for a valid, short range that already started", () => {
    expect(code(approve("2026-12-20", "2026-12-28"))).toBe("REQUEST_WINDOW_EXPIRED");
  });

  it("rejects the end date in the past even when the start is today at approval", () => {
    expect(code(approve(TODAY, "2026-12-27"))).toBe("INVALID_DATE_RANGE");
  });

  it("rejects invalid dates before any range or window rule", () => {
    expect(code(create("2100-02-29", "2100-02-29", "2100-02-01"))).toBe("INVALID_DATE");
    expect(code(approve("2100-02-29", "2100-03-01", "2100-02-01"))).toBe("INVALID_DATE");
    expect(code(create("2026-12-30 ", "2026-12-31"))).toBe("INVALID_DATE");
    expect(code(create("٢٠٢٦-12-30", "2026-12-31"))).toBe("INVALID_DATE");
    expect(code(create("2026-12-30", "2026-12-31\n"))).toBe("INVALID_DATE");
  });

  it("accepts 2100-03-01 and leap days in 2000 and 2028 as real dates", () => {
    expect(create("2100-03-01", "2100-03-01", "2100-02-28").ok).toBe(true);
    expect(create("2000-02-29", "2000-02-29", "2000-02-28").ok).toBe(true);
    expect(create("2028-02-29", "2028-03-01", "2028-02-29").ok).toBe(true);
  });
});

describe("overdue loan: UTC boundary at 00:00:00.000Z", () => {
  const approvedEndingToday = loan("a", "2026-12-20", "2026-12-28");
  const futureRange = { startDate: "2027-02-01", endDate: "2027-02-03" };
  const base = {
    toolStatus: "active" as const,
    ownerId: "u_owner",
    borrowerId: "u_borrower",
    ...futureRange,
    approvedLoans: [approvedEndingToday],
  };

  it("is not overdue at 23:59:59.999Z on the end date", () => {
    const today = todayUtc(Date.UTC(2026, 11, 28, 23, 59, 59, 999));
    expect(isOverdueLoan(approvedEndingToday, today)).toBe(false);
    expect(checkCreateRequest({ ...base, today }).ok).toBe(true);
  });

  it("is overdue at 00:00:00.000Z the next day but does not block a non-overlapping creation", () => {
    const today = todayUtc(Date.UTC(2026, 11, 29, 0, 0, 0, 0));
    expect(isOverdueLoan(approvedEndingToday, today)).toBe(true);
    expect(checkCreateRequest({ ...base, today }).ok).toBe(true);
  });

  it("blocks approval from 00:00:00.000Z the next day but not one millisecond before", () => {
    const request = { id: "r1", status: "pending" as const, ...futureRange };
    const before = todayUtc(Date.UTC(2026, 11, 28, 23, 59, 59, 999));
    const after = todayUtc(Date.UTC(2026, 11, 29, 0, 0, 0, 0));
    expect(checkApproval({ toolStatus: "active", request, otherLoans: [approvedEndingToday], today: before }).ok).toBe(true);
    expect(code(checkApproval({ toolStatus: "active", request, otherLoans: [approvedEndingToday], today: after }))).toBe(
      "OVERDUE_LOAN_BLOCKING",
    );
  });

  it("uses the UTC day when the instant carries a local offset", () => {
    const stillOnTime = todayUtc(Date.parse("2026-12-29T05:29:59.999+05:30"));
    const overdue = todayUtc(Date.parse("2026-12-29T05:30:00.000+05:30"));
    expect(isOverdueLoan(approvedEndingToday, stillOnTime)).toBe(false);
    expect(isOverdueLoan(approvedEndingToday, overdue)).toBe(true);
  });

  it("takes precedence over a date overlap at approval", () => {
    const overdue = loan("a", "2026-12-20", "2026-12-27");
    const overlapping = loan("b", "2027-02-02", "2027-02-02");
    const request = { id: "r1", status: "pending" as const, ...futureRange };
    expect(
      code(checkApproval({ toolStatus: "active", request, otherLoans: [overlapping, overdue], today: TODAY })),
    ).toBe("OVERDUE_LOAN_BLOCKING");
  });

  it("does not hide a date overlap at creation", () => {
    const overdue = loan("a", "2026-12-20", "2026-12-27");
    const overlapping = loan("b", "2027-02-02", "2027-02-02");
    expect(code(checkCreateRequest({ ...base, today: TODAY, approvedLoans: [overlapping, overdue] }))).toBe(
      "DATE_OVERLAP",
    );
  });

  it("only an approved loan can be overdue", () => {
    for (const status of ["pending", "declined", "returned"] as const) {
      const old = loan("a", "2026-12-01", "2026-12-10", status);
      expect(isOverdueLoan(old, TODAY), status).toBe(false);
      expect(checkCreateRequest({ ...base, today: TODAY, approvedLoans: [old] }).ok, status).toBe(true);
    }
  });

  it("ignores a loan with an unknown status", () => {
    const odd = loan("a", "2026-12-01", "2026-12-10", "cancelled" as never);
    expect(isOverdueLoan(odd, TODAY)).toBe(false);
    expect(checkCreateRequest({ ...base, today: TODAY, approvedLoans: [odd] }).ok).toBe(true);
  });

  it("a leap-day end date becomes overdue on 1 March 2028", () => {
    const leapLoan = loan("a", "2028-02-20", "2028-02-29");
    expect(isOverdueLoan(leapLoan, "2028-02-29")).toBe(false);
    expect(isOverdueLoan(leapLoan, "2028-03-01")).toBe(true);
  });

  it("blocks approval until the loan is returned, then unblocks; creation is unaffected", () => {
    const stale = loan("a", "2026-12-01", "2026-12-10");
    const request = { id: "r1", status: "pending" as const, ...futureRange };
    expect(checkCreateRequest({ ...base, today: TODAY, approvedLoans: [stale] }).ok).toBe(true);
    expect(code(checkApproval({ toolStatus: "active", request, otherLoans: [stale], today: TODAY }))).toBe(
      "OVERDUE_LOAN_BLOCKING",
    );
    expect(
      checkApproval({ toolStatus: "active", request, otherLoans: [{ ...stale, status: "returned" }], today: TODAY }).ok,
    ).toBe(true);
  });
});

describe("overlap against approved loans at creation and approval", () => {
  const base = {
    toolStatus: "active" as const,
    ownerId: "u_owner",
    borrowerId: "u_borrower",
    startDate: "2027-01-10",
    endDate: "2027-01-12",
    today: TODAY,
  };

  it.each([
    ["shares only the first day", "2027-01-08", "2027-01-10", "DATE_OVERLAP"],
    ["shares only the last day", "2027-01-12", "2027-01-15", "DATE_OVERLAP"],
    ["contained", "2027-01-11", "2027-01-11", "DATE_OVERLAP"],
    ["contains", "2027-01-01", "2027-01-31", "DATE_OVERLAP"],
    ["identical", "2027-01-10", "2027-01-12", "DATE_OVERLAP"],
    ["adjacent before", "2027-01-08", "2027-01-09", null],
    ["adjacent after", "2027-01-13", "2027-01-15", null],
    ["one free day before", "2027-01-07", "2027-01-08", null],
  ])("loan %s", (_name, start, end, expected) => {
    expect(code(checkCreateRequest({ ...base, approvedLoans: [loan("a", start, end)] }))).toBe(expected);
    const request = { id: "r1", status: "pending" as const, startDate: base.startDate, endDate: base.endDate };
    expect(code(checkApproval({ toolStatus: "active", request, otherLoans: [loan("a", start, end)], today: TODAY }))).toBe(
      expected,
    );
  });

  it("ignores pending, declined and returned entries for overlap", () => {
    for (const status of ["pending", "declined", "returned"] as const) {
      expect(
        checkCreateRequest({ ...base, approvedLoans: [loan("a", "2027-01-10", "2027-01-12", status)] }).ok,
        status,
      ).toBe(true);
    }
  });

  it("finds a conflict among many loans", () => {
    const loans = [
      loan("a", "2027-01-01", "2027-01-02"),
      loan("b", "2027-01-05", "2027-01-06"),
      loan("c", "2027-01-12", "2027-01-13"),
      loan("d", "2027-02-01", "2027-02-02"),
    ];
    expect(code(checkCreateRequest({ ...base, approvedLoans: loans }))).toBe("DATE_OVERLAP");
  });

  it("does not ignore another approved loan that has the request's own id prefix", () => {
    const request = { id: "r1", status: "pending" as const, startDate: base.startDate, endDate: base.endDate };
    expect(
      code(checkApproval({ toolStatus: "active", request, otherLoans: [loan("r10", "2027-01-10", "2027-01-12")], today: TODAY })),
    ).toBe("DATE_OVERLAP");
  });

  it("an approved loan ending today blocks a start today but not tomorrow", () => {
    const endsToday = loan("a", "2026-12-20", TODAY);
    expect(code(checkCreateRequest({ ...base, startDate: TODAY, endDate: TODAY, approvedLoans: [endsToday] }))).toBe(
      "DATE_OVERLAP",
    );
    expect(
      checkCreateRequest({ ...base, startDate: "2026-12-29", endDate: "2026-12-29", approvedLoans: [endsToday] }).ok,
    ).toBe(true);
  });
});

describe("check order and removed tools", () => {
  const base = {
    toolStatus: "active" as const,
    ownerId: "u_owner",
    borrowerId: "u_borrower",
    startDate: "2026-12-30",
    endDate: "2026-12-31",
    approvedLoans: [] as Loan[],
    today: TODAY,
  };

  it("reports TOOL_REMOVED before self-borrowing and before dates", () => {
    expect(code(checkCreateRequest({ ...base, toolStatus: "removed", borrowerId: "u_owner" }))).toBe("TOOL_REMOVED");
    expect(code(checkCreateRequest({ ...base, toolStatus: "removed", startDate: "bad" }))).toBe("TOOL_REMOVED");
  });

  it("reports self-borrowing before invalid dates", () => {
    expect(code(checkCreateRequest({ ...base, borrowerId: "u_owner", startDate: "bad" }))).toBe("SELF_BORROW_FORBIDDEN");
  });

  it("compares owner and borrower ids exactly", () => {
    expect(checkCreateRequest({ ...base, borrowerId: "U_OWNER" }).ok).toBe(true);
    expect(checkCreateRequest({ ...base, borrowerId: "u_owner " }).ok).toBe(true);
  });

  it("fails closed for an unknown tool status", () => {
    expect(code(checkCreateRequest({ ...base, toolStatus: "archived" as never }))).toBe("TOOL_REMOVED");
    expect(isToolCurrentlyAvailable({ toolStatus: "archived" as never, loans: [], today: TODAY })).toBe(false);
  });

  it("a removed tool blocks approval of a pending request even with valid dates and no loans", () => {
    const request = { id: "r1", status: "pending" as const, startDate: "2026-12-30", endDate: "2026-12-31" };
    expect(code(checkApproval({ toolStatus: "removed", request, otherLoans: [], today: TODAY }))).toBe("TOOL_REMOVED");
  });

  it("a removed tool reports TOOL_REMOVED before an expired window or an overlap", () => {
    const expired = { id: "r1", status: "pending" as const, startDate: "2026-12-20", endDate: "2026-12-21" };
    expect(code(checkApproval({ toolStatus: "removed", request: expired, otherLoans: [], today: TODAY }))).toBe(
      "TOOL_REMOVED",
    );
    const request = { id: "r1", status: "pending" as const, startDate: "2026-12-30", endDate: "2026-12-31" };
    expect(
      code(checkApproval({ toolStatus: "removed", request, otherLoans: [loan("x", "2026-12-30", "2026-12-30")], today: TODAY })),
    ).toBe("TOOL_REMOVED");
  });

  it("checks the request state before the tool status", () => {
    const done = { id: "r1", status: "returned" as const, startDate: "2026-12-30", endDate: "2026-12-31" };
    expect(code(checkApproval({ toolStatus: "removed", request: done, otherLoans: [], today: TODAY }))).toBe(
      "INVALID_STATE_TRANSITION",
    );
  });

  it("an approval with an expired window ranks after state and tool checks", () => {
    const expired = { id: "r1", status: "pending" as const, startDate: "2026-12-20", endDate: "2026-12-21" };
    expect(code(checkApproval({ toolStatus: "active", request: expired, otherLoans: [], today: TODAY }))).toBe(
      "REQUEST_WINDOW_EXPIRED",
    );
  });

  it("a removed tool is never currently available, even with no loans", () => {
    expect(isToolCurrentlyAvailable({ toolStatus: "removed", loans: [], today: TODAY })).toBe(false);
  });

  it("a pending request that ended in the past does not make a tool unavailable", () => {
    expect(
      isToolCurrentlyAvailable({
        toolStatus: "active",
        loans: [loan("a", "2026-12-01", "2026-12-05", "pending")],
        today: TODAY,
      }),
    ).toBe(true);
  });

  it("is available on the day after an approved loan was returned early", () => {
    expect(
      isToolCurrentlyAvailable({
        toolStatus: "active",
        loans: [loan("a", "2026-12-25", "2026-12-30", "returned")],
        today: TODAY,
      }),
    ).toBe(true);
  });
});
