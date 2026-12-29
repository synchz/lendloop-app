// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";

import {
  BORROW_STATUSES,
  OUTBOX_STATUSES,
  TOOL_CATEGORIES,
  TOOL_CONDITIONS,
  TOOL_STATUSES,
} from "../../convex/domain/catalog";
import schema from "../../convex/schema";
import {
  adminUserArgs,
  borrowStatusValidator,
  categoryValidator,
  conditionValidator,
  createBorrowRequestArgs,
  createToolArgs,
  outboxStatusValidator,
  removeToolArgs,
  requestTransitionArgs,
  toolStatusValidator,
  updateToolArgs,
} from "../../convex/lib/validators";

/*
 * Schema and runtime validator tests (REQ-023-AC1, REQ-023-AC3, REQ-020-AC1).
 * The tables for tools, borrow requests and the notification outbox are
 * reserved here before the lifecycle functions exist.
 */

const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/lib/identity.ts": () => import("../../convex/lib/identity"),
  "../../convex/lib/validators.ts": () => import("../../convex/lib/validators"),
  "../../convex/domain/authorization.ts": () => import("../../convex/domain/authorization"),
  "../../convex/domain/errors.ts": () => import("../../convex/domain/errors"),
  "../../convex/domain/catalog.ts": () => import("../../convex/domain/catalog"),
};

const NOW = Date.parse("2026-12-28T09:00:00Z");

function memberValues(validator: { members: ReadonlyArray<{ value: unknown }> }): unknown[] {
  return validator.members.map((member) => member.value);
}

describe("REQ-023-AC1: enum validators match the domain lists", () => {
  it("category", () => {
    expect(memberValues(categoryValidator)).toEqual([...TOOL_CATEGORIES]);
  });
  it("condition", () => {
    expect(memberValues(conditionValidator)).toEqual([...TOOL_CONDITIONS]);
  });
  it("tool status", () => {
    expect(memberValues(toolStatusValidator)).toEqual([...TOOL_STATUSES]);
    expect([...TOOL_STATUSES]).toEqual(["active", "removed"]);
  });
  it("borrow request status", () => {
    expect(memberValues(borrowStatusValidator)).toEqual([...BORROW_STATUSES]);
  });
  it("outbox status", () => {
    expect(memberValues(outboxStatusValidator)).toEqual(["pending", "delivering", "sent", "exhausted"]);
    expect(memberValues(outboxStatusValidator)).toEqual([...OUTBOX_STATUSES]);
  });
});

describe("REQ-023-AC1: function argument shapes", () => {
  it("create tool takes only tool content", () => {
    expect(Object.keys(createToolArgs).sort()).toEqual(["category", "condition", "description", "name"]);
  });

  it("update tool takes the tool id and tool content", () => {
    expect(Object.keys(updateToolArgs).sort()).toEqual([
      "category",
      "condition",
      "description",
      "name",
      "toolId",
    ]);
  });

  it("remove tool takes only the tool id", () => {
    expect(Object.keys(removeToolArgs)).toEqual(["toolId"]);
  });

  it("create borrow request takes only the tool id and dates", () => {
    expect(Object.keys(createBorrowRequestArgs).sort()).toEqual(["endDate", "startDate", "toolId"]);
  });

  it("a transition takes only the request id; the target status is fixed by the function", () => {
    expect(Object.keys(requestTransitionArgs)).toEqual(["requestId"]);
  });

  it("no argument shape accepts owner, borrower, role, trusted, status or availability", () => {
    const forbidden = /owner|borrower|role|trusted|status|available|overdue|admin/i;
    for (const shape of [
      createToolArgs,
      updateToolArgs,
      removeToolArgs,
      createBorrowRequestArgs,
      requestTransitionArgs,
    ]) {
      for (const key of Object.keys(shape)) {
        expect(key).not.toMatch(forbidden);
      }
    }
  });
});

