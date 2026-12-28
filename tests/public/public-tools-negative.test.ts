// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import schema from "../../convex/schema";

/*
 * Independent negative and boundary tests for the public tool list
 * (REQ-002-AC1..AC4). The real query runs on an in-memory backend with a fixed
 * UTC clock and synthetic rows.
 */

const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/publicTools.ts": () => import("../../convex/publicTools"),
};

const NOON = Date.parse("2026-12-28T12:00:00.000Z");
const TODAY = "2026-12-28";
const YESTERDAY = "2026-12-27";
const TOMORROW = "2026-12-29";

type Category = "tools" | "garden" | "kitchen";
type LoanStatus = "pending" | "approved" | "declined" | "returned";

beforeEach(() => {
  // Freeze only Date so the clock cannot advance between setting the time and
  // running the query; other timers stay real so the in-memory backend is unaffected.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
});

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  return convexTest(schema, modules);
}

type Backend = ReturnType<typeof setup>;

async function seedOwner(t: Backend, subject = "user_synthetic_owner") {
  return t.run(async (ctx) =>
    ctx.db.insert("users", { issuer: "https://issuer.example", subject, createdAt: NOON }),
  );
}

async function seedTool(
  t: Backend,
  input: { name: string; category?: Category; status?: "active" | "removed"; removedAt?: number },
) {
  const ownerId = await seedOwner(t);
  return t.run(async (ctx) =>
    ctx.db.insert("tools", {
      ownerId,
      name: input.name,
      category: input.category ?? "tools",
      condition: "needs_repair",
      description: "PRIVATE-NOTES-SYNTHETIC",
      status: input.status ?? "active",
      createdAt: NOON,
      updatedAt: NOON,
      ...(input.removedAt === undefined ? {} : { removedAt: input.removedAt }),
    }),
  );
}

async function seedLoan(
  t: Backend,
  toolId: Awaited<ReturnType<typeof seedTool>>,
  input: { startDate: string; endDate: string; status: LoanStatus },
) {
  const tool = await t.run(async (ctx) => ctx.db.get(toolId));
  if (tool === null) throw new Error("seed tool missing");
  await t.run(async (ctx) =>
    ctx.db.insert("borrowRequests", {
      toolId,
      borrowerId: tool.ownerId,
      ownerId: tool.ownerId,
      toolNameAtRequest: tool.name,
      categoryAtRequest: tool.category,
      startDate: input.startDate,
      endDate: input.endDate,
      status: input.status,
      createdAt: NOON,
      updatedAt: NOON,
      ...(input.status === "returned" ? { returnedAt: NOON } : {}),
      ...(input.status !== "pending" ? { decidedAt: NOON } : {}),
    }),
  );
}

async function list(t: Backend) {
  return t.query(anyApi.publicTools.list, {});
}

describe("REQ-002-AC1/AC2/AC3: every row has exactly name and category", () => {
  it("holds for every row of a mixed list, including tools that carry stored optional fields", async () => {
    const t = setup();
    await seedTool(t, { name: "Alpha", category: "tools" });
    await seedTool(t, { name: "Bravo", category: "garden" });
    // A stored removedAt on an active tool must not surface.
    await seedTool(t, { name: "Charlie", category: "kitchen", removedAt: NOON });
    const result = await list(t);
    expect(result).toHaveLength(3);
    for (const row of result) {
      expect(Object.keys(row).sort()).toEqual(["category", "name"]);
      expect(typeof row.name).toBe("string");
      expect(typeof row.category).toBe("string");
    }
    expect(JSON.stringify(result)).not.toMatch(
      /_id|_creationTime|ownerId|description|PRIVATE-NOTES|condition|status|removedAt|createdAt|updatedAt|decidedAt|returnedAt|email|phone|contact/i,
    );
  });

  it("does not expose Convex ids anywhere in the serialized response", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Alpha" });
    const ownerId = (await t.run(async (ctx) => ctx.db.get(toolId)))?.ownerId;
    const json = JSON.stringify(await list(t));
    expect(json).not.toContain(String(toolId));
    expect(json).not.toContain(String(ownerId));
  });

  it("keeps rows free of private fields when a loan row exists for the tool", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Alpha" });
    await seedLoan(t, toolId, { startDate: TOMORROW, endDate: TOMORROW, status: "approved" });
    const result = await list(t);
    expect(result).toStrictEqual([{ name: "Alpha", category: "tools" }]);
  });
});

describe("REQ-002-AC1: the query needs no sign-in and takes no arguments", () => {
  it("returns the same rows anonymously and for a signed-in unrelated user", async () => {
    const t = setup();
    await seedTool(t, { name: "Alpha" });
    const anonymous = await list(t);
    const signedIn = await t
      .withIdentity({ issuer: "https://issuer.example", subject: "user_synthetic_other" })
      .query(anyApi.publicTools.list, {});
    expect(signedIn).toStrictEqual(anonymous);
    expect(anonymous).toStrictEqual([{ name: "Alpha", category: "tools" }]);
  });

  it.each([
    ["a date", { today: "2020-01-01" }],
    ["an owner", { ownerId: "users_forged" }],
    ["a role", { role: "admin" }],
    ["a status", { status: "removed" }],
    ["an availability flag", { available: true }],
    ["a limit", { limit: 1 }],
  ])("rejects extra arguments carrying %s", async (_label, args) => {
    const t = setup();
    await seedTool(t, { name: "Alpha" });
    await expect(t.query(anyApi.publicTools.list, args)).rejects.toThrow();
  });
});

