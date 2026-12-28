// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OVERDUE, issueOverdueCursor } from "../../convex/domain/overdue";
import {
  MIDNIGHT_END,
  MIDNIGHT_START,
  NOON,
  THIRTY_MINUTES,
  TODAY,
  TOMORROW,
  YESTERDAY,
  allPages,
  fakeHash,
  freezeClock,
  idsOf,
  makeTest,
  pageOf,
  queryReceiptRows,
  reminderOutcomes,
  reminderRows,
  restoreClock,
  runQuery,
  seedApprovedLoans,
  seedLoan,
  seedReminder,
  seedReservation,
  seedWorld,
  setClock,
} from "./support";

/*
 * The overdue selection behind POST /overdue/query, called as the internal
 * mutation that selects and reserves (REQ-031-AC2, AC3, AC6). Fixed clock:
 * 2026-12-28 12:00:00Z, so the server's reminder date is 2026-12-28. The server
 * time reaches the mutation as an argument. Overdue status is derived from stored
 * rows only. Every loan a page returns is reserved for 30 minutes, so asking again
 * inside that time does not return it; tests that ask twice for the same loan move
 * the passed time past the reservation first.
 */

const AFTER_RESERVATION = NOON + THIRTY_MINUTES + 1_000;

beforeEach(freezeClock);
afterEach(restoreClock);

async function setup() {
  const t = makeTest();
  const world = await seedWorld(t);
  return { t, world };
}

describe("which loans are selected", () => {
  it("returns only approved, unreturned loans whose end date is before today, oldest end date first", async () => {
    const { t, world } = await setup();
    const yesterday = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const longAgo = await seedLoan(t, world, { status: "approved", endDate: "2026-12-01" });
    await seedLoan(t, world, { status: "approved", endDate: TODAY });
    await seedLoan(t, world, { status: "approved", endDate: TOMORROW });
    await seedLoan(t, world, { status: "approved", endDate: "2027-03-01" });
    await seedLoan(t, world, { status: "returned", endDate: "2026-12-20", returnedAt: NOON - 86_400_000 });
    await seedLoan(t, world, { status: "pending", endDate: "2026-12-10" });
    await seedLoan(t, world, { status: "declined", endDate: "2026-12-10" });

    const page = await pageOf(t, { limit: 50 });
    expect(page.items.map((item) => item.requestId)).toEqual([longAgo, yesterday]);
    expect(page.nextCursor).toBeNull();
  });

  it("answers the server's UTC date, which n8n cannot choose", async () => {
    const { t } = await setup();
    expect((await pageOf(t, { limit: 10 })).reminderDateUtc).toBe(TODAY);
    expect((await pageOf(t, { limit: 10 })).schemaVersion).toBe(1);
  });

  it("an end date equal to today is not overdue", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: TODAY });
    expect((await pageOf(t, { limit: 10 })).items).toEqual([]);
  });

  it("a loan that was returned is never selected, even long after its end date", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "returned", endDate: "2020-01-01", returnedAt: Date.parse("2020-01-03T10:00:00Z") });
    await seedLoan(t, world, { status: "returned", endDate: "2026-12-27", returnedAt: NOON });
    expect((await pageOf(t, { limit: 10 })).items).toEqual([]);
  });

  it("a loan returned after it was first selected drops out of the next answer", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    expect(idsOf([await pageOf(t, { limit: 10 })])).toEqual([id]);
    await t.run(async (ctx) => ctx.db.patch(id, { status: "returned", returnedAt: NOON }));
    expect((await pageOf(t, { limit: 10 })).items).toEqual([]);
  });

  it("pending and declined requests are never selected", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "pending", endDate: "2026-11-01" });
    await seedLoan(t, world, { status: "declined", endDate: "2026-11-01" });
    expect((await pageOf(t, { limit: 10 })).items).toEqual([]);
  });

  it("an empty board gives an empty page and no cursor", async () => {
    const { t } = await setup();
    expect(await pageOf(t, { limit: 10 })).toEqual({
      schemaVersion: 1,
      reminderDateUtc: TODAY,
      items: [],
      nextCursor: null,
    });
  });

  it("writes only reservations: no request, receipt, failure or outbox row changes", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const snapshot = async () =>
      t.run(async (ctx) => ({
        requests: await ctx.db.query("borrowRequests").collect(),
        tools: await ctx.db.query("tools").collect(),
        users: await ctx.db.query("users").collect(),
        receipts: await ctx.db.query("automationReceipts").collect(),
        failures: await ctx.db.query("automationFailures").collect(),
        outbox: await ctx.db.query("notificationOutbox").collect(),
      }));
    const before = await snapshot();
    await pageOf(t, { limit: 10 });
    await pageOf(t, { limit: 10 });
    expect(await snapshot()).toEqual(before);
    expect(await reminderOutcomes(t)).toEqual(["reserved"]);
  });

  it("a page with nothing to return writes nothing at all", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: TODAY });
    await pageOf(t, { limit: 10 });
    expect(await reminderRows(t)).toEqual([]);
  });
});

