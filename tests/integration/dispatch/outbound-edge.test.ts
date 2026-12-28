import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { AUTOMATION_PATHS } from "../../../convex/domain/automationContract";
import { canonicalizeJson } from "../../../convex/domain/canonicalJson";
import {
  OUTBOX_EVENT_TYPES,
  buildEventPayload,
  recipientRoleFor,
  requestStatusFor,
  validateEventPayload,
  type OutboxEventPayload,
  type OutboxEventType,
} from "../../../convex/domain/events";
import { signAutomationRequest, verifyAutomationRequest } from "../../../convex/lib/signatures";

/*
 * Node-runtime edge cases for the outbound request (REQ-030-AC2, REQ-033-AC4):
 * every event type is sent as the stored minimal payload, the signature binds the
 * method, path, event id and time, the five minute window is exact, and the
 * logical key does not change between attempts. A fresh random secret is drawn for
 * each run; nothing is stored and nothing leaves the process.
 */

const SECRET = randomBytes(32).toString("hex");
const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const NOW_SECONDS = NOW / 1000;
const PATH = AUTOMATION_PATHS.n8nEvents;

function eventOf(eventType: OutboxEventType, occurredAt = NOW): OutboxEventPayload {
  const built = buildEventPayload({
    eventType,
    occurredAt,
    request: {
      id: "req42",
      toolName: "Garden hose",
      category: "garden",
      startDate: "2027-02-01",
      endDate: "2027-02-03",
      status: requestStatusFor(eventType),
    },
    parties: { ownerId: "owner9", borrowerId: "borrower9" },
  });
  if (!built.ok) throw new Error(`the test event could not be built: ${built.code}`);
  return built.value;
}

async function sign(event: OutboxEventPayload, timestampSeconds = NOW_SECONDS) {
  const result = await signAutomationRequest({
    secret: SECRET,
    timestampSeconds,
    eventId: event.eventId,
    method: "POST",
    path: PATH,
    body: event,
  });
  if (!result.ok) throw new Error(`could not sign: ${result.code}`);
  return result.value;
}

async function verify(
  request: { headers: Record<string, string>; body: string },
  overrides: { method?: string; path?: string; nowMs?: number; secret?: string; headers?: Record<string, string>; rawBody?: string } = {},
) {
  return verifyAutomationRequest({
    secret: overrides.secret ?? SECRET,
    method: overrides.method ?? "POST",
    path: overrides.path ?? PATH,
    headers: new Headers({ ...request.headers, ...overrides.headers }),
    rawBody: overrides.rawBody ?? request.body,
    nowMs: overrides.nowMs ?? NOW,
  });
}

describe("REQ-030-AC2: every event type is sent as its stored minimal payload", () => {
  it.each(OUTBOX_EVENT_TYPES)("%s: canonical body, allowlisted keys, one recipient, verifies", async (eventType) => {
    const event = eventOf(eventType);
    const request = await sign(event);

    const canonical = canonicalizeJson(event);
    expect(canonical.ok && canonical.value).toBe(request.body);
    const body = JSON.parse(request.body) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ["eventId", "eventType", "idempotencyKey", "occurredAt", "recipient", "request", "schemaVersion"].sort(),
    );
    expect(Object.keys(body.request as object).sort()).toEqual(["category", "endDate", "id", "startDate", "status", "toolName"]);
    expect(Object.keys(body.recipient as object).sort()).toEqual(["role", "userId"]);
    expect(validateEventPayload(body).ok).toBe(true);

    // Exactly one of the two parties is named, and it is the one the event is for.
    const role = recipientRoleFor(eventType);
    expect((body.recipient as { role: string }).role).toBe(role);
    const named = role === "lender" ? "owner9" : "borrower9";
    const other = role === "lender" ? "borrower9" : "owner9";
    expect(request.body).toContain(named);
    expect(request.body).not.toContain(other);
    expect(request.body).not.toMatch(/email|phone|address|ownerId|borrowerId/i);

    const verified = await verify(request);
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.value.eventId).toBe(event.eventId);
  });

  it("the request holds no copy of the secret or of the signature outside the signature header", async () => {
    const request = await sign(eventOf("borrow_request.created"));
    expect(request.body).not.toContain(SECRET);
    expect(request.body).not.toContain("v1=");
    expect(JSON.stringify(request.headers)).not.toContain(SECRET);
    expect(Object.keys(request.headers).map((name) => name.toLowerCase()).sort()).toEqual([
      "content-type",
      "x-lendloop-event-id",
      "x-lendloop-signature",
      "x-lendloop-timestamp",
    ]);
  });
});