describe("REQ-002-AC4: current availability only", () => {
  it("excludes removed tools while listing active ones", async () => {
    const t = setup();
    await seedTool(t, { name: "Gone", status: "removed", removedAt: NOON });
    await seedTool(t, { name: "Here" });
    expect(await list(t)).toStrictEqual([{ name: "Here", category: "tools" }]);
  });

  it("excludes a removed tool even with no loans and a future approved loan", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Gone", status: "removed" });
    await seedLoan(t, toolId, { startDate: TOMORROW, endDate: TOMORROW, status: "approved" });
    expect(await list(t)).toStrictEqual([]);
  });

  it("treats a loan that ended yesterday and is not returned as overdue", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Yesterday" });
    await seedLoan(t, toolId, { startDate: YESTERDAY, endDate: YESTERDAY, status: "approved" });
    expect(await list(t)).toStrictEqual([]);
  });

  it("lists the tool again once the overdue loan is returned", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Yesterday" });
    await seedLoan(t, toolId, { startDate: YESTERDAY, endDate: YESTERDAY, status: "returned" });
    expect(await list(t)).toStrictEqual([{ name: "Yesterday", category: "tools" }]);
  });

  it("lists a tool whose approved loan starts tomorrow (adjacent, not covering today)", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Tomorrow" });
    await seedLoan(t, toolId, { startDate: TOMORROW, endDate: TOMORROW, status: "approved" });
    expect(await list(t)).toStrictEqual([{ name: "Tomorrow", category: "tools" }]);
  });

  it.each(["pending", "declined", "returned"] as const)(
    "ignores a %s request that covers today",
    async (status) => {
      const t = setup();
      const toolId = await seedTool(t, { name: "Free" });
      await seedLoan(t, toolId, { startDate: YESTERDAY, endDate: TOMORROW, status });
      expect(await list(t)).toStrictEqual([{ name: "Free", category: "tools" }]);
    },
  );

  it.each(["pending", "declined"] as const)(
    "ignores a %s request that ended in the past",
    async (status) => {
      const t = setup();
      const toolId = await seedTool(t, { name: "Free" });
      await seedLoan(t, toolId, { startDate: "2026-12-01", endDate: "2026-12-10", status });
      expect(await list(t)).toStrictEqual([{ name: "Free", category: "tools" }]);
    },
  );

  it("hides a tool when an approved loan covers today even if a returned one ended yesterday", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Busy" });
    await seedLoan(t, toolId, { startDate: YESTERDAY, endDate: YESTERDAY, status: "returned" });
    await seedLoan(t, toolId, { startDate: TODAY, endDate: TOMORROW, status: "approved" });
    expect(await list(t)).toStrictEqual([]);
  });

  it("does not let another tool's overdue loan hide a free tool", async () => {
    const t = setup();
    const overdue = await seedTool(t, { name: "Overdue" });
    await seedTool(t, { name: "Free" });
    await seedLoan(t, overdue, { startDate: "2026-12-01", endDate: YESTERDAY, status: "approved" });
    expect(await list(t)).toStrictEqual([{ name: "Free", category: "tools" }]);
  });

  it("hides a tool with a long-overdue approved loan", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Long overdue" });
    await seedLoan(t, toolId, { startDate: "2026-01-01", endDate: "2026-01-05", status: "approved" });
    expect(await list(t)).toStrictEqual([]);
  });
});

describe("REQ-002-AC4: UTC day boundaries use the server clock", () => {
  it("at 23:59:59.999Z a loan starting tomorrow does not hide the tool", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Next day" });
    await seedLoan(t, toolId, { startDate: TOMORROW, endDate: TOMORROW, status: "approved" });
    // Set the boundary only after seeding: each transaction runs at
    // max(clock, last commit + 1 ms), so seeding at the boundary would push the query past it.
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    expect(await list(t)).toStrictEqual([{ name: "Next day", category: "tools" }]);
  });

  it("at 00:00:00.000Z a loan starting that day hides the tool", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Starts now" });
    await seedLoan(t, toolId, { startDate: TOMORROW, endDate: TOMORROW, status: "approved" });
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    expect(await list(t)).toStrictEqual([]);
  });

  it("at 23:59:59.999Z the day before, a loan ending that day still covers it, not overdue", async () => {
    // Seed earlier on the same UTC day so the boundary instant is still ahead of every commit.
    vi.setSystemTime(Date.parse("2026-12-27T12:00:00.000Z"));
    const t = setup();
    const toolId = await seedTool(t, { name: "Edge" });
    await seedLoan(t, toolId, { startDate: "2026-12-26", endDate: YESTERDAY, status: "approved" });
    vi.setSystemTime(Date.parse("2026-12-27T23:59:59.999Z"));
    expect(await list(t)).toStrictEqual([]);
  });

  it("a returned loan that ended the previous UTC day does not hide the tool at midnight", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Edge" });
    await seedLoan(t, toolId, { startDate: "2026-12-26", endDate: TODAY, status: "returned" });
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    expect(await list(t)).toStrictEqual([{ name: "Edge", category: "tools" }]);
  });

  it("answers differently as the clock moves across midnight, with no stored state", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Moving" });
    await seedLoan(t, toolId, { startDate: TODAY, endDate: TODAY, status: "approved" });
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    expect(await list(t)).toStrictEqual([]);
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    expect(await list(t)).toStrictEqual([]); // now overdue, still hidden
    await t.run(async (ctx) => {
      const loan = await ctx.db.query("borrowRequests").first();
      if (loan === null) throw new Error("seed loan missing");
      await ctx.db.patch(loan._id, { status: "returned" });
    });
    expect(await list(t)).toStrictEqual([{ name: "Moving", category: "tools" }]);
  });
});
