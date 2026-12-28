// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BORROWER,
  NEIGHBOUR,
  NOON,
  WINDOW_MS,
  allRequests,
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
} from "./support";

/*
 * Owner decisions (REQ-014, REQ-020, REQ-022). Only the tool owner decides, only
 * a pending request can be decided, and approval rechecks the tool, the window
 * and overlapping approved loans inside the same mutation.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const UNAUTHENTICATED = { data: { code: "UNAUTHENTICATED" } };
const NOT_FOUND = { code: "REQUEST_NOT_FOUND" };

async function world() {
  const w = setup();
  await registerAll(w);
  const toolId = await listTool(w);
  const requestId = await createRequest(w.borrower, toolId, "2026-12-30", "2027-01-02");
  return { w, toolId, requestId };
}

describe("REQ-014-AC1/AC5: the owner approves a pending request", () => {
  it("sets approved with a server decision time and queues the approved event for the borrower", async () => {
    const { w, requestId } = await world();
    vi.setSystemTime(NOON + 60_000);
    await w.lender.mutation(anyApi.requests.approve, { requestId });

    const row = await requestRow(w.t, requestId);
    expect(row).toMatchObject({ status: "approved" });
    expect(row?.decidedAt).toBeGreaterThanOrEqual(NOON + 60_000);
    expect(row?.decidedAt).toBeLessThanOrEqual(NOON + 60_000 + WINDOW_MS);
    expect(row?.updatedAt).toBe(row?.decidedAt);
    expect(row).not.toHaveProperty("returnedAt");

    const borrowerId = await userIdOf(w.t, BORROWER);
    const rows = await outboxRows(w.t);
    expect(rows.map((r) => r.eventType).sort()).toEqual(["borrow_request.approved", "borrow_request.created"]);
    const approved = rows.find((r) => r.eventType === "borrow_request.approved");
    expect(approved).toMatchObject({
      entityId: requestId,
      dedupeKey: `borrow_request.approved:${requestId}`,
      status: "pending",
      attemptCount: 0,
    });
    expect(approved?.payload).toMatchObject({
      request: { id: requestId, status: "approved" },
      recipient: { userId: borrowerId, role: "borrower" },
      occurredAt: row?.decidedAt,
    });
  });

  it.each(["approve", "decline"] as const)("%s: rejects an anonymous caller", async (action) => {
    const { w, requestId } = await world();
    await expect(w.anonymous.mutation(anyApi.requests[action], { requestId })).rejects.toMatchObject(UNAUTHENTICATED);
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "pending" });
    expect(await outboxTypes(w.t)).toEqual(["borrow_request.created"]);
  });

  it.each([
    ["status", "approved"],
    ["decidedAt", 1],
    ["ownerId", "x"],
    ["borrowerId", "x"],
    ["role", "admin"],
    ["startDate", "2026-12-28"],
  ])("rejects a forged %s argument on approve and decline", async (field, value) => {
    const { w, requestId } = await world();
    await expect(w.lender.mutation(anyApi.requests.decline, { requestId, [field]: value })).rejects.toThrow();
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId, [field]: value })).rejects.toThrow();
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "pending" });
    expect(await outboxTypes(w.t)).toEqual(["borrow_request.created"]);
  });
});

describe("REQ-014-AC1 / REQ-022-AC2/AC3/AC4: who may decide", () => {
  it.each(["approve", "decline"] as const)("%s: the borrower is forbidden on their own request", async (action) => {
    const { w, requestId } = await world();
    await expect(w.borrower.mutation(anyApi.requests[action], { requestId })).rejects.toMatchObject({
      data: { code: "FORBIDDEN" },
    });
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "pending" });
    expect(await outboxTypes(w.t)).toEqual(["borrow_request.created"]);
  });

  it.each(["approve", "decline"] as const)(
    "%s: an unrelated user, another lender, the admin and a missing id all get the same generic error",
    async (action) => {
      const { w, requestId, toolId } = await world();
      const missing = await missingRequestId(w, toolId);
      // The neighbour is a lender too, but not of this request's tool.
      await listTool(w, w.neighbour, { name: "Hand saw" });

      const stranger = await failureOf(w.neighbour.mutation(anyApi.requests[action], { requestId }));
      const admin = await failureOf(w.admin.mutation(anyApi.requests[action], { requestId }));
      const absent = await failureOf(w.lender.mutation(anyApi.requests[action], { requestId: missing }));
      expect(stranger).toEqual(NOT_FOUND);
      expect(admin).toEqual(NOT_FOUND);
      expect(absent).toEqual(NOT_FOUND);

      expect(await requestRow(w.t, requestId)).toMatchObject({ status: "pending" });
      expect(await outboxTypes(w.t)).toEqual(["borrow_request.created"]);
    },
  );

  it("an unrelated caller learns nothing from the state: a settled request gives the same error", async () => {
    const { w, requestId } = await world();
    await w.lender.mutation(anyApi.requests.decline, { requestId });
    const stranger = await failureOf(w.neighbour.mutation(anyApi.requests.approve, { requestId }));
    expect(stranger).toEqual(NOT_FOUND);
  });

  it("a user who has no user row yet is refused before any lookup", async () => {
    const { w, requestId } = await world();
    const newcomer = w.t.withIdentity({ issuer: "https://issuer.example", subject: "user_synthetic_newcomer" });
    await expect(newcomer.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "USER_NOT_FOUND" },
    });
  });
});

describe("REQ-014-AC2 / REQ-020-AC1/AC2: only pending requests can be decided", () => {
  it.each(["approved", "declined", "returned"] as const)(
    "refuses to approve or decline a %s request and changes nothing",
    async (status: RequestStatus) => {
      const w = setup();
      await registerAll(w);
      const toolId = await listTool(w);
      const id = await seedRequest(w, toolId, { status, startDate: "2027-01-10", endDate: "2027-01-12" });
      const before = await requestRow(w.t, id);
      for (const action of ["approve", "decline"] as const) {
        await expect(w.lender.mutation(anyApi.requests[action], { requestId: id })).rejects.toMatchObject({
          data: { code: "INVALID_STATE_TRANSITION" },
        });
      }
      expect(await requestRow(w.t, id)).toEqual(before);
      expect(await outboxRows(w.t)).toEqual([]);
    },
  );

  it("a decided request cannot be decided again, and no second event is written", async () => {
    const { w, requestId } = await world();
    await w.lender.mutation(anyApi.requests.approve, { requestId });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "INVALID_STATE_TRANSITION" },
    });
    await expect(w.lender.mutation(anyApi.requests.decline, { requestId })).rejects.toMatchObject({
      data: { code: "INVALID_STATE_TRANSITION" },
    });
    expect(await outboxTypes(w.t)).toEqual(["borrow_request.approved", "borrow_request.created"]);
  });

  it("declined is terminal", async () => {
    const { w, requestId } = await world();
    await w.lender.mutation(anyApi.requests.decline, { requestId });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "INVALID_STATE_TRANSITION" },
    });
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "declined" });
  });

  it("a borrower on a settled request gets the transition error, not a permission error", async () => {
    const { w, requestId } = await world();
    await w.lender.mutation(anyApi.requests.decline, { requestId });
    await expect(w.borrower.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "INVALID_STATE_TRANSITION" },
    });
  });
});

describe("REQ-014-AC5: the owner declines a pending request", () => {
  it("sets declined with a server decision time and queues the declined event for the borrower", async () => {
    const { w, requestId } = await world();
    vi.setSystemTime(NOON + 30_000);
    await w.lender.mutation(anyApi.requests.decline, { requestId });
    const row = await requestRow(w.t, requestId);
    expect(row).toMatchObject({ status: "declined" });
    expect(row?.decidedAt).toBeGreaterThanOrEqual(NOON + 30_000);
    expect(row?.decidedAt).toBeLessThanOrEqual(NOON + 30_000 + WINDOW_MS);
    expect(row).not.toHaveProperty("returnedAt");

    const borrowerId = await userIdOf(w.t, BORROWER);
    const declined = (await outboxRows(w.t)).find((r) => r.eventType === "borrow_request.declined");
    expect(declined?.payload).toMatchObject({
      request: { id: requestId, status: "declined" },
      recipient: { userId: borrowerId, role: "borrower" },
      occurredAt: row?.decidedAt,
    });
    expect(await outboxTypes(w.t)).toEqual(["borrow_request.created", "borrow_request.declined"]);
  });

  it("works on a request whose window has passed or whose tool is removed", async () => {
    const { w, toolId, requestId } = await world();
    await removeToolDirectly(w.t, toolId);
    vi.setSystemTime(Date.parse("2027-02-01T00:00:00.000Z"));
    await expect(w.lender.mutation(anyApi.requests.decline, { requestId })).resolves.toBeNull();
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "declined" });
  });
});

describe("REQ-014-AC3/AC4 / REQ-020-AC3: approval rechecks overlap atomically", () => {
  async function twoOverlapping() {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const first = await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    const second = await createRequest(w.neighbour, toolId, "2027-01-12", "2027-01-14");
    return { w, toolId, first, second };
  }

  it("approves the first and refuses the overlapping second with DATE_OVERLAP, which stays pending", async () => {
    const { w, first, second } = await twoOverlapping();
    await w.lender.mutation(anyApi.requests.approve, { requestId: first });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: second })).rejects.toMatchObject({
      data: { code: "DATE_OVERLAP" },
    });
    const row = await requestRow(w.t, second);
    expect(row).toMatchObject({ status: "pending" });
    expect(row).not.toHaveProperty("decidedAt");
    expect(await outboxTypes(w.t)).toEqual([
      "borrow_request.approved",
      "borrow_request.created",
      "borrow_request.created",
    ]);
  });

  it("the refused request can still be declined", async () => {
    const { w, first, second } = await twoOverlapping();
    await w.lender.mutation(anyApi.requests.approve, { requestId: first });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: second })).rejects.toThrow();
    await expect(w.lender.mutation(anyApi.requests.decline, { requestId: second })).resolves.toBeNull();
  });

  it("approves adjacent, non-overlapping requests for the same tool", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const first = await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    const second = await createRequest(w.neighbour, toolId, "2027-01-13", "2027-01-14");
    await w.lender.mutation(anyApi.requests.approve, { requestId: first });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: second })).resolves.toBeNull();
  });

  it("an approved loan created after the request was made still blocks it", async () => {
    const { w, toolId, first } = await twoOverlapping();
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-01-09", endDate: "2027-01-10", borrower: NEIGHBOUR });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: first })).rejects.toMatchObject({
      data: { code: "DATE_OVERLAP" },
    });
  });

  it("does not let another tool's loans block approval", async () => {
    const { w, first } = await twoOverlapping();
    const other = await listTool(w, w.lender, { name: "Hand saw" });
    await seedRequest(w, other, { status: "approved", startDate: "2027-01-10", endDate: "2027-01-12", borrower: NEIGHBOUR });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: first })).resolves.toBeNull();
  });

  it("concurrent approvals of overlapping requests: exactly one succeeds, the other gets DATE_OVERLAP", async () => {
    const { w, first, second } = await twoOverlapping();
    const results = await Promise.allSettled([
      w.lender.mutation(anyApi.requests.approve, { requestId: first }),
      w.lender.mutation(anyApi.requests.approve, { requestId: second }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({ data: { code: "DATE_OVERLAP" } });

    const rows = await allRequests(w.t);
    expect(rows.filter((r) => r.status === "approved")).toHaveLength(1);
    expect(rows.filter((r) => r.status === "pending")).toHaveLength(1);
    expect((await outboxRows(w.t)).filter((r) => r.eventType === "borrow_request.approved")).toHaveLength(1);
  });

  it("many concurrent approvals over one range leave exactly one approved loan", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const ids = [];
    for (let day = 10; day <= 14; day += 1) {
      // One borrower may not hold overlapping pending requests on a tool
      // (Decision 0012), so the overlapping pending rows are seeded directly.
      const borrower = day % 2 === 0 ? BORROWER : NEIGHBOUR;
      ids.push(await seedRequest(w, toolId, { status: "pending", startDate: `2027-01-${day}`, endDate: "2027-01-15", borrower }));
    }
    const results = await Promise.allSettled(
      ids.map((requestId) => w.lender.mutation(anyApi.requests.approve, { requestId })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toMatchObject({ data: { code: "DATE_OVERLAP" } });
    }
    const approved = (await allRequests(w.t)).filter((r) => r.status === "approved");
    expect(approved).toHaveLength(1);
    expect((await outboxRows(w.t)).filter((r) => r.eventType === "borrow_request.approved")).toHaveLength(1);
  });

  it("concurrent approval of the same request succeeds once and writes one event", async () => {
    const { w, requestId } = await world();
    const results = await Promise.allSettled([
      w.lender.mutation(anyApi.requests.approve, { requestId }),
      w.lender.mutation(anyApi.requests.approve, { requestId }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected[0].reason).toMatchObject({ data: { code: "INVALID_STATE_TRANSITION" } });
    expect((await outboxRows(w.t)).filter((r) => r.eventType === "borrow_request.approved")).toHaveLength(1);
  });

  it("concurrent approve and decline of one request: one wins, the other is refused", async () => {
    const { w, requestId } = await world();
    const results = await Promise.allSettled([
      w.lender.mutation(anyApi.requests.approve, { requestId }),
      w.lender.mutation(anyApi.requests.decline, { requestId }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const types = (await outboxTypes(w.t)).filter((type) => type !== "borrow_request.created");
    expect(types).toHaveLength(1);
  });
});

describe("REQ-014-AC3: approval rechecks the tool, the window and overdue loans", () => {
  it("refuses a request on a removed listing with TOOL_REMOVED and leaves it pending", async () => {
    const { w, toolId, requestId } = await world();
    await removeToolDirectly(w.t, toolId);
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "TOOL_REMOVED" },
    });
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "pending" });
    expect(await outboxTypes(w.t)).toEqual(["borrow_request.created"]);
  });

  it("refuses once the start date has passed with REQUEST_WINDOW_EXPIRED and leaves it pending", async () => {
    const { w, requestId } = await world();
    // The request starts on 2026-12-30 and was created above, so the clock may move now.
    vi.setSystemTime(Date.parse("2026-12-31T00:00:00.000Z"));
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "REQUEST_WINDOW_EXPIRED" },
    });
    const row = await requestRow(w.t, requestId);
    expect(row).toMatchObject({ status: "pending" });
    expect(row).not.toHaveProperty("decidedAt");
    expect(await outboxTypes(w.t)).toEqual(["borrow_request.created"]);
  });

  it("is still possible on the start date itself, and refused from the next UTC day", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const early = await createRequest(w.borrower, toolId, "2026-12-29", "2026-12-29");
    const late = await createRequest(w.neighbour, toolId, "2026-12-29", "2026-12-30");

    vi.setSystemTime(Date.parse("2026-12-29T23:59:59.999Z"));
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: early })).resolves.toBeNull();

    vi.setSystemTime(Date.parse("2026-12-30T00:00:00.000Z"));
    // The second request overlaps the first approved loan, but the window check
    // comes first: its start date (2026-12-29) is now in the past.
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: late })).rejects.toMatchObject({
      data: { code: "REQUEST_WINDOW_EXPIRED" },
    });
    expect(await requestRow(w.t, late)).toMatchObject({ status: "pending" });
    expect(await outboxTypes(w.t)).toEqual([
      "borrow_request.approved",
      "borrow_request.created",
      "borrow_request.created",
    ]);
  });

  it("refuses every approval while an unreturned loan on the tool is overdue, until it is returned", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const overdue = await seedRequest(w, toolId, {
      status: "approved",
      startDate: "2026-12-20",
      endDate: "2026-12-27",
      borrower: NEIGHBOUR,
    });
    const requestId = await createRequest(w.borrower, toolId, "2027-02-01", "2027-02-02");

    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "OVERDUE_LOAN_BLOCKING" },
    });
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "pending" });

    await w.lender.mutation(anyApi.loans.markReturned, { requestId: overdue });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).resolves.toBeNull();
  });

  it("is not blocked by an overdue loan on another tool", async () => {
    const { w, requestId } = await world();
    const other = await listTool(w, w.lender, { name: "Hand saw" });
    await seedRequest(w, other, { status: "approved", startDate: "2026-12-20", endDate: "2026-12-27", borrower: NEIGHBOUR });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).resolves.toBeNull();
  });

  it("is blocked from 00:00:00.000Z on the day after an approved loan's end date, not before", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-28", endDate: "2026-12-28", borrower: NEIGHBOUR });
    const requestId = await createRequest(w.borrower, toolId, "2027-02-01", "2027-02-02");
    const second = await createRequest(w.neighbour, toolId, "2027-03-01", "2027-03-02");

    // The loan ends today, so at the last millisecond of its end date it is not overdue.
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).resolves.toBeNull();

    // One millisecond later the UTC date is later than the end date: overdue.
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId: second })).rejects.toMatchObject({
      data: { code: "OVERDUE_LOAN_BLOCKING" },
    });
  });

  it("writes neither the approval nor the event when the event cannot be recorded", async () => {
    const w = setup();
    await registerAll(w);
    const toolId = await listTool(w);
    const requestId = await seedRequest(w, toolId, {
      status: "pending",
      startDate: "2027-01-10",
      endDate: "2027-01-12",
      toolNameAtRequest: "x".repeat(81),
    });
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).rejects.toMatchObject({
      data: { code: "VALIDATION_ERROR" },
    });
    expect(await requestRow(w.t, requestId)).toMatchObject({ status: "pending" });
    expect(await requestRow(w.t, requestId)).not.toHaveProperty("decidedAt");
    expect(await outboxRows(w.t)).toEqual([]);
  });
});

describe("REQ-014-AC5: approval does not depend on the notification service", () => {
  it("approves and declines while the service is down, without calling it", async () => {
    const { w, toolId, requestId } = await world();
    const other = await createRequest(w.neighbour, toolId, "2027-03-01", "2027-03-02");
    const fetchSpy = vi.fn(() => {
      throw new Error("notification service unreachable");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("N8N_WEBHOOK_URL", "https://n8n.invalid/hook");
    await expect(w.lender.mutation(anyApi.requests.approve, { requestId })).resolves.toBeNull();
    await expect(w.lender.mutation(anyApi.requests.decline, { requestId: other })).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await outboxRows(w.t)).every((row) => row.status === "pending")).toBe(true);
  });
});