describe("the signature binds the method, path, event id, time and body", () => {
  it("is refused for another method", async () => {
    const request = await sign(eventOf("borrow_request.created"));
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      expect((await verify(request, { method })).ok, method).toBe(false);
    }
  });

  it("is refused for every other path of the contract", async () => {
    const request = await sign(eventOf("borrow_request.created"));
    for (const [name, path] of Object.entries(AUTOMATION_PATHS)) {
      if (path === PATH) continue;
      expect((await verify(request, { path })).ok, name).toBe(false);
    }
    expect((await verify(request, { path: `${PATH}/` })).ok).toBe(false);
    expect((await verify(request, { path: `${PATH}?x=1` })).ok).toBe(false);
  });

  it("is refused when the event id header, the timestamp or the signature scheme is changed", async () => {
    const event = eventOf("borrow_request.created");
    const request = await sign(event);
    const other = eventOf("borrow_request.approved");
    expect((await verify(request, { headers: { "X-LendLoop-Event-Id": other.eventId } })).ok).toBe(false);
    const later = await verify(request, { headers: { "X-LendLoop-Timestamp": String(NOW_SECONDS + 1) } });
    expect(later).toEqual({ ok: false, code: "INVALID_SIGNATURE" });
    const signature = request.headers["X-LendLoop-Signature"];
    expect((await verify(request, { headers: { "X-LendLoop-Signature": signature.replace("v1=", "v2=") } })).ok).toBe(false);
    expect((await verify(request, { headers: { "X-LendLoop-Signature": signature.slice(0, -2) } })).ok).toBe(false);
    expect((await verify(request, { headers: { "X-LendLoop-Signature": "" } })).ok).toBe(false);
  });

  it("is refused for a body that is changed, reordered or re-spaced, even by one byte", async () => {
    const request = await sign(eventOf("borrow_request.created"));
    const parsed = JSON.parse(request.body) as Record<string, unknown>;
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(parsed).reverse()));
    for (const rawBody of [`${request.body} `, ` ${request.body}`, JSON.stringify(parsed, null, 1), reordered, request.body.replace("req42", "req43")]) {
      expect((await verify(request, { rawBody })).ok, rawBody.slice(0, 40)).toBe(false);
    }
  });

  it("is refused under a secret that differs by one character", async () => {
    const request = await sign(eventOf("borrow_request.created"));
    expect((await verify(request, { secret: `${SECRET.slice(0, -1)}0${SECRET.endsWith("0") ? "1" : ""}` })).ok).toBe(false);
    expect((await verify(request, { secret: `${SECRET} ` })).ok).toBe(false);
  });
});

describe("the five minute window is exact", () => {
  it.each([
    ["300 seconds old", NOW + 300_000, true],
    ["301 seconds old", NOW + 301_000, false],
    ["300 seconds ahead", NOW - 300_000, true],
    ["301 seconds ahead", NOW - 301_000, false],
  ])("a request %s", async (_name, nowMs, accepted) => {
    const request = await sign(eventOf("borrow_request.created"));
    const result = await verify(request, { nowMs });
    expect(result.ok).toBe(accepted);
    if (!accepted) expect(result).toEqual({ ok: false, code: "STALE_TIMESTAMP" });
  });
});

describe("REQ-033-AC4: the logical key does not change between attempts", () => {
  it.each(OUTBOX_EVENT_TYPES)("%s keeps its event id and idempotency key when it is signed again later", async (eventType) => {
    const first = eventOf(eventType, NOW);
    const later = eventOf(eventType, NOW + 3_600_000);
    expect(later.eventId).toBe(first.eventId);
    expect(later.idempotencyKey).toBe(first.idempotencyKey);
    expect(first.idempotencyKey).toBe(`${eventType}:req42`);

    // Re-signing the stored payload at a later second changes only the time and the signature.
    const attempt1 = await sign(first, NOW_SECONDS);
    const attempt2 = await sign(first, NOW_SECONDS + 1_800);
    expect(attempt2.body).toBe(attempt1.body);
    expect(attempt2.headers["X-LendLoop-Event-Id"]).toBe(attempt1.headers["X-LendLoop-Event-Id"]);
    expect(attempt2.headers["X-LendLoop-Timestamp"]).not.toBe(attempt1.headers["X-LendLoop-Timestamp"]);
    expect(attempt2.headers["X-LendLoop-Signature"]).not.toBe(attempt1.headers["X-LendLoop-Signature"]);
    expect((await verify(attempt2, { nowMs: NOW + 1_800_000 })).ok).toBe(true);
  });

  it("different event types for the same request are different events", () => {
    const ids = new Set(OUTBOX_EVENT_TYPES.map((eventType) => eventOf(eventType).eventId));
    const keys = new Set(OUTBOX_EVENT_TYPES.map((eventType) => eventOf(eventType).idempotencyKey));
    expect(ids.size).toBe(OUTBOX_EVENT_TYPES.length);
    expect(keys.size).toBe(OUTBOX_EVENT_TYPES.length);
  });
});
