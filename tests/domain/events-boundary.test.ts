import { describe, expect, it } from "vitest";

import { BORROW_STATUSES } from "../../convex/domain/catalog";
import {
  OUTBOX_EVENT_TYPES,
  buildEventPayload,
  dedupeKeyFor,
  eventIdFor,
  recipientFor,
  validateEventPayload,
  type OutboxEventType,
} from "../../convex/domain/events";

/*
 * Boundary and negative cases for the event contract (REQ-030-AC1, foundation
 * only). Pure functions, fixed inputs, synthetic ids.
 */

const NOW = Date.parse("2026-12-28T09:00:00.000Z");
const OWNER = "user_owner_1";
const BORROWER = "user_borrower_1";
const REFUSED = { ok: false, code: "VALIDATION_ERROR" } as const;

const STATUS_FOR: Record<OutboxEventType, (typeof BORROW_STATUSES)[number]> = {
  "borrow_request.created": "pending",
  "borrow_request.approved": "approved",
  "borrow_request.declined": "declined",
  "borrow_request.returned": "returned",
};

function input(eventType: OutboxEventType = "borrow_request.created", id = "request_1") {
  return {
    eventType,
    occurredAt: NOW,
    request: {
      id,
      toolName: "Step ladder",
      category: "home" as const,
      startDate: "2026-12-30",
      endDate: "2027-01-02",
      status: STATUS_FOR[eventType],
    },
    parties: { ownerId: OWNER, borrowerId: BORROWER },
  };
}

function clone(eventType: OutboxEventType = "borrow_request.created"): Record<string, unknown> {
  const result = buildEventPayload(input(eventType));
  if (!result.ok) throw new Error("expected a payload");
  return JSON.parse(JSON.stringify(result.value)) as Record<string, unknown>;
}

describe("occurredAt boundaries", () => {
  it.each([
    ["zero", 0],
    ["the largest safe integer", Number.MAX_SAFE_INTEGER],
    ["one millisecond after midnight UTC", Date.parse("2026-12-29T00:00:00.001Z")],
    ["the last millisecond of a UTC day", Date.parse("2026-12-28T23:59:59.999Z")],
  ])("accepts %s", (_name, occurredAt) => {
    const built = buildEventPayload({ ...input(), occurredAt });
    expect(built.ok && built.value.occurredAt).toBe(occurredAt);
  });

  it.each([
    ["one past the largest safe integer", Number.MAX_SAFE_INTEGER + 1],
    ["two to the power of 53", 2 ** 53],
    ["a huge float", 1e21],
    ["the smallest negative safe integer", Number.MIN_SAFE_INTEGER],
    ["minus one", -1],
    ["a tiny fraction", 0.000001],
    ["negative infinity", Number.NEGATIVE_INFINITY],
    ["a boolean", true as never],
    ["null", null as never],
    ["a bigint", BigInt(NOW) as never],
    ["a date object", new Date(NOW) as never],
    ["undefined", undefined as never],
  ])("refuses %s", (_name, occurredAt) => {
    expect(buildEventPayload({ ...input(), occurredAt })).toEqual(REFUSED);
    const payload = clone();
    payload.occurredAt = occurredAt;
    expect(validateEventPayload(payload)).toEqual(REFUSED);
  });
});

describe("request id boundaries", () => {
  it.each([
    ["one character", "r"],
    ["128 characters", "x".repeat(128)],
    ["the first printable character", "!"],
    ["the last printable character", "~"],
    ["an underscore inside", "a_b"],
  ])("accepts %s", (_name, id) => {
    expect(dedupeKeyFor("borrow_request.created", id)).toEqual({ ok: true, value: `borrow_request.created:${id}` });
    expect(buildEventPayload(input("borrow_request.created", id)).ok).toBe(true);
  });

  it.each([
    ["129 characters", "x".repeat(129)],
    ["the separator", ":"],
    ["a dot inside", "a.b"],
    ["a lone dot", "."],
    ["a delete character", "a\x7Fb"],
    ["a tab", "a\tb"],
    ["a leading space", " a"],
    ["a trailing newline", "a\n"],
    ["a null character", "a\0b"],
    ["a non-breaking space", "a b"],
    ["an emoji", "a\u{1F600}"],
    ["null", null as never],
    ["undefined", undefined as never],
    ["an object", {} as never],
  ])("refuses %s", (_name, id) => {
    expect(dedupeKeyFor("borrow_request.created", id)).toEqual(REFUSED);
    expect(eventIdFor("borrow_request.returned", id)).toEqual(REFUSED);
    // Set the id after building the input so an undefined id bypasses the helper's default.
    const built = input("borrow_request.created");
    (built.request as { id: unknown }).id = id;
    expect(buildEventPayload(built)).toEqual(REFUSED);
  });

  it("refuses a recipient user id outside the same rules", () => {
    for (const userId of ["", "a:b", "a.b", "a b", "x".repeat(129), 5 as never, null as never]) {
      expect(recipientFor("borrow_request.created", { ownerId: userId, borrowerId: BORROWER })).toEqual(REFUSED);
      expect(recipientFor("borrow_request.approved", { ownerId: OWNER, borrowerId: userId })).toEqual(REFUSED);
    }
    const payload = clone();
    (payload.recipient as Record<string, unknown>).userId = "x".repeat(129);
    expect(validateEventPayload(payload)).toEqual(REFUSED);
  });

  it("does not look at the other party's id when picking a recipient", () => {
    expect(recipientFor("borrow_request.created", { ownerId: OWNER, borrowerId: "" }).ok).toBe(true);
    expect(recipientFor("borrow_request.approved", { ownerId: "", borrowerId: BORROWER }).ok).toBe(true);
  });
});

