// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_LIST_LIMIT } from "../../convex/lib/validators";
import { ISSUER } from "../requests/support";
import {
  ADMIN,
  BORROWER,
  LENDER,
  NEIGHBOUR,
  NOON,
  anyApi,
  createRequest,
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
 * Extra negative and boundary cases for the admin functions (REQ-021-AC1 to AC5):
 * allowlist-only identity, malformed ids, removal edge cases, bounded lists that
 * keep the newest rows, trusted-lender flag behaviour and the limits of an admin
 * on requests they are not a party to. Fixed UTC clock, synthetic users only.
 * Rows are seeded before the clock moves to a boundary.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const FORBIDDEN = { code: "FORBIDDEN" };
const UNAUTHENTICATED = { code: "UNAUTHENTICATED" };

async function snapshot(w: World) {
  return {
    users: await usersRows(w),
    tools: await toolsRows(w),
    requests: await requestsRows(w),
    events: await outboxCount(w),
  };
}

describe("REQ-021-AC1: admin identity comes only from the server allowlist", () => {
  it("makes a caller an admin when the allowlist gains their subject, with spaces and gaps tolerated", async () => {
    const w = await ready();
    expect(await w.neighbour.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", ` ${ADMIN} ,, ${NEIGHBOUR} ,`);
    expect(await w.neighbour.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: true });
    expect(await w.admin.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: true });
    expect(await w.lender.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
    const toolId = await tool(w);
    await w.neighbour.mutation(anyApi.admin.removeListing, { toolId });
    expect((await toolRow(w.t, toolId))?.status).toBe("removed");
  });

  it("takes the power from the old admin when the allowlist is replaced", async () => {
    const w = await ready();
    const toolId = await tool(w);
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", NEIGHBOUR);
    expect(await failureOf(w.admin.mutation(anyApi.admin.removeListing, { toolId }))).toEqual(FORBIDDEN);
    expect(await failureOf(w.admin.query(anyApi.admin.listLoans, {}))).toEqual(FORBIDDEN);
    expect(await w.admin.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
  });

  it.each([
    ["a longer subject that starts with the admin subject", `${ADMIN}_2`],
    ["a different case", ADMIN.toUpperCase()],
    ["a shorter prefix", ADMIN.slice(0, -1)],
    ["an empty list", ""],
    ["only separators", ",, ,"],
  ])("does not treat the admin subject as allowlisted for %s", async (_label, list) => {
    const w = await ready();
    const toolId = await tool(w);
    const before = await snapshot(w);
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", list);
    expect(await w.admin.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
    expect(await failureOf(w.admin.mutation(anyApi.admin.removeListing, { toolId }))).toEqual(FORBIDDEN);
    expect(await snapshot(w)).toEqual(before);
  });

  it("does not let anything stored on a user row grant admin, including the trusted flag", async () => {
    const w = await ready();
    const toolId = await tool(w);
    const neighbourId = await userId(w, NEIGHBOUR);
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: neighbourId });
    // Flag set directly as well, in case a path other than markTrusted ever wrote it.
    await w.t.run(async (ctx) => ctx.db.patch(neighbourId, { trustedLender: true }));
    expect(await w.neighbour.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
    expect(await failureOf(w.neighbour.mutation(anyApi.admin.removeListing, { toolId }))).toEqual(FORBIDDEN);
    expect(await failureOf(w.neighbour.query(anyApi.admin.listLenders, {}))).toEqual(FORBIDDEN);
    expect((await toolRow(w.t, toolId))?.status).toBe("active");
  });

  it("keeps a former admin's user row and stores no role when they lose the allowlist entry", async () => {
    const w = await ready();
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", "");
    const adminRow = (await usersRows(w)).find((row) => row.subject === ADMIN);
    expect(adminRow).toBeDefined();
    expect(Object.keys(adminRow ?? {})).not.toContain("role");
    expect(Object.keys(adminRow ?? {})).not.toContain("isAdmin");
  });

  it.each([
    ["an empty subject", { issuer: ISSUER, subject: "" }],
    ["an empty issuer", { issuer: "", subject: ADMIN }],
  ])("treats a session with %s as unauthenticated for every admin function", async (_label, identity) => {
    const w = await ready();
    const toolId = await tool(w);
    const lenderId = await userId(w, LENDER);
    const caller = w.t.withIdentity(identity);
    const before = await snapshot(w);
    for (const call of [
      () => caller.query(anyApi.admin.isAdmin, {}),
      () => caller.query(anyApi.admin.listListings, {}),
      () => caller.query(anyApi.admin.listLoans, {}),
      () => caller.query(anyApi.admin.listLenders, {}),
      () => caller.mutation(anyApi.admin.removeListing, { toolId }),
      () => caller.mutation(anyApi.admin.markTrusted, { userId: lenderId }),
      () => caller.mutation(anyApi.admin.unmarkTrusted, { userId: lenderId }),
    ]) {
      expect(await failureOf(call())).toEqual(UNAUTHENTICATED);
    }
    expect(await snapshot(w)).toEqual(before);
  });

  it("rejects forged arguments from an anonymous caller before any handler runs", async () => {
    const w = await ready();
    const toolId = await tool(w);
    const before = await snapshot(w);
    await expect(w.anonymous.mutation(anyApi.admin.removeListing, { toolId, isAdmin: true })).rejects.toThrow();
    await expect(w.anonymous.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER), role: "admin" })).rejects.toThrow();
    await expect(w.anonymous.query(anyApi.admin.listLoans, { admin: true })).rejects.toThrow();
    expect(await snapshot(w)).toEqual(before);
  });
});