describe("loans that were already processed", () => {
  it("a loan with a reminder recorded for today is not selected again", async () => {
    const { t, world } = await setup();
    const done = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const open = await seedLoan(t, world, { status: "approved", endDate: "2026-12-20" });
    await seedReminder(t, done, TODAY);
    expect(idsOf([await pageOf(t, { limit: 10 })])).toEqual([open]);
  });

  it.each(["sent", "failed", "skipped"] as const)("a %s reminder for today also excludes the loan", async (outcome) => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedReminder(t, id, TODAY, outcome);
    expect((await pageOf(t, { limit: 10 })).items).toEqual([]);
  });

  it("a reminder from an earlier day does not exclude the loan", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: "2026-12-20" });
    await seedReminder(t, id, "2026-12-27");
    await seedReminder(t, id, "2026-12-21");
    expect(idsOf([await pageOf(t, { limit: 10 })])).toEqual([id]);
  });

  it("a reminder dated for another loan does not exclude this one", async () => {
    const { t, world } = await setup();
    const first = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const second = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedReminder(t, first, TODAY);
    expect(idsOf([await pageOf(t, { limit: 10 })])).toEqual([second]);
  });

  it("the next UTC day selects the loan again", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedReminder(t, id, TODAY);
    expect((await pageOf(t, { limit: 10 })).items).toEqual([]);

    setClock(Date.parse("2026-12-29T09:00:00.000Z"));
    const next = await pageOf(t, { limit: 10 });
    expect(next.reminderDateUtc).toBe("2026-12-29");
    expect(next.items.map((item) => item.reminderKey)).toEqual([`${id}:2026-12-29`]);
  });
});

describe("the UTC midnight boundary", () => {
  it("a loan is not overdue until 00:00:00.000Z on the day after its end date", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: TODAY });

    setClock(MIDNIGHT_END);
    const before = await pageOf(t, { limit: 10 });
    expect(before.reminderDateUtc).toBe(TODAY);
    expect(before.items).toEqual([]);

    setClock(MIDNIGHT_START);
    const after = await pageOf(t, { limit: 10 });
    expect(after.reminderDateUtc).toBe(TOMORROW);
    expect(after.items.map((item) => item.requestId)).toEqual([id]);
  });

  it("the reminder key follows the UTC date, not a local one", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: "2026-12-30" });
    setClock(Date.parse("2026-12-31T00:00:00.000Z"));
    expect((await pageOf(t, { limit: 10 })).items.map((item) => item.reminderKey)).toEqual([`${id}:2026-12-31`]);
  });

  it("works across a year end", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: "2026-12-31" });
    setClock(Date.parse("2026-12-31T23:59:58.000Z"));
    expect((await pageOf(t, { limit: 10 })).items).toEqual([]);
    setClock(Date.parse("2027-01-01T00:00:00.000Z"));
    const page = await pageOf(t, { limit: 10 });
    expect(page.reminderDateUtc).toBe("2027-01-01");
    expect(idsOf([page])).toEqual([id]);
  });
});

describe("what an item holds", () => {
  it("is exactly the reminder key, request id, tool name, end date and the borrower's user reference", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY, toolName: "Hedge trimmer" });
    const [item] = (await pageOf(t, { limit: 10 })).items;
    expect(item).toEqual({
      reminderKey: `${id}:${TODAY}`,
      requestId: id,
      toolName: "Hedge trimmer",
      endDate: YESTERDAY,
      recipientUserId: world.borrowerId,
    });
    expect(Object.keys(item).sort()).toEqual(["endDate", "recipientUserId", "reminderKey", "requestId", "toolName"]);
  });

  it("holds no lender reference, tool id, contact detail or full document", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const text = JSON.stringify(await pageOf(t, { limit: 10 }));
    for (const hidden of [
      world.ownerId,
      world.toolId,
      "user_synthetic_lender",
      "user_synthetic_borrower",
      "https://issuer.example",
      "ownerId",
      "toolId",
      "borrowerId",
      "subject",
      "issuer",
      "email",
      "phone",
      "address",
      "_creationTime",
      "categoryAtRequest",
      "startDate",
    ]) {
      expect(text, hidden).not.toContain(hidden);
    }
  });

  it("routes to the borrower, who owes the tool, and not to the lender", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const [item] = (await pageOf(t, { limit: 10 })).items;
    expect(item.recipientUserId).toBe(world.borrowerId);
    expect(item.recipientUserId).not.toBe(world.ownerId);
  });

  it("the key is deterministic: the same loan and day always give the same key", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const first = await pageOf(t, { limit: 10 });
    // Asked again once the reservation has ended, the answer is the same page.
    const second = await pageOf(t, { limit: 10 }, AFTER_RESERVATION);
    expect(second).toEqual(first);
    expect(first.items[0].reminderKey).toBe(`${first.items[0].requestId}:${TODAY}`);
  });

  it("removes control and bidirectional characters from a stored tool name", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY, toolName: "Drill‮ bit\nset⁦" });
    expect((await pageOf(t, { limit: 10 })).items[0].toolName).toBe("Drill bitset");
  });

  it("uses the name snapshot taken at request time, not the listing's current name", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY, toolName: "Cordless drill" });
    await t.run(async (ctx) => ctx.db.patch(world.toolId, { name: "Renamed later", status: "removed" }));
    expect((await pageOf(t, { limit: 10 })).items[0].toolName).toBe("Cordless drill");
  });
});