describe("request ids that differ only by a dot or an underscore", () => {
  it("refuses a.b and accepts a_b, so two ids can never share an event id", () => {
    expect(eventIdFor("borrow_request.created", "a.b")).toEqual(REFUSED);
    const underscore = eventIdFor("borrow_request.created", "a_b");
    expect(underscore).toEqual({ ok: true, value: "evt_borrow_request_created_a_b" });
  });

  it("refuses a payload whose request id or recipient id holds a dot", () => {
    const a = clone();
    (a.request as Record<string, unknown>).id = "a.b";
    expect(validateEventPayload(a)).toEqual(REFUSED);
    const b = clone();
    (b.recipient as Record<string, unknown>).userId = "a.b";
    expect(validateEventPayload(b)).toEqual(REFUSED);
  });
});

describe("tool name length is counted in code points", () => {
  const EMOJI = "\u{1F6E0}"; // one code point, two UTF-16 units

  function withToolName(toolName: string) {
    const base = input();
    return { ...base, request: { ...base.request, toolName } };
  }

  it("accepts 80 astral code points and refuses 81", () => {
    expect(EMOJI.repeat(80).length).toBe(160);
    expect(buildEventPayload(withToolName(EMOJI.repeat(80))).ok).toBe(true);
    expect(buildEventPayload(withToolName(EMOJI.repeat(81)))).toEqual(REFUSED);
  });

  it("validates a payload the same way", () => {
    const ok80 = clone();
    (ok80.request as Record<string, unknown>).toolName = EMOJI.repeat(80);
    expect(validateEventPayload(ok80).ok).toBe(true);
    const bad81 = clone();
    (bad81.request as Record<string, unknown>).toolName = EMOJI.repeat(81);
    expect(validateEventPayload(bad81)).toEqual(REFUSED);
  });

  it("still accepts 80 and refuses 81 plain characters, and refuses an empty name", () => {
    expect(buildEventPayload(withToolName("x".repeat(80))).ok).toBe(true);
    expect(buildEventPayload(withToolName("x".repeat(81)))).toEqual(REFUSED);
    expect(buildEventPayload(withToolName(""))).toEqual(REFUSED);
  });
});

describe("keys across types and requests", () => {
  it("never repeat across every type and several request ids", () => {
    const keys = new Set<string>();
    const ids = new Set<string>();
    const requestIds = ["a", "b", "ab", "a_b", "borrow_request_created_a"];
    for (const type of OUTBOX_EVENT_TYPES) {
      for (const requestId of requestIds) {
        const key = dedupeKeyFor(type, requestId);
        const id = eventIdFor(type, requestId);
        if (!key.ok || !id.ok) throw new Error("expected keys");
        keys.add(key.value);
        ids.add(id.value);
      }
    }
    expect(keys.size).toBe(OUTBOX_EVENT_TYPES.length * requestIds.length);
    expect(ids.size).toBe(OUTBOX_EVENT_TYPES.length * requestIds.length);
  });

  it("writes event ids without the separator or the dot", () => {
    for (const type of OUTBOX_EVENT_TYPES) {
      const id = eventIdFor(type, "request_1");
      expect(id.ok && /^evt_[A-Za-z0-9_]+$/.test(id.value)).toBe(true);
    }
  });

  it("keeps the idempotency key equal to the dedupe key", () => {
    for (const type of OUTBOX_EVENT_TYPES) {
      const payload = buildEventPayload(input(type));
      const key = dedupeKeyFor(type, "request_1");
      expect(payload.ok && key.ok && payload.value.idempotencyKey === key.value).toBe(true);
    }
  });
});

