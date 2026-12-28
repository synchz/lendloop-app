// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  NOON,
  claim,
  complete,
  eventIdOf,
  freezeClock,
  makeTest,
  outboxRow,
  outboxRows,
  restoreClock,
  seedEvent,
  setNow,
} from "./support";

/*
 * Edge cases for the claim and the lease (REQ-030-AC5, REQ-033-AC1, REQ-033-AC4).
 *
 * convex-test runs each transaction at max(clock, last commit + 1 ms), so rows are
 * seeded before the clock is moved, and every boundary is read from the stored
 * leaseExpiresAt instead of being computed from NOON.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const RETRY = { kind: "retry", code: "HTTP_503" } as const;
const ALL_RESULTS: Array<Record<string, unknown>> = [
  { kind: "sent" },
  { kind: "retry", code: "HTTP_503" },
  { kind: "retry", code: "HTTP_429", retryAfterMs: 60_000 },
  { kind: "permanent", code: "HTTP_400" },
  { kind: "unconfigured" },
];

describe("REQ-033-AC1: two claims never return the same row while the lease is valid", () => {
  it("a second claim returns nothing and leaves the first holder's token in place", async () => {
    const t = makeTest();
    await seedEvent(t);
    const first = await claim(t);
    expect(first.events).toHaveLength(1);

    const second = await claim(t);
    expect(second).toEqual({ events: [], moreDue: false });
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "delivering", attemptCount: 1, leaseToken: first.events[0].leaseToken });
  });

  it("the row is not claimable one millisecond before the lease expires, and is claimable at the expiry", async () => {
    const t = makeTest();
    await seedEvent(t);
    const first = await claim(t);
    const expiresAt = (await outboxRow(t)).leaseExpiresAt as number;

    setNow(expiresAt - 1);
    expect(await claim(t)).toEqual({ events: [], moreDue: false });
    expect((await outboxRow(t)).leaseToken).toBe(first.events[0].leaseToken);

    setNow(expiresAt);
    const again = await claim(t);
    expect(again.events).toHaveLength(1);
    expect(again.events[0]).toMatchObject({ eventId: eventIdOf(1), attemptCount: 2 });
    expect(again.events[0].leaseToken).not.toBe(first.events[0].leaseToken);
  });

  it("many claims in a row hand each due row out exactly once", async () => {
    const t = makeTest();
    for (let n = 1; n <= 4; n += 1) await seedEvent(t, { n });
    const handedOut: string[] = [];
    for (let round = 0; round < 5; round += 1) {
      handedOut.push(...(await claim(t)).events.map((event) => event.eventId));
    }
    expect(handedOut.slice().sort()).toEqual([1, 2, 3, 4].map(eventIdOf).sort());
  });
});

describe("REQ-030-AC5: which rows a claim takes", () => {
  it("takes expired leases before pending rows when the batch is full", async () => {
    const t = makeTest();
    for (let n = 1; n <= 3; n += 1) await seedEvent(t, { n });
    for (let n = 4; n <= 13; n += 1) {
      await seedEvent(t, { n, status: "delivering", attemptCount: 1, leaseToken: `old${n}`, leaseExpiresAt: NOON - 1 });
    }
    const result = await claim(t);
    expect(result.events).toHaveLength(10);
    expect(result.moreDue).toBe(true);
    const claimedIds = new Set(result.events.map((event) => event.eventId));
    for (let n = 4; n <= 13; n += 1) expect(claimedIds.has(eventIdOf(n)), `expired row ${n}`).toBe(true);
    for (let n = 1; n <= 3; n += 1) expect(await outboxRow(t, n)).toMatchObject({ status: "pending", attemptCount: 0 });
  });

  it("a full batch with only not-yet-due work behind it says nothing more is due", async () => {
    const t = makeTest();
    for (let n = 1; n <= 10; n += 1) await seedEvent(t, { n });
    await seedEvent(t, { n: 11, nextAttemptAt: NOON + 60_000 });
    await seedEvent(t, { n: 12, status: "delivering", attemptCount: 1, leaseToken: "live", leaseExpiresAt: NOON + 60_000 });
    const result = await claim(t);
    expect(result.events).toHaveLength(10);
    expect(result.moreDue).toBe(false);
  });

  it("leaves sent, exhausted, live and not-yet-due rows byte for byte as they were", async () => {
    const t = makeTest();
    await seedEvent(t, { n: 1, status: "sent", providerRef: "ref-1" });
    await seedEvent(t, { n: 2, status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
    await seedEvent(t, { n: 3, status: "delivering", attemptCount: 2, leaseToken: "live", leaseExpiresAt: NOON + 1_000 });
    await seedEvent(t, { n: 4, nextAttemptAt: NOON + 1_000 });
    await seedEvent(t, { n: 5 });
    const before = await outboxRows(t);

    const result = await claim(t);
    expect(result.events.map((event) => event.eventId)).toEqual([eventIdOf(5)]);
    const after = await outboxRows(t);
    for (const n of [1, 2, 3, 4]) {
      const id = eventIdOf(n);
      expect(after.find((row) => row.eventId === id), `row ${n}`).toEqual(before.find((row) => row.eventId === id));
    }
  });

  it("an expired lease on the fourth attempt is claimed as the fifth and then exhausts on a retryable failure", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "delivering", attemptCount: 4, leaseToken: "crashed", leaseExpiresAt: NOON - 1 });
    const { events } = await claim(t);
    expect(events).toHaveLength(1);
    expect(events[0].attemptCount).toBe(5);
    expect(await complete(t, events[0].outboxId, events[0].leaseToken, RETRY)).toBe("exhausted");
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
  });

  it("every claim counts one attempt and the fifth failure exhausts: five claims, one row, one event id", async () => {
    const t = makeTest();
    await seedEvent(t);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const { events } = await claim(t);
      expect(events, `attempt ${attempt}`).toHaveLength(1);
      expect(events[0]).toMatchObject({ eventId: eventIdOf(1), attemptCount: attempt });
      const status = await complete(t, events[0].outboxId, events[0].leaseToken, RETRY);
      expect(status).toBe(attempt < 5 ? "pending" : "exhausted");
      if (attempt < 5) setNow((await outboxRow(t)).nextAttemptAt);
    }
    setNow(NOON + 30 * 24 * 3_600_000);
    expect((await claim(t)).events).toEqual([]);
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ eventId: eventIdOf(1), status: "exhausted", attemptCount: 5 });
  });

  it("a permanent failure on the third attempt exhausts at once", async () => {
    const t = makeTest();
    await seedEvent(t, { attemptCount: 2 });
    const { events } = await claim(t);
    expect(events[0].attemptCount).toBe(3);
    expect(await complete(t, events[0].outboxId, events[0].leaseToken, { kind: "permanent", code: "HTTP_422" })).toBe("exhausted");
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 3, lastErrorCode: "HTTP_422" });
  });
});

describe("REQ-033-AC1/AC4: a result from a superseded or foreign lease changes nothing", () => {
  it.each(ALL_RESULTS.map((result) => [String(result.kind), result] as const))(
    "a late %s result from the old lease is ignored after the row was claimed again",
    async (_name, result) => {
      const t = makeTest();
      await seedEvent(t);
      const old = (await claim(t)).events[0];
      const expiresAt = (await outboxRow(t)).leaseExpiresAt as number;
      setNow(expiresAt);
      const current = (await claim(t)).events[0];
      expect(current.leaseToken).not.toBe(old.leaseToken);
      const before = await outboxRows(t);

      expect(await complete(t, old.outboxId, old.leaseToken, result)).toBe("ignored");
      expect(await outboxRows(t)).toEqual(before);
      // The current holder still finishes the row, and the count was not reset.
      expect(await complete(t, current.outboxId, current.leaseToken, { kind: "sent" })).toBe("sent");
      expect(await outboxRow(t)).toMatchObject({ status: "sent", attemptCount: 2 });
    },
  );

  it("the token of one row cannot finish another row", async () => {
    const t = makeTest();
    await seedEvent(t, { n: 1 });
    await seedEvent(t, { n: 2 });
    const { events } = await claim(t);
    const [a, b] = events;
    const before = await outboxRows(t);
    expect(await complete(t, a.outboxId, b.leaseToken, { kind: "sent" })).toBe("ignored");
    expect(await complete(t, b.outboxId, a.leaseToken, { kind: "permanent", code: "HTTP_400" })).toBe("ignored");
    expect(await outboxRows(t)).toEqual(before);
  });

  it("a pending row cannot be finished, whatever token is offered", async () => {
    const t = makeTest();
    const id = await seedEvent(t);
    const before = await outboxRows(t);
    for (const token of ["", "undefined", "null", "f".repeat(64)]) {
      expect(await complete(t, id, token, { kind: "sent" }), `token ${JSON.stringify(token)}`).toBe("ignored");
    }
    expect(await outboxRows(t)).toEqual(before);
  });

  it("an exhausted row (by lease expiry) cannot be finished with its old token", async () => {
    const t = makeTest();
    const id = await seedEvent(t, { status: "delivering", attemptCount: 5, leaseToken: "crashed", leaseExpiresAt: NOON - 1 });
    expect((await claim(t)).events).toEqual([]);
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", lastErrorCode: "LEASE_EXPIRED" });
    const before = await outboxRows(t);
    expect(await complete(t, id, "crashed", { kind: "sent" })).toBe("ignored");
    expect(await outboxRows(t)).toEqual(before);
  });
});
