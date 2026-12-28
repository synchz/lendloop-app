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
 * Outbox insertion (REQ-030-AC1, foundation only): the event row is written in
 * the caller's own transaction, once per transition, with a strict payload.
 * Fixed clock value, synthetic users, no contact data.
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

/*
 * A stand-in for a lifecycle mutation: it changes the request, enqueues the
 * event and can then fail, so a test can see that both writes stand or fall
 * together. It exists only in this test file.
 */
const harness = {
  transition: mutationGeneric({
    args: { requestId: v.id("borrowRequests"), eventType: v.string(), failAfterEnqueue: v.boolean() },
    handler: async (ctx, args) => {
      const typed = ctx as unknown as OutboxCtx;
      const eventType = args.eventType as OutboxEventType;
      await typed.db.patch(args.requestId as RequestId, { status: STATUS_FOR[eventType], updatedAt: LATER });
      // The helper loads the stored row itself, so it sees the patch above.
      const result = await enqueueOutboxEvent(typed, {
        eventType,
        requestId: args.requestId as RequestId,
        now: LATER,
      });
      if (args.failAfterEnqueue) throw new Error("simulated failure after enqueue");
      return result;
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
      description: "",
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

// Moves the stored row to the status the event describes, as a lifecycle
// mutation would, then enqueues by id in the same transaction.
async function enqueue(t: TestHarness, requestId: RequestId, eventType: OutboxEventType, now = NOW) {
  return t.run(async (ctx) => {
    await ctx.db.patch(requestId, { status: STATUS_FOR[eventType] });
    return enqueueOutboxEvent(ctx, { eventType, requestId, now });
  });
}

describe("enqueueOutboxEvent inserts a durable pending row", () => {
  it.each(OUTBOX_EVENT_TYPES)("for %s", async (eventType) => {
    const t = makeTest();
    const { requestId, ownerId, borrowerId } = await seed(t);
    const result = await enqueue(t, requestId, eventType);
    expect(result.inserted).toBe(true);

    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    const recipientId = eventType === "borrow_request.created" || eventType === "borrow_request.returned" ? ownerId : borrowerId;
    const role = recipientId === ownerId ? "lender" : "borrower";
    expect(row).toMatchObject({
      eventType,
      entityId: requestId,
      dedupeKey: `${eventType}:${requestId}`,
      eventId: `evt_${eventType.replace(".", "_")}_${requestId}`,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(row.payload).toEqual({
      schemaVersion: 1,
      eventId: row.eventId,
      eventType,
      occurredAt: NOW,
      request: {
        id: requestId,
        toolName: "Step ladder",
        category: "home",
        startDate: "2026-12-30",
        endDate: "2027-01-02",
        status: STATUS_FOR[eventType],
      },
      recipient: { userId: recipientId, role },
      idempotencyKey: row.dedupeKey,
    });
    expect(result).toMatchObject({ outboxId: row._id, eventId: row.eventId, dedupeKey: row.dedupeKey });
  });

  it("leaves lease, error and provider fields unset", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await enqueue(t, requestId, "borrow_request.created");
    const [row] = await outboxRows(t);
    for (const field of ["lastErrorCode", "providerRef", "leaseOwner", "leaseToken", "leaseExpiresAt"]) {
      expect(row).not.toHaveProperty(field);
    }
  });

  it("is due immediately: found by status and next attempt time", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await enqueue(t, requestId, "borrow_request.created");
    const due = await t.run(async (ctx) =>
      ctx.db
        .query("notificationOutbox")
        .withIndex("by_status_nextAttemptAt", (q) => q.eq("status", "pending").lte("nextAttemptAt", NOW))
        .collect(),
    );
    expect(due).toHaveLength(1);
  });

  it("stores no contact data, owner id or borrower id outside the recipient reference", async () => {
    const t = makeTest();
    const { requestId, ownerId, borrowerId } = await seed(t);
    await enqueue(t, requestId, "borrow_request.approved");
    const [row] = await outboxRows(t);
    const json = JSON.stringify(row);
    expect(json).not.toMatch(/email|phone|address|ownerId|borrowerId|subject|issuer/i);
    expect(json).not.toContain(ownerId);
    expect(json).toContain(borrowerId);
  });
});

describe("duplicate dedupe key", () => {
  it("does not insert a second row and returns the first", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    const first = await enqueue(t, requestId, "borrow_request.created");
    const second = await enqueue(t, requestId, "borrow_request.created", LATER);
    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
    expect(second.outboxId).toBe(first.outboxId);
    expect(second.eventId).toBe(first.eventId);

    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    // The first row is untouched by the repeat.
    expect(rows[0]).toMatchObject({ createdAt: NOW, updatedAt: NOW, nextAttemptAt: NOW });
    expect((rows[0].payload as { occurredAt: number }).occurredAt).toBe(NOW);
  });

  it("does not reset a row that is already being delivered or sent", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    const first = await enqueue(t, requestId, "borrow_request.created");
    await t.run(async (ctx) => ctx.db.patch(first.outboxId, { status: "sent", attemptCount: 2, providerRef: "ref_1" }));
    const second = await enqueue(t, requestId, "borrow_request.created", LATER);
    expect(second.inserted).toBe(false);
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "sent", attemptCount: 2, providerRef: "ref_1" });
  });

  it("allows different event types and different requests", async () => {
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
    await enqueue(t, requestId, "borrow_request.created");
    await enqueue(t, requestId, "borrow_request.approved");
    await enqueue(t, otherId, "borrow_request.created");
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => row.dedupeKey)).size).toBe(3);
    expect(new Set(rows.map((row) => row.eventId)).size).toBe(3);
  });
});

