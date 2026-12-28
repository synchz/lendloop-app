// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OVERDUE, issueOverdueCursor } from "../../../convex/domain/overdue";
import { signAutomationRequest } from "../../../convex/lib/signatures";
import { NOON_SECONDS, SECRET, postRawSigned, writtenRows } from "../../automation/support";
import {
  MIDNIGHT_START,
  NOON,
  PATHS,
  THIRTY_MINUTES,
  TODAY,
  TOMORROW,
  YESTERDAY,
  freezeClock,
  makeTest,
  postNow,
  postSigned,
  queryBody,
  readJson,
  receiptRows,
  reminderBody,
  reminderOutcomes,
  reminderRows,
  restoreClock,
  seedApprovedLoans,
  seedLoan,
  seedReminder,
  seedWorld,
  setClock,
  type OverdueItemRow,
  type T,
} from "../../overdue/support";

/*
 * Independent negative and boundary tests for the overdue query and write-back over
 * the signed HTTP routes (REQ-031-AC2, AC3, AC5, AC6). Fixed clock 2026-12-28
 * 12:00:00Z. convex-test commits at max(clock, last commit + 1 ms), so an exact
 * timestamp is never asserted here. A query reserves each loan it returns for 30
 * minutes, so a test that needs the same loan twice moves the clock past that first.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

type Page = { ok: boolean; reminderDateUtc: string; items: OverdueItemRow[]; nextCursor: string | null };

const refusal = (code: string) => ({ ok: false, code });

async function setup() {
  const t = makeTest();
  const world = await seedWorld(t);
  return { t, world };
}

async function queryPage(t: T, overrides: Record<string, unknown> = {}) {
  const answer = await readJson(await postNow(t, PATHS.overdueQuery, queryBody(overrides)));
  return { status: answer.status, body: answer.body as Page, text: answer.text };
}

function writebackFor(item: OverdueItemRow, overrides: Record<string, unknown> = {}) {
  return reminderBody(item.requestId, { eventId: `rem_${item.requestId}`, idempotencyKey: item.reminderKey, ...overrides });
}

async function snapshot(t: T) {
  const rows = await writtenRows(t);
  const requests = await t.run(async (ctx) => ctx.db.query("borrowRequests").collect());
  return { ...rows, requests };
}

/* ---------- AC2: selection, boundaries, paging ---------- */

describe("REQ-031-AC2: selection at the UTC day boundary, over HTTP", () => {
  it("a loan ending today is not overdue at the last millisecond of the day, and is from the first millisecond of the next", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: TODAY });

    setClock(Date.parse("2026-12-28T23:59:59.999Z"));
    const last = await queryPage(t);
    expect(last.body.reminderDateUtc).toBe(TODAY);
    expect(last.body.items).toEqual([]);

    setClock(MIDNIGHT_START);
    const first = await queryPage(t);
    expect(first.body.reminderDateUtc).toBe(TOMORROW);
    expect(first.body.items.map((item) => item.reminderKey)).toEqual([`${id}:${TOMORROW}`]);
  });

  it("a loan ending yesterday is overdue at the first millisecond of today", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    setClock(Date.parse("2026-12-28T00:00:00.000Z"));
    const page = await queryPage(t);
    expect(page.body.reminderDateUtc).toBe(TODAY);
    expect(page.body.items.map((item) => item.requestId)).toEqual([id]);
  });

  it("a loan whose end date is far in the future is never offered", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: "2099-12-31" });
    expect((await queryPage(t)).body.items).toEqual([]);
  });

  it.each(["sent", "failed", "skipped"] as const)("a %s reminder for today removes the loan from the answer, one for yesterday does not", async (outcome) => {
    const { t, world } = await setup();
    const today = await seedLoan(t, world, { status: "approved", endDate: "2026-12-20" });
    const earlier = await seedLoan(t, world, { status: "approved", endDate: "2026-12-21" });
    await seedReminder(t, today, TODAY, outcome);
    await seedReminder(t, earlier, YESTERDAY, outcome);
    expect((await queryPage(t)).body.items.map((item) => item.requestId)).toEqual([earlier]);
  });

  it("the reminder key is requestId + ':' + date on every page and every repeat", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-01", "2026-12-02", "2026-12-03"]);
    const seen: OverdueItemRow[] = [];
    let cursor: string | null = null;
    let guard = 0;
    do {
      const page: Awaited<ReturnType<typeof queryPage>> = await queryPage(t, { limit: 1, ...(cursor === null ? {} : { cursor }) });
      seen.push(...page.body.items);
      cursor = page.body.nextCursor;
      guard += 1;
    } while (cursor !== null && guard < 20);
    expect(seen).toHaveLength(4);
    for (const item of seen) expect(item.reminderKey).toBe(`${item.requestId}:${TODAY}`);
    expect(new Set(seen.map((item) => item.reminderKey)).size).toBe(4);
    // A repeat inside the reservation time is offered nothing; after it, the same items under the same keys.
    expect((await queryPage(t, { limit: 100 })).body.items).toEqual([]);
    setClock(NOON + THIRTY_MINUTES + 60_000);
    expect((await queryPage(t, { limit: 100 })).body.items).toEqual(seen);
  });
});

