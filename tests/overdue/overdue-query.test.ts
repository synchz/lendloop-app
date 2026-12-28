// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OVERDUE, encodeOverdueCursor } from "../../convex/domain/overdue";
import {
  MIDNIGHT_END,
  MIDNIGHT_START,
  NOON,
  TODAY,
  TOMORROW,
  YESTERDAY,
  allPages,
  freezeClock,
  idsOf,
  makeTest,
  pageOf,
  reminderRows,
  restoreClock,
  runQuery,
  seedApprovedLoans,
  seedLoan,
  seedReminder,
  seedWorld,
  setClock,
} from "./support";

/*
 * The overdue selection behind POST /overdue/query, called as the internal query
 * (REQ-031-AC2, AC3, AC6). Fixed clock: 2026-12-28 12:00:00Z, so the server's
 * reminder date is 2026-12-28. Overdue status is derived from stored rows only.
 */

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

  it("changes nothing: the query writes no row", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const before = await t.run(async (ctx) => ({
      requests: await ctx.db.query("borrowRequests").collect(),
      reminders: await ctx.db.query("overdueReminders").collect(),
      receipts: await ctx.db.query("automationReceipts").collect(),
      outbox: await ctx.db.query("notificationOutbox").collect(),
    }));
    await pageOf(t, { limit: 10 });
    await pageOf(t, { limit: 10 });
    const after = await t.run(async (ctx) => ({
      requests: await ctx.db.query("borrowRequests").collect(),
      reminders: await ctx.db.query("overdueReminders").collect(),
      receipts: await ctx.db.query("automationReceipts").collect(),
      outbox: await ctx.db.query("notificationOutbox").collect(),
    }));
    expect(after).toEqual(before);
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
    const second = await pageOf(t, { limit: 10 });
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

  it("the same cursor gives the same page every time", async () => {
    const { t } = await sevenLoans();
    const first = await pageOf(t, { limit: 3 });
    const cursor = first.nextCursor as string;
    expect(await pageOf(t, { limit: 3, cursor })).toEqual(await pageOf(t, { limit: 3, cursor }));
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
    const cursor = encodeOverdueCursor(future) as string;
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
    expect(idsOf(await allPages(t, 100))).toEqual(ids);
  });
});

describe("refusals", () => {
  const BAD_CURSORS = [
    ["a word", "abc-1"],
    ["not hex", "c1_zz"],
    ["an empty id", "c1_"],
    ["an odd length", "c1_616"],
    ["another version", "c2_6162"],
    ["an id that is not a borrow request", "c1_6162"],
  ] as const;

  it.each(BAD_CURSORS)("a cursor that is %s is refused with a stable code, not a crash", async (_name, cursor) => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    expect(await runQuery(t, { limit: 10, cursor })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
  });

  it("a cursor that names an id from another table is refused", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const cursor = encodeOverdueCursor(world.ownerId) as string;
    expect(await runQuery(t, { limit: 10, cursor })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
    expect(await runQuery(t, { limit: 10, cursor: encodeOverdueCursor(world.toolId) as string })).toEqual({
      ok: false,
      code: "INVALID_PAYLOAD",
    });
  });

  it("a well formed cursor for a request that no longer exists is refused", async () => {
    const { t, world } = await setup();
    const gone = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const cursor = encodeOverdueCursor(gone) as string;
    await t.run(async (ctx) => ctx.db.delete(gone));
    expect(await runQuery(t, { limit: 10, cursor })).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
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

describe("reminders are not touched by the query", () => {
  it("leaves the reminder table as it was", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedReminder(t, id, "2026-12-27");
    const before = await reminderRows(t);
    await allPages(t, 1);
    expect(await reminderRows(t)).toEqual(before);
  });
});