describe("REQ-023-AC1: reserved tables and indexes", () => {
  it("defines the new tables and keeps users", () => {
    expect(Object.keys(schema.tables).sort()).toEqual([
      "automationFailures",
      "automationReceipts",
      "borrowRequests",
      "notificationOutbox",
      "overdueQueryReceipts",
      "overdueReminders",
      "tools",
      "users",
    ]);
  });

  it("keeps the users table free of role and owner fields; trustedLender is the one optional admin-set flag", () => {
    const fields = Object.keys(schema.tables.users.validator.fields);
    expect(fields.sort()).toEqual(["createdAt", "issuer", "subject", "trustedLender"]);
    expect(schema.tables.users.validator.fields.trustedLender.isOptional).toBe("optional");
    expect(schema.tables.users.validator.fields.trustedLender.kind).toBe("boolean");
  });

  it("admin argument shapes carry only an id", () => {
    expect(Object.keys(adminUserArgs)).toEqual(["userId"]);
    expect(Object.keys(removeToolArgs)).toEqual(["toolId"]);
  });

  it("reserves the documented indexes", () => {
    const indexes = (table: { " indexes"(): { indexDescriptor: string; fields: string[] }[] }) =>
      Object.fromEntries(table[" indexes"]().map((index) => [index.indexDescriptor, index.fields]));

    expect(indexes(schema.tables.tools)).toEqual({
      by_status: ["status"],
      by_owner: ["ownerId"],
      by_status_category: ["status", "category"],
    });
    expect(indexes(schema.tables.borrowRequests)).toEqual({
      by_tool_status: ["toolId", "status"],
      by_borrower: ["borrowerId"],
      by_borrower_status: ["borrowerId", "status", "startDate"],
      by_owner: ["ownerId"],
      by_status_endDate: ["status", "endDate"],
    });
    expect(indexes(schema.tables.automationReceipts)).toEqual({
      by_operation_key: ["operation", "idempotencyKey"],
      by_eventId: ["eventId"],
    });
    expect(indexes(schema.tables.overdueReminders)).toEqual({
      by_request_date: ["requestId", "reminderDateUtc"],
      by_request_outcome_date: ["requestId", "outcome", "reminderDateUtc"],
    });
    expect(indexes(schema.tables.overdueQueryReceipts)).toEqual({
      by_eventId: ["eventId"],
    });
    expect(indexes(schema.tables.automationFailures)).toEqual({
      by_eventId: ["eventId"],
      by_receivedAt: ["receivedAt"],
    });
    expect(indexes(schema.tables.notificationOutbox)).toEqual({
      by_dedupeKey: ["dedupeKey"],
      by_status_nextAttemptAt: ["status", "nextAttemptAt"],
      by_eventId: ["eventId"],
      by_status_leaseExpiresAt: ["status", "leaseExpiresAt"],
      by_status_updatedAt: ["status", "updatedAt"],
    });
  });
});

function makeTest() {
  return convexTest(schema, modules);
}
type TestHarness = ReturnType<typeof makeTest>;

async function seedUsers(t: TestHarness) {
  return t.run(async (ctx) => {
    const owner = await ctx.db.insert("users", { issuer: "https://issuer.example", subject: "user_synthetic_a", createdAt: NOW });
    const borrower = await ctx.db.insert("users", { issuer: "https://issuer.example", subject: "user_synthetic_b", createdAt: NOW });
    return { owner, borrower };
  });
}