describe("refusals write nothing", () => {
  it("rejects a request whose status does not match the event", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      // The stored row is still pending, so an "approved" event is not valid yet.
      t.run(async (ctx) => enqueueOutboxEvent(ctx, { eventType: "borrow_request.approved", requestId, now: NOW })),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });

  it.each([
    ["an unknown event type", { eventType: "borrow_request.cancelled" }],
    ["a listing removal event", { eventType: "tool.removed" }],
    ["a fractional time", { now: NOW + 0.5 }],
    ["a negative time", { now: -1 }],
    ["a NaN time", { now: Number.NaN }],
  ])("rejects %s", async (_name, patch) => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      t.run(async (ctx) =>
        enqueueOutboxEvent(ctx, { eventType: "borrow_request.created", requestId, now: NOW, ...patch } as never),
      ),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });

  it("rejects a stored snapshot that breaks the payload contract", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      t.run(async (ctx) => {
        await ctx.db.patch(requestId, { toolNameAtRequest: "" });
        return enqueueOutboxEvent(ctx, { eventType: "borrow_request.created", requestId, now: NOW });
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });

  it("refuses a request row that does not exist", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await t.run(async (ctx) => ctx.db.delete(requestId));
    await expect(
      t.run(async (ctx) => enqueueOutboxEvent(ctx, { eventType: "borrow_request.created", requestId, now: NOW })),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });

  it("refuses an id that belongs to another table", async () => {
    const t = makeTest();
    const { toolId } = await seed(t);
    await expect(
      t.run(async (ctx) =>
        enqueueOutboxEvent(ctx, { eventType: "borrow_request.created", requestId: toolId as never, now: NOW }),
      ),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });
});

describe("the event is built only from the stored row", () => {
  it("ignores request values, parties and status that differ from the stored row", async () => {
    const t = makeTest();
    const { requestId, ownerId, borrowerId } = await seed(t);
    const forged = {
      id: "forged_request_id",
      toolName: "Forged tool",
      category: "garden",
      startDate: "2030-01-01",
      endDate: "2030-01-02",
      status: "approved",
    };
    await t.run(async (ctx) =>
      enqueueOutboxEvent(ctx, {
        eventType: "borrow_request.created",
        requestId,
        now: NOW,
        // None of these is part of the input; each must be ignored.
        request: forged,
        toolName: "Forged tool",
        parties: { ownerId: borrowerId, borrowerId: ownerId },
        recipient: { userId: borrowerId, role: "borrower" },
        status: "approved",
      } as never),
    );
    const [row] = await outboxRows(t);
    expect(row.entityId).toBe(requestId);
    expect(row.payload).toEqual({
      schemaVersion: 1,
      eventId: row.eventId,
      eventType: "borrow_request.created",
      occurredAt: NOW,
      request: {
        id: requestId,
        toolName: "Step ladder",
        category: "home",
        startDate: "2026-12-30",
        endDate: "2027-01-02",
        status: "pending",
      },
      recipient: { userId: ownerId, role: "lender" },
      idempotencyKey: row.dedupeKey,
    });
    expect(JSON.stringify(row)).not.toMatch(/forged|Forged|2030/);
  });

  it("is not satisfied by a status that only the caller claims", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      t.run(async (ctx) =>
        enqueueOutboxEvent(ctx, {
          eventType: "borrow_request.approved",
          requestId,
          now: NOW,
          request: { status: "approved" },
        } as never),
      ),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await outboxRows(t)).toHaveLength(0);
  });
});

