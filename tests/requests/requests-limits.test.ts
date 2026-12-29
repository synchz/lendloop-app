// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LIMITS } from "../../convex/domain/catalog";
import {
  BORROWER,
  NEIGHBOUR,
  allRequests,
  createRequest,
  freezeClock,
  listTool,
  outboxRows,
  registerAll,
  restoreClock,
  seedRequest,
  setup,
  type RequestId,
} from "./support";

/*
 * Pending-request limits per borrower and bounded request lists, so one account
 * cannot flood another's incoming list. Fixed UTC clock 2026-12-28T12:00Z,
 * synthetic users.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

async function world() {
  const w = setup();
  await registerAll(w);
  const toolId = await listTool(w);
  return { w, toolId };
}

const DUPLICATE = { data: { code: "DUPLICATE_PENDING_REQUEST" } };
const LIMIT = { data: { code: "PENDING_REQUEST_LIMIT_REACHED" } };

function day(n: number): string {
  return `2027-01-${String(n).padStart(2, "0")}`;
}

describe("the limits are the agreed numbers", () => {
  it("allows ten open requests per borrower and reads at most 200 rows per list", () => {
    expect(LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER).toBe(10);
    expect(LIMITS.REQUEST_LIST_LIMIT).toBe(200);
  });
});

describe("DUPLICATE_PENDING_REQUEST: one borrower, one tool, overlapping dates", () => {
  it.each([
    ["the same range", day(10), day(12)],
    ["a range that shares the last day", day(12), day(14)],
    ["a range that shares the first day", day(8), day(10)],
    ["a range inside it", day(11), day(11)],
    ["a range that spans it", day(8), day(14)],
  ])("refuses %s and writes nothing", async (_name, startDate, endDate) => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, day(10), day(12));
    const rows = await allRequests(w.t);
    const outbox = await outboxRows(w.t);
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate, endDate })).rejects.toMatchObject(
      DUPLICATE,
    );
    expect(await allRequests(w.t)).toEqual(rows);
    expect(await outboxRows(w.t)).toEqual(outbox);
  });

  it.each([
    ["the day after", day(13), day(14)],
    ["the day before", day(8), day(9)],
    ["a later range", day(20), day(22)],
  ])("allows non-overlapping pending requests by the same borrower: %s", async (_name, startDate, endDate) => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, day(10), day(12));
    await expect(createRequest(w.borrower, toolId, startDate, endDate)).resolves.toBeDefined();
    expect(await allRequests(w.t)).toHaveLength(2);
  });

  it("allows the same dates on another tool", async () => {
    const { w, toolId } = await world();
    const other = await listTool(w, w.lender, { name: "Hand saw" });
    await createRequest(w.borrower, toolId, day(10), day(12));
    await expect(createRequest(w.borrower, other, day(10), day(12))).resolves.toBeDefined();
  });

  it("allows different borrowers to hold overlapping pending requests on one tool", async () => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, day(10), day(12));
    await expect(createRequest(w.neighbour, toolId, day(10), day(12))).resolves.toBeDefined();
    await expect(createRequest(w.admin, toolId, day(11), day(13))).resolves.toBeDefined();
    expect(await allRequests(w.t)).toHaveLength(3);
  });

  it.each(["declined", "returned"] as const)(
    "a %s request of the same borrower on the same dates is not open and does not count",
    async (status) => {
      const { w, toolId } = await world();
      await seedRequest(w, toolId, { status, startDate: day(10), endDate: day(12) });
      await expect(createRequest(w.borrower, toolId, day(10), day(12))).resolves.toBeDefined();
    },
  );

  it("an owner's decline frees the range for the same borrower again", async () => {
    const { w, toolId } = await world();
    const first = await createRequest(w.borrower, toolId, day(10), day(12));
    await expect(createRequest(w.borrower, toolId, day(10), day(12))).rejects.toMatchObject(DUPLICATE);
    await w.lender.mutation(anyApi.requests.decline, { requestId: first });
    await expect(createRequest(w.borrower, toolId, day(10), day(12))).resolves.toBeDefined();
  });

  it("an overlap with an approved loan is still reported first, as DATE_OVERLAP", async () => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, day(10), day(12));
    await seedRequest(w, toolId, { status: "approved", startDate: day(11), endDate: day(11), borrower: NEIGHBOUR });
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(11), endDate: day(11) }),
    ).rejects.toMatchObject({ data: { code: "DATE_OVERLAP" } });
  });
});

describe("PENDING_REQUEST_LIMIT_REACHED: at most ten open requests per borrower", () => {
  async function tenPending() {
    const { w, toolId } = await world();
    const ids: RequestId[] = [];
    for (let n = 1; n <= LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER; n += 1) {
      ids.push(await createRequest(w.borrower, toolId, day(n), day(n)));
    }
    return { w, toolId, ids };
  }

  it("accepts ten and refuses the eleventh, writing nothing", async () => {
    const { w, toolId } = await tenPending();
    const rows = await allRequests(w.t);
    const outbox = await outboxRows(w.t);
    expect(rows).toHaveLength(10);
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(11), endDate: day(11) }),
    ).rejects.toMatchObject(LIMIT);
    expect(await allRequests(w.t)).toEqual(rows);
    expect(await outboxRows(w.t)).toEqual(outbox);
  });

  it("counts requests across all tools", async () => {
    const { w } = await world();
    const tools = [];
    for (let n = 0; n < 10; n += 1) tools.push(await listTool(w, w.lender, { name: `Tool number ${n}` }));
    for (const toolId of tools) await createRequest(w.borrower, toolId, day(10), day(12));
    const extra = await listTool(w, w.lender, { name: "One tool too many" });
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId: extra, startDate: day(10), endDate: day(12) }),
    ).rejects.toMatchObject(LIMIT);
  });

  it("does not limit other borrowers", async () => {
    const { w, toolId } = await tenPending();
    await expect(createRequest(w.neighbour, toolId, day(11), day(11))).resolves.toBeDefined();
  });

  it("a duplicate is reported before the limit", async () => {
    const { w, toolId } = await tenPending();
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(3), endDate: day(3) }),
    ).rejects.toMatchObject(DUPLICATE);
  });

  it("declined, returned and approved requests do not count", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "declined", startDate: day(1), endDate: day(1) });
    await seedRequest(w, toolId, { status: "returned", startDate: day(2), endDate: day(2) });
    await seedRequest(w, toolId, { status: "approved", startDate: day(3), endDate: day(3) });
    for (let n = 4; n <= 12; n += 1) await createRequest(w.borrower, toolId, day(n), day(n));
    // Nine open requests plus three that are not open: the tenth is accepted ...
    await expect(createRequest(w.borrower, toolId, day(13), day(13))).resolves.toBeDefined();
    // ... and the eleventh is not.
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(14), endDate: day(14) }),
    ).rejects.toMatchObject(LIMIT);
  });

  it("a decision on one request frees one place", async () => {
    const { w, toolId, ids } = await tenPending();
    await w.lender.mutation(anyApi.requests.decline, { requestId: ids[0] });
    await expect(createRequest(w.borrower, toolId, day(11), day(11))).resolves.toBeDefined();
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(12), endDate: day(12) }),
    ).rejects.toMatchObject(LIMIT);
  });

  it("the cap is read from stored rows, so seeded pending rows count too", async () => {
    const { w, toolId } = await world();
    for (let n = 1; n <= 10; n += 1) {
      await seedRequest(w, toolId, { status: "pending", startDate: day(n), endDate: day(n), borrower: BORROWER });
    }
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(20), endDate: day(20) }),
    ).rejects.toMatchObject(LIMIT);
  });
});

describe("listMine and listIncoming read at most 200 rows, newest first", () => {
  it("returns the newest 200 of 205 on both views with the same row shape", async () => {
    const { w, toolId } = await world();
    const ids: RequestId[] = [];
    for (let n = 0; n < LIMITS.REQUEST_LIST_LIMIT + 5; n += 1) {
      ids.push(await seedRequest(w, toolId, { status: "pending", startDate: day(10), endDate: day(11) }));
    }
    const newest = new Set(ids.slice(5));

    const mine = (await w.borrower.query(anyApi.requests.listMine, {})) as Array<{ id: string }>;
    const incoming = (await w.lender.query(anyApi.requests.listIncoming, {})) as Array<{ id: string }>;
    for (const rows of [mine, incoming]) {
      expect(rows).toHaveLength(LIMITS.REQUEST_LIST_LIMIT);
      expect(new Set(rows.map((row) => row.id))).toEqual(newest);
    }
    expect(Object.keys(mine[0]).sort()).toEqual([
      "category",
      "endDate",
      "id",
      "lastReminderAt",
      "overdue",
      "startDate",
      "status",
      "toolName",
    ]);
    expect(Object.keys(incoming[0]).sort()).toEqual([
      "borrowerRef",
      "category",
      "endDate",
      "id",
      "lastReminderAt",
      "overdue",
      "startDate",
      "status",
      "toolName",
    ]);
  });

  it("returns exactly 200 rows when there are exactly 200", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < LIMITS.REQUEST_LIST_LIMIT; n += 1) {
      await seedRequest(w, toolId, { status: "declined", startDate: day(10), endDate: day(11) });
    }
    expect(await w.borrower.query(anyApi.requests.listMine, {})).toHaveLength(LIMITS.REQUEST_LIST_LIMIT);
    expect(await w.neighbour.query(anyApi.requests.listMine, {})).toHaveLength(0);
  });
});