describe("REQ-031-AC2: page size over HTTP", () => {
  it("limit 1 returns one item and a cursor; limit 100 returns up to 100", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const one = await queryPage(t, { limit: 1 });
    expect(one.status).toBe(200);
    expect(one.body.items).toHaveLength(1);
    expect(one.body.nextCursor).not.toBeNull();
    // The first loan is reserved by the call above, so the next call is offered the other two.
    const all = await queryPage(t, { limit: 100 });
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(2);
    expect(all.body.nextCursor).toBeNull();
  });

  it("a page of exactly limit items that ends on the last loan has a null cursor, with no empty page after it", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    const first = await queryPage(t, { limit: 2 });
    const second = await queryPage(t, { limit: 2, cursor: first.body.nextCursor as string });
    expect(first.body.items).toHaveLength(2);
    expect(second.body.items).toHaveLength(2);
    expect(second.body.nextCursor).toBeNull();
  });

  it("a page of 100 out of 101 loans hands on exactly one more", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, Array.from({ length: 101 }, () => "2026-11-15"));
    const first = await queryPage(t, { limit: 100 });
    expect(first.body.items).toHaveLength(100);
    const second = await queryPage(t, { limit: 100, cursor: first.body.nextCursor as string });
    expect(second.body.items.map((item) => item.requestId)).toEqual([ids[100]]);
    expect(second.body.nextCursor).toBeNull();
  });

  it.each([
    ["zero", 0],
    ["one over the maximum", 101],
    ["negative", -1],
    ["a string", "10"],
    ["null", null],
    ["a boolean", true],
    ["an array", [10]],
  ])("refuses a limit that is %s with INVALID_PAYLOAD and no data", async (_name, limit) => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const answer = await readJson(await postNow(t, PATHS.overdueQuery, queryBody({ limit })));
    expect(answer.status).toBe(400);
    expect(answer.body).toEqual(refusal("INVALID_PAYLOAD"));
    expect(answer.text).not.toContain(id);
  });

  // The test signer only accepts canonical JSON v1 (integers only), so these bodies are
  // written as raw text and signed with the same HMAC construction as the support module.
  it.each([
    ["fractional", "1.5"],
    ["a tiny fraction", "0.5"],
    ["a huge number", "1e+21"],
    ["written with a trailing zero", "2.0"],
  ])("refuses a raw signed body with a limit that is %s with INVALID_PAYLOAD and no data", async (_name, limitText) => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const raw = `{"eventId":"evt_query_1","limit":${limitText},"schemaVersion":1}`;
    const answer = await readJson(await postRawSigned(t, PATHS.overdueQuery, raw, { eventId: "evt_query_1", timestampSeconds: NOON_SECONDS }));
    expect(answer.status).toBe(400);
    expect(answer.body).toEqual(refusal("INVALID_PAYLOAD"));
    expect(answer.text).not.toContain(id);
  });

  it("refuses a missing limit", async () => {
    const { t } = await setup();
    const answer = await readJson(await postNow(t, PATHS.overdueQuery, queryBody({ limit: undefined })));
    expect(answer).toMatchObject({ status: 400, body: refusal("INVALID_PAYLOAD") });
  });
});