function toolDoc(ownerId: never) {
  return {
    ownerId,
    name: "Step ladder",
    category: "home" as const,
    condition: "good" as const,
    description: "",
    status: "active" as const,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("REQ-023-AC1: tools table", () => {
  it("stores a valid tool and allows soft removal with removedAt", async () => {
    const t = makeTest();
    const { owner } = await seedUsers(t);
    const row = await t.run(async (ctx) => {
      const id = await ctx.db.insert("tools", toolDoc(owner as never));
      await ctx.db.patch(id, { status: "removed", updatedAt: NOW + 1, removedAt: NOW + 1 });
      return ctx.db.get(id);
    });
    expect(row).toMatchObject({ status: "removed", removedAt: NOW + 1 });
  });

  it.each([
    ["status outside active/removed", { status: "deleted" }],
    ["unknown category", { category: "toys" }],
    ["unknown condition", { condition: "broken" }],
    ["a stored role", { role: "admin" }],
    ["a trusted flag", { trusted: true }],
  ])("rejects %s", async (_name, patch) => {
    const t = makeTest();
    const { owner } = await seedUsers(t);
    await expect(
      t.run(async (ctx) => ctx.db.insert("tools", { ...toolDoc(owner as never), ...patch } as never)),
    ).rejects.toThrow();
  });

  it("queries by status, owner and status with category", async () => {
    const t = makeTest();
    const { owner } = await seedUsers(t);
    const result = await t.run(async (ctx) => {
      await ctx.db.insert("tools", toolDoc(owner as never));
      await ctx.db.insert("tools", { ...toolDoc(owner as never), category: "garden" as const });
      await ctx.db.insert("tools", { ...toolDoc(owner as never), status: "removed" as const, removedAt: NOW });
      const active = await ctx.db.query("tools").withIndex("by_status", (q) => q.eq("status", "active")).collect();
      const owned = await ctx.db.query("tools").withIndex("by_owner", (q) => q.eq("ownerId", owner)).collect();
      const garden = await ctx.db
        .query("tools")
        .withIndex("by_status_category", (q) => q.eq("status", "active").eq("category", "garden"))
        .collect();
      return { active: active.length, owned: owned.length, garden: garden.length };
    });
    expect(result).toEqual({ active: 2, owned: 3, garden: 1 });
  });
});

describe("REQ-020-AC1: borrowRequests table", () => {
  async function seedTool(t: TestHarness) {
    const { owner, borrower } = await seedUsers(t);
    const toolId = await t.run(async (ctx) => ctx.db.insert("tools", toolDoc(owner as never)));
    return { owner, borrower, toolId };
  }

  function requestDoc(ids: { owner: unknown; borrower: unknown; toolId: unknown }) {
    return {
      toolId: ids.toolId,
      borrowerId: ids.borrower,
      ownerId: ids.owner,
      toolNameAtRequest: "Step ladder",
      categoryAtRequest: "home",
      startDate: "2026-12-30",
      endDate: "2027-01-02",
      status: "pending",
      createdAt: NOW,
      updatedAt: NOW,
    };
  }

  it("stores a request with the tool snapshot and every status", async () => {
    const t = makeTest();
    const ids = await seedTool(t);
    const count = await t.run(async (ctx) => {
      for (const status of BORROW_STATUSES) {
        await ctx.db.insert("borrowRequests", { ...requestDoc(ids), status } as never);
      }
      return (await ctx.db.query("borrowRequests").collect()).length;
    });
    expect(count).toBe(BORROW_STATUSES.length);
  });

  it.each([
    ["a cancelled status", { status: "cancelled" }],
    ["a missing tool name snapshot", { toolNameAtRequest: undefined }],
    ["a missing category snapshot", { categoryAtRequest: undefined }],
    ["contact data", { borrowerEmail: "x" }],
    ["a numeric date", { startDate: 20261230 }],
  ])("rejects %s", async (_name, patch) => {
    const t = makeTest();
    const ids = await seedTool(t);
    await expect(
      t.run(async (ctx) => ctx.db.insert("borrowRequests", { ...requestDoc(ids), ...patch } as never)),
    ).rejects.toThrow();
  });

  it("keeps requests untouched when the tool is removed", async () => {
    const t = makeTest();
    const ids = await seedTool(t);
    const result = await t.run(async (ctx) => {
      const requestId = await ctx.db.insert("borrowRequests", { ...requestDoc(ids), status: "approved" } as never);
      await ctx.db.patch(ids.toolId as never, { status: "removed", updatedAt: NOW + 1, removedAt: NOW + 1 });
      const request = await ctx.db.get(requestId);
      const tool = await ctx.db.get(ids.toolId as never);
      return { request, tool };
    });
    expect(result.request).toMatchObject({ status: "approved", toolNameAtRequest: "Step ladder" });
    expect(result.tool).toMatchObject({ status: "removed" });
  });

  it("queries by tool and status, borrower, owner and status with end date", async () => {
    const t = makeTest();
    const ids = await seedTool(t);
    const result = await t.run(async (ctx) => {
      await ctx.db.insert("borrowRequests", { ...requestDoc(ids), status: "approved" } as never);
      await ctx.db.insert("borrowRequests", { ...requestDoc(ids), endDate: "2027-02-01" } as never);
      const byToolStatus = await ctx.db
        .query("borrowRequests")
        .withIndex("by_tool_status", (q) => q.eq("toolId", ids.toolId as never).eq("status", "approved"))
        .collect();
      const byBorrower = await ctx.db
        .query("borrowRequests")
        .withIndex("by_borrower", (q) => q.eq("borrowerId", ids.borrower as never))
        .collect();
      const byOwner = await ctx.db
        .query("borrowRequests")
        .withIndex("by_owner", (q) => q.eq("ownerId", ids.owner as never))
        .collect();
      const dueBefore = await ctx.db
        .query("borrowRequests")
        .withIndex("by_status_endDate", (q) => q.eq("status", "approved").lt("endDate", "2027-01-03"))
        .collect();
      return [byToolStatus.length, byBorrower.length, byOwner.length, dueBefore.length];
    });
    expect(result).toEqual([1, 2, 2, 1]);
  });
});

describe("REQ-023-AC1: notificationOutbox table", () => {
  function outboxDoc(overrides: Record<string, unknown> = {}) {
    return {
      eventId: "evt_1",
      eventType: "borrow_request.created",
      entityId: "entity_1",
      dedupeKey: "borrow_request.created:entity_1",
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
      ...overrides,
    };
  }

  it("holds the outbox shape with an optional strict payload (REQ-030-AC1)", () => {
    expect(schema.tables.notificationOutbox.validator.fields.payload.isOptional).toBe("optional");
    expect(Object.keys(schema.tables.notificationOutbox.validator.fields).sort()).toEqual([
      "attemptCount",
      "createdAt",
      "dedupeKey",
      "entityId",
      "eventId",
      "eventType",
      "lastErrorCode",
      "leaseExpiresAt",
      "leaseOwner",
      "leaseToken",
      "nextAttemptAt",
      "payload",
      "providerRef",
      "status",
      "updatedAt",
    ]);
  });

  it("stores events and optional result fields", async () => {
    const t = makeTest();
    const count = await t.run(async (ctx) => {
      await ctx.db.insert("notificationOutbox", outboxDoc() as never);
      await ctx.db.insert("notificationOutbox", outboxDoc({ eventId: "evt_2", dedupeKey: "k2" }) as never);
      await ctx.db.insert(
        "notificationOutbox",
        outboxDoc({ eventId: "evt_3", dedupeKey: "k3", status: "exhausted", lastErrorCode: "TIMEOUT", providerRef: "ref" }) as never,
      );
      await ctx.db.insert(
        "notificationOutbox",
        outboxDoc({
          eventId: "evt_4",
          dedupeKey: "k4",
          status: "delivering",
          leaseOwner: "worker_1",
          leaseToken: "lease_token_1",
          leaseExpiresAt: NOW + 60_000,
        }) as never,
      );
      return (await ctx.db.query("notificationOutbox").collect()).length;
    });
    expect(count).toBe(4);
  });

  it.each([
    ["an unknown status", { status: "queued" }],
    ["the retired failed status", { status: "failed" }],
    ["the retired dead_letter status", { status: "dead_letter" }],
    ["a non-string lease owner", { leaseOwner: 1 }],
    ["a non-string lease token", { leaseToken: 1 }],
    ["a non-numeric lease expiry", { leaseExpiresAt: "soon" }],
    ["a missing dedupe key", { dedupeKey: undefined }],
    ["a non-numeric attempt count", { attemptCount: "0" }],
    ["a payload outside the event contract", { payload: { kind: "created" } }],
    ["a string payload", { payload: "text" }],
  ])("rejects %s", async (_name, overrides) => {
    const t = makeTest();
    await expect(
      t.run(async (ctx) => ctx.db.insert("notificationOutbox", outboxDoc(overrides) as never)),
    ).rejects.toThrow();
  });

  it("queries by dedupe key, event id and status with next attempt time", async () => {
    const t = makeTest();
    const result = await t.run(async (ctx) => {
      await ctx.db.insert("notificationOutbox", outboxDoc() as never);
      await ctx.db.insert("notificationOutbox", outboxDoc({ eventId: "evt_2", dedupeKey: "k2", nextAttemptAt: NOW + 1000 }) as never);
      const byKey = await ctx.db.query("notificationOutbox").withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", "k2")).collect();
      const byEvent = await ctx.db.query("notificationOutbox").withIndex("by_eventId", (q) => q.eq("eventId", "evt_1")).collect();
      const due = await ctx.db
        .query("notificationOutbox")
        .withIndex("by_status_nextAttemptAt", (q) => q.eq("status", "pending").lte("nextAttemptAt", NOW))
        .collect();
      return [byKey.length, byEvent.length, due.length];
    });
    expect(result).toEqual([1, 1, 1]);
  });

  it("finds delivering events whose lease has expired", async () => {
    const t = makeTest();
    const ids = await t.run(async (ctx) => {
      await ctx.db.insert(
        "notificationOutbox",
        outboxDoc({ eventId: "evt_a", dedupeKey: "ka", status: "delivering", leaseOwner: "w", leaseToken: "t1", leaseExpiresAt: NOW - 1 }) as never,
      );
      await ctx.db.insert(
        "notificationOutbox",
        outboxDoc({ eventId: "evt_b", dedupeKey: "kb", status: "delivering", leaseOwner: "w", leaseToken: "t2", leaseExpiresAt: NOW + 60_000 }) as never,
      );
      await ctx.db.insert("notificationOutbox", outboxDoc({ eventId: "evt_c", dedupeKey: "kc" }) as never);
      const expired = await ctx.db
        .query("notificationOutbox")
        .withIndex("by_status_leaseExpiresAt", (q) => q.eq("status", "delivering").lt("leaseExpiresAt", NOW))
        .collect();
      return expired.map((row) => row.eventId);
    });
    expect(ids).toEqual(["evt_a"]);
  });
});