describe("REQ-021-AC2: removal edge cases", () => {
  it.each([
    ["a made-up string", "not-an-id"],
    ["null", null],
    ["a number", 7],
    ["an object", { id: "x" }],
    ["an array", []],
  ])("rejects %s as the listing id and changes nothing", async (_label, value) => {
    const w = await ready();
    await tool(w);
    const before = await snapshot(w);
    await expect(w.admin.mutation(anyApi.admin.removeListing, { toolId: value } as never)).rejects.toThrow();
    expect(await snapshot(w)).toEqual(before);
  });

  it("rejects a request id used as a listing id", async () => {
    const w = await ready();
    const toolId = await tool(w);
    const pending = await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    const before = await snapshot(w);
    await expect(w.admin.mutation(anyApi.admin.removeListing, { toolId: pending } as never)).rejects.toThrow();
    expect(await snapshot(w)).toEqual(before);
  });

  it("leaves the lender's other listings and other tools' requests alone", async () => {
    const w = await ready();
    const gone = await tool(w);
    const kept = await tool(w, w.lender, { name: "Ladder", category: "tools" });
    const keptRequest = await request(w, kept, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    await w.admin.mutation(anyApi.admin.removeListing, { toolId: gone });
    expect((await toolRow(w.t, kept))?.status).toBe("active");
    expect((await requestsRows(w)).find((row) => row._id === keptRequest)?.status).toBe("pending");
    expect(await w.lender.mutation(anyApi.requests.approve, { requestId: keptRequest })).toBeNull();
    expect((await requestsRows(w)).find((row) => row._id === keptRequest)?.status).toBe("approved");
  });

  it("keeps the first removedAt when the owner already removed the listing", async () => {
    const w = await ready();
    const toolId = await tool(w);
    vi.setSystemTime(NOON + 1_000);
    await w.lender.mutation(anyApi.tools.remove, { toolId });
    const first = await toolRow(w.t, toolId);
    expect(first?.status).toBe("removed");
    const before = await snapshot(w);

    vi.setSystemTime(NOON + 600_000);
    expect(await w.admin.mutation(anyApi.admin.removeListing, { toolId })).toEqual({
      status: "removed",
      alreadyRemoved: true,
    });
    expect(await toolRow(w.t, toolId)).toEqual(first);
    expect(await snapshot(w)).toEqual(before);
  });

  it("is stable across three removals in a row", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    const first = await toolRow(w.t, toolId);
    vi.setSystemTime(NOON + 86_400_000);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await w.admin.mutation(anyApi.admin.removeListing, { toolId })).toEqual({
        status: "removed",
        alreadyRemoved: true,
      });
    }
    expect(await toolRow(w.t, toolId)).toEqual(first);
  });

  it("refuses a new request on a removed listing with TOOL_REMOVED and writes nothing", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    const before = await snapshot(w);
    expect(
      await failureOf(createRequest(w.borrower, toolId, "2027-03-01", "2027-03-02")),
    ).toEqual({ code: "TOOL_REMOVED" });
    expect(await snapshot(w)).toEqual(before);
  });

  it("refuses approval of every pending request on the removed listing and writes no event", async () => {
    const w = await ready();
    const toolId = await tool(w);
    const first = await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    const second = await request(w, toolId, { status: "pending", startDate: "2027-04-05", endDate: "2027-04-06" });
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    const before = await snapshot(w);
    for (const requestId of [first, second]) {
      expect(await failureOf(w.lender.mutation(anyApi.requests.approve, { requestId }))).toEqual({
        code: "TOOL_REMOVED",
      });
    }
    expect(await snapshot(w)).toEqual(before);
  });

  it("does not remove anything when a normal user sends a real listing id of another lender", async () => {
    const w = await ready();
    const toolId = await tool(w);
    const before = await snapshot(w);
    expect(await failureOf(w.borrower.mutation(anyApi.admin.removeListing, { toolId }))).toEqual(FORBIDDEN);
    expect(await failureOf(w.borrower.mutation(anyApi.tools.remove, { toolId }))).toEqual({ code: "TOOL_NOT_FOUND" });
    expect(await snapshot(w)).toEqual(before);
  });
});

