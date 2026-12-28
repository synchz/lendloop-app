import { describe, expect, it } from "vitest";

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
 * Edge and negative cases for the pure overdue rules (REQ-031-AC2, AC3, AC6).
 * No clock, no database: every date is passed in.
 * Every non-ASCII character is written as a \uXXXX escape so the file holds no raw control or bidi text.
 */

describe("REQ-031-AC2: reminderDateFor is the UTC day of an instant", () => {
  it("changes exactly at 00:00:00.000Z", () => {
    expect(reminderDateFor(Date.parse("2026-12-28T23:59:59.999Z"))).toBe("2026-12-28");
    expect(reminderDateFor(Date.parse("2026-12-29T00:00:00.000Z"))).toBe("2026-12-29");
    expect(reminderDateFor(Date.parse("2026-12-28T00:00:00.000Z"))).toBe("2026-12-28");
  });

  it("crosses a year end and a leap day on UTC dates", () => {
    expect(reminderDateFor(Date.parse("2026-12-31T23:59:59.999Z"))).toBe("2026-12-31");
    expect(reminderDateFor(Date.parse("2027-01-01T00:00:00.000Z"))).toBe("2027-01-01");
    expect(reminderDateFor(Date.parse("2028-02-29T12:00:00.000Z"))).toBe("2028-02-29");
  });
});

describe("REQ-031-AC2: isOverdueLoan", () => {
  const today = "2026-12-28";

  it("is true for an approved loan whose end date is yesterday", () => {
    expect(isOverdueLoan({ status: "approved", endDate: "2026-12-27" }, today)).toBe(true);
  });

  it("is false when the end date is today or later", () => {
    expect(isOverdueLoan({ status: "approved", endDate: "2026-12-28" }, today)).toBe(false);
    expect(isOverdueLoan({ status: "approved", endDate: "2026-12-29" }, today)).toBe(false);
    expect(isOverdueLoan({ status: "approved", endDate: "2099-01-01" }, today)).toBe(false);
  });

  it.each(["returned", "pending", "declined", "", "APPROVED", "approved ", "cancelled"])("is false for status %j", (status) => {
    expect(isOverdueLoan({ status, endDate: "2020-01-01" }, today)).toBe(false);
  });

  it("is false, and does not throw, for a malformed end date or malformed today", () => {
    for (const endDate of ["", "2026-13-01", "2026-02-30", "2026/12/01", "26-12-01", "2026-12-1", "not a date"]) {
      expect(isOverdueLoan({ status: "approved", endDate }, today), endDate).toBe(false);
    }
    expect(isOverdueLoan({ status: "approved", endDate: "2026-12-01" }, "tomorrow")).toBe(false);
    expect(isOverdueLoan({ status: "approved", endDate: "2026-12-01" }, "")).toBe(false);
  });

  it("handles month, year and leap-day neighbours", () => {
    expect(isOverdueLoan({ status: "approved", endDate: "2026-12-31" }, "2027-01-01")).toBe(true);
    expect(isOverdueLoan({ status: "approved", endDate: "2027-01-01" }, "2027-01-01")).toBe(false);
    expect(isOverdueLoan({ status: "approved", endDate: "2028-02-29" }, "2028-03-01")).toBe(true);
    expect(isOverdueLoan({ status: "approved", endDate: "2028-02-29" }, "2028-02-29")).toBe(false);
  });
});

describe("isValidPageLimit", () => {
  it("accepts the whole numbers 1 to 100 only", () => {
    expect(isValidPageLimit(1)).toBe(true);
    expect(isValidPageLimit(2)).toBe(true);
    expect(isValidPageLimit(99)).toBe(true);
    expect(isValidPageLimit(100)).toBe(true);
  });

  it.each([0, -1, 101, 1.5, 0.999, 100.0001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53, -0.5])(
    "refuses the number %s",
    (limit) => {
      expect(isValidPageLimit(limit)).toBe(false);
    },
  );

  it.each(["10", null, undefined, true, [], {}])("refuses a value that is not a number: %j", (limit) => {
    expect(isValidPageLimit(limit as unknown)).toBe(false);
  });
});