describe("pagination", () => {
  const ENDS = ["2026-12-01", "2026-12-05", "2026-12-05", "2026-12-05", "2026-12-20", "2026-12-26", "2026-12-27"];

  async function sevenLoans() {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ENDS);
    return { t, world, ids };
  }

  it("a limit smaller than the set gives several pages that cover every loan once, in order", async () => {
    const { t, ids } = await sevenLoans();
    const pages = await allPages(t, 3);
    expect(pages.map((page) => page.items.length)).toEqual([3, 3, 1]);
    expect(idsOf(pages)).toEqual(ids);
    expect(new Set(idsOf(pages)).size).toBe(ids.length);
  });

  it("every page but the last has a cursor, and the last has none", async () => {
    const { t } = await sevenLoans();
    const pages = await allPages(t, 3);
    expect(pages[0].nextCursor).not.toBeNull();
    expect(pages[1].nextCursor).not.toBeNull();
    expect(pages[2].nextCursor).toBeNull();
  });

  it("a cursor is within the contract's rules: 1 to 128 characters of A-Z a-z 0-9 _ -", async () => {
    const { t } = await sevenLoans();
    for (const page of await allPages(t, 2)) {
      if (page.nextCursor !== null) expect(page.nextCursor).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    }
  });

  it("a page that ends exactly at the last loan has no cursor", async () => {
    const { t, ids } = await sevenLoans();
    const page = await pageOf(t, { limit: 7 });
    expect(idsOf([page])).toEqual(ids);
    expect(page.nextCursor).toBeNull();
    const bigger = await pageOf(t, { limit: 100 });
    expect(bigger.nextCursor).toBeNull();
  });

  it("limit 1 walks every loan, including several with the same end date", async () => {
    const { t, ids } = await sevenLoans();
    const pages = await allPages(t, 1);
    expect(pages).toHaveLength(7);
    expect(idsOf(pages)).toEqual(ids);
  });

  it("the same cursor names the same page every time, once the loans on it are no longer reserved", async () => {
    const { t, ids } = await sevenLoans();
    const first = await pageOf(t, { limit: 3 });
    const cursor = first.nextCursor as string;
    const a = await pageOf(t, { limit: 3, cursor });
    expect(idsOf([a])).toEqual([ids[3], ids[4], ids[5]]);
    // The loans on that page are reserved now, so the same cursor skips them and
    // only the one loan after them is left to return.
    expect(idsOf([await pageOf(t, { limit: 3, cursor })])).toEqual([ids[6]]);
    const b = await pageOf(t, { limit: 3, cursor }, AFTER_RESERVATION);
    expect(b).toEqual(a);
  });

  it("the page size can change between calls without skipping or repeating a loan", async () => {
    const { t, ids } = await sevenLoans();
    const a = await pageOf(t, { limit: 2 });
    const b = await pageOf(t, { limit: 4, cursor: a.nextCursor as string });
    const c = await pageOf(t, { limit: 10, cursor: b.nextCursor as string });
    expect(idsOf([a, b, c])).toEqual(ids);
    expect(c.nextCursor).toBeNull();
  });

  it("a loan returned while paging does not break the cursor or skip another loan", async () => {
    const { t, ids } = await sevenLoans();
    const first = await pageOf(t, { limit: 3 });
    // The loan the cursor points at is returned before the next page is asked for.
    await t.run(async (ctx) => ctx.db.patch(ids[2] as never, { status: "returned", returnedAt: NOON }));
    const rest = await pageOf(t, { limit: 10, cursor: first.nextCursor as string });
    expect(idsOf([first])).toEqual(ids.slice(0, 3));
    expect(idsOf([rest])).toEqual(ids.slice(3));
  });

  it("a loan processed while paging is skipped without disturbing the others", async () => {
    const { t, ids } = await sevenLoans();
    const first = await pageOf(t, { limit: 3 });
    await seedReminder(t, ids[3], TODAY);
    const rest = await pageOf(t, { limit: 10, cursor: first.nextCursor as string });
    expect(idsOf([rest])).toEqual([ids[4], ids[5], ids[6]]);
  });

  it("a loan that becomes overdue before the cursor does not repeat anything already returned", async () => {
    const { t, world, ids } = await sevenLoans();
    const first = await pageOf(t, { limit: 3 });
    const late = await seedLoan(t, world, { status: "approved", endDate: "2026-12-02" });
    const rest = await pageOf(t, { limit: 10, cursor: first.nextCursor as string });
    expect(idsOf([first, rest])).toEqual(ids);
    expect(idsOf([rest])).not.toContain(late);
  });

  it("a loan with the same end date as the cursor's loan, stored later, is still reached", async () => {
    const { t, world, ids } = await sevenLoans();
    const first = await pageOf(t, { limit: 2 });
    // ids[1] and ids[2] share an end date; a third arrives with it after the cursor was issued.
    const [added] = await seedApprovedLoans(t, world, ["2026-12-05"]);
    const rest = await pageOf(t, { limit: 20, cursor: first.nextCursor as string });
    expect(idsOf([first])).toEqual(ids.slice(0, 2));
    expect(idsOf([rest])).toEqual([ids[2], ids[3], added, ...ids.slice(4)]);
  });

  it("a cursor that points past the last overdue loan gives an empty last page", async () => {
    const { t, world } = await sevenLoans();
    const future = await seedLoan(t, world, { status: "approved", endDate: "2027-01-15" });
    const cursor = issueOverdueCursor(future, TODAY) as string;
    expect(await pageOf(t, { limit: 10, cursor })).toEqual({
      schemaVersion: 1,
      reminderDateUtc: TODAY,
      items: [],
      nextCursor: null,
    });
  });
});

