import { describe, expect, it } from "vitest";

import { checkPendingRequestLimits, type PendingRequest } from "../../convex/domain/availability";
import { LIMITS } from "../../convex/domain/catalog";

/*
 * Pending-request limits and expiry (Decision 0012). A pending request whose start
 * date is before today (UTC) has expired: it can no longer be approved, so it counts
 * toward neither the cap of ten nor the duplicate check. A request that starts today
 * has not expired. Pure function, fixed dates.
 */

const TODAY = "2026-12-28";
const OK = { ok: true, value: true };
const DUPLICATE = { ok: false, code: "DUPLICATE_PENDING_REQUEST" };
const LIMIT = { ok: false, code: "PENDING_REQUEST_LIMIT_REACHED" };

const open = (toolId: string, startDate: string, endDate: string): PendingRequest => ({ toolId, startDate, endDate });
// `null` leaves the date out altogether (an omitted argument, not the default).
const check = (pending: PendingRequest[], today: string | null = TODAY) =>
  checkPendingRequestLimits({
    toolId: "tool1",
    startDate: "2027-01-10",
    endDate: "2027-01-12",
    pending,
    ...(today === null ? {} : { today }),
  });

const expired = (count: number): PendingRequest[] =>
  Array.from({ length: count }, (_, n) => open(`old${n}`, "2026-12-27", "2026-12-29"));
const live = (count: number): PendingRequest[] =>
  Array.from({ length: count }, (_, n) => open(`new${n}`, "2027-02-01", "2027-02-01"));

describe("expired pending requests and the cap", () => {
  it("does not count expired requests toward the cap", () => {
    expect(check(expired(LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER))).toEqual(OK);
    expect(check(expired(50))).toEqual(OK);
  });

  it("counts only the live requests when both kinds are present", () => {
    expect(check([...expired(8), ...live(9)])).toEqual(OK);
    expect(check([...expired(8), ...live(10)])).toEqual(LIMIT);
  });

  it("counts a request that starts today: it has not expired", () => {
    const startsToday = Array.from({ length: 10 }, (_, n) => open(`today${n}`, TODAY, TODAY));
    expect(check(startsToday)).toEqual(LIMIT);
    expect(check(startsToday.slice(0, 9))).toEqual(OK);
  });

  it("treats the day before today as expired, at a month and a year end", () => {
    const base = Array.from({ length: 10 }, (_, n) => open(`t${n}`, "2026-12-31", "2027-01-02"));
    expect(check(base, "2027-01-01")).toEqual(OK);
    expect(check(base, "2026-12-31")).toEqual(LIMIT);
    const leap = Array.from({ length: 10 }, (_, n) => open(`t${n}`, "2028-02-28", "2028-03-01"));
    expect(check(leap, "2028-02-29")).toEqual(OK);
    expect(check(leap, "2028-02-28")).toEqual(LIMIT);
  });
});

describe("expired pending requests and the duplicate check", () => {
  it("is not a duplicate of an expired request for the same tool, even with overlapping dates", () => {
    const stale = [open("tool1", "2026-12-20", "2027-01-11")];
    expect(check(stale)).toEqual(OK);
  });

  it("is still a duplicate of a live request for the same tool", () => {
    expect(check([open("tool1", "2027-01-11", "2027-01-11")])).toEqual(DUPLICATE);
    expect(check([open("tool1", TODAY, "2027-01-10")])).toEqual(DUPLICATE);
  });

  it("reports the duplicate of the live request when an expired one is present too", () => {
    expect(check([...expired(12), open("tool1", "2027-01-12", "2027-01-13")])).toEqual(DUPLICATE);
  });
});

describe("without a date nothing is left out", () => {
  it("counts every request given, as before", () => {
    expect(check(expired(10), null)).toEqual(LIMIT);
    expect(check([open("tool1", "2026-12-20", "2027-01-11")], null)).toEqual(DUPLICATE);
  });

  it("does not change the list it is given", () => {
    const pending = [...expired(2), ...live(2)];
    const copy = JSON.stringify(pending);
    check(pending);
    expect(JSON.stringify(pending)).toBe(copy);
  });
});
