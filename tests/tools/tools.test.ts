// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import type { DataModelFromSchemaDefinition, DocumentByName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import schema from "../../convex/schema";

/*
 * Listing functions (REQ-011, REQ-012, REQ-016, REQ-017, REQ-022).
 *
 * The real functions run on an in-memory Convex backend with a fixed UTC clock
 * and synthetic users: one admin and two ordinary users. Every protected
 * function is called as an anonymous caller, the owner, an unrelated user and
 * the admin, including forged owner, status and availability arguments.
 */

const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/tools.ts": () => import("../../convex/tools"),
};

const ISSUER = "https://issuer.example";
const ADMIN = "user_synthetic_admin";
const USER_A = "user_synthetic_a";
const USER_B = "user_synthetic_b";
const NOON = Date.parse("2026-12-28T12:00:00.000Z");
const TODAY = "2026-12-28";

const UNAUTHENTICATED = { data: { code: "UNAUTHENTICATED" } };
const NOT_FOUND = { data: { code: "TOOL_NOT_FOUND" } };
const LOCKED = { data: { code: "LISTING_LOCKED_BY_REQUESTS" } };
const HAS_OPEN = { data: { code: "LISTING_HAS_OPEN_REQUESTS" } };

beforeEach(() => {
  // Freeze only Date so the clock cannot move while a function runs.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
  vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", ADMIN);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function setup() {
  const t = convexTest(schema, modules);
  return {
    t,
    anonymous: t,
    admin: t.withIdentity({ issuer: ISSUER, subject: ADMIN }),
    userA: t.withIdentity({ issuer: ISSUER, subject: USER_A }),
    userB: t.withIdentity({ issuer: ISSUER, subject: USER_B }),
  };
}

type World = ReturnType<typeof setup>;
type Caller = World["userA"];

const DRILL = {
  name: "Cordless drill",
  category: "tools",
  condition: "good",
  description: "18V with two batteries",
} as const;

async function create(caller: Caller, overrides: Record<string, unknown> = {}) {
  return caller.mutation(anyApi.tools.create, { ...DRILL, ...overrides });
}

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type ToolDoc = DocumentByName<DataModel, "tools">;
type ToolId = ToolDoc["_id"];

async function toolRow(t: World["t"], toolId: ToolId): Promise<ToolDoc | null> {
  return t.run(async (ctx) => ctx.db.get(toolId));
}

async function allTools(t: World["t"]) {
  return t.run(async (ctx) => ctx.db.query("tools").collect());
}

async function userIdOf(t: World["t"], subject: string) {
  const rows = await t.run(async (ctx) => ctx.db.query("users").collect());
  const row = rows.find((candidate) => candidate.subject === subject);
  if (row === undefined) throw new Error("synthetic user missing");
  return row._id;
}

type LoanStatus = "pending" | "approved" | "declined" | "returned";

async function seedRequest(
  w: World,
  toolId: ToolId,
  borrowerSubject: string,
  input: { status: LoanStatus; startDate?: string; endDate?: string },
) {
  const tool = await toolRow(w.t, toolId);
  if (tool === null) throw new Error("synthetic tool missing");
  const borrowerId = await userIdOf(w.t, borrowerSubject);
  await w.t.run(async (ctx) =>
    ctx.db.insert("borrowRequests", {
      toolId,
      borrowerId,
      ownerId: tool.ownerId,
      toolNameAtRequest: tool.name,
      categoryAtRequest: tool.category,
      startDate: input.startDate ?? TODAY,
      endDate: input.endDate ?? TODAY,
      status: input.status,
      createdAt: NOON,
      updatedAt: NOON,
    }),
  );
}

async function requestRows(t: World["t"]) {
  return t.run(async (ctx) => ctx.db.query("borrowRequests").collect());
}

describe("module surface", () => {
  it("exports exactly the agreed functions: no hard delete and no admin removal", async () => {
    const exported = Object.keys(await import("../../convex/tools")).sort();
    expect(exported).toEqual(["create", "listActive", "listMine", "register", "remove", "update"]);
  });
});

describe("REQ-011-AC1/AC3: create derives the owner from the identity", () => {
  it("rejects an anonymous caller and writes nothing", async () => {
    const w = setup();
    await expect(create(w.anonymous)).rejects.toMatchObject(UNAUTHENTICATED);
    expect(await allTools(w.t)).toEqual([]);
    expect(await w.t.run(async (ctx) => ctx.db.query("users").collect())).toEqual([]);
  });

  it("stores the listing for the caller, active, with server timestamps", async () => {
    const w = setup();
    const id = await create(w.userA);
    const row = await toolRow(w.t, id);
    expect(row).toMatchObject({
      ...DRILL,
      status: "active",
      createdAt: NOON,
      updatedAt: NOON,
      ownerId: await userIdOf(w.t, USER_A),
    });
    expect(row).not.toHaveProperty("removedAt");
  });

  it("uses the caller as owner for each of two users", async () => {
    const w = setup();
    const a = await create(w.userA, { name: "A drill" });
    const b = await create(w.userB, { name: "B drill" });
    expect((await toolRow(w.t, a))?.ownerId).toEqual(await userIdOf(w.t, USER_A));
    expect((await toolRow(w.t, b))?.ownerId).toEqual(await userIdOf(w.t, USER_B));
  });

  it("lets an allowlisted admin create a listing as themselves", async () => {
    const w = setup();
    const id = await create(w.admin);
    expect((await toolRow(w.t, id))?.ownerId).toEqual(await userIdOf(w.t, ADMIN));
  });

  it.each([
    ["ownerId", "forged-owner"],
    ["owner", "forged-owner"],
    ["status", "removed"],
    ["role", "admin"],
    ["trusted", true],
    ["available", true],
    ["removedAt", 1],
    ["createdAt", 1],
  ])("rejects a forged %s argument and creates nothing", async (key, value) => {
    const w = setup();
    await expect(create(w.userA, { [key]: value })).rejects.toThrow();
    expect(await allTools(w.t)).toEqual([]);
  });

  it("rejects a forged owner that names a real user id", async () => {
    const w = setup();
    await create(w.userB, { name: "B drill" });
    const victim = await userIdOf(w.t, USER_B);
    await expect(create(w.userA, { ownerId: victim })).rejects.toThrow();
    expect((await allTools(w.t)).filter((row) => row.ownerId === victim)).toHaveLength(1);
  });
});

describe("REQ-011-AC2: input is validated on the server", () => {
  it.each([
    ["too short", { name: "x" }, "INVALID_TOOL_NAME"],
    ["empty", { name: "   " }, "INVALID_TOOL_NAME"],
    ["too long", { name: "n".repeat(81) }, "INVALID_TOOL_NAME"],
    ["control character", { name: "Drill\u0007" }, "INVALID_TOOL_NAME"],
    ["line break in name", { name: "Drill\nbit" }, "INVALID_TOOL_NAME"],
    ["description too long", { description: "d".repeat(501) }, "INVALID_TOOL_DESCRIPTION"],
    ["control character in description", { description: "ok\u0000" }, "INVALID_TOOL_DESCRIPTION"],
  ])("rejects a name or description that is %s", async (_label, overrides, code) => {
    const w = setup();
    await expect(create(w.userA, overrides)).rejects.toMatchObject({ data: { code } });
    expect(await allTools(w.t)).toEqual([]);
  });

  it.each([
    ["category", { category: "weapons" }],
    ["condition", { condition: "broken" }],
    ["name type", { name: 42 }],
  ])("rejects an unknown %s", async (_label, overrides) => {
    const w = setup();
    await expect(create(w.userA, overrides)).rejects.toThrow();
    expect(await allTools(w.t)).toEqual([]);
  });

  it("accepts the boundary lengths", async () => {
    const w = setup();
    await create(w.userA, { name: "ab", description: "" });
    await create(w.userA, { name: "n".repeat(80), description: "d".repeat(500) });
    expect(await allTools(w.t)).toHaveLength(2);
  });

  it("normalizes and trims text before storing", async () => {
    const w = setup();
    const id = await create(w.userA, { name: "  Café press  ", description: "  note  " });
    expect(await toolRow(w.t, id)).toMatchObject({ name: "Café press", description: "note" });
  });

  it("stores an empty description when none is sent", async () => {
    const w = setup();
    const id = await w.userA.mutation(anyApi.tools.create, {
      name: "Hand saw",
      category: "tools",
      condition: "fair",
    });
    expect((await toolRow(w.t, id))?.description).toBe("");
  });

  it("does not echo the rejected value in the error", async () => {
    const w = setup();
    const error = await create(w.userA, { name: "x" }).catch((e: unknown) => e);
    expect(JSON.stringify((error as { data?: unknown }).data)).toBe('{"code":"INVALID_TOOL_NAME"}');
  });
});

describe("REQ-011-AC4: a new listing appears in the right views", () => {
  it("shows in discovery and in the owner's list, not in another user's list", async () => {
    const w = setup();
    await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    expect(await w.userB.query(anyApi.tools.listActive, {})).toHaveLength(1);
    expect(await w.userA.query(anyApi.tools.listMine, {})).toHaveLength(1);
    expect(await w.userB.query(anyApi.tools.listMine, {})).toEqual([]);
  });
});

describe("REQ-012-AC1/AC3, REQ-022-AC1/AC3/AC4: edit is owner only and generic", () => {
  const EDIT = { name: "Impact driver", category: "tools", condition: "fair", description: "new" };

  it("rejects an anonymous caller", async () => {
    const w = setup();
    const id = await create(w.userA);
    await expect(
      w.anonymous.mutation(anyApi.tools.update, { toolId: id, ...EDIT }),
    ).rejects.toMatchObject(UNAUTHENTICATED);
    expect(await toolRow(w.t, id)).toMatchObject(DRILL);
  });

  it("lets the owner change the content and nothing else", async () => {
    const w = setup();
    const id = await create(w.userA);
    const before = await toolRow(w.t, id);
    vi.setSystemTime(NOON + 60_000);
    await w.userA.mutation(anyApi.tools.update, { toolId: id, ...EDIT });
    expect(await toolRow(w.t, id)).toMatchObject({
      ...EDIT,
      ownerId: before?.ownerId,
      status: "active",
      createdAt: NOON,
      updatedAt: NOON + 60_000,
    });
  });

  it("validates input for the owner", async () => {
    const w = setup();
    const id = await create(w.userA);
    await expect(
      w.userA.mutation(anyApi.tools.update, { toolId: id, ...EDIT, name: "x" }),
    ).rejects.toMatchObject({ data: { code: "INVALID_TOOL_NAME" } });
    expect(await toolRow(w.t, id)).toMatchObject(DRILL);
  });

  it("refuses an unrelated user with the generic not-found code and changes nothing", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await expect(
      w.userB.mutation(anyApi.tools.update, { toolId: id, ...EDIT }),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(await toolRow(w.t, id)).toMatchObject(DRILL);
  });

  it("gives an admin no edit rights over another user's listing", async () => {
    const w = setup();
    const id = await create(w.userA);
    await expect(
      w.admin.mutation(anyApi.tools.update, { toolId: id, ...EDIT }),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(await toolRow(w.t, id)).toMatchObject(DRILL);
  });

  it.each([
    ["ownerId", "forged"],
    ["status", "removed"],
    ["role", "admin"],
  ])("rejects a forged %s and keeps the owner", async (key, value) => {
    const w = setup();
    const id = await create(w.userA);
    const owner = (await toolRow(w.t, id))?.ownerId;
    await expect(
      w.userA.mutation(anyApi.tools.update, { toolId: id, ...EDIT, [key]: value }),
    ).rejects.toThrow();
    expect(await toolRow(w.t, id)).toMatchObject({ ...DRILL, ownerId: owner, status: "active" });
  });

  it("cannot take over a listing by sending the caller's id as owner", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    const intruder = await userIdOf(w.t, USER_B);
    await expect(
      w.userB.mutation(anyApi.tools.update, { toolId: id, ...EDIT, ownerId: intruder }),
    ).rejects.toThrow();
    expect((await toolRow(w.t, id))?.ownerId).toEqual(await userIdOf(w.t, USER_A));
  });

  it("returns the same error for another user's, a missing and a removed listing", async () => {
    const w = setup();
    const others = await create(w.userA, { name: "Others" });
    const removed = await create(w.userB, { name: "Removed" });
    await w.userB.mutation(anyApi.tools.remove, { toolId: removed });
    const missing = await create(w.userB, { name: "Missing" });
    await w.t.run(async (ctx) => ctx.db.delete(missing));

    const errors: unknown[] = [];
    for (const toolId of [others, removed, missing]) {
      const error = await w.userB
        .mutation(anyApi.tools.update, { toolId, ...EDIT })
        .catch((e: unknown) => e);
      errors.push(JSON.stringify((error as { data?: unknown }).data));
    }
    expect(errors).toEqual(Array(3).fill('{"code":"TOOL_NOT_FOUND"}'));
  });

  it("refuses the edit of a removed listing even for its former owner", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    await expect(
      w.userA.mutation(anyApi.tools.update, { toolId: id, ...EDIT }),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(await toolRow(w.t, id)).toMatchObject({ ...DRILL, status: "removed" });
  });
});

describe("REQ-012-AC5: edit is locked while a request is pending or approved", () => {
  const EDIT = { name: "Impact driver", category: "tools", condition: "fair", description: "new" };

  it.each(["pending", "approved"] as const)("locks the edit with a %s request", async (status) => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status });
    await expect(
      w.userA.mutation(anyApi.tools.update, { toolId: id, ...EDIT }),
    ).rejects.toMatchObject(LOCKED);
    expect(await toolRow(w.t, id)).toMatchObject(DRILL);
  });

  it.each(["declined", "returned"] as const)("allows the edit with only a %s request", async (status) => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status });
    await w.userA.mutation(anyApi.tools.update, { toolId: id, ...EDIT });
    expect(await toolRow(w.t, id)).toMatchObject(EDIT);
  });

  it("is locked by a pending request among several settled ones", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "declined" });
    await seedRequest(w, id, USER_B, { status: "returned" });
    await seedRequest(w, id, USER_B, { status: "pending" });
    await expect(
      w.userA.mutation(anyApi.tools.update, { toolId: id, ...EDIT }),
    ).rejects.toMatchObject(LOCKED);
  });

  it("is not locked by a request on another listing of the same owner", async () => {
    const w = setup();
    const busy = await create(w.userA, { name: "Busy" });
    const idle = await create(w.userA, { name: "Idle" });
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, busy, USER_B, { status: "approved" });
    await w.userA.mutation(anyApi.tools.update, { toolId: idle, ...EDIT });
    expect(await toolRow(w.t, idle)).toMatchObject(EDIT);
  });

  it("reports the generic code, not the lock, to a non-owner", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "pending" });
    await expect(
      w.userB.mutation(anyApi.tools.update, { toolId: id, ...EDIT }),
    ).rejects.toMatchObject(NOT_FOUND);
  });
});