describe("REQ-021-AC3: all loans are bounded and carry no extra data", () => {
  async function seedLoans(w: World, toolId: Awaited<ReturnType<typeof tool>>, count: number) {
    const lenderId = await userId(w, LENDER);
    const borrowerId = await userId(w, BORROWER);
    // One transaction per row so creation order is unambiguous.
    for (let index = 0; index < count; index += 1) {
      await w.t.run(async (ctx) => {
        await ctx.db.insert("borrowRequests", {
          toolId,
          borrowerId,
          ownerId: lenderId,
          toolNameAtRequest: `Row ${index}`,
          categoryAtRequest: "tools",
          startDate: "2027-01-05",
          endDate: "2027-01-06",
          status: "declined",
          createdAt: NOON,
          updatedAt: NOON,
          decidedAt: NOON,
        });
      });
    }
  }

  it("keeps the newest rows and drops the oldest when over the limit", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await seedLoans(w, toolId, ADMIN_LIST_LIMIT + 1);
    const result = await w.admin.query(anyApi.admin.listLoans, {});
    const names = result.rows.map((row: { toolName: string }) => row.toolName);
    expect(result.truncated).toBe(true);
    expect(names).toHaveLength(ADMIN_LIST_LIMIT);
    expect(names[0]).toBe(`Row ${ADMIN_LIST_LIMIT}`);
    expect(names).not.toContain("Row 0");
    expect(names).toContain("Row 1");
  });

  it("does not report truncation one row below the limit", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await seedLoans(w, toolId, ADMIN_LIST_LIMIT - 1);
    const result = await w.admin.query(anyApi.admin.listLoans, {});
    expect(result.rows).toHaveLength(ADMIN_LIST_LIMIT - 1);
    expect(result.truncated).toBe(false);
  });

  it("exposes neither the tool id, the description nor the condition", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await request(w, toolId, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-03" });
    const text = JSON.stringify(await w.admin.query(anyApi.admin.listLoans, {}));
    expect(text).not.toContain(String(toolId));
    expect(text).not.toContain("18V with two batteries");
    expect(text).not.toMatch(/condition|description|ownerId|borrowerId|toolId|trusted/i);
  });

  it("lists loans where the admin is not a party, and a loan whose tool row was later removed", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await request(w, toolId, { status: "returned", startDate: "2026-12-01", endDate: "2026-12-02" });
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    const rows = (await w.admin.query(anyApi.admin.listLoans, {})).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "returned", startDate: "2026-12-01", endDate: "2026-12-02" });
  });

  it("gives a normal user or anonymous caller no loan data, even with a trusted flag", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await request(w, toolId, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-03" });
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, BORROWER) });
    expect(await failureOf(w.borrower.query(anyApi.admin.listLoans, {}))).toEqual(FORBIDDEN);
    expect(await failureOf(w.anonymous.query(anyApi.admin.listLoans, {}))).toEqual(UNAUTHENTICATED);
  });

  it("returns only the id, a reference and the flag for each lender", async () => {
    const w = await ready();
    const result = await w.admin.query(anyApi.admin.listLenders, {});
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) {
      expect(Object.keys(row).sort()).toEqual(["id", "ref", "trustedLender"]);
    }
    const text = JSON.stringify(result);
    for (const hidden of [ADMIN, LENDER, BORROWER, NEIGHBOUR, ISSUER]) expect(text).not.toContain(hidden);
  });

  it("does not list listings of an already removed tool and leaves out description data", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await tool(w, w.neighbour, { name: "Lawn mower", category: "garden" });
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    const result = await w.admin.query(anyApi.admin.listListings, {});
    expect(result.rows.map((row: { name: string }) => row.name)).toEqual(["Lawn mower"]);
    expect(JSON.stringify(result)).not.toMatch(/condition|description|18V/);
  });
});

