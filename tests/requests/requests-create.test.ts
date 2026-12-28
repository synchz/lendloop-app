// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BORROWER,
  LENDER,
  NEIGHBOUR,
  NOON,
  WINDOW_MS,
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
 * Creating a request (REQ-013, REQ-020, REQ-022). The real functions run on an
 * in-memory Convex backend with a fixed UTC clock (2026-12-28T12:00Z) and
 * synthetic users. Dates are inclusive UTC calendar dates.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const UNAUTHENTICATED = { data: { code: "UNAUTHENTICATED" } };

async function world() {
  const w = setup();
  await registerAll(w);
  const toolId = await listTool(w);
  return { w, toolId };
}

describe("module surface", () => {
  it("exports exactly the agreed request functions: no cancel and no admin override", async () => {
    const exported = Object.keys(await import("../../convex/requests")).sort();
    expect(exported).toEqual(["approve", "create", "decline", "listIncoming", "listMine"]);
  });
});

describe("REQ-013-AC1/AC5: an authenticated borrower creates a pending request", () => {
  it("rejects an anonymous caller and writes nothing", async () => {
    const { w, toolId } = await world();
    await expect(
      w.anonymous.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-30", endDate: "2026-12-31" }),
    ).rejects.toMatchObject(UNAUTHENTICATED);
    expect(await allRequests(w.t)).toEqual([]);
    expect(await outboxRows(w.t)).toEqual([]);
  });

  it("stores a pending request for the caller with owner and snapshots copied by the server", async () => {
    const { w, toolId } = await world();
    const id = await createRequest(w.borrower, toolId, "2026-12-30", "2027-01-02");
    const lenderId = await userIdOf(w.t, LENDER);
    const borrowerId = await userIdOf(w.t, BORROWER);
    const row = await requestRow(w.t, id);
    expect(row).toMatchObject({
      toolId,
      borrowerId,
      ownerId: lenderId,
      toolNameAtRequest: "Cordless drill",
      categoryAtRequest: "tools",
      startDate: "2026-12-30",
      endDate: "2027-01-02",
      status: "pending",
    });
    expect(row?.createdAt).toBeGreaterThanOrEqual(NOON);
    expect(row?.createdAt).toBeLessThanOrEqual(NOON + WINDOW_MS);
    expect(row?.updatedAt).toBe(row?.createdAt);
    expect(row).not.toHaveProperty("decidedAt");
    expect(row).not.toHaveProperty("returnedAt");
  });

  it("creates the caller's own user row when it is missing", async () => {
    const w = setup();
    const toolId = await listTool(w);
    const id = await createRequest(w.borrower, toolId, "2026-12-30", "2026-12-31");
    const borrowerId = await userIdOf(w.t, BORROWER);
    expect(await requestRow(w.t, id)).toMatchObject({ borrowerId });
  });

  it("keeps the snapshot when the listing is later renamed", async () => {
    const { w, toolId } = await world();
    const id = await createRequest(w.borrower, toolId, "2026-12-30", "2026-12-31");
    await w.t.run(async (ctx) => ctx.db.patch(toolId, { name: "Renamed", category: "garden" }));
    expect(await requestRow(w.t, id)).toMatchObject({ toolNameAtRequest: "Cordless drill", categoryAtRequest: "tools" });
  });

  it.each([
    ["borrowerId", "x"],
    ["ownerId", "x"],
    ["status", "approved"],
    ["createdAt", 1],
    ["decidedAt", 1],
    ["role", "admin"],
    ["trusted", true],
    ["toolNameAtRequest", "Forged"],
    ["today", "2026-01-01"],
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
});

describe("REQ-013-AC6: the creation event is queued in the same mutation", () => {
  it("writes exactly one pending created event for the lender", async () => {
    const { w, toolId } = await world();
    const id = await createRequest(w.borrower, toolId, "2026-12-30", "2026-12-31");
    const lenderId = await userIdOf(w.t, LENDER);
    const rows = await outboxRows(w.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "borrow_request.created",
      entityId: id,
      dedupeKey: `borrow_request.created:${id}`,
      status: "pending",
      attemptCount: 0,
    });
    expect(rows[0].payload).toMatchObject({
      request: { id, toolName: "Cordless drill", category: "tools", startDate: "2026-12-30", endDate: "2026-12-31", status: "pending" },
      recipient: { userId: lenderId, role: "lender" },
    });
    const row = await requestRow(w.t, id);
    expect((rows[0].payload as { occurredAt: number }).occurredAt).toBe(row?.createdAt);
  });

  it("succeeds while the notification service is down and never calls it", async () => {
    const { w, toolId } = await world();
    const fetchSpy = vi.fn(() => {
      throw new Error("notification service unreachable");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("N8N_WEBHOOK_URL", "https://n8n.invalid/hook");
    await expect(createRequest(w.borrower, toolId, "2026-12-30", "2026-12-31")).resolves.toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await outboxRows(w.t))[0]).toMatchObject({ status: "pending", attemptCount: 0 });
  });

  it("stores nothing when the event cannot be written", async () => {
    // A listing name that the event contract refuses (more than 80 characters)
    // cannot come through the listing validator, so corrupt the row directly.
    const { w, toolId } = await world();
    await w.t.run(async (ctx) => ctx.db.patch(toolId, { name: "x".repeat(81) }));
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-30", endDate: "2026-12-31" }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION_ERROR" } });
    expect(await allRequests(w.t)).toEqual([]);
    expect(await outboxRows(w.t)).toEqual([]);
  });
});