describe("REQ-031-AC2: the cursor", () => {
  it("writes the id as lower case hex after the version prefix and reads it back", () => {
    const cursor = encodeOverdueCursor("abc-1_Z");
    expect(cursor).toBe("c1_6162632d315f5a");
    expect(decodeOverdueCursor(cursor)).toBe("abc-1_Z");
  });

  it("always stays inside the contract's characters and length", () => {
    const longest = "k".repeat(OVERDUE.CURSOR_ID_MAX);
    const cursor = encodeOverdueCursor(longest) as string;
    expect(cursor).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(cursor.length).toBeLessThanOrEqual(128);
    expect(decodeOverdueCursor(cursor)).toBe(longest);
  });

  it("cannot encode an id that is empty, too long, or holds a space, control or non-ASCII character", () => {
    expect(encodeOverdueCursor("")).toBeNull();
    expect(encodeOverdueCursor("k".repeat(OVERDUE.CURSOR_ID_MAX + 1))).toBeNull();
    expect(encodeOverdueCursor("has space")).toBeNull();
    expect(encodeOverdueCursor("tab\tid")).toBeNull();
    expect(encodeOverdueCursor("id\u007f")).toBeNull();
    expect(encodeOverdueCursor("id\u00e9")).toBeNull();
    expect(encodeOverdueCursor(undefined as never)).toBeNull();
  });

  it.each([
    ["no prefix", "6162"],
    ["a wrong version", "c2_6162"],
    ["a wrong case prefix", "C1_6162"],
    ["a prefix with nothing after it", "c1_"],
    ["a single hex digit", "c1_6"],
    ["an odd number of digits", "c1_61626"],
    ["upper case hex", "c1_4A4B"],
    ["a non hex letter", "c1_6g"],
    ["a space inside", "c1_61 62"],
    ["a dash inside", "c1_61-62"],
    ["a 0x prefix", "c1_0x6162"],
    ["a control byte", "c1_6162" + "07"],
    ["a space byte", "c1_6162" + "20"],
    ["a delete byte", "c1_6162" + "7f"],
    ["a high byte", "c1_6162" + "e9"],
    ["a null byte", "c1_00"],
    ["a body one id longer than allowed", `c1_${"61".repeat(OVERDUE.CURSOR_ID_MAX + 1)}`],
    ["a very long body", `c1_${"61".repeat(5000)}`],
    ["a trailing newline", "c1_6162\n"],
  ])("refuses a cursor with %s", (_name, cursor) => {
    expect(decodeOverdueCursor(cursor)).toBeNull();
  });

  it.each([undefined, null, 5, {}, [], true])("refuses a cursor that is not text: %j", (cursor) => {
    expect(decodeOverdueCursor(cursor)).toBeNull();
  });

  it("round-trips every printable ASCII character that an id may hold", () => {
    let printable = "";
    for (let code = 0x21; code <= 0x7e; code += 1) printable += String.fromCharCode(code);
    const cursor = encodeOverdueCursor(printable.slice(0, OVERDUE.CURSOR_ID_MAX));
    expect(decodeOverdueCursor(cursor)).toBe(printable.slice(0, OVERDUE.CURSOR_ID_MAX));
  });
});

