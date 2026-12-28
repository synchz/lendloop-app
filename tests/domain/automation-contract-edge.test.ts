import { describe, expect, it } from "vitest";

import {
  AUTOMATION_HTTP_STATUS,
  AUTOMATION_PATHS,
  checkEventWritebackState,
  checkReminderWriteback,
  decideReceipt,
  automationCodeFor,
  automationStatusFor,
  isSafeEventId,
  isSafeIdempotencyKey,
  isSha256Hex,
  parseEventWriteback,
  parseFailureReport,
  parseOverdueQuery,
  parseReminderWriteback,
  reminderKeyFor,
} from "../../convex/domain/automationContract";

/*
 * Automation contract v1, pure rules: strict parsers, receipts and callback state
 * (REQ-023-AC1..AC3, REQ-024-AC1/AC2, REQ-033-AC1..AC4). Fixed inputs only.
 */

const INVALID = { ok: false, code: "INVALID_PAYLOAD" };
const UNSUPPORTED = { ok: false, code: "UNSUPPORTED_VERSION" };
const CONFLICT = { ok: false, code: "CALLBACK_STATE_CONFLICT" };

const failure = { schemaVersion: 1, eventId: "evt_1", idempotencyKey: "k1", failureClass: "transient", errorCode: "TIMEOUT" };
const reminder = {
  schemaVersion: 1,
  eventId: "rem_1",
  idempotencyKey: "k1",
  requestId: "req1",
  reminderDateUtc: "2026-12-28",
  outcome: "sent",
  providerRef: "msg-1",
};
const writeback = { schemaVersion: 1, eventId: "evt_1", idempotencyKey: "k1", outcome: "sent", providerRef: "ref-1" };
const query = { schemaVersion: 1, eventId: "q1", limit: 50 };

describe("schemaVersion", () => {
  const parsers = [
    ["failures", parseFailureReport, failure],
    ["reminders", parseReminderWriteback, reminder],
    ["events", parseEventWriteback, writeback],
    ["overdue query", parseOverdueQuery, query],
  ] as const;

  it.each(parsers)("%s: version 1 is accepted", (_name, parse, value) => {
    expect(parse(value).ok).toBe(true);
  });

  it.each(parsers)("%s: another safe integer is UNSUPPORTED_VERSION", (_name, parse, value) => {
    for (const schemaVersion of [0, 2, -1, 99, Number.MAX_SAFE_INTEGER]) {
      expect(parse({ ...value, schemaVersion }), String(schemaVersion)).toEqual(UNSUPPORTED);
    }
  });

  it.each(parsers)("%s: anything that is not a safe integer is INVALID_PAYLOAD", (_name, parse, value) => {
    for (const schemaVersion of ["1", 1.5, 2 ** 53, Number.NaN, null, true, [1], { v: 1 }, undefined]) {
      expect(parse({ ...value, schemaVersion }), String(schemaVersion)).toEqual(INVALID);
    }
  });
});

describe("shape: allowlist, no unlisted key", () => {
  const parsers = [
    ["failures", parseFailureReport, failure],
    ["reminders", parseReminderWriteback, reminder],
    ["events", parseEventWriteback, writeback],
    ["overdue query", parseOverdueQuery, query],
  ] as const;

  it.each(parsers)("%s: refuses non-objects", (_name, parse) => {
    for (const value of [null, undefined, [], "x", 1, true]) expect(parse(value)).toEqual(INVALID);
  });

  it.each(parsers)("%s: refuses forged privileged keys instead of dropping them", (_name, parse, value) => {
    for (const key of ["ownerId", "borrowerId", "role", "isAdmin", "trusted", "available", "overdue", "email", "payload", "constructor", "prototype"]) {
      expect(parse({ ...value, [key]: true }), key).toEqual(INVALID);
    }
  });

  it.each(parsers)("%s: refuses an own __proto__ key as received from JSON", (_name, parse, value) => {
    const forged = JSON.parse(`{"__proto__":{"role":"admin"},${JSON.stringify(value).slice(1)}`);
    expect(parse(forged)).toEqual(INVALID);
  });

  it.each(parsers)("%s: refuses a missing required key, one at a time", (_name, parse, value) => {
    // providerRef is optional for a "sent" reminder or event, so it is not a required key here.
    for (const key of Object.keys(value).filter((name) => name !== "providerRef")) {
      const copy: Record<string, unknown> = { ...value };
      delete copy[key];
      expect(parse(copy), key).toEqual(INVALID);
    }
  });

  it("returns a clean copy without undefined members", () => {
    const parsed = parseFailureReport(failure);
    expect(parsed.ok && Object.keys(parsed.value).sort()).toEqual(["errorCode", "eventId", "failureClass", "idempotencyKey", "schemaVersion"]);
    const withUndefined = parseFailureReport({ ...failure, workflowId: undefined });
    expect(withUndefined).toEqual(INVALID);
  });
});

