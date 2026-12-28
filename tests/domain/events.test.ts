import { describe, expect, it } from "vitest";

import { BORROW_STATUSES, TOOL_CATEGORIES } from "../../convex/domain/catalog";
import {
  EVENT_SCHEMA_VERSION,
  OUTBOX_EVENT_TYPES,
  RECIPIENT_ROLES,
  buildEventPayload,
  dedupeKeyFor,
  eventIdFor,
  isOutboxEventType,
  recipientFor,
  recipientRoleFor,
  requestStatusFor,
  validateEventPayload,
  type OutboxEventType,
} from "../../convex/domain/events";

/*
 * Event contract rules (REQ-030-AC1, foundation only): event types, recipient
 * mapping, stable keys and the strict payload. Pure functions, fixed inputs.
 */

const NOW = Date.parse("2026-12-28T09:00:00.000Z");
const OWNER = "user_owner_1";
const BORROWER = "user_borrower_1";
const REQUEST_ID = "request_1";

const STATUS_FOR: Record<OutboxEventType, (typeof BORROW_STATUSES)[number]> = {
  "borrow_request.created": "pending",
  "borrow_request.approved": "approved",
  "borrow_request.declined": "declined",
  "borrow_request.returned": "returned",
};

const RECIPIENT_FOR: Record<OutboxEventType, { userId: string; role: "lender" | "borrower" }> = {
  "borrow_request.created": { userId: OWNER, role: "lender" },
  "borrow_request.approved": { userId: BORROWER, role: "borrower" },
  "borrow_request.declined": { userId: BORROWER, role: "borrower" },
  "borrow_request.returned": { userId: OWNER, role: "lender" },
};

function input(eventType: OutboxEventType = "borrow_request.created") {
  return {
    eventType,
    occurredAt: NOW,
    request: {
      id: REQUEST_ID,
      toolName: "Step ladder",
      category: "home" as const,
      startDate: "2026-12-30",
      endDate: "2027-01-02",
      status: STATUS_FOR[eventType],
    },
    parties: { ownerId: OWNER, borrowerId: BORROWER },
  };
}

function built(eventType: OutboxEventType = "borrow_request.created") {
  const result = buildEventPayload(input(eventType));
  if (!result.ok) throw new Error(`expected a payload, got ${result.code}`);
  return result.value;
}

describe("event types", () => {
  it("are exactly the four borrow request transitions", () => {
    expect([...OUTBOX_EVENT_TYPES]).toEqual([
      "borrow_request.created",
      "borrow_request.approved",
      "borrow_request.declined",
      "borrow_request.returned",
    ]);
  });

  it("has no listing removal event", () => {
    expect(OUTBOX_EVENT_TYPES.some((type) => /tool|listing|removed/.test(type))).toBe(false);
  });

  it("recognises only listed types", () => {
    for (const type of OUTBOX_EVENT_TYPES) expect(isOutboxEventType(type)).toBe(true);
    for (const bad of ["borrow_request.cancelled", "tool.removed", "", "BORROW_REQUEST.CREATED", null, undefined, 1, {}]) {
      expect(isOutboxEventType(bad)).toBe(false);
    }
  });

  it("uses schema version 1 and two recipient roles", () => {
    expect(EVENT_SCHEMA_VERSION).toBe(1);
    expect([...RECIPIENT_ROLES]).toEqual(["lender", "borrower"]);
  });
});