describe("REQ-013-AC3 / REQ-013-AC4: who may request which tool", () => {
  it("refuses the owner's own tool and writes nothing", async () => {
    const { w, toolId } = await world();
    await expect(
      w.lender.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-30", endDate: "2026-12-31" }),
    ).rejects.toMatchObject({ data: { code: "SELF_BORROW_FORBIDDEN" } });
    expect(await allRequests(w.t)).toEqual([]);
    expect(await outboxRows(w.t)).toEqual([]);
  });

  it("gives an admin no special path: the admin's own tool is refused, another's is requestable", async () => {
    const { w, toolId } = await world();
    const adminTool = await listTool(w, w.admin, { name: "Admin ladder" });
    await expect(
      w.admin.mutation(anyApi.requests.create, { toolId: adminTool, startDate: "2026-12-30", endDate: "2026-12-31" }),
    ).rejects.toMatchObject({ data: { code: "SELF_BORROW_FORBIDDEN" } });
    await expect(createRequest(w.admin, toolId, "2026-12-30", "2026-12-31")).resolves.toBeDefined();
  });

  it("refuses a removed listing", async () => {
    const { w, toolId } = await world();
    await removeToolDirectly(w.t, toolId);
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-30", endDate: "2026-12-31" }),
    ).rejects.toMatchObject({ data: { code: "TOOL_REMOVED" } });
    expect(await allRequests(w.t)).toEqual([]);
    expect(await outboxRows(w.t)).toEqual([]);
  });

  it("refuses a listing that does not exist", async () => {
    const { w, toolId } = await world();
    await w.t.run(async (ctx) => ctx.db.delete(toolId));
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-30", endDate: "2026-12-31" }),
    ).rejects.toMatchObject({ data: { code: "TOOL_NOT_FOUND" } });
  });
});

describe("REQ-013-AC2: dates and the agreed policy", () => {
  it.each([
    ["a date without zero padding", "2026-1-5", "2026-12-30", "INVALID_DATE"],
    ["an impossible calendar date", "2027-02-30", "2027-03-01", "INVALID_DATE"],
    ["a date with a time", "2026-12-30T10:00:00Z", "2026-12-31", "INVALID_DATE"],
    ["an empty end date", "2026-12-30", "", "INVALID_DATE"],
    ["an end before the start", "2026-12-31", "2026-12-30", "INVALID_DATE_RANGE"],
    ["a loan of 15 days", "2026-12-30", "2027-01-13", "INVALID_DATE_RANGE"],
    ["a start date yesterday", "2026-12-27", "2026-12-28", "INVALID_DATE_RANGE"],
    ["a start date 91 days ahead", "2027-03-29", "2027-03-29", "INVALID_DATE_RANGE"],
  ])("refuses %s", async (_name, startDate, endDate, code) => {
    const { w, toolId } = await world();
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate, endDate })).rejects.toMatchObject({
      data: { code },
    });
    expect(await allRequests(w.t)).toEqual([]);
    expect(await outboxRows(w.t)).toEqual([]);
  });

  it.each([
    ["a same-day range that starts today", "2026-12-28", "2026-12-28"],
    ["the longest loan, 14 inclusive days", "2026-12-30", "2027-01-12"],
    ["a start date exactly 90 days ahead", "2027-03-28", "2027-03-28"],
    ["a range across the new year", "2026-12-31", "2027-01-01"],
  ])("accepts %s", async (_name, startDate, endDate) => {
    const { w, toolId } = await world();
    const id = await createRequest(w.borrower, toolId, startDate, endDate);
    expect(await requestRow(w.t, id)).toMatchObject({ startDate, endDate, status: "pending" });
  });

  it("uses the server's UTC date: 23:59:59.999Z still allows today, 00:00:00.000Z does not", async () => {
    const { w, toolId } = await world();
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    await expect(createRequest(w.borrower, toolId, "2026-12-28", "2026-12-28")).resolves.toBeDefined();
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-28", endDate: "2026-12-28" }),
    ).rejects.toMatchObject({ data: { code: "INVALID_DATE_RANGE" } });
    await expect(createRequest(w.borrower, toolId, "2026-12-29", "2026-12-29")).resolves.toBeDefined();
  });
});

