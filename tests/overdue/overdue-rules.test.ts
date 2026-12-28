import { describe, expect, it } from "vitest";

import { reminderKeyFor } from "../../convex/domain/automationContract";
import {
  OVERDUE,
  buildOverdueItem,
  decodeOverdueCursor,
  encodeOverdueCursor,
  isOverdueLoan,
  isValidClockValue,
  isValidPageLimit,
  issueOverdueCursor,
  readOverdueCursor,
  reminderDateFor,
  reservationDecision,
  reservationExpiry,
  safeReminderToolName,
} from "../../convex/domain/overdue";

/*
 * The pure overdue rules (REQ-031-AC2, AC3). Every time is an argument and every
 * clock is fixed: nothing here reads the system clock.
 */

const at = (iso: string) => Date.parse(iso);

describe("the UTC day key", () => {
  it("is the UTC calendar date of the instant it is given", () => {
    expect(reminderDateFor(at("2026-12-28T09:00:00.000Z"))).toBe("2026-12-28");
    expect(reminderDateFor(at("2026-12-28T00:00:00.000Z"))).toBe("2026-12-28");
    expect(reminderDateFor(at("2026-12-28T23:59:59.999Z"))).toBe("2026-12-28");
  });

  it("changes at exactly 00:00:00.000Z, not before", () => {
    expect(reminderDateFor(at("2026-12-28T23:59:59.999Z"))).toBe("2026-12-28");
    expect(reminderDateFor(at("2026-12-29T00:00:00.000Z"))).toBe("2026-12-29");
  });

  it("rolls over a month, a year and a leap day", () => {
    expect(reminderDateFor(at("2026-12-31T23:59:59.999Z"))).toBe("2026-12-31");
    expect(reminderDateFor(at("2027-01-01T00:00:00.000Z"))).toBe("2027-01-01");
    expect(reminderDateFor(at("2028-02-29T12:00:00.000Z"))).toBe("2028-02-29");
    expect(reminderDateFor(at("2028-03-01T00:00:00.000Z"))).toBe("2028-03-01");
  });

  it("refuses a clock value that is not a time", () => {
    expect(() => reminderDateFor(Number.NaN)).toThrow();
  });
});

describe("isOverdueLoan", () => {
  const loan = (status: string, endDate: string) => ({ status, endDate });

  it("an approved loan is overdue the day after its end date", () => {
    expect(isOverdueLoan(loan("approved", "2026-12-27"), "2026-12-28")).toBe(true);
    expect(isOverdueLoan(loan("approved", "2026-01-01"), "2026-12-28")).toBe(true);
  });

  it("an approved loan is not overdue on its end date or before it", () => {
    expect(isOverdueLoan(loan("approved", "2026-12-28"), "2026-12-28")).toBe(false);
    expect(isOverdueLoan(loan("approved", "2026-12-29"), "2026-12-28")).toBe(false);
  });

  it("is overdue exactly from 00:00:00.000Z on the day after the end date", () => {
    const end = loan("approved", "2026-12-28");
    expect(isOverdueLoan(end, reminderDateFor(at("2026-12-28T23:59:59.999Z")))).toBe(false);
    expect(isOverdueLoan(end, reminderDateFor(at("2026-12-29T00:00:00.000Z")))).toBe(true);
  });

  it("handles the end of a month, a year and a leap February", () => {
    expect(isOverdueLoan(loan("approved", "2026-12-31"), "2026-12-31")).toBe(false);
    expect(isOverdueLoan(loan("approved", "2026-12-31"), "2027-01-01")).toBe(true);
    expect(isOverdueLoan(loan("approved", "2028-02-29"), "2028-02-29")).toBe(false);
    expect(isOverdueLoan(loan("approved", "2028-02-29"), "2028-03-01")).toBe(true);
    expect(isOverdueLoan(loan("approved", "2027-02-28"), "2027-03-01")).toBe(true);
  });

  it.each(["returned", "pending", "declined"])("a %s loan is never overdue, however old its end date", (status) => {
    expect(isOverdueLoan(loan(status, "2020-01-01"), "2026-12-28")).toBe(false);
  });

  it("an unknown status or a malformed date is not overdue and does not throw", () => {
    expect(isOverdueLoan(loan("overdue", "2020-01-01"), "2026-12-28")).toBe(false);
    expect(isOverdueLoan(loan("approved", "2020-13-01"), "2026-12-28")).toBe(false);
    expect(isOverdueLoan(loan("approved", ""), "2026-12-28")).toBe(false);
  });
});

describe("isValidPageLimit", () => {
  it("accepts whole numbers from 1 to 100", () => {
    for (const limit of [1, 2, 50, 99, 100]) expect(isValidPageLimit(limit), String(limit)).toBe(true);
  });

  it("refuses everything else", () => {
    for (const limit of [0, -1, 101, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "10", null, undefined]) {
      expect(isValidPageLimit(limit), String(limit)).toBe(false);
    }
  });
});