describe("REQ-031-AC2: a malformed cursor over HTTP", () => {
  it("is refused with one stable code and no loan data, whatever is wrong with it", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const cursors: Array<[string, string]> = [
      ["wrong prefix", `c3_${"61".repeat(4)}`],
      ["no prefix", "6162"],
      ["odd hex", "c1_616"],
      ["upper case hex", "c1_4A4B"],
      ["bad characters", "c1_6g6g"],
      ["a bare prefix", "c1_"],
      ["a punctuation mark", "c1_61!2"],
      ["too long for an id", `c1_${"61".repeat(63)}`],
      ["a position with no date, as an older server issued", "c1_6162"],
      ["a date with no position", TODAY],
      ["a date and a bare prefix", `${TODAY}_c1_`],
      ["a date and odd hex", `${TODAY}_c1_616`],
      ["a date and upper case hex", `${TODAY}_c1_4A4B`],
      ["a date and a punctuation mark", `${TODAY}_c1_61!2`],
      ["an impossible date", "2026-02-30_c1_6162"],
      ["a date with no dashes", `20261228_c1_6162`],
      ["a date and an id too long for a cursor", `${TODAY}_c1_${"61".repeat(OVERDUE.CURSOR_ID_MAX + 1)}`],
      ["id of another table (user)", issueOverdueCursor(world.ownerId, TODAY) as string],
      ["id of another table (tool)", issueOverdueCursor(world.toolId, TODAY) as string],
      ["an unknown id of the right size", issueOverdueCursor("k".repeat(32), TODAY) as string],
    ];
    for (const [name, cursor] of cursors) {
      const answer = await readJson(await postNow(t, PATHS.overdueQuery, queryBody({ cursor })));
      expect(answer.status, name).toBe(400);
      expect(answer.body, name).toEqual(refusal("INVALID_PAYLOAD"));
      expect(answer.text, name).not.toContain(id);
    }
  });

  it("is refused when it names a request that was deleted", async () => {
    const { t, world } = await setup();
    const gone = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const kept = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const cursor = issueOverdueCursor(gone, TODAY) as string;
    await t.run(async (ctx) => ctx.db.delete(gone));
    const answer = await readJson(await postNow(t, PATHS.overdueQuery, queryBody({ cursor })));
    expect(answer).toMatchObject({ status: 400, body: refusal("INVALID_PAYLOAD") });
    expect(answer.text).not.toContain(kept);
  });

  it("is refused when it is not text", async () => {
    const { t } = await setup();
    for (const cursor of [5, null, true, ["c1_6162"], { a: 1 }]) {
      const answer = await readJson(await postNow(t, PATHS.overdueQuery, queryBody({ cursor })));
      expect(answer, JSON.stringify(cursor)).toMatchObject({ status: 400, body: refusal("INVALID_PAYLOAD") });
    }
  });
});

describe("REQ-031-AC2: paging while loans change", () => {
  it("a loan reminded between pages is skipped and none is repeated or lost", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    const first = await queryPage(t, { limit: 2 });
    await seedReminder(t, ids[2], TODAY, "failed");
    const second = await queryPage(t, { limit: 2, cursor: first.body.nextCursor as string });
    expect(first.body.items.map((item) => item.requestId)).toEqual([ids[0], ids[1]]);
    expect(second.body.items.map((item) => item.requestId)).toEqual([ids[3]]);
  });

  it("a loan returned between pages, including the one the cursor names, does not break the cursor", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-05", "2026-12-05", "2026-12-05", "2026-12-06"]);
    const first = await queryPage(t, { limit: 2 });
    await t.run(async (ctx) => ctx.db.patch(ids[1] as never, { status: "returned", returnedAt: NOON }));
    const second = await queryPage(t, { limit: 5, cursor: first.body.nextCursor as string });
    expect(second.status).toBe(200);
    expect(second.body.items.map((item) => item.requestId)).toEqual([ids[2], ids[3]]);
  });

  it("many loans with one end date keep creation order across every page boundary at limit 1", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, Array.from({ length: 6 }, () => "2026-12-10"));
    const seen: string[] = [];
    let cursor: string | null = null;
    let guard = 0;
    do {
      const page: Awaited<ReturnType<typeof queryPage>> = await queryPage(t, { limit: 1, ...(cursor === null ? {} : { cursor }) });
      seen.push(...page.body.items.map((item) => item.requestId));
      cursor = page.body.nextCursor;
      guard += 1;
    } while (cursor !== null && guard < 20);
    expect(seen).toEqual(ids);
  });
});