describe("REQ-021-AC4: trusted lender flag", () => {
  it("lets an admin mark and unmark their own user row", async () => {
    const w = await ready();
    const adminId = await userId(w, ADMIN);
    expect(await w.admin.mutation(anyApi.admin.markTrusted, { userId: adminId })).toEqual({ trustedLender: true });
    expect(await w.admin.mutation(anyApi.admin.unmarkTrusted, { userId: adminId })).toEqual({ trustedLender: false });
  });

  it("leaves a user row untouched when unmarking someone who was never marked", async () => {
    const w = await ready();
    const lenderId = await userId(w, LENDER);
    const before = (await usersRows(w)).find((row) => row._id === lenderId);
    await w.admin.mutation(anyApi.admin.unmarkTrusted, { userId: lenderId });
    const after = (await usersRows(w)).find((row) => row._id === lenderId);
    expect(after).toEqual(before);
    expect(after).not.toHaveProperty("trustedLender");
  });

  it("reads false in the lender list after mark then unmark", async () => {
    const w = await ready();
    const lenderId = await userId(w, LENDER);
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: lenderId });
    await w.admin.mutation(anyApi.admin.unmarkTrusted, { userId: lenderId });
    const rows = (await w.admin.query(anyApi.admin.listLenders, {})).rows;
    expect(rows.find((row: { id: string }) => row.id === lenderId)?.trustedLender).toBe(false);
  });

  it.each([
    ["a made-up string", "not-an-id"],
    ["null", null],
    ["a number", 3],
  ])("rejects %s as the user id", async (_label, value) => {
    const w = await ready();
    const before = await snapshot(w);
    await expect(w.admin.mutation(anyApi.admin.markTrusted, { userId: value } as never)).rejects.toThrow();
    await expect(w.admin.mutation(anyApi.admin.unmarkTrusted, { userId: value } as never)).rejects.toThrow();
    expect(await snapshot(w)).toEqual(before);
  });

  it("does not let a normal user mark a stranger or a missing user, and gives the same refusal", async () => {
    const w = await ready();
    const before = await snapshot(w);
    const stranger = await userId(w, NEIGHBOUR);
    expect(await failureOf(w.lender.mutation(anyApi.admin.markTrusted, { userId: stranger }))).toEqual(FORBIDDEN);
    expect(await failureOf(w.lender.mutation(anyApi.admin.unmarkTrusted, { userId: stranger }))).toEqual(FORBIDDEN);
    expect(await snapshot(w)).toEqual(before);
  });

  it("grants no right over other people's listings or requests", async () => {
    const w = await ready();
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });
    const others = await tool(w, w.neighbour, { name: "Lawn mower", category: "garden" });
    const pending = await request(w, others, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    const before = await snapshot(w);

    expect(
      await failureOf(
        w.lender.mutation(anyApi.tools.update, {
          toolId: others,
          name: "Renamed",
          category: "garden",
          condition: "good",
          description: "",
        }),
      ),
    ).toEqual({ code: "TOOL_NOT_FOUND" });
    expect(await failureOf(w.lender.mutation(anyApi.requests.decline, { requestId: pending }))).toEqual({
      code: "REQUEST_NOT_FOUND",
    });
    expect(await failureOf(w.lender.mutation(anyApi.admin.markTrusted, { userId: await userId(w, BORROWER) }))).toEqual(
      FORBIDDEN,
    );
    expect(await snapshot(w)).toEqual(before);
  });

  it("does not let a trusted lender borrow their own tool", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });
    expect(await failureOf(createRequest(w.lender, toolId, "2027-03-01", "2027-03-02"))).toEqual({
      code: "SELF_BORROW_FORBIDDEN",
    });
  });

  it("changes nothing a borrower or the public sees when a lender is marked trusted", async () => {
    const w = await ready();
    await tool(w);
    const browseBefore = await w.neighbour.query(anyApi.tools.listActive, {});
    const publicBefore = await w.t.query(anyApi.publicTools.list, {});
    await w.admin.mutation(anyApi.admin.markTrusted, { userId: await userId(w, LENDER) });
    expect(await w.neighbour.query(anyApi.tools.listActive, {})).toEqual(browseBefore);
    expect(await w.t.query(anyApi.publicTools.list, {})).toEqual(publicBefore);
    expect(publicBefore).toEqual([{ name: "Cordless drill", category: "tools" }]);
  });
});

