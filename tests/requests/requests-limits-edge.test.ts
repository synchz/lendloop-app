// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LIMITS } from "../../convex/domain/catalog";
import {
  BORROWER,
  LENDER,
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
 * Pending-request limits and bounded lists, extra negative and boundary cases
 * (Decision 0012). Fixed UTC clock 2026-12-28T12:00Z, synthetic users.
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

describe("DUPLICATE_PENDING_REQUEST at month and year boundaries", () => {
  it.each([
    ["the last day of the year is shared", "2026-12-31", "2027-01-02", "2027-01-02", "2027-01-04"],
    ["a range spans the year end", "2026-12-30", "2027-01-02", "2026-12-31", "2027-01-01"],
    ["the month end is shared", "2027-01-30", "2027-02-01", "2027-02-01", "2027-02-03"],
  ])("refuses when %s", async (_name, firstStart, firstEnd, startDate, endDate) => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, firstStart, firstEnd);
    const rows = await allRequests(w.t);
    await expect(w.borrower.mutation(anyApi.requests.create, { toolId, startDate, endDate })).rejects.toMatchObject(
      DUPLICATE,
    );
    expect(await allRequests(w.t)).toEqual(rows);
  });

  it.each([
    ["the day after the year end", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-03"],
    ["the first day of the next month", "2027-01-29", "2027-01-31", "2027-02-01", "2027-02-02"],
    ["the day before a range", "2027-02-02", "2027-02-04", "2027-02-01", "2027-02-01"],
  ])("allows %s as an adjacent, non-overlapping range", async (_name, firstStart, firstEnd, startDate, endDate) => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, firstStart, firstEnd);
    await expect(createRequest(w.borrower, toolId, startDate, endDate)).resolves.toBeDefined();
    expect(await allRequests(w.t)).toHaveLength(2);
  });

  it("refuses a second identical single-day request", async () => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, day(5), day(5));
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(5), endDate: day(5) }),
    ).rejects.toMatchObject(DUPLICATE);
  });

  it("does not let two people cross-block: each borrower is checked against their own requests only", async () => {
    const { w, toolId } = await world();
    await createRequest(w.borrower, toolId, day(10), day(12));
    await createRequest(w.neighbour, toolId, day(10), day(12));
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(11), endDate: day(11) }),
    ).rejects.toMatchObject(DUPLICATE);
    await expect(
      w.neighbour.mutation(anyApi.requests.create, { toolId, startDate: day(12), endDate: day(14) }),
    ).rejects.toMatchObject(DUPLICATE);
    expect(await allRequests(w.t)).toHaveLength(2);
  });

  it("an approved request does not count as a pending duplicate for its borrower", async () => {
    const { w, toolId } = await world();
    const first = await createRequest(w.borrower, toolId, day(10), day(12));
    await w.lender.mutation(anyApi.requests.approve, { requestId: first });
    // The same dates are now refused for another reason (an approved loan), not as a duplicate.
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(10), endDate: day(12) }),
    ).rejects.toMatchObject({ data: { code: "DATE_OVERLAP" } });
    // Other dates are free.
    await expect(createRequest(w.borrower, toolId, day(13), day(14))).resolves.toBeDefined();
  });
});