describe("REQ-012-AC2/AC3/AC4/AC5, REQ-022: remove is a soft, owner-only change", () => {
  it("rejects an anonymous caller", async () => {
    const w = setup();
    const id = await create(w.userA);
    await expect(w.anonymous.mutation(anyApi.tools.remove, { toolId: id })).rejects.toMatchObject(
      UNAUTHENTICATED,
    );
    expect((await toolRow(w.t, id))?.status).toBe("active");
  });

  it("marks the owner's listing removed and keeps the row", async () => {
    const w = setup();
    const id = await create(w.userA);
    vi.setSystemTime(NOON + 5_000);
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    expect(await toolRow(w.t, id)).toMatchObject({
      ...DRILL,
      status: "removed",
      removedAt: NOON + 5_000,
      updatedAt: NOON + 5_000,
      createdAt: NOON,
    });
    expect(await allTools(w.t)).toHaveLength(1);
  });

  it("preserves settled request history", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "declined" });
    await seedRequest(w, id, USER_B, { status: "returned" });
    const before = await requestRows(w.t);
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    expect(await requestRows(w.t)).toEqual(before);
  });

  it.each(["pending", "approved"] as const)("refuses removal with a %s request", async (status) => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status });
    await expect(w.userA.mutation(anyApi.tools.remove, { toolId: id })).rejects.toMatchObject(
      HAS_OPEN,
    );
    expect(await toolRow(w.t, id)).toMatchObject({ status: "active" });
    expect(await toolRow(w.t, id)).not.toHaveProperty("removedAt");
    expect(await requestRows(w.t)).toHaveLength(1);
  });

  it("refuses an unrelated user with the generic not-found code", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await expect(w.userB.mutation(anyApi.tools.remove, { toolId: id })).rejects.toMatchObject(
      NOT_FOUND,
    );
    expect((await toolRow(w.t, id))?.status).toBe("active");
  });

  it("gives an admin no removal path here: admin removal is a separate function", async () => {
    const w = setup();
    const id = await create(w.userA);
    await expect(w.admin.mutation(anyApi.tools.remove, { toolId: id })).rejects.toMatchObject(
      NOT_FOUND,
    );
    expect((await toolRow(w.t, id))?.status).toBe("active");
  });

  it("returns the same error for another user's, a missing and an already removed listing", async () => {
    const w = setup();
    const others = await create(w.userA, { name: "Others" });
    const removed = await create(w.userB, { name: "Removed" });
    await w.userB.mutation(anyApi.tools.remove, { toolId: removed });
    const missing = await create(w.userB, { name: "Missing" });
    await w.t.run(async (ctx) => ctx.db.delete(missing));

    const errors: unknown[] = [];
    for (const toolId of [others, removed, missing]) {
      const error = await w.userB.mutation(anyApi.tools.remove, { toolId }).catch((e: unknown) => e);
      errors.push(JSON.stringify((error as { data?: unknown }).data));
    }
    expect(errors).toEqual(Array(3).fill('{"code":"TOOL_NOT_FOUND"}'));
  });

  it("does not change the removal time when removal is repeated", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    const firstRemovedAt = (await toolRow(w.t, id))?.removedAt;
    // The test runtime commits at least 1 ms after the previous transaction.
    expect(firstRemovedAt).toBeGreaterThanOrEqual(NOON);
    expect(firstRemovedAt).toBeLessThanOrEqual(NOON + 5);
    vi.setSystemTime(NOON + 9_000);
    await expect(w.userA.mutation(anyApi.tools.remove, { toolId: id })).rejects.toMatchObject(
      NOT_FOUND,
    );
    expect((await toolRow(w.t, id))?.removedAt).toBe(firstRemovedAt);
  });

  it("rejects forged owner or status arguments", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    const intruder = await userIdOf(w.t, USER_B);
    await expect(
      w.userB.mutation(anyApi.tools.remove, { toolId: id, ownerId: intruder }),
    ).rejects.toThrow();
    await expect(
      w.userA.mutation(anyApi.tools.remove, { toolId: id, force: true }),
    ).rejects.toThrow();
    expect((await toolRow(w.t, id))?.status).toBe("active");
  });
});

