// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTOMATION_PATHS } from "../../convex/domain/automationContract";
import { backoffMs } from "../../convex/domain/dispatch";
import { verifyAutomationRequest } from "../../convex/lib/signatures";
import {
  NOON,
  NOON_SECONDS,
  SECRET,
  WEBHOOK_URL,
  claim,
  dispatch,
  eventIdOf,
  eventPayload,
  expectWithinTick,
  freezeClock,
  installMockN8n,
  makeTest,
  outboxRow,
  outboxRows,
  respond,
  restoreClock,
  seedEvent,
  setNow,
  timeoutError,
} from "./support";

/*
 * The dispatcher (REQ-030-AC2, REQ-030-AC5/AC6, REQ-032-AC3/AC5, REQ-033-AC4).
 * fetch is replaced by a mock n8n; nothing leaves the test. The clock is fixed and
 * moved by hand, so every wait is exact.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

describe("REQ-030-AC2: a signed, minimal event is posted to n8n", () => {
  it("posts one request to the event path with the contract headers and the stored payload", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));

    const summary = await dispatch(t);
    expect(summary).toMatchObject({ claimed: 1, sent: 1 });

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe(WEBHOOK_URL);
    expect(call.url.endsWith(AUTOMATION_PATHS.n8nEvents)).toBe(true);
    expect(call.method).toBe("POST");
    expect(call.headers["content-type"]).toBe("application/json");
    expect(call.headers["x-lendloop-event-id"]).toBe(eventIdOf(1));
    expect(call.headers["x-lendloop-timestamp"]).toBe(String(NOON_SECONDS));
    expect(call.headers["x-lendloop-signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
    // A redirect is never followed, and the request can be timed out.
    expect(call.redirect).toBe("manual");
    expect(call.hasSignal).toBe(true);
  });

  it("the request verifies with the contract verifier and carries the stored payload byte for byte", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));
    await dispatch(t);

    const verified = await verifyAutomationRequest({
      secret: SECRET,
      method: "POST",
      path: AUTOMATION_PATHS.n8nEvents,
      headers: new Headers(calls[0].headers),
      rawBody: calls[0].body,
      nowMs: NOON,
    });
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.value.eventId).toBe(eventIdOf(1));
    expect(verified.value.body).toEqual(eventPayload(1));
  });

  it("does not verify for another path, another secret or a changed body", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));
    await dispatch(t);
    const base = { method: "POST", headers: new Headers(calls[0].headers), nowMs: NOON };
    const otherPath = await verifyAutomationRequest({ ...base, secret: SECRET, path: AUTOMATION_PATHS.failures, rawBody: calls[0].body });
    const otherSecret = await verifyAutomationRequest({ ...base, secret: `${SECRET}x`, path: AUTOMATION_PATHS.n8nEvents, rawBody: calls[0].body });
    const changed = await verifyAutomationRequest({
      ...base,
      secret: SECRET,
      path: AUTOMATION_PATHS.n8nEvents,
      rawBody: calls[0].body.replace("Cordless drill", "Cordless saw!"),
    });
    expect([otherPath, otherSecret, changed].map((result) => result.ok)).toEqual([false, false, false]);
  });

  it("sends the minimal allowlisted event: ids, request details and a recipient reference only", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));
    await dispatch(t);

    const body = JSON.parse(calls[0].body) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ["eventId", "eventType", "idempotencyKey", "occurredAt", "recipient", "request", "schemaVersion"].sort(),
    );
    expect(Object.keys(body.request as object).sort()).toEqual(["category", "endDate", "id", "startDate", "status", "toolName"]);
    expect(Object.keys(body.recipient as object).sort()).toEqual(["role", "userId"]);
    expect(calls[0].body).not.toMatch(/email|phone|address|ownerId|borrowerId|leaseToken|leaseOwner|attemptCount/i);
    expect(calls[0].body).not.toContain(SECRET);
  });

  it("marks the row sent, counts one attempt and clears the lease", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(202));
    await dispatch(t);
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "sent", attemptCount: 1 });
    expect([row.leaseOwner, row.leaseToken, row.leaseExpiresAt]).toEqual([undefined, undefined, undefined]);
  });

  it("does nothing when there is nothing due", async () => {
    const t = makeTest();
    await seedEvent(t, { nextAttemptAt: NOON + 1 });
    const calls = installMockN8n(respond(200));
    expect(await dispatch(t)).toMatchObject({ claimed: 0, sent: 0 });
    expect(calls).toEqual([]);
  });

  it("does not run an event twice: a sent row is never sent again", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));
    await dispatch(t);
    await dispatch(t);
    setNow(NOON + 24 * 3_600_000);
    await dispatch(t);
    expect(calls).toHaveLength(1);
  });
});

describe("REQ-032-AC3: retry classification", () => {
  it.each([408, 425, 429, 500, 502, 503, 504])("HTTP %i is retried: pending, delayed, code kept, lease cleared", async (status) => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(status));
    expect(await dispatch(t)).toMatchObject({ claimed: 1, retried: 1 });
    const row = await outboxRow(t);
    expect(row).toMatchObject({
      status: "pending",
      attemptCount: 1,
      lastErrorCode: `HTTP_${status}`,
    });
    expectWithinTick(row.nextAttemptAt, NOON + backoffMs(1, eventIdOf(1)));
    expect(row.nextAttemptAt - row.updatedAt).toBe(backoffMs(1, eventIdOf(1)));
    expect([row.leaseOwner, row.leaseToken, row.leaseExpiresAt]).toEqual([undefined, undefined, undefined]);
  });

  it.each([400, 401, 403, 404, 410, 413, 422, 301, 302, 501, 505])("HTTP %i is permanent: exhausted at once", async (status) => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(status));
    expect(await dispatch(t)).toMatchObject({ claimed: 1, exhausted: 1 });
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 1, lastErrorCode: `HTTP_${status}` });
    // Not tried again, however long we wait.
    setNow(NOON + 24 * 3_600_000);
    await dispatch(t);
    expect(calls).toHaveLength(1);
  });

  it("a network failure is retried and its message is never stored", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(() => {
      throw new TypeError("connect ECONNREFUSED 10.1.2.3:5678 token=abc123");
    });
    expect(await dispatch(t)).toMatchObject({ retried: 1 });
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "pending", attemptCount: 1, lastErrorCode: "DELIVERY_NETWORK_ERROR" });
    expect(JSON.stringify(row)).not.toMatch(/ECONNREFUSED|10\.1\.2\.3|abc123/);
  });

  it.each(["TimeoutError", "AbortError"])("a %s is a timeout and is retried", async (name) => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(() => {
      const error = new Error("aborted");
      error.name = name;
      throw error;
    });
    await dispatch(t);
    expect(await outboxRow(t)).toMatchObject({ status: "pending", lastErrorCode: "DELIVERY_TIMEOUT" });
  });

  it("an error that is not an Error object is treated as a network failure", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(() => {
      throw "boom with details";
    });
    await dispatch(t);
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "pending", lastErrorCode: "DELIVERY_NETWORK_ERROR" });
    expect(JSON.stringify(row)).not.toContain("boom");
  });

  it("never reads or stores a response body", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(() => new Response("secret-looking text: abc123 stack trace at line 4", { status: 502 }));
    await dispatch(t);
    expect(JSON.stringify(await outboxRows(t))).not.toMatch(/secret-looking|abc123|stack trace/);
  });
});

describe("REQ-030-AC5: Retry-After", () => {
  it.each([429, 503])("is honoured on %i", async (status) => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(status, { "Retry-After": "300" }));
    await dispatch(t);
    const row = await outboxRow(t);
    expectWithinTick(row.nextAttemptAt, NOON + 300_000);
    expect(row.nextAttemptAt - row.updatedAt).toBe(300_000);
  });

  it("is capped at 60 minutes", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(429, { "Retry-After": "999999" }));
    await dispatch(t);
    const row = await outboxRow(t);
    expectWithinTick(row.nextAttemptAt, NOON + 3_600_000);
    expect(row.nextAttemptAt - row.updatedAt).toBe(3_600_000);
  });

  it("is read as an HTTP date", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(503, { "Retry-After": "Mon, 28 Dec 2026 12:10:00 GMT" }));
    await dispatch(t);
    // The date is an absolute time, so the wait is measured from the moment the answer was read (NOON).
    expectWithinTick((await outboxRow(t)).nextAttemptAt, NOON + 600_000);
  });

  it("never shortens the backoff", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(429, { "Retry-After": "1" }));
    await dispatch(t);
    const row = await outboxRow(t);
    expectWithinTick(row.nextAttemptAt, NOON + backoffMs(1, eventIdOf(1)));
    expect(row.nextAttemptAt - row.updatedAt).toBe(backoffMs(1, eventIdOf(1)));
  });

  it.each(["soon", "-3", "1.5", ""])("an invalid value %j is ignored", async (value) => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(429, { "Retry-After": value }));
    await dispatch(t);
    const row = await outboxRow(t);
    expectWithinTick(row.nextAttemptAt, NOON + backoffMs(1, eventIdOf(1)));
    expect(row.nextAttemptAt - row.updatedAt).toBe(backoffMs(1, eventIdOf(1)));
  });

  it("is ignored on a status that is not 429 or 503", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(500, { "Retry-After": "3000" }));
    await dispatch(t);
    const row = await outboxRow(t);
    expectWithinTick(row.nextAttemptAt, NOON + backoffMs(1, eventIdOf(1)));
    expect(row.nextAttemptAt - row.updatedAt).toBe(backoffMs(1, eventIdOf(1)));
  });
});

describe("REQ-030-AC6, REQ-032-AC5: exhaustion after five attempts is durable", () => {
  it("walks the backoff schedule and exhausts on the fifth failure with the last safe code", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(503));

    let now = NOON;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      setNow(now);
      const summary = await dispatch(t);
      expect(summary.claimed, `attempt ${attempt}`).toBe(1);
      const row = await outboxRow(t);
      expect(row.attemptCount).toBe(attempt);
      if (attempt < 5) {
        expect(row.status).toBe("pending");
        expectWithinTick(row.nextAttemptAt, now + backoffMs(attempt, eventIdOf(1)));
        expect(row.nextAttemptAt - row.updatedAt).toBe(backoffMs(attempt, eventIdOf(1)));
        // Not due before the wait is over, so a dispatch in between sends nothing.
        setNow(row.nextAttemptAt - 1);
        expect((await dispatch(t)).claimed).toBe(0);
        now = row.nextAttemptAt;
      } else {
        expect(row).toMatchObject({ status: "exhausted", lastErrorCode: "HTTP_503", attemptCount: 5 });
      }
    }
    expect(calls).toHaveLength(5);

    // A sixth attempt never happens.
    setNow(now + 7 * 24 * 3_600_000);
    expect((await dispatch(t)).claimed).toBe(0);
    expect(calls).toHaveLength(5);
    expect(await outboxRows(t)).toHaveLength(1);
  });

  it("every attempt carries the same event id, idempotency key and body", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(500));
    let now = NOON;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      setNow(now);
      await dispatch(t);
      now = (await outboxRow(t)).nextAttemptAt;
    }
    expect(calls).toHaveLength(5);
    const keys = new Set(calls.map((call) => (JSON.parse(call.body) as { idempotencyKey: string }).idempotencyKey));
    expect([...keys]).toEqual(["borrow_request.created:req1"]);
    expect(new Set(calls.map((call) => call.headers["x-lendloop-event-id"]))).toEqual(new Set([eventIdOf(1)]));
    expect(new Set(calls.map((call) => call.body)).size).toBe(1);
  });

  it("an exhausted row keeps only ids, counts, times and a stable code", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(400));
    await dispatch(t);
    const row = await outboxRow(t);
    expect(row.lastErrorCode).toBe("HTTP_400");
    const text = JSON.stringify(row);
    expect(text).not.toContain(SECRET);
    expect(text).not.toMatch(/v1=[0-9a-f]{64}/);
  });
});

describe("REQ-033-AC4: a retry after a timeout keeps the logical key and creates no duplicate delivery", () => {
  it("re-sends the same event and the mock n8n records exactly one delivery", async () => {
    const t = makeTest();
    await seedEvent(t);

    // A mock n8n that de-duplicates on the idempotency key, as the workflow must.
    const delivered = new Map<string, number>();
    const calls = installMockN8n((call, number) => {
      const key = (JSON.parse(call.body) as { idempotencyKey: string }).idempotencyKey;
      if (!delivered.has(key)) delivered.set(key, number);
      // The first request is processed, but the answer never arrives in time.
      if (number === 1) throw timeoutError();
      return new Response(null, { status: 200 });
    });

    await dispatch(t);
    const afterTimeout = await outboxRow(t);
    expect(afterTimeout).toMatchObject({ status: "pending", attemptCount: 1, lastErrorCode: "DELIVERY_TIMEOUT" });

    setNow(afterTimeout.nextAttemptAt);
    await dispatch(t);

    expect(calls).toHaveLength(2);
    expect(calls.map((call) => call.headers["x-lendloop-event-id"])).toEqual([eventIdOf(1), eventIdOf(1)]);
    expect(calls[1].body).toBe(calls[0].body);
    expect([...delivered.keys()]).toEqual(["borrow_request.created:req1"]);
    expect(delivered.size).toBe(1);

    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ eventId: eventIdOf(1), status: "sent", attemptCount: 2 });
  });

  it("a worker that died after sending is retried under the same event id with no second row", async () => {
    const t = makeTest();
    await seedEvent(t);
    const delivered = new Set<string>();
    const calls = installMockN8n((call) => {
      delivered.add((JSON.parse(call.body) as { idempotencyKey: string }).idempotencyKey);
      return new Response(null, { status: 200 });
    });

    // A first worker claims the row and dies before it reports back.
    const first = await claim(t);
    expect(first.events).toHaveLength(1);
    setNow(NOON + 119_999);
    expect((await dispatch(t)).claimed).toBe(0);
    setNow(NOON + 120_000);
    expect(await dispatch(t)).toMatchObject({ claimed: 1, sent: 1 });

    expect(calls).toHaveLength(1);
    expect(delivered.size).toBe(1);
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ eventId: eventIdOf(1), status: "sent", attemptCount: 2 });
  });
});

describe("treat stored rows as untrusted", () => {
  const bad: Array<[string, { payload?: unknown; withoutPayload?: boolean }]> = [
    // An extra key cannot be stored at all: the table's strict validator refuses it.
    ["has no payload", { withoutPayload: true }],
    ["has a payload for another event", { payload: eventPayload(2) }],
    ["has a changed idempotency key", { payload: { ...eventPayload(1), idempotencyKey: "borrow_request.created:other" } }],
    ["has a request status that does not fit the event", { payload: { ...eventPayload(1), request: { ...eventPayload(1).request, status: "approved" } } }],
    ["has a non-integer time", { payload: { ...eventPayload(1), occurredAt: 1.5 } }],
  ];

  it.each(bad)("a row that %s is not sent and is exhausted with a safe code", async (_name, seed) => {
    const t = makeTest();
    await seedEvent(t, seed);
    const calls = installMockN8n(respond(200));
    expect(await dispatch(t)).toMatchObject({ claimed: 1, exhausted: 1, sent: 0 });
    expect(calls).toEqual([]);
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "exhausted", lastErrorCode: "PAYLOAD_INVALID", attemptCount: 1 });
    expect(row.leaseToken).toBeUndefined();
  });

  it("one bad row does not stop the good rows around it", async () => {
    const t = makeTest();
    await seedEvent(t, { n: 1 });
    await seedEvent(t, { n: 2, withoutPayload: true });
    await seedEvent(t, { n: 3 });
    const calls = installMockN8n(respond(200));
    expect(await dispatch(t)).toMatchObject({ claimed: 3, sent: 2, exhausted: 1 });
    expect(calls.map((call) => call.headers["x-lendloop-event-id"]).sort()).toEqual([eventIdOf(1), eventIdOf(3)].sort());
  });
});

describe("missing configuration: nothing is sent and nothing is lost", () => {
  it.each([
    ["no address", () => vi.stubEnv("N8N_WEBHOOK_URL", "")],
    ["an unusable address", () => vi.stubEnv("N8N_WEBHOOK_URL", "ftp://n8n.example")],
    ["an address with credentials", () => vi.stubEnv("N8N_WEBHOOK_URL", "https://user:pass@n8n.example")],
    ["no secret", () => vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", "")],
    ["a blank secret", () => vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", "   ")],
    ["a secret of 31 bytes", () => vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", "k".repeat(31))],
    ["a secret of 31 bytes in 16 characters", () => vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", `${"é".repeat(15)}k`)],
    ["a plain http address on another host", () => vi.stubEnv("N8N_WEBHOOK_URL", "http://n8n.example")],
    ["a plain http address on a private network", () => vi.stubEnv("N8N_WEBHOOK_URL", "http://10.0.0.5:5678")],
  ])("with %s the row goes back to pending, is not counted and is not exhausted", async (_name, misconfigure) => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));
    misconfigure();

    expect(await dispatch(t)).toMatchObject({ claimed: 1, released: 1, sent: 0, exhausted: 0 });
    expect(calls).toEqual([]);
    const row = await outboxRow(t);
    expect(row).toMatchObject({
      status: "pending",
      attemptCount: 0,
      lastErrorCode: "DELIVERY_NOT_CONFIGURED",
    });
    expectWithinTick(row.nextAttemptAt, NOON + 300_000);
    expect(row.nextAttemptAt - row.updatedAt).toBe(300_000);
    expect([row.leaseOwner, row.leaseToken, row.leaseExpiresAt]).toEqual([undefined, undefined, undefined]);
  });

  it("many sweeps while unconfigured never exhaust the event, and it is sent once the setting is fixed", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));
    vi.stubEnv("N8N_WEBHOOK_URL", "");

    let now = NOON;
    for (let sweep = 0; sweep < 12; sweep += 1) {
      setNow(now);
      await dispatch(t);
      now += 300_000;
    }
    expect(calls).toEqual([]);
    expect(await outboxRow(t)).toMatchObject({ status: "pending", attemptCount: 0 });

    vi.stubEnv("N8N_WEBHOOK_URL", "https://n8n.example");
    setNow(now);
    await dispatch(t);
    expect(calls).toHaveLength(1);
    expect(await outboxRow(t)).toMatchObject({ status: "sent", attemptCount: 1 });
  });

  it("accepts the full event path as the configured address", async () => {
    const t = makeTest();
    await seedEvent(t);
    vi.stubEnv("N8N_WEBHOOK_URL", `https://n8n.example${AUTOMATION_PATHS.n8nEvents}`);
    const calls = installMockN8n(respond(200));
    await dispatch(t);
    expect(calls.map((call) => call.url)).toEqual([WEBHOOK_URL]);
  });
});

describe("scheduling and logging", () => {
  it("schedules the next dispatch when more rows are due after a full batch", async () => {
    // Every timer is faked here, so the scheduled function is recorded and never runs.
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(NOON);
    const t = makeTest();
    for (let n = 1; n <= 12; n += 1) await seedEvent(t, { n });
    installMockN8n(respond(200));

    expect(await dispatch(t)).toMatchObject({ claimed: 10, sent: 10 });
    const scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.map((entry) => entry.name)).toEqual(["automation:dispatchPending"]);
    expect((await outboxRows(t)).filter((row) => row.status === "pending")).toHaveLength(2);
  });

  it("schedules nothing when nothing more is due", async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(NOON);
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(503));
    await dispatch(t);
    const scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled).toEqual([]);
  });

  it("logs nothing, whatever happens", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    const t = makeTest();
    await seedEvent(t, { n: 1 });
    await seedEvent(t, { n: 2, withoutPayload: true });
    await seedEvent(t, { n: 3 });
    installMockN8n((_call, number) => {
      if (number === 1) throw new TypeError("connect ECONNREFUSED");
      return new Response(null, { status: 400 });
    });
    await dispatch(t);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