describe("identifier boundaries", () => {
  it("event id: 1 to 128 printable characters without space, colon or dot", () => {
    expect(isSafeEventId("e")).toBe(true);
    expect(isSafeEventId("e".repeat(128))).toBe(true);
    for (const value of ["", "e".repeat(129), "a:b", "a.b", "a b", "a\tb", "é", "a\u007f", 5, null, undefined]) {
      expect(isSafeEventId(value), String(value)).toBe(false);
    }
  });

  it("idempotency key: 1 to 200 printable characters, colon and dot allowed, no space", () => {
    expect(isSafeIdempotencyKey("k")).toBe(true);
    expect(isSafeIdempotencyKey("k".repeat(200))).toBe(true);
    expect(isSafeIdempotencyKey("a:b.c/d=e")).toBe(true);
    for (const value of ["", "k".repeat(201), "a b", "a\nb", "é", "a\u007f", 5, null, undefined]) {
      expect(isSafeIdempotencyKey(value), String(value)).toBe(false);
    }
  });

  it("the two are validated separately inside one command", () => {
    expect(parseFailureReport({ ...failure, eventId: "a:b" })).toEqual(INVALID);
    expect(parseFailureReport({ ...failure, idempotencyKey: "a:b" }).ok).toBe(true);
    expect(parseFailureReport({ ...failure, eventId: "e".repeat(129) })).toEqual(INVALID);
    expect(parseFailureReport({ ...failure, idempotencyKey: "k".repeat(200) }).ok).toBe(true);
    expect(parseFailureReport({ ...failure, idempotencyKey: "k".repeat(201) })).toEqual(INVALID);
  });

  it("a SHA-256 hash is exactly 64 lower case hex characters", () => {
    expect(isSha256Hex("a".repeat(64))).toBe(true);
    expect(isSha256Hex("0123456789abcdef".repeat(4))).toBe(true);
    for (const value of ["", "a".repeat(63), "a".repeat(65), "A".repeat(64), `${"a".repeat(63)}g`, ` ${"a".repeat(63)}`, 1, null]) {
      expect(isSha256Hex(value), String(value)).toBe(false);
    }
  });

  it("error code: upper case, digits and underscore, 1 to 64, starting with a letter", () => {
    for (const errorCode of ["E", "E".repeat(64), "HTTP_503", "A1_B2"]) {
      expect(parseFailureReport({ ...failure, errorCode }).ok, errorCode).toBe(true);
    }
    for (const errorCode of ["", "E".repeat(65), "timeout", "1ABC", "_ABC", "A-B", "A B", "É", 5, null]) {
      expect(parseFailureReport({ ...failure, errorCode }), String(errorCode)).toEqual(INVALID);
    }
  });

  it.each(["workflowId", "executionId", "correlationId"])("%s: letters, digits, underscore and hyphen, 1 to 128", (key) => {
    for (const value of ["a", "A-b_9", "x".repeat(128)]) expect(parseFailureReport({ ...failure, [key]: value }).ok).toBe(true);
    for (const value of ["", "x".repeat(129), "a b", "a.b", "a:b", "é", 5, null]) {
      expect(parseFailureReport({ ...failure, [key]: value }), String(value)).toEqual(INVALID);
    }
  });
});

describe("overdue query limits", () => {
  it.each([1, 50, 100])("accepts a limit of %i", (limit) => {
    expect(parseOverdueQuery({ ...query, limit }).ok).toBe(true);
  });

  it.each([0, 101, -1, 1.5, 2 ** 53, Number.NaN, "5", null, undefined, true])("refuses a limit of %s", (limit) => {
    expect(parseOverdueQuery({ ...query, limit })).toEqual(INVALID);
  });

  it("accepts a cursor made of token characters and refuses anything else", () => {
    expect(parseOverdueQuery({ ...query, cursor: "abc-1_Z" }).ok).toBe(true);
    for (const cursor of ["", "a b", "a.b", "x".repeat(129), 5, null]) {
      expect(parseOverdueQuery({ ...query, cursor }), String(cursor)).toEqual(INVALID);
    }
  });
});