describe("the cursor", () => {
  const TOKEN = /^[A-Za-z0-9_-]{1,128}$/;
  const ID = "k17f3a9b2c4d5e6f7a8b9c0d1e2f3a4b5";

  it("round-trips a request id and stays inside the contract's cursor rules", () => {
    const cursor = encodeOverdueCursor(ID);
    expect(cursor).not.toBeNull();
    expect(cursor as string).toMatch(TOKEN);
    expect(decodeOverdueCursor(cursor as string)).toBe(ID);
  });

  it("is deterministic and different for different ids", () => {
    expect(encodeOverdueCursor(ID)).toBe(encodeOverdueCursor(ID));
    expect(encodeOverdueCursor(ID)).not.toBe(encodeOverdueCursor(`${ID}x`));
  });

  it("does not show the id in the clear", () => {
    expect(encodeOverdueCursor(ID) as string).not.toContain(ID);
  });

  it("holds the longest id that fits in 128 characters, and no longer one", () => {
    const longest = "a".repeat(OVERDUE.CURSOR_ID_MAX);
    const cursor = encodeOverdueCursor(longest);
    expect((cursor as string).length).toBeLessThanOrEqual(128);
    expect(decodeOverdueCursor(cursor as string)).toBe(longest);
    expect(encodeOverdueCursor("a".repeat(OVERDUE.CURSOR_ID_MAX + 1))).toBeNull();
  });

  it.each(["has space", "", "café", "line\nbreak", "tab\there", "del\u007f"])("will not encode the id %j", (id) => {
    expect(encodeOverdueCursor(id)).toBeNull();
  });

  it("writes any printable id in hex, so the separators ':' and '.' cannot break the cursor's character set", () => {
    for (const id of ["a:b", "a.b", "a_b-c"]) {
      const cursor = encodeOverdueCursor(id) as string;
      expect(cursor).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
      expect(decodeOverdueCursor(cursor)).toBe(id);
    }
  });

  it.each([
    ["an empty string", ""],
    ["no prefix", "6162"],
    ["another prefix", "c2_6162"],
    ["a prefix only", "c1_"],
    ["an odd number of digits", "c1_616"],
    ["upper case digits", "c1_6A"],
    ["non-hex characters", "c1_zz"],
    ["a control byte", "c1_0a"],
    ["a space byte", "c1_20"],
    ["a byte above ASCII", "c1_80"],
    ["a DEL byte", "c1_7f"],
    ["a plain word", "abc-1"],
    ["a separator inside", "c1_61_62"],
    ["a longer than allowed cursor", `c1_${"61".repeat(OVERDUE.CURSOR_ID_MAX + 1)}`],
  ])("refuses a cursor with %s", (_name, cursor) => {
    expect(decodeOverdueCursor(cursor)).toBeNull();
  });

  it("refuses a value that is not a string", () => {
    for (const value of [undefined, null, 12, {}, []]) expect(decodeOverdueCursor(value as never)).toBeNull();
  });
});

describe("the issued cursor carries the reminder date", () => {
  const ID = "k17f3a9b2c4d5e6f7a8b9c0d1e2f3a4b5";

  it("is the date, an underscore and the position cursor, and reads back", () => {
    const cursor = issueOverdueCursor(ID, "2026-12-28") as string;
    expect(cursor.startsWith("2026-12-28_c1_")).toBe(true);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(readOverdueCursor(cursor)).toEqual({ requestId: ID, reminderDateUtc: "2026-12-28" });
  });

  it("differs by date for the same loan", () => {
    expect(issueOverdueCursor(ID, "2026-12-28")).not.toBe(issueOverdueCursor(ID, "2026-12-29"));
    expect(readOverdueCursor(issueOverdueCursor(ID, "2026-12-29") as string)?.reminderDateUtc).toBe("2026-12-29");
  });

  it("fits in 128 characters with the longest id", () => {
    const longest = "a".repeat(OVERDUE.CURSOR_ID_MAX);
    const cursor = issueOverdueCursor(longest, "2026-12-28") as string;
    expect(cursor.length).toBeLessThanOrEqual(128);
    expect(readOverdueCursor(cursor)?.requestId).toBe(longest);
    expect(issueOverdueCursor("a".repeat(OVERDUE.CURSOR_ID_MAX + 1), "2026-12-28")).toBeNull();
  });

  it.each(["", "2026-02-30", "2026-12-28T00:00:00Z", "20261228", "tomorrow"])("will not issue a cursor for the date %j", (date) => {
    expect(issueOverdueCursor(ID, date)).toBeNull();
  });

  it("will not issue a cursor for an id that cannot be written", () => {
    expect(issueOverdueCursor("has space", "2026-12-28")).toBeNull();
    expect(issueOverdueCursor("", "2026-12-28")).toBeNull();
  });

  it.each([
    ["a position cursor with no date", "c1_6162"],
    ["a date with no position", "2026-12-28"],
    ["a date and an underscore only", "2026-12-28_"],
    ["an impossible date", "2026-02-30_c1_6162"],
    ["a month 13", "2026-13-01_c1_6162"],
    ["a date without dashes", "20261228_c1_6162"],
    ["a dash instead of the underscore", "2026-12-28-c1_6162"],
    ["upper case hex", "2026-12-28_c1_4A4B"],
    ["an odd number of digits", "2026-12-28_c1_616"],
    ["another position version", "2026-12-28_c2_6162"],
    ["a longer than allowed id", `2026-12-28_c1_${"61".repeat(OVERDUE.CURSOR_ID_MAX + 1)}`],
    ["text after the position", "2026-12-28_c1_6162_x"],
    ["a trailing newline", "2026-12-28_c1_6162\n"],
    ["a leading space", " 2026-12-28_c1_6162"],
    ["an empty string", ""],
  ])("does not read %s", (_name, cursor) => {
    expect(readOverdueCursor(cursor)).toBeNull();
  });

  it("does not read a value that is not text", () => {
    for (const value of [undefined, null, 12, {}, [], true]) expect(readOverdueCursor(value as never)).toBeNull();
  });
});

