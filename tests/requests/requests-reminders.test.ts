// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  NOON,
  freezeClock,
  listTool,
  registerAll,
  restoreClock,
  seedRequest,
  setup,
  type RequestId,
  type World,
} from "./support";

/*
 * The latest overdue reminder on My requests and Incoming requests. Each row
 * carries lastReminderAt: when the newest reminder recorded as sent for an overdue
 * loan was written back, or null. Failed, skipped and reserved rows are not
 * reminders, and rows that are not overdue never read reminders. The clock is
 * frozen at 2026-12-28 12:00 UTC.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

type Outcome = "sent" | "failed" | "skipped" | "reserved";
type Row = { id: string; lastReminderAt: number | null; overdue: boolean };

const HOUR = 3_600_000;

async function reminder(w: World, requestId: RequestId, reminderDateUtc: string, outcome: Outcome, receivedAt: number) {
  await w.t.run(async (ctx) =>
    ctx.db.insert("overdueReminders", {
      requestId,
      reminderDateUtc,
      reminderKey: `${requestId}:${reminderDateUtc}`,
      outcome,
      receivedAt,
      ...(outcome === "reserved" ? { reservedUntil: receivedAt + 30 * 60_000 } : {}),
      ...(outcome === "failed" ? { errorCode: "MOCK_FAILED" } : {}),
    }),
  );
}

async function world() {
  const w = setup();
  await registerAll(w);
  const toolId = await listTool(w);
  // Overdue: approved and ended before today (2026-12-28).
  const overdue = await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-20", endDate: "2026-12-24" });
  return { w, toolId, overdue };
}

async function mine(w: World, id: string): Promise<Row | undefined> {
  return ((await w.borrower.query(anyApi.requests.listMine, {})) as Row[]).find((row) => row.id === id);
}

async function incoming(w: World, id: string): Promise<Row | undefined> {
  return ((await w.lender.query(anyApi.requests.listIncoming, {})) as Row[]).find((row) => row.id === id);
}

describe("lastReminderAt on My requests and Incoming requests", () => {
  it("is null for an overdue loan with no reminder yet", async () => {
    const { w, overdue } = await world();
    expect(await mine(w, overdue)).toMatchObject({ overdue: true, lastReminderAt: null });
    expect(await incoming(w, overdue)).toMatchObject({ overdue: true, lastReminderAt: null });
  });

  it("is the write-back time of the newest sent reminder, on both views", async () => {
    const { w, overdue } = await world();
    await reminder(w, overdue, "2026-12-26", "sent", NOON - 50 * HOUR);
    await reminder(w, overdue, "2026-12-27", "sent", NOON - 27 * HOUR);
    expect((await mine(w, overdue))?.lastReminderAt).toBe(NOON - 27 * HOUR);
    expect((await incoming(w, overdue))?.lastReminderAt).toBe(NOON - 27 * HOUR);
  });

  it.each(["failed", "skipped", "reserved"] as const)("does not count a %s row as a reminder", async (outcome) => {
    const { w, overdue } = await world();
    await reminder(w, overdue, "2026-12-26", "sent", NOON - 50 * HOUR);
    await reminder(w, overdue, "2026-12-28", outcome, NOON - HOUR);
    expect((await mine(w, overdue))?.lastReminderAt).toBe(NOON - 50 * HOUR);
  });

  it("finds an older sent reminder behind more than 31 newer unsuccessful rows, on both views", async () => {
    const { w, toolId } = await world();
    // Ended in September, so there is room for one reminder row per day since.
    const longOverdue = await seedRequest(w, toolId, { status: "approved", startDate: "2026-09-01", endDate: "2026-09-10" });
    const sentAt = Date.UTC(2026, 8, 11, 9);
    await reminder(w, longOverdue, "2026-09-11", "sent", sentAt);
    const unsuccessful = ["failed", "skipped", "reserved"] as const;
    const newer = 40;
    for (let day = 1; day <= newer; day += 1) {
      const date = new Date(Date.UTC(2026, 8, 11 + day, 9));
      await reminder(w, longOverdue, date.toISOString().slice(0, 10), unsuccessful[day % 3], date.getTime());
    }
    const rows = await w.t.run(async (ctx) => ctx.db.query("overdueReminders").collect());
    expect(rows.filter((row) => row.requestId === longOverdue && row.outcome !== "sent")).toHaveLength(newer);
    expect(await mine(w, longOverdue)).toMatchObject({ overdue: true, lastReminderAt: sentAt });
    expect(await incoming(w, longOverdue)).toMatchObject({ overdue: true, lastReminderAt: sentAt });
  });

  it("orders by reminder date, not by write-back time", async () => {
    const { w, overdue } = await world();
    // The older reminder date was written back later; the newer date still wins.
    await reminder(w, overdue, "2026-12-26", "sent", NOON - HOUR);
    await reminder(w, overdue, "2026-12-27", "sent", NOON - 27 * HOUR);
    expect((await mine(w, overdue))?.lastReminderAt).toBe(NOON - 27 * HOUR);
    expect((await incoming(w, overdue))?.lastReminderAt).toBe(NOON - 27 * HOUR);
  });

  it("is null when every reminder row failed, was skipped or is only reserved", async () => {
    const { w, overdue } = await world();
    await reminder(w, overdue, "2026-12-25", "failed", NOON - 70 * HOUR);
    await reminder(w, overdue, "2026-12-26", "skipped", NOON - 50 * HOUR);
    await reminder(w, overdue, "2026-12-28", "reserved", NOON - HOUR);
    expect((await mine(w, overdue))?.lastReminderAt).toBeNull();
  });

  it("is null for a loan that is not overdue, even with a sent row on record", async () => {
    const { w, toolId } = await world();
    const returned = await seedRequest(w, toolId, { status: "returned", startDate: "2026-12-10", endDate: "2026-12-12" });
    const current = await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-27", endDate: "2026-12-30" });
    await reminder(w, returned, "2026-12-13", "sent", NOON - 300 * HOUR);
    await reminder(w, current, "2026-12-28", "sent", NOON - HOUR);
    expect(await mine(w, returned)).toMatchObject({ overdue: false, lastReminderAt: null });
    expect(await mine(w, current)).toMatchObject({ overdue: false, lastReminderAt: null });
  });

  it("reads only the loan's own reminders", async () => {
    const { w, toolId, overdue } = await world();
    const other = await seedRequest(w, toolId, { status: "approved", startDate: "2026-12-01", endDate: "2026-12-05" });
    await reminder(w, other, "2026-12-27", "sent", NOON - 27 * HOUR);
    expect((await mine(w, overdue))?.lastReminderAt).toBeNull();
    expect((await mine(w, other))?.lastReminderAt).toBe(NOON - 27 * HOUR);
  });

  it("adds only a number or null: no reminder key, outcome, provider reference or error code", async () => {
    const { w, overdue } = await world();
    await reminder(w, overdue, "2026-12-27", "sent", NOON - 27 * HOUR);
    const json = JSON.stringify(await w.borrower.query(anyApi.requests.listMine, {}));
    expect(json).not.toMatch(/reminderKey|reminderDateUtc|outcome|providerRef|errorCode|receivedAt/);
    expect(json).not.toContain(`${overdue}:2026-12-27`);
  });

  it("does not change any reminder row", async () => {
    const { w, overdue } = await world();
    await reminder(w, overdue, "2026-12-27", "sent", NOON - 27 * HOUR);
    const before = await w.t.run(async (ctx) => ctx.db.query("overdueReminders").collect());
    await w.borrower.query(anyApi.requests.listMine, {});
    await w.lender.query(anyApi.requests.listIncoming, {});
    expect(await w.t.run(async (ctx) => ctx.db.query("overdueReminders").collect())).toEqual(before);
  });
});
