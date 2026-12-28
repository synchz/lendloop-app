import { describe, expect, it } from "vitest";

import { checkApproval, checkCreateRequest, hasOverdueLoan, type Loan } from "../../convex/domain/availability";

/*
 * Order and boundaries of the borrow rules (REQ-013-AC2/AC4, REQ-014-AC2/AC3,
 * REQ-020). Pure functions with a fixed UTC "today", so the order in which
 * refusals are given is pinned down and cannot drift.
 */

const TODAY = "2026-12-28";

function loan(id: string, startDate: string, endDate: string, status: Loan["status"] = "approved"): Loan {
  return { id, startDate, endDate, status };
}

function create(overrides: Partial<Parameters<typeof checkCreateRequest>[0]> = {}) {
  return checkCreateRequest({
    toolStatus: "active",
    ownerId: "owner",
    borrowerId: "borrower",
    startDate: "2027-01-10",
    endDate: "2027-01-12",
    approvedLoans: [],
    today: TODAY,
    ...overrides,
  });
}

function approve(overrides: Partial<Parameters<typeof checkApproval>[0]> = {}) {
  return checkApproval({
    toolStatus: "active",
    request: { id: "r1", status: "pending", startDate: "2027-01-10", endDate: "2027-01-12" },
    otherLoans: [],
    today: TODAY,
    ...overrides,
  });
}

describe("REQ-013-AC2/AC3/AC4: the order of refusals on creation", () => {
  it("a removed tool is reported before a self request", () => {
    expect(create({ toolStatus: "removed", ownerId: "same", borrowerId: "same" })).toMatchObject({
      ok: false,
      code: "TOOL_REMOVED",
    });
  });

  it("a self request is reported before bad dates", () => {
    expect(create({ ownerId: "same", borrowerId: "same", startDate: "nonsense", endDate: "nonsense" })).toMatchObject({
      ok: false,
      code: "SELF_BORROW_FORBIDDEN",
    });
  });

  it("bad dates are reported before an overlap", () => {
    expect(
      create({ startDate: "2027-01-12", endDate: "2027-01-10", approvedLoans: [loan("l", "2027-01-10", "2027-01-12")] }),
    ).toMatchObject({ ok: false, code: "INVALID_DATE_RANGE" });
  });

  it("an empty owner and an empty borrower id are different from a match only when they differ", () => {
    expect(create({ ownerId: "a", borrowerId: "b" })).toMatchObject({ ok: true });
  });
});

describe("REQ-013-AC4: overlap boundaries on creation", () => {
  const approved = [loan("l", "2027-01-10", "2027-01-10")];

  it("a one-day loan blocks exactly that day", () => {
    expect(create({ startDate: "2027-01-10", endDate: "2027-01-10", approvedLoans: approved })).toMatchObject({
      ok: false,
      code: "DATE_OVERLAP",
    });
    expect(create({ startDate: "2027-01-09", endDate: "2027-01-09", approvedLoans: approved })).toMatchObject({ ok: true });
    expect(create({ startDate: "2027-01-11", endDate: "2027-01-11", approvedLoans: approved })).toMatchObject({ ok: true });
  });

  it("two approved loans leave the gap between them free", () => {
    const loans = [loan("a", "2027-01-10", "2027-01-11"), loan("b", "2027-01-14", "2027-01-15")];
    expect(create({ startDate: "2027-01-12", endDate: "2027-01-13", approvedLoans: loans })).toMatchObject({ ok: true });
    expect(create({ startDate: "2027-01-12", endDate: "2027-01-14", approvedLoans: loans })).toMatchObject({
      ok: false,
      code: "DATE_OVERLAP",
    });
  });

  it.each(["pending", "declined", "returned"] as const)("ignores a %s loan in the list", (status) => {
    expect(create({ approvedLoans: [loan("l", "2027-01-10", "2027-01-12", status)] })).toMatchObject({ ok: true });
  });
});