describe("REQ-031-AC2: what an item says about a tool name, over HTTP", () => {
  it("holds no bidirectional or control character", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY, toolName: "‮Drill‬\u0000\nbit⁦" });
    const { body, text } = await queryPage(t);
    expect(body.items[0].toolName).toBe("Drillbit");
    expect(text).not.toContain("‮");
    expect(text.toLowerCase()).not.toContain("\\u202e");
    expect(text).not.toContain("\\u0000");
  });

  it("uses the fixed fallback for a name with nothing printable, and still lists the loan", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY, toolName: "‮\n⁩" });
    const { body } = await queryPage(t);
    expect(body.items.map((item) => [item.requestId, item.toolName])).toEqual([[id, "Tool"]]);
  });

  it("cuts a very long stored name to 80 code points", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY, toolName: "x".repeat(300) });
    expect(Array.from((await queryPage(t)).body.items[0].toolName)).toHaveLength(80);
  });
});

describe("REQ-031-AC2: what the query writes", () => {
  it("a refused query (bad limit, bad cursor, a cursor of another day) writes nothing", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    await seedReminder(t, ids[0], YESTERDAY);
    const before = await snapshot(t);
    await queryPage(t, { limit: 0 });
    await queryPage(t, { cursor: "c1_zz" });
    await queryPage(t, { cursor: issueOverdueCursor(ids[0], YESTERDAY) as string });
    expect(await snapshot(t)).toEqual(before);
  });

  it("a page writes only reservation rows, one for each loan it returns, and changes no request, receipt, failure or outbox row", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    await seedReminder(t, ids[0], YESTERDAY);
    const before = await snapshot(t);
    const first = await queryPage(t, { limit: 1 });
    await queryPage(t, { limit: 1, cursor: first.body.nextCursor as string });
    await queryPage(t, { limit: 100 });
    const after = await snapshot(t);
    expect({ ...after, reminders: [] }).toEqual({ ...before, reminders: [] });
    expect(after.reminders.slice(0, before.reminders.length)).toEqual(before.reminders);
    const added = after.reminders.slice(before.reminders.length);
    expect(added.map((row) => row.outcome)).toEqual(["reserved", "reserved", "reserved"]);
    expect(added.map((row) => row.requestId).sort()).toEqual([...ids].sort());
    expect(added.every((row) => row.reminderDateUtc === TODAY)).toBe(true);
  });

  it("a refused (unsigned, wrongly signed, stale) query writes nothing either", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const before = await snapshot(t);
    await t.fetch(PATHS.overdueQuery, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(queryBody()) });
    await postSigned(t, PATHS.overdueQuery, queryBody(), { secret: `${SECRET}x` });
    await postSigned(t, PATHS.overdueQuery, queryBody(), { timestampSeconds: NOON_SECONDS - 301 });
    expect(await snapshot(t)).toEqual(before);
  });
});

/* ---------- write-back: authentication ---------- */

