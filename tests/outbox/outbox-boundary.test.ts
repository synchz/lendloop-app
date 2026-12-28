// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { anyApi, mutationGeneric } from "convex/server";
import type { DataModelFromSchemaDefinition, DocumentByName } from "convex/server";
import { v } from "convex/values";
import { describe, expect, it } from "vitest";

import { OUTBOX_EVENT_TYPES, type OutboxEventType } from "../../convex/domain/events";
import { enqueueOutboxEvent, type OutboxCtx } from "../../convex/lib/outbox";
import schema from "../../convex/schema";

/*
 * Negative and boundary cases for the insertion helper (REQ-030-AC1, foundation
 * only): repeats against rows in any delivery state, rollback with the caller,
 * time boundaries, and payload contents. Fixed clock, synthetic users.
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type RequestDoc = DocumentByName<DataModel, "borrowRequests">;
type RequestId = RequestDoc["_id"];

const NOW = Date.parse("2026-12-28T09:00:00.000Z");
const LATER = NOW + 5_000;

const STATUS_FOR: Record<OutboxEventType, RequestDoc["status"]> = {
  "borrow_request.created": "pending",
  "borrow_request.approved": "approved",
  "borrow_request.declined": "declined",
  "borrow_request.returned": "returned",
};

const harness = {
  transition: mutationGeneric({
    args: { requestId: v.id("borrowRequests"), eventType: v.string(), failAfterEnqueue: v.boolean() },
    handler: async (ctx, args) => {
      const typed = ctx as unknown as OutboxCtx;
      const eventType = args.eventType as OutboxEventType;
      await typed.db.patch(args.requestId as RequestId, { status: STATUS_FOR[eventType], updatedAt: LATER });
      const request = await typed.db.get(args.requestId as RequestId);
      if (request === null) throw new Error("missing request");
      const result = await enqueueOutboxEvent(typed, { eventType, request, now: LATER });
      if (args.failAfterEnqueue) throw new Error("simulated failure after enqueue");
      return result;
    },
  }),
  // Enqueues the same event twice in one transaction.
  twice: mutationGeneric({
    args: { requestId: v.id("borrowRequests") },
    handler: async (ctx, args) => {
      const typed = ctx as unknown as OutboxCtx;
      const request = await typed.db.get(args.requestId as RequestId);
      if (request === null) throw new Error("missing request");
      const first = await enqueueOutboxEvent(typed, { eventType: "borrow_request.created", request, now: NOW });
      const second = await enqueueOutboxEvent(typed, { eventType: "borrow_request.created", request, now: LATER });
      return { first, second };
    },
  }),
};

const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/outboxHarness.ts": async () => harness,
};

function makeTest() {
  return convexTest(schema, modules);
}
type TestHarness = ReturnType<typeof makeTest>;

async function seed(t: TestHarness, status: RequestDoc["status"] = "pending") {
  return t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", { issuer: "https://issuer.example", subject: "user_synthetic_a", createdAt: NOW });
    const borrowerId = await ctx.db.insert("users", { issuer: "https://issuer.example", subject: "user_synthetic_b", createdAt: NOW });
    const toolId = await ctx.db.insert("tools", {
      ownerId,
      name: "Step ladder",
      category: "home",
      condition: "good",
      description: "private description",
      status: "active",
      createdAt: NOW,
      updatedAt: NOW,
    });
    const requestId = await ctx.db.insert("borrowRequests", {
      toolId,
      borrowerId,
      ownerId,
      toolNameAtRequest: "Step ladder",
      categoryAtRequest: "home",
      startDate: "2026-12-30",
      endDate: "2027-01-02",
      status,
      createdAt: NOW,
      updatedAt: NOW,
    });
    return { ownerId, borrowerId, toolId, requestId };
  });
}

async function outboxRows(t: TestHarness) {
  return t.run(async (ctx) => ctx.db.query("notificationOutbox").collect());
}

async function enqueue(t: TestHarness, requestId: RequestId, eventType: OutboxEventType, now = NOW) {
  return t.run(async (ctx) => {
    const request = await ctx.db.get(requestId);
    if (request === null) throw new Error("missing request");
    return enqueueOutboxEvent(ctx, { eventType, request: { ...request, status: STATUS_FOR[eventType] }, now });
  });
}

describe("a repeat never touches an existing row, whatever its state", () => {
  it("returns an exhausted row unchanged", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    const first = await enqueue(t, requestId, "borrow_request.created");
    await t.run(async (ctx) =>
      ctx.db.patch(first.outboxId, { status: "exhausted", attemptCount: 8, lastErrorCode: "DELIVERY_FAILED" }),
    );
    const before = (await outboxRows(t))[0];

    const second = await enqueue(t, requestId, "borrow_request.created", LATER);
    expect(second).toEqual({
      inserted: false,
      outboxId: first.outboxId,
      eventId: first.eventId,
      dedupeKey: first.dedupeKey,
    });
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(before);
    expect(rows[0]).toMatchObject({ status: "exhausted", attemptCount: 8, nextAttemptAt: NOW });
  });

  it("returns a sent row unchanged, field for field", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    const first = await enqueue(t, requestId, "borrow_request.declined");
    await t.run(async (ctx) => ctx.db.patch(first.outboxId, { status: "sent", attemptCount: 1, providerRef: "ref_1" }));
    const before = (await outboxRows(t))[0];
    const second = await enqueue(t, requestId, "borrow_request.declined", LATER);
    expect(second.inserted).toBe(false);
    expect(second.outboxId).toBe(first.outboxId);
    expect((await outboxRows(t))[0]).toEqual(before);
  });

  it("keeps the stored payload when the request snapshot has changed since", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await enqueue(t, requestId, "borrow_request.created");
    const before = (await outboxRows(t))[0];
    const second = await t.run(async (ctx) => {
      const request = await ctx.db.get(requestId);
      if (request === null) throw new Error("missing request");
      return enqueueOutboxEvent(ctx, {
        eventType: "borrow_request.created",
        request: { ...request, toolNameAtRequest: "Changed name", startDate: "2027-05-01", endDate: "2027-05-02" },
        now: LATER,
      });
    });
    expect(second.inserted).toBe(false);
    expect((await outboxRows(t))[0]).toEqual(before);
  });

  it("repeats many times without adding rows", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await enqueue(t, requestId, "borrow_request.returned", NOW + attempt);
      expect(result.inserted).toBe(attempt === 0);
    }
    expect(await outboxRows(t)).toHaveLength(1);
  });

  it("a second enqueue inside the same transaction finds the first", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    const { first, second } = await t.mutation(anyApi.outboxHarness.twice, { requestId });
    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
    expect(second.outboxId).toBe(first.outboxId);
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ createdAt: NOW, nextAttemptAt: NOW });
  });
});

describe("keys across types and requests in storage", () => {
  it("all four types for two requests give eight distinct rows", async () => {
    const t = makeTest();
    const { requestId, toolId, ownerId, borrowerId } = await seed(t);
    const otherId = await t.run(async (ctx) =>
      ctx.db.insert("borrowRequests", {
        toolId,
        borrowerId,
        ownerId,
        toolNameAtRequest: "Step ladder",
        categoryAtRequest: "home",
        startDate: "2027-02-01",
        endDate: "2027-02-02",
        status: "pending",
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    for (const type of OUTBOX_EVENT_TYPES) {
      expect((await enqueue(t, requestId, type)).inserted).toBe(true);
      expect((await enqueue(t, otherId, type)).inserted).toBe(true);
    }
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map((row) => row.dedupeKey)).size).toBe(8);
    expect(new Set(rows.map((row) => row.eventId)).size).toBe(8);
    for (const row of rows) expect(row.dedupeKey.startsWith(`${row.eventType}:`)).toBe(true);
  });
});

describe("rollback with the caller", () => {
  it.each(OUTBOX_EVENT_TYPES)("leaves no row when the caller throws after %s", async (eventType) => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      t.mutation(anyApi.outboxHarness.transition, { requestId, eventType, failAfterEnqueue: true }),
    ).rejects.toThrow();
    expect(await outboxRows(t)).toHaveLength(0);
    expect(await t.run(async (ctx) => ctx.db.get(requestId))).toMatchObject({ status: "pending", updatedAt: NOW });
  });

  it("keeps an earlier event when a later transition fails", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await enqueue(t, requestId, "borrow_request.created");
    const before = await outboxRows(t);
    await expect(
      t.mutation(anyApi.outboxHarness.transition, {
        requestId,
        eventType: "borrow_request.approved",
        failAfterEnqueue: true,
      }),
    ).rejects.toThrow();
    expect(await outboxRows(t)).toEqual(before);
  });

  it("a failed attempt followed by a retry leaves exactly one row", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    const args = { requestId, eventType: "borrow_request.approved", failAfterEnqueue: true };
    await expect(t.mutation(anyApi.outboxHarness.transition, args)).rejects.toThrow();
    const retry = await t.mutation(anyApi.outboxHarness.transition, { ...args, failAfterEnqueue: false });
    expect(retry.inserted).toBe(true);
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attemptCount: 0, status: "pending", createdAt: LATER, nextAttemptAt: LATER });
  });

  it("a refused enqueue rolls back the state change made before it", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      t.mutation(anyApi.outboxHarness.transition, {
        requestId,
        eventType: "borrow_request.cancelled",
        failAfterEnqueue: false,
      }),
    ).rejects.toThrow();
    expect(await outboxRows(t)).toHaveLength(0);
    expect(await t.run(async (ctx) => ctx.db.get(requestId))).toMatchObject({ status: "pending", updatedAt: NOW });
  });
});

describe("time boundaries", () => {
  it.each([
    ["zero", 0],
    ["the last millisecond of a UTC day", Date.parse("2026-12-28T23:59:59.999Z")],
    ["the first millisecond of the next UTC day", Date.parse("2026-12-29T00:00:00.000Z")],
    ["the largest safe integer", Number.MAX_SAFE_INTEGER],
  ])("stores %s as the time of the event and the due time", async (_name, now) => {
    const t = makeTest();
    const { requestId } = await seed(t);
    expect((await enqueue(t, requestId, "borrow_request.created", now)).inserted).toBe(true);
    const [row] = await outboxRows(t);
    expect(row).toMatchObject({ createdAt: now, updatedAt: now, nextAttemptAt: now, attemptCount: 0, status: "pending" });
    expect((row.payload as { occurredAt: number }).occurredAt).toBe(now);
  });

  it.each([
    ["one past the largest safe integer", Number.MAX_SAFE_INTEGER + 1],
    ["infinity", Number.POSITIVE_INFINITY],
    ["negative infinity", Number.NEGATIVE_INFINITY],
    ["a text time", String(NOW)],
    ["null", null],
    ["undefined", undefined],
  ])("refuses %s and writes nothing", async (_name, now) => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      t.run(async (ctx) => {
        const request = await ctx.db.get(requestId);
        if (request === null) throw new Error("missing request");
        return enqueueOutboxEvent(ctx, { eventType: "borrow_request.created", request, now: now as never });
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });
});

describe("refusals write nothing", () => {
  const mismatches = OUTBOX_EVENT_TYPES.flatMap((type) =>
    (["pending", "approved", "declined", "returned"] as const)
      .filter((status) => status !== STATUS_FOR[type])
      .map((status) => [type, status] as const),
  );

  it.each(mismatches)("%s with a request that is %s", async (eventType, status) => {
    const t = makeTest();
    const { requestId } = await seed(t, status);
    await expect(
      t.run(async (ctx) => {
        const request = await ctx.db.get(requestId);
        if (request === null) throw new Error("missing request");
        return enqueueOutboxEvent(ctx, { eventType, request, now: NOW });
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });

  it.each([
    ["null", null],
    ["a string", "request"],
    ["undefined", undefined],
  ])("refuses a request that is %s", async (_name, request) => {
    const t = makeTest();
    await seed(t);
    await expect(
      t.run(async (ctx) => enqueueOutboxEvent(ctx, { eventType: "borrow_request.created", request: request as never, now: NOW })),
    ).rejects.toThrow();
    expect(await outboxRows(t)).toHaveLength(0);
  });

  it.each(["", " ", "BORROW_REQUEST.CREATED", "borrow_request.created:x", null, undefined, 7])(
    "refuses event type %j",
    async (eventType) => {
      const t = makeTest();
      const { requestId } = await seed(t);
      await expect(
        t.run(async (ctx) => {
          const request = await ctx.db.get(requestId);
          if (request === null) throw new Error("missing request");
          return enqueueOutboxEvent(ctx, { eventType: eventType as never, request, now: NOW });
        }),
      ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
      expect(await outboxRows(t)).toHaveLength(0);
    },
  );

  it.each([
    ["an unknown category", { categoryAtRequest: "toys" }],
    ["an impossible start date", { startDate: "2026-02-30" }],
    ["an end before the start", { startDate: "2027-01-03", endDate: "2027-01-02" }],
    ["an over-long tool name", { toolNameAtRequest: "x".repeat(81) }],
  ])("refuses a snapshot with %s", async (_name, patch) => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      t.run(async (ctx) => {
        const request = await ctx.db.get(requestId);
        if (request === null) throw new Error("missing request");
        return enqueueOutboxEvent(ctx, { eventType: "borrow_request.created", request: { ...request, ...patch } as never, now: NOW });
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });
});

describe("tool name snapshot is counted in code points", () => {
  const EMOJI = "\u{1F6E0}";

  it("stores a snapshot of 80 astral code points", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    const toolNameAtRequest = EMOJI.repeat(80);
    const result = await t.run(async (ctx) => {
      const request = await ctx.db.get(requestId);
      if (request === null) throw new Error("missing request");
      return enqueueOutboxEvent(ctx, {
        eventType: "borrow_request.created",
        request: { ...request, toolNameAtRequest },
        now: NOW,
      });
    });
    expect(result.inserted).toBe(true);
    const [row] = await outboxRows(t);
    expect(row.payload).toMatchObject({ request: { toolName: toolNameAtRequest } });
  });

  it("refuses a snapshot of 81 astral code points and writes nothing", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      t.run(async (ctx) => {
        const request = await ctx.db.get(requestId);
        if (request === null) throw new Error("missing request");
        return enqueueOutboxEvent(ctx, {
          eventType: "borrow_request.created",
          request: { ...request, toolNameAtRequest: EMOJI.repeat(81) },
          now: NOW,
        });
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });
});

describe("stored payload agrees with the row", () => {
  it.each(OUTBOX_EVENT_TYPES)("for %s: status, role, keys and event type match", async (eventType) => {
    const t = makeTest();
    const { requestId, ownerId, borrowerId } = await seed(t);
    await enqueue(t, requestId, eventType);
    const [row] = await outboxRows(t);
    const payload = row.payload as {
      eventId: string;
      eventType: string;
      idempotencyKey: string;
      request: { id: string; status: string };
      recipient: { userId: string; role: string };
    };
    const toLender = eventType === "borrow_request.created" || eventType === "borrow_request.returned";
    expect(payload.request.status).toBe(STATUS_FOR[eventType]);
    expect(payload.eventType).toBe(row.eventType);
    expect(payload.eventId).toBe(row.eventId);
    expect(payload.idempotencyKey).toBe(row.dedupeKey);
    expect(payload.request.id).toBe(row.entityId);
    expect(payload.recipient).toEqual(
      toLender ? { userId: ownerId, role: "lender" } : { userId: borrowerId, role: "borrower" },
    );
  });

  it("never stores fields that are on the request document but not in the contract", async () => {
    const t = makeTest();
    const { requestId, ownerId, toolId } = await seed(t);
    await t.run(async (ctx) => {
      const request = await ctx.db.get(requestId);
      if (request === null) throw new Error("missing request");
      return enqueueOutboxEvent(ctx, {
        eventType: "borrow_request.created",
        request: { ...request, email: "someone@example.test", description: "private description", condition: "good" } as never,
        now: NOW,
      });
    });
    const [row] = await outboxRows(t);
    const json = JSON.stringify(row.payload);
    expect(json).not.toMatch(/email|example\.test|description|condition|private|toolId|ownerId|borrowerId/i);
    expect(json).not.toContain(toolId);
    expect(Object.keys(row.payload as object).sort()).toEqual([
      "eventId",
      "eventType",
      "idempotencyKey",
      "occurredAt",
      "recipient",
      "request",
      "schemaVersion",
    ]);
    // The lender is referenced once, as the recipient, and nowhere else.
    expect(json.split(ownerId)).toHaveLength(2);
  });

  it("does not use the tool's current data, only the snapshot on the request", async () => {
    const t = makeTest();
    const { requestId, toolId } = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(toolId, { name: "Renamed", category: "garden" }));
    await enqueue(t, requestId, "borrow_request.created");
    const [row] = await outboxRows(t);
    expect(row.payload).toMatchObject({ request: { toolName: "Step ladder", category: "home" } });
  });
});
