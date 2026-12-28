// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LIMITS } from "../../convex/domain/catalog";
import {
  allRequests,
  createRequest,
  freezeClock,
  listTool,
  outboxRows,
  registerAll,
  restoreClock,
  seedRequest,
  setup,
} from "./support";

/*
 * Pending-request limits and the UTC day boundary (Decision 0012, REQ-044 fix: an
 * expired pending request counts toward neither the cap nor the duplicate check).
 * Rows are seeded first, then the fixed clock is moved, because convex-test commits at
 * max(clock, last commit + 1 ms). Synthetic users only.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const DUPLICATE = { data: { code: "DUPLICATE_PENDING_REQUEST" } };
const LIMIT = { data: { code: "PENDING_REQUEST_LIMIT_REACHED" } };
const CAP = LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER;

async function world() {
  const w = setup();
  await registerAll(w);
  const toolId = await listTool(w);
  return { w, toolId };
}

function future(n: number): string {
  return `2027-02-${String(n).padStart(2, "0")}`;
}

describe("the cap and the start date, today and yesterday (UTC)", () => {
  it("ten pending requests that start today still count", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < CAP; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-28", endDate: "2026-12-28" });
    const rows = await allRequests(w.t);
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate: future(1), endDate: future(1) })).rejects.toMatchObject(LIMIT);
    expect(await allRequests(w.t)).toEqual(rows);
  });

  it("ten pending requests that started yesterday count for nothing", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < CAP; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-27", endDate: "2026-12-30" });
    await expect(createRequest(w.borrower, toolId, future(1), future(1))).resolves.toBeDefined();
  });

  it("nine today plus one yesterday leaves exactly one place", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < CAP - 1; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-28", endDate: "2026-12-28" });
    await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-27", endDate: "2026-12-27" });
    await expect(createRequest(w.borrower, toolId, future(1), future(1))).resolves.toBeDefined();
    const outbox = await outboxRows(w.t);
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate: future(2), endDate: future(2) })).rejects.toMatchObject(LIMIT);
    expect(await outboxRows(w.t)).toEqual(outbox);
  });

  it("five expired and five current leave five places, and not a sixth", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < 5; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-26", endDate: "2026-12-27" });
    for (let n = 0; n < 5; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-29", endDate: "2026-12-29" });
    for (let n = 1; n <= 5; n += 1) await createRequest(w.borrower, toolId, future(n), future(n));
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate: future(9), endDate: future(9) })).rejects.toMatchObject(LIMIT);
  });

  it("the cap holds at the last millisecond of the day and is free at the first of the next", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < CAP; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-28", endDate: "2026-12-28" });

    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate: future(1), endDate: future(1) })).rejects.toMatchObject(LIMIT);

    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    await expect(createRequest(w.borrower, toolId, future(1), future(1))).resolves.toBeDefined();
  });

  it("a request expires when its start day is over, even if its end date is later", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < CAP; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-28", endDate: "2027-01-05" });
    // Still the 28th: these start today, so they count. The clock only moves forward.
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate: future(1), endDate: future(1) })).rejects.toMatchObject(LIMIT);
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    await expect(createRequest(w.borrower, toolId, future(1), future(1))).resolves.toBeDefined();
  });

  it("declined, approved and returned requests that started yesterday are not pending and never counted", async () => {
    const { w, toolId } = await world();
    for (const status of ["declined", "returned"] as const) {
      for (let n = 0; n < 5; n += 1) await seedRequest(w, toolId, { status, startDate: "2026-12-28", endDate: "2026-12-28" });
    }
    for (let n = 1; n <= CAP; n += 1) await createRequest(w.borrower, toolId, future(n), future(n));
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate: future(20), endDate: future(20) })).rejects.toMatchObject(LIMIT);
  });
});

describe("the duplicate check and the start date", () => {
  it("an expired pending request that ends today does not block a new request for today", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-27", endDate: "2026-12-28" });
    await expect(createRequest(w.borrower, toolId, "2026-12-28", "2026-12-28")).resolves.toBeDefined();
  });

  it("a pending request that starts today blocks an overlapping one, and an adjacent range is free", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-28", endDate: "2026-12-29" });
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-29", endDate: "2026-12-30" }),
    ).rejects.toMatchObject(DUPLICATE);
    await expect(createRequest(w.borrower, toolId, "2026-12-30", "2026-12-30")).resolves.toBeDefined();
  });

  it("the same range is a duplicate on its first day and free once that day is over", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-29", endDate: "2026-12-30" });

    vi.setSystemTime(Date.parse("2026-12-29T23:59:59.999Z"));
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: "2026-12-29", endDate: "2026-12-30" }),
    ).rejects.toMatchObject(DUPLICATE);

    // On the 30th the earlier request has expired (it started on the 29th).
    vi.setSystemTime(Date.parse("2026-12-30T00:00:00.000Z"));
    await expect(createRequest(w.borrower, toolId, "2026-12-30", "2026-12-30")).resolves.toBeDefined();
    expect((await allRequests(w.t)).filter((row) => row.status === "pending")).toHaveLength(2);
  });

  it("an expired request on another tool and a live one on this tool are told apart", async () => {
    const { w, toolId } = await world();
    const other = await listTool(w, w.lender, { name: "Hand saw" });
    await seedRequest(w, other, { status: "pending", startDate: "2026-12-20", endDate: future(5) });
    await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-20", endDate: future(5) });
    await expect(createRequest(w.borrower, toolId, future(3), future(4))).resolves.toBeDefined();
    await expect(createRequest(w.borrower, other, future(3), future(4))).resolves.toBeDefined();
  });

  it("an anonymous caller and a refused create write nothing", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < CAP; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-28", endDate: "2026-12-28" });
    const rows = await allRequests(w.t);
    const outbox = await outboxRows(w.t);
    await expect(w.anonymous.mutation(anyApi.requests.create, { toolId, startDate: future(1), endDate: future(1) })).rejects.toBeDefined();
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate: future(1), endDate: future(1) })).rejects.toBeDefined();
    expect(await allRequests(w.t)).toEqual(rows);
    expect(await outboxRows(w.t)).toEqual(outbox);
  });
});
