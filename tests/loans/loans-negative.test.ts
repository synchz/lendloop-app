// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NOON,
  WINDOW_MS,
  createRequest,
  failureOf,
  freezeClock,
  listTool,
  missingRequestId,
  outboxRows,
  registerAll,
  removeToolDirectly,
  requestRow,
  restoreClock,
  seedRequest,
  setup,
  type RequestStatus,
} from "../requests/support";

/*
 * Additional negative and boundary cases for returning a loan (REQ-015,
 * REQ-020, REQ-022). Only the borrower or the tool owner may return an approved
 * loan; everyone else gets the same answer as for a request that does not exist.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const NOT_FOUND = { code: "REQUEST_NOT_FOUND" };

async function approvedLoan() {
  const w = setup();
  await registerAll(w);
  const toolId = await listTool(w);
  const requestId = await createRequest(w.borrower, toolId, "2026-12-30", "2027-01-02");
  await w.lender.mutation(anyApi.requests.approve, { requestId });
  return { w, toolId, requestId };
}

describe("REQ-015-AC1 / REQ-022-AC4: a stranger learns nothing about the request's state", () => {
  it.each(["pending", "approved", "declined", "returned"] as const)(
    "an unrelated user and the admin get the generic answer for a %s request",
    async (status: RequestStatus) => {
      const w = setup();
      await registerAll(w);
      const toolId = await listTool(w);
      const id = await seedRequest(w, toolId, { status, startDate: "2027-01-10", endDate: "2027-01-12" });
      const missing = await missingRequestId(w, toolId);
      const before = await requestRow(w.t, id);
      const absent = await failureOf(w.borrower.mutation(anyApi.loans.markReturned, { requestId: missing }));
      expect(absent).toEqual(NOT_FOUND);
      expect(await failureOf(w.neighbour.mutation(anyApi.loans.markReturned, { requestId: id }))).toEqual(absent);
      expect(await failureOf(w.admin.mutation(anyApi.loans.markReturned, { requestId: id }))).toEqual(absent);
      expect(await requestRow(w.t, id)).toEqual(before);
      expect(await outboxRows(w.t)).toEqual([]);
    },
  );

  it("the generic answer carries only the code", async () => {
    const { w, requestId } = await approvedLoan();
    const data = await failureOf(w.neighbour.mutation(anyApi.loans.markReturned, { requestId }));
    expect(Object.keys(data as object)).toEqual(["code"]);
  });
});

describe("REQ-015-AC2 / REQ-022-AC3: malformed ids and forged arguments", () => {
  it("a malformed id and a tool id are rejected and change nothing", async () => {
    const { w, toolId, requestId } = await approvedLoan();
    const before = await requestRow(w.t, requestId);
    for (const bad of ["not-an-id", "", toolId]) {
      const data = await failureOf(w.borrower.mutation(anyApi.loans.markReturned, { requestId: bad }));
      expect(data === undefined || JSON.stringify(data) === JSON.stringify(NOT_FOUND)).toBe(true);
    }
    expect(await requestRow(w.t, requestId)).toEqual(before);
  });

  it("an owner cannot name a different party or a time, even in the same call as the real id", async () => {
    const { w, requestId } = await approvedLoan();
    for (const extra of [{ callerId: "x" }, { returnedBy: "x" }, { returnedAt: NOON }, { isOwner: true }]) {
      await expect(w.lender.mutation(anyApi.loans.markReturned, { requestId, ...extra })).rejects.toThrow();
    }
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "approved" });
  });

  it("a missing argument is rejected", async () => {
    const { w } = await approvedLoan();
    await expect(w.borrower.mutation(anyApi.loans.markReturned, {})).rejects.toThrow();
  });
});

describe("REQ-015-AC2: the return changes only what it should", () => {
  it("sets status, returnedAt and updatedAt and leaves every other field alone", async () => {
    const { w, requestId } = await approvedLoan();
    const before = await requestRow(w.t, requestId);
    vi.setSystemTime(NOON + 120_000);
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    const after = await requestRow(w.t, requestId);
    const strip = (row: object | null | undefined): Record<string, unknown> => {
      const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
      delete copy.status;
      delete copy.returnedAt;
      delete copy.updatedAt;
      return copy;
    };
    expect(strip(after)).toEqual(strip(before));
    expect(after?.status).toBe("returned");
    expect(after?.returnedAt).toBeGreaterThanOrEqual(NOON + 120_000);
    expect(after?.returnedAt).toBeLessThanOrEqual(NOON + 120_000 + WINDOW_MS);
  });

  it("does not touch another request on the same tool", async () => {
    const { w, toolId, requestId } = await approvedLoan();
    const other = await createRequest(w.neighbour, toolId, "2027-02-01", "2027-02-02");
    const before = await requestRow(w.t, other);
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    expect(await requestRow(w.t, other)).toEqual(before);
  });

  it("an admin who owns the tool returns the loan; an admin who borrowed returns theirs", async () => {
    const w = setup();
    await registerAll(w);
    const adminTool = await listTool(w, w.admin, { name: "Admin ladder" });
    const lenderTool = await listTool(w);
    const first = await createRequest(w.borrower, adminTool, "2027-01-10", "2027-01-11");
    const second = await createRequest(w.admin, lenderTool, "2027-01-10", "2027-01-11");
    await w.admin.mutation(anyApi.requests.approve, { requestId: first });
    await w.lender.mutation(anyApi.requests.approve, { requestId: second });
    await expect(w.admin.mutation(anyApi.loans.markReturned, { requestId: first })).resolves.toMatchObject({
      alreadyReturned: false,
    });
    await expect(w.admin.mutation(anyApi.loans.markReturned, { requestId: second })).resolves.toMatchObject({
      alreadyReturned: false,
    });
  });
});

describe("REQ-015-AC4: a retry after a lost response", () => {
  it("returns the original time even after the clock has moved and the listing was removed", async () => {
    const { w, toolId, requestId } = await approvedLoan();
    vi.setSystemTime(NOON + 1_000);
    const first = await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    const rowBefore = await requestRow(w.t, requestId);
    const outboxBefore = await outboxRows(w.t);

    await removeToolDirectly(w.t, toolId);
    vi.setSystemTime(Date.parse("2027-06-01T00:00:00.000Z"));
    const retry = await w.lender.mutation(anyApi.loans.markReturned, { requestId });
    expect(retry).toEqual({ status: "returned", returnedAt: first.returnedAt, alreadyReturned: true });
    expect(await requestRow(w.t, requestId)).toEqual(rowBefore);
    expect(await outboxRows(w.t)).toEqual(outboxBefore);
  });

  it("falls back to the last update time when an older row has no return time", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const id = await seedRequest(w, toolId, { status: "returned", startDate: "2027-01-10", endDate: "2027-01-12" });
    await w.t.run(async (ctx) => {
      const row = await ctx.db.get(id);
      if (row === null) throw new Error("synthetic request missing");
      const { _id, _creationTime, returnedAt: _returnedAt, ...fields } = row;
      void _id;
      void _creationTime;
      void _returnedAt;
      await ctx.db.replace(id, { ...fields, updatedAt: NOON + 5 });
    });
    const row = await requestRow(w.t, id);
    expect(row).not.toHaveProperty("returnedAt");
    const answer = await w.borrower.mutation(anyApi.loans.markReturned, { requestId: id });
    expect(answer).toEqual({ status: "returned", returnedAt: NOON + 5, alreadyReturned: true });
  });

  it("a replay by a stranger is still refused, so the success answer is for parties only", async () => {
    const { w, requestId } = await approvedLoan();
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    expect(await failureOf(w.neighbour.mutation(anyApi.loans.markReturned, { requestId }))).toEqual(NOT_FOUND);
    expect(await failureOf(w.admin.mutation(anyApi.loans.markReturned, { requestId }))).toEqual(NOT_FOUND);
  });
});

describe("REQ-015 / REQ-018: returning an overdue loan on the UTC day boundary", () => {
  it("is overdue from 00:00:00.000Z after the end date, and not once it is returned", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const id = await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-26", endDate: "2026-12-28" });

    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    expect((await w.borrower.query(anyApi.requests.listMine, {}))[0]).toMatchObject({ id, overdue: true });
    expect((await w.lender.query(anyApi.requests.listIncoming, {}))[0]).toMatchObject({ id, overdue: true });

    const result = await w.lender.mutation(anyApi.loans.markReturned, { requestId: id });
    expect(result.returnedAt).toBeGreaterThanOrEqual(Date.parse("2026-12-29T00:00:00.000Z"));
    expect((await w.borrower.query(anyApi.requests.listMine, {}))[0]).toMatchObject({ id, status: "returned", overdue: false });
    expect((await w.lender.query(anyApi.requests.listIncoming, {}))[0]).toMatchObject({ id, overdue: false });
  });
});
