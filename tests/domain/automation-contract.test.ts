import { describe, expect, it } from "vitest";

import {
  AUTOMATION_HTTP_STATUS,
  AUTOMATION_PATHS,
  EVENT_WRITEBACK_OUTCOMES,
  FAILURE_CLASSES,
  RECEIPT_OUTCOMES,
  REMINDER_OUTCOMES,
  WRITE_OPERATIONS,
  automationCodeFor,
  automationStatusFor,
  checkEventWritebackState,
  checkReminderWriteback,
  decideReceipt,
  isSafeEventId,
  isSafeIdempotencyKey,
  isSha256Hex,
  parseEventWriteback,
  parseFailureReport,
  parseOverdueQuery,
  parseReminderWriteback,
  reminderKeyFor,
} from "../../convex/domain/automationContract";
import { ERROR_CODES } from "../../convex/domain/errors";
import {
  automationOperationValidator,
  eventWritebackOutcomeValidator,
  failureClassValidator,
  receiptOutcomeValidator,
  reminderOutcomeValidator,
} from "../../convex/lib/validators";

/*
 * Pure rules of automation contract v1 (REQ-023-AC2/AC3, REQ-033-AC1..AC3).
 */

const INVALID = { ok: false, code: "INVALID_PAYLOAD" };

function memberValues(validator: { members: ReadonlyArray<{ value: unknown }> }): unknown[] {
  return validator.members.map((member) => member.value);
}

describe("validators mirror the domain lists", () => {
  it("operation, outcomes, failure class and receipt outcome", () => {
    expect(memberValues(automationOperationValidator)).toEqual([...WRITE_OPERATIONS]);
    expect(memberValues(reminderOutcomeValidator)).toEqual([...REMINDER_OUTCOMES]);
    expect(memberValues(eventWritebackOutcomeValidator)).toEqual([...EVENT_WRITEBACK_OUTCOMES]);
    expect(memberValues(failureClassValidator)).toEqual([...FAILURE_CLASSES]);
    expect(memberValues(receiptOutcomeValidator)).toEqual([...RECEIPT_OUTCOMES]);
  });
});

describe("paths and HTTP statuses", () => {
  it("has exactly the four inbound routes and the outbound path", () => {
    expect(AUTOMATION_PATHS).toEqual({
      overdueQuery: "/api/automation/v1/overdue/query",
      remindersWriteback: "/api/automation/v1/reminders/writeback",
      eventsWriteback: "/api/automation/v1/events/writeback",
      failures: "/api/automation/v1/failures",
      n8nEvents: "/webhook/lendloop/v1/events",
    });
  });

  it("maps only known error codes to sensible statuses", () => {
    const known = new Set<string>(Object.values(ERROR_CODES));
    for (const [code, status] of Object.entries(AUTOMATION_HTTP_STATUS)) {
      expect(known.has(code), code).toBe(true);
      expect(Number.isInteger(status) && (status as number) >= 400 && (status as number) < 600, code).toBe(true);
    }
    expect(automationStatusFor("IDEMPOTENCY_KEY_REUSED")).toBe(409);
    expect(automationStatusFor("CALLBACK_STATE_CONFLICT")).toBe(409);
    expect(automationStatusFor("INVALID_SIGNATURE")).toBe(401);
    expect(automationStatusFor("STALE_TIMESTAMP")).toBe(401);
    expect(automationStatusFor("INVALID_PAYLOAD")).toBe(400);
    expect(automationStatusFor("AUTOMATION_NOT_CONFIGURED")).toBe(503);
  });

  it("answers a code outside the contract as INTERNAL_ERROR with status 500", () => {
    expect(automationStatusFor("UNAUTHENTICATED")).toBe(500);
    expect(automationCodeFor("UNAUTHENTICATED")).toBe("INTERNAL_ERROR");
    expect(automationCodeFor("INVALID_SIGNATURE")).toBe("INVALID_SIGNATURE");
  });
});

