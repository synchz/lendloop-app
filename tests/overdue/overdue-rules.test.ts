import { describe, expect, it } from "vitest";

import { reminderKeyFor } from "../../convex/domain/automationContract";
import {
  OVERDUE,
  buildOverdueItem,
  decodeOverdueCursor,
  encodeOverdueCursor,
  isOverdueLoan,
  isValidPageLimit,
  reminderDateFor,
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
