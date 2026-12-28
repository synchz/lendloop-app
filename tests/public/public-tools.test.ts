// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import schema from "../../convex/schema";

/*
 * Public projection tests (REQ-002-AC1..AC4).
 *
 * The real query runs against an in-memory Convex test backend with a fixed
 * UTC clock and synthetic rows. The query is called without any identity.
 */

const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/publicTools.ts": () => import("../../convex/publicTools"),
};

const NOON = Date.parse("2026-12-28T12:00:00.000Z");
const TODAY = "2026-12-28";

type Category = "tools" | "garden" | "kitchen";
type LoanStatus = "pending" | "approved" | "declined" | "returned";

beforeEach(() => {
  vi.setSystemTime(NOON);
});

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  return convexTest(schema, modules);
}

type Backend = ReturnType<typeof setup>;

async function seedOwner(t: Backend) {
  return t.run(async (ctx) =>
    ctx.db.insert("users", {
      issuer: "https://issuer.example",
      subject: "user_synthetic_owner",
      createdAt: NOON,
    }),
  );
}

async function seedTool(
  t: Backend,
  input: { name: string; category?: Category; status?: "active" | "removed" },
) {
  const ownerId = await seedOwner(t);
  return t.run(async (ctx) =>
    ctx.db.insert("tools", {
      ownerId,
      name: input.name,
      category: input.category ?? "tools",
      condition: "needs_repair",
      description: "SECRET-DESCRIPTION private notes",
      status: input.status ?? "active",
      createdAt: NOON,
      updatedAt: NOON,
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
    }),
  );
}

async function list(t: Backend) {
  return t.query(anyApi.publicTools.list, {});
}

describe("REQ-002-AC1/AC2/AC3: projection is exactly name and category", () => {
  it("returns an empty array when there are no tools", async () => {
    expect(await list(setup())).toStrictEqual([]);
  });

  it("returns objects with exactly the keys name and category, and no private data", async () => {
    const t = setup();
    await seedTool(t, { name: "Cordless drill", category: "tools" });
    const result = await list(t);
    expect(result).toStrictEqual([{ name: "Cordless drill", category: "tools" }]);
    for (const row of result) expect(Object.keys(row).sort()).toEqual(["category", "name"]);
    const json = JSON.stringify(result);
    for (const leak of [
      "_id",
      "_creationTime",
      "ownerId",
      "description",
      "SECRET-DESCRIPTION",
      "condition",
      "needs_repair",
      "status",
      "createdAt",
    ]) {
      expect(json, leak).not.toContain(leak);
    }
  });

  it("works for an anonymous caller (no identity)", async () => {
    const t = setup();
    await seedTool(t, { name: "Hedge trimmer", category: "garden" });
    expect(await list(t)).toStrictEqual([{ name: "Hedge trimmer", category: "garden" }]);
  });

  it("rejects client-supplied arguments such as a date or an owner", async () => {
    const t = setup();
    await seedTool(t, { name: "Hedge trimmer", category: "garden" });
    await expect(
      t.query(anyApi.publicTools.list, { today: "2020-01-01", ownerId: "x" }),
    ).rejects.toThrow();
  });

  it("orders rows by name, then category, deterministically", async () => {
    const t = setup();
    await seedTool(t, { name: "Ladder", category: "tools" });
    await seedTool(t, { name: "Blender", category: "kitchen" });
    await seedTool(t, { name: "Ladder", category: "garden" });
    expect(await list(t)).toStrictEqual([
      { name: "Blender", category: "kitchen" },
      { name: "Ladder", category: "garden" },
      { name: "Ladder", category: "tools" },
    ]);
  });
});

describe("REQ-002-AC4: only currently available tools are listed", () => {
  it("never lists a removed tool", async () => {
    const t = setup();
    await seedTool(t, { name: "Old saw", status: "removed" });
    expect(await list(t)).toStrictEqual([]);
  });

  it("hides a tool whose approved loan covers today, including both end days", async () => {
    const t = setup();
    const startsToday = await seedTool(t, { name: "Starts today" });
    await seedLoan(t, startsToday, { startDate: TODAY, endDate: "2026-12-30", status: "approved" });
    const endsToday = await seedTool(t, { name: "Ends today" });
    await seedLoan(t, endsToday, { startDate: "2026-12-20", endDate: TODAY, status: "approved" });
    const middle = await seedTool(t, { name: "In the middle" });
    await seedLoan(t, middle, { startDate: "2026-12-27", endDate: "2026-12-29", status: "approved" });
    expect(await list(t)).toStrictEqual([]);
  });

  it("hides a tool with an approved unreturned loan that is overdue", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Overdue drill" });
    await seedLoan(t, toolId, { startDate: "2026-12-20", endDate: "2026-12-27", status: "approved" });
    expect(await list(t)).toStrictEqual([]);
  });

  it("hides a tool that is overdue even when a future approved loan exists", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Overdue and booked" });
    await seedLoan(t, toolId, { startDate: "2026-12-20", endDate: "2026-12-27", status: "approved" });
    await seedLoan(t, toolId, { startDate: "2027-01-05", endDate: "2027-01-06", status: "approved" });
    expect(await list(t)).toStrictEqual([]);
  });

  it("lists a tool with only a future approved loan (current availability only)", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Booked next week" });
    await seedLoan(t, toolId, { startDate: "2026-12-29", endDate: "2026-12-31", status: "approved" });
    expect(await list(t)).toStrictEqual([{ name: "Booked next week", category: "tools" }]);
  });

  it("lists a tool whose past loan was returned or whose requests are not approved", async () => {
    const t = setup();
    const toolId = await seedTool(t, { name: "Free tool" });
    await seedLoan(t, toolId, { startDate: "2026-12-20", endDate: "2026-12-27", status: "returned" });
    await seedLoan(t, toolId, { startDate: TODAY, endDate: TODAY, status: "pending" });
    await seedLoan(t, toolId, { startDate: TODAY, endDate: TODAY, status: "declined" });
    expect(await list(t)).toStrictEqual([{ name: "Free tool", category: "tools" }]);
  });

  it("only considers loans of the same tool", async () => {
    const t = setup();
    const busy = await seedTool(t, { name: "Busy" });
    await seedTool(t, { name: "Idle" });
    await seedLoan(t, busy, { startDate: TODAY, endDate: TODAY, status: "approved" });
    expect(await list(t)).toStrictEqual([{ name: "Idle", category: "tools" }]);
  });
});

describe("REQ-002-AC4: today is derived on the server in UTC", () => {
  it("still treats 23:59:59.999Z on the end date as covered", async () => {
    // Seed at 12:00Z (beforeEach clock), then move the clock to the boundary so
    // the query itself runs at 23:59:59.999Z, not after midnight.
    const t = setup();
    const toolId = await seedTool(t, { name: "Last millisecond" });
    await seedLoan(t, toolId, { startDate: "2026-12-26", endDate: TODAY, status: "approved" });
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    expect(await list(t)).toStrictEqual([]);
  });

  it("at 00:00:00.000Z the next day an unreturned loan is overdue, a returned one is not", async () => {
    const t = setup();
    const unreturned = await seedTool(t, { name: "Unreturned" });
    await seedLoan(t, unreturned, { startDate: "2026-12-26", endDate: TODAY, status: "approved" });
    const returned = await seedTool(t, { name: "Returned" });
    await seedLoan(t, returned, { startDate: "2026-12-26", endDate: TODAY, status: "returned" });
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    expect(await list(t)).toStrictEqual([{ name: "Returned", category: "tools" }]);
  });
});