describe("identifiers are validated separately", () => {
  it("event ids: 1 to 128 printable ASCII, no space, colon or dot", () => {
    expect(isSafeEventId("evt_borrow_request_created_abc123")).toBe(true);
    expect(isSafeEventId("a".repeat(128))).toBe(true);
    for (const bad of ["", "a".repeat(129), "a b", "a:b", "a.b", "é", "a\n", 5, null, undefined]) {
      expect(isSafeEventId(bad), String(bad)).toBe(false);
    }
  });

  it("idempotency keys: 1 to 200 printable ASCII without spaces; colon and dot are allowed", () => {
    expect(isSafeIdempotencyKey("borrow_request.created:abc123")).toBe(true);
    expect(isSafeIdempotencyKey("k".repeat(200))).toBe(true);
    for (const bad of ["", "k".repeat(201), "a b", "é", "a\n", 5, null, undefined]) {
      expect(isSafeIdempotencyKey(bad), String(bad)).toBe(false);
    }
  });

  it("sha-256 hex is exactly 64 lower case hex characters", () => {
    expect(isSha256Hex("a".repeat(64))).toBe(true);
    for (const bad of ["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64), 1, null]) {
      expect(isSha256Hex(bad)).toBe(false);
    }
  });
});

describe("POST /overdue/query body", () => {
  const base = { schemaVersion: 1, eventId: "evt_q_1", limit: 50 };

  it("accepts a first page and a later page", () => {
    expect(parseOverdueQuery(base)).toEqual({ ok: true, value: base });
    expect(parseOverdueQuery({ ...base, cursor: "abc_123-X" })).toEqual({
      ok: true,
      value: { ...base, cursor: "abc_123-X" },
    });
  });

  it.each([
    ["an unknown key (an overdue flag)", { ...base, overdue: true }],
    ["a date chosen by n8n", { ...base, reminderDateUtc: "2026-12-28" }],
    ["a missing limit", { schemaVersion: 1, eventId: "evt_q_1" }],
    ["limit 0", { ...base, limit: 0 }],
    ["limit 101", { ...base, limit: 101 }],
    ["a fractional limit", { ...base, limit: 1.5 }],
    ["a text limit", { ...base, limit: "5" }],
    ["a bad cursor", { ...base, cursor: "has space" }],
    ["a null cursor", { ...base, cursor: null }],
    ["an invalid event id", { ...base, eventId: "a:b" }],
    ["a string schema version", { ...base, schemaVersion: "1" }],
    ["an array", [base]],
    ["null", null],
  ])("refuses %s", (_name, body) => {
    expect(parseOverdueQuery(body)).toEqual(INVALID);
  });

  it("reports another integer schema version as unsupported", () => {
    expect(parseOverdueQuery({ ...base, schemaVersion: 2 })).toEqual({ ok: false, code: "UNSUPPORTED_VERSION" });
  });

  it("accepts the largest page and refuses one more", () => {
    expect(parseOverdueQuery({ ...base, limit: 100 }).ok).toBe(true);
    expect(parseOverdueQuery({ ...base, limit: 101 }).ok).toBe(false);
  });
});

describe("POST /reminders/writeback body", () => {
  const sent = {
    schemaVersion: 1,
    eventId: "rem_1",
    idempotencyKey: "reminder:req1:2026-12-28",
    requestId: "req1",
    reminderDateUtc: "2026-12-28",
    outcome: "sent",
    providerRef: "msg-0001",
  };

  it("accepts sent, failed and skipped with their allowed fields", () => {
    expect(parseReminderWriteback(sent)).toEqual({ ok: true, value: sent });
    const failed = { ...sent, outcome: "failed", errorCode: "PROVIDER_TIMEOUT" } as Record<string, unknown>;
    delete failed.providerRef;
    expect(parseReminderWriteback(failed)).toEqual({ ok: true, value: failed });
    const skipped = { ...sent, outcome: "skipped" } as Record<string, unknown>;
    delete skipped.providerRef;
    expect(parseReminderWriteback(skipped)).toEqual({ ok: true, value: skipped });
  });

  it.each([
    ["an unknown key", { ...sent, email: "x" }],
    ["a forged overdue flag", { ...sent, overdue: true }],
    ["a forged reminder key", { ...sent, reminderKey: "k" }],
    ["a missing request id", { ...sent, requestId: undefined }],
    ["an impossible date", { ...sent, reminderDateUtc: "2026-02-30" }],
    ["a date with a time", { ...sent, reminderDateUtc: "2026-12-28T09:00:00Z" }],
    ["an outcome outside the allowlist", { ...sent, outcome: "delivered" }],
    ["sent with an error code", { ...sent, errorCode: "X" }],
    ["failed without an error code", { ...sent, outcome: "failed", providerRef: undefined }],
    ["skipped with a provider ref", { ...sent, outcome: "skipped" }],
    ["a lower case error code", { ...sent, outcome: "failed", providerRef: undefined, errorCode: "timeout" }],
    ["a 65 character error code", { ...sent, outcome: "failed", providerRef: undefined, errorCode: "E".repeat(65) }],
    ["a provider ref with a space", { ...sent, providerRef: "a b" }],
    ["a provider ref over 128 characters", { ...sent, providerRef: "p".repeat(129) }],
    ["a bad idempotency key", { ...sent, idempotencyKey: "a b" }],
    ["a bad event id", { ...sent, eventId: "a.b" }],
  ])("refuses %s", (_name, body) => {
    expect(parseReminderWriteback(body)).toEqual(INVALID);
  });

  it("accepts provider ref and error code at their maximum length", () => {
    expect(parseReminderWriteback({ ...sent, providerRef: "p".repeat(128) }).ok).toBe(true);
    const failed = { ...sent, outcome: "failed", errorCode: `E${"X".repeat(63)}`, providerRef: undefined };
    delete (failed as Record<string, unknown>).providerRef;
    expect(parseReminderWriteback(failed).ok).toBe(true);
  });

  it("returns a clean copy with no undefined members", () => {
    const result = parseReminderWriteback(sent);
    expect(result.ok && (Object.values(result.value) as unknown[]).includes(undefined)).toBe(false);
  });
});

describe("POST /events/writeback body", () => {
  const sent = {
    schemaVersion: 1,
    eventId: "evt_borrow_request_created_abc",
    idempotencyKey: "writeback:evt_borrow_request_created_abc:1",
    outcome: "sent",
    providerRef: "ref-1",
  };

  it("accepts sent, failed and exhausted", () => {
    expect(parseEventWriteback(sent)).toEqual({ ok: true, value: sent });
    for (const outcome of ["failed", "exhausted"]) {
      const body = { schemaVersion: 1, eventId: sent.eventId, idempotencyKey: sent.idempotencyKey, outcome, errorCode: "HTTP_503" };
      expect(parseEventWriteback(body)).toEqual({ ok: true, value: body });
    }
  });

  it.each([
    ["an unknown outcome", { ...sent, outcome: "pending" }],
    ["sent with an error code", { ...sent, errorCode: "X" }],
    ["failed without an error code", { ...sent, outcome: "failed", providerRef: undefined }],
    ["exhausted with a provider ref", { ...sent, outcome: "exhausted", errorCode: "X" }],
    ["a recipient address", { ...sent, recipient: "x" }],
    ["a status field", { ...sent, status: "sent" }],
  ])("refuses %s", (_name, body) => {
    expect(parseEventWriteback(body)).toEqual(INVALID);
  });
});

describe("POST /failures body", () => {
  const report = {
    schemaVersion: 1,
    eventId: "evt_1",
    idempotencyKey: "failure:evt_1:1",
    failureClass: "transient",
    errorCode: "WORKFLOW_ERROR",
    workflowId: "wf_01",
    executionId: "12345",
    correlationId: "corr-1",
  };

  it("accepts a full report and a minimal one", () => {
    expect(parseFailureReport(report)).toEqual({ ok: true, value: report });
    const minimal = { schemaVersion: 1, eventId: "evt_1", idempotencyKey: "k1", failureClass: "unknown", errorCode: "E" };
    expect(parseFailureReport(minimal)).toEqual({ ok: true, value: minimal });
  });

  it.each([
    ["a raw payload", { ...report, payload: {} }],
    ["an error message", { ...report, message: "boom" }],
    ["a class outside the allowlist", { ...report, failureClass: "fatal" }],
    ["a missing error code", { ...report, errorCode: undefined }],
    ["a workflow id with a space", { ...report, workflowId: "a b" }],
    ["an execution id over 128 characters", { ...report, executionId: "1".repeat(129) }],
    ["a correlation id with punctuation", { ...report, correlationId: "a.b" }],
  ])("refuses %s", (_name, body) => {
    expect(parseFailureReport(body)).toEqual(INVALID);
  });
});

describe("decideReceipt", () => {
  const hash = "a".repeat(64);

  it("is first with no receipt, replay with the same body and reused with another", () => {
    expect(decideReceipt(null, hash)).toBe("first");
    expect(decideReceipt({ canonicalPayloadHash: hash }, hash)).toBe("replay");
    expect(decideReceipt({ canonicalPayloadHash: "b".repeat(64) }, hash)).toBe("reused");
  });
});

describe("checkEventWritebackState", () => {
  it.each([
    ["pending", "sent", true],
    ["pending", "failed", true],
    ["pending", "exhausted", true],
    ["delivering", "sent", true],
    ["delivering", "failed", true],
    ["sent", "sent", true],
    ["exhausted", "exhausted", true],
    ["sent", "failed", false],
    ["sent", "exhausted", false],
    ["exhausted", "sent", false],
    ["exhausted", "failed", false],
  ] as const)("row %s, command %s: ok is %s", (status, outcome, accepted) => {
    const result = checkEventWritebackState(status, outcome);
    expect(result.ok).toBe(accepted);
    if (!result.ok) expect(result.code).toBe("CALLBACK_STATE_CONFLICT");
  });
});

describe("checkReminderWriteback", () => {
  const base = { requestStatus: "approved", endDate: "2026-12-27", reminderDateUtc: "2026-12-28", today: "2026-12-28" };

  it("accepts a reminder for an approved loan whose end date is before the reminder date", () => {
    expect(checkReminderWriteback(base)).toEqual({ ok: true, value: true });
  });

  it("accepts it for a loan returned since, and for an earlier day", () => {
    const returnedAt = Date.parse("2026-12-28T08:00:00.000Z");
    expect(checkReminderWriteback({ ...base, requestStatus: "returned", returnedAt }).ok).toBe(true);
    expect(checkReminderWriteback({ ...base, today: "2026-12-30" }).ok).toBe(true);
  });

  it("refuses the end date itself: a loan is not overdue on its last day", () => {
    expect(checkReminderWriteback({ ...base, endDate: "2026-12-28" })).toEqual({
      ok: false,
      code: "CALLBACK_STATE_CONFLICT",
    });
  });

  it.each(["pending", "declined"])("refuses a %s request", (requestStatus) => {
    expect(checkReminderWriteback({ ...base, requestStatus })).toEqual({ ok: false, code: "CALLBACK_STATE_CONFLICT" });
  });

  it("refuses a reminder dated after the server's today", () => {
    expect(checkReminderWriteback({ ...base, reminderDateUtc: "2026-12-29" })).toEqual(INVALID);
  });

  it("derives one reminder key per request and day", () => {
    expect(reminderKeyFor("req1", "2026-12-28")).toBe("req1:2026-12-28");
    expect(reminderKeyFor("req1", "2026-12-29")).not.toBe(reminderKeyFor("req1", "2026-12-28"));
    expect(reminderKeyFor("req2", "2026-12-28")).not.toBe(reminderKeyFor("req1", "2026-12-28"));
  });
});
