// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BORROWER,
  LENDER,
  NEIGHBOUR,
  NOON,
  WINDOW_MS,
  createRequest,
  failureOf,
  freezeClock,
  listTool,
  missingRequestId,
  outboxRows,
  outboxTypes,
  registerAll,
  removeToolDirectly,
  requestRow,
  restoreClock,
  seedRequest,
  setup,
  userIdOf,
  type RequestStatus,
} from "../requests/support";

/*
 * Returning a loan (REQ-015, REQ-020, REQ-022). Only the borrower or the tool
 * owner can mark an approved loan returned. The time is the server's. A repeat
 * is idempotent: it reports that the loan was already returned and changes and
 * writes nothing.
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

describe("module surface", () => {
  it("exports exactly one function: marking a loan returned", async () => {
    const exported = Object.keys(await import("../../convex/loans")).sort();
    expect(exported).toEqual(["markReturned"]);
  });
});

describe("REQ-015-AC1/AC2/AC3: the borrower or the owner returns an approved loan", () => {
  it.each(["borrower", "lender"] as const)("%s marks it returned with the server's time", async (who) => {
    const { w, requestId } = await approvedLoan();
    vi.setSystemTime(NOON + 3_600_000);
    const result = await w[who].mutation(anyApi.loans.markReturned, { requestId });

    const row = await requestRow(w.t, requestId);
    expect(row).toMatchObject({ status: "returned" });
    expect(row?.returnedAt).toBeGreaterThanOrEqual(NOON + 3_600_000);
    expect(row?.returnedAt).toBeLessThanOrEqual(NOON + 3_600_000 + WINDOW_MS);
    expect(row?.updatedAt).toBe(row?.returnedAt);
    expect(result).toEqual({ status: "returned", returnedAt: row?.returnedAt, alreadyReturned: false });
  });

  it("rejects an anonymous caller", async () => {
    const { w, requestId } = await approvedLoan();
    await expect(w.anonymous.mutation(anyApi.loans.markReturned, { requestId })).rejects.toMatchObject({
      data: { code: "UNAUTHENTICATED" },
    });
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "approved" });
  });

  it.each([
    ["returnedAt", 1],
    ["status", "returned"],
    ["role", "admin"],
    ["borrowerId", "x"],
    ["ownerId", "x"],
    ["now", 1],
  ])("rejects a forged %s argument: the time and the parties are never accepted", async (field, value) => {
    const { w, requestId } = await approvedLoan();
    await expect(w.borrower.mutation(anyApi.loans.markReturned, { requestId, [field]: value })).rejects.toThrow();
    const row = await requestRow(w.t, requestId);
    expect(row).toMatchObject({ status: "approved" });
    expect(row).not.toHaveProperty("returnedAt");
  });

  it("queues exactly one returned event for the lender, timed with the return", async () => {
    const { w, requestId } = await approvedLoan();
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    const lenderId = await userIdOf(w.t, LENDER);
    const row = await requestRow(w.t, requestId);
    const returned = (await outboxRows(w.t)).filter((r) => r.eventType === "borrow_request.returned");
    expect(returned).toHaveLength(1);
    expect(returned[0]).toMatchObject({
      entityId: requestId,
      dedupeKey: `borrow_request.returned:${requestId}`,
      status: "pending",
      attemptCount: 0,
    });
    expect(returned[0].payload).toMatchObject({
      request: { id: requestId, status: "returned" },
      recipient: { userId: lenderId, role: "lender" },
      occurredAt: row?.returnedAt,
    });
  });

  it("works for a loan that has not started yet, and for one on a removed listing", async () => {
    const { w, toolId, requestId } = await approvedLoan();
    await removeToolDirectly(w.t, toolId);
    await expect(w.borrower.mutation(anyApi.loans.markReturned, { requestId })).resolves.toMatchObject({
      alreadyReturned: false,
    });
  });
});

describe("REQ-015-AC1 / REQ-022-AC2/AC3/AC4: nobody else may return it", () => {
  it("an unrelated user, the admin and a missing id all get the same generic error", async () => {
    const { w, toolId, requestId } = await approvedLoan();
    const missing = await missingRequestId(w, toolId);
    expect(await failureOf(w.neighbour.mutation(anyApi.loans.markReturned, { requestId }))).toEqual(NOT_FOUND);
    expect(await failureOf(w.admin.mutation(anyApi.loans.markReturned, { requestId }))).toEqual(NOT_FOUND);
    expect(await failureOf(w.borrower.mutation(anyApi.loans.markReturned, { requestId: missing }))).toEqual(NOT_FOUND);

    const row = await requestRow(w.t, requestId);
    expect(row).toMatchObject({ status: "approved" });
    expect(row).not.toHaveProperty("returnedAt");
    expect(await outboxTypes(w.t)).toEqual(["borrow_request.approved", "borrow_request.created"]);
  });

  it("an unrelated user learns nothing about a loan that is already returned", async () => {
    const { w, requestId } = await approvedLoan();
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    expect(await failureOf(w.neighbour.mutation(anyApi.loans.markReturned, { requestId }))).toEqual(NOT_FOUND);
    expect(await failureOf(w.admin.mutation(anyApi.loans.markReturned, { requestId }))).toEqual(NOT_FOUND);
  });

  it("another lender, who owns a different tool, cannot return this loan", async () => {
    const { w, requestId } = await approvedLoan();
    await listTool(w, w.neighbour, { name: "Hand saw" });
    expect(await failureOf(w.neighbour.mutation(anyApi.loans.markReturned, { requestId }))).toEqual(NOT_FOUND);
  });

  it("a user without a user row is refused", async () => {
    const { w, requestId } = await approvedLoan();
    const newcomer = w.t.withIdentity({ issuer: "https://issuer.example", subject: "user_synthetic_newcomer" });
    await expect(newcomer.mutation(anyApi.loans.markReturned, { requestId })).rejects.toMatchObject({
      data: { code: "USER_NOT_FOUND" },
    });
  });
});

describe("REQ-015-AC2 / REQ-020-AC1/AC2: only an approved loan can be returned", () => {
  it.each(["pending", "declined"] as const)(
    "refuses a %s request, for the borrower and the owner, and writes nothing",
    async (status: RequestStatus) => {
      const w = setup();
      await registerAll(w);
      const toolId = await listTool(w);
      const id = await seedRequest(w, toolId, { status, startDate: "2027-01-10", endDate: "2027-01-12" });
      const before = await requestRow(w.t, id);
      for (const who of ["borrower", "lender"] as const) {
        await expect(w[who].mutation(anyApi.loans.markReturned, { requestId: id })).rejects.toMatchObject({
          data: { code: "INVALID_STATE_TRANSITION" },
        });
      }
      expect(await requestRow(w.t, id)).toEqual(before);
      expect(await outboxRows(w.t)).toEqual([]);
    },
  );

  it("returned is terminal: it cannot be approved or declined afterwards", async () => {
    const { w, requestId } = await approvedLoan();
    await w.lender.mutation(anyApi.loans.markReturned, { requestId });
    for (const action of ["approve", "decline"] as const) {
      await expect(w.lender.mutation(anyApi.requests[action], { requestId })).rejects.toMatchObject({
        data: { code: "INVALID_STATE_TRANSITION" },
      });
    }
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "returned" });
  });
});

describe("REQ-015-AC4: a repeated return is idempotent", () => {
  it.each([
    ["the same borrower", "borrower", "borrower"],
    ["the owner after the borrower", "borrower", "lender"],
    ["the borrower after the owner", "lender", "borrower"],
    ["the same owner", "lender", "lender"],
  ] as const)("%s: reports already returned and changes nothing", async (_name, first, second) => {
    const { w, requestId } = await approvedLoan();
    const done = await w[first].mutation(anyApi.loans.markReturned, { requestId });
    const rowBefore = await requestRow(w.t, requestId);
    const outboxBefore = await outboxRows(w.t);

    vi.setSystemTime(NOON + 86_400_000);
    const again = await w[second].mutation(anyApi.loans.markReturned, { requestId });
    expect(again).toEqual({ status: "returned", returnedAt: done.returnedAt, alreadyReturned: true });
    expect(await requestRow(w.t, requestId)).toEqual(rowBefore);
    expect(await outboxRows(w.t)).toEqual(outboxBefore);
  });

  it("repeating many times writes one event in total", async () => {
    const { w, requestId } = await approvedLoan();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await w[attempt % 2 === 0 ? "borrower" : "lender"].mutation(anyApi.loans.markReturned, { requestId });
    }
    expect((await outboxRows(w.t)).filter((r) => r.eventType === "borrow_request.returned")).toHaveLength(1);
  });

  it("concurrent returns by both parties: one performs it, the other sees it already returned", async () => {
    const { w, requestId } = await approvedLoan();
    const results = await Promise.allSettled([
      w.borrower.mutation(anyApi.loans.markReturned, { requestId }),
      w.lender.mutation(anyApi.loans.markReturned, { requestId }),
    ]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    const values = results.map((r) => (r as PromiseFulfilledResult<{ alreadyReturned: boolean; returnedAt: number }>).value);
    expect(values.filter((v) => v.alreadyReturned)).toHaveLength(1);
    expect(values[0].returnedAt).toBe(values[1].returnedAt);
    expect((await outboxRows(w.t)).filter((r) => r.eventType === "borrow_request.returned")).toHaveLength(1);
  });
});

describe("REQ-015-AC5: the tool is available again, subject to other approved ranges", () => {
  async function availability(w: ReturnType<typeof setup>, toolId: string): Promise<boolean | undefined> {
    const rows = (await w.neighbour.query(anyApi.tools.listActive, {})) as { id: string; available: boolean }[];
    return rows.find((row) => row.id === toolId)?.available;
  }

  it("a loan that covers today makes the tool unavailable until it is returned", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const id = await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-27", endDate: "2026-12-30" });
    expect(await availability(w, toolId)).toBe(false);
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId: id });
    expect(await availability(w, toolId)).toBe(true);
  });

  it("an overdue loan makes it unavailable; returning it frees the tool but a future loan still blocks its dates", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const overdue = await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-20", endDate: "2026-12-26" });
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-05", endDate: "2027-01-06", borrower: NEIGHBOUR });
    expect(await availability(w, toolId)).toBe(false);

    await w.lender.mutation(anyApi.loans.markReturned, { requestId: overdue });
    expect(await availability(w, toolId)).toBe(true);
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-01-06", endDate: "2027-01-08" }),
    ).rejects.toMatchObject({ data: { code: "DATE_OVERLAP" } });
    await expect(createRequest(w.borrower, toolId, "2027-01-07", "2027-01-08")).resolves.toBeDefined();
  });

  it("stays unavailable while another approved loan still covers today", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const overdue = await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-20", endDate: "2026-12-26" });
    await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-28", endDate: "2026-12-29", borrower: NEIGHBOUR });
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId: overdue });
    expect(await availability(w, toolId)).toBe(false);
  });

  it("frees the dates of the returned loan for a new request and approval", async () => {
    const { w, toolId, requestId } = await approvedLoan();
    await expect(
      w.neighbour.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-31", endDate: "2027-01-01" }),
    ).rejects.toMatchObject({ data: { code: "DATE_OVERLAP" } });
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    const next = await createRequest(w.neighbour, toolId, "2026-12-31", "2027-01-01");
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: next })).resolves.toBeNull();
  });
});

describe("REQ-015 / REQ-020-AC4: atomic and independent of notification delivery", () => {
  it("writes neither the return nor the event when the event cannot be recorded", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const id = await seedRequest(w, toolId, {
      status: "approved",
      startDate: "2027-01-10",
      endDate: "2027-01-12",
      toolNameAtRequest: "x".repeat(81),
    });
    await expect(w.borrower.mutation(anyApi.loans.markReturned, { requestId: id })).rejects.toMatchObject({
      data: { code: "VALIDATION_ERROR" },
    });
    const row = await requestRow(w.t, id);
    expect(row).toMatchObject({ status: "approved" });
    expect(row).not.toHaveProperty("returnedAt");
    expect(await outboxRows(w.t)).toEqual([]);
  });

  it("returns while the notification service is down, without calling it", async () => {
    const { w, requestId } = await approvedLoan();
    const fetchSpy = vi.fn(() => {
      throw new Error("notification service unreachable");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("N8N_WEBHOOK_URL", "https://n8n.invalid/hook");
    await expect(w.borrower.mutation(anyApi.loans.markReturned, { requestId })).resolves.toMatchObject({
      alreadyReturned: false,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("a full lifecycle leaves one pending event per transition and no duplicates", async () => {
    const { w, requestId } = await approvedLoan();
    await w.borrower.mutation(anyApi.loans.markReturned, { requestId });
    await w.lender.mutation(anyApi.loans.markReturned, { requestId });
    const rows = await outboxRows(w.t);
    expect(rows.map((r) => r.eventType).sort()).toEqual([
      "borrow_request.approved",
      "borrow_request.created",
      "borrow_request.returned",
    ]);
    expect(new Set(rows.map((r) => r.dedupeKey)).size).toBe(3);
    expect(new Set(rows.map((r) => r.eventId)).size).toBe(3);
    expect(rows.every((r) => r.status === "pending" && r.attemptCount === 0)).toBe(true);

    const borrowerId = await userIdOf(w.t, BORROWER);
    const lenderId = await userIdOf(w.t, LENDER);
    const recipient = (type: string) =>
      (rows.find((r) => r.eventType === type)?.payload as { recipient: { userId: string } }).recipient.userId;
    expect(recipient("borrow_request.created")).toBe(lenderId);
    expect(recipient("borrow_request.approved")).toBe(borrowerId);
    expect(recipient("borrow_request.returned")).toBe(lenderId);
  });
});