describe("REQ-031-AC5: the write-back is refused unless correctly signed, and writes nothing", () => {
  async function seeded() {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    return { t, id };
  }

  async function signedBody(id: string, path: string = PATHS.remindersWriteback) {
    const body = reminderBody(id);
    const signed = await signAutomationRequest({
      secret: SECRET,
      timestampSeconds: NOON_SECONDS,
      eventId: String(body.eventId),
      method: "POST",
      path,
      body,
    });
    if (!signed.ok) throw new Error("could not sign");
    return { body, signed: signed.value };
  }

  it.each([
    ["another secret", (t: T, id: string) => postSigned(t, PATHS.remindersWriteback, reminderBody(id), { secret: `${SECRET}x` }), 401, "INVALID_SIGNATURE"],
    [
      "a flipped signature",
      (t: T, id: string) =>
        postSigned(t, PATHS.remindersWriteback, reminderBody(id), { headers: { "X-LendLoop-Signature": `v1=${"0".repeat(64)}` } }),
      401,
      "INVALID_SIGNATURE",
    ],
    [
      "a stale timestamp",
      (t: T, id: string) => postSigned(t, PATHS.remindersWriteback, reminderBody(id), { timestampSeconds: NOON_SECONDS - 301 }),
      401,
      "STALE_TIMESTAMP",
    ],
    [
      "a future timestamp",
      (t: T, id: string) => postSigned(t, PATHS.remindersWriteback, reminderBody(id), { timestampSeconds: NOON_SECONDS + 301 }),
      401,
      "STALE_TIMESTAMP",
    ],
    [
      "a signature made for the query route",
      async (t: T, id: string) => {
        const { signed } = await signedBody(id, PATHS.overdueQuery);
        return t.fetch(PATHS.remindersWriteback, { method: "POST", headers: signed.headers, body: signed.body });
      },
      401,
      "INVALID_SIGNATURE",
    ],
    [
      "an event id header changed after signing",
      async (t: T, id: string) => {
        const { signed } = await signedBody(id);
        return t.fetch(PATHS.remindersWriteback, {
          method: "POST",
          headers: { ...signed.headers, "X-LendLoop-Event-Id": "rem_other_1" },
          body: signed.body,
        });
      },
      401,
      "INVALID_SIGNATURE",
    ],
    [
      "an event id header that differs from the body, validly signed",
      async (t: T, id: string) => {
        const { signed } = await signedBody(id);
        return postRawSigned(t, PATHS.remindersWriteback, signed.body, { eventId: "rem_other_1" });
      },
      400,
      "EVENT_ID_MISMATCH",
    ],
    [
      "no signature headers",
      (t: T, id: string) =>
        t.fetch(PATHS.remindersWriteback, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reminderBody(id)),
        }),
      400,
      "INVALID_HEADERS",
    ],
    [
      "a wrong media type",
      (t: T, id: string) => postSigned(t, PATHS.remindersWriteback, reminderBody(id), { headers: { "Content-Type": "text/plain" } }),
      415,
      "UNSUPPORTED_MEDIA_TYPE",
    ],
  ])("refuses %s", async (_name, send, status, code) => {
    const { t, id } = await seeded();
    const before = await snapshot(t);
    const answer = await readJson(await send(t, id));
    expect(answer.status).toBe(status);
    expect(answer.body).toEqual(refusal(code));
    expect(await snapshot(t)).toEqual(before);
  });

  it("does not answer GET", async () => {
    const { t } = await seeded();
    expect((await t.fetch(PATHS.remindersWriteback, { method: "GET" })).status).toBe(404);
  });

  it.each([
    ["a date", { today: "2030-01-01" }],
    ["a status", { status: "approved" }],
    ["an overdue flag", { overdue: true }],
    ["an owner", { ownerId: "x" }],
    ["a role", { role: "admin" }],
    ["a trusted flag", { trusted: true }],
    ["an availability", { available: true }],
    ["a recipient", { recipientUserId: "x" }],
    ["a tool name", { toolName: "Drill" }],
  ])("refuses an extra field: %s", async (_name, extra) => {
    const { t, id } = await seeded();
    const before = await snapshot(t);
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, reminderBody(id, extra)));
    expect(answer).toMatchObject({ status: 400, body: refusal("INVALID_PAYLOAD") });
    expect(await snapshot(t)).toEqual(before);
  });

  it.each([
    ["an impossible date", { reminderDateUtc: "2026-02-30" }],
    ["a slashed date", { reminderDateUtc: "2026/12/28" }],
    ["a date time", { reminderDateUtc: "2026-12-28T00:00:00Z" }],
    ["an unknown outcome", { outcome: "delivered" }],
    ["failed with no error code", { outcome: "failed", providerRef: undefined }],
    ["sent with an error code", { errorCode: "SMTP_DOWN" }],
    ["skipped with a provider reference", { outcome: "skipped" }],
    ["a request id with a space", { requestId: "bad id" }],
    ["a missing request id", { requestId: undefined }],
    ["a missing idempotency key", { idempotencyKey: undefined }],
    ["another schema version", { schemaVersion: 2 }],
  ])("refuses a malformed body: %s", async (_name, change) => {
    const { t, id } = await seeded();
    const before = await snapshot(t);
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, reminderBody(id, change)));
    expect(answer.status).toBe(400);
    expect((answer.body as { ok: boolean }).ok).toBe(false);
    expect(await snapshot(t)).toEqual(before);
  });
});

/* ---------- write-back: state and idempotency ---------- */

