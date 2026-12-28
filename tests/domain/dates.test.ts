import { describe, expect, it } from "vitest";

import {
  addDays,
  inclusiveDays,
  isOverdueOn,
  isValidDateString,
  rangesOverlap,
  todayUtc,
} from "../../convex/domain/dates";

/*
 * Date rules (REQ-020-AC4, REQ-023-AC3). All dates are UTC calendar dates in
 * YYYY-MM-DD form. Ranges are inclusive at both ends.
 */

describe("isValidDateString: real Gregorian calendar dates only", () => {
  it.each(["2026-01-15", "2026-12-31", "2026-04-30", "2000-02-29", "2028-02-29", "0001-01-01", "9999-12-31"])(
    "accepts %s",
    (value) => {
      expect(isValidDateString(value)).toBe(true);
    },
  );

  it("accepts Feb 29 on a leap year and rejects it otherwise", () => {
    expect(isValidDateString("2028-02-29")).toBe(true);
    expect(isValidDateString("2000-02-29")).toBe(true); // divisible by 400
    expect(isValidDateString("2027-02-29")).toBe(false);
    expect(isValidDateString("2100-02-29")).toBe(false); // divisible by 100, not 400
    expect(isValidDateString("2026-02-29")).toBe(false);
  });

  it.each([
    ["month 13", "2026-13-01"],
    ["month 00", "2026-00-10"],
    ["day 32", "2026-01-32"],
    ["day 00", "2026-01-00"],
    ["April 31", "2026-04-31"],
    ["February 30", "2028-02-30"],
    ["year 0000", "0000-01-01"],
    ["missing zero padding", "2026-1-5"],
    ["two digit year", "26-01-05"],
    ["slashes", "2026/01/05"],
    ["compact", "20260105"],
    ["leading space", " 2026-01-05"],
    ["trailing space", "2026-01-05 "],
    ["trailing newline", "2026-01-05\n"],
    ["date time", "2026-01-05T00:00:00Z"],
    ["empty", ""],
    ["full-width digits", "２０２６-01-05"],
    ["signed year", "+2026-01-05"],
  ])("rejects %s", (_name, value) => {
    expect(isValidDateString(value)).toBe(false);
  });

  it("rejects values that are not strings", () => {
    for (const value of [null, undefined, 20260105, {}, [], true, new Date(0)]) {
      expect(isValidDateString(value)).toBe(false);
    }
  });
});