describe("PENDING_REQUEST_LIMIT_REACHED across tools", () => {
  it("counts five pending on one tool and five on another, then refuses the eleventh on a third", async () => {
    const { w, toolId } = await world();
    const second = await listTool(w, w.lender, { name: "Hand saw" });
    const third = await listTool(w, w.lender, { name: "Step ladder" });
    for (let n = 1; n <= 5; n += 1) await createRequest(w.borrower, toolId, day(n), day(n));
    for (let n = 1; n <= 5; n += 1) await createRequest(w.borrower, second, day(n), day(n));
    const rows = await allRequests(w.t);
    const outbox = await outboxRows(w.t);
    expect(rows).toHaveLength(10);
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId: third, startDate: day(20), endDate: day(20) }),
    ).rejects.toMatchObject(LIMIT);
    expect(await allRequests(w.t)).toEqual(rows);
    expect(await outboxRows(w.t)).toEqual(outbox);
  });

  it("an approval frees a place, because an approved request is no longer pending", async () => {
    const { w, toolId } = await world();
    const ids: RequestId[] = [];
    for (let n = 1; n <= LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER; n += 1) {
      ids.push(await createRequest(w.borrower, toolId, day(n), day(n)));
    }
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(20), endDate: day(20) }),
    ).rejects.toMatchObject(LIMIT);
    await w.lender.mutation(anyApi.requests.approve, { requestId: ids[0] });
    await expect(createRequest(w.borrower, toolId, day(20), day(20))).resolves.toBeDefined();
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(21), endDate: day(21) }),
    ).rejects.toMatchObject(LIMIT);
  });

  it("ten declined or returned requests do not use any place", async () => {
    const { w, toolId } = await world();
    for (let n = 1; n <= 5; n += 1) await seedRequest(w, toolId, { status: "declined", startDate: day(n), endDate: day(n) });
    for (let n = 6; n <= 10; n += 1) await seedRequest(w, toolId, { status: "returned", startDate: day(n), endDate: day(n) });
    for (let n = 11; n <= 20; n += 1) await createRequest(w.borrower, toolId, day(n), day(n));
    expect((await allRequests(w.t)).filter((row) => row.status === "pending")).toHaveLength(10);
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(25), endDate: day(25) }),
    ).rejects.toMatchObject(LIMIT);
  });

  it("another borrower's pending requests do not count against the cap", async () => {
    const { w, toolId } = await world();
    for (let n = 1; n <= 10; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: day(n), endDate: day(n), borrower: NEIGHBOUR });
    await expect(createRequest(w.borrower, toolId, day(1), day(1))).resolves.toBeDefined();
  });

  it("a cap-reached or duplicate refusal never writes a request or an outbox row", async () => {
    const { w, toolId } = await world();
    for (let n = 1; n <= 10; n += 1) await seedRequest(w, toolId, { status: "pending", startDate: day(n), endDate: day(n) });
    const rows = await allRequests(w.t);
    const outbox = await outboxRows(w.t);
    for (const date of [day(3), day(25)]) {
      await expect(
        w.borrower.mutation(anyApi.requests.create, { toolId, startDate: date, endDate: date }),
      ).rejects.toBeDefined();
    }
    expect(await allRequests(w.t)).toEqual(rows);
    expect(await outboxRows(w.t)).toEqual(outbox);
  });
});

describe("create does not take the borrower, owner or status from the caller", () => {
  it.each([
    ["a borrower id", { borrowerId: "forged" }],
    ["an owner id", { ownerId: "forged" }],
    ["a status", { status: "approved" }],
    ["a role", { role: "admin" }],
    ["a trusted flag", { trusted: true }],
  ])("refuses %s as an argument and writes nothing", async (_name, extra) => {
    const { w, toolId } = await world();
    await expect(
      w.borrower.mutation(anyApi.requests.create, { toolId, startDate: day(10), endDate: day(11), ...extra }),
    ).rejects.toBeDefined();
    expect(await allRequests(w.t)).toEqual([]);
    expect(await outboxRows(w.t)).toEqual([]);
  });

  it("an anonymous caller cannot create, and a refused call leaves no row", async () => {
    const { w, toolId } = await world();
    await expect(
      w.anonymous.mutation(anyApi.requests.create, { toolId, startDate: day(10), endDate: day(11) }),
    ).rejects.toBeDefined();
    expect(await allRequests(w.t)).toEqual([]);
  });
});