describe("the bound on how much one page reads", () => {
  it("a long run of already processed loans gives a short page with a cursor, and paging still reaches every open loan", async () => {
    const { t, world } = await setup();
    const processed = OVERDUE.SCAN_MAX + 5;
    const ends = Array.from({ length: processed + 3 }, () => "2026-11-15");
    const ids = await seedApprovedLoans(t, world, ends);
    for (const id of ids.slice(0, processed)) await seedReminder(t, id, TODAY);

    const first = await pageOf(t, { limit: 10 });
    // The first scan holds only processed loans: nothing to report, but not finished.
    expect(first.items).toEqual([]);
    expect(first.nextCursor).not.toBeNull();

    const pages = await allPages(t, 10);
    expect(idsOf(pages)).toEqual(ids.slice(processed));
    expect(pages[pages.length - 1].nextCursor).toBeNull();
  });

  it("fills a page of 100 and still covers a set larger than one scan, with no loan skipped or repeated", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, Array.from({ length: OVERDUE.SCAN_MAX + 20 }, () => "2026-11-15"));
    const first = await pageOf(t, { limit: 100 });
    expect(first.items).toHaveLength(100);
    expect(first.nextCursor).not.toBeNull();
    // The first 100 are reserved now; once that has ended, a full walk covers them all.
    expect(idsOf(await allPages(t, 100, 50, AFTER_RESERVATION))).toEqual(ids);
  });
});

describe("refusals", () => {
  const BAD_CURSORS = [
    ["a word", "abc-1"],
    ["not hex", "c1_zz"],
    ["an empty id", "c1_"],
    ["an odd length", "c1_616"],
    ["another version", "c3_6162"],
    ["a position with no date (not what this server issues)", "c1_6162"],
    ["a date with no position", "2026-12-28"],
    ["a date and an odd length position", "2026-12-28_c1_616"],
    ["an impossible date", "2026-02-30_c1_6162"],
    ["a date written another way", "20261228_c1_6162"],
    ["upper case hex after a date", "2026-12-28_c1_4A4B"],
    ["an id that is not a borrow request", "2026-12-28_c1_6162"],
  ] as const;

  it.each(BAD_CURSORS)("a cursor that is %s is refused with a stable code, not a crash", async (_name, cursor) => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    expect(await runQuery(t, { limit: 10, cursor })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
  });

  it("a cursor that names an id from another table is refused", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const cursor = issueOverdueCursor(world.ownerId, TODAY) as string;
    expect(await runQuery(t, { limit: 10, cursor })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
    expect(await runQuery(t, { limit: 10, cursor: issueOverdueCursor(world.toolId, TODAY) as string })).toEqual({
      ok: false,
      code: "INVALID_PAYLOAD",
    });
  });

  it("a well formed cursor for a request that no longer exists is refused", async () => {
    const { t, world } = await setup();
    const gone = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const cursor = issueOverdueCursor(gone, TODAY) as string;
    await t.run(async (ctx) => ctx.db.delete(gone));
    expect(await runQuery(t, { limit: 10, cursor })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
  });

  it("a refused call reserves nothing", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await runQuery(t, { limit: 0 });
    await runQuery(t, { limit: 10, cursor: "abc-1" });
    await runQuery(t, { limit: 10, cursor: issueOverdueCursor(world.ownerId, TODAY) as string });
    expect(await reminderRows(t)).toEqual([]);
  });

  it.each([0, -1, 101, 1.5])("a limit of %s is refused", async (limit) => {
    const { t } = await setup();
    expect(await runQuery(t, { limit })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
  });

  it("a refusal carries only the code", async () => {
    const { t } = await setup();
    const answer = await runQuery(t, { limit: 10, cursor: "abc-1" });
    expect(Object.keys(answer).sort()).toEqual(["code", "ok"]);
  });

  it("an unknown argument is refused by the argument validator", async () => {
    const { t } = await setup();
    await expect(runQuery(t, { limit: 10, today: "2020-01-01" } as never)).rejects.toThrow();
    await expect(runQuery(t, { limit: 10, status: "approved" } as never)).rejects.toThrow();
  });
});

describe("rows of other days and other loans are left as they were", () => {
  it("reserves only today's row for the loans it returns", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const other = await seedLoan(t, world, { status: "approved", endDate: TODAY });
    await seedReminder(t, id, "2026-12-27");
    await seedReminder(t, other, "2026-12-27", "failed");
    const before = await reminderRows(t);
    await allPages(t, 1);
    const after = await reminderRows(t);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after).toHaveLength(before.length + 1);
    expect(after[after.length - 1]).toMatchObject({ requestId: id, reminderDateUtc: TODAY, outcome: "reserved" });
  });
});

