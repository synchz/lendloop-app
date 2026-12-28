import { createHmac, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { AUTOMATION_PATHS } from "../../../convex/domain/automationContract";
import { canonicalizeJson } from "../../../convex/domain/canonicalJson";
import {
  BACKOFF_BASE_MS,
  DISPATCH,
  backoffMs,
  classifyStatus,
  planAfterFailure,
  resolveWebhookUrl,
  statusFailureCode,
} from "../../../convex/domain/dispatch";
import { buildEventPayload, validateEventPayload } from "../../../convex/domain/events";
import { buildSigningMessage, signAutomationRequest, verifyAutomationRequest } from "../../../convex/lib/signatures";

/*
 * Node-runtime contract tests for the outbound request (REQ-030-AC2, REQ-025-AC2):
 * what the dispatcher sends, built from the same functions it uses, is checked
 * against an independent HMAC from node:crypto and against the verifier, and the
 * retry schedule is walked end to end with the clock supplied by the test. No
 * network and no stored key: a fresh random secret is drawn for each run.
 */

const SECRET = randomBytes(32).toString("hex");
const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const NOW_SECONDS = NOW / 1000;

function storedEvent() {
  const built = buildEventPayload({
    eventType: "borrow_request.approved",
    occurredAt: NOW,
    request: {
      id: "req42",
      toolName: "Garden hose",
      category: "garden",
      startDate: "2027-02-01",
      endDate: "2027-02-03",
      status: "approved",
    },
    parties: { ownerId: "owner9", borrowerId: "borrower9" },
  });
  if (!built.ok) throw new Error("the test event could not be built");
  return built.value;
}

async function signed() {
  const event = storedEvent();
  const result = await signAutomationRequest({
    secret: SECRET,
    timestampSeconds: NOW_SECONDS,
    eventId: event.eventId,
    method: "POST",
    path: AUTOMATION_PATHS.n8nEvents,
    body: event,
  });
  if (!result.ok) throw new Error(`could not sign: ${result.code}`);
  return { event, request: result.value };
}

describe("the outbound request", () => {
  it("is signed with the contract message and matches an independent HMAC", async () => {
    const { event, request } = await signed();
    const message = buildSigningMessage({
      timestamp: String(NOW_SECONDS),
      eventId: event.eventId,
      method: "POST",
      path: "/webhook/lendloop/v1/events",
      canonicalBody: request.body,
    });
    const expected = createHmac("sha256", SECRET).update(message, "utf8").digest("hex");
    expect(request.headers["X-LendLoop-Signature"]).toBe(`v1=${expected}`);
    expect(request.headers["X-LendLoop-Event-Id"]).toBe(event.eventId);
    expect(request.headers["X-LendLoop-Timestamp"]).toBe(String(NOW_SECONDS));
  });

  it("carries the stored event as canonical JSON and nothing else", async () => {
    const { event, request } = await signed();
    const canonical = canonicalizeJson(event);
    expect(canonical.ok && canonical.value).toBe(request.body);
    expect(Object.keys(JSON.parse(request.body) as object).sort()).toEqual(
      ["eventId", "eventType", "idempotencyKey", "occurredAt", "recipient", "request", "schemaVersion"].sort(),
    );
    // No contact data of any kind.
    expect(request.body).not.toMatch(/email|phone|address/i);
    // The recipient is an internal user reference and a role, and nothing more.
    const body = JSON.parse(request.body) as { recipient: Record<string, unknown> };
    expect(Object.keys(body.recipient).sort()).toEqual(["role", "userId"]);
    expect(body.recipient).toEqual({ userId: "borrower9", role: "borrower" });
    // The contract has no owner field: the owner's id is not in an event sent to the borrower.
    expect(request.body).not.toMatch(/owner9|ownerId/);
    expect(validateEventPayload(JSON.parse(request.body)).ok).toBe(true);
  });

  it("is accepted by the verifier and not for another path, secret, time or body", async () => {
    const { request } = await signed();
    const headers = new Headers(request.headers);
    const base = { method: "POST", headers, rawBody: request.body, nowMs: NOW };
    const good = await verifyAutomationRequest({ ...base, secret: SECRET, path: AUTOMATION_PATHS.n8nEvents });
    expect(good.ok).toBe(true);

    const wrongPath = await verifyAutomationRequest({ ...base, secret: SECRET, path: AUTOMATION_PATHS.eventsWriteback });
    const wrongSecret = await verifyAutomationRequest({ ...base, secret: `${SECRET}0`, path: AUTOMATION_PATHS.n8nEvents });
    const stale = await verifyAutomationRequest({ ...base, nowMs: NOW + 301_000, secret: SECRET, path: AUTOMATION_PATHS.n8nEvents });
    const edited = await verifyAutomationRequest({
      ...base,
      rawBody: request.body.replace("Garden hose", "Garden hoze"),
      secret: SECRET,
      path: AUTOMATION_PATHS.n8nEvents,
    });
    expect(wrongPath).toEqual({ ok: false, code: "INVALID_SIGNATURE" });
    expect(wrongSecret).toEqual({ ok: false, code: "INVALID_SIGNATURE" });
    expect(stale).toEqual({ ok: false, code: "STALE_TIMESTAMP" });
    expect(edited).toEqual({ ok: false, code: "INVALID_SIGNATURE" });
  });

  it("is not signed with no secret: the dispatcher cannot send an unsigned event", async () => {
    const event = storedEvent();
    for (const secret of [null, undefined, "", "   "]) {
      const result = await signAutomationRequest({
        secret,
        timestampSeconds: NOW_SECONDS,
        eventId: event.eventId,
        method: "POST",
        path: AUTOMATION_PATHS.n8nEvents,
        body: event,
      });
      expect(result).toEqual({ ok: false, code: "AUTOMATION_NOT_CONFIGURED" });
    }
  });

  it("is the same logical request on every retry: only the time and the signature change", async () => {
    const event = storedEvent();
    const attempt = async (seconds: number) => {
      const result = await signAutomationRequest({
        secret: SECRET,
        timestampSeconds: seconds,
        eventId: event.eventId,
        method: "POST",
        path: AUTOMATION_PATHS.n8nEvents,
        body: event,
      });
      if (!result.ok) throw new Error("could not sign");
      return result.value;
    };
    const first = await attempt(NOW_SECONDS);
    const retry = await attempt(NOW_SECONDS + 30);
    expect(retry.body).toBe(first.body);
    expect(retry.headers["X-LendLoop-Event-Id"]).toBe(first.headers["X-LendLoop-Event-Id"]);
    expect(retry.headers["X-LendLoop-Signature"]).not.toBe(first.headers["X-LendLoop-Signature"]);
    expect((JSON.parse(retry.body) as { idempotencyKey: string }).idempotencyKey).toBe("borrow_request.approved:req42");
  });
});

describe("the retry schedule, end to end", () => {
  it("a run of 503 answers is retried four times on the schedule and then exhausted", () => {
    const eventId = storedEvent().eventId;
    let now = NOW;
    const waits: number[] = [];
    for (let attempt = 1; attempt <= DISPATCH.MAX_ATTEMPTS; attempt += 1) {
      expect(classifyStatus(503)).toBe("retryable");
      const plan = planAfterFailure({
        eventId,
        attemptCount: attempt,
        now,
        retryable: true,
        code: statusFailureCode(503),
      });
      if (attempt < DISPATCH.MAX_ATTEMPTS) {
        expect(plan.status).toBe("pending");
        if (plan.status !== "pending") return;
        waits.push(plan.nextAttemptAt - now);
        now = plan.nextAttemptAt;
      } else {
        expect(plan).toEqual({ status: "exhausted", lastErrorCode: "HTTP_503" });
      }
    }
    expect(waits).toHaveLength(4);
    for (const [index, wait] of waits.entries()) {
      expect(wait).toBe(backoffMs(index + 1, eventId));
      expect(wait).toBeGreaterThanOrEqual(BACKOFF_BASE_MS[index] * 0.9 - 1);
      expect(wait).toBeLessThanOrEqual(BACKOFF_BASE_MS[index] * 1.1 + 1);
    }
    // Total time to exhaustion is about 42.5 minutes, bounded either side by the jitter.
    const total = waits.reduce((sum, wait) => sum + wait, 0);
    expect(total).toBeGreaterThan(0.9 * 2_550_000 - 4);
    expect(total).toBeLessThan(1.1 * 2_550_000 + 4);
  });

  it("a permanent answer is exhausted on the first attempt", () => {
    for (const status of [400, 401, 404, 410, 422, 501]) {
      expect(classifyStatus(status)).toBe("permanent");
      expect(
        planAfterFailure({ eventId: "evt_a", attemptCount: 1, now: NOW, retryable: false, code: statusFailureCode(status) }),
      ).toEqual({ status: "exhausted", lastErrorCode: `HTTP_${status}` });
    }
  });
});

describe("the configured address", () => {
  it("always resolves to the event path the signature covers", () => {
    for (const raw of ["https://n8n.example", "http://localhost:5678/", "https://n8n.example/webhook/lendloop/v1/events"]) {
      const url = resolveWebhookUrl(raw);
      expect(url).not.toBeNull();
      expect(new URL(url ?? "").pathname).toBe(AUTOMATION_PATHS.n8nEvents);
    }
  });
});
