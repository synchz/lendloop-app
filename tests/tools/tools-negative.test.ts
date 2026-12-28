// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import type { DataModelFromSchemaDefinition, DocumentByName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import schema from "../../convex/schema";

/*
 * Independent negative and boundary tests for the listing functions
 * (REQ-011, REQ-012, REQ-016, REQ-017, REQ-022).
 *
 * Synthetic users only: one admin and two ordinary users. The clock is fixed.
 * For UTC boundary tests the rows are seeded first and the clock is moved to
 * the boundary afterwards, because convex-test runs each transaction at
 * max(clock, last commit + 1 ms).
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

beforeEach(() => {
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

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type ToolDoc = DocumentByName<DataModel, "tools">;
type ToolId = ToolDoc["_id"];

const DRILL = {
  name: "Cordless drill",
  category: "tools",
  condition: "good",
  description: "18V with two batteries",
} as const;

const EDIT = { name: "Impact driver", category: "tools", condition: "fair", description: "new" };

async function create(caller: Caller, overrides: Record<string, unknown> = {}) {
  return caller.mutation(anyApi.tools.create, { ...DRILL, ...overrides });
}

async function update(caller: Caller, toolId: ToolId, overrides: Record<string, unknown> = {}) {
  return caller.mutation(anyApi.tools.update, { toolId, ...EDIT, ...overrides });
}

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

async function errorDataOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => ({ data: "NO_ERROR" }),
    (e: unknown) => e as { data?: unknown },
  );
  return JSON.stringify(error.data);
}

describe("REQ-022-AC1: unauthenticated direct calls are rejected before any change", () => {
  it("rejects update and remove from an anonymous caller, even with forged arguments", async () => {
    const w = setup();
    const id = await create(w.userA);
    const before = await toolRow(w.t, id);
    await expect(update(w.anonymous, id, { ownerId: "forged" })).rejects.toThrow();
    await expect(
      w.anonymous.mutation(anyApi.tools.remove, { toolId: id, status: "removed" }),
    ).rejects.toThrow();
    expect(await toolRow(w.t, id)).toEqual(before);
  });

  it("rejects an anonymous create with a forged owner and writes no user or tool", async () => {
    const w = setup();
    await expect(create(w.anonymous, { ownerId: "forged" })).rejects.toThrow();
    expect(await allTools(w.t)).toEqual([]);
    expect(await w.t.run(async (ctx) => ctx.db.query("users").collect())).toEqual([]);
  });

  it("rejects an anonymous listActive and listMine with the same stable code", async () => {
    const w = setup();
    await create(w.userA);
    expect(await errorDataOf(w.anonymous.query(anyApi.tools.listActive, {}))).toBe(
      '{"code":"UNAUTHENTICATED"}',
    );
    expect(await errorDataOf(w.anonymous.query(anyApi.tools.listMine, {}))).toBe(
      '{"code":"UNAUTHENTICATED"}',
    );
  });

  it("rejects an anonymous category query without revealing any listing", async () => {
    const w = setup();
    await create(w.userA, { category: "garden" });
    expect(
      await errorDataOf(w.anonymous.query(anyApi.tools.listActive, { category: "garden" })),
    ).toBe('{"code":"UNAUTHENTICATED"}');
  });

  it("gives a signed-in caller with no user row no listMine data and creates no row", async () => {
    const w = setup();
    await create(w.userA);
    expect(await errorDataOf(w.userB.query(anyApi.tools.listMine, {}))).toBe(
      '{"code":"USER_NOT_FOUND"}',
    );
    expect(
      (await w.t.run(async (ctx) => ctx.db.query("users").collect())).map((row) => row.subject),
    ).toEqual([USER_A]);
  });
});

describe("REQ-012-AC3, REQ-022-AC3/AC4: forged owner, role and status", () => {
  it.each([
    ["ownerId", "forged-owner"],
    ["owner", "forged-owner"],
    ["status", "removed"],
    ["role", "admin"],
    ["trusted", true],
    ["available", false],
    ["removedAt", 1],
    ["updatedAt", 1],
  ])("rejects a forged %s on update and leaves the row byte-for-byte unchanged", async (key, value) => {
    const w = setup();
    const id = await create(w.userA);
    const before = await toolRow(w.t, id);
    await expect(update(w.userA, id, { [key]: value })).rejects.toThrow();
    expect(await toolRow(w.t, id)).toEqual(before);
  });

  it.each([
    ["ownerId", "forged-owner"],
    ["role", "admin"],
    ["status", "removed"],
    ["removedAt", 1],
  ])("rejects a forged %s on remove", async (key, value) => {
    const w = setup();
    const id = await create(w.userA);
    const before = await toolRow(w.t, id);
    await expect(
      w.userA.mutation(anyApi.tools.remove, { toolId: id, [key]: value }),
    ).rejects.toThrow();
    expect(await toolRow(w.t, id)).toEqual(before);
  });

  it("does not let the allowlisted admin claim another user's listing by naming themselves owner", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.admin.mutation(anyApi.tools.register, {});
    const adminId = await userIdOf(w.t, ADMIN);
    await expect(update(w.admin, id, { ownerId: adminId })).rejects.toThrow();
    expect((await toolRow(w.t, id))?.ownerId).toEqual(await userIdOf(w.t, USER_A));
  });

  it("rejects a toolId that is not a listing id", async () => {
    const w = setup();
    await create(w.userA);
    const someUser = await userIdOf(w.t, USER_A);
    await expect(w.userA.mutation(anyApi.tools.remove, { toolId: "not-an-id" })).rejects.toThrow();
    await expect(
      w.userA.mutation(anyApi.tools.remove, { toolId: someUser }),
    ).rejects.toThrow();
    expect(await allTools(w.t)).toHaveLength(1);
  });

  it("leaves a rival's listing untouched after repeated attempts by an unrelated user", async () => {
    const w = setup();
    const id = await create(w.userA);
    const before = await toolRow(w.t, id);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(update(w.userB, id)).rejects.toMatchObject({ data: { code: "TOOL_NOT_FOUND" } });
      await expect(
        w.userB.mutation(anyApi.tools.remove, { toolId: id }),
      ).rejects.toMatchObject({ data: { code: "TOOL_NOT_FOUND" } });
    }
    expect(await toolRow(w.t, id)).toEqual(before);
  });
});

describe("REQ-022-AC4: generic errors are identical for foreign, missing and removed listings", () => {
  async function targets(w: World) {
    const foreign = await create(w.userA, { name: "Foreign" });
    const removed = await create(w.userB, { name: "Removed" });
    await w.userB.mutation(anyApi.tools.remove, { toolId: removed });
    const missing = await create(w.userB, { name: "Missing" });
    await w.t.run(async (ctx) => ctx.db.delete(missing));
    return [foreign, removed, missing];
  }

  it("is the same payload for update, containing only the code", async () => {
    const w = setup();
    const ids = await targets(w);
    const payloads = [];
    for (const id of ids) payloads.push(await errorDataOf(update(w.userB, id)));
    expect(payloads).toEqual(Array(3).fill('{"code":"TOOL_NOT_FOUND"}'));
  });

  it("is the same payload for remove, containing only the code", async () => {
    const w = setup();
    const ids = await targets(w);
    const payloads = [];
    for (const id of ids) {
      payloads.push(await errorDataOf(w.userB.mutation(anyApi.tools.remove, { toolId: id })));
    }
    expect(payloads).toEqual(Array(3).fill('{"code":"TOOL_NOT_FOUND"}'));
  });

  it("is the same payload for a caller who has no user row yet", async () => {
    const w = setup();
    const foreign = await create(w.userA);
    const payload = await errorDataOf(update(w.userB, foreign));
    expect(payload).toBe('{"code":"TOOL_NOT_FOUND"}');
  });

  it("does not leak the lock to a non-owner of a locked listing on remove", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "approved" });
    expect(await errorDataOf(w.userB.mutation(anyApi.tools.remove, { toolId: id }))).toBe(
      '{"code":"TOOL_NOT_FOUND"}',
    );
  });

  it("is the same payload for the former owner of a removed listing and for a stranger", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    await w.userB.mutation(anyApi.tools.register, {});
    const former = await errorDataOf(w.userA.mutation(anyApi.tools.remove, { toolId: id }));
    const stranger = await errorDataOf(w.userB.mutation(anyApi.tools.remove, { toolId: id }));
    expect(former).toBe(stranger);
  });
});

describe("REQ-012-AC5: lock rules for owner edit and removal", () => {
  it("locks removal when both a pending and an approved request exist", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "pending", startDate: "2026-12-30", endDate: "2026-12-31" });
    await seedRequest(w, id, USER_B, { status: "approved", startDate: "2027-01-05", endDate: "2027-01-06" });
    expect(await errorDataOf(w.userA.mutation(anyApi.tools.remove, { toolId: id }))).toBe(
      '{"code":"LISTING_HAS_OPEN_REQUESTS"}',
    );
    expect(await errorDataOf(update(w.userA, id))).toBe('{"code":"LISTING_LOCKED_BY_REQUESTS"}');
    expect((await toolRow(w.t, id))?.status).toBe("active");
  });

  it("locks for a far-future approved request and for a long-past approved one", async () => {
    const w = setup();
    const future = await create(w.userA, { name: "Future" });
    const past = await create(w.userA, { name: "Past" });
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, future, USER_B, { status: "approved", startDate: "2030-01-01", endDate: "2030-01-02" });
    await seedRequest(w, past, USER_B, { status: "approved", startDate: "2020-01-01", endDate: "2020-01-02" });
    for (const id of [future, past]) {
      await expect(
        w.userA.mutation(anyApi.tools.remove, { toolId: id }),
      ).rejects.toMatchObject({ data: { code: "LISTING_HAS_OPEN_REQUESTS" } });
    }
  });

  it.each(["declined", "returned"] as const)(
    "allows removal when the only request is %s, and keeps that request unchanged",
    async (status) => {
      const w = setup();
      const id = await create(w.userA);
      await w.userB.mutation(anyApi.tools.register, {});
      await seedRequest(w, id, USER_B, { status });
      const before = await requestRows(w.t);
      await w.userA.mutation(anyApi.tools.remove, { toolId: id });
      expect(await requestRows(w.t)).toEqual(before);
      const row = await toolRow(w.t, id);
      expect(row).toMatchObject({ status: "removed" });
      // The test runtime commits each transaction at least 1 ms after the previous one.
      expect(typeof row?.removedAt).toBe("number");
      expect(row?.removedAt).toBeGreaterThanOrEqual(NOON);
      expect(row?.removedAt).toBeLessThanOrEqual(NOON + 5);
    },
  );

  it("unlocks once the pending request is settled", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "pending" });
    await expect(update(w.userA, id)).rejects.toMatchObject({
      data: { code: "LISTING_LOCKED_BY_REQUESTS" },
    });
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("borrowRequests").collect()) {
        await ctx.db.patch(row._id, { status: "declined" });
      }
    });
    await update(w.userA, id);
    expect(await toolRow(w.t, id)).toMatchObject(EDIT);
  });

  it("does not change request snapshots when the listing is edited or removed", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "returned" });
    await update(w.userA, id);
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    const rows = await requestRows(w.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      toolNameAtRequest: DRILL.name,
      categoryAtRequest: DRILL.category,
      toolId: id,
      status: "returned",
    });
  });

  it("soft removal leaves other listings of the same owner active", async () => {
    const w = setup();
    const gone = await create(w.userA, { name: "Gone" });
    const kept = await create(w.userA, { name: "Kept" });
    await w.userA.mutation(anyApi.tools.remove, { toolId: gone });
    expect((await toolRow(w.t, kept))?.status).toBe("active");
    expect(await allTools(w.t)).toHaveLength(2);
  });

  it("a failed locked removal does not write removedAt or touch updatedAt", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "approved" });
    const before = await toolRow(w.t, id);
    vi.setSystemTime(NOON + 10_000);
    await expect(w.userA.mutation(anyApi.tools.remove, { toolId: id })).rejects.toThrow();
    expect(await toolRow(w.t, id)).toEqual(before);
  });
});

describe("REQ-011-AC2, REQ-012-AC2: server validation in code points", () => {
  const EMOJI = "\u{1F600}"; // one code point, two UTF-16 units

  it("counts name length in code points: 80 emoji pass and 81 fail", async () => {
    const w = setup();
    await create(w.userA, { name: EMOJI.repeat(80) });
    await expect(create(w.userA, { name: EMOJI.repeat(81) })).rejects.toMatchObject({
      data: { code: "INVALID_TOOL_NAME" },
    });
    expect(await allTools(w.t)).toHaveLength(1);
  });

  it("counts the minimum name length in code points: 1 emoji fails and 2 pass", async () => {
    const w = setup();
    await expect(create(w.userA, { name: EMOJI })).rejects.toMatchObject({
      data: { code: "INVALID_TOOL_NAME" },
    });
    await create(w.userA, { name: EMOJI.repeat(2) });
    expect(await allTools(w.t)).toHaveLength(1);
  });

  it("counts description length in code points: 500 emoji pass and 501 fail", async () => {
    const w = setup();
    await create(w.userA, { description: EMOJI.repeat(500) });
    await expect(create(w.userA, { description: EMOJI.repeat(501) })).rejects.toMatchObject({
      data: { code: "INVALID_TOOL_DESCRIPTION" },
    });
    expect(await allTools(w.t)).toHaveLength(1);
  });

  it("measures the name after trimming: padding does not count and does not rescue", async () => {
    const w = setup();
    await create(w.userA, { name: "   ab   " });
    await expect(create(w.userA, { name: "   a   " })).rejects.toMatchObject({
      data: { code: "INVALID_TOOL_NAME" },
    });
    await expect(create(w.userA, { name: ` ${"n".repeat(81)} ` })).rejects.toMatchObject({
      data: { code: "INVALID_TOOL_NAME" },
    });
    expect(await allTools(w.t)).toHaveLength(1);
  });

  it("measures a decomposed accent as one code point after normalization", async () => {
    const w = setup();
    const id = await create(w.userA, { name: "é".repeat(80) });
    expect((await toolRow(w.t, id))?.name).toBe("é".repeat(80));
  });

  it("treats a whitespace-only description as empty and keeps line feeds", async () => {
    const w = setup();
    const empty = await create(w.userA, { name: "Empty one", description: "   " });
    const multi = await create(w.userA, { name: "Multi line", description: "line one\nline two" });
    expect((await toolRow(w.t, empty))?.description).toBe("");
    expect((await toolRow(w.t, multi))?.description).toBe("line one\nline two");
  });

  it.each([
    ["tab", "Drill\tbit"],
    ["delete", "Drill\u007fbit"],
    ["C1 control", "Drill\u0085bit"],
    ["line separator", "Drill bit"],
    ["paragraph separator", "Drill bit"],
    ["right-to-left override", "Drill‮bit"],
    ["left-to-right mark", "Drill‎bit"],
    ["isolate", "Drill⁦bit"],
    ["carriage return", "Drill\rbit"],
  ])("rejects a name with a %s", async (_label, name) => {
    const w = setup();
    await expect(create(w.userA, { name })).rejects.toMatchObject({
      data: { code: "INVALID_TOOL_NAME" },
    });
    expect(await allTools(w.t)).toEqual([]);
  });

  it.each([
    ["tab", "a\tb"],
    ["carriage return", "a\rb"],
    ["null", "a\u0000b"],
    ["C1 control", "a\u009fb"],
    ["line separator", "a b"],
    ["right-to-left override", "a‮b"],
  ])("rejects a description with a %s", async (_label, description) => {
    const w = setup();
    await expect(create(w.userA, { description })).rejects.toMatchObject({
      data: { code: "INVALID_TOOL_DESCRIPTION" },
    });
    expect(await allTools(w.t)).toEqual([]);
  });

  it("allows a zero-width joiner inside an emoji sequence", async () => {
    const w = setup();
    const id = await create(w.userA, { name: "Fixer \u{1F468}‍\u{1F527}" });
    expect(await toolRow(w.t, id)).toMatchObject({ name: "Fixer \u{1F468}‍\u{1F527}" });
  });

  it("rejects a non-string description", async () => {
    const w = setup();
    await expect(create(w.userA, { description: 5 })).rejects.toThrow();
    expect(await allTools(w.t)).toEqual([]);
  });

  it.each([
    ["category", { category: "weapons" }],
    ["category case", { category: "Tools" }],
    ["condition", { condition: "broken" }],
    ["condition case", { condition: "GOOD" }],
    ["empty category", { category: "" }],
    ["null condition", { condition: null }],
  ])("rejects an invalid %s on update and keeps the listing", async (_label, overrides) => {
    const w = setup();
    const id = await create(w.userA);
    await expect(update(w.userA, id, overrides)).rejects.toThrow();
    expect(await toolRow(w.t, id)).toMatchObject(DRILL);
  });

  it.each([
    ["name too short", { name: "x" }, "INVALID_TOOL_NAME"],
    ["name too long", { name: "n".repeat(81) }, "INVALID_TOOL_NAME"],
    ["name with control character", { name: "Drill\u0007" }, "INVALID_TOOL_NAME"],
    ["description too long", { description: "d".repeat(501) }, "INVALID_TOOL_DESCRIPTION"],
    ["description with control character", { description: "a\tb" }, "INVALID_TOOL_DESCRIPTION"],
  ])("rejects %s on update with a stable code and keeps the row", async (_label, overrides, code) => {
    const w = setup();
    const id = await create(w.userA);
    const before = await toolRow(w.t, id);
    expect(await errorDataOf(update(w.userA, id, overrides))).toBe(JSON.stringify({ code }));
    expect(await toolRow(w.t, id)).toEqual(before);
  });

  it("accepts the boundary lengths on update", async () => {
    const w = setup();
    const id = await create(w.userA);
    await update(w.userA, id, { name: "ab", description: "" });
    await update(w.userA, id, { name: "n".repeat(80), description: "d".repeat(500) });
    expect((await toolRow(w.t, id))?.name).toBe("n".repeat(80));
  });

  it("clears the description on update when none is sent", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userA.mutation(anyApi.tools.update, {
      toolId: id,
      name: EDIT.name,
      category: EDIT.category,
      condition: EDIT.condition,
    });
    expect((await toolRow(w.t, id))?.description).toBe("");
  });
});

describe("REQ-016-AC1/AC2/AC3: listActive", () => {
  type Row = { id: unknown; name: string; category: string; available: boolean };

  async function rows(caller: Caller, args: Record<string, unknown> = {}) {
    return (await caller.query(anyApi.tools.listActive, args)) as Row[];
  }

  it("includes other owners' active listings and excludes removed ones", async () => {
    const w = setup();
    await create(w.userA, { name: "A active" });
    const gone = await create(w.userA, { name: "A gone" });
    await create(w.userB, { name: "B active" });
    await w.userA.mutation(anyApi.tools.remove, { toolId: gone });
    expect((await rows(w.userB)).map((row) => row.name)).toEqual(["A active", "B active"]);
  });

  it("filters by category together with availability, and never returns other categories", async () => {
    const w = setup();
    const busy = await create(w.userA, { name: "Busy rake", category: "garden" });
    await create(w.userA, { name: "Free spade", category: "garden" });
    await create(w.userA, { name: "Drill", category: "tools" });
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, busy, USER_B, { status: "approved" });
    const garden = await rows(w.userB, { category: "garden" });
    expect(garden.map((row) => [row.name, row.available])).toEqual([
      ["Busy rake", false],
      ["Free spade", true],
    ]);
    expect(garden.every((row) => row.category === "garden")).toBe(true);
  });

  it("returns no owner id, subject, issuer or contact data for any caller kind", async () => {
    const w = setup();
    await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await w.admin.mutation(anyApi.tools.register, {});
    const ownerId = await userIdOf(w.t, USER_A);
    for (const caller of [w.userA, w.userB, w.admin]) {
      const json = JSON.stringify(await rows(caller));
      for (const leak of [String(ownerId), USER_A, USER_B, ADMIN, ISSUER, "ownerId", "email", "phone", "removedAt"]) {
        expect(json, leak).not.toContain(leak);
      }
    }
  });

  it("ignores a borrower's approved loan on a different listing and a pending one on the same", async () => {
    const w = setup();
    const target = await create(w.userA, { name: "Target" });
    const other = await create(w.userA, { name: "Other" });
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, other, USER_B, { status: "approved" });
    await seedRequest(w, target, USER_B, { status: "pending" });
    const byName = Object.fromEntries((await rows(w.userB)).map((row) => [row.name, row.available]));
    expect(byName).toEqual({ Other: false, Target: true });
  });

  it("is unavailable when any one of several loans covers today", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "approved", startDate: "2026-12-01", endDate: "2026-12-02" });
    await seedRequest(w, id, USER_B, { status: "approved", startDate: "2026-12-29", endDate: "2026-12-30" });
    await seedRequest(w, id, USER_B, { status: "approved", startDate: "2026-12-27", endDate: "2026-12-28" });
    expect((await rows(w.userB))[0].available).toBe(false);
  });

  it("is available between two approved loans that are both adjacent but not covering today", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "returned", startDate: "2026-12-26", endDate: "2026-12-27" });
    await seedRequest(w, id, USER_B, { status: "approved", startDate: "2026-12-29", endDate: "2026-12-30" });
    expect((await rows(w.userB))[0].available).toBe(true);
  });

  it("flips from available to unavailable exactly at 00:00:00.000Z of the loan's first day", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "approved", startDate: "2026-12-29", endDate: "2026-12-30" });
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    expect((await rows(w.userB))[0].available).toBe(true);
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    expect((await rows(w.userB))[0].available).toBe(false);
  });

  it("flips at the UTC year boundary", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "approved", startDate: "2027-01-01", endDate: "2027-01-01" });
    vi.setSystemTime(Date.parse("2026-12-31T23:59:59.999Z"));
    expect((await rows(w.userB))[0].available).toBe(true);
    vi.setSystemTime(Date.parse("2027-01-01T00:00:00.000Z"));
    expect((await rows(w.userB))[0].available).toBe(false);
  });

  it("stays unavailable through the whole last day and when the loan is overdue", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "approved", startDate: "2026-12-26", endDate: "2026-12-27" });
    for (const instant of [
      "2026-12-28T00:00:00.000Z",
      "2026-12-28T23:59:59.999Z",
      "2026-12-29T00:00:00.000Z",
    ]) {
      vi.setSystemTime(Date.parse(instant));
      expect((await rows(w.userB))[0].available, instant).toBe(false);
    }
  });

  it("does not trust a client-supplied clock, category object or availability", async () => {
    const w = setup();
    await create(w.userA);
    for (const args of [{ now: 0 }, { today: "2020-01-01" }, { available: true }, { category: { $ne: "x" } }]) {
      await expect(w.userA.query(anyApi.tools.listActive, args)).rejects.toThrow();
    }
  });

  it("returns an empty list, not an error, when nothing is listed", async () => {
    const w = setup();
    await w.userA.mutation(anyApi.tools.register, {});
    expect(await rows(w.userA)).toEqual([]);
    expect(await rows(w.userA, { category: "other" })).toEqual([]);
  });
});

describe("REQ-017-AC1/AC2: listMine", () => {
  type Row = { name: string; available: boolean; locked: boolean };

  async function mine(caller: Caller) {
    return (await caller.query(anyApi.tools.listMine, {})) as Row[];
  }

  it("never includes another user's listing, even one the caller has requested", async () => {
    const w = setup();
    const theirs = await create(w.userA, { name: "Theirs" });
    await create(w.userB, { name: "Mine" });
    await seedRequest(w, theirs, USER_B, { status: "approved" });
    expect((await mine(w.userB)).map((row) => row.name)).toEqual(["Mine"]);
  });

  it("shows the lock only for pending or approved requests", async () => {
    const w = setup();
    const a = await create(w.userA, { name: "A pending" });
    const b = await create(w.userA, { name: "B approved" });
    const c = await create(w.userA, { name: "C declined" });
    const d = await create(w.userA, { name: "D returned" });
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, a, USER_B, { status: "pending", startDate: "2027-02-01", endDate: "2027-02-02" });
    await seedRequest(w, b, USER_B, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-02" });
    await seedRequest(w, c, USER_B, { status: "declined" });
    await seedRequest(w, d, USER_B, { status: "returned" });
    expect((await mine(w.userA)).map((row) => [row.name, row.locked, row.available])).toEqual([
      ["A pending", true, true],
      ["B approved", true, true],
      ["C declined", false, true],
      ["D returned", false, true],
    ]);
  });

  it("reports unavailable while an approved loan covers today", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "approved" });
    expect(await mine(w.userA)).toMatchObject([{ available: false, locked: true }]);
  });

  it("leaves out removed listings but they stay stored with their history", async () => {
    const w = setup();
    const id = await create(w.userA);
    await w.userB.mutation(anyApi.tools.register, {});
    await seedRequest(w, id, USER_B, { status: "returned" });
    await w.userA.mutation(anyApi.tools.remove, { toolId: id });
    expect(await mine(w.userA)).toEqual([]);
    expect(await allTools(w.t)).toHaveLength(1);
    expect(await requestRows(w.t)).toHaveLength(1);
  });

  it("returns exactly the allowed fields", async () => {
    const w = setup();
    await create(w.userA);
    const [row] = (await w.userA.query(anyApi.tools.listMine, {})) as Record<string, unknown>[];
    expect(Object.keys(row).sort()).toEqual([
      "available",
      "category",
      "condition",
      "description",
      "id",
      "locked",
      "name",
    ]);
  });

  it.each([{ ownerId: "x" }, { status: "removed" }, { role: "admin" }])(
    "rejects the forged argument %j",
    async (args) => {
      const w = setup();
      await create(w.userA);
      await expect(w.userA.query(anyApi.tools.listMine, args)).rejects.toThrow();
    },
  );
});