describe("REQ-031-AC5, AC6: the write-back rechecks the stored loan", () => {
  it("refuses an id that is not a borrow request", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const before = await snapshot(t);
    for (const requestId of [world.ownerId, world.toolId]) {
      const answer = await readJson(
        await postNow(t, PATHS.remindersWriteback, reminderBody(requestId, { eventId: "rem_wrong_table", idempotencyKey: "wrong-table-1" })),
      );
      expect(answer, requestId).toMatchObject({ status: 404, body: refusal("REQUEST_NOT_FOUND") });
    }
    expect(await snapshot(t)).toEqual(before);
  });

  it("a loan whose end date equals the reminder date is not overdue on that day", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, reminderBody(id, { reminderDateUtc: YESTERDAY })));
    expect(answer).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
    expect(await reminderRows(t)).toEqual([]);
  });

  it("a reminder dated before the loan's end date is refused", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, reminderBody(id, { reminderDateUtc: "2026-12-01" })));
    expect(answer).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
    expect(await reminderRows(t)).toEqual([]);
  });

  it("a reminder dated one day after the server's day is refused, the same day is accepted", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const future = await readJson(await postNow(t, PATHS.remindersWriteback, reminderBody(id, { reminderDateUtc: TOMORROW })));
    expect(future).toMatchObject({ status: 400, body: refusal("INVALID_PAYLOAD") });
    expect(await reminderRows(t)).toEqual([]);
    const same = await readJson(await postNow(t, PATHS.remindersWriteback, reminderBody(id)));
    expect(same).toMatchObject({ status: 200, body: { ok: true, outcome: "recorded" } });
  });

  it("a reminder for an earlier overdue day is stored under that day's key", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: "2026-12-20" });
    const answer = await readJson(
      await postNow(t, PATHS.remindersWriteback, reminderBody(id, { reminderDateUtc: YESTERDAY, idempotencyKey: "late-1", eventId: "rem_late_1" })),
    );
    expect(answer.status).toBe(200);
    const [row] = await reminderRows(t);
    expect(row).toMatchObject({ reminderDateUtc: YESTERDAY, reminderKey: `${id}:${YESTERDAY}` });
  });

  it("a loan returned in the last millisecond before the reminder day is refused; from the first millisecond of that day it is accepted", async () => {
    const { t, world } = await setup();
    const before = await seedLoan(t, world, { status: "returned", endDate: "2026-12-20", returnedAt: Date.parse("2026-12-27T23:59:59.999Z") });
    const atStart = await seedLoan(t, world, { status: "returned", endDate: "2026-12-20", returnedAt: Date.parse("2026-12-28T00:00:00.000Z") });
    const atEnd = await seedLoan(t, world, { status: "returned", endDate: "2026-12-20", returnedAt: Date.parse("2026-12-28T23:59:59.999Z") });

    const refused = await readJson(
      await postNow(t, PATHS.remindersWriteback, reminderBody(before, { eventId: "rem_a", idempotencyKey: "key-a" })),
    );
    expect(refused).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
    for (const [id, tag] of [
      [atStart, "b"],
      [atEnd, "c"],
    ] as const) {
      const ok = await readJson(
        await postNow(t, PATHS.remindersWriteback, reminderBody(id, { eventId: `rem_${tag}`, idempotencyKey: `key-${tag}` })),
      );
      expect(ok, tag).toMatchObject({ status: 200, body: { ok: true, outcome: "recorded" } });
    }
    expect((await reminderRows(t)).map((row) => row.requestId).sort()).toEqual([atStart, atEnd].sort());
  });

  it("a returned loan whose return time is not a usable instant is refused, not recorded", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "returned", endDate: "2026-12-20", returnedAt: Number.NaN });
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, reminderBody(id)));
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(await reminderRows(t)).toEqual([]);
  });
});