describe("the clock value the selection accepts", () => {
  it("accepts a whole number of milliseconds from 1970 to the last instant of year 9999", () => {
    for (const value of [0, 1, at("2026-12-28T09:00:00.000Z"), 253_402_300_799_999]) {
      expect(isValidClockValue(value), String(value)).toBe(true);
    }
  });

  it("refuses everything else", () => {
    for (const value of [-1, 0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53, 253_402_300_800_000]) {
      expect(isValidClockValue(value), String(value)).toBe(false);
    }
    for (const value of ["1", null, undefined, true, [], {}]) expect(isValidClockValue(value), String(value)).toBe(false);
  });

  it("every accepted value gives a date", () => {
    expect(reminderDateFor(0)).toBe("1970-01-01");
    expect(reminderDateFor(253_402_300_799_999)).toBe("9999-12-31");
  });
});

describe("the reservation rule", () => {
  const NOW = at("2026-12-28T12:00:00.000Z");
  const THIRTY_MINUTES = 30 * 60 * 1000;

  it("a reservation lasts 30 minutes from the time it was made", () => {
    expect(OVERDUE.RESERVATION_MS).toBe(THIRTY_MINUTES);
    expect(reservationExpiry(NOW)).toBe(NOW + THIRTY_MINUTES);
    expect(reservationExpiry(0)).toBe(THIRTY_MINUTES);
  });

  it("a loan with no row for the day is reserved", () => {
    expect(reservationDecision(null, NOW)).toBe("reserve");
  });

  it("a reservation that has not ended holds the loan, up to 1 ms before its end", () => {
    const row = { outcome: "reserved", reservedUntil: NOW + 1000 };
    expect(reservationDecision(row, NOW)).toBe("skip");
    expect(reservationDecision(row, NOW + 999)).toBe("skip");
  });

  it("a reservation is over exactly at its end, and after it", () => {
    const row = { outcome: "reserved", reservedUntil: NOW + 1000 };
    expect(reservationDecision(row, NOW + 1000)).toBe("renew");
    expect(reservationDecision(row, NOW + 1001)).toBe("renew");
    expect(reservationDecision(row, NOW + 10 * THIRTY_MINUTES)).toBe("renew");
  });

  it("a reservation with no usable end counts as over", () => {
    expect(reservationDecision({ outcome: "reserved" }, NOW)).toBe("renew");
    expect(reservationDecision({ outcome: "reserved", reservedUntil: undefined }, NOW)).toBe("renew");
    expect(reservationDecision({ outcome: "reserved", reservedUntil: Number.NaN }, NOW)).toBe("renew");
  });

  it.each(["sent", "failed", "skipped"])("a recorded %s outcome is final: the loan is skipped, whatever an expiry says", (outcome) => {
    expect(reservationDecision({ outcome }, NOW)).toBe("skip");
    expect(reservationDecision({ outcome, reservedUntil: NOW - 1 }, NOW + THIRTY_MINUTES)).toBe("skip");
  });

  it("an outcome it does not know is not a reservation, so it is skipped", () => {
    expect(reservationDecision({ outcome: "delivered" }, NOW)).toBe("skip");
    expect(reservationDecision({ outcome: "" }, NOW)).toBe("skip");
  });
});