describe("REQ-016-AC1/AC4: authenticated discovery", () => {
  it("rejects an anonymous caller", async () => {
    const w = setup();
    await create(w.userA);
    await expect(w.anonymous.query(anyApi.tools.listActive, {})).rejects.toMatchObject(
      UNAUTHENTICATED,
    );
  });

  it("rejects a signed-in caller who has no user row yet, without creating one", async () => {
    const w = setup();
    await expect(w.userA.query(anyApi.tools.listActive, {})).rejects.toMatchObject({
      data: { code: "USER_NOT_FOUND" },
    });
    expect(await w.t.run(async (ctx) => ctx.db.query("users").collect())).toEqual([]);
  });

  it("returns the allowed details and no owner or private field", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    const rows = await w.userB.query(anyApi.tools.listActive, {});
    expect(rows).toStrictEqual([
      { id, ...DRILL, available: true },
    ]);
    const json = JSON.stringify(rows);
    for (const leak of [
      "ownerId",
      "_creationTime",
      "createdAt",
      "updatedAt",
      "removedAt",
      "status",
      await userIdOf(w.t, USER_A),
      USER_A,
      ISSUER,
    ]) {
      expect(json, String(leak)).not.toContain(String(leak));
    }
  });

  it("shows an admin the same fields as any other user", async () => {
    const w = setup();
    await create(w.userA);
    await w.admin.mutation(anyApi.tools.register, {});
    const rows = (await w.admin.query(anyApi.tools.listActive, {})) as Record<string, unknown>[];
    expect(Object.keys(rows[0]).sort()).toEqual([
      "available",
      "category",
      "condition",
      "description",
      "id",
      "name",
    ]);
  });

  it("never lists removed listings", async () => {
    const w = setup();
    const id = await create(w.userA);
    await create(w.userA, { name: "Kept" });
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    const rows = (await w.userA.query(anyApi.tools.listActive, {})) as { name: string }[];
    expect(rows.map((row) => row.name)).toEqual(["Kept"]);
  });

  it("orders rows by name, then category, then id", async () => {
    const w = setup();
    await create(w.userA, { name: "Ladder", category: "tools" });
    await create(w.userA, { name: "Blender", category: "kitchen" });
    await create(w.userB, { name: "Ladder", category: "garden" });
    const rows = (await w.userA.query(anyApi.tools.listActive, {})) as {
      name: string;
      category: string;
    }[];
    expect(rows.map((row) => `${row.name}/${row.category}`)).toEqual([
      "Blender/kitchen",
      "Ladder/garden",
      "Ladder/tools",
    ]);
  });

  it("rejects client-supplied availability, date or owner arguments", async () => {
    const w = setup();
    await create(w.userA);
    for (const args of [{ available: true }, { today: "2020-01-01" }, { ownerId: "x" }]) {
      await expect(w.userA.query(anyApi.tools.listActive, args)).rejects.toThrow();
    }
  });
});