describe("addDays", () => {
  it("moves across month and year ends", () => {
    expect(addDays("2026-12-28", 3)).toBe("2026-12-31");
    expect(addDays("2026-12-28", 4)).toBe("2027-01-01");
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
  });

  it("handles leap and non-leap February", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2028-02-28", 2)).toBe("2028-03-01");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
  });

  it("supports zero and negative offsets", () => {
    expect(addDays("2026-03-01", 0)).toBe("2026-03-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });

  it("adds ninety days across a year end", () => {
    expect(addDays("2026-12-28", 90)).toBe("2027-03-28");
  });
});

describe("todayUtc: the calendar day is read in UTC", () => {
  it("returns the UTC date at the last millisecond of a day", () => {
    expect(todayUtc(Date.parse("2026-12-28T23:59:59.999Z"))).toBe("2026-12-28");
  });

  it("rolls over at 00:00:00.000Z", () => {
    expect(todayUtc(Date.parse("2026-12-29T00:00:00.000Z"))).toBe("2026-12-29");
    expect(todayUtc(Date.parse("2026-12-28T00:00:00.000Z"))).toBe("2026-12-28");
  });

  it("ignores the local offset of the input instant", () => {
    // 23:30 at UTC-05:00 is already the next UTC day.
    expect(todayUtc(Date.parse("2026-12-28T23:30:00-05:00"))).toBe("2026-12-29");
    // 00:30 at UTC+05:30 is still the previous UTC day.
    expect(todayUtc(Date.parse("2026-12-29T00:30:00+05:30"))).toBe("2026-12-28");
  });

  it("returns a valid date on a leap day", () => {
    expect(todayUtc(Date.parse("2028-02-29T12:00:00Z"))).toBe("2028-02-29");
  });

  it("refuses a clock value that is not a finite number", () => {
    expect(() => todayUtc(Number.NaN)).toThrow();
    expect(() => todayUtc(Number.POSITIVE_INFINITY)).toThrow();
  });
});

describe("inclusiveDays", () => {
  it("counts a same-day range as one day", () => {
    expect(inclusiveDays("2026-12-28", "2026-12-28")).toBe(1);
  });

  it("counts both ends", () => {
    expect(inclusiveDays("2026-12-28", "2026-12-29")).toBe(2);
    expect(inclusiveDays("2026-12-28", "2027-01-10")).toBe(14);
    expect(inclusiveDays("2028-02-28", "2028-03-01")).toBe(3);
  });
});

describe("rangesOverlap: inclusive ranges", () => {
  const day = { startDate: "2026-12-28", endDate: "2026-12-28" };

  it("a same-day range overlaps itself", () => {
    expect(rangesOverlap(day, day)).toBe(true);
  });

  it("ending on day D conflicts with starting on day D", () => {
    const a = { startDate: "2026-12-20", endDate: "2026-12-28" };
    const b = { startDate: "2026-12-28", endDate: "2026-12-30" };
    expect(rangesOverlap(a, b)).toBe(true);
    expect(rangesOverlap(b, a)).toBe(true);
  });

  it("starting on day D+1 is adjacent and does not conflict", () => {
    const a = { startDate: "2026-12-20", endDate: "2026-12-28" };
    const b = { startDate: "2026-12-29", endDate: "2026-12-30" };
    expect(rangesOverlap(a, b)).toBe(false);
    expect(rangesOverlap(b, a)).toBe(false);
  });

  it("detects containment in both directions", () => {
    const outer = { startDate: "2026-12-01", endDate: "2026-12-31" };
    const inner = { startDate: "2026-12-10", endDate: "2026-12-12" };
    expect(rangesOverlap(outer, inner)).toBe(true);
    expect(rangesOverlap(inner, outer)).toBe(true);
  });

  it("does not conflict for disjoint ranges", () => {
    const a = { startDate: "2026-12-01", endDate: "2026-12-05" };
    const b = { startDate: "2026-12-10", endDate: "2026-12-12" };
    expect(rangesOverlap(a, b)).toBe(false);
  });

  it("works across a leap day and a year end", () => {
    const a = { startDate: "2028-02-28", endDate: "2028-02-29" };
    const b = { startDate: "2028-03-01", endDate: "2028-03-02" };
    expect(rangesOverlap(a, b)).toBe(false);
    expect(rangesOverlap(a, { startDate: "2028-02-29", endDate: "2028-03-02" })).toBe(true);
    expect(
      rangesOverlap(
        { startDate: "2026-12-30", endDate: "2027-01-01" },
        { startDate: "2027-01-01", endDate: "2027-01-02" },
      ),
    ).toBe(true);
  });
});

describe("isOverdueOn: UTC overdue boundary", () => {
  const endDate = "2026-12-28";

  it("is not overdue at the last millisecond of the end date", () => {
    expect(isOverdueOn(endDate, todayUtc(Date.parse("2026-12-28T23:59:59.999Z")))).toBe(false);
  });

  it("is overdue from 00:00:00.000Z on the next day", () => {
    expect(isOverdueOn(endDate, todayUtc(Date.parse("2026-12-29T00:00:00.000Z")))).toBe(true);
  });

  it("is not overdue before the end date", () => {
    expect(isOverdueOn(endDate, "2026-12-27")).toBe(false);
  });

  it("is overdue across a year end", () => {
    expect(isOverdueOn("2026-12-31", "2027-01-01")).toBe(true);
    expect(isOverdueOn("2026-12-31", "2026-12-31")).toBe(false);
  });
});