describe("recipient mapping", () => {
  it.each([
    ["borrow_request.created", "lender"],
    ["borrow_request.approved", "borrower"],
    ["borrow_request.declined", "borrower"],
    ["borrow_request.returned", "lender"],
  ] as const)("%s notifies the %s", (eventType, role) => {
    expect(recipientRoleFor(eventType)).toBe(role);
  });

  it("maps the lender to the tool owner and the borrower to the requester", () => {
    const parties = { ownerId: OWNER, borrowerId: BORROWER };
    expect(recipientFor("borrow_request.created", parties)).toEqual({
      ok: true,
      value: { userId: OWNER, role: "lender" },
    });
    expect(recipientFor("borrow_request.approved", parties)).toEqual({
      ok: true,
      value: { userId: BORROWER, role: "borrower" },
    });
    expect(recipientFor("borrow_request.declined", parties)).toEqual({
      ok: true,
      value: { userId: BORROWER, role: "borrower" },
    });
    expect(recipientFor("borrow_request.returned", parties)).toEqual({
      ok: true,
      value: { userId: OWNER, role: "lender" },
    });
  });

  it("returns only a user reference and a role, never contact data", () => {
    const result = recipientFor("borrow_request.created", {
      ownerId: OWNER,
      borrowerId: BORROWER,
      email: "someone@example.test",
    } as never);
    expect(result.ok && Object.keys(result.value).sort()).toEqual(["role", "userId"]);
  });

  it("refuses a missing recipient or an unknown event type", () => {
    expect(recipientFor("borrow_request.created", { ownerId: "", borrowerId: BORROWER })).toEqual({
      ok: false,
      code: "VALIDATION_ERROR",
    });
    expect(recipientFor("borrow_request.approved", { ownerId: OWNER, borrowerId: "" })).toEqual({
      ok: false,
      code: "VALIDATION_ERROR",
    });
    expect(recipientFor("borrow_request.removed" as never, { ownerId: OWNER, borrowerId: BORROWER })).toEqual({
      ok: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("expects the request status that each event reports", () => {
    for (const type of OUTBOX_EVENT_TYPES) expect(requestStatusFor(type)).toBe(STATUS_FOR[type]);
  });
});

describe("stable keys", () => {
  it("derives the dedupe key from event type and request id", () => {
    expect(dedupeKeyFor("borrow_request.created", REQUEST_ID)).toEqual({
      ok: true,
      value: "borrow_request.created:request_1",
    });
    expect(dedupeKeyFor("borrow_request.returned", "abc123")).toEqual({
      ok: true,
      value: "borrow_request.returned:abc123",
    });
  });

  it("is deterministic and differs per event type and per request", () => {
    const keys = new Set<string>();
    for (const type of OUTBOX_EVENT_TYPES) {
      for (const id of ["r1", "r2"]) {
        const first = dedupeKeyFor(type, id);
        const second = dedupeKeyFor(type, id);
        expect(first).toEqual(second);
        if (first.ok) keys.add(first.value);
      }
    }
    expect(keys.size).toBe(OUTBOX_EVENT_TYPES.length * 2);
  });

  it("derives a stable opaque event id from the same inputs", () => {
    expect(eventIdFor("borrow_request.created", REQUEST_ID)).toEqual({
      ok: true,
      value: "evt_borrow_request_created_request_1",
    });
    const ids = new Set<string>();
    for (const type of OUTBOX_EVENT_TYPES) {
      const id = eventIdFor(type, REQUEST_ID);
      expect(id).toEqual(eventIdFor(type, REQUEST_ID));
      if (id.ok) ids.add(id.value);
    }
    expect(ids.size).toBe(OUTBOX_EVENT_TYPES.length);
  });

  it.each([
    ["empty", ""],
    ["contains the separator", "a:b"],
    ["contains a space", "a b"],
    ["contains a newline", "a\nb"],
    ["too long", "x".repeat(129)],
    ["not a string", 42 as never],
    ["not ASCII", "reqé"],
  ])("refuses a request id that is %s", (_name, id) => {
    expect(dedupeKeyFor("borrow_request.created", id)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
    expect(eventIdFor("borrow_request.created", id)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it("refuses an unknown event type", () => {
    expect(dedupeKeyFor("borrow_request.cancelled" as never, REQUEST_ID)).toEqual({
      ok: false,
      code: "VALIDATION_ERROR",
    });
    expect(eventIdFor("tool.removed" as never, REQUEST_ID)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });
});

describe("payload builder", () => {
  it("builds the allowlisted payload for each event type", () => {
    for (const type of OUTBOX_EVENT_TYPES) {
      const payload = built(type);
      expect(payload).toEqual({
        schemaVersion: 1,
        eventId: `evt_${type.replace(/[.]/g, "_")}_${REQUEST_ID}`,
        eventType: type,
        occurredAt: NOW,
        request: {
          id: REQUEST_ID,
          toolName: "Step ladder",
          category: "home",
          startDate: "2026-12-30",
          endDate: "2027-01-02",
          status: STATUS_FOR[type],
        },
        recipient: RECIPIENT_FOR[type],
        idempotencyKey: `${type}:${REQUEST_ID}`,
      });
    }
  });

  it("has exactly the allowed keys at every level", () => {
    const payload = built();
    expect(Object.keys(payload).sort()).toEqual([
      "eventId",
      "eventType",
      "idempotencyKey",
      "occurredAt",
      "recipient",
      "request",
      "schemaVersion",
    ]);
    expect(Object.keys(payload.request).sort()).toEqual([
      "category",
      "endDate",
      "id",
      "startDate",
      "status",
      "toolName",
    ]);
    expect(Object.keys(payload.recipient).sort()).toEqual(["role", "userId"]);
  });

  it("does not carry owner, borrower or contact fields from the input", () => {
    const json = JSON.stringify(built());
    expect(json).not.toMatch(/ownerId|borrowerId|email|phone|address|contact|name":"user/i);
    expect(json).not.toContain(BORROWER);
    expect(json).toContain(OWNER); // created notifies the lender, as a reference only
  });

  it("is deterministic for the same input", () => {
    expect(built("borrow_request.approved")).toEqual(built("borrow_request.approved"));
  });

  it("does not keep a reference to the input objects", () => {
    const source = input();
    const result = buildEventPayload(source);
    source.request.toolName = "Changed";
    expect(result.ok && result.value.request.toolName).toBe("Step ladder");
  });

  it("accepts a same-day range and the largest allowed tool name", () => {
    const base = input();
    expect(buildEventPayload({ ...base, request: { ...base.request, endDate: base.request.startDate } }).ok).toBe(true);
    expect(buildEventPayload({ ...base, request: { ...base.request, toolName: "x".repeat(80) } }).ok).toBe(true);
  });

  it.each([
    ["a fractional timestamp", { occurredAt: NOW + 0.5 }],
    ["a negative timestamp", { occurredAt: -1 }],
    ["a NaN timestamp", { occurredAt: Number.NaN }],
    ["an infinite timestamp", { occurredAt: Number.POSITIVE_INFINITY }],
    ["a string timestamp", { occurredAt: String(NOW) as never }],
    ["an unknown event type", { eventType: "borrow_request.cancelled" as never }],
  ])("refuses %s", (_name, patch) => {
    expect(buildEventPayload({ ...input(), ...patch })).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it.each([
    ["an unknown category", { category: "toys" as never }],
    ["an impossible date", { startDate: "2026-02-30" }],
    ["a non-ISO date", { startDate: "12/30/2026" }],
    ["an end before the start", { startDate: "2027-01-02", endDate: "2026-12-30" }],
    ["an empty tool name", { toolName: "" }],
    ["an over-long tool name", { toolName: "x".repeat(81) }],
    ["a status that does not match the event", { status: "approved" as const }],
    ["an unknown status", { status: "cancelled" as never }],
    ["a missing request id", { id: "" }],
  ])("refuses a request with %s", (_name, patch) => {
    const base = input();
    expect(buildEventPayload({ ...base, request: { ...base.request, ...patch } })).toEqual({
      ok: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("refuses missing parties", () => {
    expect(buildEventPayload({ ...input(), parties: { ownerId: "", borrowerId: BORROWER } }).ok).toBe(false);
    expect(buildEventPayload({ ...input("borrow_request.approved"), parties: { ownerId: OWNER, borrowerId: "" } }).ok).toBe(false);
  });
});

describe("payload validator is strict", () => {
  function clone(): Record<string, unknown> {
    return JSON.parse(JSON.stringify(built())) as Record<string, unknown>;
  }

  it("accepts a built payload and returns an equal copy", () => {
    const payload = built("borrow_request.declined");
    const result = validateEventPayload(JSON.parse(JSON.stringify(payload)));
    expect(result).toEqual({ ok: true, value: payload });
  });

  it.each([
    ["email", "someone@example.test"],
    ["ownerId", OWNER],
    ["borrowerId", BORROWER],
    ["phone", "000"],
    ["extra", { nested: true }],
  ])("rejects an extra top-level key: %s", (key, value) => {
    expect(validateEventPayload({ ...clone(), [key]: value })).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it("rejects extra keys inside request and recipient", () => {
    for (const key of ["email", "ownerId", "borrowerId", "description", "condition"]) {
      const a = clone();
      (a.request as Record<string, unknown>)[key] = "x";
      expect(validateEventPayload(a)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
      const b = clone();
      (b.recipient as Record<string, unknown>)[key] = "x";
      expect(validateEventPayload(b)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
    }
  });

  it("rejects an own __proto__ key", () => {
    const parsed = JSON.parse(JSON.stringify(built()).replace(/^\{/, '{"__proto__":{"x":1},')) as unknown;
    expect(validateEventPayload(parsed)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it.each(["schemaVersion", "eventId", "eventType", "occurredAt", "request", "recipient", "idempotencyKey"])(
    "rejects a payload without %s",
    (key) => {
      const payload = clone();
      delete payload[key];
      expect(validateEventPayload(payload)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
    },
  );

  it.each(["id", "toolName", "category", "startDate", "endDate", "status"])("rejects a request without %s", (key) => {
    const payload = clone();
    delete (payload.request as Record<string, unknown>)[key];
    expect(validateEventPayload(payload)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it.each(["userId", "role"])("rejects a recipient without %s", (key) => {
    const payload = clone();
    delete (payload.recipient as Record<string, unknown>)[key];
    expect(validateEventPayload(payload)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it.each([
    ["schema version 2", (p: Record<string, unknown>) => (p.schemaVersion = 2)],
    ["a string schema version", (p: Record<string, unknown>) => (p.schemaVersion = "1")],
    ["a fractional timestamp", (p: Record<string, unknown>) => (p.occurredAt = 1.5)],
    ["a string timestamp", (p: Record<string, unknown>) => (p.occurredAt = "1")],
    ["an unknown event type", (p: Record<string, unknown>) => (p.eventType = "tool.removed")],
    ["an event id that does not match", (p: Record<string, unknown>) => (p.eventId = "evt_other")],
    ["an idempotency key that does not match", (p: Record<string, unknown>) => (p.idempotencyKey = "other")],
    ["a role that does not match the event", (p: Record<string, unknown>) => ((p.recipient as Record<string, unknown>).role = "borrower")],
    ["an unknown role", (p: Record<string, unknown>) => ((p.recipient as Record<string, unknown>).role = "admin")],
    ["an empty recipient id", (p: Record<string, unknown>) => ((p.recipient as Record<string, unknown>).userId = "")],
    ["a numeric recipient id", (p: Record<string, unknown>) => ((p.recipient as Record<string, unknown>).userId = 7)],
    ["a status that does not match", (p: Record<string, unknown>) => ((p.request as Record<string, unknown>).status = "returned")],
    ["a bad category", (p: Record<string, unknown>) => ((p.request as Record<string, unknown>).category = "toys")],
    ["a bad date", (p: Record<string, unknown>) => ((p.request as Record<string, unknown>).endDate = "2027-13-01")],
    ["an end before the start", (p: Record<string, unknown>) => ((p.request as Record<string, unknown>).endDate = "2026-12-29")],
  ])("rejects %s", (_name, mutate) => {
    const payload = clone();
    mutate(payload);
    expect(validateEventPayload(payload)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "text"],
    ["a number", 1],
    ["a boolean", true],
    ["an empty array", []],
    ["an array", [1]],
    ["a function", () => 1],
  ])("rejects a non-object payload: %s", (_name, value) => {
    expect(validateEventPayload(value)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it("rejects non-object request and recipient values", () => {
    for (const bad of [null, "x", 1, [], undefined]) {
      expect(validateEventPayload({ ...clone(), request: bad })).toEqual({ ok: false, code: "VALIDATION_ERROR" });
      expect(validateEventPayload({ ...clone(), recipient: bad })).toEqual({ ok: false, code: "VALIDATION_ERROR" });
    }
  });

  it("knows every category and status", () => {
    for (const category of TOOL_CATEGORIES) {
      const payload = clone();
      (payload.request as Record<string, unknown>).category = category;
      expect(validateEventPayload(payload).ok).toBe(true);
    }
  });
});