describe("reminder write-back outcome rules", () => {
  it.each([
    ["sent with a provider reference", { outcome: "sent", providerRef: "m" }, true],
    ["sent without a provider reference", { outcome: "sent", providerRef: undefined }, true],
    ["sent with an error code", { outcome: "sent", errorCode: "E" }, false],
    ["failed with an error code", { outcome: "failed", errorCode: "E", providerRef: undefined }, true],
    ["failed with an error code and a reference", { outcome: "failed", errorCode: "E" }, true],
    ["failed without an error code", { outcome: "failed", providerRef: undefined }, false],
    ["skipped with nothing", { outcome: "skipped", providerRef: undefined }, true],
    ["skipped with a reference", { outcome: "skipped", providerRef: "m" }, false],
    ["an outcome outside the list", { outcome: "bounced", providerRef: undefined }, false],
    ["an upper case outcome", { outcome: "SENT" }, false],
  ])("%s", (_name, change, accepted) => {
    const value: Record<string, unknown> = { ...reminder, ...change };
    for (const key of Object.keys(value)) if (value[key] === undefined) delete value[key];
    expect(parseReminderWriteback(value).ok).toBe(accepted);
  });

  it("checks the reference length at 128 and 129", () => {
    expect(parseReminderWriteback({ ...reminder, providerRef: "r".repeat(128) }).ok).toBe(true);
    expect(parseReminderWriteback({ ...reminder, providerRef: "r".repeat(129) })).toEqual(INVALID);
    expect(parseReminderWriteback({ ...reminder, providerRef: "has space" })).toEqual(INVALID);
  });

  it.each(["2026-02-30", "2026-13-01", "2026-12-32", "2026-1-1", "2026-12-28T00:00:00Z", "", "20261228", 20261228, null])(
    "refuses a reminder date of %s",
    (reminderDateUtc) => {
      expect(parseReminderWriteback({ ...reminder, reminderDateUtc })).toEqual(INVALID);
    },
  );

  it("accepts a leap day and refuses a missing one", () => {
    expect(parseReminderWriteback({ ...reminder, reminderDateUtc: "2028-02-29" }).ok).toBe(true);
    expect(parseReminderWriteback({ ...reminder, reminderDateUtc: "2027-02-29" })).toEqual(INVALID);
  });
});

describe("event write-back outcome rules", () => {
  it.each([
    ["sent", { outcome: "sent", providerRef: "r" }, true],
    ["sent with an error code", { outcome: "sent", errorCode: "E" }, false],
    ["failed with an error code", { outcome: "failed", errorCode: "E", providerRef: undefined }, true],
    ["failed with a reference", { outcome: "failed", errorCode: "E", providerRef: "r" }, false],
    ["failed with no error code", { outcome: "failed", providerRef: undefined }, false],
    ["exhausted with an error code", { outcome: "exhausted", errorCode: "E", providerRef: undefined }, true],
    ["exhausted with no error code", { outcome: "exhausted", providerRef: undefined }, false],
    ["pending, which n8n may not set", { outcome: "pending" }, false],
    ["delivering, which n8n may not set", { outcome: "delivering" }, false],
  ])("%s", (_name, change, accepted) => {
    const value: Record<string, unknown> = { ...writeback, ...change };
    for (const key of Object.keys(value)) if (value[key] === undefined) delete value[key];
    expect(parseEventWriteback(value).ok).toBe(accepted);
  });
});

describe("decideReceipt", () => {
  const hash = "a".repeat(64);

  it("is first when there is no receipt", () => {
    expect(decideReceipt(null, hash)).toBe("first");
  });

  it("is replay for the same hash and reused for any other", () => {
    expect(decideReceipt({ canonicalPayloadHash: hash }, hash)).toBe("replay");
    expect(decideReceipt({ canonicalPayloadHash: hash }, "b".repeat(64))).toBe("reused");
    expect(decideReceipt({ canonicalPayloadHash: hash }, hash.toUpperCase())).toBe("reused");
    expect(decideReceipt({ canonicalPayloadHash: hash }, "")).toBe("reused");
  });
});