describe("the reservation", () => {
  it("is one row per loan and day, with outcome reserved, the server's key and an expiry 30 minutes on", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await pageOf(t, { limit: 10 }, NOON);
    const rows = await reminderRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      requestId: id,
      reminderDateUtc: TODAY,
      reminderKey: `${id}:${TODAY}`,
      outcome: "reserved",
      receivedAt: NOON,
      reservedUntil: NOON + THIRTY_MINUTES,
    });
    expect(rows[0].providerRef).toBeUndefined();
    expect(rows[0].errorCode).toBeUndefined();
  });

  it("two overlapping queries do not return the same loan while the reservation is valid", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const first = await pageOf(t, { limit: 2 }, NOON);
    // A second run starts a minute later, before the first has reported anything.
    const second = await pageOf(t, { limit: 2 }, NOON + 60_000);
    expect(idsOf([first])).toEqual([ids[0], ids[1]]);
    expect(idsOf([second])).toEqual([ids[2]]);
    const third = await pageOf(t, { limit: 2 }, NOON + 120_000);
    expect(third.items).toEqual([]);
    expect(await reminderOutcomes(t)).toEqual(["reserved", "reserved", "reserved"]);
  });

  it("two overlapping runs that page through everything split the loans between them, with none twice", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
    const a = await pageOf(t, { limit: 2 }, NOON);
    const b = await pageOf(t, { limit: 2 }, NOON + 1);
    const a2 = await pageOf(t, { limit: 2, cursor: a.nextCursor as string }, NOON + 2);
    const b2 = await pageOf(t, { limit: 2, cursor: b.nextCursor as string }, NOON + 3);
    const all = idsOf([a, b, a2, b2]);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([...ids].sort());
  });

  it("returns the loan again after the reservation has expired, on the same row", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await pageOf(t, { limit: 10 }, NOON);
    const [before] = await reminderRows(t);

    const later = NOON + THIRTY_MINUTES + 60_000;
    const again = await pageOf(t, { limit: 10 }, later);
    expect(idsOf([again])).toEqual([id]);
    expect(again.items[0].reminderKey).toBe(`${id}:${TODAY}`);

    const rows = await reminderRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toBe(before._id);
    expect(rows[0]).toMatchObject({ outcome: "reserved", receivedAt: later, reservedUntil: later + THIRTY_MINUTES });
  });

  it("expiry boundary: 1 ms before the expiry the loan is held, exactly at the expiry it is returned again", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await pageOf(t, { limit: 10 }, NOON);
    const expiry = NOON + THIRTY_MINUTES;

    expect((await pageOf(t, { limit: 10 }, expiry - 1)).items).toEqual([]);
    expect(await reminderRows(t)).toHaveLength(1);
    expect((await reminderRows(t))[0].reservedUntil).toBe(expiry);

    expect(idsOf([await pageOf(t, { limit: 10 }, expiry)])).toEqual([id]);
    expect((await reminderRows(t))[0].reservedUntil).toBe(expiry + THIRTY_MINUTES);
    expect(await reminderRows(t)).toHaveLength(1);
  });

  it("the boundary also holds for a reservation stored with an exact expiry", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedReservation(t, id, TODAY, NOON);
    expect((await pageOf(t, { limit: 10 }, NOON - 1)).items).toEqual([]);
    expect(idsOf([await pageOf(t, { limit: 10 }, NOON)])).toEqual([id]);
  });

  it("a reservation with no expiry counts as ended, so it cannot hold a loan for ever", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedReservation(t, id, TODAY);
    expect(idsOf([await pageOf(t, { limit: 10 })])).toEqual([id]);
    expect(await reminderRows(t)).toHaveLength(1);
  });

  it.each(["sent", "failed", "skipped"] as const)(
    "a recorded %s outcome excludes the loan for the day, whatever the time",
    async (outcome) => {
      const { t, world } = await setup();
      const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
      await seedReminder(t, id, TODAY, outcome);
      for (const at of [NOON, NOON + THIRTY_MINUTES, NOON + 10 * THIRTY_MINUTES]) {
        expect((await pageOf(t, { limit: 10 }, at)).items, String(at)).toEqual([]);
      }
      expect(await reminderOutcomes(t)).toEqual([outcome]);
    },
  );

  it("a reservation for another day does not hold the loan today", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: "2026-12-20" });
    await seedReservation(t, id, YESTERDAY, NOON + THIRTY_MINUTES);
    expect(idsOf([await pageOf(t, { limit: 10 })])).toEqual([id]);
    expect(await reminderRows(t)).toHaveLength(2);
  });

  it("a reservation for another loan does not hold this one", async () => {
    const { t, world } = await setup();
    const first = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const second = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedReservation(t, first, TODAY, NOON + THIRTY_MINUTES);
    expect(idsOf([await pageOf(t, { limit: 10 }, NOON)])).toEqual([second]);
  });

  it("does not reserve a loan it does not return: not overdue, returned, pending or declined", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: TODAY });
    await seedLoan(t, world, { status: "returned", endDate: "2026-12-10", returnedAt: NOON });
    await seedLoan(t, world, { status: "pending", endDate: "2026-12-10" });
    await seedLoan(t, world, { status: "declined", endDate: "2026-12-10" });
    await pageOf(t, { limit: 10 });
    expect(await reminderRows(t)).toEqual([]);
  });

  it("reserves only the loans on the page it returns, not the rest of what it scanned", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    const page = await pageOf(t, { limit: 2 });
    expect(idsOf([page])).toEqual([ids[0], ids[1]]);
    expect((await reminderRows(t)).map((row) => row.requestId).sort()).toEqual([ids[0], ids[1]].sort());
  });

  it("a returned loan is not reserved again, and its old reservation is not returned", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await pageOf(t, { limit: 10 }, NOON);
    await t.run(async (ctx) => ctx.db.patch(id, { status: "returned", returnedAt: NOON + 1_000 }));
    expect((await pageOf(t, { limit: 10 }, AFTER_RESERVATION)).items).toEqual([]);
    expect(await reminderOutcomes(t)).toEqual(["reserved"]);
  });

  it("the reservation of one day does not hold the next: the loan is reserved again under the new date", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await pageOf(t, { limit: 10 }, NOON);
    const nextDay = Date.parse("2026-12-29T00:00:00.000Z");
    const page = await pageOf(t, { limit: 10 }, nextDay);
    expect(page.reminderDateUtc).toBe(TOMORROW);
    expect(page.items.map((item) => item.reminderKey)).toEqual([`${id}:${TOMORROW}`]);
    expect((await reminderRows(t)).map((row) => row.reminderDateUtc).sort()).toEqual([TODAY, TOMORROW]);
  });
});