describe("listMine and listIncoming are bounded to 200 rows", () => {
  const LIMIT_ROWS = LIMITS.REQUEST_LIST_LIMIT;

  async function seedMany(w: Awaited<ReturnType<typeof world>>["w"], toolId: Parameters<typeof seedRequest>[1], count: number, borrower?: string) {
    const ids: RequestId[] = [];
    for (let n = 0; n < count; n += 1) {
      ids.push(await seedRequest(w, toolId, { status: "declined", startDate: day(10), endDate: day(11), ...(borrower === undefined ? {} : { borrower }) }));
    }
    return ids;
  }

  it("returns 200 of 201 rows and drops the oldest", async () => {
    const { w, toolId } = await world();
    const ids = await seedMany(w, toolId, LIMIT_ROWS + 1);
    const mine = (await w.borrower.query(anyApi.requests.listMine, {})) as Array<{ id: string }>;
    const incoming = (await w.lender.query(anyApi.requests.listIncoming, {})) as Array<{ id: string }>;
    for (const rows of [mine, incoming]) {
      expect(rows).toHaveLength(LIMIT_ROWS);
      expect(rows.map((row) => row.id)).not.toContain(ids[0]);
      expect(new Set(rows.map((row) => row.id)).size).toBe(LIMIT_ROWS);
    }
  });

  it("returns 199 rows when there are 199", async () => {
    const { w, toolId } = await world();
    await seedMany(w, toolId, LIMIT_ROWS - 1);
    expect(await w.borrower.query(anyApi.requests.listMine, {})).toHaveLength(LIMIT_ROWS - 1);
    expect(await w.lender.query(anyApi.requests.listIncoming, {})).toHaveLength(LIMIT_ROWS - 1);
  });

  it("applies the bound to the caller's own rows, so a crowd of other rows cannot hide them", async () => {
    const { w, toolId } = await world();
    const otherTool = await listTool(w, w.neighbour, { name: "Tile cutter" });
    // The borrower's own three requests are the oldest rows in the table ...
    const mine = await seedMany(w, toolId, 3);
    // ... then a neighbour makes 205 requests on the lender's tool.
    await seedMany(w, toolId, LIMIT_ROWS + 5, NEIGHBOUR);
    // ... and the lender makes 205 requests on the neighbour's tool.
    for (let n = 0; n < LIMIT_ROWS + 5; n += 1) {
      await seedRequest(w, otherTool, { status: "declined", startDate: day(10), endDate: day(11), borrower: LENDER });
    }

    const own = (await w.borrower.query(anyApi.requests.listMine, {})) as Array<{ id: string }>;
    expect(own.map((row) => row.id).sort()).toEqual([...mine].sort());

    const neighbourIncoming = (await w.neighbour.query(anyApi.requests.listIncoming, {})) as Array<{ id: string }>;
    expect(neighbourIncoming).toHaveLength(LIMIT_ROWS);
    const lenderIncoming = (await w.lender.query(anyApi.requests.listIncoming, {})) as Array<{ id: string }>;
    expect(lenderIncoming).toHaveLength(LIMIT_ROWS);
  });

  it("an unrelated user sees nothing in either list, and an anonymous caller is refused", async () => {
    const { w, toolId } = await world();
    await seedMany(w, toolId, 3);
    expect(await w.neighbour.query(anyApi.requests.listMine, {})).toEqual([]);
    expect(await w.neighbour.query(anyApi.requests.listIncoming, {})).toEqual([]);
    expect(await w.borrower.query(anyApi.requests.listIncoming, {})).toEqual([]);
    await expect(w.anonymous.query(anyApi.requests.listMine, {})).rejects.toBeDefined();
    await expect(w.anonymous.query(anyApi.requests.listIncoming, {})).rejects.toBeDefined();
  });

  it("rows hold no owner, borrower or tool identifiers", async () => {
    const { w, toolId } = await world();
    await seedMany(w, toolId, 2);
    const incoming = (await w.lender.query(anyApi.requests.listIncoming, {})) as Array<Record<string, unknown>>;
    const text = JSON.stringify(incoming);
    expect(text).not.toContain(String(toolId));
    expect(text).not.toContain(BORROWER);
    expect(incoming).toHaveLength(2);
    for (const row of incoming) {
      expect(row).not.toHaveProperty("ownerId");
      expect(row).not.toHaveProperty("borrowerId");
      expect(row).not.toHaveProperty("toolId");
    }
  });
});