describe("checkEventWritebackState: a terminal state does not regress", () => {
  const statuses = ["pending", "delivering", "sent", "exhausted"] as const;
  const outcomes = ["sent", "failed", "exhausted"] as const;

  it.each(statuses.flatMap((status) => outcomes.map((outcome) => [status, outcome] as const)))("row %s, outcome %s", (status, outcome) => {
    const terminal = status === "sent" || status === "exhausted";
    const expected = terminal && status !== outcome ? CONFLICT : { ok: true, value: true };
    expect(checkEventWritebackState(status, outcome)).toEqual(expected);
  });
});

describe("checkReminderWriteback: overdue status is derived, never supplied", () => {
  const loan = { requestStatus: "approved", endDate: "2026-12-27", reminderDateUtc: "2026-12-28", today: "2026-12-28" };

  it("accepts an approved or returned loan that ended before the reminder date", () => {
    expect(checkReminderWriteback(loan)).toEqual({ ok: true, value: true });
    expect(
      checkReminderWriteback({ ...loan, requestStatus: "returned", returnedAt: Date.parse("2026-12-28T08:00:00.000Z") }),
    ).toEqual({ ok: true, value: true });
  });

  it("refuses a loan that ends on the reminder date, and accepts it one day later", () => {
    expect(checkReminderWriteback({ ...loan, endDate: "2026-12-28" })).toEqual(CONFLICT);
    expect(checkReminderWriteback({ ...loan, endDate: "2026-12-28", reminderDateUtc: "2026-12-29", today: "2026-12-29" })).toEqual({
      ok: true,
      value: true,
    });
  });

  it.each(["pending", "declined", "cancelled", ""])("refuses a request that is %j", (requestStatus) => {
    expect(checkReminderWriteback({ ...loan, requestStatus })).toEqual(CONFLICT);
  });

  it("refuses a date after the server's today as a malformed command, not a conflict", () => {
    expect(checkReminderWriteback({ ...loan, today: "2026-12-27" })).toEqual(INVALID);
    expect(checkReminderWriteback({ ...loan, today: "2026-12-31", reminderDateUtc: "2026-12-31" })).toEqual({ ok: true, value: true });
  });

  it("accepts an earlier day than today as long as the loan was already overdue then", () => {
    expect(checkReminderWriteback({ ...loan, reminderDateUtc: "2026-12-28", today: "2026-12-30" })).toEqual({ ok: true, value: true });
    expect(checkReminderWriteback({ ...loan, reminderDateUtc: "2026-12-27", today: "2026-12-30" })).toEqual(CONFLICT);
  });

  it("works across a year end", () => {
    expect(checkReminderWriteback({ requestStatus: "approved", endDate: "2026-12-31", reminderDateUtc: "2027-01-01", today: "2027-01-01" })).toEqual({
      ok: true,
      value: true,
    });
  });

  it("builds one key per loan and day", () => {
    expect(reminderKeyFor("req1", "2026-12-28")).toBe("req1:2026-12-28");
    expect(reminderKeyFor("req1", "2026-12-28")).not.toBe(reminderKeyFor("req1", "2026-12-29"));
    expect(reminderKeyFor("req1", "2026-12-28")).not.toBe(reminderKeyFor("req2", "2026-12-28"));
  });
});

describe("response codes and statuses", () => {
  it("lists the four inbound paths under /api/automation/v1 and the one outbound webhook path", () => {
    expect(Object.values(AUTOMATION_PATHS).sort()).toEqual([
      "/api/automation/v1/events/writeback",
      "/api/automation/v1/failures",
      "/api/automation/v1/overdue/query",
      "/api/automation/v1/reminders/writeback",
      "/webhook/lendloop/v1/events",
    ]);
  });

  it("gives every listed code its status and no status outside 4xx and 5xx", () => {
    for (const [code, status] of Object.entries(AUTOMATION_HTTP_STATUS)) {
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(600);
      expect(automationStatusFor(code as never)).toBe(status);
      expect(automationCodeFor(code as never)).toBe(code);
    }
    expect(automationStatusFor("IDEMPOTENCY_KEY_REUSED")).toBe(409);
    expect(automationStatusFor("CALLBACK_STATE_CONFLICT")).toBe(409);
  });

  it("answers a code outside the contract as INTERNAL_ERROR, so no internal code leaks", () => {
    for (const code of ["VALIDATION_ERROR", "NOT_A_CODE", "UNAUTHENTICATED", ""]) {
      expect(automationStatusFor(code as never), code).toBe(500);
      expect(automationCodeFor(code as never), code).toBe("INTERNAL_ERROR");
    }
  });
});