describe("safeReminderToolName", () => {
  it("leaves an ordinary name unchanged", () => {
    expect(safeReminderToolName("Cordless drill")).toBe("Cordless drill");
    expect(safeReminderToolName("Café grinder \u{1F527}")).toBe("Café grinder \u{1F527}");
  });

  it("keeps the zero-width joiner of an emoji sequence", () => {
    const family = "\u{1F468}‍\u{1F469}‍\u{1F467}";
    expect(safeReminderToolName(`Ladder ${family}`)).toBe(`Ladder ${family}`);
  });

  it.each([
    ["a line feed", "Saw\nblade", "Sawblade"],
    ["a tab", "Saw\tblade", "Sawblade"],
    ["a NUL", "Saw\u0000blade", "Sawblade"],
    ["a C1 control", "Saw\u0085blade", "Sawblade"],
    ["a line separator", "Saw blade", "Sawblade"],
    ["a right-to-left override", "Saw‮blade", "Sawblade"],
    ["a bidirectional isolate", "Saw⁦blade⁩", "Sawblade"],
    ["a left-to-right mark", "Saw‎blade", "Sawblade"],
    ["a lone surrogate", "Saw\uD800blade", "Sawblade"],
  ])("removes %s", (_name, input, expected) => {
    expect(safeReminderToolName(input)).toBe(expected);
  });

  it("falls back to a fixed name when nothing is left", () => {
    expect(safeReminderToolName("")).toBe(OVERDUE.FALLBACK_TOOL_NAME);
    expect(safeReminderToolName("   ")).toBe(OVERDUE.FALLBACK_TOOL_NAME);
    expect(safeReminderToolName("\n‮⁦")).toBe(OVERDUE.FALLBACK_TOOL_NAME);
  });

  it("never returns more than 80 code points", () => {
    const long = "\u{1F527}".repeat(120);
    expect(Array.from(safeReminderToolName(long))).toHaveLength(80);
  });

  it("normalizes to NFC", () => {
    expect(safeReminderToolName("Café")).toBe("Café");
  });
});

describe("buildOverdueItem", () => {
  const loan = {
    _id: "req1abc",
    borrowerId: "usr2def",
    ownerId: "usr9own",
    toolId: "tool5xyz",
    toolNameAtRequest: "Cordless drill",
    endDate: "2026-12-27",
  };

  it("holds exactly the five reminder fields", () => {
    const item = buildOverdueItem(loan, "2026-12-28");
    expect(item).not.toBeNull();
    expect(Object.keys(item as object).sort()).toEqual(
      ["endDate", "recipientUserId", "reminderKey", "requestId", "toolName"].sort(),
    );
    expect(item).toEqual({
      reminderKey: "req1abc:2026-12-28",
      requestId: "req1abc",
      toolName: "Cordless drill",
      endDate: "2026-12-27",
      recipientUserId: "usr2def",
    });
  });

  it("never carries the lender, the tool id or any other field of the loan", () => {
    const widened: typeof loan & { email?: string; phone?: string } = {
      ...loan,
      email: "someone@example.invalid",
      phone: "000",
    };
    const text = JSON.stringify(buildOverdueItem(widened, "2026-12-28"));
    for (const hidden of ["usr9own", "tool5xyz", "someone@example.invalid", "phone", "ownerId", "toolId"]) {
      expect(text, hidden).not.toContain(hidden);
    }
  });

  it("derives the key from the request and the reminder date only", () => {
    const item = buildOverdueItem(loan, "2026-12-28");
    expect(item?.reminderKey).toBe(reminderKeyFor("req1abc", "2026-12-28"));
    expect(buildOverdueItem(loan, "2026-12-28")).toEqual(item);
    expect(buildOverdueItem(loan, "2026-12-29")?.reminderKey).toBe("req1abc:2026-12-29");
    expect(buildOverdueItem({ ...loan, toolNameAtRequest: "Other", endDate: "2026-12-01" }, "2026-12-28")?.reminderKey).toBe(
      item?.reminderKey,
    );
  });

  it("sanitizes the tool name", () => {
    expect(buildOverdueItem({ ...loan, toolNameAtRequest: "Drill‮\n" }, "2026-12-28")?.toolName).toBe("Drill");
  });

  it("returns nothing for a loan whose ids cannot be used as keys", () => {
    expect(buildOverdueItem({ ...loan, _id: "bad:id" }, "2026-12-28")).toBeNull();
    expect(buildOverdueItem({ ...loan, _id: "bad.id" }, "2026-12-28")).toBeNull();
    expect(buildOverdueItem({ ...loan, borrowerId: "has space" }, "2026-12-28")).toBeNull();
    expect(buildOverdueItem({ ...loan, borrowerId: "" }, "2026-12-28")).toBeNull();
  });
});

describe("limits", () => {
  it("scans at most 200 rows for a page", () => {
    expect(OVERDUE.SCAN_MAX).toBe(200);
  });
});
