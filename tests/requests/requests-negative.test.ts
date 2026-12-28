// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN,
  BORROWER,
  NEIGHBOUR,
  NOON,
  allRequests,
  createRequest,
  failureOf,
  freezeClock,
  listTool,
  outboxRows,
  registerAll,
  removeToolDirectly,
  requestRow,
  restoreClock,
  seedRequest,
  setup,
  userIdOf,
} from "./support";

/*
 * Additional negative and boundary cases for creating and deciding requests
 * (REQ-013, REQ-014, REQ-020, REQ-022). Fixed UTC clock, synthetic users.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const NOT_FOUND = { code: "REQUEST_NOT_FOUND" };

async function world() {
  const w = setup();
  await registerAll(w);
  const toolId = await listTool(w);
  return { w, toolId };
}

describe("REQ-013-AC1 / REQ-022-AC3: more forged and malformed create arguments", () => {
  it.each([
    ["now", NOON],
    ["returnedAt", NOON],
    ["isAdmin", true],
    ["available", true],
    ["overdue", false],
    ["updatedAt", 1],
    ["categoryAtRequest", "garden"],
  ])("rejects a forged %s argument and writes nothing", async (field, value) => {
    const { w, toolId } = await world();
    await expect(
      w.borrower.mutation(anyApi.requests.create, {
        toolId,
        startDate: "2026-12-30",
        endDate: "2026-12-31",
        [field]: value,
      }),
    ).rejects.toThrow();
    expect(await allRequests(w.t)).toEqual([]);
    expect(await outboxRows(w.t)).toEqual([]);
  });

  it.each([
    ["a missing end date", { startDate: "2026-12-30" }],
    ["a missing start date", { endDate: "2026-12-30" }],
    ["a numeric date", { startDate: 20261230, endDate: "2026-12-31" }],
    ["a null date", { startDate: null, endDate: "2026-12-31" }],
    ["an array date", { startDate: ["2026-12-30"], endDate: "2026-12-31" }],
  ])("rejects %s and writes nothing", async (_name, extra) => {
    const { w, toolId } = await world();
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, ...extra })).rejects.toThrow();
    expect(await allRequests(w.t)).toEqual([]);
    expect(await outboxRows(w.t)).toEqual([]);
  });

  it("rejects a malformed tool id and an id from another table, writing nothing", async () => {
    const { w, toolId } = await world();
    const pending = await createRequest(w.borrower, toolId, "2026-12-30", "2026-12-31");
    for (const bad of ["not-an-id", "", pending]) {
      await expect(
        w.neighbour.mutation(anyApi.requests.create, { toolId: bad, startDate: "2026-12-30", endDate: "2026-12-31" }),
      ).rejects.toThrow();
    }
    expect(await allRequests(w.t)).toHaveLength(1);
    expect(await outboxRows(w.t)).toHaveLength(1);
  });

  it("an anonymous caller is refused before the tool is looked up, even for a missing tool", async () => {
    const { w, toolId } = await world();
    await w.t.run(async (ctx) => ctx.db.delete(toolId));
    await expect(
      w.anonymous.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-30", endDate: "2026-12-31" }),
    ).rejects.toMatchObject({ data: { code: "UNAUTHENTICATED" } });
  });
});

describe("REQ-013-AC3/AC4: the order of refusals is stable", () => {
  it("a removed tool is reported before the self-borrow rule", async () => {
    const { w, toolId } = await world();
    await removeToolDirectly(w.t, toolId);
    await expect(
      w.lender.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-30", endDate: "2026-12-31" }),
    ).rejects.toMatchObject({ data: { code: "TOOL_REMOVED" } });
  });

  it("the owner's own tool with bad dates is still reported as self-borrow", async () => {
    const { w, toolId } = await world();
    await expect(
      w.lender.mutation(anyApi.requests.create, { toolId, startDate: "nonsense", endDate: "nonsense" }),
    ).rejects.toMatchObject({ data: { code: "SELF_BORROW_FORBIDDEN" } });
  });

  it("bad dates are reported before an overlap with an approved loan", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-10", endDate: "2027-01-12", borrower: NEIGHBOUR });
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-01-12", endDate: "2027-01-10" }),
    ).rejects.toMatchObject({ data: { code: "INVALID_DATE_RANGE" } });
  });
});

describe("REQ-013-AC4: overlap edge cases", () => {
  it("a borrower is blocked by an approved loan of their own on the same dates", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-10", endDate: "2027-01-12", borrower: BORROWER });
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-01-12", endDate: "2027-01-13" }),
    ).rejects.toMatchObject({ data: { code: "DATE_OVERLAP" } });
  });

  it("a one-day approved loan blocks only that day", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-10", endDate: "2027-01-10", borrower: NEIGHBOUR });
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-01-10", endDate: "2027-01-10" }),
    ).rejects.toMatchObject({ data: { code: "DATE_OVERLAP" } });
    await expect(createRequest(w.borrower, toolId, "2027-01-09", "2027-01-09")).resolves.toBeDefined();
    await expect(createRequest(w.borrower, toolId, "2027-01-11", "2027-01-11")).resolves.toBeDefined();
  });

  it("the gap between two approved loans is requestable and one day more is not", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-10", endDate: "2027-01-11", borrower: NEIGHBOUR });
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-14", endDate: "2027-01-15", borrower: NEIGHBOUR });
    await expect(createRequest(w.borrower, toolId, "2027-01-12", "2027-01-13")).resolves.toBeDefined();
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-01-12", endDate: "2027-01-14" }),
    ).rejects.toMatchObject({ data: { code: "DATE_OVERLAP" } });
  });

  it("the same borrower cannot hold two identical pending requests (Decision 0012), and the refusal writes nothing", async () => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    const rowsBefore = await allRequests(w.t);
    const outboxBefore = await outboxRows(w.t);
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-01-10", endDate: "2027-01-12" }),
    ).rejects.toMatchObject({ data: { code: "DUPLICATE_PENDING_REQUEST" } });
    expect(await allRequests(w.t)).toEqual(rowsBefore);
    expect(await outboxRows(w.t)).toEqual(outboxBefore);
  });

  it("a refused creation does not change the rows that already exist", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-10", endDate: "2027-01-12", borrower: NEIGHBOUR });
    const before = await allRequests(w.t);
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-01-11", endDate: "2027-01-11" }),
    ).rejects.toThrow();
    expect(await allRequests(w.t)).toEqual(before);
    expect(await outboxRows(w.t)).toEqual([]);
  });
});

describe("REQ-013-AC2: the 90 day limit follows the UTC date", () => {
  it("day 90 is allowed until 23:59:59.999Z, and the limit moves one day at 00:00:00.000Z", async () => {
    const { w, toolId } = await world();
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    await expect(createRequest(w.borrower, toolId, "2027-03-28", "2027-03-28")).resolves.toBeDefined();
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-03-29", endDate: "2027-03-29" }),
    ).rejects.toMatchObject({ data: { code: "INVALID_DATE_RANGE" } });

    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    await expect(createRequest(w.borrower, toolId, "2027-03-29", "2027-03-29")).resolves.toBeDefined();
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-03-30", endDate: "2027-03-30" }),
    ).rejects.toMatchObject({ data: { code: "INVALID_DATE_RANGE" } });
  });
});

describe("REQ-014-AC1 / REQ-022-AC2: an admin who owns the tool decides like any owner, no more", () => {
  it("the admin approves a request on their own tool", async () => {
    const { w } = await world();
    const adminTool = await listTool(w, w.admin, { name: "Admin ladder" });
    const id = await createRequest(w.borrower, adminTool, "2027-01-10", "2027-01-12");
    await expect(w.admin.mutation(anyApi.requests.approve, { requestId: id })).resolves.toBeNull();
    expect(await requestRow(w.t, id)).toMatchObject({ status: "approved" });
  });

  it("the admin is forbidden on a request they made themselves", async () => {
    const { w, toolId } = await world();
    const id = await createRequest(w.admin, toolId, "2027-01-10", "2027-01-12");
    for (const action of ["approve", "decline"] as const) {
      await expect(w.admin.mutation(anyApi.requests[action], { requestId: id })).rejects.toMatchObject({
        data: { code: "FORBIDDEN" },
      });
    }
    expect(await requestRow(w.t, id)).toMatchObject({ status: "pending" });
  });

  it("the admin is refused on a request between two other users, as for a missing one", async () => {
    const { w, toolId } = await world();
    const id = await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    for (const action of ["approve", "decline"] as const) {
      expect(await failureOf(w.admin.mutation(anyApi.requests[action], { requestId: id }))).toEqual(NOT_FOUND);
    }
    const adminId = await userIdOf(w.t, ADMIN);
    expect(adminId).toBeDefined();
    expect(await requestRow(w.t, id)).toMatchObject({ status: "pending" });
  });
});

describe("REQ-014 / REQ-022: malformed and foreign ids on decisions", () => {
  it.each(["approve", "decline"] as const)("%s: a malformed id and a tool id are rejected and change nothing", async (action) => {
    const { w, toolId } = await world();
    const id = await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    const before = await allRequests(w.t);
    for (const bad of ["not-an-id", "", toolId]) {
      const data = await failureOf(w.lender.mutation(anyApi.requests[action], { requestId: bad }));
      // A malformed value never reveals anything about a real request.
      expect(data === undefined || JSON.stringify(data) === JSON.stringify(NOT_FOUND)).toBe(true);
    }
    expect(await allRequests(w.t)).toEqual(before);
    expect(await requestRow(w.t, id)).toMatchObject({ status: "pending" });
    expect(await outboxRows(w.t)).toHaveLength(1);
  });

  it.each(["approve", "decline"] as const)("%s: a caller with no user row is refused", async (action) => {
    const { w, toolId } = await world();
    const id = await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    const newcomer = w.t.withIdentity({ issuer: "https://issuer.example", subject: "user_synthetic_newcomer" });
    await expect(newcomer.mutation(anyApi.requests[action], { requestId: id })).rejects.toMatchObject({
      data: { code: "USER_NOT_FOUND" },
    });
  });
});

describe("REQ-014-AC3/AC4: a refused approval changes nothing", () => {
  async function refused(cause: "removed" | "expired" | "overlap" | "overdue") {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const requestId = await createRequest(w.borrower, toolId, "2026-12-30", "2027-01-02");
    if (cause === "removed") await removeToolDirectly(w.t, toolId);
    if (cause === "overlap") {
      await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-02", endDate: "2027-01-03", borrower: NEIGHBOUR });
    }
    if (cause === "overdue") {
      await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-20", endDate: "2026-12-27", borrower: NEIGHBOUR });
    }
    if (cause === "expired") vi.setSystemTime(Date.parse("2026-12-31T00:00:00.000Z"));
    return { w, requestId };
  }

  it.each([
    ["removed", "TOOL_REMOVED"],
    ["expired", "REQUEST_WINDOW_EXPIRED"],
    ["overlap", "DATE_OVERLAP"],
    ["overdue", "OVERDUE_LOAN_BLOCKING"],
  ] as const)("%s: gives %s, and leaves every row and the outbox as they were", async (cause, code) => {
    const { w, requestId } = await refused(cause);
    const rowsBefore = await allRequests(w.t);
    const outboxBefore = await outboxRows(w.t);
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({ data: { code } });
    expect(await allRequests(w.t)).toEqual(rowsBefore);
    expect(await outboxRows(w.t)).toEqual(outboxBefore);
  });

  it("a tool row that no longer exists is treated as removed", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const requestId = await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    await w.t.run(async (ctx) => ctx.db.delete(toolId));
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "TOOL_REMOVED" },
    });
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "pending" });
  });

  it("an expired window is reported before an overdue loan", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const requestId = await createRequest(w.borrower, toolId, "2026-12-30", "2026-12-31");
    await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-20", endDate: "2026-12-27", borrower: NEIGHBOUR });
    vi.setSystemTime(Date.parse("2026-12-31T00:00:00.000Z"));
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "REQUEST_WINDOW_EXPIRED" },
    });
  });

  it("a removed tool is reported before an expired window", async () => {
    const { w, requestId } = await refused("removed");
    vi.setSystemTime(Date.parse("2026-12-31T00:00:00.000Z"));
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "TOOL_REMOVED" },
    });
  });

  it("a one-day overlap at the shared boundary is refused and the next day is approved", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-08", endDate: "2027-01-10", borrower: NEIGHBOUR });
    // Creation refuses an overlap (REQ-013-AC4), so seed the pending touching request directly
    // to exercise the recheck at approval time.
    const touching = await seedRequest(w, toolId, { status: "pending", startDate: "2027-01-10", endDate: "2027-01-12" });
    const adjacent = await createRequest(w.neighbour, toolId, "2027-01-11", "2027-01-12");
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: touching })).rejects.toMatchObject({
      data: { code: "DATE_OVERLAP" },
    });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: adjacent })).resolves.toBeNull();
  });

  it.each(["declined", "returned"] as const)("a %s loan on the same dates does not block approval", async (status) => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    await seedRequest(w, toolId, { status, startDate: "2027-01-10", endDate: "2027-01-12", borrower: NEIGHBOUR });
    const requestId = await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).resolves.toBeNull();
  });
});

describe("REQ-014 / REQ-020: a decision changes only its own request", () => {
  it("approving one request leaves the other pending request on the tool untouched", async () => {
    const { w, toolId } = await world();
    const first = await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    const second = await createRequest(w.neighbour, toolId, "2027-02-10", "2027-02-12");
    const before = await requestRow(w.t, second);
    await w.lender.mutation(anyApi.requests.approve, { requestId: first });
    expect(await requestRow(w.t, second)).toEqual(before);
  });

  it("declining writes the decision time and nothing else on the row", async () => {
    const { w, toolId } = await world();
    const id = await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    const before = await requestRow(w.t, id);
    vi.setSystemTime(NOON + 1_000);
    await w.lender.mutation(anyApi.requests.decline, { requestId: id });
    const after = await requestRow(w.t, id);
    const strip = (row: object | null) => {
      const copy: Record<string, unknown> = { ...row };
      delete copy.status;
      delete copy.decidedAt;
      delete copy.updatedAt;
      return copy;
    };
    expect(strip(after)).toEqual(strip(before));
    expect(after).toMatchObject({ status: "declined" });
  });
});
