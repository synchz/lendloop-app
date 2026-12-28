import { describe, expect, it } from "vitest";

import {
  addDays,
  inclusiveDays,
  isBefore,
  isOverdueOn,
  isValidDateString,
  rangesOverlap,
  todayUtc,
} from "../../convex/domain/dates";

/*
 * Additional negative and boundary cases for the date rules
 * (REQ-020-AC4, REQ-023-AC3). Fixed instants only; no host clock.
 */

describe("isValidDateString: century and leap rules", () => {
  it.each([
    ["1900-02-29", false], // divisible by 100, not by 400
    ["2100-02-29", false],
    ["2200-02-29", false],
    ["2300-02-29", false],
    ["0100-02-29", false],
    ["2000-02-29", true], // divisible by 400
    ["2400-02-29", true],
    ["2024-02-29", true],
    ["2028-02-29", true],
    ["2096-02-29", true],
    ["0004-02-29", true],
    ["2027-02-29", false],
    ["2100-02-28", true],
    ["2100-03-01", true],
  ])("%s -> %s", (value, expected) => {
    expect(isValidDateString(value)).toBe(expected);
  });

  it("rejects day 30 of February in a leap year", () => {
    expect(isValidDateString("2000-02-30")).toBe(false);
    expect(isValidDateString("2028-02-30")).toBe(false);
  });

  it("accepts the last day and rejects the day after for every month in a non-leap year", () => {
    const lengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    lengths.forEach((length, index) => {
      const month = String(index + 1).padStart(2, "0");
      expect(isValidDateString(`2027-${month}-${String(length).padStart(2, "0")}`), `${month} last`).toBe(true);
      expect(isValidDateString(`2027-${month}-${String(length + 1).padStart(2, "0")}`), `${month} after`).toBe(false);
    });
  });

  it("rejects non-ASCII digits in every position", () => {
    for (const value of [
      "٢٠٢٦-01-05", // Arabic-Indic digits
      "२०२६-01-05", // Devanagari digits
      "2026-０１-05", // full-width month
      "2026-01-０５", // full-width day
      "2026-01-0５",
      "2026–01–05", // en dashes
      "2026−01−05", // minus signs
      "2026‐01‐05", // unicode hyphens
    ]) {
      expect(isValidDateString(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("rejects surrounding and embedded whitespace of every kind", () => {
    for (const value of [
      "2026-01-05 ",
      "2026-01-05  ",
      " 2026-01-05",
      "2026-01-05\t",
      "2026-01-05\r\n",
      "2026-01-05 ",
      " 2026-01-05",
      "2026-01-05 ",
      "2026- 01-05",
      "2026-01 -05",
      "2026-01-05\u0000",
    ]) {
      expect(isValidDateString(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("rejects extra digits, extra segments and a leading sign", () => {
    for (const value of ["02026-01-05", "2026-001-05", "2026-01-005", "2026-01-05-01", "-2026-01-05", "2026-01-05Z"]) {
      expect(isValidDateString(value), value).toBe(false);
    }
  });

  it("rejects hex, exponent and decimal look-alikes", () => {
    for (const value of ["0x7ea-01-05", "2e3-01-05-", "2026-0.1-05", "2026-01-0.5", "2026-1e0-05"]) {
      expect(isValidDateString(value), value).toBe(false);
    }
  });

  it("rejects non-string values including String objects", () => {
    for (const value of [Object("2026-01-05"), ["2026-01-05"], Symbol("d"), Number.NaN, () => "2026-01-05"]) {
      expect(isValidDateString(value as unknown)).toBe(false);
    }
  });
});

describe("addDays around century and leap boundaries", () => {
  it("steps over 2100-02-28 without a leap day", () => {
    expect(addDays("2100-02-28", 1)).toBe("2100-03-01");
    expect(addDays("2100-03-01", -1)).toBe("2100-02-28");
  });

  it("steps over 2000-02-28 through the leap day", () => {
    expect(addDays("2000-02-28", 1)).toBe("2000-02-29");
    expect(addDays("2000-02-29", 1)).toBe("2000-03-01");
    expect(addDays("2000-03-01", -1)).toBe("2000-02-29");
  });

  it("handles 2096 and 2028 leap years", () => {
    expect(addDays("2096-02-28", 1)).toBe("2096-02-29");
    expect(addDays("2028-02-29", 365)).toBe("2029-02-28");
    expect(addDays("2028-02-29", 366)).toBe("2029-03-01");
  });

  it("is consistent with inclusiveDays across a full leap and a full non-leap year", () => {
    for (const start of ["2028-01-01", "2027-01-01", "2100-01-01", "2000-01-01"]) {
      let previous = start;
      for (let offset = 1; offset <= 366; offset += 1) {
        const next = addDays(start, offset);
        expect(isValidDateString(next), `${start}+${offset}`).toBe(true);
        expect(inclusiveDays(start, next), `${start}+${offset}`).toBe(offset + 1);
        expect(isBefore(previous, next)).toBe(true);
        previous = next;
      }
    }
  });

  it("round-trips a positive and a negative offset", () => {
    expect(addDays(addDays("2100-02-28", 400), -400)).toBe("2100-02-28");
    expect(addDays(addDays("2028-02-29", -1000), 1000)).toBe("2028-02-29");
  });

  it("throws for an invalid input date instead of guessing", () => {
    expect(() => addDays("2100-02-29", 1)).toThrow(RangeError);
    expect(() => addDays("2026-13-01", 1)).toThrow(RangeError);
    expect(() => addDays("2026-01-05 ", 1)).toThrow(RangeError);
    expect(() => addDays("٢٠٢٦-01-05", 1)).toThrow(RangeError);
  });

  it("throws when the result leaves years 0001..9999", () => {
    expect(() => addDays("9999-12-31", 1)).toThrow(RangeError);
    expect(() => addDays("0001-01-01", -1)).toThrow(RangeError);
    expect(addDays("9999-12-30", 1)).toBe("9999-12-31");
    expect(addDays("0001-01-02", -1)).toBe("0001-01-01");
  });
});

describe("todayUtc at extreme and boundary instants", () => {
  it("maps the epoch and the millisecond before it", () => {
    expect(todayUtc(0)).toBe("1970-01-01");
    expect(todayUtc(-1)).toBe("1969-12-31");
  });

  it("does not produce a leap day on 2100", () => {
    expect(todayUtc(Date.UTC(2100, 1, 28, 23, 59, 59, 999))).toBe("2100-02-28");
    expect(todayUtc(Date.UTC(2100, 2, 1, 0, 0, 0, 0))).toBe("2100-03-01");
  });

  it("keeps the leap day for a full UTC day in 2000 and 2028", () => {
    expect(todayUtc(Date.UTC(2000, 1, 29, 0, 0, 0, 0))).toBe("2000-02-29");
    expect(todayUtc(Date.UTC(2000, 1, 29, 23, 59, 59, 999))).toBe("2000-02-29");
    expect(todayUtc(Date.UTC(2028, 1, 29, 23, 59, 59, 999))).toBe("2028-02-29");
    expect(todayUtc(Date.UTC(2028, 2, 1, 0, 0, 0, 0))).toBe("2028-03-01");
  });

  it("rolls the year over at 00:00:00.000Z on 1 January", () => {
    expect(todayUtc(Date.UTC(2026, 11, 31, 23, 59, 59, 999))).toBe("2026-12-31");
    expect(todayUtc(Date.UTC(2027, 0, 1, 0, 0, 0, 0))).toBe("2027-01-01");
  });

  it("returns a date that passes the date validator", () => {
    for (const instant of [0, Date.UTC(2100, 1, 28), Date.UTC(2028, 1, 29, 12), Date.UTC(2026, 11, 28, 23, 59, 59, 999)]) {
      expect(isValidDateString(todayUtc(instant))).toBe(true);
    }
  });

  it("refuses values that are not usable instants", () => {
    expect(() => todayUtc(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    expect(() => todayUtc(8.64e15 + 1)).toThrow(RangeError); // beyond the Date range
    expect(() => todayUtc(Date.UTC(10000, 0, 1))).toThrow(RangeError); // year 10000 has no 4-digit form
  });
});

describe("inclusiveDays and overlap: negative and boundary cases", () => {
  it("is 366 for a full leap year and 365 for a non-leap year", () => {
    expect(inclusiveDays("2028-01-01", "2028-12-31")).toBe(366);
    expect(inclusiveDays("2027-01-01", "2027-12-31")).toBe(365);
    expect(inclusiveDays("2100-01-01", "2100-12-31")).toBe(365);
    expect(inclusiveDays("2000-01-01", "2000-12-31")).toBe(366);
  });

  it("is zero or negative when the end precedes the start", () => {
    expect(inclusiveDays("2026-12-29", "2026-12-28")).toBe(0);
    expect(inclusiveDays("2026-12-30", "2026-12-28")).toBe(-1);
  });

  it("throws for an invalid date on either side", () => {
    expect(() => inclusiveDays("2100-02-29", "2100-03-01")).toThrow(RangeError);
    expect(() => inclusiveDays("2100-02-28", "2100-02-30")).toThrow(RangeError);
  });

  it("treats ranges separated by exactly one free day as non-overlapping", () => {
    const a = { startDate: "2026-12-20", endDate: "2026-12-26" };
    const b = { startDate: "2026-12-28", endDate: "2026-12-30" };
    expect(rangesOverlap(a, b)).toBe(false);
    expect(rangesOverlap(b, a)).toBe(false);
  });

  it("detects a shared single boundary day at the start of the other range", () => {
    const a = { startDate: "2026-12-28", endDate: "2026-12-28" };
    const b = { startDate: "2026-12-28", endDate: "2027-01-10" };
    expect(rangesOverlap(a, b)).toBe(true);
    expect(rangesOverlap(b, a)).toBe(true);
  });

  it("does not overlap across the missing 2100-02-29", () => {
    const a = { startDate: "2100-02-28", endDate: "2100-02-28" };
    const b = { startDate: "2100-03-01", endDate: "2100-03-01" };
    expect(rangesOverlap(a, b)).toBe(false);
  });

  it("throws on an invalid date rather than reporting no overlap", () => {
    const good = { startDate: "2026-12-28", endDate: "2026-12-28" };
    expect(() => rangesOverlap({ startDate: "2026-02-30", endDate: "2026-03-01" }, good)).toThrow(RangeError);
    expect(() => rangesOverlap(good, { startDate: "2026-12-28", endDate: "2026-12-28 " })).toThrow(RangeError);
  });
});

describe("isBefore and isOverdueOn at the UTC boundary", () => {
  it("is strict: the same day is not before", () => {
    expect(isBefore("2026-12-28", "2026-12-28")).toBe(false);
    expect(isBefore("2026-12-28", "2026-12-29")).toBe(true);
    expect(isBefore("2026-12-29", "2026-12-28")).toBe(false);
  });

  it("flips exactly at 00:00:00.000Z on the day after the end date", () => {
    const endDate = "2026-12-28";
    const lastMs = Date.UTC(2026, 11, 28, 23, 59, 59, 999);
    expect(isOverdueOn(endDate, todayUtc(lastMs))).toBe(false);
    expect(isOverdueOn(endDate, todayUtc(lastMs + 1))).toBe(true);
  });

  it("uses the UTC day for instants written with a local offset", () => {
    // 2026-12-29T05:29:59.999+05:30 is 2026-12-28T23:59:59.999Z.
    expect(isOverdueOn("2026-12-28", todayUtc(Date.parse("2026-12-29T05:29:59.999+05:30")))).toBe(false);
    expect(isOverdueOn("2026-12-28", todayUtc(Date.parse("2026-12-29T05:30:00.000+05:30")))).toBe(true);
    // 2026-12-28T19:00:00-05:00 is already 2026-12-29T00:00:00Z.
    expect(isOverdueOn("2026-12-28", todayUtc(Date.parse("2026-12-28T19:00:00-05:00")))).toBe(true);
  });

  it("flips on leap and century boundaries", () => {
    expect(isOverdueOn("2028-02-28", "2028-02-29")).toBe(true);
    expect(isOverdueOn("2028-02-29", "2028-02-29")).toBe(false);
    expect(isOverdueOn("2028-02-29", "2028-03-01")).toBe(true);
    expect(isOverdueOn("2100-02-28", "2100-03-01")).toBe(true);
  });

  it("is never overdue before or on the end date", () => {
    expect(isOverdueOn("2026-12-28", "2026-01-01")).toBe(false);
    expect(isOverdueOn("2026-12-28", "2026-12-27")).toBe(false);
  });

  it("throws on an invalid date instead of reporting not overdue", () => {
    expect(() => isOverdueOn("2026-12-28 ", "2026-12-29")).toThrow(RangeError);
    expect(() => isOverdueOn("2026-12-28", "2026-12-29\n")).toThrow(RangeError);
    expect(() => isOverdueOn("2100-02-29", "2100-03-02")).toThrow(RangeError);
  });
});