describe("an admin cannot decide requests on tools they do not own", () => {
  it("gets REQUEST_NOT_FOUND for every status and every decision, and nothing changes", async () => {
    const w = await ready();
    const toolId = await tool(w);
    const ids = {
      pending: await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" }),
      approved: await request(w, toolId, { status: "approved", startDate: "2027-02-01", endDate: "2027-02-03" }),
      declined: await request(w, toolId, { status: "declined", startDate: "2027-03-01", endDate: "2027-03-02" }),
      returned: await request(w, toolId, { status: "returned", startDate: "2026-12-01", endDate: "2026-12-02" }),
    };
    const before = await snapshot(w);
    for (const requestId of Object.values(ids)) {
      for (const fn of [anyApi.requests.approve, anyApi.requests.decline, anyApi.loans.markReturned]) {
        expect(await failureOf(w.admin.mutation(fn, { requestId }))).toEqual({ code: "REQUEST_NOT_FOUND" });
      }
    }
    expect(await snapshot(w)).toEqual(before);
  });

  it("still gets REQUEST_NOT_FOUND after the admin has removed the listing", async () => {
    const w = await ready();
    const toolId = await tool(w);
    const pending = await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    await w.admin.mutation(anyApi.admin.removeListing, { toolId });
    const before = await snapshot(w);
    expect(await failureOf(w.admin.mutation(anyApi.requests.approve, { requestId: pending }))).toEqual({
      code: "REQUEST_NOT_FOUND",
    });
    expect(await failureOf(w.admin.mutation(anyApi.requests.decline, { requestId: pending }))).toEqual({
      code: "REQUEST_NOT_FOUND",
    });
    expect(await snapshot(w)).toEqual(before);
  });

  it("does not show other people's requests or listings in the admin's own lists, and cannot edit or remove through owner functions", async () => {
    const w = await ready();
    const toolId = await tool(w);
    await request(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
    expect(await w.admin.query(anyApi.requests.listIncoming, {})).toEqual([]);
    expect(await w.admin.query(anyApi.requests.listMine, {})).toEqual([]);
    expect(await w.admin.query(anyApi.tools.listMine, {})).toEqual([]);
    expect(await failureOf(w.admin.mutation(anyApi.tools.remove, { toolId }))).toEqual({ code: "TOOL_NOT_FOUND" });
    expect((await toolRow(w.t, toolId))?.status).toBe("active");
  });
});
