// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BORROWER,
  LENDER,
  NOON,
  allRequests,
  createRequest,
  freezeClock,
  listTool,
  outboxRows,
  registerAll,
  removeToolDirectly,
  requestRow,
  restoreClock,
  setup,
  userIdOf,
} from "../requests/support";

/*
 * The outbox as the borrow functions use it (REQ-013-AC6, REQ-014-AC5,
 * REQ-015, REQ-020-AC4, REQ-022-AC3). Each successful transition writes exactly
 * one event for the right recipient; a refused transition writes none; the event
 * comes from the stored row.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

async function world() {
  const w = setup();
  await registerAll(w);
  const toolId = await listTool(w);
  const requestId = await createRequest(w.borrower, toolId, "2026-12-30", "2027-01-02");
  return { w, toolId, requestId };
}

type Payload = {
  occurredAt: number;
  recipient: { userId: string; role: string };
  request: { id: string; toolName: string; category: string; startDate: string; endDate: string; status: string };
  idempotencyKey: string;
};

describe("REQ-020-AC4: one event per successful transition, for the right person", () => {
  it.each([
    ["approve", "borrow_request.approved", "borrower", BORROWER],
    ["decline", "borrow_request.declined", "borrower", BORROWER],
  ] as const)("%s writes %s for the %s and nothing else", async (action, eventType, role, subject) => {
    const { w, requestId } = await world();
    const before = await outboxRows(w.t);
    await w.lender.mutation(anyApi.requests[action], { requestId });
    const added = (await outboxRows(w.t)).filter((row) => !before.some((old) => old._id === row._id));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ eventType, entityId: requestId, status: "pending", attemptCount: 0 });
    const payload = added[0].payload as Payload;
    expect(payload.recipient).toEqual({ userId: await userIdOf(w.t, subject), role });
  });

  it("return writes returned for the lender whichever party returns it", async () => {
    for (const who of ["borrower", "lender"] as const) {
      const { w, requestId } = await world();
      await w.lender.mutation(anyApi.requests.approve, { requestId });
      await w[who].mutation(anyApi.loans.markReturned, { requestId });
      const returned = (await outboxRows(w.t)).filter((row) => row.eventType === "borrow_request.returned");
      expect(returned).toHaveLength(1);
      expect((returned[0].payload as Payload).recipient).toEqual({
        userId: await userIdOf(w.t, LENDER),
        role: "lender",
      });
    }
  });

  it("each event's time is the transition time of its row", async () => {
    const { w, requestId } = await world();
    vi.setSystemTime(NOON + 10_000);
    await w.lender.mutation(anyApi.requests.approve, { requestId });
    vi.setSystemTime(NOON + 20_000);
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    const row = await requestRow(w.t, requestId);
    const byType = new Map((await outboxRows(w.t)).map((r) => [r.eventType, r.payload as Payload]));
    expect(byType.get("borrow_request.created")?.occurredAt).toBe(row?.createdAt);
    expect(byType.get("borrow_request.approved")?.occurredAt).toBe(row?.decidedAt);
    expect(byType.get("borrow_request.returned")?.occurredAt).toBe(row?.returnedAt);
  });
});

describe("REQ-020-AC4 / REQ-022-AC3: refused transitions write nothing", () => {
  it("every refusal leaves the outbox and the requests exactly as they were", async () => {
    const { w, toolId, requestId } = await world();
    await w.lender.mutation(anyApi.requests.approve, { requestId });
    const pending = await createRequest(w.neighbour, toolId, "2027-02-10", "2027-02-11");

    const rowsBefore = await allRequests(w.t);
    const outboxBefore = await outboxRows(w.t);

    const refusals: Promise<unknown>[] = [
      w.anonymous.mutation(anyApi.requests.approve, { requestId: pending }),
      w.borrower.mutation(anyApi.requests.approve, { requestId: pending }),
      w.neighbour.mutation(anyApi.requests.decline, { requestId }),
      w.admin.mutation(anyApi.requests.approve, { requestId: pending }),
      w.lender.mutation(anyApi.requests.approve, { requestId }),
      w.lender.mutation(anyApi.requests.decline, { requestId }),
      w.lender.mutation(anyApi.loans.markReturned, { requestId: pending }),
      w.admin.mutation(anyApi.loans.markReturned, { requestId }),
      w.anonymous.mutation(anyApi.loans.markReturned, { requestId }),
      w.lender.mutation(anyApi.requests.create, { toolId, startDate: "2027-01-01", endDate: "2027-01-01" }),
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-31", endDate: "2027-01-01" }),
    ];
    const settled = await Promise.allSettled(refusals);
    expect(settled.every((result) => result.status === "rejected")).toBe(true);

    expect(await allRequests(w.t)).toEqual(rowsBefore);
    expect(await outboxRows(w.t)).toEqual(outboxBefore);
  });

  it("a refused approval of a removed tool writes no event, and a later decline writes exactly one", async () => {
    const { w, toolId, requestId } = await world();
    await removeToolDirectly(w.t, toolId);
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "TOOL_REMOVED" },
    });
    expect((await outboxRows(w.t)).map((r) => r.eventType)).toEqual(["borrow_request.created"]);
    await w.lender.mutation(anyApi.requests.decline, { requestId });
    expect((await outboxRows(w.t)).map((r) => r.eventType).sort()).toEqual([
      "borrow_request.created",
      "borrow_request.declined",
    ]);
  });
});

describe("REQ-022-AC3: the event is built from the stored row", () => {
  it("carries the listing snapshot taken at request time, not the listing's later values", async () => {
    const { w, toolId, requestId } = await world();
    await w.t.run(async (ctx) => ctx.db.patch(toolId, { name: "Renamed drill", category: "garden" }));
    await w.lender.mutation(anyApi.requests.approve, { requestId });
    const approved = (await outboxRows(w.t)).find((r) => r.eventType === "borrow_request.approved");
    expect((approved?.payload as Payload).request).toEqual({
      id: requestId,
      toolName: "Cordless drill",
      category: "tools",
      startDate: "2026-12-30",
      endDate: "2027-01-02",
      status: "approved",
    });
    expect(JSON.stringify(approved)).not.toContain("Renamed");
  });

  it("holds only the allowed fields: no owner or borrower id key, subject, issuer or contact data", async () => {
    const { w, requestId } = await world();
    await w.lender.mutation(anyApi.requests.approve, { requestId });
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    for (const row of await outboxRows(w.t)) {
      const payload = row.payload as Payload;
      expect(Object.keys(payload).sort()).toEqual(
        ["eventId", "eventType", "idempotencyKey", "occurredAt", "recipient", "request", "schemaVersion"].sort(),
      );
      expect(Object.keys(payload.recipient).sort()).toEqual(["role", "userId"]);
      expect(JSON.stringify(row)).not.toMatch(/ownerId|borrowerId|subject|issuer|email|phone|address|description/i);
    }
  });

  it("uses a different dedupe key and event id for every event of every request", async () => {
    const { w, toolId, requestId } = await world();
    const other = await createRequest(w.neighbour, toolId, "2027-02-10", "2027-02-11");
    await w.lender.mutation(anyApi.requests.approve, { requestId });
    await w.lender.mutation(anyApi.requests.decline, { requestId: other });
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    const rows = await outboxRows(w.t);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((r) => r.dedupeKey)).size).toBe(5);
    expect(new Set(rows.map((r) => r.eventId)).size).toBe(5);
    for (const row of rows) expect(row.dedupeKey).toBe(`${row.eventType}:${row.entityId}`);
  });
});

describe("REQ-014-AC5: delivery state does not affect the lifecycle", () => {
  it("a sent, a delivering and an exhausted event for earlier steps do not block later transitions", async () => {
    const { w, requestId } = await world();
    const [created] = await outboxRows(w.t);
    await w.t.run(async (ctx) => ctx.db.patch(created._id, { status: "exhausted", attemptCount: 5 }));
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).resolves.toBeNull();
    await expect(w.borrower.mutation(anyApi.loans.markReturned, { requestId })).resolves.toMatchObject({
      alreadyReturned: false,
    });
    const rows = await outboxRows(w.t);
    expect(rows).toHaveLength(3);
    // The exhausted row is left exactly as the delivery side set it.
    expect(rows.find((r) => r._id === created._id)).toMatchObject({ status: "exhausted", attemptCount: 5 });
  });

  it("a retry of a lost response never adds a second event of the same type", async () => {
    const { w, requestId } = await world();
    await w.lender.mutation(anyApi.requests.approve, { requestId });
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
      await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toThrow();
    }
    const counts = new Map<string, number>();
    for (const row of await outboxRows(w.t)) counts.set(row.eventType, (counts.get(row.eventType) ?? 0) + 1);
    expect([...counts.values()].every((count) => count === 1)).toBe(true);
    expect(counts.size).toBe(3);
  });
});