describe("REQ-013-AC2: window boundaries", () => {
  it.each([
    ["today", "2026-12-28", true],
    ["yesterday", "2026-12-27", false],
    ["day 90", "2027-03-28", true],
    ["day 91", "2027-03-29", false],
  ])("a one-day request starting %s", (_name, day, allowed) => {
    expect(create({ startDate: day, endDate: day }).ok).toBe(allowed);
  });

  it("a range of 14 inclusive days is allowed and 15 is not", () => {
    expect(create({ startDate: "2027-01-01", endDate: "2027-01-14" }).ok).toBe(true);
    expect(create({ startDate: "2027-01-01", endDate: "2027-01-15" })).toMatchObject({
      ok: false,
      code: "INVALID_DATE_RANGE",
    });
  });

  it("moving today forward by one day moves the 90 day limit with it", () => {
    expect(create({ startDate: "2027-03-29", endDate: "2027-03-29", today: "2026-12-29" }).ok).toBe(true);
    expect(create({ startDate: "2027-03-30", endDate: "2027-03-30", today: "2026-12-29" }).ok).toBe(false);
  });
});

describe("REQ-014-AC2/AC3: the order of refusals on approval", () => {
  const settled = (status: "approved" | "declined" | "returned") => ({
    id: "r1",
    status,
    startDate: "2027-01-10",
    endDate: "2027-01-12",
  });

  it.each(["approved", "declined", "returned"] as const)(
    "a %s request is an invalid transition even if the tool is removed",
    (status) => {
      expect(approve({ request: settled(status), toolStatus: "removed" })).toMatchObject({
        ok: false,
        code: "INVALID_STATE_TRANSITION",
      });
    },
  );

  it("a removed tool is reported before an expired window", () => {
    expect(
      approve({
        toolStatus: "removed",
        request: { id: "r1", status: "pending", startDate: "2026-12-20", endDate: "2026-12-21" },
      }),
    ).toMatchObject({ ok: false, code: "TOOL_REMOVED" });
  });

  it("an expired window is reported before an overdue loan and before an overlap", () => {
    const expired = { id: "r1", status: "pending" as const, startDate: "2026-12-27", endDate: "2026-12-30" };
    expect(
      approve({
        request: expired,
        otherLoans: [loan("o", "2026-12-01", "2026-12-10"), loan("l", "2026-12-28", "2026-12-29")],
      }),
    ).toMatchObject({ ok: false, code: "REQUEST_WINDOW_EXPIRED" });
  });

  it("an overdue loan is reported before an overlap", () => {
    expect(
      approve({ otherLoans: [loan("o", "2026-12-01", "2026-12-10"), loan("l", "2027-01-10", "2027-01-12")] }),
    ).toMatchObject({ ok: false, code: "OVERDUE_LOAN_BLOCKING" });
  });

  it("a request that starts today can still be approved", () => {
    expect(
      approve({ request: { id: "r1", status: "pending", startDate: TODAY, endDate: TODAY } }),
    ).toMatchObject({ ok: true });
  });

  it("the request itself in the loan list does not block it", () => {
    expect(approve({ otherLoans: [loan("r1", "2027-01-10", "2027-01-12")] })).toMatchObject({ ok: true });
  });

  it("another loan with a different id and the same dates does block it", () => {
    expect(approve({ otherLoans: [loan("r2", "2027-01-10", "2027-01-12")] })).toMatchObject({
      ok: false,
      code: "DATE_OVERLAP",
    });
  });

  it("a shared single day overlaps and an adjacent day does not", () => {
    expect(approve({ otherLoans: [loan("l", "2027-01-12", "2027-01-13")] })).toMatchObject({
      ok: false,
      code: "DATE_OVERLAP",
    });
    expect(approve({ otherLoans: [loan("l", "2027-01-13", "2027-01-14")] })).toMatchObject({ ok: true });
    expect(approve({ otherLoans: [loan("l", "2027-01-08", "2027-01-09")] })).toMatchObject({ ok: true });
  });

  it.each(["pending", "declined", "returned"] as const)("a %s loan never blocks approval", (status) => {
    expect(approve({ otherLoans: [loan("l", "2026-12-01", "2027-01-12", status)] })).toMatchObject({ ok: true });
  });
});

describe("REQ-014-AC3 / REQ-020: overdue means the end date is before the UTC date", () => {
  it("is not overdue on the end date itself and is overdue the next day", () => {
    const loans = [loan("l", "2026-12-20", "2026-12-28")];
    expect(hasOverdueLoan(loans, "2026-12-28")).toBe(false);
    expect(hasOverdueLoan(loans, "2026-12-29")).toBe(true);
  });

  it("only an approved loan can be overdue", () => {
    for (const status of ["pending", "declined", "returned"] as const) {
      expect(hasOverdueLoan([loan("l", "2026-12-01", "2026-12-02", status)], TODAY)).toBe(false);
    }
  });
});