describe("REQ-016-AC2: availability comes from persisted state and the server clock", () => {
  async function availabilityOf(caller: Caller, toolId: ToolId) {
    const rows = (await caller.query(anyApi.tools.listActive, {})) as {
      id: unknown;
      available: boolean;
    }[];
    return rows.find((row) => row.id === toolId)?.available;
  }

  async function setupLoan(input: { status: LoanStatus; startDate: string; endDate: string }) {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, input);
    return { w, id };
  }

  it("is available with no loans", async () => {
    const w = setup();
    const id = await create(w.userA);
    expect(await availabilityOf(w.userA, id)).toBe(true);
  });

  it.each([
    ["starts today", "2026-12-28", "2026-12-30"],
    ["ends today", "2026-12-20", "2026-12-28"],
    ["covers today", "2026-12-27", "2026-12-29"],
    ["is overdue", "2026-12-20", "2026-12-27"],
  ])("is unavailable when an approved loan %s", async (_label, startDate, endDate) => {
    const { w, id } = await setupLoan({ status: "approved", startDate, endDate });
    expect(await availabilityOf(w.userB,id)).toBe(false);
  });

  it.each([
    ["only in the future", "approved", "2026-12-29", "2026-12-31"],
    ["returned", "returned", "2026-12-20", "2026-12-27"],
    ["pending today", "pending", TODAY, TODAY],
    ["declined today", "declined", TODAY, TODAY],
  ] as const)("is available when the loan is %s", async (_label, status, startDate, endDate) => {
    const { w, id } = await setupLoan({ status, startDate, endDate });
    expect(await availabilityOf(w.userB,id)).toBe(true);
  });

  it("treats 23:59:59.999Z on the end date as covered and 00:00:00.000Z next day as overdue", async () => {
    const { w, id } = await setupLoan({ status: "approved", startDate: "2026-12-26", endDate: TODAY });
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    expect(await availabilityOf(w.userB,id)).toBe(false);
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    expect(await availabilityOf(w.userB,id)).toBe(false);
  });

  it("becomes available again after the loan is returned", async () => {
    const { w, id } = await setupLoan({ status: "approved", startDate: "2026-12-20", endDate: "2026-12-27" });
    expect(await availabilityOf(w.userB,id)).toBe(false);
    await w.t.run(async (ctx) => {
      const rows = await ctx.db.query("borrowRequests").collect();
      for (const row of rows) await ctx.db.patch(row._id, { status: "returned" });
    });
    expect(await availabilityOf(w.userB,id)).toBe(true);
  });

  it("only considers loans of the same listing", async () => {
    const w = setup();
    const busy = await create(w.userA, { name: "Busy" });
    const idle = await create(w.userA, { name: "Idle" });
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, busy, USER_B, { status: "approved" });
    expect(await availabilityOf(w.userB,busy)).toBe(false);
    expect(await availabilityOf(w.userB,idle)).toBe(true);
  });
});

