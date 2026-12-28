// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  BORROWER,
  LENDER,
  NEIGHBOUR,
  anyApi,
  failureOf,
  freezeClock,
  outboxCount,
  ready,
  request,
  requestsRows,
  restoreClock,
  tool,
  toolRow,
  toolsRows,
  userId,
  usersRows,
  type World,
} from "./support";

/*
 * Direct calls to every admin function (REQ-021-AC1, AC5). Anonymous callers get
 * UNAUTHENTICATED, signed-in users who are not on the allowlist get FORBIDDEN
 * (with or without a user row), and nothing changes. Forged role, admin, trusted
 * and owner arguments are rejected before any handler runs.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const UNAUTHENTICATED = { code: "UNAUTHENTICATED" };
const FORBIDDEN = { code: "FORBIDDEN" };

async function snapshot(w: World) {
  return {
    users: await usersRows(w),
    tools: await toolsRows(w),
    requests: await requestsRows(w),
    events: await outboxCount(w),
  };
}

async function fixture() {
  const w = await ready();
  const toolId = await tool(w);
  await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
  await request(w, toolId, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-03" });
  return { w, toolId, lenderId: await userId(w, LENDER) };
}

type Call = (caller: World["lender"], ids: { toolId: string; userId: string }) => Promise<unknown>;

const ADMIN_FUNCTIONS: [string, Call][] = [
  ["admin:isAdmin", (c) => c.query(anyApi.admin.isAdmin, {})],
  ["admin:listListings", (c) => c.query(anyApi.admin.listListings, {})],
  ["admin:listLoans", (c) => c.query(anyApi.admin.listLoans, {})],
  ["admin:listLenders", (c) => c.query(anyApi.admin.listLenders, {})],
  ["admin:removeListing", (c, ids) => c.mutation(anyApi.admin.removeListing, { toolId: ids.toolId } as never)],
  ["admin:markTrusted", (c, ids) => c.mutation(anyApi.admin.markTrusted, { userId: ids.userId } as never)],
  ["admin:unmarkTrusted", (c, ids) => c.mutation(anyApi.admin.unmarkTrusted, { userId: ids.userId } as never)],
];

// isAdmin only reports the caller's own role, so it answers false rather than refusing.
const ADMIN_ONLY = ADMIN_FUNCTIONS.filter(([name]) => name !== "admin:isAdmin");

describe("REQ-021-AC5: anonymous callers are refused", () => {
  it.each(ADMIN_FUNCTIONS)("%s gives UNAUTHENTICATED and changes nothing", async (_name, call) => {
    const { w, toolId, lenderId } = await fixture();
    const before = await snapshot(w);
    expect(await failureOf(call(w.anonymous as never, { toolId, userId: lenderId }))).toEqual(UNAUTHENTICATED);
    expect(await snapshot(w)).toEqual(before);
  });
});

describe("REQ-021-AC5: a normal user cannot invoke admin functions", () => {
  it.each(ADMIN_ONLY)("%s gives FORBIDDEN to the owner, a borrower and an unrelated user", async (_name, call) => {
    const { w, toolId, lenderId } = await fixture();
    const before = await snapshot(w);
    for (const caller of [w.lender, w.borrower, w.neighbour]) {
      expect(await failureOf(call(caller, { toolId, userId: lenderId }))).toEqual(FORBIDDEN);
    }
    expect(await snapshot(w)).toEqual(before);
    expect((await toolRow(w.t, toolId))?.status).toBe("active");
  });

  it.each(ADMIN_ONLY)("%s gives FORBIDDEN to a signed-in user who has no user row yet", async (_name, call) => {
    const { w, toolId, lenderId } = await fixture();
    const stranger = w.t.withIdentity({ issuer: "https://issuer.example", subject: "user_synthetic_stranger" });
    const before = await snapshot(w);
    expect(await failureOf(call(stranger, { toolId, userId: lenderId }))).toEqual(FORBIDDEN);
    // The refusal does not create a row for the caller.
    expect(await snapshot(w)).toEqual(before);
  });

  it("does not let a user mark themselves trusted", async () => {
    const { w, lenderId } = await fixture();
    expect(await failureOf(w.lender.mutation(anyApi.admin.markTrusted, { userId: lenderId }))).toEqual(FORBIDDEN);
    expect((await usersRows(w)).find((row) => row._id === lenderId)).not.toHaveProperty("trustedLender");
  });

  it("does not let a user clear another user's trusted flag", async () => {
    const { w, lenderId } = await fixture();
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: lenderId });
    expect(await failureOf(w.neighbour.mutation(anyApi.admin.unmarkTrusted, { userId: lenderId }))).toEqual(FORBIDDEN);
    expect((await usersRows(w)).find((row) => row._id === lenderId)?.trustedLender).toBe(true);
  });

  it("gives every refusal the same data, whatever the target", async () => {
    const { w, toolId } = await fixture();
    const ghost = await w.t.run(async (ctx) => {
      const id = await ctx.db.insert("users", { issuer: "https://issuer.example", subject: "user_synthetic_gone", createdAt: 1 });
      await ctx.db.delete(id);
      return id;
    });
    const refusals = [
      await failureOf(w.neighbour.mutation(anyApi.admin.markTrusted, { userId: ghost })),
      await failureOf(w.neighbour.mutation(anyApi.admin.markTrusted, { userId: await userId(w, BORROWER) })),
      await failureOf(w.neighbour.mutation(anyApi.admin.removeListing, { toolId })),
    ];
    for (const refusal of refusals) expect(refusal).toEqual(FORBIDDEN);
  });

  it("reports only false to a normal user who asks whether they are an admin", async () => {
    const w = await ready();
    for (const caller of [w.lender, w.borrower, w.neighbour]) {
      expect(await caller.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
    }
  });
});

describe("REQ-021-AC5: forged arguments cannot escalate", () => {
  const FORGED: [string, unknown][] = [
    ["role", "admin"],
    ["isAdmin", true],
    ["admin", true],
    ["trusted", true],
    ["trustedLender", true],
    ["ownerId", "x"],
    ["status", "removed"],
  ];

  it.each(FORGED)("rejects an extra %s argument on every admin function", async (key, value) => {
    const { w, toolId, lenderId } = await fixture();
    const before = await snapshot(w);
    for (const caller of [w.lender, w.admin]) {
      await expect(caller.mutation(anyApi.admin.removeListing, { toolId, [key]: value })).rejects.toThrow();
      await expect(caller.mutation(anyApi.admin.markTrusted, { userId: lenderId, [key]: value })).rejects.toThrow();
      await expect(caller.mutation(anyApi.admin.unmarkTrusted, { userId: lenderId, [key]: value })).rejects.toThrow();
      await expect(caller.query(anyApi.admin.listLoans, { [key]: value })).rejects.toThrow();
      await expect(caller.query(anyApi.admin.listListings, { [key]: value })).rejects.toThrow();
      await expect(caller.query(anyApi.admin.listLenders, { [key]: value })).rejects.toThrow();
      await expect(caller.query(anyApi.admin.isAdmin, { [key]: value })).rejects.toThrow();
    }
    expect(await snapshot(w)).toEqual(before);
  });

  it("rejects a missing, empty or mistyped target", async () => {
    const { w, toolId } = await fixture();
    const before = await snapshot(w);
    await expect(w.admin.mutation(anyApi.admin.removeListing, {})).rejects.toThrow();
    await expect(w.admin.mutation(anyApi.admin.removeListing, { toolId: "" })).rejects.toThrow();
    await expect(w.admin.mutation(anyApi.admin.markTrusted, {})).rejects.toThrow();
    // An id of the wrong table is refused by the argument validator.
    await expect(w.admin.mutation(anyApi.admin.markTrusted, { userId: toolId })).rejects.toThrow();
    await expect(w.admin.mutation(anyApi.admin.removeListing, { toolId: await userId(w, LENDER) })).rejects.toThrow();
    expect(await snapshot(w)).toEqual(before);
  });

  it("does not turn a forged claim in the session into the admin role", async () => {
    const { w, toolId, lenderId } = await fixture();
    const forged = w.t.withIdentity({
      issuer: "https://issuer.example",
      subject: NEIGHBOUR,
      role: "admin",
      roles: ["admin"],
      isAdmin: true,
      trusted: true,
    });
    expect(await failureOf(forged.mutation(anyApi.admin.removeListing, { toolId }))).toEqual(FORBIDDEN);
    expect(await failureOf(forged.mutation(anyApi.admin.markTrusted, { userId: lenderId }))).toEqual(FORBIDDEN);
    expect(await failureOf(forged.query(anyApi.admin.listLoans, {}))).toEqual(FORBIDDEN);
  });

  it("offers no function that stores or changes a role", async () => {
    // There is no way to give a user the admin role through any public function.
    const { w, lenderId } = await fixture();
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: lenderId });
    expect(await w.lender.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
    const lender = (await usersRows(w)).find((row) => row._id === lenderId);
    expect(Object.keys(lender ?? {})).not.toContain("role");
  });
});

describe("REQ-021-AC1: the admin role needs the allowlist and a user row", () => {
  it("refuses an allowlisted admin who has no user row with a stable not-found", async () => {
    const { w, toolId } = await fixture();
    await w.t.run(async (ctx) => {
      const rows = await ctx.db.query("users").collect();
      const admin = rows.find((row) => row.subject === "user_synthetic_admin");
      if (admin !== undefined) await ctx.db.delete(admin._id);
    });
    expect(await failureOf(w.admin.mutation(anyApi.admin.removeListing, { toolId }))).toEqual({ code: "USER_NOT_FOUND" });
    expect((await toolRow(w.t, toolId))?.status).toBe("active");
  });
});