describe("the clock is an argument", () => {
  it("uses the time it is passed, not the time on the machine: different days give different reminder dates", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: "2026-12-20" });

    // The machine clock stays at 2026-12-28 12:00 throughout.
    const monday = await pageOf(t, { limit: 10 }, Date.parse("2026-12-28T09:00:00.000Z"));
    const tuesday = await pageOf(t, { limit: 10 }, Date.parse("2026-12-29T09:00:00.000Z"));
    const farLater = await pageOf(t, { limit: 10 }, Date.parse("2027-02-03T09:00:00.000Z"));

    expect(monday.reminderDateUtc).toBe("2026-12-28");
    expect(tuesday.reminderDateUtc).toBe("2026-12-29");
    expect(farLater.reminderDateUtc).toBe("2027-02-03");
    expect(monday.items.map((item) => item.reminderKey)).toEqual([`${id}:2026-12-28`]);
    expect(tuesday.items.map((item) => item.reminderKey)).toEqual([`${id}:2026-12-29`]);
    expect(farLater.items.map((item) => item.reminderKey)).toEqual([`${id}:2027-02-03`]);
    expect((await reminderRows(t)).map((row) => row.reminderDateUtc).sort()).toEqual(["2026-12-28", "2026-12-29", "2027-02-03"]);
  });

  it("decides what is overdue from the passed time at the midnight boundary", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: TODAY });
    const before = await pageOf(t, { limit: 10 }, MIDNIGHT_END);
    expect(before).toMatchObject({ reminderDateUtc: TODAY, items: [] });
    const after = await pageOf(t, { limit: 10 }, MIDNIGHT_START);
    expect(after.reminderDateUtc).toBe(TOMORROW);
    expect(after.items).toHaveLength(1);
  });

  it("takes the reservation expiry from the passed time", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: "2026-12-20" });
    const passed = Date.parse("2026-12-28T03:15:00.000Z");
    await pageOf(t, { limit: 10 }, passed);
    const [row] = await reminderRows(t);
    expect(row).toMatchObject({ receivedAt: passed, reservedUntil: passed + THIRTY_MINUTES });
  });

  it.each([
    ["not a whole number", 1.5],
    ["negative", -1],
    ["above the safe integers", 2 ** 53],
    ["beyond the last year the rules can write", 253_402_300_800_000],
  ])("refuses a clock value that is %s, and reserves nothing", async (_name, nowMs) => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    expect(await runQuery(t, { limit: 10 }, nowMs)).toEqual({ ok: false, code: "INTERNAL_ERROR" });
    expect(await reminderRows(t)).toEqual([]);
  });

  it("accepts the first instant of 1970 and the last instant the rules can write", async () => {
    const { t } = await setup();
    expect((await runQuery(t, { limit: 10 }, 0)).ok).toBe(true);
    expect((await runQuery(t, { limit: 10 }, 253_402_300_799_999)).ok).toBe(true);
  });

  it("does not take a time from the caller's own arguments other than nowMs", async () => {
    const { t } = await setup();
    await expect(runQuery(t, { limit: 10, now: 1 } as never)).rejects.toThrow();
    await expect(runQuery(t, { limit: 10, reminderDateUtc: TODAY } as never)).rejects.toThrow();
  });
});

