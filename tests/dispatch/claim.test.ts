// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { backoffMs } from "../../convex/domain/dispatch";
import {
  NOON,
  anyApi,
  claim,
  complete,
  eventIdOf,
  expectWithinTick,
  freezeClock,
  makeTest,
  outboxRow,
  outboxRows,
  restoreClock,
  seedEvent,
  setNow,
} from "./support";

/*
 * Bounded claim and lease (REQ-030-AC5, REQ-033-AC1/AC4): a claim takes at most
 * ten due rows at once, holds each for 120 seconds under a fresh opaque token,
 * counts the attempt, and an expired lease can be claimed again without a new
 * event or a reset count. Only the holder of the current token can finish a row.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const LEASE_MS = 120_000;
const TOKEN = /^[0-9a-f]{64}$/;

describe("claiming due rows", () => {
  it("takes a due pending row: delivering, owner, fresh token, 120 second lease, one attempt", async () => {
    const t = makeTest();
    await seedEvent(t);
    const result = await claim(t);

    expect(result.events).toHaveLength(1);
    const [event] = result.events;
    expect(event).toMatchObject({ eventId: eventIdOf(1), eventType: "borrow_request.created", attemptCount: 1 });
    expect(event.leaseToken).toMatch(TOKEN);
    expect(event.payload).toMatchObject({ eventId: eventIdOf(1), idempotencyKey: "borrow_request.created:req1" });

    const row = await outboxRow(t);
    expect(row).toMatchObject({
      status: "delivering",
      leaseOwner: "outbox-dispatcher",
      leaseToken: event.leaseToken,
      attemptCount: 1,
    });
    expectWithinTick(row.updatedAt, NOON);
    expectWithinTick(row.leaseExpiresAt, NOON + LEASE_MS);
    // The lease is exactly 120 seconds from the moment of the claim.
    expect((row.leaseExpiresAt as number) - row.updatedAt).toBe(LEASE_MS);
  });

  it("does not take a row that is not due yet, and takes it once it is", async () => {
    const t = makeTest();
    await seedEvent(t, { nextAttemptAt: NOON + 1 });
    expect((await claim(t)).events).toEqual([]);
    expect((await outboxRow(t)).status).toBe("pending");
    setNow(NOON + 1);
    expect((await claim(t)).events).toHaveLength(1);
  });

  it("never takes a sent or exhausted row", async () => {
    const t = makeTest();
    await seedEvent(t, { n: 1, status: "sent" });
    await seedEvent(t, { n: 2, status: "exhausted", lastErrorCode: "HTTP_400" });
    const before = await outboxRows(t);
    const result = await claim(t);
    expect(result).toEqual({ events: [], moreDue: false });
    expect(await outboxRows(t)).toEqual(before);
  });

  it("gives every row its own token", async () => {
    const t = makeTest();
    for (const n of [1, 2, 3]) await seedEvent(t, { n });
    const tokens = (await claim(t)).events.map((event) => event.leaseToken);
    expect(new Set(tokens).size).toBe(3);
    for (const token of tokens) expect(token).toMatch(TOKEN);
  });

  it("takes rows in the order they became due", async () => {
    const t = makeTest();
    await seedEvent(t, { n: 1, nextAttemptAt: NOON - 10 });
    await seedEvent(t, { n: 2, nextAttemptAt: NOON - 30 });
    await seedEvent(t, { n: 3, nextAttemptAt: NOON - 20 });
    expect((await claim(t)).events.map((event) => event.eventId)).toEqual([eventIdOf(2), eventIdOf(3), eventIdOf(1)]);
  });
});

describe("REQ-030-AC5: the claim is bounded", () => {
  it("takes at most ten rows, says more are due, and the next claim takes the rest", async () => {
    const t = makeTest();
    for (let n = 1; n <= 12; n += 1) await seedEvent(t, { n });

    const first = await claim(t);
    expect(first.events).toHaveLength(10);
    expect(first.moreDue).toBe(true);
    expect((await outboxRows(t)).filter((row) => row.status === "delivering")).toHaveLength(10);

    const second = await claim(t);
    expect(second.events).toHaveLength(2);
    expect(second.moreDue).toBe(false);
    const claimed = new Set([...first.events, ...second.events].map((event) => event.eventId));
    expect(claimed.size).toBe(12);

    expect(await claim(t)).toEqual({ events: [], moreDue: false });
  });

  it("an exact batch of ten leaves nothing more due", async () => {
    const t = makeTest();
    for (let n = 1; n <= 10; n += 1) await seedEvent(t, { n });
    expect(await claim(t)).toMatchObject({ moreDue: false });
  });

  it("counts pending and expired rows together against the same limit", async () => {
    const t = makeTest();
    for (let n = 1; n <= 8; n += 1) await seedEvent(t, { n });
    for (let n = 9; n <= 14; n += 1) {
      await seedEvent(t, { n, status: "delivering", attemptCount: 1, leaseToken: `old${n}`, leaseExpiresAt: NOON - 1 });
    }
    const result = await claim(t);
    expect(result.events).toHaveLength(10);
    expect(result.moreDue).toBe(true);
  });
});

describe("REQ-033-AC4: an expired lease is reclaimed without a new event", () => {
  it("does not take a row whose lease is still running", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "delivering", attemptCount: 1, leaseToken: "held", leaseExpiresAt: NOON + 1 });
    expect((await claim(t)).events).toEqual([]);
    expect((await outboxRow(t)).leaseToken).toBe("held");
  });

  it("takes it at the instant the lease expires", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "delivering", attemptCount: 1, leaseToken: "held", leaseExpiresAt: NOON });
    const result = await claim(t);
    expect(result.events).toHaveLength(1);
    expect(result.events[0].leaseToken).not.toBe("held");
  });

  it("keeps the event and its count: the count goes up and is never reset", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "delivering", attemptCount: 2, leaseToken: "crashed", leaseExpiresAt: NOON - 1 });
    const before = await outboxRows(t);

    const result = await claim(t);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ eventId: eventIdOf(1), attemptCount: 3 });

    const after = await outboxRows(t);
    expect(after).toHaveLength(1);
    expect(after[0]._id).toBe(before[0]._id);
    expect(after[0]).toMatchObject({
      eventId: before[0].eventId,
      dedupeKey: before[0].dedupeKey,
      status: "delivering",
      attemptCount: 3,
    });
    expectWithinTick(after[0].leaseExpiresAt, NOON + LEASE_MS);
    expect((after[0].leaseExpiresAt as number) - after[0].updatedAt).toBe(LEASE_MS);
    expect(after[0].leaseToken).toBe(result.events[0].leaseToken);
    expect(after[0].leaseToken).not.toBe("crashed");
  });

  it("a row whose fifth attempt never reported back is exhausted, not tried a sixth time", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "delivering", attemptCount: 5, leaseToken: "crashed", leaseExpiresAt: NOON - 1 });
    const result = await claim(t);
    expect(result.events).toEqual([]);
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "exhausted", attemptCount: 5, lastErrorCode: "LEASE_EXPIRED" });
    expect(row.leaseToken).toBeUndefined();
    expect(row.leaseOwner).toBeUndefined();
    expect(row.leaseExpiresAt).toBeUndefined();
  });
});

describe("REQ-033-AC1: only the holder of the current token can finish a row", () => {
  async function claimed() {
    const t = makeTest();
    await seedEvent(t);
    const { events } = await claim(t);
    return { t, event: events[0] };
  }

  it("marks the row sent and clears the lease", async () => {
    const { t, event } = await claimed();
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "sent" })).toBe("sent");
    const row = await outboxRow(t);
    expect(row.status).toBe("sent");
    expect([row.leaseOwner, row.leaseToken, row.leaseExpiresAt]).toEqual([undefined, undefined, undefined]);
    expect(row.attemptCount).toBe(1);
  });

  it("ignores a result with the wrong token and changes nothing", async () => {
    const { t, event } = await claimed();
    const before = await outboxRows(t);
    for (const result of [{ kind: "sent" }, { kind: "retry", code: "HTTP_503" }, { kind: "permanent", code: "HTTP_400" }, { kind: "unconfigured" }]) {
      expect(await complete(t, event.outboxId, "f".repeat(64), result)).toBe("ignored");
    }
    expect(await outboxRows(t)).toEqual(before);
  });

  it("ignores a late result from an old lease after the row was claimed again", async () => {
    const { t, event: old } = await claimed();
    setNow(NOON + LEASE_MS);
    const { events } = await claim(t);
    const current = events[0];
    expect(current.leaseToken).not.toBe(old.leaseToken);

    expect(await complete(t, old.outboxId, old.leaseToken, { kind: "sent" })).toBe("ignored");
    expect(await outboxRow(t)).toMatchObject({ status: "delivering", leaseToken: current.leaseToken, attemptCount: 2 });

    expect(await complete(t, current.outboxId, current.leaseToken, { kind: "sent" })).toBe("sent");
    expect((await outboxRow(t)).status).toBe("sent");
  });

  it("ignores a result for a row that is no longer delivering", async () => {
    const { t, event } = await claimed();
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "sent" })).toBe("sent");
    const before = await outboxRows(t);
    // The same token again, and a failure after success: neither moves a terminal row.
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "sent" })).toBe("ignored");
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "permanent", code: "HTTP_400" })).toBe("ignored");
    expect(await outboxRows(t)).toEqual(before);
  });

  it("accepts a result after the lease expired if nobody else has claimed the row", async () => {
    const { t, event } = await claimed();
    setNow(NOON + LEASE_MS + 5_000);
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "sent" })).toBe("sent");
  });

  it("ignores a result for a row that does not exist", async () => {
    const { t, event } = await claimed();
    await t.run(async (ctx) => ctx.db.delete(event.outboxId as never));
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "sent" })).toBe("ignored");
  });
});

describe("what a finished attempt leaves on the row", () => {
  async function claimed(attemptCount = 0) {
    const t = makeTest();
    await seedEvent(t, { attemptCount });
    const { events } = await claim(t);
    return { t, event: events[0] };
  }

  it("a retryable failure returns the row to pending with a delayed next attempt and no lease", async () => {
    const { t, event } = await claimed();
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "retry", code: "HTTP_503" })).toBe("pending");
    const row = await outboxRow(t);
    expect(row).toMatchObject({
      status: "pending",
      attemptCount: 1,
      lastErrorCode: "HTTP_503",
    });
    expectWithinTick(row.nextAttemptAt, NOON + backoffMs(1, eventIdOf(1)));
    expect(row.nextAttemptAt - row.updatedAt).toBe(backoffMs(1, eventIdOf(1)));
    expect([row.leaseOwner, row.leaseToken, row.leaseExpiresAt]).toEqual([undefined, undefined, undefined]);
    // It is not claimable until the wait has passed.
    expect((await claim(t)).events).toEqual([]);
    setNow(row.nextAttemptAt);
    expect((await claim(t)).events).toHaveLength(1);
  });

  it("honours a Retry-After of five minutes", async () => {
    const { t, event } = await claimed();
    await complete(t, event.outboxId, event.leaseToken, { kind: "retry", code: "HTTP_429", retryAfterMs: 300_000 });
    const row = await outboxRow(t);
    expectWithinTick(row.nextAttemptAt, NOON + 300_000);
    expect(row.nextAttemptAt - row.updatedAt).toBe(300_000);
  });

  it("caps Retry-After at 60 minutes", async () => {
    const { t, event } = await claimed();
    await complete(t, event.outboxId, event.leaseToken, { kind: "retry", code: "HTTP_429", retryAfterMs: 86_400_000 });
    const row = await outboxRow(t);
    expectWithinTick(row.nextAttemptAt, NOON + 3_600_000);
    expect(row.nextAttemptAt - row.updatedAt).toBe(3_600_000);
  });

  it("a permanent failure exhausts the row at once with a safe code", async () => {
    const { t, event } = await claimed();
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "permanent", code: "HTTP_404" })).toBe("exhausted");
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "exhausted", attemptCount: 1, lastErrorCode: "HTTP_404" });
    expect([row.leaseOwner, row.leaseToken, row.leaseExpiresAt]).toEqual([undefined, undefined, undefined]);
  });

  it("a retryable failure on the fifth attempt exhausts the row", async () => {
    const { t, event } = await claimed(4);
    expect(event.attemptCount).toBe(5);
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "retry", code: "HTTP_503" })).toBe("exhausted");
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
  });

  it("a missing configuration releases the row without counting the attempt", async () => {
    const { t, event } = await claimed();
    expect(await complete(t, event.outboxId, event.leaseToken, { kind: "unconfigured" })).toBe("pending");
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

  it("stores only a stable code, never free text", async () => {
    const { t, event } = await claimed();
    await complete(t, event.outboxId, event.leaseToken, { kind: "retry", code: "connect ECONNREFUSED 10.0.0.1:5678" });
    expect((await outboxRow(t)).lastErrorCode).toBe("DELIVERY_FAILED");
  });
});

describe("REQ-023-AC1: the internal functions check their own arguments", () => {
  it("refuse an unknown key or a result of another shape", async () => {
    const t = makeTest();
    await seedEvent(t);
    const { events } = await claim(t);
    const { outboxId, leaseToken } = events[0];
    const before = await outboxRows(t);
    const calls: Array<Record<string, unknown>> = [
      { outboxId, leaseToken, result: { kind: "sent", extra: 1 } },
      { outboxId, leaseToken, result: { kind: "retry" } },
      { outboxId, leaseToken, result: { kind: "retry", code: 5 } },
      { outboxId, leaseToken, result: { kind: "shrug" } },
      { outboxId, leaseToken, result: { kind: "sent" }, status: "sent" },
      { outboxId, result: { kind: "sent" } },
    ];
    for (const args of calls) {
      await expect(t.mutation(anyApi.automation.completeDelivery, args as never)).rejects.toThrow();
    }
    await expect(t.mutation(anyApi.automation.claimBatch, { limit: 1000 } as never)).rejects.toThrow();
    expect(await outboxRows(t)).toEqual(before);
  });
});