describe("REQ-031-AC2, AC6: the issued cursor, the clock value and the reservation edges", () => {
  it("an issued cursor with the longest id is exactly within the contract's 128 characters", () => {
    const longest = "k".repeat(OVERDUE.CURSOR_ID_MAX);
    const cursor = issueOverdueCursor(longest, "2026-12-28") as string;
    expect(cursor).toHaveLength(128);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(readOverdueCursor(cursor)).toEqual({ requestId: longest, reminderDateUtc: "2026-12-28" });
    expect(issueOverdueCursor(`${longest}k`, "2026-12-28")).toBeNull();
  });

  it("a cursor for the last day of a year and the first of the next differ and each reads back its own date", () => {
    const a = issueOverdueCursor("req_1", "2026-12-31") as string;
    const b = issueOverdueCursor("req_1", "2027-01-01") as string;
    expect(a).not.toBe(b);
    expect(readOverdueCursor(a)?.reminderDateUtc).toBe("2026-12-31");
    expect(readOverdueCursor(b)?.reminderDateUtc).toBe("2027-01-01");
  });

  it("does not read a cursor made by an older server, which had no date", () => {
    expect(readOverdueCursor(encodeOverdueCursor("req_1"))).toBeNull();
  });

  it("a leap day is a real date in a cursor and 29 February of a common year is not", () => {
    expect(readOverdueCursor("2028-02-29_c1_6162")).not.toBeNull();
    expect(readOverdueCursor("2027-02-29_c1_6162")).toBeNull();
  });

  it("the clock value is the first instant of 1970 up to the last instant of year 9999, whole milliseconds", () => {
    expect(isValidClockValue(0)).toBe(true);
    expect(isValidClockValue(-1)).toBe(false);
    expect(isValidClockValue(253_402_300_799_999)).toBe(true);
    expect(isValidClockValue(253_402_300_800_000)).toBe(false);
    expect(isValidClockValue(Date.parse("2026-12-28T23:59:59.999Z"))).toBe(true);
    expect(isValidClockValue(1.0000001)).toBe(false);
    expect(isValidClockValue(Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(isValidClockValue(Number.NaN)).toBe(false);
    expect(isValidClockValue(Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("the reservation ends exactly 30 minutes after it was made, and is over at that instant", () => {
    const made = Date.parse("2026-12-28T23:45:00.000Z");
    const until = reservationExpiry(made);
    expect(until).toBe(Date.parse("2026-12-29T00:15:00.000Z"));
    expect(reservationDecision({ outcome: "reserved", reservedUntil: until }, until - 1)).toBe("skip");
    expect(reservationDecision({ outcome: "reserved", reservedUntil: until }, until)).toBe("renew");
  });

  it("a reservation made late on one UTC day is a different row from the next day's: the rule looks at the row it is given only", () => {
    // The caller looks the row up by (loan, reminder date), so a reservation of the
    // 28th is never the row given for the 29th; with no row for the 29th it is reserved.
    expect(reservationDecision(null, Date.parse("2026-12-29T00:00:00.000Z"))).toBe("reserve");
  });

  it("only 'reserved' can be renewed: every other outcome, even one that is unknown, is final", () => {
    for (const outcome of ["sent", "failed", "skipped", "RESERVED", "reserved ", "pending", ""]) {
      expect(reservationDecision({ outcome, reservedUntil: 0 }, Date.parse("2030-01-01T00:00:00.000Z")), JSON.stringify(outcome)).toBe(
        "skip",
      );
    }
  });
});

describe("REQ-031-AC2: safeReminderToolName", () => {
  it("leaves a plain name as it is", () => {
    expect(safeReminderToolName("Cordless drill")).toBe("Cordless drill");
  });

  it("removes control characters, line breaks and separators", () => {
    expect(safeReminderToolName("\u0000Saw\u0007")).toBe("Saw");
    expect(safeReminderToolName("Ladder\r\n3m")).toBe("Ladder3m");
    expect(safeReminderToolName("Tile\u2028cutter\u2029")).toBe("Tilecutter");
    expect(safeReminderToolName("Pliers\u0085\u009f")).toBe("Pliers");
    expect(safeReminderToolName("Rake\u007f")).toBe("Rake");
  });

  it("removes every bidirectional control character", () => {
    const bidi = [
      "\u061c", "\u200e", "\u200f", "\u202a", "\u202b", "\u202c",
      "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069",
    ];
    for (const mark of bidi) {
      expect(safeReminderToolName(`Dr${mark}ill`), mark.charCodeAt(0).toString(16)).toBe("Drill");
    }
    expect(safeReminderToolName("\u202eevoms\u202c")).toBe("evoms");
  });

  it("removes a lone surrogate and keeps a whole astral character", () => {
    expect(safeReminderToolName("Dr\ud800ill")).toBe("Drill");
    expect(safeReminderToolName("Dr\udfffill")).toBe("Drill");
    expect(safeReminderToolName("Hammer \u{1F528}")).toBe("Hammer \u{1F528}");
  });

  it("keeps a zero width joiner inside an emoji sequence", () => {
    expect(safeReminderToolName("\u{1F469}\u200d\u{1F527} kit")).toBe("\u{1F469}\u200d\u{1F527} kit");
  });

  it("normalizes to NFC and trims", () => {
    expect(safeReminderToolName("Cafe\u0301 press")).toBe("Caf\u00e9 press");
    expect(safeReminderToolName("   Drill  ")).toBe("Drill");
  });

  it("falls back to a fixed name when nothing printable is left", () => {
    expect(safeReminderToolName("")).toBe(OVERDUE.FALLBACK_TOOL_NAME);
    expect(safeReminderToolName("   ")).toBe(OVERDUE.FALLBACK_TOOL_NAME);
    expect(safeReminderToolName("\u202e\n\u0000")).toBe(OVERDUE.FALLBACK_TOOL_NAME);
    expect(safeReminderToolName(undefined as never)).toBe(OVERDUE.FALLBACK_TOOL_NAME);
    expect(safeReminderToolName(42 as never)).toBe(OVERDUE.FALLBACK_TOOL_NAME);
  });

  it("cuts to 80 code points, counting an astral character once, and trims the cut", () => {
    const hammer = "\u{1F528}";
    expect(Array.from(safeReminderToolName("a".repeat(80)))).toHaveLength(80);
    expect(Array.from(safeReminderToolName("a".repeat(81)))).toHaveLength(80);
    expect(Array.from(safeReminderToolName(hammer.repeat(80)))).toHaveLength(80);
    expect(safeReminderToolName(hammer.repeat(81))).toBe(hammer.repeat(80));
    expect(safeReminderToolName(`${"a".repeat(79)} bbbb`)).toBe("a".repeat(79));
  });

  it("never returns text with a control or bidi character", () => {
    const out = safeReminderToolName("\u202aA\u0001B\u2066C\u200fD");
    expect(out).toBe("ABCD");
    expect(out).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
  });
});

describe("REQ-031-AC3: buildOverdueItem", () => {
  const loan = { _id: "req_1", borrowerId: "usr_9", toolNameAtRequest: "Cordless drill", endDate: "2026-12-27" };

  it("holds exactly the five fields, with the key requestId:date", () => {
    const item = buildOverdueItem(loan, "2026-12-28");
    expect(item).toEqual({
      reminderKey: "req_1:2026-12-28",
      requestId: "req_1",
      toolName: "Cordless drill",
      endDate: "2026-12-27",
      recipientUserId: "usr_9",
    });
    expect(Object.keys(item as object).sort()).toEqual(["endDate", "recipientUserId", "reminderKey", "requestId", "toolName"]);
  });

  it("copies only the allowlisted fields, whatever else the stored row holds", () => {
    const wide = {
      ...loan,
      ownerId: "lender_1",
      toolId: "tool_1",
      email: "someone@example.invalid",
      phone: "000",
      status: "approved",
    };
    const text = JSON.stringify(buildOverdueItem(wide, "2026-12-28"));
    for (const hidden of ["lender_1", "tool_1", "example.invalid", "phone", "ownerId", "toolId", "status"]) {
      expect(text, hidden).not.toContain(hidden);
    }
  });

  it("gives the same key for the same loan and day, and another key for another day", () => {
    const a = buildOverdueItem(loan, "2026-12-28");
    const b = buildOverdueItem({ ...loan }, "2026-12-28");
    const next = buildOverdueItem(loan, "2026-12-29");
    expect(a?.reminderKey).toBe(b?.reminderKey);
    expect(next?.reminderKey).toBe("req_1:2026-12-29");
    expect(next?.reminderKey).not.toBe(a?.reminderKey);
  });

  it("cleans the tool name it passes on", () => {
    expect(buildOverdueItem({ ...loan, toolNameAtRequest: "Drill\u202e\n" }, "2026-12-28")?.toolName).toBe("Drill");
  });

  it("returns null for an id that cannot be used in a key", () => {
    expect(buildOverdueItem({ ...loan, _id: "has space" }, "2026-12-28")).toBeNull();
    expect(buildOverdueItem({ ...loan, _id: "" }, "2026-12-28")).toBeNull();
    expect(buildOverdueItem({ ...loan, borrowerId: "bad id!" }, "2026-12-28")).toBeNull();
    expect(buildOverdueItem({ ...loan, borrowerId: "" }, "2026-12-28")).toBeNull();
  });
});