describe("the cursor carries the reminder date", () => {
  it("issues a cursor that names the date of the run", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const first = await pageOf(t, { limit: 1 });
    expect((first.nextCursor as string).startsWith(`${TODAY}_`)).toBe(true);
  });

  it("a cursor from the previous UTC day is refused, and nothing is reserved by the refused call", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const lateYesterday = Date.parse("2026-12-28T23:59:59.000Z");
    const first = await pageOf(t, { limit: 1 }, lateYesterday);
    expect(first.reminderDateUtc).toBe(TODAY);
    const cursor = first.nextCursor as string;
    const before = await reminderRows(t);

    const nextDay = Date.parse("2026-12-29T00:00:00.000Z");
    expect(await runQuery(t, { limit: 10, cursor }, nextDay)).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
    expect(await reminderRows(t)).toEqual(before);

    // The same cursor is still good on the day it was issued for.
    expect((await runQuery(t, { limit: 10, cursor }, lateYesterday)).ok).toBe(true);
  });

  it("a cursor for a later date than the server's is refused too", async () => {
    const { t, world } = await setup();
    const [id] = await seedApprovedLoans(t, world, ["2026-12-01"]);
    const cursor = issueOverdueCursor(id, TOMORROW) as string;
    expect(await runQuery(t, { limit: 10, cursor })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
  });

  it("a run that crosses midnight cannot mix two reminder dates: its next page is refused", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const first = await pageOf(t, { limit: 1 }, MIDNIGHT_END);
    expect(first.reminderDateUtc).toBe(TODAY);
    const second = await runQuery(t, { limit: 1, cursor: first.nextCursor as string }, MIDNIGHT_START);
    expect(second).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
  });
});

/*
 * Decision 0017: the selection is idempotent by event id. The HTTP layer passes the
 * verified event id and the SHA-256 of the canonical body; the receipt is written in
 * the same transaction as the reservations. The signed route is tested in
 * tests/integration/overdue.
 */