describe("status and role must agree with the event type", () => {
  const pairs = OUTBOX_EVENT_TYPES.flatMap((type) =>
    BORROW_STATUSES.filter((status) => status !== STATUS_FOR[type]).map((status) => [type, status] as const),
  );

  it.each(pairs)("%s refuses a request that is %s", (type, status) => {
    const base = input(type);
    expect(buildEventPayload({ ...base, request: { ...base.request, status } })).toEqual(REFUSED);
    const payload = clone(type);
    (payload.request as Record<string, unknown>).status = status;
    expect(validateEventPayload(payload)).toEqual(REFUSED);
  });

  it.each(OUTBOX_EVENT_TYPES)("%s refuses the opposite recipient role", (type) => {
    const payload = clone(type);
    const recipient = payload.recipient as Record<string, unknown>;
    recipient.role = recipient.role === "lender" ? "borrower" : "lender";
    expect(validateEventPayload(payload)).toEqual(REFUSED);
  });

  it.each(OUTBOX_EVENT_TYPES)("%s refuses an event id and key taken from another type", (type) => {
    const other = OUTBOX_EVENT_TYPES.find((candidate) => candidate !== type) as OutboxEventType;
    const foreign = clone(other);
    const a = clone(type);
    a.eventId = foreign.eventId;
    expect(validateEventPayload(a)).toEqual(REFUSED);
    const b = clone(type);
    b.idempotencyKey = foreign.idempotencyKey;
    expect(validateEventPayload(b)).toEqual(REFUSED);
  });

  it("keeps the role by event type when owner and borrower are the same person", () => {
    const same = { ownerId: OWNER, borrowerId: OWNER };
    const created = buildEventPayload({ ...input("borrow_request.created"), parties: same });
    const approved = buildEventPayload({ ...input("borrow_request.approved"), parties: same });
    expect(created.ok && created.value.recipient).toEqual({ userId: OWNER, role: "lender" });
    expect(approved.ok && approved.value.recipient).toEqual({ userId: OWNER, role: "borrower" });
  });
});

describe("allowlist", () => {
  it.each(["email", "ownerId", "borrowerId", "description", "condition", "phone", "name", "__proto__x"])(
    "refuses %s at the top level, in the request and in the recipient",
    (key) => {
      expect(validateEventPayload({ ...clone(), [key]: "x" })).toEqual(REFUSED);
      const a = clone();
      (a.request as Record<string, unknown>)[key] = "x";
      expect(validateEventPayload(a)).toEqual(REFUSED);
      const b = clone();
      (b.recipient as Record<string, unknown>)[key] = "x";
      expect(validateEventPayload(b)).toEqual(REFUSED);
    },
  );

  it("refuses an extra key whose value is undefined", () => {
    expect(validateEventPayload({ ...clone(), email: undefined })).toEqual(REFUSED);
  });

  it("refuses a key that replaces a required one", () => {
    const payload = clone();
    delete payload.occurredAt;
    payload.occurred_at = NOW;
    expect(validateEventPayload(payload)).toEqual(REFUSED);
  });

  it("does not copy extra fields that arrive on the request or the parties", () => {
    const base = input("borrow_request.approved");
    const forged = {
      ...base,
      request: { ...base.request, email: "someone@example.test", description: "d", condition: "good", ownerId: OWNER },
      parties: { ...base.parties, email: "someone@example.test", phone: "000" },
    };
    const result = buildEventPayload(forged);
    expect(result.ok).toBe(true);
    const json = JSON.stringify(result.ok ? result.value : null);
    expect(json).not.toMatch(/email|phone|description|condition|ownerId|borrowerId|example\.test/i);
    expect(json).not.toContain(OWNER);
  });

  it.each([null, undefined, "x", 1, []] as const)("refuses %s as the request or the parties", (bad) => {
    expect(buildEventPayload({ ...input(), request: bad as never })).toEqual(REFUSED);
    expect(buildEventPayload({ ...input(), parties: bad as never })).toEqual(REFUSED);
  });

  it.each(["", "tool.removed", "borrow_request.created ", "Borrow_Request.created", null, 3] as const)(
    "refuses event type %j in a payload",
    (eventType) => {
      const payload = clone();
      payload.eventType = eventType;
      expect(validateEventPayload(payload)).toEqual(REFUSED);
    },
  );
});

describe("date boundaries in the snapshot", () => {
  it.each([
    ["a leap day", "2028-02-29", "2028-03-01"],
    ["across the year end", "2026-12-31", "2027-01-01"],
    ["a single day", "2027-03-01", "2027-03-01"],
  ])("accepts %s", (_name, startDate, endDate) => {
    const base = input();
    expect(buildEventPayload({ ...base, request: { ...base.request, startDate, endDate } }).ok).toBe(true);
  });

  it.each([
    ["a missing leap day", "2027-02-29", "2027-03-01"],
    ["an end one day before the start", "2027-03-02", "2027-03-01"],
    ["a month zero", "2027-00-10", "2027-01-10"],
    ["a timestamp instead of a date", "2027-03-01T00:00:00Z", "2027-03-02"],
    ["an unpadded date", "2027-3-1", "2027-03-02"],
    ["an empty end", "2027-03-01", ""],
  ])("refuses %s", (_name, startDate, endDate) => {
    const base = input();
    expect(buildEventPayload({ ...base, request: { ...base.request, startDate, endDate } })).toEqual(REFUSED);
  });
});