describe("REQ-013-AC4: overlap with approved loans", () => {
  const APPROVED = { startDate: "2027-01-10", endDate: "2027-01-15" };

  it.each([
    ["the same range", "2027-01-10", "2027-01-15"],
    ["a range that starts on the last approved day", "2027-01-15", "2027-01-16"],
    ["a range that ends on the first approved day", "2027-01-08", "2027-01-10"],
    ["a range inside the approved one", "2027-01-12", "2027-01-12"],
    ["a range that spans the approved one", "2027-01-08", "2027-01-18"],
  ])("refuses %s", async (_name, startDate, endDate) => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "approved", ...APPROVED, borrower: NEIGHBOUR });
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate, endDate })).rejects.toMatchObject({
      data: { code: "DATE_OVERLAP" },
    });
    expect(await allRequests(w.t)).toHaveLength(1);
    expect(await outboxRows(w.t)).toEqual([]);
  });

  it.each([
    ["the day after the approved range", "2027-01-16", "2027-01-18"],
    ["the day before the approved range", "2027-01-07", "2027-01-09"],
  ])("accepts a range adjacent to it: %s", async (_name, startDate, endDate) => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "approved", ...APPROVED, borrower: NEIGHBOUR });
    await expect(createRequest(w.borrower, toolId, startDate, endDate)).resolves.toBeDefined();
  });

  it("is blocked by a future approved loan, not only by one that covers today", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "approved", startDate: "2027-02-20", endDate: "2027-02-22", borrower: NEIGHBOUR });
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2027-02-22", endDate: "2027-02-23" }),
    ).rejects.toMatchObject({ data: { code: "DATE_OVERLAP" } });
  });

  it("is not blocked by pending, declined or returned requests, or by another tool's loans", async () => {
    const { w, toolId } = await world();
    const otherTool = await listTool(w, w.lender, { name: "Hand saw" });
    for (const status of ["pending", "declined", "returned"] as const) {
      await seedRequest(w, toolId, { status, ...APPROVED, borrower: NEIGHBOUR });
    }
    await seedRequest(w, otherTool, { status: "approved", ...APPROVED, borrower: NEIGHBOUR });
    await expect(createRequest(w.borrower, toolId, APPROVED.startDate, APPROVED.endDate)).resolves.toBeDefined();
  });

  it("lets two borrowers hold overlapping pending requests: pending does not reserve the tool", async () => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, "2027-01-10", "2027-01-12");
    await createRequest(w.neighbour, toolId, "2027-01-11", "2027-01-13");
    expect(await allRequests(w.t)).toHaveLength(2);
    expect((await outboxRows(w.t)).map((row) => row.eventType)).toEqual([
      "borrow_request.created",
      "borrow_request.created",
    ]);
  });

  it("does not block creation for an overdue loan that ended before the new range", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-20", endDate: "2026-12-27", borrower: NEIGHBOUR });
    await expect(createRequest(w.borrower, toolId, "2026-12-30", "2026-12-31")).resolves.toBeDefined();
  });
});

describe("REQ-022-AC4: refusals while creating say only what the caller may know", () => {
  it("returns the same error data for every refusal of the same kind", async () => {
    const { w, toolId } = await world();
    const first = await failureOf(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-27", endDate: "2026-12-28" }),
    );
    const second = await failureOf(
      w.neighbour.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-27", endDate: "2026-12-28" }),
    );
    expect(first).toEqual({ code: "INVALID_DATE_RANGE" });
    expect(second).toEqual(first);
  });
});
