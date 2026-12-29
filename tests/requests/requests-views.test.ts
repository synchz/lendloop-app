// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BORROWER,
  ISSUER,
  LENDER,
  NEIGHBOUR,
  createRequest,
  freezeClock,
  listTool,
  registerAll,
  removeToolDirectly,
  restoreClock,
  seedRequest,
  setup,
  userIdOf,
} from "./support";

/*
 * Scoped views (REQ-018, REQ-019, REQ-022). "My requests" shows only the
 * caller's own borrowing. "Incoming requests" shows only requests on tools the
 * caller owns, with the least borrower information needed to decide.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const MY_FIELDS = ["category", "endDate", "id", "lastReminderAt", "overdue", "startDate", "status", "toolName"];
const INCOMING_FIELDS = [...MY_FIELDS, "borrowerRef"].sort();

async function world() {
  const w = setup();
  await registerAll(w);
  const drill = await listTool(w);
  const saw = await listTool(w, w.lender, { name: "Hand saw", category: "garden" });
  const neighbourTool = await listTool(w, w.neighbour, { name: "Ladder", category: "home" });
  const a = await createRequest(w.borrower, drill, "2027-01-10", "2027-01-12");
  const b = await createRequest(w.neighbour, drill, "2027-01-20", "2027-01-21");
  const c = await createRequest(w.borrower, saw, "2027-02-01", "2027-02-03");
  const d = await createRequest(w.lender, neighbourTool, "2027-02-10", "2027-02-11");
  return { w, drill, saw, neighbourTool, a, b, c, d };
}

describe("module surface", () => {
  it("the views are reads: nothing in them changes state", async () => {
    const { w } = await world();
    const before = await w.t.run(async (ctx) => ctx.db.query("borrowRequests").collect());
    await w.borrower.query(anyApi.requests.listMine, {});
    await w.lender.query(anyApi.requests.listIncoming, {});
    expect(await w.t.run(async (ctx) => ctx.db.query("borrowRequests").collect())).toEqual(before);
  });
});

describe("REQ-018-AC1/AC2: My requests", () => {
  it("rejects an anonymous caller and a caller without a user row", async () => {
    const { w } = await world();
    await expect(w.anonymous.query(anyApi.requests.listMine, {})).rejects.toMatchObject({
      data: { code: "UNAUTHENTICATED" },
    });
    const newcomer = w.t.withIdentity({ issuer: ISSUER, subject: "user_synthetic_newcomer" });
    await expect(newcomer.query(anyApi.requests.listMine, {})).rejects.toMatchObject({
      data: { code: "USER_NOT_FOUND" },
    });
  });

  it("shows only the caller's own requests, with the fields the borrower needs", async () => {
    const { w, a, c } = await world();
    const rows = await w.borrower.query(anyApi.requests.listMine, {});
    expect(rows.map((row: { id: string }) => row.id).sort()).toEqual([a, c].sort());
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(MY_FIELDS);
    const drill = rows.find((row: { id: string }) => row.id === a);
    expect(drill).toEqual({
      id: a,
      toolName: "Cordless drill",
      category: "tools",
      startDate: "2027-01-10",
      endDate: "2027-01-12",
      status: "pending",
      overdue: false,
      lastReminderAt: null,
    });
  });

  it("shows another borrower only their own request, and an admin only their own", async () => {
    const { w } = await world();
    const mine = await w.neighbour.query(anyApi.requests.listMine, {});
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ toolName: "Cordless drill", startDate: "2027-01-20" });
    const admin = await w.admin.query(anyApi.requests.listMine, {});
    expect(admin).toEqual([]);
  });

  it("reveals no unrelated borrower, owner or internal id", async () => {
    const { w, drill } = await world();
    const rows = await w.borrower.query(anyApi.requests.listMine, {});
    const json = JSON.stringify(rows);
    const lenderId = await userIdOf(w.t, LENDER);
    const neighbourId = await userIdOf(w.t, NEIGHBOUR);
    const borrowerId = await userIdOf(w.t, BORROWER);
    for (const leak of [lenderId, neighbourId, borrowerId, drill, LENDER, NEIGHBOUR, BORROWER, ISSUER]) {
      expect(json, String(leak)).not.toContain(leak);
    }
    expect(json).not.toMatch(/ownerId|borrowerId|toolId|subject|issuer|email|description|condition/i);
  });

  it("follows the request through approval and return, in words the borrower can read", async () => {
    const { w, a } = await world();
    await w.lender.mutation(anyApi.requests.approve, { requestId: a });
    expect((await w.borrower.query(anyApi.requests.listMine, {})).find((r: { id: string }) => r.id === a)).toMatchObject({
      status: "approved",
    });
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId: a });
    expect((await w.borrower.query(anyApi.requests.listMine, {})).find((r: { id: string }) => r.id === a)).toMatchObject({
      status: "returned",
      overdue: false,
    });
  });

  it("marks an unreturned approved loan overdue from the server clock only", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const id = await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-26", endDate: "2026-12-28" });
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    expect((await w.borrower.query(anyApi.requests.listMine, {}))[0]).toMatchObject({ id, overdue: false });
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    expect((await w.borrower.query(anyApi.requests.listMine, {}))[0]).toMatchObject({ id, overdue: true });
  });

  it("keeps the request visible, with its snapshot, after the listing is removed", async () => {
    const { w, drill } = await world();
    await removeToolDirectly(w.t, drill);
    const rows = await w.borrower.query(anyApi.requests.listMine, {});
    expect(rows.map((row: { toolName: string }) => row.toolName)).toContain("Cordless drill");
  });

  it("rejects a forged borrower or owner argument", async () => {
    const { w } = await world();
    await expect(w.borrower.query(anyApi.requests.listMine, { borrowerId: "x" })).rejects.toThrow();
    await expect(w.borrower.query(anyApi.requests.listMine, { ownerId: "x" })).rejects.toThrow();
  });

  it("is ordered the same way on every call", async () => {
    const { w } = await world();
    const first = await w.borrower.query(anyApi.requests.listMine, {});
    const second = await w.borrower.query(anyApi.requests.listMine, {});
    expect(second).toEqual(first);
  });
});

describe("REQ-019-AC1/AC2: Incoming requests", () => {
  it("rejects an anonymous caller and a caller without a user row", async () => {
    const { w } = await world();
    await expect(w.anonymous.query(anyApi.requests.listIncoming, {})).rejects.toMatchObject({
      data: { code: "UNAUTHENTICATED" },
    });
    const newcomer = w.t.withIdentity({ issuer: ISSUER, subject: "user_synthetic_newcomer" });
    await expect(newcomer.query(anyApi.requests.listIncoming, {})).rejects.toMatchObject({
      data: { code: "USER_NOT_FOUND" },
    });
  });

  it("shows only requests on the caller's own tools, with the least information needed to decide", async () => {
    const { w, a, b, c } = await world();
    const rows = await w.lender.query(anyApi.requests.listIncoming, {});
    expect(rows.map((row: { id: string }) => row.id).sort()).toEqual([a, b, c].sort());
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(INCOMING_FIELDS);
    const first = rows.find((row: { id: string }) => row.id === a);
    expect(first).toMatchObject({
      toolName: "Cordless drill",
      category: "tools",
      startDate: "2027-01-10",
      endDate: "2027-01-12",
      status: "pending",
      overdue: false,
      lastReminderAt: null,
    });
  });

  it("does not show a borrower's own requests, or another lender's, to the wrong caller", async () => {
    const { w, d } = await world();
    const borrowerView = await w.borrower.query(anyApi.requests.listIncoming, {});
    expect(borrowerView).toEqual([]);
    const neighbourView = await w.neighbour.query(anyApi.requests.listIncoming, {});
    expect(neighbourView.map((row: { id: string }) => row.id)).toEqual([d]);
    expect(await w.admin.query(anyApi.requests.listIncoming, {})).toEqual([]);
  });

  it("names a borrower only by a short reference: no contact data, ids or subject", async () => {
    const { w, a, b, c } = await world();
    const rows = (await w.lender.query(anyApi.requests.listIncoming, {})) as {
      id: string;
      borrowerRef: string;
    }[];
    const json = JSON.stringify(rows);
    const lenderId = await userIdOf(w.t, LENDER);
    const neighbourId = await userIdOf(w.t, NEIGHBOUR);
    const borrowerId = await userIdOf(w.t, BORROWER);
    for (const leak of [lenderId, neighbourId, borrowerId, BORROWER, NEIGHBOUR, LENDER, ISSUER]) {
      expect(json, String(leak)).not.toContain(leak);
    }
    expect(json).not.toMatch(/ownerId|borrowerId|toolId|subject|issuer|email|phone|address|description|condition/i);

    const ref = (id: string) => rows.find((row) => row.id === id)?.borrowerRef;
    // The same borrower has the same reference, and different borrowers differ.
    expect(ref(a)).toBe(ref(c));
    expect(ref(a)).not.toBe(ref(b));
    expect(ref(a)).toMatch(/^Neighbour [A-Z0-9]{7}$/);
  });

  it("lists settled requests with their status, so the owner can return an approved loan", async () => {
    const { w, a, b } = await world();
    await w.lender.mutation(anyApi.requests.approve, { requestId: a });
    await w.lender.mutation(anyApi.requests.decline, { requestId: b });
    const rows = await w.lender.query(anyApi.requests.listIncoming, {});
    const status = (id: string) => rows.find((row: { id: string }) => row.id === id)?.status;
    expect(status(a)).toBe("approved");
    expect(status(b)).toBe("declined");
  });

  it("keeps requests on a removed listing visible with their snapshot", async () => {
    const { w, saw } = await world();
    await removeToolDirectly(w.t, saw);
    const rows = await w.lender.query(anyApi.requests.listIncoming, {});
    expect(rows.map((row: { toolName: string }) => row.toolName)).toContain("Hand saw");
  });

  it("rejects a forged owner argument", async () => {
    const { w } = await world();
    await expect(w.neighbour.query(anyApi.requests.listIncoming, { ownerId: "x" })).rejects.toThrow();
  });
});
