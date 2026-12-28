// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_LIST_LIMIT } from "../../convex/lib/validators";
import {
  BORROWER,
  LENDER,
  NOON,
  TOOL_NOT_FOUND,
  USER_NOT_FOUND,
  WINDOW_MS,
  anyApi,
  failureOf,
  freezeClock,
  missingUserId,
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
} from "./support";

/*
 * Admin powers (REQ-021): remove any listing, view all loans, mark a lender
 * trusted. The real functions run on an in-memory Convex backend with a fixed
 * UTC clock and synthetic users (one admin, a lender, a borrower, a neighbour).
 * Live signed-in browser journeys are deferred.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

describe("REQ-021-AC1: admin identity comes from the server allowlist", () => {
  it("tells an allowlisted caller they are an admin and others they are not", async () => {
    const w = await ready();
    expect(await w.admin.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: true });
    expect(await w.lender.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
    expect(await w.neighbour.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
  });

  it("ignores admin-looking claims on a caller who is not on the allowlist", async () => {
    const w = await ready();
    const forged = w.t.withIdentity({
      issuer: "https://issuer.example",
      subject: LENDER,
      role: "admin",
      roles: ["admin"],
      isAdmin: true,
      admin: true,
      trusted: true,
    });
    expect(await forged.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
    const toolId = await tool(w);
    expect(await failureOf(forged.mutation(anyApi.admin.removeListing, { toolId }))).toEqual({ code: "FORBIDDEN" });
  });

  it("follows the allowlist on every call: removing an id removes the power at once", async () => {
    const w = await ready();
    const toolId = await tool(w);
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", "");
    expect(await w.admin.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
    expect(await failureOf(w.admin.mutation(anyApi.admin.removeListing, { toolId }))).toEqual({ code: "FORBIDDEN" });
    expect((await toolRow(w.t, toolId))?.status).toBe("active");
  });

  it("stores no role: the users table gains only the optional trusted-lender field", async () => {
    const w = await ready();
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });
    for (const row of await usersRows(w)) {
      expect(Object.keys(row).sort()).toEqual(
        row.subject === LENDER
          ? ["_creationTime", "_id", "createdAt", "issuer", "subject", "trustedLender"]
          : ["_creationTime", "_id", "createdAt", "issuer", "subject"],
      );
    }
  });
});

describe("REQ-021-AC2: an admin removes any listing and history is kept", () => {
  async function busyListing() {
    const w = await ready();
    const toolId = await tool(w);
    const pending = await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    const approved = await request(w, toolId, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-03" });
    const declined = await request(w, toolId, { status: "declined", startDate: "2027-03-01", endDate: "2027-03-02" });
    const returned = await request(w, toolId, { status: "returned", startDate: "2026-12-01", endDate: "2026-12-02" });
    return { w, toolId, ids: { pending, approved, declined, returned } };
  }

  it("soft-removes a listing that has pending and approved requests", async () => {
    const { w, toolId } = await busyListing();
    const before = await toolRow(w.t, toolId);
    vi.setSystemTime(NOON + 60_000);

    const result = await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    expect(result).toEqual({ status: "removed", alreadyRemoved: false });

    const after = await toolRow(w.t, toolId);
    expect(after).toMatchObject({ status: "removed" });
    expect(after?.removedAt).toBeGreaterThanOrEqual(NOON + 60_000);
    expect(after?.removedAt).toBeLessThanOrEqual(NOON + 60_000 + WINDOW_MS);
    expect(after?.updatedAt).toBe(after?.removedAt);
    // Everything else about the listing is unchanged.
    expect({ ...after, status: "x", removedAt: 0, updatedAt: 0 }).toEqual({
      ...before,
      status: "x",
      removedAt: 0,
      updatedAt: 0,
    });
  });

  it("never deletes the tool and never touches a request, in any status", async () => {
    const { w, toolId } = await busyListing();
    const requestsBefore = await requestsRows(w);
    const toolCount = (await toolsRows(w)).length;

    await w.admin.mutation(anyApi.admin.removeListing, { toolId });

    expect(await requestsRows(w)).toEqual(requestsBefore);
    expect((await toolsRows(w)).length).toBe(toolCount);
    const statuses = (await requestsRows(w)).map((row) => row.status).sort();
    expect(statuses).toEqual(["approved", "declined", "pending", "returned"]);
    for (const row of await requestsRows(w)) expect(row.toolId).toBe(toolId);
  });

  it("writes no lifecycle event and does not decline pending or return approved requests", async () => {
    const { w, toolId } = await busyListing();
    const events = await outboxCount(w);
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    expect(await outboxCount(w)).toBe(events);
    const rows = await requestsRows(w);
    expect(rows.find((row) => row.status === "pending")).not.toHaveProperty("decidedAt");
    expect(rows.find((row) => row.status === "approved")).not.toHaveProperty("returnedAt");
  });

  it("removes a listing the admin does not own, and one the admin owns", async () => {
    const w = await ready();
    const others = await tool(w);
    const own = await tool(w, w.admin, { name: "Hedge trimmer", category: "garden" });
    await w.admin.mutation(anyApi.admin.removeListing, { toolId: others });
    await w.admin.mutation(anyApi.admin.removeListing, { toolId: own });
    expect((await toolRow(w.t, others))?.status).toBe("removed");
    expect((await toolRow(w.t, own))?.status).toBe("removed");
  });

  it("takes the listing out of browsing, My listings and the public list", async () => {
    const w = await ready();
    const toolId = await tool(w);
    expect((await w.neighbour.query(anyApi.tools.listActive, {})).map((row: { id: string }) => row.id)).toContain(toolId);
    expect(await w.t.query(anyApi.publicTools.list, {})).toHaveLength(1);

    await w.admin.mutation(anyApi.admin.removeListing, { toolId });

    expect(await w.neighbour.query(anyApi.tools.listActive, {})).toEqual([]);
    expect(await w.lender.query(anyApi.tools.listMine, {})).toEqual([]);
    expect(await w.t.query(anyApi.publicTools.list, {})).toEqual([]);
    const listed = await w.admin.query(anyApi.admin.listListings, {});
    expect(listed.rows).toEqual([]);
  });

  it("makes approval of a pending request fail with TOOL_REMOVED and leaves it pending", async () => {
    const { w, toolId, ids } = await busyListing();
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    expect(await failureOf(w.lender.mutation(anyApi.requests.approve, { requestId: ids.pending }))).toEqual({
      code: "TOOL_REMOVED",
    });
    expect((await requestsRows(w)).find((row) => row._id === ids.pending)?.status).toBe("pending");
  });

  it("lets the owner still decline a pending request and the parties still return an approved loan", async () => {
    const { w, toolId, ids } = await busyListing();
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    await w.lender.mutation(anyApi.requests.decline, { requestId: ids.pending });
    const returned = await w.borrower.mutation(anyApi.loans.markReturned, { requestId: ids.approved });
    expect(returned).toMatchObject({ status: "returned", alreadyReturned: false });
    const rows = await requestsRows(w);
    expect(rows.find((row) => row._id === ids.pending)?.status).toBe("declined");
    expect(rows.find((row) => row._id === ids.approved)?.status).toBe("returned");
  });

  it("keeps the request history visible to both parties after removal", async () => {
    const { w, toolId } = await busyListing();
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    const incoming = await w.lender.query(anyApi.requests.listIncoming, {});
    const mine = await w.borrower.query(anyApi.requests.listMine, {});
    expect(incoming).toHaveLength(4);
    expect(mine).toHaveLength(4);
    for (const row of incoming) expect(row.toolName).toBe("Cordless drill");
  });

  it("is a stable no-op when the listing is already removed", async () => {
    const { w, toolId } = await busyListing();
    vi.setSystemTime(NOON + 1_000);
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    const first = await toolRow(w.t, toolId);

    vi.setSystemTime(NOON + 120_000);
    const again = await w.admin.mutation(anyApi.admin.removeListing, { toolId });

    expect(again).toEqual({ status: "removed", alreadyRemoved: true });
    expect(await toolRow(w.t, toolId)).toEqual(first);
  });

  it("returns TOOL_NOT_FOUND for a listing that does not exist", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await w.t.run(async (ctx) => ctx.db.delete(toolId));
    expect(await failureOf(w.admin.mutation(anyApi.admin.removeListing, { toolId }))).toEqual(TOOL_NOT_FOUND.data);
  });
});

describe("REQ-021-AC3: an admin views all loans", () => {
  it("lists requests of every status from every lender with the minimum fields", async () => {
    const w = await ready();
    const drill = await tool(w);
    const mower = await tool(w, w.neighbour, { name: "Lawn mower", category: "garden" });
    await request(w, drill, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    await request(w, drill, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-03" });
    await request(w, mower, { status: "declined", startDate: "2027-03-01", endDate: "2027-03-02" });
    await request(w, mower, { status: "returned", startDate: "2026-12-01", endDate: "2026-12-02" });

    const result = await w.admin.query(anyApi.admin.listLoans, {});

    expect(result.truncated).toBe(false);
    expect(result.rows).toHaveLength(4);
    expect(result.rows.map((row: { status: string }) => row.status).sort()).toEqual([
      "approved",
      "declined",
      "pending",
      "returned",
    ]);
    for (const row of result.rows) {
      expect(Object.keys(row).sort()).toEqual([
        "borrowerRef",
        "category",
        "endDate",
        "id",
        "lenderRef",
        "startDate",
        "status",
        "toolName",
      ]);
    }
    expect(new Set(result.rows.map((row: { toolName: string }) => row.toolName))).toEqual(
      new Set(["Cordless drill", "Lawn mower"]),
    );
  });

  it("carries no contact data, subject, issuer or raw user id", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await request(w, toolId, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-03" });
    const text = JSON.stringify(await w.admin.query(anyApi.admin.listLoans, {}));
    for (const hidden of [LENDER, BORROWER, "issuer.example", "@", String(await userId(w, LENDER)), String(await userId(w, BORROWER))]) {
      expect(text).not.toContain(hidden);
    }
    expect(text).toMatch(/Neighbour [0-9A-Z]{7}/);
  });

  it("uses the same reference for the same person everywhere", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    const loans = await w.admin.query(anyApi.admin.listLoans, {});
    const listings = await w.admin.query(anyApi.admin.listListings, {});
    const lenders = await w.admin.query(anyApi.admin.listLenders, {});
    const lenderRef = lenders.rows.find((row: { id: string }) => row.id === listings.rows[0].lenderId)?.ref;
    expect(lenderRef).toBeDefined();
    expect(loans.rows[0].lenderRef).toBe(listings.rows[0].lenderRef);
    expect(loans.rows[0].lenderRef).toBe(lenderRef);
    expect(loans.rows[0].borrowerRef).not.toBe(loans.rows[0].lenderRef);
  });

  it("still shows loans on a removed listing, with the name from when they were requested", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await request(w, toolId, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-03" });
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    const result = await w.admin.query(anyApi.admin.listLoans, {});
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ toolName: "Cordless drill", status: "approved" });
  });

  it("returns the newest requests first", async () => {
    const w = await ready();
    const toolId = await tool(w);
    const older = await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    vi.setSystemTime(NOON + 5_000);
    const newer = await request(w, toolId, { status: "pending", startDate: "2027-01-08", endDate: "2027-01-09" });
    const rows = (await w.admin.query(anyApi.admin.listLoans, {})).rows;
    expect(rows.map((row: { id: string }) => row.id)).toEqual([newer, older]);
  });

  it("is empty when there are no requests", async () => {
    const w = await ready();
    expect(await w.admin.query(anyApi.admin.listLoans, {})).toEqual({ rows: [], truncated: false });
  });

  it("is bounded: at most the limit is returned and truncation is reported", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await seedMany(w, toolId, ADMIN_LIST_LIMIT + 5);
    const result = await w.admin.query(anyApi.admin.listLoans, {});
    expect(result.rows).toHaveLength(ADMIN_LIST_LIMIT);
    expect(result.truncated).toBe(true);
  });

  it("does not report truncation at exactly the limit", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await seedMany(w, toolId, ADMIN_LIST_LIMIT);
    const result = await w.admin.query(anyApi.admin.listLoans, {});
    expect(result.rows).toHaveLength(ADMIN_LIST_LIMIT);
    expect(result.truncated).toBe(false);
  });

  it("bounds the listings and lenders lists the same way", async () => {
    const w = await ready();
    await w.t.run(async (ctx) => {
      const owner = (await ctx.db.query("users").collect())[0]._id;
      for (let index = 0; index < ADMIN_LIST_LIMIT + 3; index += 1) {
        await ctx.db.insert("tools", {
          ownerId: owner,
          name: `Tool ${index}`,
          category: "other",
          condition: "good",
          description: "",
          status: "active",
          createdAt: NOON,
          updatedAt: NOON,
        });
        await ctx.db.insert("users", { issuer: "https://issuer.example", subject: `user_synthetic_${index}`, createdAt: NOON });
      }
    });
    const listings = await w.admin.query(anyApi.admin.listListings, {});
    const lenders = await w.admin.query(anyApi.admin.listLenders, {});
    expect(listings.rows).toHaveLength(ADMIN_LIST_LIMIT);
    expect(listings.truncated).toBe(true);
    expect(lenders.rows).toHaveLength(ADMIN_LIST_LIMIT);
    expect(lenders.truncated).toBe(true);
  });
});

describe("REQ-021-AC2/AC4: listings and lenders for the admin page", () => {
  it("lists only active listings, with a lender reference and the trusted flag", async () => {
    const w = await ready();
    const active = await tool(w);
    const gone = await tool(w, w.lender, { name: "Old saw" });
    await w.admin.mutation(anyApi.admin.removeListing, { toolId: gone });
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });

    const result = await w.admin.query(anyApi.admin.listListings, {});

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      id: active,
      name: "Cordless drill",
      category: "tools",
      lenderId: await userId(w, LENDER),
      lenderTrusted: true,
    });
    expect(Object.keys(result.rows[0]).sort()).toEqual([
      "category",
      "id",
      "lenderId",
      "lenderRef",
      "lenderTrusted",
      "name",
    ]);
    const text = JSON.stringify(result);
    expect(text).not.toContain(LENDER);
    expect(text).not.toContain("issuer.example");
  });
});

describe("REQ-021-AC4: an admin marks a lender trusted", () => {
  it("defaults to not trusted, then sets and clears the flag", async () => {
    const w = await ready();
    const lenderId = await userId(w, LENDER);
    const row = (rows: { id: string; trustedLender: boolean }[]) => rows.find((r) => r.id === lenderId);

    expect(row((await w.admin.query(anyApi.admin.listLenders, {})).rows)?.trustedLender).toBe(false);

    expect(await w.admin.mutation(anyApi.admin.markTrusted, { userId: lenderId })).toEqual({ trustedLender: true });
    expect(row((await w.admin.query(anyApi.admin.listLenders, {})).rows)?.trustedLender).toBe(true);

    expect(await w.admin.mutation(anyApi.admin.unmarkTrusted, { userId: lenderId })).toEqual({ trustedLender: false });
    expect(row((await w.admin.query(anyApi.admin.listLenders, {})).rows)?.trustedLender).toBe(false);
  });

  it("is idempotent in both directions", async () => {
    const w = await ready();
    const lenderId = await userId(w, LENDER);
    expect(await w.admin.mutation(anyApi.admin.unmarkTrusted, { userId: lenderId })).toEqual({ trustedLender: false });
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: lenderId });
    expect(await w.admin.mutation(anyApi.admin.markTrusted, { userId: lenderId })).toEqual({ trustedLender: true });
    const stored = (await usersRows(w)).find((r) => r._id === lenderId);
    expect(stored?.trustedLender).toBe(true);
  });

  it("changes only the named user", async () => {
    const w = await ready();
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });
    const trusted = (await usersRows(w)).filter((r) => r.trustedLender === true).map((r) => r.subject);
    expect(trusted).toEqual([LENDER]);
  });

  it("returns a generic not-found for a user that does not exist, and changes nothing", async () => {
    const w = await ready();
    const before = await usersRows(w);
    const gone = await missingUserId(w);
    expect(await failureOf(w.admin.mutation(anyApi.admin.markTrusted, { userId: gone }))).toEqual(USER_NOT_FOUND.data);
    expect(await failureOf(w.admin.mutation(anyApi.admin.unmarkTrusted, { userId: gone }))).toEqual(USER_NOT_FOUND.data);
    expect(await usersRows(w)).toEqual(before);
  });

  it("writes no event and touches no listing or request", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    const [tools, requests, events] = [await toolsRows(w), await requestsRows(w), await outboxCount(w)];
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });
    expect(await toolsRows(w)).toEqual(tools);
    expect(await requestsRows(w)).toEqual(requests);
    expect(await outboxCount(w)).toBe(events);
  });

  it("grants no extra rights to the trusted lender", async () => {
    const w = await ready();
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });
    const others = await tool(w, w.neighbour, { name: "Lawn mower", category: "garden" });
    const pending = await request(w, others, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });

    expect(await failureOf(w.lender.mutation(anyApi.admin.removeListing, { toolId: others }))).toEqual({ code: "FORBIDDEN" });
    expect(await failureOf(w.lender.query(anyApi.admin.listLoans, {}))).toEqual({ code: "FORBIDDEN" });
    expect(await failureOf(w.lender.mutation(anyApi.tools.remove, { toolId: others }))).toEqual({ code: "TOOL_NOT_FOUND" });
    expect(await failureOf(w.lender.mutation(anyApi.requests.approve, { requestId: pending }))).toEqual({
      code: "REQUEST_NOT_FOUND",
    });
    expect((await toolRow(w.t, others))?.status).toBe("active");
  });

  it("never shows the badge on the public list or on browsing and My listings", async () => {
    const w = await ready();
    await tool(w);
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });

    const publicList = await w.t.query(anyApi.publicTools.list, {});
    expect(publicList).toEqual([{ name: "Cordless drill", category: "tools" }]);
    expect(JSON.stringify(publicList)).not.toMatch(/trusted/i);

    for (const rows of [
      await w.neighbour.query(anyApi.tools.listActive, {}),
      await w.lender.query(anyApi.tools.listMine, {}),
      await w.borrower.query(anyApi.requests.listMine, {}),
      await w.lender.query(anyApi.requests.listIncoming, {}),
    ]) {
      expect(JSON.stringify(rows)).not.toMatch(/trusted/i);
    }
  });

  it("only an authenticated admin view carries the flag", async () => {
    const w = await ready();
    await tool(w);
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });
    expect(JSON.stringify(await w.admin.query(anyApi.admin.listListings, {}))).toMatch(/lenderTrusted":true/);
    expect(JSON.stringify(await w.admin.query(anyApi.admin.listLenders, {}))).toMatch(/trustedLender":true/);
  });
});

describe("the admin cannot take part in requests they are not a party to", () => {
  it("gets the generic REQUEST_NOT_FOUND for approve, decline and return, and nothing changes", async () => {
    const w = await ready();
    const toolId = await tool(w);
    const pending = await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    const approved = await request(w, toolId, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-03" });
    const before = await requestsRows(w);
    const events = await outboxCount(w);

    for (const [fn, requestId] of [
      [anyApi.requests.approve, pending],
      [anyApi.requests.decline, pending],
      [anyApi.loans.markReturned, approved],
    ] as const) {
      expect(await failureOf(w.admin.mutation(fn, { requestId }))).toEqual({ code: "REQUEST_NOT_FOUND" });
    }

    expect(await requestsRows(w)).toEqual(before);
    expect(await outboxCount(w)).toBe(events);
  });

});

async function seedMany(w: Awaited<ReturnType<typeof ready>>, toolId: Parameters<typeof request>[1], count: number) {
  const lenderId = await userId(w, LENDER);
  const borrowerId = await userId(w, BORROWER);
  await w.t.run(async (ctx) => {
    for (let index = 0; index < count; index += 1) {
      await ctx.db.insert("borrowRequests", {
        toolId,
        borrowerId,
        ownerId: lenderId,
        toolNameAtRequest: "Cordless drill",
        categoryAtRequest: "tools",
        startDate: "2027-01-05",
        endDate: "2027-01-06",
        status: "declined",
        createdAt: NOON,
        updatedAt: NOON,
        decidedAt: NOON,
      });
    }
  });
}
