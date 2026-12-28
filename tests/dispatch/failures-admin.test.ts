// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ADMIN_SUBJECT,
  ISSUER,
  MEMBER_SUBJECT,
  NOON,
  SECRET,
  anyApi,
  eventIdOf,
  freezeClock,
  makeTest,
  outboxRows,
  restoreClock,
  seedEvent,
} from "./support";

/*
 * Exhausted deliveries and workflow failures are inspectable by an admin only
 * (REQ-030-AC6, REQ-032-AC2/AC4/AC5): event id, event type, attempt count, safe
 * failure code, failure class, correlation ids and times, bounded to 200 rows, with
 * no payload and no secret.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

type Row = {
  id: string;
  eventId: string;
  eventType: string;
  attemptCount: number;
  failureCode: string | null;
  failureClass: string;
  createdAt: number;
  exhaustedAt: number;
  correlationIds: string[];
};
type WorkflowRow = {
  id: string;
  eventId: string;
  eventType: string | null;
  eventStatus: string | null;
  failureClass: string;
  errorCode: string;
  workflowId: string | null;
  executionId: string | null;
  correlationId: string | null;
  receivedAt: number;
};
type Listing = {
  exhausted: { rows: Row[]; truncated: boolean };
  workflowFailures: { rows: WorkflowRow[]; truncated: boolean };
};

const UNAUTHENTICATED = { data: { code: "UNAUTHENTICATED" } };
const FORBIDDEN = { data: { code: "FORBIDDEN" } };

async function world() {
  const t = makeTest();
  await t.run(async (ctx) => {
    await ctx.db.insert("users", { issuer: ISSUER, subject: ADMIN_SUBJECT, createdAt: NOON });
    await ctx.db.insert("users", { issuer: ISSUER, subject: MEMBER_SUBJECT, createdAt: NOON });
  });
  return {
    t,
    anonymous: t,
    admin: t.withIdentity({ issuer: ISSUER, subject: ADMIN_SUBJECT }),
    member: t.withIdentity({ issuer: ISSUER, subject: MEMBER_SUBJECT }),
    stranger: t.withIdentity({ issuer: ISSUER, subject: "user_synthetic_stranger" }),
  };
}

type World = Awaited<ReturnType<typeof world>>;
type Caller = World["admin"];

async function list(caller: Caller): Promise<Listing> {
  return (await caller.query(anyApi.admin.listDeliveryFailures, {})) as Listing;
}

async function seedFailure(t: ReturnType<typeof makeTest>, eventId: string, overrides: Record<string, unknown> = {}) {
  await t.run(async (ctx) =>
    ctx.db.insert("automationFailures", {
      eventId,
      failureClass: "permanent",
      errorCode: "WORKFLOW_ERROR",
      receivedAt: NOON,
      ...overrides,
    } as never),
  );
}

describe("who may look", () => {
  it("an anonymous caller is UNAUTHENTICATED", async () => {
    const w = await world();
    await expect(list(w.anonymous)).rejects.toMatchObject(UNAUTHENTICATED);
  });

  it("a signed-in neighbour is FORBIDDEN, with or without a user row", async () => {
    const w = await world();
    await expect(list(w.member)).rejects.toMatchObject(FORBIDDEN);
    await expect(list(w.stranger)).rejects.toMatchObject(FORBIDDEN);
  });

  it("refuses a forged role or flag argument", async () => {
    const w = await world();
    for (const args of [{ role: "admin" }, { isAdmin: true }, { status: "exhausted" }, { limit: 1000 }]) {
      await expect(w.member.query(anyApi.admin.listDeliveryFailures, args as never)).rejects.toThrow();
      await expect(w.admin.query(anyApi.admin.listDeliveryFailures, args as never)).rejects.toThrow();
    }
  });

  it("an admin sees an empty answer when nothing failed", async () => {
    const w = await world();
    expect(await list(w.admin)).toEqual({
      exhausted: { rows: [], truncated: false },
      workflowFailures: { rows: [], truncated: false },
    });
  });
});

describe("exhausted events", () => {
  it("lists only exhausted rows, with event id, type, count, code, class and times", async () => {
    const w = await world();
    await seedEvent(w.t, { n: 1, status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503", nextAttemptAt: NOON + 10, updatedAt: NOON + 10 });
    await seedEvent(w.t, { n: 2, status: "exhausted", attemptCount: 1, lastErrorCode: "HTTP_404", nextAttemptAt: NOON + 20, updatedAt: NOON + 20 });
    await seedEvent(w.t, { n: 3, status: "pending", lastErrorCode: "HTTP_503" });
    await seedEvent(w.t, { n: 4, status: "delivering", leaseToken: "held", leaseExpiresAt: NOON + 1000 });
    await seedEvent(w.t, { n: 5, status: "sent" });

    const { exhausted } = await list(w.admin);
    expect(exhausted.truncated).toBe(false);
    expect(exhausted.rows.map((row) => row.eventId)).toEqual([eventIdOf(2), eventIdOf(1)]);
    expect(exhausted.rows[1]).toMatchObject({
      eventId: eventIdOf(1),
      eventType: "borrow_request.created",
      attemptCount: 5,
      failureCode: "HTTP_503",
      failureClass: "transient",
      createdAt: NOON,
      exhaustedAt: NOON + 10,
      correlationIds: [],
    });
    expect(exhausted.rows[0]).toMatchObject({ failureCode: "HTTP_404", failureClass: "permanent", attemptCount: 1, exhaustedAt: NOON + 20 });
  });

  it("orders by when the event was exhausted, not by its last scheduled attempt time", async () => {
    const w = await world();
    // Event 1 was scheduled furthest ahead but exhausted first; event 3 was exhausted last.
    await seedEvent(w.t, { n: 1, status: "exhausted", lastErrorCode: "HTTP_503", nextAttemptAt: NOON + 9_000, updatedAt: NOON + 100 });
    await seedEvent(w.t, { n: 2, status: "exhausted", lastErrorCode: "HTTP_503", nextAttemptAt: NOON + 5_000, updatedAt: NOON + 200 });
    await seedEvent(w.t, { n: 3, status: "exhausted", lastErrorCode: "HTTP_503", nextAttemptAt: NOON + 1_000, updatedAt: NOON + 300 });
    const { exhausted } = await list(w.admin);
    expect(exhausted.rows.map((row) => row.eventId)).toEqual([eventIdOf(3), eventIdOf(2), eventIdOf(1)]);
    expect(exhausted.rows.map((row) => row.exhaustedAt)).toEqual([NOON + 300, NOON + 200, NOON + 100]);
  });

  it("the 200 row cut keeps the most recently exhausted events, whatever their attempt times", async () => {
    const w = await world();
    for (let n = 1; n <= 201; n += 1) {
      // Attempt times run the other way round, so the old order would drop the newest rows.
      await seedEvent(w.t, { n, status: "exhausted", lastErrorCode: "HTTP_503", nextAttemptAt: NOON + 1_000 - n, updatedAt: NOON + n });
    }
    const { exhausted } = await list(w.admin);
    expect(exhausted.truncated).toBe(true);
    expect(exhausted.rows).toHaveLength(200);
    expect(exhausted.rows[0].eventId).toBe(eventIdOf(201));
    expect(exhausted.rows[199].eventId).toBe(eventIdOf(2));
  });

  it("returns exactly the allowlisted fields: no payload, recipient, lease or provider data", async () => {
    const w = await world();
    await seedEvent(w.t, { status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503", providerRef: "ref-1", leaseToken: "tok-1" });
    const { exhausted } = await list(w.admin);
    expect(Object.keys(exhausted.rows[0]).sort()).toEqual(
      ["attemptCount", "correlationIds", "createdAt", "eventId", "eventType", "exhaustedAt", "failureClass", "failureCode", "id"].sort(),
    );
    const text = JSON.stringify(await list(w.admin));
    for (const leak of ["Cordless", "recipient", "owner1", "borrower1", "leaseToken", "tok-1", "providerRef", "ref-1", SECRET, "payload"]) {
      expect(text, leak).not.toContain(leak);
    }
  });

  it("joins the correlation ids that workflow failure reports carried for the event", async () => {
    const w = await world();
    await seedEvent(w.t, { n: 1, status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
    await seedEvent(w.t, { n: 2, status: "exhausted", attemptCount: 1, lastErrorCode: "HTTP_400" });
    await seedFailure(w.t, eventIdOf(1), { correlationId: "corr-a", receivedAt: NOON + 1 });
    await seedFailure(w.t, eventIdOf(1), { correlationId: "corr-b", receivedAt: NOON + 2 });
    await seedFailure(w.t, eventIdOf(1), { correlationId: "corr-a", receivedAt: NOON + 3 });
    await seedFailure(w.t, eventIdOf(1), { receivedAt: NOON + 4 });
    await seedFailure(w.t, eventIdOf(3), { correlationId: "corr-other" });

    const { exhausted } = await list(w.admin);
    const one = exhausted.rows.find((row) => row.eventId === eventIdOf(1));
    const two = exhausted.rows.find((row) => row.eventId === eventIdOf(2));
    expect(one?.correlationIds.slice().sort()).toEqual(["corr-a", "corr-b"]);
    expect(two?.correlationIds).toEqual([]);
  });

  it("is bounded to 200 rows, newest first, and says when it was cut short", async () => {
    const w = await world();
    for (let n = 1; n <= 201; n += 1) {
      await seedEvent(w.t, { n, status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503", nextAttemptAt: NOON + n, updatedAt: NOON + n });
    }
    const { exhausted } = await list(w.admin);
    expect(exhausted.rows).toHaveLength(200);
    expect(exhausted.truncated).toBe(true);
    expect(exhausted.rows[0].eventId).toBe(eventIdOf(201));
    expect(exhausted.rows[199].eventId).toBe(eventIdOf(2));
  });

  it("exactly 200 rows is not truncated", async () => {
    const w = await world();
    for (let n = 1; n <= 200; n += 1) await seedEvent(w.t, { n, status: "exhausted", lastErrorCode: "HTTP_503", nextAttemptAt: NOON + n });
    const { exhausted } = await list(w.admin);
    expect(exhausted.rows).toHaveLength(200);
    expect(exhausted.truncated).toBe(false);
  });

  it("does not list rows waiting with DELIVERY_NOT_CONFIGURED: they stay pending (dashboard only)", async () => {
    const w = await world();
    await seedEvent(w.t, { n: 1, status: "pending", lastErrorCode: "DELIVERY_NOT_CONFIGURED", nextAttemptAt: NOON + 300_000 });
    await seedEvent(w.t, { n: 2, status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
    const { exhausted } = await list(w.admin);
    expect(exhausted.rows.map((row) => row.eventId)).toEqual([eventIdOf(2)]);
    expect(JSON.stringify(await list(w.admin))).not.toContain("DELIVERY_NOT_CONFIGURED");
  });

  it("only reads: the outbox is unchanged by looking", async () => {
    const w = await world();
    await seedEvent(w.t, { status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
    const before = await outboxRows(w.t);
    await list(w.admin);
    expect(await outboxRows(w.t)).toEqual(before);
  });
});

describe("workflow failure records", () => {
  it("lists the report with its event, class, code, correlation ids and time", async () => {
    const w = await world();
    await seedEvent(w.t, { n: 1, status: "sent" });
    await seedFailure(w.t, eventIdOf(1), {
      failureClass: "transient",
      errorCode: "SMTP_TIMEOUT",
      workflowId: "wf_notify",
      executionId: "exec-77",
      correlationId: "corr-5",
      receivedAt: NOON + 5,
    });
    const { workflowFailures } = await list(w.admin);
    expect(workflowFailures.truncated).toBe(false);
    expect(workflowFailures.rows).toHaveLength(1);
    expect(workflowFailures.rows[0]).toMatchObject({
      eventId: eventIdOf(1),
      eventType: "borrow_request.created",
      eventStatus: "sent",
      failureClass: "transient",
      errorCode: "SMTP_TIMEOUT",
      workflowId: "wf_notify",
      executionId: "exec-77",
      correlationId: "corr-5",
      receivedAt: NOON + 5,
    });
  });

  it("keeps a report for an event the outbox does not know, with no event details", async () => {
    const w = await world();
    await seedFailure(w.t, "evt_unknown_1", { errorCode: "WORKFLOW_ERROR" });
    const { workflowFailures } = await list(w.admin);
    expect(workflowFailures.rows[0]).toMatchObject({
      eventId: "evt_unknown_1",
      eventType: null,
      eventStatus: null,
      workflowId: null,
      executionId: null,
      correlationId: null,
    });
  });

  it("is newest first and bounded to 200 rows", async () => {
    const w = await world();
    for (let n = 1; n <= 201; n += 1) await seedFailure(w.t, `evt_f_${n}`, { receivedAt: NOON + n });
    const { workflowFailures } = await list(w.admin);
    expect(workflowFailures.rows).toHaveLength(200);
    expect(workflowFailures.truncated).toBe(true);
    expect(workflowFailures.rows[0].eventId).toBe("evt_f_201");
    expect(workflowFailures.rows[199].eventId).toBe("evt_f_2");
  });

  it("returns exactly the allowlisted fields", async () => {
    const w = await world();
    await seedFailure(w.t, "evt_f_1", { correlationId: "corr-1" });
    const { workflowFailures } = await list(w.admin);
    expect(Object.keys(workflowFailures.rows[0]).sort()).toEqual(
      [
        "correlationId",
        "errorCode",
        "eventId",
        "eventStatus",
        "eventType",
        "executionId",
        "failureClass",
        "id",
        "receivedAt",
        "workflowId",
      ].sort(),
    );
  });
});
