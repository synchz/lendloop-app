// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTOMATION_PATHS } from "../../convex/domain/automationContract";
import { DISPATCH, backoffMs } from "../../convex/domain/dispatch";
import { verifyAutomationRequest } from "../../convex/lib/signatures";
import {
  NOON,
  SECRET,
  claim,
  dispatch,
  eventIdOf,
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
} from "./support";

/*
 * Dispatcher edge cases (REQ-030-AC2, REQ-030-AC5/AC6, REQ-032-AC3/AC5,
 * REQ-033-AC1/AC4). fetch is replaced by a mock n8n; nothing leaves the test.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const waitOf = (row: { nextAttemptAt: number; updatedAt: number }) => row.nextAttemptAt - row.updatedAt;

describe("REQ-032-AC3: statuses outside the documented tables are permanent", () => {
  it.each([301, 304, 307, 418, 451, 501, 505, 507, 599])("HTTP %i exhausts at once and is not sent twice", async (status) => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(status));
    expect(await dispatch(t)).toMatchObject({ claimed: 1, exhausted: 1, retried: 0 });
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 1, lastErrorCode: `HTTP_${status}` });
    setNow(NOON + 7 * 24 * 3_600_000);
    await dispatch(t);
    expect(calls).toHaveLength(1);
  });

  it("a permanent answer on the third attempt exhausts on that attempt", async () => {
    const t = makeTest();
    await seedEvent(t, { attemptCount: 2 });
    installMockN8n(respond(404));
    expect(await dispatch(t)).toMatchObject({ claimed: 1, exhausted: 1 });
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 3, lastErrorCode: "HTTP_404" });
  });
});

describe("REQ-030-AC6: the fifth failure exhausts, whatever the kind of failure", () => {
  it.each([408, 425, 429, 500, 502, 503, 504])("HTTP %i on the fifth attempt exhausts with its code", async (status) => {
    const t = makeTest();
    await seedEvent(t, { attemptCount: 4 });
    const calls = installMockN8n(respond(status, { "Retry-After": "30" }));
    expect(await dispatch(t)).toMatchObject({ claimed: 1, exhausted: 1, retried: 0 });
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 5, lastErrorCode: `HTTP_${status}` });
    setNow(NOON + 7 * 24 * 3_600_000);
    await dispatch(t);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["a network failure", () => new TypeError("fetch failed"), "DELIVERY_NETWORK_ERROR"],
    [
      "a timeout",
      () => Object.assign(new Error("The operation timed out"), { name: "TimeoutError" }),
      "DELIVERY_TIMEOUT",
    ],
  ])("%s on the fifth attempt exhausts with a safe code and no message", async (_name, makeError, code) => {
    const t = makeTest();
    await seedEvent(t, { attemptCount: 4 });
    installMockN8n(() => {
      throw makeError();
    });
    expect(await dispatch(t)).toMatchObject({ claimed: 1, exhausted: 1 });
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "exhausted", attemptCount: 5, lastErrorCode: code });
    expect(JSON.stringify(row)).not.toMatch(/fetch failed|timed out/);
  });

  it("a Retry-After on the fifth failure does not keep the row alive", async () => {
    const t = makeTest();
    await seedEvent(t, { attemptCount: 4 });
    installMockN8n(respond(429, { "Retry-After": "120" }));
    await dispatch(t);
    expect((await outboxRow(t)).status).toBe("exhausted");
  });
});

describe("REQ-030-AC5: Retry-After at its boundaries", () => {
  it.each([
    ["3599", 3_599_000],
    ["3600", 3_600_000],
    ["3601", 3_600_000],
    ["999999999", 3_600_000],
  ])("Retry-After %s on a 503 waits %i ms", async (header, expected) => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(503, { "Retry-After": header }));
    await dispatch(t);
    const row = await outboxRow(t);
    expect(waitOf(row)).toBe(expected);
    expectWithinTick(row.nextAttemptAt, NOON + expected);
  });

  it.each([
    ["zero seconds", "0"],
    ["a date in the past", "Mon, 28 Dec 2026 11:00:00 GMT"],
    ["a date that is not GMT", "Mon, 28 Dec 2026 13:00:00 +0100"],
    ["ten digits", "9999999999"],
  ])("%s never shortens or replaces the backoff", async (_name, header) => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(503, { "Retry-After": header }));
    await dispatch(t);
    expect(waitOf(await outboxRow(t))).toBe(backoffMs(1, eventIdOf(1)));
  });

  it("is applied per attempt: the second failure waits the second backoff step", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(503));
    await dispatch(t);
    setNow((await outboxRow(t)).nextAttemptAt);
    await dispatch(t);
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "pending", attemptCount: 2 });
    expect(waitOf(row)).toBe(backoffMs(2, eventIdOf(1)));
  });
});

describe("REQ-030-AC2/AC6, REQ-033-AC4: the outbound request across retries", () => {
  it("sends exactly the contract headers and no credential of any other kind", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));
    await dispatch(t);
    expect(Object.keys(calls[0].headers).sort()).toEqual([
      "content-type",
      "x-lendloop-event-id",
      "x-lendloop-signature",
      "x-lendloop-timestamp",
    ]);
    expect(Object.values(calls[0].headers).join(" ")).not.toContain(SECRET);
    expect(calls[0].url).not.toContain(SECRET);
  });

  it("a retry has a fresh timestamp and signature, the same event id and the same body, and each verifies", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n((_call, number) => new Response(null, { status: number === 1 ? 503 : 200 }));
    await dispatch(t);
    setNow((await outboxRow(t)).nextAttemptAt);
    await dispatch(t);

    expect(calls).toHaveLength(2);
    const [first, second] = calls;
    expect(second.body).toBe(first.body);
    expect(second.headers["x-lendloop-event-id"]).toBe(first.headers["x-lendloop-event-id"]);
    expect(second.headers["x-lendloop-timestamp"]).not.toBe(first.headers["x-lendloop-timestamp"]);
    expect(second.headers["x-lendloop-signature"]).not.toBe(first.headers["x-lendloop-signature"]);
    for (const call of calls) {
      const stamped = Number(call.headers["x-lendloop-timestamp"]) * 1000;
      const verified = await verifyAutomationRequest({
        secret: SECRET,
        method: "POST",
        path: AUTOMATION_PATHS.n8nEvents,
        headers: new Headers(call.headers),
        rawBody: call.body,
        nowMs: stamped,
      });
      expect(verified.ok).toBe(true);
    }
    // The first request's signature does not stand for the second timestamp.
    const crossed = await verifyAutomationRequest({
      secret: SECRET,
      method: "POST",
      path: AUTOMATION_PATHS.n8nEvents,
      headers: new Headers({ ...first.headers, "x-lendloop-timestamp": second.headers["x-lendloop-timestamp"] }),
      rawBody: first.body,
      nowMs: Number(second.headers["x-lendloop-timestamp"]) * 1000,
    });
    expect(crossed.ok).toBe(false);
  });

  it("the request is not valid as a GET, nor for any other route of the contract", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));
    await dispatch(t);
    const base = { secret: SECRET, headers: new Headers(calls[0].headers), rawBody: calls[0].body, nowMs: NOON };
    const asGet = await verifyAutomationRequest({ ...base, method: "GET", path: AUTOMATION_PATHS.n8nEvents });
    expect(asGet.ok).toBe(false);
    for (const [name, path] of Object.entries(AUTOMATION_PATHS)) {
      if (path === AUTOMATION_PATHS.n8nEvents) continue;
      const other = await verifyAutomationRequest({ ...base, method: "POST", path });
      expect(other.ok, name).toBe(false);
    }
  });

  it("a response that arrives after the lease was lost is ignored: the new holder keeps the row", async () => {
    const t = makeTest();
    await seedEvent(t);
    let reclaimed: Awaited<ReturnType<typeof claim>>["events"] = [];
    const calls = installMockN8n(async () => {
      // While the request is in flight another worker finds the lease expired and claims the row.
      setNow(NOON + 2 * DISPATCH.LEASE_MS);
      reclaimed = (await claim(t)).events;
      return new Response(null, { status: 200 });
    });

    const summary = await dispatch(t);
    expect(summary).toMatchObject({ claimed: 1, sent: 0, ignored: 1 });
    expect(calls).toHaveLength(1);
    expect(reclaimed).toHaveLength(1);
    expect(reclaimed[0]).toMatchObject({ eventId: eventIdOf(1), attemptCount: 2 });
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "delivering", attemptCount: 2, leaseToken: reclaimed[0].leaseToken });
  });
});

describe("REQ-030-AC2: a request that never answers is cut off after the request timeout", () => {
  it(
    "aborts after 10 seconds, records a timeout, and the retry carries the same body",
    async () => {
      const t = makeTest();
      await seedEvent(t);
      const seen: string[] = [];
      let aborted = false;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          (_input: unknown, init?: RequestInit) =>
            new Promise<Response>((resolve, reject) => {
              seen.push(typeof init?.body === "string" ? init.body : "");
              if (seen.length > 1) {
                resolve(new Response(null, { status: 200 }));
                return;
              }
              init?.signal?.addEventListener("abort", () => {
                aborted = true;
                reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
              });
            }),
        ),
      );

      const startedAt = performance.now();
      expect(await dispatch(t)).toMatchObject({ claimed: 1, retried: 1 });
      const elapsed = performance.now() - startedAt;
      expect(aborted).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(DISPATCH.REQUEST_TIMEOUT_MS - 100);

      const afterTimeout = await outboxRow(t);
      expect(afterTimeout).toMatchObject({ status: "pending", attemptCount: 1, lastErrorCode: "DELIVERY_TIMEOUT" });
      expect(waitOf(afterTimeout)).toBe(backoffMs(1, eventIdOf(1)));

      setNow(afterTimeout.nextAttemptAt);
      expect(await dispatch(t)).toMatchObject({ claimed: 1, sent: 1 });
      expect(seen).toHaveLength(2);
      expect(seen[1]).toBe(seen[0]);
      expect(await outboxRows(t)).toHaveLength(1);
    },
    30_000,
  );
});

describe("REQ-030-AC2, REQ-032-AC5: a stored row that does not match its payload is never sent", () => {
  it.each([
    ["the row's event id differs from the payload's", { eventId: "evt_someone_else_1" }],
    ["the row's event type differs from the payload's", { eventType: "borrow_request.approved" }],
  ])("%s", async (_name, patch) => {
    const t = makeTest();
    const id = await seedEvent(t);
    await t.run(async (ctx) => ctx.db.patch(id, patch));
    const calls = installMockN8n(respond(200));
    expect(await dispatch(t)).toMatchObject({ claimed: 1, exhausted: 1, sent: 0 });
    expect(calls).toEqual([]);
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "exhausted", lastErrorCode: "PAYLOAD_INVALID", attemptCount: 1 });
    expect(rows[0].leaseToken).toBeUndefined();
  });

  it("an invalid payload on the fifth attempt is exhausted, not retried", async () => {
    const t = makeTest();
    await seedEvent(t, { attemptCount: 4, withoutPayload: true });
    const calls = installMockN8n(respond(200));
    expect(await dispatch(t)).toMatchObject({ claimed: 1, exhausted: 1 });
    expect(calls).toEqual([]);
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 5, lastErrorCode: "PAYLOAD_INVALID" });
  });

  it("an exhausted payload failure leaves only a safe code, never the payload or a message", async () => {
    const t = makeTest();
    await seedEvent(t, { withoutPayload: true });
    installMockN8n(respond(200));
    await dispatch(t);
    const [row] = await outboxRows(t);
    expect(row.lastErrorCode).toBe("PAYLOAD_INVALID");
    expect(row.payload).toBeUndefined();
    expect(JSON.stringify(row)).not.toMatch(/Cordless|owner1|borrower1/);
  });
});

describe("missing configuration, several rows", () => {
  it.each([
    ["no secret", () => vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", "")],
    ["no address", () => vi.stubEnv("N8N_WEBHOOK_URL", "")],
  ])("with %s every claimed row is released uncounted and nothing is sent", async (_name, misconfigure) => {
    const t = makeTest();
    for (const n of [1, 2, 3]) await seedEvent(t, { n });
    const calls = installMockN8n(respond(200));
    misconfigure();

    expect(await dispatch(t)).toMatchObject({ claimed: 3, released: 3, sent: 0, exhausted: 0, retried: 0 });
    expect(calls).toEqual([]);
    for (const row of await outboxRows(t)) {
      expect(row).toMatchObject({ status: "pending", attemptCount: 0, lastErrorCode: "DELIVERY_NOT_CONFIGURED" });
      expect(row.leaseToken).toBeUndefined();
    }
  });

  it("a released row waits five minutes: one millisecond early sends nothing, then it is sent once configured", async () => {
    const t = makeTest();
    await seedEvent(t);
    const calls = installMockN8n(respond(200));
    vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", "");
    await dispatch(t);
    const { nextAttemptAt } = await outboxRow(t);

    vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", SECRET);
    setNow(nextAttemptAt - 1);
    expect(await dispatch(t)).toMatchObject({ claimed: 0 });
    expect(calls).toEqual([]);
    setNow(nextAttemptAt);
    expect(await dispatch(t)).toMatchObject({ claimed: 1, sent: 1 });
    expect(calls).toHaveLength(1);
  });

  it("the summary and the rows never contain the secret", async () => {
    const t = makeTest();
    await seedEvent(t);
    installMockN8n(respond(503));
    const summary = await dispatch(t);
    expect(JSON.stringify(summary)).not.toContain(SECRET);
    expect(JSON.stringify(await outboxRows(t))).not.toContain(SECRET);
  });
});
