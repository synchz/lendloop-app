// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  NOON,
  THIRTY_MINUTES,
  TODAY,
  fakeHash,
  freezeClock,
  makeTest,
  pageOf,
  reminderBody,
  reminderRows,
  restoreClock,
  seedApprovedLoans,
  seedWorld,
  setClock,
  type T,
} from "./support";

/*
 * Replay of an overdue query by event id, with the outcome recorded through the real
 * reminder write-back (not by patching a row), and the reservation boundary taken over
 * by a later query. A loan stays on a replayed page only while its reminder row is still
 * reserved by that query. Fixed clock 2026-12-28 12:00:00Z; synthetic rows.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const EVENT = "evt_replay_edge_1";
const HASH = fakeHash(7001);
const ARGS = { limit: 5, eventId: EVENT, canonicalPayloadHash: HASH };

async function world() {
  const t = makeTest();
  const w = await seedWorld(t);
  const ids = await seedApprovedLoans(t, w, ["2026-12-01", "2026-12-02", "2026-12-03"]);
  return { t, ids };
}

async function writeBack(t: T, requestId: string, serial: number) {
  const payload = reminderBody(requestId, { eventId: `rem_edge_${serial}`, idempotencyKey: `reminder:${requestId}:${TODAY}` });
  return t.mutation(anyApi.automation.applyCommand, {
    canonicalPayloadHash: fakeHash(8000 + serial),
    command: { operation: "reminders.writeback", payload },
  } as never);
}

describe("a replay after the outcome was reported through the write-back", () => {
  it("leaves out the loan that was reported and keeps the others", async () => {
    const { t, ids } = await world();
    const first = await pageOf(t, ARGS);
    expect(first.items.map((item) => item.requestId)).toEqual(ids);

    setClock(NOON + 1_000);
    expect(await writeBack(t, ids[1], 1)).toEqual({ ok: true, outcome: "recorded" });
    const rows = await reminderRows(t);

    const replay = await pageOf(t, ARGS, NOON + 2_000);
    expect(replay.items.map((item) => item.requestId)).toEqual([ids[0], ids[2]]);
    expect(replay.nextCursor).toBe(first.nextCursor);
    expect(await reminderRows(t)).toEqual(rows);
  });

  it("stays that way up to one millisecond before the reservation would have ended", async () => {
    const { t, ids } = await world();
    await pageOf(t, ARGS);
    setClock(NOON + 1_000);
    await writeBack(t, ids[0], 2);
    const replay = await pageOf(t, ARGS, NOON + THIRTY_MINUTES - 1);
    expect(replay.items.map((item) => item.requestId)).toEqual([ids[1], ids[2]]);
  });

  it("a duplicate write-back changes neither the rows nor the replay", async () => {
    const { t, ids } = await world();
    await pageOf(t, ARGS);
    setClock(NOON + 1_000);
    const answer = await writeBack(t, ids[2], 3);
    const rows = await reminderRows(t);
    expect(await writeBack(t, ids[2], 3)).toEqual(answer);
    expect(await reminderRows(t)).toEqual(rows);
    expect((await pageOf(t, ARGS, NOON + 2_000)).items.map((item) => item.requestId)).toEqual([ids[0], ids[1]]);
  });

  it("when every loan was reported the replay is empty but keeps the stored date", async () => {
    const { t, ids } = await world();
    const first = await pageOf(t, ARGS);
    setClock(NOON + 1_000);
    for (const [index, id] of ids.entries()) await writeBack(t, id, 10 + index);
    const replay = await pageOf(t, ARGS, NOON + 2_000);
    expect(replay.items).toEqual([]);
    expect(replay.reminderDateUtc).toBe(first.reminderDateUtc);
  });
});

describe("the reservation boundary and a later query that takes the loans over", () => {
  it("a later query is refused one millisecond before the end and gets the loans at the exact end", async () => {
    const { t, ids } = await world();
    await pageOf(t, ARGS);

    const early = await pageOf(t, { limit: 5 }, NOON + THIRTY_MINUTES - 1);
    expect(early.items).toEqual([]);

    const exact = await pageOf(t, { limit: 5 }, NOON + THIRTY_MINUTES);
    expect(exact.items.map((item) => item.requestId)).toEqual(ids);
  });

  it("at the exact end the first query's replay is empty, and after a take-over it stays empty", async () => {
    const { t, ids } = await world();
    await pageOf(t, ARGS);
    expect((await pageOf(t, ARGS, NOON + THIRTY_MINUTES - 1)).items.map((item) => item.requestId)).toEqual(ids);
    expect((await pageOf(t, ARGS, NOON + THIRTY_MINUTES)).items).toEqual([]);

    const secondArgs = { limit: 5, eventId: "evt_replay_edge_2", canonicalPayloadHash: fakeHash(7002) };
    await pageOf(t, secondArgs, NOON + THIRTY_MINUTES);
    const rows = await reminderRows(t);

    // Inside the second reservation: the first query no longer holds anything, the second holds all.
    expect((await pageOf(t, ARGS, NOON + THIRTY_MINUTES + 1)).items).toEqual([]);
    expect((await pageOf(t, secondArgs, NOON + THIRTY_MINUTES + 1)).items.map((item) => item.requestId)).toEqual(ids);
    expect(await reminderRows(t)).toEqual(rows);
  });

  it("a take-over of one loan only moves that loan to the later query", async () => {
    const { t, ids } = await world();
    await pageOf(t, ARGS);
    // End the reservation of the middle loan only, then let a later query take it.
    const rows = await reminderRows(t);
    await t.run(async (ctx) => ctx.db.patch(rows[1]._id, { reservedUntil: NOON + 10 }));
    const later = await pageOf(t, { limit: 5 }, NOON + 1_000);
    expect(later.items.map((item) => item.requestId)).toEqual([ids[1]]);

    const replay = await pageOf(t, ARGS, NOON + 2_000);
    expect(replay.items.map((item) => item.requestId)).toEqual([ids[0], ids[2]]);
  });
});
