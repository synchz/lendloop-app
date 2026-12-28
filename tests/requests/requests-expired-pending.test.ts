// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LIMITS } from "../../convex/domain/catalog";
import {
  BORROWER,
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
 * Expired pending requests (Decision 0012). A pending request whose start date is
 * before today (UTC) can no longer be approved. It stays in the borrower's list but
 * counts toward neither the cap of ten nor the duplicate check. Fixed UTC clock
 * 2026-12-28T12:00Z, so today is 2026-12-28. Synthetic users.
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

describe("the cap leaves out expired pending requests", () => {
  it("accepts a new request when ten pending requests have all expired", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER; n += 1) {
      await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-20", endDate: "2026-12-21", borrower: BORROWER });
    }
    await expect(createRequest(w.borrower, toolId, day(10), day(12))).resolves.toBeDefined();
    expect(await allRequests(w.t)).toHaveLength(11);
    expect(await outboxRows(w.t)).toHaveLength(1);
  });

  it("does not let many expired requests hide the live ones: ten live still refuse the next", async () => {
    const { w, toolId } = await world();
    // Expired rows are older and, by start date, sort before every live row.
    for (let n = 0; n < 12; n += 1) {
      await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-10", endDate: "2026-12-11", borrower: BORROWER });
    }
    for (let n = 1; n <= 10; n += 1) {
      await seedRequest(w, toolId, { status: "pending", startDate: day(n), endDate: day(n), borrower: BORROWER });
    }
    const rows = await allRequests(w.t);
    const outbox = await outboxRows(w.t);
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(20), endDate: day(20) }),
    ).rejects.toMatchObject(LIMIT);
    expect(await allRequests(w.t)).toEqual(rows);
    expect(await outboxRows(w.t)).toEqual(outbox);
  });

  it("counts only the live ones: nine live and many expired still leave room for one", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < 15; n += 1) {
      await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-01", endDate: "2026-12-02", borrower: BORROWER });
    }
    for (let n = 1; n <= 9; n += 1) {
      await seedRequest(w, toolId, { status: "pending", startDate: day(n), endDate: day(n), borrower: BORROWER });
    }
    await expect(createRequest(w.borrower, toolId, day(20), day(20))).resolves.toBeDefined();
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(21), endDate: day(21) }),
    ).rejects.toMatchObject(LIMIT);
  });

  it("counts a pending request that starts today: it has not expired", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER; n += 1) {
      await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-28", endDate: "2026-12-28", borrower: BORROWER });
    }
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(10), endDate: day(10) }),
    ).rejects.toMatchObject(LIMIT);
  });

  it("an expired request of another borrower never counts for this one", async () => {
    const { w, toolId } = await world();
    for (let n = 0; n < 10; n += 1) {
      await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-20", endDate: "2026-12-21", borrower: BORROWER });
    }
    await expect(createRequest(w.neighbour, toolId, day(10), day(12))).resolves.toBeDefined();
  });
});

describe("the duplicate check leaves out expired pending requests", () => {
  it("accepts a range that overlaps an expired pending request for the same tool", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-20", endDate: day(11), borrower: BORROWER });
    await expect(createRequest(w.borrower, toolId, day(10), day(12))).resolves.toBeDefined();
  });

  it("still refuses a range that overlaps a live pending request, even next to an expired one", async () => {
    const { w, toolId } = await world();
    await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-20", endDate: "2026-12-21", borrower: BORROWER });
    await seedRequest(w, toolId, { status: "pending", startDate: day(10), endDate: day(12), borrower: BORROWER });
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(12), endDate: day(14) }),
    ).rejects.toMatchObject(DUPLICATE);
  });

  it("an expired pending request stays in the borrower's own list and is not turned into another status", async () => {
    const { w, toolId } = await world();
    const stale = await seedRequest(w, toolId, { status: "pending", startDate: "2026-12-20", endDate: "2026-12-21", borrower: BORROWER });
    await createRequest(w.borrower, toolId, day(10), day(12));
    const mine = (await w.borrower.query(anyApi.requests.listMine, {})) as Array<{ id: string; status: string }>;
    expect(mine.find((row) => row.id === stale)?.status).toBe("pending");
  });
});
