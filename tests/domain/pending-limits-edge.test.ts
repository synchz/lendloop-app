import { describe, expect, it } from "vitest";

import { checkPendingRequestLimits, type PendingRequest } from "../../convex/domain/availability";
import { LIMITS } from "../../convex/domain/catalog";

/*
 * Pending-request limits, extra boundaries (Decision 0012). Pure function, fixed
 * inputs: same-borrower duplicates on one tool, the cap of ten across tools.
 */

const DUPLICATE = { ok: false, code: "DUPLICATE_PENDING_REQUEST" };
const LIMIT = { ok: false, code: "PENDING_REQUEST_LIMIT_REACHED" };

const open = (toolId: string, startDate: string, endDate: string): PendingRequest => ({ toolId, startDate, endDate });
const check = (startDate: string, endDate: string, pending: PendingRequest[], toolId = "tool1") =>
  checkPendingRequestLimits({ toolId, startDate, endDate, pending });

function otherTools(count: number): PendingRequest[] {
  return Array.from({ length: count }, (_, n) => open(`other${n}`, "2027-03-01", "2027-03-01"));
}

describe("same tool, overlapping dates", () => {
  it.each([
    ["a single day against itself", "2027-01-10", "2027-01-10", "2027-01-10", "2027-01-10"],
    ["the first day of a long range", "2027-01-01", "2027-01-01", "2027-01-01", "2027-01-31"],
    ["the last day of a range at the year end", "2026-12-31", "2027-01-01", "2027-01-01", "2027-01-05"],
    ["a range that spans a month end", "2027-01-30", "2027-02-02", "2027-01-31", "2027-02-01"],
    ["a leap day", "2028-02-28", "2028-03-01", "2028-02-29", "2028-02-29"],
  ])("refuses %s", (_name, pendingStart, pendingEnd, start, end) => {
    expect(check(start, end, [open("tool1", pendingStart, pendingEnd)])).toEqual(DUPLICATE);
  });

  it.each([
    ["one day after a single day", "2027-01-10", "2027-01-10", "2027-01-11", "2027-01-11"],
    ["one day before a single day", "2027-01-10", "2027-01-10", "2027-01-09", "2027-01-09"],
    ["the day after a year end", "2026-12-31", "2026-12-31", "2027-01-01", "2027-01-01"],
    ["the day after a leap day", "2028-02-29", "2028-02-29", "2028-03-01", "2028-03-01"],
    ["the day before a leap day", "2028-02-29", "2028-02-29", "2028-02-28", "2028-02-28"],
  ])("allows %s", (_name, pendingStart, pendingEnd, start, end) => {
    expect(check(start, end, [open("tool1", pendingStart, pendingEnd)])).toEqual({ ok: true, value: true });
  });

  it("finds the one overlapping request among many that do not overlap", () => {
    const pending = [
      open("tool1", "2027-01-01", "2027-01-02"),
      open("tool1", "2027-01-05", "2027-01-06"),
      open("tool1", "2027-01-09", "2027-01-10"),
      open("tool1", "2027-01-13", "2027-01-14"),
    ];
    expect(check("2027-01-03", "2027-01-04", pending)).toEqual({ ok: true, value: true });
    expect(check("2027-01-06", "2027-01-08", pending)).toEqual(DUPLICATE);
    expect(check("2027-01-14", "2027-01-20", pending)).toEqual(DUPLICATE);
  });

  it("does not mix up tools that differ only by case or a prefix", () => {
    const pending = [open("Tool1", "2027-01-10", "2027-01-12"), open("tool10", "2027-01-10", "2027-01-12")];
    expect(check("2027-01-10", "2027-01-12", pending)).toEqual({ ok: true, value: true });
  });
});

describe("the cap of open requests", () => {
  it("reads the cap from the catalog: ten", () => {
    expect(LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER).toBe(10);
  });

  it.each([0, 1, 5, 9])("allows a new request when %i are open", (count) => {
    expect(check("2027-01-10", "2027-01-12", otherTools(count))).toEqual({ ok: true, value: true });
  });

  it.each([10, 11, 50, 200])("refuses a new request when %i are open", (count) => {
    expect(check("2027-01-10", "2027-01-12", otherTools(count))).toEqual(LIMIT);
  });

  it("counts open requests on the same tool at other dates towards the cap", () => {
    const sameTool = Array.from({ length: 10 }, (_, n) => open("tool1", `2027-02-${String(n + 1).padStart(2, "0")}`, `2027-02-${String(n + 1).padStart(2, "0")}`));
    expect(check("2027-01-10", "2027-01-12", sameTool)).toEqual(LIMIT);
    expect(check("2027-01-10", "2027-01-12", sameTool.slice(0, 9))).toEqual({ ok: true, value: true });
  });

  it("splits nine across tools plus one more is the tenth open request, and is allowed", () => {
    const nine = [...otherTools(5), ...Array.from({ length: 4 }, (_, n) => open("tool2", `2027-02-0${n + 1}`, `2027-02-0${n + 1}`))];
    expect(nine).toHaveLength(9);
    expect(check("2027-01-10", "2027-01-12", nine)).toEqual({ ok: true, value: true });
    expect(check("2027-01-10", "2027-01-12", [...nine, open("tool3", "2027-04-01", "2027-04-01")])).toEqual(LIMIT);
  });

  it("reports a duplicate before the cap, even with far more than ten open", () => {
    const pending = [...otherTools(30), open("tool1", "2027-01-11", "2027-01-11")];
    expect(check("2027-01-10", "2027-01-12", pending)).toEqual(DUPLICATE);
  });

  it("does not change the list it is given", () => {
    const pending = otherTools(3);
    const copy = JSON.stringify(pending);
    check("2027-01-10", "2027-01-12", pending);
    expect(JSON.stringify(pending)).toBe(copy);
  });
});