describe("REQ-031-AC3, AC5: one reminder per loan and day", () => {
  async function offered(overrides: { count?: number } = {}) {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, Array.from({ length: overrides.count ?? 1 }, () => YESTERDAY));
    const page = await queryPage(t);
    return { t, ids, items: page.body.items };
  }

  it("after a failed first outcome a second key for the same loan and day is CALLBACK_STATE_CONFLICT, even with a better outcome", async () => {
    const { t, items } = await offered();
    const [item] = items;
    const failed = await readJson(
      await postNow(t, PATHS.remindersWriteback, writebackFor(item, { outcome: "failed", providerRef: undefined, errorCode: "SMTP_DOWN" })),
    );
    expect(failed.status).toBe(200);
    const second = await readJson(
      await postNow(t, PATHS.remindersWriteback, writebackFor(item, { eventId: "rem_retry_2", idempotencyKey: "retry-key-2" })),
    );
    expect(second).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
    const rows = await reminderRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "failed", errorCode: "SMTP_DOWN" });
    expect(await receiptRows(t)).toHaveLength(1);
  });

  it("the same key with a different outcome after a failed first write is IDEMPOTENCY_KEY_REUSED", async () => {
    const { t, items } = await offered();
    const [item] = items;
    await postNow(t, PATHS.remindersWriteback, writebackFor(item, { outcome: "failed", providerRef: undefined, errorCode: "SMTP_DOWN" }));
    const again = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item)));
    expect(again).toMatchObject({ status: 409, body: refusal("IDEMPOTENCY_KEY_REUSED") });
    expect((await reminderRows(t))[0]).toMatchObject({ outcome: "failed" });
  });

  it("a timeout then a retry of the same body, later and re-signed, returns the stored result and records one row", async () => {
    const { t, items } = await offered();
    const [item] = items;
    const body = writebackFor(item);
    const first = await readJson(await postNow(t, PATHS.remindersWriteback, body));
    const retry = await readJson(await postSigned(t, PATHS.remindersWriteback, body, { timestampSeconds: NOON_SECONDS + 120 }));
    const third = await readJson(await postSigned(t, PATHS.remindersWriteback, body, { timestampSeconds: NOON_SECONDS - 120 }));
    expect(retry).toMatchObject({ status: first.status, body: first.body });
    expect(third).toMatchObject({ status: first.status, body: first.body });
    expect(await reminderRows(t)).toHaveLength(1);
    expect(await receiptRows(t)).toHaveLength(1);
  });

  it("a skipped outcome is recorded, with no provider reference, and the loan is not offered again that day", async () => {
    const { t, items } = await offered();
    const [item] = items;
    const answer = await readJson(
      await postNow(t, PATHS.remindersWriteback, writebackFor(item, { outcome: "skipped", providerRef: undefined })),
    );
    expect(answer).toMatchObject({ status: 200, body: { ok: true, outcome: "recorded" } });
    const [row] = await reminderRows(t);
    expect(row).toMatchObject({ outcome: "skipped", reminderKey: item.reminderKey });
    expect(row.providerRef).toBeUndefined();
    expect((await queryPage(t)).body.items).toEqual([]);
  });

  it("the stored reminder key is requestId + ':' + date, whatever idempotency key n8n used", async () => {
    const { t, items } = await offered();
    const [item] = items;
    await postNow(t, PATHS.remindersWriteback, writebackFor(item, { idempotencyKey: "any-key-1" }));
    const [row] = await reminderRows(t);
    expect(row.reminderKey).toBe(`${item.requestId}:${TODAY}`);
    expect(row.reminderKey).not.toBe("any-key-1");
  });

  it("recording one loan leaves another loan with the same end date on offer", async () => {
    const { t, items } = await offered({ count: 2 });
    expect(items).toHaveLength(2);
    await postNow(t, PATHS.remindersWriteback, writebackFor(items[0]));
    // Both were reserved when offered; the one without an outcome is offered again once its reservation has ended.
    expect((await queryPage(t)).body.items).toEqual([]);
    setClock(NOON + THIRTY_MINUTES + 60_000);
    expect((await queryPage(t)).body.items.map((item) => item.requestId)).toEqual([items[1].requestId]);
    expect(await reminderOutcomes(t)).toEqual(["sent", "reserved"]);
  });

  it("a loan returned after it was offered but on the same day is still recorded once, and is then gone from the query", async () => {
    const { t, ids, items } = await offered();
    await t.run(async (ctx) => ctx.db.patch(ids[0] as never, { status: "returned", returnedAt: Date.parse("2026-12-28T10:00:00.000Z") }));
    expect((await queryPage(t)).body.items).toEqual([]);
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(items[0])));
    expect(answer.status).toBe(200);
    expect(await reminderRows(t)).toHaveLength(1);
  });

  it("two different loans may each be recorded the same day under their own keys", async () => {
    const { t, items } = await offered({ count: 2 });
    for (const item of items) {
      expect((await postNow(t, PATHS.remindersWriteback, writebackFor(item))).status).toBe(200);
    }
    const keys = (await reminderRows(t)).map((row) => row.reminderKey).sort();
    expect(keys).toEqual(items.map((item) => item.reminderKey).sort());
    expect(await receiptRows(t)).toHaveLength(2);
  });

  it("the write-back is stamped with a time inside the call, within a 1 ms commit window of the fixed clock", async () => {
    const { t, items } = await offered();
    await postNow(t, PATHS.remindersWriteback, writebackFor(items[0]));
    const [row] = await reminderRows(t);
    expect(row.receivedAt).toBeGreaterThanOrEqual(NOON);
    expect(row.receivedAt).toBeLessThanOrEqual(NOON + 50);
  });
});