describe("storage rejects a payload outside the allowlist", () => {
  async function insertWithPayload(t: TestHarness, mutate: (payload: Record<string, unknown>) => void) {
    const { requestId, ownerId } = await seed(t);
    await enqueue(t, requestId, "borrow_request.created");
    const [row] = await outboxRows(t);
    const payload = JSON.parse(JSON.stringify(row.payload)) as Record<string, unknown>;
    mutate(payload);
    return t.run(async (ctx) =>
      ctx.db.insert("notificationOutbox", {
        eventId: "evt_other",
        eventType: "borrow_request.created",
        entityId: String(ownerId),
        dedupeKey: "other",
        status: "pending",
        attemptCount: 0,
        nextAttemptAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
        payload,
      } as never),
    );
  }

  it("accepts the unchanged payload", async () => {
    const t = makeTest();
    await expect(insertWithPayload(t, () => undefined)).resolves.toBeDefined();
  });

  it.each([
    ["email", (p: Record<string, unknown>) => (p.email = "someone@example.test")],
    ["ownerId", (p: Record<string, unknown>) => (p.ownerId = "x")],
    ["a request email", (p: Record<string, unknown>) => ((p.request as Record<string, unknown>).email = "x")],
    ["a request ownerId", (p: Record<string, unknown>) => ((p.request as Record<string, unknown>).ownerId = "x")],
    ["a recipient email", (p: Record<string, unknown>) => ((p.recipient as Record<string, unknown>).email = "x")],
    ["a missing request", (p: Record<string, unknown>) => delete p.request],
    ["schema version 2", (p: Record<string, unknown>) => (p.schemaVersion = 2)],
    ["an unknown event type", (p: Record<string, unknown>) => (p.eventType = "tool.removed")],
    ["an unknown role", (p: Record<string, unknown>) => ((p.recipient as Record<string, unknown>).role = "admin")],
    ["a text timestamp", (p: Record<string, unknown>) => (p.occurredAt = "now")],
  ])("rejects %s", async (_name, mutate) => {
    const t = makeTest();
    await expect(insertWithPayload(t, mutate)).rejects.toThrow();
  });

  it("keeps rows without a payload valid", async () => {
    const t = makeTest();
    const id = await t.run(async (ctx) =>
      ctx.db.insert("notificationOutbox", {
        eventId: "evt_old",
        eventType: "borrow_request.created",
        entityId: "entity_old",
        dedupeKey: "old",
        status: "pending",
        attemptCount: 0,
        nextAttemptAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    expect(id).toBeDefined();
  });
});

describe("atomic with the state change", () => {
  it("commits the transition and the event together", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    const result = await t.mutation(anyApi.outboxHarness.transition, {
      requestId,
      eventType: "borrow_request.approved",
      failAfterEnqueue: false,
    });
    expect(result).toMatchObject({ inserted: true });
    const request = await t.run(async (ctx) => ctx.db.get(requestId));
    expect(request).toMatchObject({ status: "approved", updatedAt: LATER });
    const rows = await outboxRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ eventType: "borrow_request.approved", createdAt: LATER, nextAttemptAt: LATER });
  });

  it("rolls both back when the mutation fails after enqueueing", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    await expect(
      t.mutation(anyApi.outboxHarness.transition, {
        requestId,
        eventType: "borrow_request.approved",
        failAfterEnqueue: true,
      }),
    ).rejects.toThrow();
    const request = await t.run(async (ctx) => ctx.db.get(requestId));
    expect(request).toMatchObject({ status: "pending", updatedAt: NOW });
    expect(await outboxRows(t)).toHaveLength(0);
  });

  it("a repeated transition adds no second event", async () => {
    const t = makeTest();
    const { requestId } = await seed(t);
    const args = { requestId, eventType: "borrow_request.declined", failAfterEnqueue: false };
    const first = await t.mutation(anyApi.outboxHarness.transition, args);
    const second = await t.mutation(anyApi.outboxHarness.transition, args);
    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
    expect(await outboxRows(t)).toHaveLength(1);
  });
});
