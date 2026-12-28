// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BORROWER,
  ISSUER,
  LENDER,
  NEIGHBOUR,
  NOON,
  createRequest,
  freezeClock,
  listTool,
  registerAll,
  restoreClock,
  seedRequest,
  setup,
  userIdOf,
  type RequestStatus,
} from "./support";

/*
 * Additional scoped-view cases (REQ-018, REQ-019, REQ-022): ordering, the
 * overdue flag per status and per UTC day, and what each caller can never see.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

type Row = { id: string; status: string; overdue: boolean; borrowerRef?: string };

describe("REQ-018-AC1 / REQ-019-AC1: forged arguments on the views", () => {
  it.each([
    ["status", "approved"],
    ["role", "admin"],
    ["now", NOON],
    ["today", "2026-01-01"],
    ["userId", "x"],
  ])("rejects a forged %s argument on both views", async (field, value) => {
    const w = setup();
    await registerAll(w);
    await expect(w.borrower.query(anyApi.requests.listMine, { [field]: value })).rejects.toThrow();
    await expect(w.lender.query(anyApi.requests.listIncoming, { [field]: value })).rejects.toThrow();
  });
});

describe("REQ-018-AC1 / REQ-019-AC1: each view shows only its own side", () => {
  it("a lender who also borrows sees their borrowing in one view and incoming in the other, never mixed", async () => {
    const w = setup();
    await registerAll(w);
    const drill = await listTool(w);
    const ladder = await listTool(w, w.neighbour, { name: "Ladder", category: "home" });
    const incoming = await createRequest(w.borrower, drill, "2027-01-10", "2027-01-12");
    const outgoing = await createRequest(w.lender, ladder, "2027-01-10", "2027-01-12");

    const mine = (await w.lender.query(anyApi.requests.listMine, {})) as Row[];
    const received = (await w.lender.query(anyApi.requests.listIncoming, {})) as Row[];
    expect(mine.map((r) => r.id)).toEqual([outgoing]);
    expect(received.map((r) => r.id)).toEqual([incoming]);
  });

  it("an owner never sees a borrower's other requests on someone else's tools", async () => {
    const w = setup();
    await registerAll(w);
    const drill = await listTool(w);
    const ladder = await listTool(w, w.neighbour, { name: "Ladder", category: "home" });
    await createRequest(w.borrower, drill, "2027-01-10", "2027-01-12");
    const elsewhere = await createRequest(w.borrower, ladder, "2027-01-10", "2027-01-12");
    const received = (await w.lender.query(anyApi.requests.listIncoming, {})) as Row[];
    expect(received.map((r) => r.id)).not.toContain(elsewhere);
    expect(received).toHaveLength(1);
  });

  it("the same borrower gets a different reference from each owner, and no owner can match them across owners", async () => {
    const w = setup();
    await registerAll(w);
    const drill = await listTool(w);
    const ladder = await listTool(w, w.neighbour, { name: "Ladder", category: "home" });
    await createRequest(w.borrower, drill, "2027-01-10", "2027-01-12");
    await createRequest(w.borrower, ladder, "2027-01-10", "2027-01-12");
    const fromLender = (await w.lender.query(anyApi.requests.listIncoming, {})) as Row[];
    const fromNeighbour = (await w.neighbour.query(anyApi.requests.listIncoming, {})) as Row[];
    expect(fromLender[0].borrowerRef).toBeDefined();
    expect(fromLender[0].borrowerRef).not.toBe(fromNeighbour[0].borrowerRef);
  });

  it("a caller with no requests gets an empty list, not an error", async () => {
    const w = setup();
    await registerAll(w);
    expect(await w.neighbour.query(anyApi.requests.listMine, {})).toEqual([]);
    expect(await w.neighbour.query(anyApi.requests.listIncoming, {})).toEqual([]);
  });

  it("never reveals a user id, subject, issuer or tool id, whatever the status", async () => {
    const w = setup();
    await registerAll(w);
    const drill = await listTool(w);
    for (const status of ["pending", "approved", "declined", "returned"] as const) {
      await seedRequest(w, drill, { status, startDate: "2027-01-10", endDate: "2027-01-12", borrower: NEIGHBOUR });
    }
    const ids = [await userIdOf(w.t, LENDER), await userIdOf(w.t, NEIGHBOUR), await userIdOf(w.t, BORROWER)];
    for (const [caller, view] of [
      [w.lender, anyApi.requests.listIncoming],
      [w.neighbour, anyApi.requests.listMine],
    ] as const) {
      const json = JSON.stringify(await caller.query(view, {}));
      for (const leak of [...ids, drill, LENDER, NEIGHBOUR, BORROWER, ISSUER]) expect(json, String(leak)).not.toContain(leak);
    }
  });
});

describe("REQ-018-AC2: ordering is newest first and stable", () => {
  it("lists later requests first on both views, and repeats the same order", async () => {
    const w = setup();
    await registerAll(w);
    const drill = await listTool(w);
    const first = await createRequest(w.borrower, drill, "2027-01-10", "2027-01-11");
    vi.setSystemTime(NOON + 60_000);
    const second = await createRequest(w.borrower, drill, "2027-01-12", "2027-01-13");
    vi.setSystemTime(NOON + 120_000);
    const third = await createRequest(w.borrower, drill, "2027-01-14", "2027-01-15");

    for (const [caller, view] of [
      [w.borrower, anyApi.requests.listMine],
      [w.lender, anyApi.requests.listIncoming],
    ] as const) {
      const rows = (await caller.query(view, {})) as Row[];
      expect(rows.map((r) => r.id)).toEqual([third, second, first]);
      expect(await caller.query(view, {})).toEqual(rows);
    }
  });

  it("rows created at the same instant are ordered by id, the same on every call", async () => {
    const w = setup();
    await registerAll(w);
    const drill = await listTool(w);
    const ids = [] as string[];
    for (let n = 0; n < 4; n += 1) {
      ids.push(await seedRequest(w, drill, { status: "pending", startDate: "2027-01-10", endDate: "2027-01-11" }));
    }
    const rows = (await w.borrower.query(anyApi.requests.listMine, {})) as Row[];
    expect(rows.map((r) => r.id)).toEqual([...ids].sort());
    expect(await w.borrower.query(anyApi.requests.listMine, {})).toEqual(rows);
  });
});

describe("REQ-018-AC3 / REQ-019: the overdue flag is for unreturned approved loans only", () => {
  it.each(["pending", "declined", "returned"] as const)(
    "a %s request whose end date has passed is not overdue",
    async (status: RequestStatus) => {
      const w = setup();
      await registerAll(w);
      const drill = await listTool(w);
      await seedRequest(w, drill, { status, startDate: "2026-12-01", endDate: "2026-12-05" });
      expect(((await w.borrower.query(anyApi.requests.listMine, {})) as Row[])[0].overdue).toBe(false);
      expect(((await w.lender.query(anyApi.requests.listIncoming, {})) as Row[])[0].overdue).toBe(false);
    },
  );

  it("an approved loan is overdue the day after its end date and not on it, in both views", async () => {
    const w = setup();
    await registerAll(w);
    const drill = await listTool(w);
    await seedRequest(w, drill, { status: "approved", startDate: "2026-12-26", endDate: "2026-12-27" });
    // Today (2026-12-28) is after the end date.
    expect(((await w.borrower.query(anyApi.requests.listMine, {})) as Row[])[0].overdue).toBe(true);
    expect(((await w.lender.query(anyApi.requests.listIncoming, {})) as Row[])[0].overdue).toBe(true);
  });

  it("an approved loan that ends today is not overdue at 23:59:59.999Z", async () => {
    const w = setup();
    await registerAll(w);
    const drill = await listTool(w);
    await seedRequest(w, drill, { status: "approved", startDate: "2026-12-28", endDate: "2026-12-28" });
    vi.setSystemTime(Date.parse("2026-12-28T23:59:59.999Z"));
    expect(((await w.lender.query(anyApi.requests.listIncoming, {})) as Row[])[0].overdue).toBe(false);
    vi.setSystemTime(Date.parse("2026-12-29T00:00:00.000Z"));
    expect(((await w.lender.query(anyApi.requests.listIncoming, {})) as Row[])[0].overdue).toBe(true);
  });
});