describe("the query receipt", () => {
  const EVENT = "evt_receipt_1";
  const HASH = fakeHash(1);

  it("stores one receipt with the page that was returned, in the call that reserved the loans", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const page = await pageOf(t, { limit: 2, eventId: EVENT, canonicalPayloadHash: HASH });
    const receipts = await queryReceiptRows(t);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      eventId: EVENT,
      canonicalPayloadHash: HASH,
      reminderDateUtc: TODAY,
      items: page.items,
      nextCursor: page.nextCursor,
    });
    expect(page.items.map((item) => item.requestId)).toEqual([ids[0], ids[1]]);
    expect(await reminderOutcomes(t)).toEqual(["reserved", "reserved"]);
  });

  it("stores the time the page was made from the passed time", async () => {
    const { t } = await setup();
    const passed = Date.parse("2026-12-28T03:15:00.000Z");
    await pageOf(t, { limit: 5, eventId: EVENT, canonicalPayloadHash: HASH }, passed);
    expect((await queryReceiptRows(t))[0].createdAt).toBe(passed);
  });

  it("answers the same event id and hash with the stored page while the reservation holds, and writes nothing", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const args = { limit: 2, eventId: EVENT, canonicalPayloadHash: HASH };
    const first = await pageOf(t, args);
    const rows = await reminderRows(t);
    const receipts = await queryReceiptRows(t);

    for (const when of [NOON, NOON + 1_000, NOON + THIRTY_MINUTES - 1]) {
      expect(await pageOf(t, args, when)).toEqual(first);
    }
    expect(await reminderRows(t)).toEqual(rows);
    expect(await queryReceiptRows(t)).toEqual(receipts);
  });

  it("a late replay returns no loan whose reservation has ended, but keeps the stored date and cursor, and writes nothing", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const args = { limit: 2, eventId: EVENT, canonicalPayloadHash: HASH };
    const first = await pageOf(t, args);
    expect(first.items).toHaveLength(2);
    const rows = await reminderRows(t);
    const receipts = await queryReceiptRows(t);

    // The reservation ends at its expiry instant: at that instant and later it is over.
    for (const when of [NOON + THIRTY_MINUTES, AFTER_RESERVATION, MIDNIGHT_START]) {
      const late = await pageOf(t, args, when);
      expect(late.items, String(when)).toEqual([]);
      expect(late.nextCursor).toBe(first.nextCursor);
      expect(late.reminderDateUtc).toBe(first.reminderDateUtc);
    }
    expect(await reminderRows(t)).toEqual(rows);
    expect(await queryReceiptRows(t)).toEqual(receipts);
  });

  it("a replay returns no loan that already has an outcome, and keeps the loans that are still reserved", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const args = { limit: 3, eventId: EVENT, canonicalPayloadHash: HASH };
    const first = await pageOf(t, args);
    expect(first.items.map((item) => item.requestId)).toEqual(ids);
    const rows = await reminderRows(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(rows[0]._id, { outcome: "sent", reservedUntil: undefined });
      await ctx.db.patch(rows[2]._id, { outcome: "failed", reservedUntil: undefined, errorCode: "SMTP_DOWN" });
    });
    const replay = await pageOf(t, args, NOON + 1_000);
    expect(replay.items.map((item) => item.requestId)).toEqual([ids[1]]);
    expect((await reminderRows(t))[1]).toEqual(rows[1]);
  });

  it("a replay returns no loan that a later query reserved again after the first reservation ended", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02"]);
    const args = { limit: 5, eventId: EVENT, canonicalPayloadHash: HASH };
    const first = await pageOf(t, args);
    expect(first.items.map((item) => item.requestId)).toEqual(ids);

    // A new query after the reservation has ended takes both loans over.
    const second = await pageOf(t, { limit: 5 }, AFTER_RESERVATION);
    expect(second.items.map((item) => item.requestId)).toEqual(ids);
    const rows = await reminderRows(t);

    // Inside the second reservation the old query is replayed: the loans now belong
    // to the later query, so the replay hands out none of them and changes nothing.
    expect((await pageOf(t, args, AFTER_RESERVATION + 1_000)).items).toEqual([]);
    expect(await reminderRows(t)).toEqual(rows);
  });

  it("a replay returns no loan whose reservation row is missing", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02"]);
    const args = { limit: 5, eventId: EVENT, canonicalPayloadHash: HASH };
    const first = await pageOf(t, args);
    const rows = await reminderRows(t);
    await t.run(async (ctx) => ctx.db.delete(rows[0]._id));
    const replay = await pageOf(t, args, NOON + 1_000);
    expect(replay.items.map((item) => item.requestId)).toEqual([first.items[1].requestId]);
  });

  it("answers a replay before it looks at the cursor, which the replayed call has already been through", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const first = await pageOf(t, { limit: 1 });
    const args = { limit: 1, cursor: first.nextCursor as string, eventId: EVENT, canonicalPayloadHash: HASH };
    const second = await pageOf(t, args);
    // The loan the cursor names is gone since; the stored page is still the answer.
    const named = (await reminderRows(t))[0].requestId;
    await t.run(async (ctx) => ctx.db.delete(named));
    expect(await pageOf(t, args)).toEqual(second);
  });

  it("refuses the same event id with another hash, whatever else is the same, and writes nothing", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02"]);
    await pageOf(t, { limit: 1, eventId: EVENT, canonicalPayloadHash: HASH });
    const rows = await reminderRows(t);
    const receipts = await queryReceiptRows(t);
    for (const args of [
      { limit: 1, eventId: EVENT, canonicalPayloadHash: fakeHash(2) },
      { limit: 2, eventId: EVENT, canonicalPayloadHash: fakeHash(3) },
      { limit: 1, eventId: EVENT, canonicalPayloadHash: fakeHash(2), cursor: "c1_zz" },
    ]) {
      expect(await runQuery(t, args), JSON.stringify(args)).toEqual({ ok: false, code: "IDEMPOTENCY_KEY_REUSED" });
    }
    expect(await reminderRows(t)).toEqual(rows);
    expect(await queryReceiptRows(t)).toEqual(receipts);
  });

  it("treats another event id with the same hash as a new query", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02"]);
    const first = await pageOf(t, { limit: 1, eventId: EVENT, canonicalPayloadHash: HASH });
    const second = await pageOf(t, { limit: 1, eventId: "evt_receipt_2", canonicalPayloadHash: HASH });
    expect(first.items.map((item) => item.requestId)).toEqual([ids[0]]);
    expect(second.items.map((item) => item.requestId)).toEqual([ids[1]]);
    expect(await queryReceiptRows(t)).toHaveLength(2);
  });

  it("leaves out of a replay a loan that is no longer approved, or that is gone, and keeps the rest and the next cursor", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    const args = { limit: 3, eventId: EVENT, canonicalPayloadHash: HASH };
    const first = await pageOf(t, args);
    expect(first.nextCursor).not.toBeNull();
    await t.run(async (ctx) => {
      await ctx.db.patch(ids[0] as never, { status: "returned", returnedAt: NOON });
      await ctx.db.delete(ids[2] as never);
    });
    const replay = await pageOf(t, args);
    expect(replay.items.map((item) => item.requestId)).toEqual([ids[1]]);
    expect(replay.nextCursor).toBe(first.nextCursor);
    expect(replay.reminderDateUtc).toBe(first.reminderDateUtc);
  });

  it("does not store a receipt for a refused call, and the event id can be used afterwards", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01"]);
    const bad = { eventId: EVENT, canonicalPayloadHash: HASH };
    expect(await runQuery(t, { limit: 0, ...bad })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
    expect(await runQuery(t, { limit: 5, cursor: "c1_zz", ...bad })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
    expect(await runQuery(t, { limit: 5, ...bad }, -1)).toEqual({ ok: false, code: "INTERNAL_ERROR" });
    expect(await queryReceiptRows(t)).toEqual([]);
    expect(await reminderRows(t)).toEqual([]);
    expect((await pageOf(t, { limit: 5, ...bad })).items).toHaveLength(1);
  });

  it("stores no receipt, and keeps no reservation, if the page cannot be completed", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01"]);
    expect(await runQuery(t, { limit: 5, eventId: "bad id", canonicalPayloadHash: HASH })).toEqual({ ok: false, code: "INTERNAL_ERROR" });
    for (const canonicalPayloadHash of ["", "abc", "A".repeat(64), "g".repeat(64), "0".repeat(63)]) {
      expect(await runQuery(t, { limit: 5, eventId: EVENT, canonicalPayloadHash }), canonicalPayloadHash).toEqual({
        ok: false,
        code: "INTERNAL_ERROR",
      });
    }
    expect(await queryReceiptRows(t)).toEqual([]);
    expect(await reminderRows(t)).toEqual([]);
  });

  it("takes the event id and the hash from the caller as arguments, and no other new argument", async () => {
    const { t } = await setup();
    await expect(runQuery(t, { limit: 5, receipt: "x" } as never)).rejects.toThrow();
    await expect(runQuery(t, { limit: 5, items: [] } as never)).rejects.toThrow();
  });
});