describe("REQ-016-AC3: category filter", () => {
  it("returns only the requested category", async () => {
    const w = setup();
    await create(w.userA, { name: "Drill", category: "tools" });
    await create(w.userA, { name: "Rake", category: "garden" });
    await create(w.userA, { name: "Spade", category: "garden" });
    const garden = (await w.userA.query(anyApi.tools.listActive, { category: "garden" })) as {
      name: string;
    }[];
    expect(garden.map((row) => row.name)).toEqual(["Rake", "Spade"]);
    expect(await w.userA.query(anyApi.tools.listActive, { category: "kitchen" })).toEqual([]);
    expect(await w.userA.query(anyApi.tools.listActive, {})).toHaveLength(3);
  });

  it("does not list removed listings in a filtered view", async () => {
    const w = setup();
    const id = await create(w.userA, { category: "garden" });
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    expect(await w.userA.query(anyApi.tools.listActive, { category: "garden" })).toEqual([]);
  });

  it("rejects an unknown category", async () => {
    const w = setup();
    await create(w.userA);
    await expect(w.userA.query(anyApi.tools.listActive, { category: "weapons" })).rejects.toThrow();
  });
});

describe("REQ-017-AC1/AC2, REQ-022-AC1: My listings", () => {
  it("rejects an anonymous caller", async () => {
    const w = setup();
    await expect(w.anonymous.query(anyApi.tools.listMine, {})).rejects.toMatchObject(UNAUTHENTICATED);
  });

  it("is empty for a user with no listings", async () => {
    const w = setup();
    await w.userA.mutation(anyApi.tools.register, {});
    expect(await w.userA.query(anyApi.tools.listMine, {})).toEqual([]);
  });

  it("shows only the caller's own listings, also to the admin", async () => {
    const w = setup();
    await create(w.userA, { name: "A one" });
    await create(w.userA, { name: "A two" });
    await create(w.userB, { name: "B one" });
    await create(w.admin, { name: "Admin one" });
    const names = async (caller: Caller) =>
      ((await caller.query(anyApi.tools.listMine, {})) as { name: string }[]).map((row) => row.name);
    expect(await names(w.userA)).toEqual(["A one", "A two"]);
    expect(await names(w.userB)).toEqual(["B one"]);
    expect(await names(w.admin)).toEqual(["Admin one"]);
  });

  it("excludes removed listings (they are kept in the database)", async () => {
    const w = setup();
    const id = await create(w.userA, { name: "Gone" });
    await create(w.userA, { name: "Kept" });
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    const rows = (await w.userA.query(anyApi.tools.listMine, {})) as { name: string }[];
    expect(rows.map((row) => row.name)).toEqual(["Kept"]);
    expect(await allTools(w.t)).toHaveLength(2);
  });

  it("returns the listing details, availability and whether it is locked, with no owner field", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    expect(await w.userA.query(anyApi.tools.listMine, {})).toStrictEqual([
      { id, ...DRILL, available: true, locked: false },
    ]);
    await seedRequest(w, id, USER_B, { status: "pending" });
    expect(await w.userA.query(anyApi.tools.listMine, {})).toStrictEqual([
      { id, ...DRILL, available: true, locked: true },
    ]);
  });

  it("does not stay locked for declined or returned requests", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "declined" });
    await seedRequest(w, id, USER_B, { status: "returned", startDate: "2026-12-01", endDate: "2026-12-02" });
    const rows = (await w.userA.query(anyApi.tools.listMine, {})) as { locked: boolean }[];
    expect(rows[0].locked).toBe(false);
  });

  it("rejects forged owner arguments", async () => {
    const w = setup();
    await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    const victim = await userIdOf(w.t, USER_A);
    await expect(w.userB.query(anyApi.tools.listMine, { ownerId: victim })).rejects.toThrow();
  });
});

describe("register: the caller's own user row", () => {
  it("rejects an anonymous caller and creates nothing", async () => {
    const w = setup();
    await expect(w.anonymous.mutation(anyApi.tools.register, {})).rejects.toMatchObject(UNAUTHENTICATED);
    expect(await w.t.run(async (ctx) => ctx.db.query("users").collect())).toEqual([]);
  });

  it("creates the caller's row once and takes no arguments", async () => {
    const w = setup();
    await w.userA.mutation(anyApi.tools.register, {});
    await w.userA.mutation(anyApi.tools.register, {});
    const rows = await w.t.run(async (ctx) => ctx.db.query("users").collect());
    expect(rows.map((row) => row.subject)).toEqual([USER_A]);
    await expect(
      w.userA.mutation(anyApi.tools.register, { subject: USER_B }),
    ).rejects.toThrow();
  });
});
